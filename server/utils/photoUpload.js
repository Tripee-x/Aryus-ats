'use strict';
const { readFileToBuffer } = require('./fileBuffer');
const { DemoError, isDemoMode } = require('../services/demo/config');
const { uploadBufferAsImage, inlineImage } = require('./uploadToCloudinary');

const DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i;
const refuse = (status, message) => Object.assign(new Error(message), { status });

/**
 * A person's photo, from an uploaded file or a data: URL, as the address to store.
 * null when none was sent. The demo stores no photo of a visitor (services/demo/config.js). Throws with a `status` when it is not a picture or too large:
 * a photo the form asked for must not disappear without a word.
 */
async function photoUrlFrom({ file, dataUrl, uniqueKey }) {
    if ((file || dataUrl) && isDemoMode()) throw new DemoError('DEMO_CAMERA_DISABLED', 'This demo is shared by all its visitors, so it does not store photos. Please continue without one.');
    let buffer;
    if (file) buffer = await readFileToBuffer(file);
    else if (dataUrl) {
        const match = typeof dataUrl === 'string' && DATA_URL.exec(dataUrl);
        if (!match) throw refuse(415, 'Please upload the photo as a JPG, PNG, WebP or GIF image.');
        buffer = Buffer.from(match[1], 'base64');
    } else return null;

    try {
        const stored = await uploadBufferAsImage({ buffer, folder: 'interview-agent/candidates', publicIdPrefix: 'candidate_selfie', uniqueKey });
        if (stored?.secure_url) return stored.secure_url;
    } catch (err) {
        if (err.status) throw err;
        console.error('[photo] the image host refused the photo, keeping it in the row:', err.message);
    }
    return inlineImage(buffer).secure_url;
}

module.exports = { photoUrlFrom };
