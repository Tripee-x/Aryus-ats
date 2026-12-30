const { createHash } = require('crypto');
const path = require('path');
const TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const hashBuffer = buffer => createHash('sha256').update(buffer).digest('hex');

function assetId(candidateId, hash, extension, folder = 'recruitment/client-pool/resumes') {
    if (!/^[a-zA-Z0-9_-]+$/.test(candidateId) || !/^[a-f0-9]{64}$/.test(hash) || !TYPES[extension]
        || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(folder)) throw new Error('INVALID_ASSET_PATH');
    return `${folder}/${candidateId}/${hash}.${extension}`;
}

function validateFile(buffer, name) {
    const extension = path.extname(name).slice(1).toLowerCase();
    const valid = extension === 'pdf' ? buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))
        : extension === 'doc' ? buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))
            : extension === 'docx' && buffer.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'));
    if (!valid) throw new Error('INVALID_DOCUMENT_FORMAT');
    return extension;
}

async function downloadAsset(cloudinary, asset, fetcher = fetch) {
    if (asset.type !== 'authenticated' || asset.resourceType !== 'raw' || !TYPES[asset.extension]
        || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || asset.bytes > 52428800) throw new Error('INVALID_STORED_ASSET');
    const url = cloudinary.utils.private_download_url(asset.publicId, asset.extension, {
        resource_type: 'raw', type: 'authenticated', secure: true,
        expires_at: Math.floor(Date.now() / 1000) + 60,
    });
    const response = await fetcher(url, { signal: AbortSignal.timeout(60000), redirect: 'error' });
    if (!response.ok) throw new Error(`CLOUD_DOWNLOAD_${response.status}`);
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > asset.bytes) throw new Error('ASSET_SIZE_MISMATCH');
        chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    if (size !== asset.bytes || hashBuffer(buffer) !== asset.sha256) throw new Error('ASSET_HASH_MISMATCH');
    return buffer;
}

async function uploadResume({ cloudinary, candidate, buffer, fileName, folder, verify = downloadAsset }) {
    const extension = validateFile(buffer, fileName);
    const hash = hashBuffer(buffer);
    if (hash !== candidate.resumeHash) throw new Error('CANDIDATE_HASH_MISMATCH');
    const publicId = assetId(candidate.id, hash, extension, folder);
    const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({ resource_type: 'raw', type: 'authenticated',
            public_id: publicId, overwrite: false, use_filename: false, unique_filename: false,
            timeout: 120000 }, (error, value) => error ? reject(error) : resolve(value));
        stream.on('error', reject);
        stream.end(buffer);
    });
    if (result.public_id !== publicId || result.resource_type !== 'raw' || result.type !== 'authenticated') throw new Error('UNEXPECTED_CLOUD_ASSET');
    const asset = { publicId, cloudName: cloudinary.config().cloud_name, resourceType: 'raw', type: 'authenticated',
        extension, sha256: hash, bytes: buffer.length, uploadedAt: new Date().toISOString() };
    await verify(cloudinary, asset);
    return asset;
}

module.exports = { assetId, validateFile, hashBuffer, uploadResume, downloadAsset, TYPES };
