const assert = require('assert');
const fs = require('fs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { test, before, after } = require('node:test');

const User = require('../models/User');
const Course = require('../models/Course');
const Certificate = require('../models/Certificate');
const {
    generateCertificatePdf,
    resolveVerificationBaseUrl,
    getLanIp
} = require('../services/certificateService');
const certificateController = require('../controllers/certificateController');

let mongod;
const origFrontendUrl = process.env.FRONTEND_URL;

const mockReq = ({ params = {}, query = {}, headers = {}, host = '127.0.0.1:5000' } = {}) => ({
    params,
    query,
    ip: '127.0.0.1',
    protocol: 'http',
    get: (name) => {
        const key = name.toLowerCase();
        if (key === 'host') return host;
        return headers[key] || '';
    }
});

const mockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        redirectStatus: null,
        redirectUrl: null
    };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (p) => { res.body = p; return res; };
    res.send = (p) => { res.body = p; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    res.redirect = (statusOrUrl, maybeUrl) => {
        if (typeof statusOrUrl === 'number') {
            res.redirectStatus = statusOrUrl;
            res.redirectUrl = maybeUrl;
        } else {
            res.redirectStatus = 302;
            res.redirectUrl = statusOrUrl;
        }
        return res;
    };
    return res;
};

before(async () => {
    mongod = await MongoMemoryServer.create({ instance: { startupTimeout: 60000 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'test_cert_verify' });

    const student = await User.create({
        fullName: 'Test Learner',
        accountEmail: 'learner-cert@test.com',
        securedPassword: 'x'.repeat(60),
        assignedRole: 'Student',
        isEmailVerified: true
    });
    const instructor = await User.create({
        fullName: 'Test Instructor',
        accountEmail: 'inst-cert@test.com',
        securedPassword: 'x'.repeat(60),
        assignedRole: 'Instructor',
        isEmailVerified: true
    });
    const course = await Course.create({
        courseTitle: 'Full Stack Verification',
        descriptionText: 'Testing certificate QR verification end to end',
        technicalCategory: 'Web Coding',
        estimatedDurationHours: 10,
        creatorRef: instructor._id,
        assignedInstructorRef: instructor._id
    });

    await Certificate.create({
        certificateId: 'EMARE-CERT-2026-888001',
        certificateNumber: 'EMARE-CERT-2026-888001',
        studentRef: student._id,
        courseRef: course._id,
        status: 'Issued'
    });

    await Certificate.create({
        certificateId: 'EMARE-CERT-2026-888002',
        certificateNumber: 'EMARE-CERT-2026-888002',
        studentRef: student._id,
        courseRef: course._id.toString() === course._id.toString() ? new mongoose.Types.ObjectId() : course._id,
        status: 'Revoked',
        metadata: { courseName: 'Revoked Course' }
    });
});

after(async () => {
    if (origFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = origFrontendUrl;
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
});

test('resolveVerificationBaseUrl replaces localhost with LAN IP when available', () => {
    process.env.FRONTEND_URL = 'http://localhost:5173';
    const resolved = resolveVerificationBaseUrl(mockReq({ headers: { origin: 'http://localhost:5173' } }));
    const lanIp = getLanIp();
    if (lanIp) {
        assert.strictEqual(resolved, `http://${lanIp}:5173`);
    }
    const prod = resolveVerificationBaseUrl(mockReq({ headers: { origin: 'https://asamnew-emare-elearning.vercel.app' } }));
    assert.strictEqual(prod, 'https://asamnew-emare-elearning.vercel.app');
});

test('generateCertificatePdf uses passed verificationBaseUrl and avoids localhost in QR URL', async () => {
    const result = await generateCertificatePdf({
        studentName: 'Test Learner',
        courseName: 'Full Stack Verification',
        issueDate: new Date(),
        certificateId: 'EMARE-CERT-2026-888999',
        verificationBaseUrl: 'http://localhost:5173'
    });
    try {
        const lanIp = getLanIp();
        if (lanIp) {
            assert.ok(!result.verifyUrl.includes('localhost'), `Expected non-localhost URL, got ${result.verifyUrl}`);
        }
        assert.ok(result.verifyUrl.endsWith('/verify-certificate/EMARE-CERT-2026-888999'));
        assert.ok(fs.existsSync(result.filePath));
    } finally {
        if (fs.existsSync(result.filePath)) fs.unlinkSync(result.filePath);
    }
});

test('verify endpoint returns certificate details case-insensitively and handles revoked/missing IDs', async () => {
    const res1 = mockRes();
    await certificateController.verify(mockReq({ params: { certificateId: 'emare-cert-2026-888001' } }), res1);
    assert.strictEqual(res1.statusCode, 200);
    assert.strictEqual(res1.body.valid, true);
    assert.strictEqual(res1.body.data.studentName, 'Test Learner');
    assert.strictEqual(res1.body.data.course, 'Full Stack Verification');

    const resRevoked = mockRes();
    await certificateController.verify(mockReq({ params: { certificateId: 'EMARE-CERT-2026-888002' } }), resRevoked);
    assert.strictEqual(resRevoked.statusCode, 200);
    assert.strictEqual(resRevoked.body.valid, false);
    assert.strictEqual(resRevoked.body.data.status, 'Revoked');
    assert.strictEqual(resRevoked.body.data.course, 'Revoked Course');

    const resMissing = mockRes();
    await certificateController.verify(mockReq({ params: { certificateId: 'EMARE-CERT-2026-000000' } }), resMissing);
    assert.strictEqual(resMissing.statusCode, 404);
    assert.strictEqual(resMissing.body.valid, false);
});

test('verifyPage renders HTML when format=html and 302 redirects to frontend otherwise', async () => {
    process.env.FRONTEND_URL = 'https://asamnew-emare-elearning.vercel.app';
    const resRedirect = mockRes();
    await certificateController.verifyPage(mockReq({ params: { certificateId: 'EMARE-CERT-2026-888001' } }), resRedirect);
    assert.strictEqual(resRedirect.redirectStatus, 302);
    assert.strictEqual(resRedirect.redirectUrl, 'https://asamnew-emare-elearning.vercel.app/verify-certificate/EMARE-CERT-2026-888001');

    const resHtml = mockRes();
    await certificateController.verifyPage(mockReq({ params: { certificateId: 'EMARE-CERT-2026-888001' }, query: { format: 'html' } }), resHtml);
    assert.strictEqual(resHtml.headers['Content-Type'], 'text/html');
    assert.ok(resHtml.body.includes('TEST LEARNER'));
    assert.ok(resHtml.body.includes('Full Stack Verification'));
});
