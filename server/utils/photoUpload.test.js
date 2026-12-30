'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { photoUrlFrom } = require('./photoUpload');

const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`;

test('the demo stores no photo of a visitor, however it is sent, and works without one', async (t) => {
    process.env.DEMO_MODE = 'true';
    t.after(() => { delete process.env.DEMO_MODE; });
    for (const photo of [{ dataUrl: PNG }, { file: { buffer: Buffer.from(PNG), originalname: 'me.png' } }]) {
        await assert.rejects(photoUrlFrom({ ...photo, uniqueKey: 'k' }), (err) => err.code === 'DEMO_CAMERA_DISABLED' && err.status === 403 && /without one/.test(err.message));
    }
    assert.equal(await photoUrlFrom({ uniqueKey: 'k' }), null);
});
