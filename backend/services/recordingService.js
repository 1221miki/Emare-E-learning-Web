/**
 * recordingService.js
 *
 * Automated Live Class Recording Pipeline:
 *  - Generates unique sequential recording IDs (EMARE-REC-YYYY-NNNNNN)
 *  - Persists incremental audio/video chunks on disk during live sessions
 *    (ensuring recordings survive unexpected browser closes or disconnects)
 *  - Assembles chunks into a playable video file on session end
 *  - Uploads recordings automatically to Cloudinary (with retry + progress)
 *    or falls back safely to authenticated local streaming
 *  - Publishes finished recordings and notifies enrolled students via DB + Socket.IO
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CertificateCounter = require('../models/CertificateCounter');
const LiveSession = require('../models/LiveSession');
const LiveRecording = require('../models/LiveRecording');
const Enrollment = require('../models/Enrollment');
const Notification = require('../models/Notification');
const cloudinaryService = require('./cloudinaryService');
const { uploadVideo, VIDEOS_DIR, UPLOADS_ROOT } = require('./localStorageService');

const CHUNKS_ROOT = path.join(UPLOADS_ROOT, 'recording-chunks');
if (!fs.existsSync(CHUNKS_ROOT)) {
    fs.mkdirSync(CHUNKS_ROOT, { recursive: true });
}

// Track active disconnect auto-finalize grace timers per sessionId
const disconnectTimers = new Map();
// Prevent concurrent finalization of the same recording
const activeFinalizations = new Map();

const cloudinaryConfigured = () =>
    Boolean(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    );

/**
 * Generate a unique sequential recording code: EMARE-REC-YYYY-NNNNNN
 */
async function generateRecordingCode() {
    const year = new Date().getFullYear();
    const key = `EMARE-REC-${year}`;
    try {
        const counter = await CertificateCounter.findOneAndUpdate(
            { key },
            { $inc: { seq: 1 } },
            { upsert: true, new: true }
        );
        const padded = String(counter.seq).padStart(6, '0');
        return `EMARE-REC-${year}-${padded}`;
    } catch {
        return `EMARE-REC-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    }
}

function getSessionChunkDir(sessionId) {
    const safeId = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(CHUNKS_ROOT, safeId);
}

/**
 * Persist an incremental media chunk to disk.
 */
async function saveRecordingChunk(sessionId, buffer, chunkIndex = 0, mimeType = 'video/webm') {
    if (!buffer || !buffer.length) return { chunkCount: 0, totalBytes: 0 };

    const dir = getSessionChunkDir(sessionId);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }

    const paddedIdx = String(Math.max(0, Number(chunkIndex) || 0)).padStart(8, '0');
    const chunkPath = path.join(dir, `chunk_${paddedIdx}.part`);
    fs.writeFileSync(chunkPath, buffer);

    // Persist metadata (mimeType) alongside chunks
    const metaPath = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaPath)) {
        fs.writeFileSync(metaPath, JSON.stringify({ mimeType, createdAt: new Date().toISOString() }));
    }

    const files = fs.readdirSync(dir).filter(f => f.endsWith('.part'));
    const totalBytes = files.reduce((sum, f) => {
        try { return sum + fs.statSync(path.join(dir, f)).size; } catch { return sum; }
    }, 0);

    return { chunkCount: files.length, totalBytes, mimeType };
}

function hasSessionChunks(sessionId) {
    const dir = getSessionChunkDir(sessionId);
    if (!fs.existsSync(dir)) return false;
    return fs.readdirSync(dir).some(f => f.endsWith('.part'));
}

function cleanupSessionChunks(sessionId) {
    const dir = getSessionChunkDir(sessionId);
    if (!fs.existsSync(dir)) return;
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
        console.warn('[recordingService] Chunk cleanup warning:', err.message);
    }
}

/**
 * Assemble all persisted chunks for a session into a single local video file.
 * Returns { filePath, fileName, mimeType, size } or null if no chunks exist.
 */
async function assembleChunksToVideo(sessionId, recordingCode = '') {
    const dir = getSessionChunkDir(sessionId);
    if (!fs.existsSync(dir)) return null;

    const partFiles = fs.readdirSync(dir)
        .filter(f => f.endsWith('.part'))
        .sort();

    if (partFiles.length === 0) return null;

    let mimeType = 'video/webm';
    const metaPath = path.join(dir, 'meta.json');
    if (fs.existsSync(metaPath)) {
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (meta?.mimeType) mimeType = meta.mimeType;
        } catch { /* ignore */ }
    }

    const ext = mimeType.includes('mp4') ? '.mp4' : '.webm';
    const baseTag = (recordingCode || `rec_${sessionId}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const savedName = `${baseTag}_${Date.now()}${ext}`;
    const destPath = path.join(VIDEOS_DIR, savedName);

    const writeStream = fs.createWriteStream(destPath);
    await new Promise((resolve, reject) => {
        writeStream.on('error', reject);
        writeStream.on('finish', resolve);
        try {
            for (const part of partFiles) {
                const buf = fs.readFileSync(path.join(dir, part));
                writeStream.write(buf);
            }
            writeStream.end();
        } catch (err) {
            writeStream.destroy(err);
            reject(err);
        }
    });

    const stat = fs.statSync(destPath);
    if (stat.size <= 0) {
        fs.unlinkSync(destPath);
        return null;
    }

    return {
        filePath: destPath,
        fileName: savedName,
        mimeType,
        size: stat.size
    };
}

/**
 * Derive a JPEG thumbnail from a Cloudinary video URL when possible.
 */
function deriveCloudinaryThumbnail(videoUrl = '') {
    if (!videoUrl || !videoUrl.includes('cloudinary.com') || !videoUrl.includes('/video/upload/')) {
        return '';
    }
    try {
        return videoUrl
            .replace('/video/upload/', '/video/upload/so_2,w_640,h_360,c_fill/')
            .replace(/\.(mp4|webm|mov|mkv|avi|ogv)(\?.*)?$/i, '.jpg');
    } catch {
        return '';
    }
}

/**
 * Emit recording status/progress events via Socket.IO
 */
function emitRecordingEvent(io, courseId, instructorId, event, payload) {
    if (!io) return;
    if (courseId) io.to(`course:${String(courseId)}`).emit(event, payload);
    if (instructorId) io.to(`user:${String(instructorId)}`).emit(event, payload);
}

async function notifyEnrolledStudentsRecordingReady(courseId, recording) {
    try {
        const enrollments = await Enrollment.find({ courseRef: courseId }).select('studentRef').lean();
        const studentIds = enrollments.map(e => e.studentRef).filter(Boolean);
        if (studentIds.length === 0) return;
        const notifications = studentIds.map(studentId => ({
            recipientRef: studentId,
            userRef: studentId,
            type: 'event',
            title: 'Recorded Live Class Available',
            message: `The recording for "${recording.title}" is now published in your course.`,
            link: `/recordings/${recording._id}`,
            metadata: {
                recordingId: recording._id,
                recordingCode: recording.recordingCode,
                courseId,
                action: 'watch'
            }
        }));
        await Notification.insertMany(notifications);
    } catch (err) {
        console.warn('[recordingService] Student notification warning:', err.message);
    }
}

/**
 * Upload a local video file to Cloudinary with automatic exponential-backoff retries.
 */
async function uploadLocalFileToCloudinaryWithRetry(localFilePath, { maxAttempts = 3, onProgress } = {}) {
    if (!cloudinaryConfigured()) {
        throw new Error('Cloudinary is not configured');
    }
    if (!localFilePath || !fs.existsSync(localFilePath)) {
        throw new Error('Local recording file missing for cloud upload');
    }

    const buffer = fs.readFileSync(localFilePath);
    let lastErr = null;
    const delays = [2000, 5000, 10000];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            onProgress?.({ attempt, maxAttempts, progress: Math.min(25 + attempt * 15, 75) });
            const res = await cloudinaryService.uploadBuffer(buffer, 'emare_elms/live-recordings', 'video');
            if (res && (res.secure_url || res.url)) {
                return {
                    url: res.secure_url || res.url,
                    bytes: res.bytes || buffer.length,
                    duration: Math.round(res.duration || 0),
                    fileName: res.original_filename || path.basename(localFilePath),
                    thumbnailUrl: deriveCloudinaryThumbnail(res.secure_url || res.url),
                    attempts: attempt
                };
            }
            throw new Error('Cloud storage did not return a video URL');
        } catch (err) {
            lastErr = err;
            console.warn(`[recordingService] Cloud upload attempt ${attempt}/${maxAttempts} failed:`, err.message);
            if (attempt < maxAttempts) {
                const waitMs = delays[attempt - 1] || 5000;
                await new Promise(resolve => setTimeout(resolve, waitMs));
            }
        }
    }
    throw lastErr || new Error('Cloud upload failed after retries');
}

/**
 * Ensure a LiveRecording document exists for a LiveSession when recording starts.
 */
async function ensureRecordingStarted(session, now = new Date()) {
    const courseId = session.courseRef?._id || session.courseRef;
    const instructorId = session.instructorRef?._id || session.instructorRef;

    let recording = session.recording?.recordingId
        ? await LiveRecording.findById(session.recording.recordingId)
        : await LiveRecording.findOne({ liveSession: session._id });

    if (!recording) {
        const recordingCode = await generateRecordingCode();
        recording = await LiveRecording.create({
            recordingCode,
            liveSession: session._id,
            course: courseId,
            instructor: instructorId,
            title: session.title,
            description: session.description || '',
            videoUrl: '',
            thumbnailUrl: session.courseRef?.thumbnailUrl || '',
            status: 'recording',
            uploadProgress: 0,
            isPublished: false,
            recordingStartTime: now
        });
    } else {
        if (!recording.recordingCode) {
            recording.recordingCode = await generateRecordingCode();
        }
        recording.status = 'recording';
        recording.recordingStartTime = recording.recordingStartTime || now;
        recording.lastUploadError = '';
        await recording.save();
    }

    session.recordingStatus = 'recording';
    session.recording = {
        ...(session.recording?.toObject ? session.recording.toObject() : (session.recording || {})),
        recordingId: recording._id,
        recordingCode: recording.recordingCode,
        thumbnailUrl: recording.thumbnailUrl || session.courseRef?.thumbnailUrl || '',
        recordingStartTime: recording.recordingStartTime,
        uploadStatus: 'pending',
        uploadProgress: 0
    };
    await session.save();

    return recording;
}

/**
 * Finalize a recording from either:
 *   - an uploaded buffer (file upload / auto-save),
 *   - persisted server-side chunks (from continuous streaming), or
 *   - an existing localFilePath (for Retry Upload),
 * then upload to Cloudinary with retry (falling back to authenticated local stream if cloud fails),
 * publish to MongoDB, and notify enrolled students.
 */
async function finalizeAndUploadRecording({
    sessionId,
    recordingId = null,
    buffer = null,
    fileName = '',
    mimeType = 'video/webm',
    duration = 0,
    title = '',
    description = '',
    io = null,
    zoomCloudUrl = ''
}) {
    const lockKey = String(recordingId || sessionId);
    if (activeFinalizations.has(lockKey)) {
        return activeFinalizations.get(lockKey);
    }

    const job = (async () => {
        const session = await LiveSession.findById(sessionId)
            .populate('courseRef', 'courseTitle thumbnailUrl')
            .populate('instructorRef', 'fullName');
        if (!session) throw new Error('Live session not found');

        const courseId = session.courseRef?._id || session.courseRef;
        const instructorId = session.instructorRef?._id || session.instructorRef;

        let recording = recordingId
            ? await LiveRecording.findById(recordingId)
            : (session.recording?.recordingId
                ? await LiveRecording.findById(session.recording.recordingId)
                : await LiveRecording.findOne({ liveSession: session._id }));

        if (!recording) {
            const recordingCode = await generateRecordingCode();
            recording = await LiveRecording.create({
                recordingCode,
                liveSession: session._id,
                course: courseId,
                instructor: instructorId,
                title: title || session.title,
                description: description || session.description || '',
                thumbnailUrl: session.courseRef?.thumbnailUrl || '',
                status: 'processing',
                uploadProgress: 10,
                isPublished: false,
                recordingStartTime: session.actualStartTime || session.recording?.recordingStartTime || new Date(),
                recordingEndTime: new Date()
            });
        }

        if (!recording.recordingCode) {
            recording.recordingCode = await generateRecordingCode();
        }
        if (title) recording.title = title;
        if (description) recording.description = description;
        recording.recordingEndTime = recording.recordingEndTime || session.actualEndTime || new Date();

        const emitState = (status, progress, extra = {}) => {
            emitRecordingEvent(io, courseId, instructorId, 'recordingStatusChanged', {
                sessionId: session._id,
                recordingId: recording._id,
                recordingCode: recording.recordingCode,
                courseId,
                status,
                uploadProgress: progress,
                ...extra
            });
            emitRecordingEvent(io, courseId, instructorId, 'recordingProgress', {
                sessionId: session._id,
                recordingId: recording._id,
                status,
                progress,
                ...extra
            });
        };

        // Step 1: Processing & local persistence (safety copy so recording is never lost)
        recording.status = 'processing';
        recording.uploadProgress = 15;
        recording.lastUploadError = '';
        await recording.save();

        session.recordingStatus = 'processing';
        session.recording = {
            ...(session.recording?.toObject ? session.recording.toObject() : (session.recording || {})),
            recordingId: recording._id,
            recordingCode: recording.recordingCode,
            recordingEndTime: recording.recordingEndTime,
            uploadStatus: 'uploading',
            uploadProgress: 15
        };
        await session.save();
        emitState('processing', 15);

        let localPath = recording.localFilePath && fs.existsSync(recording.localFilePath) ? recording.localFilePath : '';
        let resolvedFileName = fileName || recording.fileName || '';
        let resolvedMime = mimeType || recording.mimeType || 'video/webm';
        let resolvedSize = recording.fileSize || 0;

        if (buffer && buffer.length > 0) {
            const safeName = resolvedFileName || `${recording.recordingCode}.webm`;
            const localRes = await uploadVideo(buffer, safeName, resolvedMime);
            localPath = path.join(VIDEOS_DIR, localRes.fileName);
            resolvedFileName = localRes.fileName;
            resolvedSize = localRes.size;
            cleanupSessionChunks(session._id);
        } else if (!localPath && hasSessionChunks(session._id)) {
            const assembled = await assembleChunksToVideo(session._id, recording.recordingCode);
            if (assembled) {
                localPath = assembled.filePath;
                resolvedFileName = assembled.fileName;
                resolvedMime = assembled.mimeType;
                resolvedSize = assembled.size;
                cleanupSessionChunks(session._id);
            }
        }

        const computedDuration = Number(duration) || recording.duration ||
            (recording.recordingStartTime && recording.recordingEndTime
                ? Math.max(1, Math.round((new Date(recording.recordingEndTime) - new Date(recording.recordingStartTime)) / 1000))
                : (session.durationMinutes ? session.durationMinutes * 60 : 0));

        // If external Zoom cloud URL was provided (and no local capture file exists)
        if (!localPath && zoomCloudUrl) {
            recording.videoUrl = zoomCloudUrl;
            recording.storageProvider = 'zoom';
            recording.duration = computedDuration;
            recording.status = 'published';
            recording.uploadProgress = 100;
            recording.isPublished = true;
            recording.publishedAt = new Date();
            await recording.save();

            session.recordingStatus = 'published';
            session.recording.recordingUrl = zoomCloudUrl;
            session.recording.duration = computedDuration;
            session.recording.storageProvider = 'zoom';
            session.recording.uploadStatus = 'completed';
            session.recording.uploadProgress = 100;
            await session.save();

            await notifyEnrolledStudentsRecordingReady(courseId, recording);
            emitRecordingEvent(io, courseId, instructorId, 'recordingPublished', {
                recordingId: recording._id,
                recordingCode: recording.recordingCode,
                courseId,
                title: recording.title,
                status: 'published',
                videoUrl: zoomCloudUrl
            });
            return { session, recording };
        }

        if (!localPath) {
            const errMsg = 'No recorded audio/video data was received for this session.';
            recording.status = 'failed';
            recording.uploadProgress = 0;
            recording.lastUploadError = errMsg;
            recording.isPublished = false;
            await recording.save();

            session.recordingStatus = 'failed';
            session.recording.uploadStatus = 'failed';
            session.recording.uploadProgress = 0;
            await session.save();

            emitState('failed', 0, { error: errMsg });
            return { session, recording };
        }

        // Persist local path immediately before attempting cloud upload
        recording.localFilePath = localPath;
        recording.fileName = resolvedFileName;
        recording.mimeType = resolvedMime;
        recording.fileSize = resolvedSize;
        recording.duration = computedDuration;
        recording.status = 'uploading';
        recording.uploadProgress = 30;
        await recording.save();

        session.recordingStatus = 'uploading';
        session.recording.uploadStatus = 'uploading';
        session.recording.uploadProgress = 30;
        await session.save();
        emitState('uploading', 30);

        // Step 2: Upload to Cloudinary with retry; fall back to secure local stream if cloud unavailable
        let finalUrl = `/api/live-sessions/recordings/${recording._id}/stream`;
        let storageProvider = 'local';
        let cloudUrl = '';
        let thumbUrl = recording.thumbnailUrl || session.courseRef?.thumbnailUrl || '';
        let finalDuration = computedDuration;
        let finalSize = resolvedSize;

        if (cloudinaryConfigured()) {
            try {
                recording.uploadAttempts = (recording.uploadAttempts || 0) + 1;
                await recording.save();
                const cloudRes = await uploadLocalFileToCloudinaryWithRetry(localPath, {
                    maxAttempts: 3,
                    onProgress: async ({ attempt, maxAttempts, progress }) => {
                        recording.uploadProgress = progress;
                        recording.uploadAttempts = attempt;
                        await LiveRecording.updateOne(
                            { _id: recording._id },
                            { uploadProgress: progress, uploadAttempts: attempt }
                        ).catch(() => {});
                        emitState('uploading', progress, { attempt, maxAttempts });
                    }
                });
                cloudUrl = cloudRes.url;
                finalUrl = cloudRes.url;
                storageProvider = 'cloudinary';
                if (cloudRes.thumbnailUrl) thumbUrl = cloudRes.thumbnailUrl;
                if (cloudRes.duration > 0) finalDuration = cloudRes.duration;
                if (cloudRes.bytes > 0) finalSize = cloudRes.bytes;
            } catch (cloudErr) {
                console.warn('[recordingService] Cloudinary failed after retries, using secure local server stream:', cloudErr.message);
                recording.lastUploadError = `Cloud upload deferred (${cloudErr.message}); serving from secure local storage.`;
            }
        }

        // Step 3: Publish & update LiveRecording + LiveSession
        recording.videoUrl = finalUrl;
        recording.cloudUrl = cloudUrl;
        recording.thumbnailUrl = thumbUrl;
        recording.storageProvider = storageProvider;
        recording.duration = finalDuration;
        recording.fileSize = finalSize;
        recording.status = 'published';
        recording.uploadProgress = 100;
        recording.isPublished = true;
        recording.publishedAt = new Date();
        await recording.save();

        session.recordingStatus = 'published';
        session.recording = {
            ...(session.recording?.toObject ? session.recording.toObject() : (session.recording || {})),
            recordingId: recording._id,
            recordingCode: recording.recordingCode,
            recordingUrl: finalUrl,
            thumbnailUrl: thumbUrl,
            fileName: resolvedFileName,
            fileSize: finalSize,
            duration: finalDuration,
            storageProvider,
            uploadStatus: 'completed',
            uploadProgress: 100,
            recordingStartTime: recording.recordingStartTime,
            recordingEndTime: recording.recordingEndTime
        };
        await session.save();

        await notifyEnrolledStudentsRecordingReady(courseId, recording);

        emitState('published', 100, { videoUrl: finalUrl, thumbnailUrl: thumbUrl });
        emitRecordingEvent(io, courseId, instructorId, 'recordingPublished', {
            recordingId: recording._id,
            recordingCode: recording.recordingCode,
            courseId,
            title: recording.title,
            status: 'published',
            videoUrl: finalUrl,
            thumbnailUrl: thumbUrl,
            duration: finalDuration
        });

        return { session, recording };
    })();

    activeFinalizations.set(lockKey, job);
    try {
        return await job;
    } finally {
        activeFinalizations.delete(lockKey);
    }
}

/**
 * Schedule auto-finalization if an instructor's browser disconnects unexpectedly
 * while a live class is actively recording. Cancelled if they reconnect within 15s.
 */
function scheduleAutoFinalizeOnDisconnect(instructorId, io) {
    if (!instructorId) return;
    const key = String(instructorId);
    if (disconnectTimers.has(key)) {
        clearTimeout(disconnectTimers.get(key));
    }

    const timer = setTimeout(async () => {
        disconnectTimers.delete(key);
        try {
            const activeSessions = await LiveSession.find({
                instructorRef: instructorId,
                status: 'live',
                recordingStatus: 'recording'
            });
            for (const sess of activeSessions) {
                if (hasSessionChunks(sess._id)) {
                    console.log(`[recordingService] Instructor disconnected; auto-finalizing live recording for session ${sess._id}`);
                    sess.status = 'ended';
                    sess.isLive = false;
                    sess.actualEndTime = new Date();
                    sess.recordingStatus = 'processing';
                    await sess.save();

                    await finalizeAndUploadRecording({
                        sessionId: sess._id,
                        io
                    }).catch(err => {
                        console.error('[recordingService] Disconnect auto-finalize error:', err.message);
                    });
                }
            }
        } catch (err) {
            console.warn('[recordingService] Disconnect check failed:', err.message);
        }
    }, 15000);

    if (typeof timer.unref === 'function') timer.unref();
    disconnectTimers.set(key, timer);
}

function cancelAutoFinalizeOnReconnect(instructorId) {
    if (!instructorId) return;
    const key = String(instructorId);
    const t = disconnectTimers.get(key);
    if (t) {
        clearTimeout(t);
        disconnectTimers.delete(key);
    }
}

module.exports = {
    generateRecordingCode,
    saveRecordingChunk,
    hasSessionChunks,
    assembleChunksToVideo,
    cleanupSessionChunks,
    ensureRecordingStarted,
    finalizeAndUploadRecording,
    scheduleAutoFinalizeOnDisconnect,
    cancelAutoFinalizeOnReconnect,
    deriveCloudinaryThumbnail
};
