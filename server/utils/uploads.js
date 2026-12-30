'use strict';
const multer = require('multer');
const os = require('os');
const { MAX_RESUME_BYTES } = require('./pdfValidator');

const FIELDS = { fieldSize: 2 * 1024 * 1024, fields: 100, parts: 110 };
const MAX_RECORDING_BYTES = 200 * 1024 * 1024;

/** Every upload of one or two documents or photos: held in memory, so capped at 10 MB each. */
const memoryUpload = () => multer({ storage: multer.memoryStorage(), limits: { ...FIELDS, fileSize: MAX_RESUME_BYTES, files: 5 } });

// The transcription service reads the format from the file name, and Safari records MP4.
const RECORDING_EXTENSIONS = { mp4: 'mp4', 'x-m4a': 'm4a', m4a: 'm4a', ogg: 'ogg', mpeg: 'mp3', wav: 'wav' };
const recordingExtension = (mimetype) => `.${RECORDING_EXTENSIONS[/^(?:audio|video)\/([\w-]+)/i.exec(mimetype || '')?.[1]?.toLowerCase()] || 'webm'}`;

/** An interview recording, transcribed from disk before it is stored. */
const recordingUpload = () => multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, os.tmpdir()),
        filename: (req, file, cb) => cb(null, `upload_${Date.now()}_${Math.random().toString(36).slice(2)}${recordingExtension(file.mimetype)}`),
    }),
    limits: { ...FIELDS, fileSize: MAX_RECORDING_BYTES, files: 1 },
});

module.exports = { memoryUpload, recordingUpload, recordingExtension };
