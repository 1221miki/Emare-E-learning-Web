const fs = require('fs');
const path = require('path');
const LiveSession = require('../models/LiveSession');
const LiveRecording = require('../models/LiveRecording');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const User = require('../models/User');
const Notification = require('../models/Notification');
const meetingService = require('../services/meetingService');
const { uploadVideo } = require('../services/localStorageService');
const cloudinaryService = require('../services/cloudinaryService');
const recordingService = require('../services/recordingService');

const generateJitsiLink = (title) => {
    const slug = `${(title || 'emare-live-session')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '')
        .slice(0, 24) || 'emare-live-session'}-${Date.now().toString(36)}`;
    return `https://meet.jit.si/${slug}`;
};

const generateGoogleMeetLink = () => {
    const chars = 'abcdefghijklmnopqrstuvwxyz';
    const r = (len) => Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `https://meet.google.com/${r(3)}-${r(4)}-${r(3)}`;
};

const isValidHttpUrl = (value) => {
    try {
        const u = new URL(String(value).trim());
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
        return false;
    }
};

const ZOOM_ENV_VARS = ['ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'];

const missingZoomEnv = () => ZOOM_ENV_VARS.filter((name) => !process.env[name]);

const isValidZoomUrl = (value) => {
    if (!isValidHttpUrl(value)) return false;
    try {
        const u = new URL(String(value).trim());
        return /(^|\.)zoom\.us$/i.test(u.hostname);
    } catch {
        return false;
    }
};

const notifyEnrolledStudents = async (courseId, notificationData) => {
    try {
        const enrollments = await Enrollment.find({ courseRef: courseId }).select('studentRef');
        const studentIds = enrollments.map(e => e.studentRef);
        
        if (studentIds.length > 0) {
            const notifications = studentIds.map(studentId => ({
                recipientRef: studentId,
                userRef: studentId,
                ...notificationData
            }));
            await Notification.insertMany(notifications);
        }
        
        return studentIds;
    } catch (err) {
        console.error('Failed to notify students:', err);
        return [];
    }
};

const { getIO } = require('../utils/socketRegistry');

const emitToCourse = (courseId, event, data) => {
    const io = getIO();
    if (io) {
        io.to(`course:${courseId}`).emit(event, data);
    }
};

exports.getIntegrationStatus = async (req, res) => {
    try {
        const zoomConfigured = await meetingService.providerConfigured('zoom');
        const userDoc = req.user?.id
            ? await User.findById(req.user.id).select('zoomPersonalMeetingUrl zoomPersonalMeetingPassword').lean()
            : null;
        res.status(200).json({
            success: true,
            data: {
                zoomConfigured,
                zoomMissingEnv: missingZoomEnv(),
                zoomPersonalMeetingUrl: userDoc?.zoomPersonalMeetingUrl || '',
                zoomPersonalMeetingPassword: userDoc?.zoomPersonalMeetingPassword || ''
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.saveZoomPmi = async (req, res) => {
    try {
        const rawUrl = String(req.body?.zoomPersonalMeetingUrl || '').trim();
        const rawPass = String(req.body?.zoomPersonalMeetingPassword || '').trim();

        if (!rawUrl) {
            await User.findByIdAndUpdate(req.user.id, {
                zoomPersonalMeetingUrl: '',
                zoomPersonalMeetingPassword: ''
            });
            return res.status(200).json({
                success: true,
                data: { zoomPersonalMeetingUrl: '', zoomPersonalMeetingPassword: '' },
                message: 'Saved Zoom Personal Meeting link cleared.'
            });
        }

        if (!isValidZoomUrl(rawUrl)) {
            return res.status(400).json({
                success: false,
                message: 'Please enter a valid Zoom URL (for example https://zoom.us/j/1234567890).'
            });
        }

        await User.findByIdAndUpdate(req.user.id, {
            zoomPersonalMeetingUrl: rawUrl,
            zoomPersonalMeetingPassword: rawPass
        });

        res.status(200).json({
            success: true,
            data: {
                zoomPersonalMeetingUrl: rawUrl,
                zoomPersonalMeetingPassword: rawPass
            },
            message: 'Default Zoom Personal Meeting link saved.'
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.generateSessionMeetingLink = async (req, res) => {
    try {
        const { platform, title = '', startTime, durationMinutes } = req.body || {};
        const normalizedPlatform = ['Zoom', 'Google Meet', 'Jitsi Meet', 'Custom'].includes(platform)
            ? platform
            : 'Jitsi Meet';

        if (normalizedPlatform === 'Custom') {
            return res.status(400).json({
                success: false,
                code: 'MANUAL_LINK_REQUIRED',
                message: 'Custom meetings use a manually entered link. Paste any valid meeting URL in the Meeting Link field.'
            });
        }

        if (normalizedPlatform === 'Google Meet') {
            return res.status(200).json({
                success: true,
                data: { url: generateGoogleMeetLink(), provider: 'googleMeet', generated: true }
            });
        }

        if (normalizedPlatform === 'Jitsi Meet') {
            return res.status(200).json({
                success: true,
                data: { url: generateJitsiLink(title), provider: 'jitsi', generated: true }
            });
        }

        let start = null;
        let end = null;
        if (startTime) {
            start = new Date(startTime);
            if (start.toString() === 'Invalid Date') {
                return res.status(400).json({ success: false, code: 'BAD_START_TIME', message: 'Please enter a valid start time before generating a meeting link.' });
            }
            end = new Date(start.getTime() + Math.max(1, Number(durationMinutes) || 60) * 60000);
        }

        if (normalizedPlatform === 'Zoom') {
            if (!await meetingService.providerConfigured('zoom')) {
                const userDoc = req.user?.id
                    ? await User.findById(req.user.id).select('zoomPersonalMeetingUrl zoomPersonalMeetingPassword').lean()
                    : null;
                if (userDoc?.zoomPersonalMeetingUrl && isValidZoomUrl(userDoc.zoomPersonalMeetingUrl)) {
                    return res.status(200).json({
                        success: true,
                        data: {
                            url: userDoc.zoomPersonalMeetingUrl,
                            password: userDoc.zoomPersonalMeetingPassword || '',
                            provider: 'zoom',
                            generated: true,
                            source: 'pmi'
                        }
                    });
                }
                return res.status(200).json({
                    success: true,
                    data: {
                        url: generateJitsiLink(title),
                        provider: 'jitsi',
                        generated: true,
                        fallback: true,
                        source: 'instant_room',
                        note: 'Instant live room generated automatically (Zoom OAuth keys are not configured on the server yet).'
                    }
                });
            }
            try {
                const result = await meetingService.generateMeetingUrl({
                    provider: 'zoom',
                    title,
                    startDate: start ? start.toISOString() : undefined,
                    endDate: end ? end.toISOString() : undefined,
                    allowFallback: false
                });
                if (!result.url || !/^https:\/\/(us\w*\.)?zoom\.us\//.test(result.url)) {
                    throw new Error('Zoom did not return a valid meeting link.');
                }
                return res.status(200).json({
                    success: true,
                    data: { url: result.url, provider: 'zoom', generated: true, source: 'zoom_api' }
                });
            } catch (zoomErr) {
                console.warn('Zoom API fallback notice:', zoomErr?.message);
                return res.status(200).json({
                    success: true,
                    data: {
                        url: generateJitsiLink(title),
                        provider: 'jitsi',
                        generated: true,
                        fallback: true,
                        source: 'instant_room',
                        note: 'Instant live room generated automatically because the Zoom API was unavailable.'
                    }
                });
            }
        }
    } catch (err) {
        if (err.code === 'PROVIDER_NOT_CONFIGURED') {
            const missing = missingZoomEnv();
            return res.status(400).json({ success: false, code: 'ZOOM_NOT_CONFIGURED', missing, message: `Zoom is not configured on this server. Missing backend/.env settings: ${missing.join(', ')}.` });
        }
        console.error('Live session meeting link generation error:', err && err.message);
        return res.status(500).json({
            success: false,
            message: (err && err.userMessage) ||
                'The meeting provider failed to create a link. Please try again, or paste an existing meeting link manually.'
        });
    }
};

exports.getCourseSessions = async (req, res) => {
    try {
        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: req.params.courseId });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
        }

        const sessions = await LiveSession.find({ courseRef: req.params.courseId })
            .populate('instructorRef', 'fullName')
            .sort('startTime');
            
        res.status(200).json({ success: true, data: sessions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getMyLiveSessions = async (req, res) => {
    try {
        let sessions = [];

        if (req.user.assignedRole === 'Student') {
            const enrollments = await Enrollment.find({ studentRef: req.user.id }).select('courseRef');
            const courseIds = enrollments.map(e => e.courseRef).filter(Boolean);
            if (courseIds.length > 0) {
                sessions = await LiveSession.find({ courseRef: { $in: courseIds } })
                    .populate('instructorRef', 'fullName')
                    .populate('courseRef', 'courseTitle')
                    .sort('startTime');
            }
        } else if (req.user.assignedRole === 'Instructor') {
            sessions = await LiveSession.find({ instructorRef: req.user.id })
                .populate('instructorRef', 'fullName')
                .populate('courseRef', 'courseTitle')
                .sort('startTime');
        } else {
            sessions = await LiveSession.find()
                .populate('instructorRef', 'fullName')
                .populate('courseRef', 'courseTitle')
                .sort('startTime');
        }

        res.status(200).json({ success: true, data: sessions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getUpcomingSessions = async (req, res) => {
    try {
        const now = new Date();
        const sessions = await LiveSession.find({ startTime: { $gte: now }, status: { $ne: 'cancelled' } })
            .populate('instructorRef', 'fullName')
            .populate('courseRef', 'courseTitle publicationState')
            .sort('startTime')
            .limit(10);

        const published = sessions
            .filter(s => s.courseRef && ['Published', 'Active'].includes(s.courseRef.publicationState))
            .slice(0, 6);

        const data = published.map(s => {
            const obj = s.toObject();
            const isReserved = req.user
                ? (s.reservations || []).some(r => r.userRef && r.userRef.toString() === req.user.id)
                : false;
            return { ...obj, isReserved };
        });

        res.status(200).json({ success: true, count: data.length, data });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getStudentUpcomingSessions = async (req, res) => {
    try {
        const enrollments = await Enrollment.find({ studentRef: req.user.id }).select('courseRef');
        const courseIds = enrollments.map(e => e.courseRef).filter(Boolean);
        const now = new Date();

        const sessions = await LiveSession.find({ 
            courseRef: { $in: courseIds }, 
            status: 'upcoming',
            startTime: { $gte: now }
        })
            .populate('instructorRef', 'fullName')
            .populate('courseRef', 'courseTitle')
            .sort('startTime');

        res.status(200).json({ success: true, data: sessions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getStudentLiveSessions = async (req, res) => {
    try {
        const enrollments = await Enrollment.find({ studentRef: req.user.id }).select('courseRef');
        const courseIds = enrollments.map(e => e.courseRef).filter(Boolean);
        const now = new Date();

        const sessions = await LiveSession.find({ 
            courseRef: { $in: courseIds }, 
            status: 'live'
        })
            .populate('instructorRef', 'fullName')
            .populate('courseRef', 'courseTitle')
            .sort('startTime');

        res.status(200).json({ success: true, data: sessions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.createLiveSession = async (req, res) => {
    try {
        const { title, platform = 'Jitsi Meet', meetingLink, ...rest } = req.body;
        const normalizedPlatform = ['Zoom', 'Google Meet', 'Jitsi Meet', 'Custom'].includes(platform) ? platform : 'Jitsi Meet';

        let resolvedLink = (meetingLink || '').trim();
        if (!resolvedLink && normalizedPlatform === 'Jitsi Meet') {
            resolvedLink = generateJitsiLink(title);
        } else if (!resolvedLink && normalizedPlatform === 'Google Meet') {
            resolvedLink = generateGoogleMeetLink();
        } else if (!resolvedLink && normalizedPlatform === 'Zoom') {
            if (await meetingService.providerConfigured('zoom')) {
                try {
                    const start = rest.startTime ? new Date(rest.startTime) : new Date();
                    const end = new Date(start.getTime() + Math.max(1, Number(rest.durationMinutes) || 60) * 60000);
                    const zoomRes = await meetingService.generateMeetingUrl({
                        provider: 'zoom',
                        title,
                        startDate: start.toISOString(),
                        endDate: end.toISOString(),
                        allowFallback: true
                    });
                    resolvedLink = zoomRes.url;
                } catch {
                    resolvedLink = generateJitsiLink(title);
                }
            } else {
                const userDoc = await User.findById(req.user.id).select('zoomPersonalMeetingUrl').lean();
                resolvedLink = (userDoc?.zoomPersonalMeetingUrl && isValidZoomUrl(userDoc.zoomPersonalMeetingUrl))
                    ? userDoc.zoomPersonalMeetingUrl
                    : generateJitsiLink(title);
            }
        }
        if (!resolvedLink) {
            return res.status(400).json({
                success: false,
                message: `A meeting link is required for ${normalizedPlatform} sessions. Generate one automatically or paste a valid URL.`
            });
        }
        if (!isValidHttpUrl(resolvedLink)) {
            return res.status(400).json({
                success: false,
                message: 'The meeting link must be a valid http(s) URL.'
            });
        }

        // Persist instructor's Zoom PMI automatically on first Zoom session if requested or not set yet
        if (normalizedPlatform === 'Zoom' && isValidZoomUrl(resolvedLink) && req.body.saveAsDefaultZoom !== false) {
            const currentUser = await User.findById(req.user.id).select('zoomPersonalMeetingUrl').lean();
            if (!currentUser?.zoomPersonalMeetingUrl || req.body.saveAsDefaultZoom === true) {
                await User.findByIdAndUpdate(req.user.id, {
                    zoomPersonalMeetingUrl: resolvedLink,
                    ...(rest.meetingPassword ? { zoomPersonalMeetingPassword: String(rest.meetingPassword).trim() } : {})
                }).catch(() => {});
            }
        }

        const PLATFORM_TO_PROVIDER = {
            'Zoom': 'zoom',
            'Google Meet': 'googleMeet',
            'Jitsi Meet': 'jitsi',
            'Custom': 'custom'
        };

        const session = await LiveSession.create({
            ...rest,
            title,
            platform: normalizedPlatform,
            meetingLink: resolvedLink,
            meetingProvider: rest.meetingProvider || PLATFORM_TO_PROVIDER[normalizedPlatform],
            instructorRef: req.user.id,
            status: 'upcoming',
            isLive: false,
            recordingStatus: 'not_started'
        });

        await notifyEnrolledStudents(session.courseRef, {
            type: 'event',
            title: 'New Live Session Scheduled',
            message: `A new live session "${session.title}" has been scheduled for your course.`,
            link: `/live-sessions?course=${session.courseRef}`,
            metadata: { liveSessionId: session._id, courseId: session.courseRef }
        });

        emitToCourse(session.courseRef, 'liveSessionCreated', { session });

        res.status(201).json({ success: true, data: session });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

exports.getLiveSessionById = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id)
            .populate('instructorRef', 'fullName avatarUrl')
            .populate('courseRef', 'courseTitle');
        
        if (!session) {
            return res.status(404).json({ success: false, message: 'Live session not found' });
        }

        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: session.courseRef });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
        } else if (req.user.assignedRole === 'Instructor') {
            if (session.instructorRef._id.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
                return res.status(403).json({ success: false, message: 'Not authorized' });
            }
        }

        res.status(200).json({ success: true, data: session });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.updateLiveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id);
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const allowedUpdates = ['title', 'description', 'startTime', 'durationMinutes', 'platform', 'meetingLink', 'meetingPassword', 'meetingProvider', 'meetingProviderId'];
        const updates = {};
        allowedUpdates.forEach(field => {
            if (req.body[field] !== undefined) updates[field] = req.body[field];
        });

        if (updates.meetingLink && !isValidHttpUrl(updates.meetingLink)) {
            return res.status(400).json({ success: false, message: 'Invalid meeting link URL' });
        }

        Object.assign(session, updates);
        await session.save();

        emitToCourse(session.courseRef, 'liveSessionUpdated', { session });

        res.status(200).json({ success: true, data: session });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

exports.deleteLiveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id);
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const courseId = session.courseRef;
        await session.deleteOne();

        await LiveRecording.deleteMany({ liveSession: session._id });

        emitToCourse(courseId, 'liveSessionDeleted', { sessionId: req.params.id });

        res.status(200).json({ success: true, data: {} });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.reserveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id);
        if (!session) return res.status(404).json({ success: false, message: 'Live session not found.' });

        const alreadyReserved = (session.reservations || []).some(r => r.userRef && r.userRef.toString() === req.user.id);
        if (!alreadyReserved) {
            session.reservations = session.reservations || [];
            session.reservations.push({ userRef: req.user.id });
            await session.save();
        }

        const populated = await LiveSession.findById(session._id)
            .populate('instructorRef', 'fullName')
            .populate('courseRef', 'courseTitle');
        res.status(200).json({ success: true, data: { ...populated.toObject(), isReserved: true } });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.markLiveSessionAttendance = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id);
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: session.courseRef });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
        }

        const alreadyMarked = (session.attendance || []).some(entry => entry.userRef && entry.userRef.toString() === req.user.id);
        if (alreadyMarked) {
            return res.status(200).json({ success: true, data: session, message: 'Attendance already recorded.' });
        }

        session.attendance = session.attendance || [];
        session.attendance.push({
            userRef: req.user.id,
            fullName: req.user.fullName || req.user.accountEmail,
            checkedInAt: new Date()
        });

        await session.save();
        res.status(200).json({ success: true, data: session });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.startLiveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle').populate('instructorRef', 'fullName');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef._id.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can start the meeting' });
        }

        if (session.status === 'live') {
            return res.status(400).json({ success: false, message: 'Session is already live' });
        }

        if (session.status === 'ended') {
            return res.status(400).json({ success: false, message: 'Session has already ended' });
        }

        session.status = 'live';
        session.isLive = true;
        session.actualStartTime = new Date();
        await session.save();

        // Automatically start recording when instructor starts the live class
        recordingService.cancelAutoFinalizeOnReconnect(session.instructorRef?._id || session.instructorRef);
        const autoRecording = await recordingService.ensureRecordingStarted(session, session.actualStartTime);

        await notifyEnrolledStudents(session.courseRef._id, {
            type: 'event',
            title: 'Live Class Started',
            message: `The live session "${session.title}" has started! Join now.`,
            link: `/live-sessions/${session._id}/join`,
            metadata: { liveSessionId: session._id, courseId: session.courseRef._id, action: 'join' }
        });

        emitToCourse(session.courseRef._id, 'liveSessionStarted', { 
            sessionId: session._id, 
            title: session.title,
            meetingLink: session.meetingLink,
            courseId: session.courseRef._id,
            recordingStatus: 'recording',
            recordingId: autoRecording._id,
            recordingCode: autoRecording.recordingCode
        });

        emitToCourse(session.courseRef._id, 'recordingStatusChanged', {
            sessionId: session._id,
            recordingId: autoRecording._id,
            recordingCode: autoRecording.recordingCode,
            courseId: session.courseRef._id,
            status: 'recording',
            progress: 0
        });

        res.status(200).json({
            success: true,
            data: session,
            recording: autoRecording,
            message: 'Live session started and automatic recording is active'
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.endLiveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id)
            .populate('courseRef', 'courseTitle')
            .populate('instructorRef', 'fullName');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (session.instructorRef._id.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can end the meeting' });
        }

        // If already ended, return existing session with recording (handle duplicate requests safely)
        if (session.status === 'ended') {
            let recording = session.recording?.recordingId
                ? await LiveRecording.findById(session.recording.recordingId)
                : null;
            
            return res.status(200).json({
                success: true,
                data: session,
                recording: recording || null,
                message: 'Session already ended.'
            });
        }

        const now = new Date();
        recordingService.cancelAutoFinalizeOnReconnect(session.instructorRef?._id || session.instructorRef);

        session.status = 'ended';
        session.isLive = false;
        session.actualEndTime = now;
        session.recordingStatus = 'processing';
        await session.save();

        // Ensure a real LiveRecording metadata record exists (never copy meeting join links)
        let recording = session.recording?.recordingId
            ? await LiveRecording.findById(session.recording.recordingId)
            : await LiveRecording.findOne({ liveSession: session._id });

        if (!recording) {
            recording = await recordingService.ensureRecordingStarted(session, session.actualStartTime || now);
        }

        const elapsedSec = session.actualStartTime
            ? Math.max(1, Math.round((now - new Date(session.actualStartTime)) / 1000))
            : (session.durationMinutes ? session.durationMinutes * 60 : 0);

        recording.status = 'processing';
        recording.recordingEndTime = now;
        recording.duration = Number(req.body?.duration) || recording.duration || elapsedSec;
        await recording.save();

        session.recordingStatus = 'processing';
        if (!session.recording) session.recording = {};
        session.recording.recordingId = recording._id;
        session.recording.recordingCode = recording.recordingCode;
        session.recording.recordingEndTime = now;
        session.recording.duration = recording.duration;
        session.recording.uploadStatus = 'uploading';
        session.recording.uploadProgress = 10;
        await session.save();

        emitToCourse(session.courseRef._id, 'recordingStatusChanged', {
            sessionId: session._id,
            recordingId: recording._id,
            recordingCode: recording.recordingCode,
            courseId: session.courseRef._id,
            status: 'processing',
            progress: 10
        });

        const io = getIO();
        let zoomCloudUrl = '';
        if (session.platform === 'Zoom' && session.meetingProviderId) {
            const zoomRec = await meetingService.fetchZoomCloudRecording(session.meetingProviderId);
            zoomCloudUrl = zoomRec?.playUrl || zoomRec?.downloadUrl || '';
        }

        const hasRecordedMedia = recordingService.hasSessionChunks(session._id) ||
            (recording.localFilePath && fs.existsSync(recording.localFilePath)) ||
            Boolean(zoomCloudUrl);

        if (hasRecordedMedia) {
            if (req.body?.awaitUpload === true) {
                const finalized = await recordingService.finalizeAndUploadRecording({
                    sessionId: session._id,
                    recordingId: recording._id,
                    duration: recording.duration,
                    io,
                    zoomCloudUrl
                });
                recording = finalized.recording;
            } else {
                recordingService.finalizeAndUploadRecording({
                    sessionId: session._id,
                    recordingId: recording._id,
                    duration: recording.duration,
                    io,
                    zoomCloudUrl
                }).catch((err) => {
                    console.error('[endLiveSession] Background recording finalization error:', err.message);
                });
            }
        } else {
            // Allow up to 20s for a racing browser /auto-save request to deliver the full WebM blob
            const recId = recording._id;
            const sessId = session._id;
            const graceTimer = setTimeout(async () => {
                try {
                    const latest = await LiveRecording.findById(recId);
                    if (latest && latest.status === 'processing' && !latest.videoUrl && !recordingService.hasSessionChunks(sessId)) {
                        await recordingService.finalizeAndUploadRecording({
                            sessionId: sessId,
                            recordingId: recId,
                            io: getIO()
                        }).catch(() => {});
                    }
                } catch {
                    // non-fatal
                }
            }, 20000);
            if (typeof graceTimer.unref === 'function') graceTimer.unref();
        }

        // Notify enrolled students
        await notifyEnrolledStudents(session.courseRef._id, {
            type: 'event',
            title: 'Live Session Ended',
            message: `The session "${session.title}" has ended. Recording is processing and will appear shortly.`,
            link: `/student/dashboard?tab=live`,
            metadata: { sessionId: session._id, courseId: session.courseRef._id, recordingId: recording._id, action: 'session-ended' }
        });

        emitToCourse(session.courseRef._id, 'liveSessionEnded', {
            sessionId: session._id,
            courseId: session.courseRef._id,
            recordingId: recording._id,
            recordingStatus: session.recordingStatus
        });

        res.status(200).json({
            success: true,
            data: session,
            recording,
            message: 'Live session ended. Recording is uploading automatically.'
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.joinLiveSession = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: session.courseRef });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
            
            if (session.status !== 'live') {
                return res.status(400).json({ success: false, message: 'Live session is not currently active' });
            }
        }

        const alreadyMarked = (session.attendance || []).some(entry => entry.userRef && entry.userRef.toString() === req.user.id);
        if (!alreadyMarked) {
            session.attendance = session.attendance || [];
            session.attendance.push({
                userRef: req.user.id,
                fullName: req.user.fullName || req.user.accountEmail,
                checkedInAt: new Date()
            });
            await session.save();
        }

        res.status(200).json({ 
            success: true, 
            data: { 
                meetingLink: session.meetingLink,
                meetingPassword: session.meetingPassword,
                platform: session.platform
            } 
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.startRecording = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle thumbnailUrl');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can start recording' });
        }

        const recording = await recordingService.ensureRecordingStarted(session, new Date());

        emitToCourse(session.courseRef._id, 'recordingStatusChanged', {
            sessionId: session._id,
            recordingId: recording._id,
            recordingCode: recording.recordingCode,
            courseId: session.courseRef._id,
            status: 'recording',
            progress: 0
        });

        res.status(200).json({ success: true, data: { session, recording }, message: 'Recording started' });
    } catch (err) {
        console.error('[startRecording] Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.stopRecording = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can stop recording' });
        }

        const now = new Date();
        session.recordingStatus = 'processing';
        if (!session.recording) session.recording = {};
        session.recording.recordingEndTime = now;

        let recording = session.recording?.recordingId
            ? await LiveRecording.findById(session.recording.recordingId)
            : null;

        if (recording) {
            recording.status = 'processing';
            recording.recordingEndTime = now;
            await recording.save();
        }

        await session.save();

        emitToCourse(session.courseRef._id, 'recordingStatusChanged', {
            sessionId: session._id,
            recordingId: recording?._id,
            courseId: session.courseRef._id,
            status: 'processing',
            progress: 10
        });

        if (recordingService.hasSessionChunks(session._id)) {
            recordingService.finalizeAndUploadRecording({
                sessionId: session._id,
                recordingId: recording?._id,
                io: getIO()
            }).catch((err) => {
                console.error('[stopRecording] Finalization error:', err.message);
            });
        }

        res.status(200).json({ success: true, data: { session, recording }, message: 'Recording stopped, processing...' });
    } catch (err) {
        console.error('[stopRecording] Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.uploadRecording = async (req, res) => {
    let session = null;
    try {
        session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle thumbnailUrl');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });
        
        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can upload recording' });
        }

        if (!req.file && !recordingService.hasSessionChunks(session._id)) {
            return res.status(400).json({ success: false, message: 'No recording file provided' });
        }

        const result = await recordingService.finalizeAndUploadRecording({
            sessionId: session._id,
            buffer: req.file?.buffer || null,
            fileName: req.file?.originalname || '',
            mimeType: req.file?.mimetype || 'video/webm',
            duration: Number(req.body?.duration) || 0,
            title: req.body?.title || '',
            description: req.body?.description || '',
            io: getIO()
        });

        res.status(200).json({
            success: true,
            data: result,
            message: 'Recording uploaded and published successfully'
        });
    } catch (err) {
        console.error('[uploadRecording] Error:', err);
        if (session) {
            session.recordingStatus = 'failed';
            if (!session.recording) session.recording = {};
            session.recording.uploadStatus = 'failed';
            await session.save().catch(() => {});

            if (session.recording?.recordingId) {
                await LiveRecording.updateOne(
                    { _id: session.recording.recordingId },
                    { status: 'failed', lastUploadError: err.message }
                ).catch(() => {});
            }
        }
        res.status(500).json({ success: false, message: err.message || 'Failed to save recording' });
    }
};

exports.getRecordingById = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id)
            .populate('instructor', 'fullName avatarUrl')
            .populate('course', 'courseTitle')
            .populate('liveSession', 'title startTime meetingLink platform recordingStatus');

        if (!recording) {
            return res.status(404).json({ success: false, message: 'Recording not found' });
        }

        // Access control: Only enrolled students can watch recordings securely
        if (req.user.assignedRole === 'Student') {
            const courseId = recording.course?._id || recording.course;
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: courseId });
            if (!isEnrolled) {
                return res.status(403).json({ 
                    success: false, 
                    message: 'You must be enrolled in this course to watch this recording.' 
                });
            }

            if (!recording.isPublished && recording.status !== 'ready' && recording.status !== 'available') {
                return res.status(403).json({ 
                    success: false, 
                    message: 'This recording is not yet ready or published.' 
                });
            }
        }

        res.status(200).json({ success: true, data: recording });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getSessionRecording = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: session.courseRef });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
        }

        if (!session.recording.recordingId) {
            return res.status(404).json({ success: false, message: 'No recording found for this session' });
        }

        const recording = await LiveRecording.findById(session.recording.recordingId);
        if (!recording) {
            return res.status(404).json({ success: false, message: 'Recording not found' });
        }

        if (req.user.assignedRole === 'Student' && !recording.isPublished) {
            return res.status(403).json({ success: false, message: 'Recording is not published yet' });
        }

        res.status(200).json({ success: true, data: recording });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getRecordingsByCourse = async (req, res) => {
    try {
        if (req.user.assignedRole === 'Student') {
            const isEnrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: req.params.courseId });
            if (!isEnrolled) return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
        }

        const query = { course: req.params.courseId };
        if (req.user.assignedRole === 'Student') {
            query.isPublished = true;
            query.status = { $in: ['published', 'ready', 'available'] };
        }

        const recordings = await LiveRecording.find(query)
            .populate('instructor', 'fullName avatarUrl')
            .populate('liveSession', 'title startTime meetingLink platform')
            .sort('-createdAt');

        res.status(200).json({ success: true, data: recordings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getStudentRecordings = async (req, res) => {
    try {
        const enrollments = await Enrollment.find({ studentRef: req.user.id }).select('courseRef');
        const courseIds = enrollments.map(e => e.courseRef).filter(Boolean);

        const recordings = await LiveRecording.find({ 
            course: { $in: courseIds },
            isPublished: true,
            status: { $in: ['published', 'ready', 'available'] }
        })
            .populate('instructor', 'fullName avatarUrl')
            .populate('course', 'courseTitle')
            .populate('liveSession', 'title startTime meetingLink platform')
            .sort('-createdAt');

        res.status(200).json({ success: true, data: recordings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.updateRecording = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id).populate('liveSession');
        if (!recording) return res.status(404).json({ success: false, message: 'Recording not found' });
        
        if (recording.instructor.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const allowedUpdates = ['title', 'description', 'thumbnailUrl', 'videoUrl', 'status'];
        allowedUpdates.forEach(field => {
            if (req.body[field] !== undefined) recording[field] = req.body[field];
        });

        if (req.body.videoUrl) {
            recording.status = 'available';
            recording.isPublished = true;
            if (!recording.publishedAt) recording.publishedAt = new Date();
        }

        await recording.save();

        if (recording.liveSession) {
            const session = await LiveSession.findById(recording.liveSession);
            if (session) {
                if (session.recording) {
                    session.recording.recordingUrl = recording.videoUrl;
                    session.recording.thumbnailUrl = recording.thumbnailUrl;
                    session.recording.uploadStatus = 'completed';
                }
                session.recordingStatus = 'available';
                await session.save();
            }
        }

        res.status(200).json({ success: true, data: recording });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

exports.publishRecording = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id).populate('course', 'courseTitle').populate('liveSession');
        if (!recording) return res.status(404).json({ success: false, message: 'Recording not found' });
        
        if (recording.instructor.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const hasPlayableMedia = Boolean(recording.videoUrl || recording.cloudUrl || recording.localFilePath);
        if (!hasPlayableMedia || ['recording', 'processing', 'uploading', 'failed'].includes(recording.status)) {
            return res.status(400).json({ success: false, message: 'Recording video is not ready to publish yet' });
        }

        recording.isPublished = true;
        recording.publishedAt = new Date();
        recording.status = 'published';
        await recording.save();

        if (recording.liveSession) {
            const session = await LiveSession.findById(recording.liveSession);
            if (session) {
                session.recordingStatus = 'published';
                await session.save();
            }
        }

        await notifyEnrolledStudents(recording.course._id, {
            type: 'event',
            title: 'New Recording Available',
            message: `The recording for "${recording.title}" is now available to watch.`,
            link: `/recordings/${recording._id}`,
            metadata: { recordingId: recording._id, courseId: recording.course._id, action: 'watch' }
        });

        emitToCourse(recording.course._id, 'recordingPublished', { 
            recordingId: recording._id,
            courseId: recording.course._id,
            title: recording.title
        });

        res.status(200).json({ success: true, data: recording, message: 'Recording published successfully' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.unpublishRecording = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id).populate('course', 'courseTitle');
        if (!recording) return res.status(404).json({ success: false, message: 'Recording not found' });
        
        if (recording.instructor.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        recording.isPublished = false;
        recording.publishedAt = null;
        await recording.save();

        emitToCourse(recording.course._id, 'recordingUnpublished', { 
            recordingId: recording._id,
            courseId: recording.course._id
        });

        res.status(200).json({ success: true, data: recording, message: 'Recording unpublished' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.deleteRecording = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id).populate('course', 'courseTitle').populate('liveSession');
        if (!recording) return res.status(404).json({ success: false, message: 'Recording not found' });
        
        if (recording.instructor.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const courseId = recording.course?._id || recording.course;
        const sessionId = recording.liveSession?._id || recording.liveSession;
        const localFilePath = recording.localFilePath;

        await recording.deleteOne();

        if (localFilePath && fs.existsSync(localFilePath)) {
            try { fs.unlinkSync(localFilePath); } catch { /* ignore cleanup error */ }
        }
        if (sessionId) {
            recordingService.cleanupSessionChunks(sessionId);
        }

        if (sessionId) {
            const session = await LiveSession.findById(sessionId);
            if (session) {
                session.recording = {
                    recordingId: null,
                    recordingUrl: '',
                    thumbnailUrl: '',
                    fileName: '',
                    fileSize: 0,
                    duration: 0,
                    recordingStartTime: null,
                    recordingEndTime: null,
                    storageProvider: '',
                    uploadStatus: 'pending'
                };
                session.recordingStatus = 'not_started';
                await session.save();
            }
        }

        emitToCourse(courseId, 'recordingDeleted', { 
            recordingId: req.params.id,
            courseId: courseId
        });

        res.status(200).json({ success: true, data: {}, message: 'Recording deleted successfully' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getInstructorSessions = async (req, res) => {
    try {
        const sessions = await LiveSession.find({ instructorRef: req.user.id })
            .populate('courseRef', 'courseTitle')
            .sort('-createdAt');
        
        res.status(200).json({ success: true, data: sessions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getInstructorRecordings = async (req, res) => {
    try {
        const recordings = await LiveRecording.find({ instructor: req.user.id })
            .populate('course', 'courseTitle')
            .populate('instructor', 'fullName avatarUrl')
            .populate('liveSession', 'title startTime meetingLink platform')
            .sort('-createdAt');

        res.status(200).json({ success: true, data: recordings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.getAllRecordings = async (req, res) => {
    try {
        const query = {};
        if (req.query.status && req.query.status !== 'all') {
            query.status = req.query.status;
        }
        if (req.query.courseId) {
            query.course = req.query.courseId;
        }

        const recordings = await LiveRecording.find(query)
            .populate('course', 'courseTitle')
            .populate('instructor', 'fullName email avatarUrl')
            .populate('liveSession', 'title startTime platform')
            .sort('-createdAt');

        res.status(200).json({ success: true, data: recordings });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.uploadRecordingChunk = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle thumbnailUrl');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Only the instructor can stream recording chunks' });
        }

        const chunkBuffer = req.file?.buffer;
        if (!chunkBuffer || chunkBuffer.length === 0) {
            return res.status(400).json({ success: false, message: 'Empty recording chunk' });
        }

        let recording = session.recording?.recordingId
            ? await LiveRecording.findById(session.recording.recordingId)
            : await LiveRecording.findOne({ liveSession: session._id });

        if (!recording) {
            recording = await recordingService.ensureRecordingStarted(session, session.actualStartTime || new Date());
        }

        const chunkIndex = Number(req.body?.chunkIndex ?? recording.chunkCount ?? 0);
        const mimeType = req.body?.mimeType || req.file.mimetype || 'video/webm';
        const chunkMeta = await recordingService.saveRecordingChunk(session._id, chunkBuffer, chunkIndex, mimeType);

        recording.chunkCount = chunkMeta.chunkCount;
        recording.fileSize = chunkMeta.totalBytes;
        recording.mimeType = chunkMeta.mimeType;
        await recording.save();

        res.status(200).json({
            success: true,
            data: {
                recordingId: recording._id,
                recordingCode: recording.recordingCode,
                chunkCount: chunkMeta.chunkCount,
                totalBytes: chunkMeta.totalBytes
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.beaconStopRecording = async (req, res) => {
    try {
        const session = await LiveSession.findById(req.params.id).populate('courseRef', 'courseTitle thumbnailUrl');
        if (!session) return res.status(404).json({ success: false, message: 'Session not found' });

        if (session.instructorRef.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        recordingService.cancelAutoFinalizeOnReconnect(req.user.id);

        if (session.status === 'live') {
            session.status = 'ended';
            session.isLive = false;
            session.actualEndTime = new Date();
            session.recordingStatus = 'processing';
            await session.save();

            emitToCourse(session.courseRef._id, 'liveSessionEnded', {
                sessionId: session._id,
                courseId: session.courseRef._id
            });
        }

        if (recordingService.hasSessionChunks(session._id)) {
            recordingService.finalizeAndUploadRecording({
                sessionId: session._id,
                duration: Number(req.body?.duration) || 0,
                io: getIO()
            }).catch((err) => {
                console.error('[beaconStopRecording] Finalization error:', err.message);
            });
        }

        res.status(200).json({ success: true, message: 'Recording finalization triggered' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.retryRecordingUpload = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id).populate('liveSession');
        if (!recording) return res.status(404).json({ success: false, message: 'Recording not found' });

        if (recording.instructor.toString() !== req.user.id && req.user.assignedRole !== 'Admin') {
            return res.status(403).json({ success: false, message: 'Not authorized' });
        }

        const sessionId = recording.liveSession?._id || recording.liveSession;
        if (!sessionId) {
            return res.status(400).json({ success: false, message: 'Associated live session not found' });
        }

        const result = await recordingService.finalizeAndUploadRecording({
            sessionId,
            recordingId: recording._id,
            io: getIO()
        });

        res.status(200).json({
            success: true,
            data: result.recording,
            message: result.recording.status === 'published'
                ? 'Recording uploaded and published successfully'
                : 'Retry completed'
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

exports.streamRecording = async (req, res) => {
    try {
        const recording = await LiveRecording.findById(req.params.id);
        if (!recording) {
            return res.status(404).json({ success: false, message: 'Recording not found' });
        }

        const role = req.user.assignedRole;
        if (role === 'Student') {
            const enrolled = await Enrollment.findOne({ studentRef: req.user.id, courseRef: recording.course });
            if (!enrolled) {
                return res.status(403).json({ success: false, message: 'Not enrolled in this course' });
            }
            if (!recording.isPublished) {
                return res.status(403).json({ success: false, message: 'This recording is not published' });
            }
        } else if (role === 'Instructor' && recording.instructor.toString() !== req.user.id) {
            return res.status(403).json({ success: false, message: 'Not authorized to stream this recording' });
        }

        const localPath = recording.localFilePath;
        if (localPath && fs.existsSync(localPath)) {
            const stat = fs.statSync(localPath);
            const fileSize = stat.size;
            const contentType = recording.mimeType || 'video/webm';
            const range = req.headers.range;

            if (range) {
                const parts = range.replace(/bytes=/, '').split('-');
                const start = parseInt(parts[0], 10);
                const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
                const chunkSize = (end - start) + 1;

                res.writeHead(206, {
                    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': chunkSize,
                    'Content-Type': contentType
                });
                return fs.createReadStream(localPath, { start, end }).pipe(res);
            }

            res.writeHead(200, {
                'Content-Length': fileSize,
                'Content-Type': contentType,
                'Accept-Ranges': 'bytes'
            });
            return fs.createReadStream(localPath).pipe(res);
        }

        if (recording.cloudUrl && /^https?:\/\//i.test(recording.cloudUrl)) {
            return res.redirect(recording.cloudUrl);
        }
        if (recording.videoUrl && /^https?:\/\//i.test(recording.videoUrl)) {
            return res.redirect(recording.videoUrl);
        }

        return res.status(404).json({ success: false, message: 'Recording video file not found' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};