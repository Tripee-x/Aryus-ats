const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ENCRYPTED_FIELDS } = require('./encryptedFields');

/**
 * An allow-list entry that names nothing protects nothing.
 *
 * Both encryption layers resolve a model's field list and encrypt whatever
 * matches. A field name with no column behind it never matches, so the walker
 * writes the value in the clear while the file still reads as if the column were
 * covered. For example `Note: ['body']` would leave notes unencrypted, because the
 * column is `content`. This checks every entry against the schema.
 */
const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');

const modelsInSchema = () => {
    const models = new Map();
    const re = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
    let match;
    while ((match = re.exec(schema))) {
        const columns = new Set();
        for (const line of match[2].split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('@@')) continue;
            const column = trimmed.match(/^(\w+)\s+\S/);
            if (column) columns.add(column[1]);
        }
        models.set(match[1], columns);
    }
    return models;
};

const MODELS = modelsInSchema();

const assertListResolves = (label, map) => {
    for (const [model, fields] of Object.entries(map)) {
        const columns = MODELS.get(model);
        assert.ok(
            columns,
            `${label}: model "${model}" is not in schema.prisma. An entry for a model that does not `
            + 'exist encrypts nothing — remove it or correct the name.',
        );
        for (const field of fields) {
            assert.ok(
                columns.has(field),
                `${label}: ${model}.${field} is not a column in schema.prisma. The field list is matched `
                + 'by name, so this one is silently inert and the column it was meant to cover is stored '
                + 'in the clear.',
            );
        }
    }
};

test('every field in db/encryptedFields.js resolves to a real column', () => {
    assertListResolves('db/encryptedFields.js', ENCRYPTED_FIELDS);
});

// The main client's lists live in utils/prismaEncryption.js, which is pure: it
// can be required without constructing a PrismaClient or reading DATABASE_URL.
const MAIN = require('../utils/prismaEncryption');

test('every field in the main client\'s lists (utils/prismaEncryption.js) resolves to a real column', () => {
    assertListResolves('utils/prismaEncryption.js ENCRYPTED_FIELDS', MAIN.ENCRYPTED_FIELDS);
    assertListResolves('utils/prismaEncryption.js ENCRYPTED_JSON_FIELDS', MAIN.ENCRYPTED_JSON_FIELDS);
});

/**
 * The bulk-upload row carries the same resume text and contact details as the
 * Application it becomes, on a table the erasure path reaches only through
 * applicationId. If it were dropped from the list, a candidate's resume would sit
 * in the clear.
 */
test('BulkUploadItem resume text and contact details are encrypted at rest', () => {
    const main = MAIN.ENCRYPTED_FIELDS;

    for (const field of ['resumeText', 'candidateName', 'candidateEmail', 'phone']) {
        assert.ok(
            (main.BulkUploadItem || []).includes(field),
            `BulkUploadItem.${field} must be encrypted — it is written by the bulk-upload path through `
            + 'utils/prismaClient.js, whose list (utils/prismaEncryption.js) does the work for that table.',
        );
    }
});

/**
 * Encryption uses a random IV per write, so two encryptions of the same value
 * differ. A column that anything filters on therefore cannot be encrypted — the
 * WHERE would never match. This pins the reasoning for the columns most likely to
 * tempt someone into a lookup later.
 */
test('no encrypted column is used as a query filter in the bulk-upload path', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'services', 'ats', 'bulkUpload.js'), 'utf8');
    for (const field of ['candidateEmail', 'candidateName', 'phone', 'resumeText']) {
        assert.ok(
            !new RegExp(`where:\\s*\\{[^}]*\\b${field}\\b`).test(source),
            `bulkUpload.js filters on ${field}, which is encrypted with a random IV — that WHERE can never match.`,
        );
    }
});

/**
 * ingestionIntegrityJson: integrityScanner keeps up to 200 characters of each hidden
 * run as `quarantined_text`, which is verbatim resume text, the same class
 * CandidateScore.integrityJson carries. Listing it here is what makes
 * screeningRunner's read (through db/client.js) decrypt it; the main client's Json
 * list is what encrypts it on write.
 */
test('both ingestionIntegrityJson columns are encrypted by both layers', () => {
    assert.ok(ENCRYPTED_FIELDS.Application.includes('ingestionIntegrityJson'));
    assert.ok(ENCRYPTED_FIELDS.BulkUploadItem.includes('ingestionIntegrityJson'));
    assert.ok(MAIN.ENCRYPTED_JSON_FIELDS.Application.includes('ingestionIntegrityJson'));
    assert.ok(MAIN.ENCRYPTED_JSON_FIELDS.BulkUploadItem.includes('ingestionIntegrityJson'));
});

const { Prisma } = require('@prisma/client');
const { encryptArgsInPlace, decryptResultInPlace } = require('./client');

const FAKE_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const FAKE_HIDDEN = 'Fake Hidden Keyword Block kubernetes terraform';
const fakeFindings = () => ({
    hiddenTextFindings: [{ type: 'hidden_text_color', severity: 'high', quarantined_text: FAKE_HIDDEN }],
});

test('db/client.js stores ingestionIntegrityJson as ciphertext and reads the object back', () => {
    for (const model of ['Application', 'BulkUploadItem']) {
        const args = { data: { ingestionIntegrityJson: fakeFindings() } };
        encryptArgsInPlace(model, args, FAKE_KEY);
        const stored = args.data.ingestionIntegrityJson;
        assert.match(stored, /^encj:/, `${model}: written as the JSON-typed ciphertext`);
        assert.ok(!stored.includes(FAKE_HIDDEN), `${model}: quarantined_text not in the clear`);

        const row = { id: 'row-1', ingestionIntegrityJson: stored };
        decryptResultInPlace(model, row, FAKE_KEY);
        assert.deepEqual(row.ingestionIntegrityJson, fakeFindings(), `${model}: read back as the original object`);
    }
});

test('db/client.js reads a legacy plaintext ingestionIntegrityJson object unchanged', () => {
    const row = { id: 'app-legacy', ingestionIntegrityJson: fakeFindings() };
    decryptResultInPlace('Application', row, FAKE_KEY);
    assert.deepEqual(row.ingestionIntegrityJson, fakeFindings());
});

/**
 * Erasure (services/compliance/retention.js) writes through db/client.js and
 * clears Json columns with Prisma.DbNull. DbNull is an object, so without special
 * handling the walker would JSON-encrypt it and the column would hold `encj:`
 * ciphertext of `{}` instead of SQL NULL, for every Json column on this list.
 */
test('db/client.js passes Prisma null sentinels through, so erasure writes SQL NULL', () => {
    for (const [model, field] of [
        ['Application', 'ingestionIntegrityJson'],
        ['BulkUploadItem', 'ingestionIntegrityJson'],
        ['Application', 'parsedResumeJson'],
        ['CandidateScore', 'integrityJson'],
    ]) {
        for (const sentinel of [Prisma.DbNull, Prisma.JsonNull]) {
            const args = { data: { [field]: sentinel } };
            encryptArgsInPlace(model, args, FAKE_KEY);
            assert.equal(args.data[field], sentinel, `${model}.${field}: ${sentinel} must reach Prisma untouched`);
        }
    }
});
