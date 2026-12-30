const fs = require('fs');
const path = require('path');
const cloudinary = require('../config/cloudinary');

const isRemotePath = (filePath) => typeof filePath === 'string' && /^https?:\/\//i.test(filePath);

const getCloudinarySignedUrl = (file) => {
    if (!file || !file.filename) return null;
    const originalName = file.originalname || '';
    const ext = path.extname(originalName).replace('.', '') || 'pdf';
    return cloudinary.utils.private_download_url(file.filename, ext, {
        resource_type: 'raw',
        type: 'upload'
    });
};

const getFetch = () => {
    if (typeof fetch === 'function') {
        return fetch;
    }
    return (...args) => import('node-fetch').then(({ default: fetchFn }) => fetchFn(...args));
};

const readFileToBuffer = async (fileOrPath) => {
    // If it's a Multer file object with a buffer (MemoryStorage), return it
    if (fileOrPath && fileOrPath.buffer) {
        return fileOrPath.buffer;
    }
    const filePath = typeof fileOrPath === 'string' ? fileOrPath : fileOrPath?.path;
    if (isRemotePath(filePath)) {
        const fetchFn = getFetch();
        try {
            const response = await fetchFn(filePath);
            if (!response.ok) {
                const err = new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
                err.status = response.status;
                throw err;
            }
            const arrayBuffer = await response.arrayBuffer();
            return Buffer.from(arrayBuffer);
        } catch (error) {
            const signedUrl = error?.status === 401 ? getCloudinarySignedUrl(fileOrPath) : null;
            if (!signedUrl) throw error;
            const response = await fetchFn(signedUrl);
            if (!response.ok) {
                throw new Error(`Failed to fetch file: ${response.status} ${response.statusText}`);
            }
            const arrayBuffer = await response.arrayBuffer();
            return Buffer.from(arrayBuffer);
        }
    }

    return fs.readFileSync(filePath);
};

const safeUnlink = (filePath) => {
    if (!filePath || isRemotePath(filePath)) return;
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
};

module.exports = {
    isRemotePath,
    readFileToBuffer,
    safeUnlink
};
