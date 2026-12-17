const path = require('path');
const multer = require('multer');

const storage = multer.memoryStorage();

const badRequest = (msg) => {
  const err = new Error(msg);
  err.statusCode = 400;
  return err;
};

const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'image/jpeg',
      'image/png',
      'image/webp',
    ];

    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(badRequest('Only JPG, PNG, and WEBP images are allowed'));
    }
  },
});

const ALLOWED_VIDEO_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo',
  'video/x-matroska',
  'video/ogg',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
];

const ALLOWED_VIDEO_EXTS = new Set([
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.ogv', '.ogg', '.m4v', '.3gp'
]);

const normalizeMime = (mime = '') => String(mime).split(';')[0].trim().toLowerCase();

const isAcceptedVideoOrRecording = (file, { allowOctetChunk = false } = {}) => {
  const baseMime = normalizeMime(file?.mimetype);
  const ext = path.extname(file?.originalname || '').toLowerCase();
  if (ALLOWED_VIDEO_TYPES.includes(baseMime) || baseMime.startsWith('video/') || baseMime.startsWith('audio/')) {
    return true;
  }
  // Busboy 0.2.x falls back to text/plain when Content-Type has unquoted ;codecs=... params
  if ((baseMime === 'text/plain' || baseMime === 'application/octet-stream') && ALLOWED_VIDEO_EXTS.has(ext)) {
    return true;
  }
  if (allowOctetChunk && (baseMime === 'application/octet-stream' || baseMime === 'text/plain')) {
    return true;
  }
  return false;
};

const uploadVideo = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (isAcceptedVideoOrRecording(file)) {
      cb(null, true);
    } else {
      cb(badRequest('Only MP4, WebM, MOV, AVI, MKV, and OGG video files are allowed'));
    }
  },
});

const uploadRecordingChunk = multer({
  storage,
  limits: {
    fileSize: 100 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (isAcceptedVideoOrRecording(file, { allowOctetChunk: true })) {
      cb(null, true);
    } else {
      cb(badRequest('Invalid recording chunk format'));
    }
  },
});

module.exports = upload;
module.exports.uploadVideo = uploadVideo;
module.exports.uploadRecordingChunk = uploadRecordingChunk;

