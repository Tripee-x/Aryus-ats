const path = require('path');
const cloudinary = require('../config/cloudinary');

const cloudinaryConfigured = (env = process.env) => Boolean(
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
);

// Without a Cloudinary account a document goes through the same storage driver as
// resumes (local disk or Supabase) and is read back through /api/files.
const storeWithDriver = async ({ buffer, folder, originalName }) => {
    const { getServices } = require('../services/screeningBridge');
    const prefix = /resume|application/i.test(folder) ? 'resumes' : 'documents';
    const stored = await getServices().storage.put(buffer, { fileName: originalName, prefix });
    return { secure_url: stored.url };
};

// A photo is shown by <img>, which cannot send the header /api/files needs, so
// without Cloudinary a small one is kept in the row itself.
const MAX_INLINE_IMAGE_BYTES = 1024 * 1024;
const IMAGE_SIGNATURES = [['image/jpeg', 'ffd8ff'], ['image/png', '89504e47'], ['image/webp', '52494646'], ['image/gif', '47494638']];

const inlineImage = (buffer) => {
    const head = buffer.subarray(0, 4).toString('hex');
    const type = IMAGE_SIGNATURES.find(([, magic]) => head.startsWith(magic))?.[0];
    const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
    if (!type) refuse(415, 'Please upload the photo as a JPG, PNG, WebP or GIF image.');
    if (buffer.length > MAX_INLINE_IMAGE_BYTES) refuse(413, 'This photo is too large. Please use one under 1 MB.');
    return { secure_url: `data:${type};base64,${buffer.toString('base64')}` };
};

const sanitizeSegment = (value, fallback) => {
    const sanitized = String(value || fallback || 'file')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80);

    return sanitized || fallback || 'file';
};

const uploadBufferAsRaw = async ({
    buffer,
    folder = 'interview-agent',
    originalName,
    publicIdPrefix = 'resume',
    uniqueKey
}) => {
    if (!buffer) {
        return null;
    }
    if (!cloudinaryConfigured()) return storeWithDriver({ buffer, folder, originalName });

    const extension = path.extname(originalName || '').replace('.', '').toLowerCase() || 'pdf';
    const publicId = `${sanitizeSegment(publicIdPrefix, 'resume')}_${sanitizeSegment(uniqueKey || Date.now(), 'file')}`;

    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            {
                resource_type: 'raw',
                folder,
                public_id: publicId,
                format: extension
            },
            (error, result) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(result);
            }
        );

        uploadStream.end(buffer);
    });
};

const uploadBufferAsImage = async ({
    buffer,
    folder = 'interview-agent/candidates',
    publicIdPrefix = 'selfie',
    uniqueKey
}) => {
    if (!buffer) {
        return null;
    }
    if (!cloudinaryConfigured()) return inlineImage(buffer);

    const publicId = `${sanitizeSegment(publicIdPrefix, 'selfie')}_${sanitizeSegment(uniqueKey || Date.now(), 'image')}`;

    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            {
                resource_type: 'image',
                folder,
                public_id: publicId,
                format: 'jpg'
            },
            (error, result) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(result);
            }
        );

        uploadStream.end(buffer);
    });
};

module.exports = {
    uploadBufferAsRaw,
    uploadBufferAsImage,
    inlineImage,
    cloudinaryConfigured,
};
