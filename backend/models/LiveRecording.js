const mongoose = require('mongoose');

const LiveRecordingSchema = new mongoose.Schema({
    recordingCode: {
        type: String,
        unique: true,
        sparse: true,
        trim: true,
        index: true
    },
    liveSession: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'LiveSession',
        required: true,
        index: true
    },
    course: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Course',
        required: true,
        index: true
    },
    instructor: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    title: {
        type: String,
        required: true,
        trim: true
    },
    description: {
        type: String,
        default: ''
    },
    videoUrl: {
        type: String,
        required: false,
        default: ''
    },
    cloudUrl: {
        type: String,
        default: ''
    },
    localFilePath: {
        type: String,
        default: ''
    },
    thumbnailUrl: {
        type: String,
        default: ''
    },
    storageProvider: {
        type: String,
        enum: ['local', 'cloudinary', 'zoom', 'googleMeet', 'other'],
        default: 'local'
    },
    fileName: {
        type: String,
        default: ''
    },
    mimeType: {
        type: String,
        default: 'video/webm'
    },
    fileSize: {
        type: Number,
        default: 0
    },
    duration: {
        type: Number,
        default: 0
    },
    chunkCount: {
        type: Number,
        default: 0
    },
    uploadProgress: {
        type: Number,
        default: 0,
        min: 0,
        max: 100
    },
    uploadAttempts: {
        type: Number,
        default: 0
    },
    lastUploadError: {
        type: String,
        default: ''
    },
    status: {
        type: String,
        enum: ['recording', 'processing', 'uploading', 'published', 'ready', 'failed', 'available', 'draft'],
        default: 'processing',
        index: true
    },
    isPublished: {
        type: Boolean,
        default: false,
        index: true
    },
    publishedAt: {
        type: Date,
        default: null
    },
    recordingStartTime: {
        type: Date
    },
    recordingEndTime: {
        type: Date
    }
}, { timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' } });

LiveRecordingSchema.index({ course: 1, isPublished: 1 });
LiveRecordingSchema.index({ instructor: 1 });

module.exports = mongoose.model('LiveRecording', LiveRecordingSchema);