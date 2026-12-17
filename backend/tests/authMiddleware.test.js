/* Verify auth middleware prefers fresh Bearer token over stale/expired cookies so login never loops */
const assert = require('assert');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { test, before, after } = require('node:test');

const User = require('../models/User');
const { protect, optionalProtect } = require('../middleware/auth');

let mongod;
let USER;
const origSecret = process.env.JWT_SECRET;

const mockRes = () => {
    const res = { statusCode: 200, body: null };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (p) => { res.body = p; return res; };
    return res;
};

before(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret_auth_loop';
    mongod = await MongoMemoryServer.create({ instance: { startupTimeout: 60000 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'test_auth_loop' });

    USER = await User.create({
        fullName: 'Login User',
        accountEmail: 'loginfix@test.com',
        securedPassword: 'x'.repeat(60),
        assignedRole: 'Instructor',
        isEmailVerified: true,
        lastLoginTimestamp: new Date(1700000050000)
    });
});

after(async () => {
    process.env.JWT_SECRET = origSecret;
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
});

test('protect uses fresh Bearer token even when stale or expired cookie is present', async () => {
    const freshToken = jwt.sign(
        { id: USER._id.toString(), lastLogin: USER.lastLoginTimestamp.getTime() },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
    );
    const staleOldCookie = jwt.sign(
        { id: USER._id.toString(), lastLogin: 1700000000000 },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
    );

    // Case 1: cookie has literal "expired" from legacy logout + valid Bearer header
    let passed1 = false;
    const req1 = {
        cookies: { token: 'expired' },
        headers: { authorization: `Bearer ${freshToken}` }
    };
    const res1 = mockRes();
    await protect(req1, res1, () => { passed1 = true; });
    assert.strictEqual(passed1, true);
    assert.strictEqual(String(req1.user._id), String(USER._id));

    // Case 2: cookie has older session JWT invalidated by newer login + valid Bearer header
    let passed2 = false;
    const req2 = {
        cookies: { token: staleOldCookie },
        headers: { authorization: `Bearer ${freshToken}` }
    };
    const res2 = mockRes();
    await protect(req2, res2, () => { passed2 = true; });
    assert.strictEqual(passed2, true);

    // Case 3: optionalProtect hydrates user from fresh Bearer when cookie is stale
    const req3 = {
        cookies: { token: 'expired' },
        headers: { authorization: `Bearer ${freshToken}` }
    };
    await optionalProtect(req3, mockRes(), () => {});
    assert.strictEqual(String(req3.user._id), String(USER._id));
});
