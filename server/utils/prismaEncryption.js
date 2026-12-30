/**
 * Field encryption for the main Prisma client (utils/prismaClient.js): the
 * allow-lists and the pure functions that apply them. Kept apart from the client
 * so tests can exercise them without constructing a PrismaClient or reading
 * DATABASE_URL.
 */
const { Prisma } = require('@prisma/client');
const { encrypt, encryptJson, decrypt } = require('./encryption');

// ── Fields that must be encrypted at rest ─────────────────────────────────────
// Only include fields that are purely stored/retrieved blobs — not fields used
// in WHERE clauses, ordering, or relational keys.
const ENCRYPTED_FIELDS = {
    Candidate: [
        'resumeText', 'phone',
    ],
    Staff: [
        'phone',
    ],
    Application: [
        'resumeText', 'educationDetails', 'experienceDetails', 'projectDetails',
        'questionnaireAnswers', 'currentCTC', 'expectedCTC', 'billRate',
        'purchaseOrderNo', 'followUpNotes', 'aiSummary', 'parsedResume',
    ],
    Interview: [
        'resumeText', 'chatTranscript', 'aiReport', 'videoRounds', 'mcqResults',
        'proctoringSnapshots', 'sampleQuestions', 'videoTopic', 'videoTranscript',
    ],
    InterviewAssignment: [
        'accessKey', 'sampleQuestions',
    ],
    ClientSubmission: [
        'offeredCTC', 'dailyRate', 'remarks',
    ],
    Note: [
        'content',
    ],
    // A bulk-upload row holds the same content as the Application it becomes (the
    // full extracted resume text plus the candidate's name, email and phone),
    // written here first and kept after, because the commit is a separate request
    // that has to read the text back. So it needs the same protection.
    //
    // decrypt() passes any value that does not start with 'enc:' straight through,
    // so rows stored as plain text still read correctly. Nothing filters on these
    // columns (they are addressed by id, batchId or applicationId), which is what
    // makes them encryptable: a random IV per write means a WHERE on them could
    // never match.
    BulkUploadItem: [
        'resumeText', 'candidateName', 'candidateEmail', 'phone',
    ],
};

// ── Json columns encrypted at rest ────────────────────────────────────────────
// The list above stringifies (encrypt(String(v))), which turns an object into
// "[object Object]", so a Json column cannot go on it. These are encrypted
// whole instead: the object is serialised and stored as the `encj:` ciphertext,
// a Json string value, so the column stays valid Json. On read, decryptDeep
// turns that string back into the original object. Rows written before a column
// joined this list hold a plain object, which decryptDeep leaves alone.
//
// ingestionIntegrityJson: integrityScanner keeps up to 200
// characters of each hidden run as `quarantined_text`, which is verbatim resume text,
// the same thing CandidateScore.integrityJson carries and db/encryptedFields.js
// encrypts. BulkUploadItem holds the parse-time copy that bulk commit copies
// onto the Application; that copy is read through here (decrypted) and written
// through here (re-encrypted), so it is never stored in the clear.
const ENCRYPTED_JSON_FIELDS = {
    Application: ['ingestionIntegrityJson'],
    BulkUploadItem: ['ingestionIntegrityJson'],
};

// decryptDeep does not know which model a nested object belongs to, so it
// matches the column by name. Each name here exists only on the models above.
const ENCRYPTED_JSON_FIELD_NAMES = new Set(Object.values(ENCRYPTED_JSON_FIELDS).flat());

// Prisma.DbNull / JsonNull / AnyNull are objects. They are instructions to
// Prisma (erasure clears a Json column with DbNull), not values to encrypt.
const isPrismaNull = (v) => v === Prisma.DbNull || v === Prisma.JsonNull || v === Prisma.AnyNull;

// ── Encrypt specified fields in a data object ─────────────────────────────────
function encryptFields(model, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    for (const field of (ENCRYPTED_FIELDS[model] || [])) {
        if (field in data && data[field] !== null && data[field] !== undefined) {
            data[field] = encrypt(String(data[field]));
        }
    }
    for (const field of (ENCRYPTED_JSON_FIELDS[model] || [])) {
        const value = data[field];
        if (value === null || value === undefined || isPrismaNull(value)) continue;
        data[field] = encryptJson(value);
    }
}

// ── Recursively decrypt any "enc:..." string anywhere in a result ─────────────
// This handles nested includes automatically — we don't need to know the model.
function decryptDeep(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) { obj.forEach(decryptDeep); return; }
    for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (typeof val === 'string' && val.startsWith('enc:')) {
            obj[key] = decrypt(val);
        } else if (typeof val === 'string' && val.startsWith('encj:') && ENCRYPTED_JSON_FIELD_NAMES.has(key)) {
            // Only the Json columns this client encrypts. Other `encj:` columns
            // are db/client.js's (CandidateScore.summaryJson, integrityJson, …)
            // and are left as they are: decrypting them here would put
            // recruiter-only content into any response that happens to include them.
            obj[key] = decrypt(val);
        } else if (val && typeof val === 'object') {
            decryptDeep(val);
        }
    }
}

// ── Apply encryption args before a write operation ───────────────────────────
function applyEncryptionToArgs(model, operation, args) {
    if (!args) return args;
    const cloned = { ...args };

    if ((operation === 'create' || operation === 'update') && cloned.data) {
        cloned.data = { ...cloned.data };
        encryptFields(model, cloned.data);
    }

    if (operation === 'upsert') {
        if (cloned.create) { cloned.create = { ...cloned.create }; encryptFields(model, cloned.create); }
        if (cloned.update) { cloned.update = { ...cloned.update }; encryptFields(model, cloned.update); }
    }

    if (operation === 'createMany' && Array.isArray(cloned.data)) {
        cloned.data = cloned.data.map(item => {
            const copy = { ...item };
            encryptFields(model, copy);
            return copy;
        });
    }

    if (operation === 'updateMany' && cloned.data) {
        cloned.data = { ...cloned.data };
        encryptFields(model, cloned.data);
    }

    return cloned;
}

module.exports = { ENCRYPTED_FIELDS, ENCRYPTED_JSON_FIELDS, encryptFields, decryptDeep, applyEncryptionToArgs };
