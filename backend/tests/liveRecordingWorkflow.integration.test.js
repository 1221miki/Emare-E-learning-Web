/* End-to-end integration test for automatic live class recording, upload retry, access control, streaming, and management */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PassThrough } = require('stream');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { test, before, after } = require('node:test');

const Course = require('../models/Course');
const User = require('../models/User');
const Enrollment = require('../models/Enrollment');
const LiveSession = require('../models/LiveSession');
const LiveRecording = require('../models/LiveRecording');
const cloudinaryService = require('../services/cloudinaryService');
const liveSessionController = require('../controllers/liveSessionController');
const { uploadVideo, uploadRecordingChunk } = require('../middleware/upload');
const { errorHandler } = require('../middleware/errorHandler');
const express = require('express');
const http = require('http');

let mongod;
let ADMIN, INSTRUCTOR, OTHER_INSTRUCTOR, ENROLLED_STUDENT, UNENROLLED_STUDENT;
let COURSE;
const createdRecordingFiles = [];
const origCloudinaryName = process.env.CLOUDINARY_CLOUD_NAME;
const origCloudinaryKey = process.env.CLOUDINARY_API_KEY;
const origCloudinarySecret = process.env.CLOUDINARY_API_SECRET;
const origUploadBuffer = cloudinaryService.uploadBuffer;

const mockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        redirectUrl: null,
        chunks: []
    };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (payload) => { res.body = payload; return res; };
    res.writeHead = (code, headers = {}) => {
        res.statusCode = code;
        res.headers = headers;
        return res;
    };
    res.redirect = (url) => {
        res.statusCode = 302;
        res.redirectUrl = url;
        return res;
    };
    return res;
};

before(async () => {
    mongod = await MongoMemoryServer.create({ instance: { startupTimeout: 60000 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'test_live_rec' });

    [ADMIN, INSTRUCTOR, OTHER_INSTRUCTOR, ENROLLED_STUDENT, UNENROLLED_STUDENT] = await User.create([
        { fullName: 'Platform Admin', accountEmail: 'admin@test.com', securedPassword: 'x'.repeat(60), assignedRole: 'Admin', isEmailVerified: true },
        { fullName: 'Course Instructor', accountEmail: 'inst@test.com', securedPassword: 'x'.repeat(60), assignedRole: 'Instructor', isEmailVerified: true },
        { fullName: 'Other Instructor', accountEmail: 'other@test.com', securedPassword: 'x'.repeat(60), assignedRole: 'Instructor', isEmailVerified: true },
        { fullName: 'Enrolled Learner', accountEmail: 'student1@test.com', securedPassword: 'x'.repeat(60), assignedRole: 'Student', isEmailVerified: true },
        { fullName: 'Unenrolled User', accountEmail: 'student2@test.com', securedPassword: 'x'.repeat(60), assignedRole: 'Student', isEmailVerified: true }
    ]);

    COURSE = await Course.create({
        courseTitle: 'Distributed Systems Live',
        descriptionText: 'Course for live recording workflow test',
        technicalCategory: 'Web Coding',
        estimatedDurationHours: 4,
        creatorRef: INSTRUCTOR._id,
        assignedInstructorRef: INSTRUCTOR._id
    });

    await Enrollment.create({ studentRef: ENROLLED_STUDENT._id, courseRef: COURSE._id });
});

after(async () => {
    cloudinaryService.uploadBuffer = origUploadBuffer;
    process.env.CLOUDINARY_CLOUD_NAME = origCloudinaryName || '';
    process.env.CLOUDINARY_API_KEY = origCloudinaryKey || '';
    process.env.CLOUDINARY_API_SECRET = origCloudinarySecret || '';

    for (const filePath of createdRecordingFiles) {
        try {
            if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch { /* noop */ }
    }
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
});

test('1. Automatic recording starts with live class, streams chunks, ends and publishes via secure stream when cloud disabled', async () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;

    const session = await LiveSession.create({
        courseRef: COURSE._id,
        instructorRef: INSTRUCTOR._id,
        title: 'Lecture 1: Consensus',
        startTime: new Date(),
        durationMinutes: 60,
        platform: 'Jitsi Meet',
        meetingLink: 'https://meet.jit.si/test-consensus-room',
        status: 'upcoming'
    });

    // Start live session -> recording automatically starts with unique recordingCode
    const startRes = mockRes();
    await liveSessionController.startLiveSession(
        { params: { id: session._id.toString() }, user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' } },
        startRes
    );
    assert.strictEqual(startRes.statusCode, 200);
    assert.strictEqual(startRes.body.data.recordingStatus, 'recording');
    assert.ok(startRes.body.recording._id);
    assert.match(startRes.body.recording.recordingCode, /^EMARE-REC-\d{4}-\d{6}$/);

    // Upload 2 binary chunks as if browser MediaRecorder streamed them live
    const chunk1 = Buffer.from('WEBM_HEADER_CHUNK_1_');
    const chunk2 = Buffer.from('WEBM_VIDEO_CHUNK_2');

    const c1Res = mockRes();
    await liveSessionController.uploadRecordingChunk(
        {
            params: { id: session._id.toString() },
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            file: { buffer: chunk1, mimetype: 'video/webm;codecs=vp8,opus', size: chunk1.length },
            body: { chunkIndex: 0, mimeType: 'video/webm;codecs=vp8,opus' }
        },
        c1Res
    );
    assert.strictEqual(c1Res.statusCode, 200);
    assert.strictEqual(c1Res.body.data.chunkCount, 1);

    const c2Res = mockRes();
    await liveSessionController.uploadRecordingChunk(
        {
            params: { id: session._id.toString() },
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            file: { buffer: chunk2, mimetype: 'video/webm', size: chunk2.length },
            body: { chunkIndex: 1, mimeType: 'video/webm' }
        },
        c2Res
    );
    assert.strictEqual(c2Res.statusCode, 200);
    assert.strictEqual(c2Res.body.data.chunkCount, 2);

    // End live session synchronously -> stops recording, assembles chunks to file, publishes
    const endRes = mockRes();
    await liveSessionController.endLiveSession(
        {
            params: { id: session._id.toString() },
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            body: { awaitUpload: true, duration: 42 }
        },
        endRes
    );
    assert.strictEqual(endRes.statusCode, 200);
    const rec = endRes.body.recording;
    assert.strictEqual(rec.status, 'published');
    assert.strictEqual(rec.isPublished, true);
    assert.strictEqual(rec.uploadProgress, 100);
    assert.strictEqual(rec.duration, 42);
    assert.ok(rec.videoUrl.includes(`/recordings/${rec._id}/stream`));
    assert.ok(!rec.videoUrl.includes('meet.jit.si'), 'Must never store meeting join link as recording URL');
    assert.ok(rec.localFilePath && fs.existsSync(rec.localFilePath));
    createdRecordingFiles.push(rec.localFilePath);

    // Verify assembled file matches combined chunks
    const assembledBytes = fs.readFileSync(rec.localFilePath);
    assert.deepStrictEqual(assembledBytes, Buffer.concat([chunk1, chunk2]));

    // Enrolled student can view published course recordings
    const courseRecRes = mockRes();
    await liveSessionController.getRecordingsByCourse(
        { params: { courseId: COURSE._id.toString() }, user: { id: ENROLLED_STUDENT._id.toString(), assignedRole: 'Student' } },
        courseRecRes
    );
    assert.strictEqual(courseRecRes.statusCode, 200);
    assert.strictEqual(courseRecRes.body.data.length, 1);

    // Unenrolled student is blocked from course recordings & streaming
    const deniedListRes = mockRes();
    await liveSessionController.getRecordingsByCourse(
        { params: { courseId: COURSE._id.toString() }, user: { id: UNENROLLED_STUDENT._id.toString(), assignedRole: 'Student' } },
        deniedListRes
    );
    assert.strictEqual(deniedListRes.statusCode, 403);

    const deniedStreamRes = mockRes();
    await liveSessionController.streamRecording(
        { params: { id: rec._id.toString() }, headers: {}, user: { id: UNENROLLED_STUDENT._id.toString(), assignedRole: 'Student' } },
        deniedStreamRes
    );
    assert.strictEqual(deniedStreamRes.statusCode, 403);

    // Unenrolled/other instructor cannot manage recording
    const otherUnpubRes = mockRes();
    await liveSessionController.unpublishRecording(
        { params: { id: rec._id.toString() }, user: { id: OTHER_INSTRUCTOR._id.toString(), assignedRole: 'Instructor' } },
        otherUnpubRes
    );
    assert.strictEqual(otherUnpubRes.statusCode, 403);

    // Admin sees all recordings
    const adminListRes = mockRes();
    await liveSessionController.getAllRecordings(
        { query: {}, user: { id: ADMIN._id.toString(), assignedRole: 'Admin' } },
        adminListRes
    );
    assert.strictEqual(adminListRes.statusCode, 200);
    assert.ok(adminListRes.body.data.some((r) => String(r._id) === String(rec._id)));

    // Instructor unpublishes -> enrolled student can no longer fetch it
    const unpubRes = mockRes();
    await liveSessionController.unpublishRecording(
        { params: { id: rec._id.toString() }, user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' } },
        unpubRes
    );
    assert.strictEqual(unpubRes.statusCode, 200);
    assert.strictEqual(unpubRes.body.data.isPublished, false);

    const hiddenCourseRecRes = mockRes();
    await liveSessionController.getRecordingsByCourse(
        { params: { courseId: COURSE._id.toString() }, user: { id: ENROLLED_STUDENT._id.toString(), assignedRole: 'Student' } },
        hiddenCourseRecRes
    );
    assert.strictEqual(hiddenCourseRecRes.body.data.length, 0);

    // Admin republishes -> becomes visible again
    const pubRes = mockRes();
    await liveSessionController.publishRecording(
        { params: { id: rec._id.toString() }, user: { id: ADMIN._id.toString(), assignedRole: 'Admin' } },
        pubRes
    );
    assert.strictEqual(pubRes.statusCode, 200);
    assert.strictEqual(pubRes.body.data.isPublished, true);
    assert.strictEqual(pubRes.body.data.status, 'published');

    // Delete cleans up local video file and DB record
    const delRes = mockRes();
    await liveSessionController.deleteRecording(
        { params: { id: rec._id.toString() }, user: { id: ADMIN._id.toString(), assignedRole: 'Admin' } },
        delRes
    );
    assert.strictEqual(delRes.statusCode, 200);
    assert.strictEqual(fs.existsSync(rec.localFilePath), false);
});

test('2. Automatic cloud upload retries on transient error and derives thumbnail', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'demo_cloud';
    process.env.CLOUDINARY_API_KEY = 'demo_key';
    process.env.CLOUDINARY_API_SECRET = 'demo_secret';

    let calls = 0;
    cloudinaryService.uploadBuffer = async () => {
        calls += 1;
        if (calls === 1) {
            throw new Error('Transient 503 upload failure');
        }
        return {
            secure_url: 'https://res.cloudinary.com/demo_cloud/video/upload/v1/live-recordings/class1.mp4',
            bytes: 2048,
            duration: 95,
            original_filename: 'class1'
        };
    };

    const session = await LiveSession.create({
        courseRef: COURSE._id,
        instructorRef: INSTRUCTOR._id,
        title: 'Lecture 2: Replication',
        startTime: new Date(),
        durationMinutes: 45,
        platform: 'Zoom',
        meetingLink: 'https://zoom.us/j/123456',
        status: 'live',
        recordingStatus: 'recording'
    });

    const videoBuffer = Buffer.from('FAKE_WEBM_BINARY_PAYLOAD');
    const upRes = mockRes();
    await liveSessionController.uploadRecording(
        {
            params: { id: session._id.toString() },
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            file: { buffer: videoBuffer, originalname: 'class1.webm', mimetype: 'video/webm', size: videoBuffer.length },
            body: { duration: '95' }
        },
        upRes
    );

    assert.strictEqual(upRes.statusCode, 200);
    assert.strictEqual(calls, 2, 'Expected automatic retry after transient cloud failure');
    const rec = upRes.body.data.recording;
    createdRecordingFiles.push(rec.localFilePath);

    assert.strictEqual(rec.status, 'published');
    assert.strictEqual(rec.storageProvider, 'cloudinary');
    assert.strictEqual(rec.videoUrl, 'https://res.cloudinary.com/demo_cloud/video/upload/v1/live-recordings/class1.mp4');
    assert.ok(rec.thumbnailUrl.includes('/video/upload/so_2,w_640,h_360,c_fill/'));
    assert.ok(rec.thumbnailUrl.endsWith('.jpg'));
    assert.strictEqual(rec.uploadProgress, 100);
});

test('3. Instructor Zoom PMI saves once and auto-fills on Zoom link generation', async () => {
    delete process.env.ZOOM_ACCOUNT_ID;
    delete process.env.ZOOM_CLIENT_ID;
    delete process.env.ZOOM_CLIENT_SECRET;

    const saveRes = mockRes();
    await liveSessionController.saveZoomPmi(
        {
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            body: { zoomPersonalMeetingUrl: 'https://us05web.zoom.us/j/5551234567', zoomPersonalMeetingPassword: 'emare' }
        },
        saveRes
    );
    assert.strictEqual(saveRes.statusCode, 200);

    const statusRes = mockRes();
    await liveSessionController.getIntegrationStatus(
        { user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' } },
        statusRes
    );
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(statusRes.body.data.zoomPersonalMeetingUrl, 'https://us05web.zoom.us/j/5551234567');

    const genRes = mockRes();
    await liveSessionController.generateSessionMeetingLink(
        {
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            body: { platform: 'Zoom', title: 'Live Zoom Workshop' }
        },
        genRes
    );
    assert.strictEqual(genRes.statusCode, 200);
    assert.strictEqual(genRes.body.data.url, 'https://us05web.zoom.us/j/5551234567');
    assert.strictEqual(genRes.body.data.password, 'emare');
    assert.strictEqual(genRes.body.data.source, 'pmi');

    // Clear PMI -> Zoom Generate Link still succeeds with instant fallback room
    await User.findByIdAndUpdate(INSTRUCTOR._id, { zoomPersonalMeetingUrl: '' });
    const fallbackRes = mockRes();
    await liveSessionController.generateSessionMeetingLink(
        {
            user: { id: INSTRUCTOR._id.toString(), assignedRole: 'Instructor' },
            body: { platform: 'Zoom', title: 'Live Zoom Fallback Workshop' }
        },
        fallbackRes
    );
    assert.strictEqual(fallbackRes.statusCode, 200);
    assert.ok(/^https:\/\/meet\.jit\.si\//.test(fallbackRes.body.data.url));
    assert.strictEqual(fallbackRes.body.data.source, 'instant_room');
});

test('4. Multer accepts MediaRecorder video/webm;codecs=vp8,opus chunks & videos and returns 400 on invalid types', async () => {
    const app = express();
    app.post('/chunk', uploadRecordingChunk.single('chunk'), (req, res) => {
        res.status(200).json({ ok: true, size: req.file?.buffer?.length || 0, name: req.file?.originalname });
    });
    app.post('/video', uploadVideo.single('recording'), (req, res) => {
        res.status(200).json({ ok: true, size: req.file?.buffer?.length || 0, name: req.file?.originalname });
    });
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
        const postMultipart = async (endpoint, fieldName, filename, partContentType, bodyText) => {
            const boundary = '----EmareTestBoundary12345';
            const payload = Buffer.from(
                `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
                `Content-Type: ${partContentType}\r\n\r\n` +
                `${bodyText}\r\n` +
                `--${boundary}--\r\n`,
                'utf8'
            );
            const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
                body: payload
            });
            return { status: res.status, json: await res.json() };
        };

        // Chrome MediaRecorder sends Content-Type: video/webm;codecs=vp8,opus which busboy parses as text/plain
        const chunkRes = await postMultipart('/chunk', 'chunk', 'chunk-0.webm', 'video/webm;codecs=vp8,opus', 'WEBM_CHUNK');
        assert.strictEqual(chunkRes.status, 200);
        assert.strictEqual(chunkRes.json.ok, true);
        assert.strictEqual(chunkRes.json.size, 10);

        const videoRes = await postMultipart('/video', 'recording', 'recording.webm', 'video/webm;codecs=vp8,opus', 'WEBM_FULL');
        assert.strictEqual(videoRes.status, 200);
        assert.strictEqual(videoRes.json.ok, true);
        assert.strictEqual(videoRes.json.size, 9);

        // Truly unsupported file types should return 400 Bad Request, never 500 Internal Server Error
        const invalidRes = await postMultipart('/video', 'recording', 'notes.txt', 'text/plain', 'not a video');
        assert.strictEqual(invalidRes.status, 400);
        assert.strictEqual(invalidRes.json.success, false);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
