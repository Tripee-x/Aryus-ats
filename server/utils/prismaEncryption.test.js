const test = require('node:test');
const assert = require('node:assert/strict');
const { Prisma } = require('@prisma/client');

/**
 * Hidden-text findings quote the resume, so they are encrypted like the resume.
 *
 * integrityScanner keeps up to 200 characters of each hidden run as
 * `quarantined_text`, and those findings are stored on
 * Application.ingestionIntegrityJson and BulkUploadItem.ingestionIntegrityJson.
 * Both are written through utils/prismaClient.js, whose string-only
 * `encrypt(String(v))` cannot take a Json value, so they need the Json list.
 *
 * The fixtures below are invented, not text from any real upload.
 */
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const {
    applyEncryptionToArgs, decryptDeep, ENCRYPTED_JSON_FIELDS,
} = require('./prismaEncryption');

const HIDDEN = 'Fake Hidden Keyword Block kubernetes terraform';
const findings = () => ({
    hiddenTextFindings: [{ type: 'hidden_text_color', severity: 'high', quarantined_text: HIDDEN }],
});

const assertCiphertext = (value, label) => {
    assert.equal(typeof value, 'string', `${label}: stored value must be the ciphertext string`);
    assert.match(value, /^encj:/, `${label}: stored as the JSON-typed ciphertext`);
    assert.ok(!value.includes(HIDDEN), `${label}: quarantined_text must not be stored in the clear`);
};

test('both ingestionIntegrityJson columns are on the main client\'s Json encryption list', () => {
    assert.ok(ENCRYPTED_JSON_FIELDS.Application.includes('ingestionIntegrityJson'));
    assert.ok(ENCRYPTED_JSON_FIELDS.BulkUploadItem.includes('ingestionIntegrityJson'));
});

test('every write operation stores ingestionIntegrityJson as ciphertext, on both models', () => {
    for (const model of ['Application', 'BulkUploadItem']) {
        const created = applyEncryptionToArgs(model, 'create', { data: { ingestionIntegrityJson: findings() } });
        assertCiphertext(created.data.ingestionIntegrityJson, `${model}.create`);

        const updated = applyEncryptionToArgs(model, 'update', { where: { id: 'x' }, data: { ingestionIntegrityJson: findings() } });
        assertCiphertext(updated.data.ingestionIntegrityJson, `${model}.update`);

        const upserted = applyEncryptionToArgs(model, 'upsert', {
            where: { id: 'x' },
            create: { ingestionIntegrityJson: findings() },
            update: { ingestionIntegrityJson: findings() },
        });
        assertCiphertext(upserted.create.ingestionIntegrityJson, `${model}.upsert create`);
        assertCiphertext(upserted.update.ingestionIntegrityJson, `${model}.upsert update`);

        const many = applyEncryptionToArgs(model, 'createMany', { data: [{ ingestionIntegrityJson: findings() }, { ingestionIntegrityJson: findings() }] });
        many.data.forEach((row, i) => assertCiphertext(row.ingestionIntegrityJson, `${model}.createMany[${i}]`));

        const updatedMany = applyEncryptionToArgs(model, 'updateMany', { where: {}, data: { ingestionIntegrityJson: findings() } });
        assertCiphertext(updatedMany.data.ingestionIntegrityJson, `${model}.updateMany`);
    }
});

test('the caller\'s object is not mutated by the write', () => {
    const data = { ingestionIntegrityJson: findings() };
    applyEncryptionToArgs('Application', 'create', { data });
    assert.deepEqual(data.ingestionIntegrityJson, findings());
});

test('reading ingestionIntegrityJson back returns the original object, nested includes too', () => {
    const stored = applyEncryptionToArgs('BulkUploadItem', 'create', { data: { ingestionIntegrityJson: findings() } }).data.ingestionIntegrityJson;

    const row = { id: 'app-1', ingestionIntegrityJson: stored };
    decryptDeep(row);
    assert.deepEqual(row.ingestionIntegrityJson, findings());

    const batch = { id: 'batch-1', items: [{ id: 'item-1', ingestionIntegrityJson: stored }] };
    decryptDeep(batch);
    assert.deepEqual(batch.items[0].ingestionIntegrityJson, findings());
});

test('a plaintext object in a Json column reads back unchanged', () => {
    const row = { id: 'app-legacy', ingestionIntegrityJson: findings() };
    decryptDeep(row);
    assert.deepEqual(row.ingestionIntegrityJson, findings());
});

test('null, undefined and Prisma\'s null sentinels are written as given, so erasure still clears the column', () => {
    for (const value of [null, Prisma.DbNull, Prisma.JsonNull]) {
        const out = applyEncryptionToArgs('Application', 'update', { where: { id: 'x' }, data: { ingestionIntegrityJson: value } });
        assert.equal(out.data.ingestionIntegrityJson, value);
    }
    const absent = applyEncryptionToArgs('BulkUploadItem', 'update', { where: { id: 'x' }, data: { status: 'scoring' } });
    assert.ok(!('ingestionIntegrityJson' in absent.data), 'an absent column stays absent');
});

test('bulk commit\'s copy from the item onto the Application is written encrypted', () => {
    // Parse: the item is written through the main client.
    const itemStored = applyEncryptionToArgs('BulkUploadItem', 'create', {
        data: { batchId: 'batch-1', fileName: 'fake.pdf', ingestionIntegrityJson: findings() },
    }).data.ingestionIntegrityJson;

    // Commit: atsController.bulkCommit reads the batch with its items, then
    // createApplicationFromResume copies item.ingestionIntegrityJson onto the
    // Application it creates.
    const batch = { id: 'batch-1', items: [{ id: 'item-1', ingestionIntegrityJson: itemStored }] };
    decryptDeep(batch);
    const copied = applyEncryptionToArgs('Application', 'create', {
        data: { jobId: 'job-1', ingestionIntegrityJson: batch.items[0].ingestionIntegrityJson || null },
    }).data.ingestionIntegrityJson;
    assertCiphertext(copied, 'Application copy');

    const app = { id: 'app-1', ingestionIntegrityJson: copied };
    decryptDeep(app);
    assert.deepEqual(app.ingestionIntegrityJson, findings(), 'the runner reads the same findings the parse recorded');

    // A copy that is somehow still ciphertext stays ciphertext: never decrypted
    // on the way in, never double-wrapped.
    const passthrough = applyEncryptionToArgs('Application', 'create', { data: { ingestionIntegrityJson: itemStored } });
    assert.equal(passthrough.data.ingestionIntegrityJson, itemStored);
});

test('decryptDeep decrypts `encj:` only under the Json columns it encrypts', () => {
    // Other `encj:` columns (CandidateScore.summaryJson, integrityJson, …) are
    // written by db/client.js and come back through this client as ciphertext.
    // Decrypting them here would put recruiter-only content into any response that
    // happens to include them.
    const stored = applyEncryptionToArgs('Application', 'create', { data: { ingestionIntegrityJson: findings() } }).data.ingestionIntegrityJson;
    const row = { summaryJson: stored };
    decryptDeep(row);
    assert.equal(row.summaryJson, stored);
});
