const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const { assetId, hashBuffer, uploadResume, downloadAsset, validateFile } = require('./secureResumeStorage');
const buffer = Buffer.from('%PDF-1.4\nTest resume');
const hash = hashBuffer(buffer);
test('storage paths reject traversal and unsupported file types', () => {
    assert.equal(assetId('candidate-1', hash, 'pdf'), `recruitment/client-pool/resumes/candidate-1/${hash}.pdf`);
    assert.throws(() => assetId('../escape', hash, 'pdf'));
    assert.throws(() => assetId('id', hash, 'html'));
    assert.throws(() => assetId('id', hash, 'pdf', '../public'));
    assert.throws(() => validateFile(Buffer.from('<html>'), 'resume.pdf'));
});
test('uploads require exact candidate content and authenticated, non-overwriting storage', async () => {
    let options, verified = false;
    const cloudinary = { config: () => ({ cloud_name: 'test' }), uploader: { upload_stream: (opts, cb) => {
        options = opts;
        const stream = new PassThrough(); stream.resume();
        stream.on('finish', () => cb(null, { public_id: opts.public_id, type: opts.type, resource_type: opts.resource_type }));
        return stream;
    } } };
    const args = { cloudinary, candidate: { id: 'id', resumeHash: hash }, buffer, fileName: 'resume.pdf', verify: async () => { verified = true; } };
    const asset = await uploadResume(args);
    assert.equal(options.type, 'authenticated'); assert.equal(options.resource_type, 'raw'); assert.equal(options.overwrite, false);
    assert.equal(asset.sha256, hash); assert(verified); assert(!asset.url);
    await assert.rejects(uploadResume({ ...args, candidate: { id: 'id', resumeHash: 'wrong' } }), /CANDIDATE_HASH_MISMATCH/);
});
test('downloads use expiring authenticated access and reject changed or oversized bytes', async () => {
    let options;
    const cloudinary = { utils: { private_download_url: (id, ext, opts) => { options = opts; return 'https://example.invalid/download'; } } };
    const asset = { publicId: 'test.pdf', type: 'authenticated', resourceType: 'raw', extension: 'pdf', bytes: buffer.length, sha256: hash };
    assert.deepEqual(await downloadAsset(cloudinary, asset, async () => new Response(buffer)), buffer);
    assert.equal(options.type, 'authenticated'); assert(options.expires_at <= Date.now() / 1000 + 60);
    await assert.rejects(downloadAsset(cloudinary, asset, async () => new Response(Buffer.alloc(buffer.length))), /HASH_MISMATCH/);
    await assert.rejects(downloadAsset(cloudinary, asset, async () => new Response(Buffer.alloc(buffer.length + 1))), /SIZE_MISMATCH/);
    await assert.rejects(downloadAsset(cloudinary, { ...asset, type: 'upload' }), /INVALID_STORED_ASSET/);
});
