const dns = require('dns');
const mongoose = require('mongoose');

/**
 * Determine whether a write error actually indicates a read-only or unauthorized
 * endpoint (e.g. Atlas SQL / Data Federation) rather than a transient timeout
 * or replica-set hiccup.
 */
function isReadOnlyWriteError(err) {
    if (!err) return false;
    const msg = String(err.message || '').toLowerCase();
    const codeName = String(err.codeName || '').toLowerCase();
    return (
        msg.includes('read-only') ||
        msg.includes('read only') ||
        msg.includes('atlas sql') ||
        msg.includes('data federation') ||
        msg.includes('not authorized') ||
        codeName === 'unauthorized' ||
        codeName === 'commandnotfound'
    );
}

/**
 * Test whether the current mongoose connection supports write operations.
 * The Atlas SQL endpoint (query.mongodb.net) is read-only and rejects all writes.
 * Retries transient network/primary errors briefly before failing so a temporary
 * Atlas cold-start hiccup does not falsely trigger a read-only fallback.
 */
async function canWrite(retries = 2) {
    const db = mongoose.connection.db;
    const col = db.collection('__write_test__');

    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const result = await col.insertOne({ _writeTest: true, ts: new Date() });
            await col.deleteOne({ _id: result.insertedId });
            return { writable: true };
        } catch (err) {
            if (isReadOnlyWriteError(err)) {
                return { writable: false, readOnly: true, error: err };
            }
            if (attempt < retries) {
                console.warn(`⚠️  MongoDB write check attempt ${attempt + 1} failed (${err.message}); retrying...`);
                await new Promise(resolve => setTimeout(resolve, 1500));
                continue;
            }
            return { writable: false, readOnly: false, error: err };
        }
    }
    return { writable: false, readOnly: false };
}

let dbRetryTimer = null;

// Schedules an automatic reconnect. The API stays UP in degraded mode while the
// DB is unreachable so clients always receive a readable JSON error (via the
// central error handler) instead of the process dying and the proxy answering
// with an unreadable HTML 500.
function scheduleDbRetry() {
    if (dbRetryTimer) return;
    console.log('⏳ Database is unreachable — retrying in 30s. The API stays up and answers with readable JSON 503s meanwhile.');
    dbRetryTimer = setTimeout(() => {
        dbRetryTimer = null;
        connectDB();
    }, 30000);
    if (typeof dbRetryTimer.unref === 'function') dbRetryTimer.unref();
}

async function connectMongoose(uri, options) {
    try {
        return await mongoose.connect(uri, options);
    } catch (err) {
        const msg = String(err?.message || '');
        const isSrvDnsError =
            uri.startsWith('mongodb+srv://') &&
            (msg.includes('querySrv') || msg.includes('queryTxt'));

        if (!isSrvDnsError) throw err;

        // Local hotspot/router DNS often refuses SRV/TXT queries; quietly retry
        // with public DNS resolvers before treating Atlas as unreachable.
        dns.setServers(['8.8.8.8', '1.1.1.1']);
        return await mongoose.connect(uri, options);
    }
}

const connectDB = async () => {
    const configuredUri = process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/emare-elms';

    // ── 1. Try the configured URI ──────────────────────────────────────────────
    try {
        const conn = await connectMongoose(configuredUri, {
            useNewUrlParser: true,
            useUnifiedTopology: true,
            retryWrites: true,
            w: 'majority',
            serverSelectionTimeoutMS: 20000,
            socketTimeoutMS: 25000,
            family: 4
        });
        console.log(`MongoDB Connected: ${conn.connection.host}`);

        // Check if this endpoint actually supports writes
        const writeCheck = await canWrite();
        if (!writeCheck.writable) {
            const reason = writeCheck.error?.message || 'Unknown write error';
            if (writeCheck.readOnly) {
                console.error(`❌ Connected MongoDB endpoint is read-only (Atlas SQL / Data Federation): ${reason}`);
                console.error('   Writes are not supported on this endpoint.');
            } else {
                console.error(`❌ MongoDB write verification failed: ${reason}`);
            }
            if (process.env.USE_IN_MEMORY_DB === 'true') {
                console.warn('🔄 Falling back to In-Memory MongoDB because configured DB is not writable.');
                await mongoose.disconnect();
                throw new Error(writeCheck.readOnly ? 'READ_ONLY_ENDPOINT' : reason);
            }
            console.error('❌ This database cannot persist data right now — running in degraded mode.');
            await mongoose.disconnect();
            scheduleDbRetry();
            return;
        }

        await seedDefaultData();

        // Drop the legacy unique index on courseTitle so different instructors
        // can create courses with the same title but different content.
        // Runs once on startup — once dropped, subsequent starts are no-ops.
        try {
            const collections = await mongoose.connection.db.listCollections({ name: 'courses' }).toArray();
            if (collections.length) {
                const indexes = await mongoose.connection.db.collection('courses').listIndexes().toArray();
                const hasUnique = indexes.find(idx =>
                    idx.key && idx.key.courseTitle === 1 && idx.unique
                );
                if (hasUnique) {
                    await mongoose.connection.db.collection('courses').dropIndex(hasUnique.name);
                    console.log(`✅ Dropped unique index "${hasUnique.name}" on courseTitle`);
                }
            }
        } catch (idxErr) {
            // Safe to ignore — index may already be dropped
            console.warn(`⚠️  courseTitle index cleanup: ${idxErr.message}`);
        }

        return;
    } catch (err) {
        if (err.message !== 'READ_ONLY_ENDPOINT') {
            console.warn(`⚠️  Could not connect to configured MongoDB: ${err.message}`);
        }
        if (process.env.USE_IN_MEMORY_DB === 'true') {
            console.log('🔄 Starting In-Memory MongoDB for development...');
        } else {
            console.error('❌ No writable MongoDB available. Set a valid MONGODB_URI or enable USE_IN_MEMORY_DB=true for local development.');
            console.error('   The API will keep running in degraded mode and answer with readable JSON 503 errors while the DB is unreachable.');
        }
    }

    // ── 2. Fallback: mongodb-memory-server ────────────────────────────────────
    if (process.env.USE_IN_MEMORY_DB === 'true') {
        try {
            const { MongoMemoryServer } = require('mongodb-memory-server');
            const mongod = await MongoMemoryServer.create({
                instance: { launchTimeout: 60000 },
            });
            const memoryUri = mongod.getUri();

            const conn = await mongoose.connect(memoryUri);
            console.log(`✅ In-Memory MongoDB Connected: ${conn.connection.host}`);
            console.log('ℹ️  Note: Data will not persist between restarts (in-memory mode).');

            await seedDefaultData();
            return;
        } catch (memErr) {
            console.error(`❌ Failed to start In-Memory MongoDB: ${memErr.message}`);
        }
    }

    // ── 3. Degraded mode: keep serving, retry the connection later ────────────
    await mongoose.disconnect().catch(() => {});
    scheduleDbRetry();
};

// ── Seed default accounts & category courses ──────────────────────────────────
async function seedDefaultData() {
    const User = require('../models/User');
    const bcrypt = require('bcryptjs');

    async function upsertUser(label, email, plainPassword, role) {
        try {
            const existing = await User.findOne({ accountEmail: email });
            if (existing) {
                // Account already exists — NEVER overwrite the password.
                // Only ensure isActive/isEmailVerified are correct so the
                // account stays usable even after manual password changes.
                await User.collection.updateOne(
                    { accountEmail: email },
                    {
                        $set: {
                            isActive: true,
                            isEmailVerified: true,
                            isSuspended: false,
                            suspensionReason: '',
                            suspensionDate: null,
                            suspensionEndDate: null
                        },
                        $unset: {
                            emailVerificationToken: '',
                            emailVerificationExpire: ''
                        }
                    }
                );
                // Only log at debug level — password is NOT touched
                console.log(`✅ Default ${role.toLowerCase()} account verified: ${email}`);
            } else {
                // First-time creation — set the initial password
                const salt = await bcrypt.genSalt(10);
                const hashed = await bcrypt.hash(plainPassword, salt);
                await User.collection.insertOne({
                    fullName: label,
                    accountEmail: email,
                    securedPassword: hashed,
                    assignedRole: role,
                    isActive: true,
                    isSuspended: false,
                    suspensionReason: '',
                    suspensionDate: null,
                    suspensionEndDate: null,
                    isEmailVerified: true,
                    creationTimestamp: new Date(),
                    updatedAt: new Date(),
                });
                console.log(`👤 Default ${role.toLowerCase()} created: ${email} / ${plainPassword}`);
            }
        } catch (err) {
            console.warn(`⚠️  Could not seed ${role} (${email}): ${err.message}`);
        }
    }

    // Seed only the Master Admin account.
    // Demo accounts (admin@emare.com, student@emare.com, instructor@emare.com) are intentionally NOT seeded.
    // The initial password below is only used on first creation; it is never overwritten on subsequent starts.
    await upsertUser('Master Admin', 'ayireszebene8877@gmail.com', 'Admin@Emare2026!', 'Admin');
    console.log('✅ Default data seeded successfully.');

    // Seed category courses (non-fatal)
    try {
        const { seedCategoryCoursesHelper } = require('../utils/seedHelper');
        await seedCategoryCoursesHelper();
    } catch (err) {
        console.warn(`⚠️  Could not seed category courses: ${err.message}`);
    }
}

module.exports = connectDB;
