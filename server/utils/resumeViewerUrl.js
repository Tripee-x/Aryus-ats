const path = require('path');
const cloudinary = require('../config/cloudinary');

const CLOUDINARY_HOST = 'res.cloudinary.com';

const parseCloudinaryAsset = (assetUrl) => {
    if (!assetUrl) return null;

    try {
        const parsed = new URL(assetUrl);
        if (!parsed.hostname.includes(CLOUDINARY_HOST)) {
            return null;
        }

        const segments = parsed.pathname.split('/').filter(Boolean);
        if (segments.length < 5) {
            return null;
        }

        const [, resourceType, type, ...rest] = segments;
        const versionIndex = rest.findIndex((segment) => /^v\d+$/.test(segment));
        if (versionIndex === -1 || versionIndex === rest.length - 1) {
            return null;
        }

        const publicPath = rest.slice(versionIndex + 1).join('/');
        const extension = path.extname(publicPath).replace('.', '').toLowerCase();
        const publicId = resourceType === 'raw'
            ? publicPath
            : publicPath.replace(new RegExp(`\\.${extension}$`), '');

        return {
            resourceType,
            type,
            publicId,
            extension
        };
    } catch (error) {
        return null;
    }
};

const getResumeViewerUrl = (assetUrl) => {
    if (!assetUrl) return null;

    const parsed = parseCloudinaryAsset(assetUrl);
    if (!parsed || parsed.extension !== 'pdf') {
        return assetUrl;
    }

    return cloudinary.utils.private_download_url(parsed.publicId, parsed.extension, {
        resource_type: parsed.resourceType,
        type: parsed.type || 'upload',
        secure: true,
        expires_at: Math.floor(Date.now() / 1000) + (60 * 30)
    });
};

module.exports = {
    getResumeViewerUrl
};
