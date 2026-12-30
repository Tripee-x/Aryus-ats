/**
 * Writes the demo (services/demo/data.js) into a database, and clears it again.
 *
 * Both halves run inside ONE transaction, so a reader sees yesterday's demo or
 * today's and never an empty one, and a failure leaves the old one in place. The
 * database can be 50 ms away, so everything is createMany / deleteMany.
 *
 * Only services/demo/reset.js calls this, after its checks.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const bcrypt = require('bcryptjs');
const { DEMO_MARKER, DEMO_PASSWORD, HIDDEN_MODULES } = require('./config');
const { buildDemoRows } = require('./data');
const { APPLICANTS } = require('../../demo/content');
const { encryptArgsInPlace } = require('../../db/client');
const { ALL_MODULES, DEFAULT_ROLES, accessLevelFor } = require('../../prisma/seedRoles');
const { DEFAULT_CITIES, DEFAULT_DEPARTMENTS, DEFAULT_SKILLS, sanitizeOptionValue } = require('../../utils/jobOptions');
const { mapWithConcurrency } = require('../../utils/concurrency');

// Children before parents.
const WIPED = [
    'evidenceItem', 'candidateScore', 'screeningRun', 'rubricRule', 'rubricVersion', 'screeningDecisionLog', 'reviewAssignment', 'bulkUploadItem', 'bulkUploadBatch', 'scoringJob',
    'note', 'applicationChatRead', 'activityLog', 'voiceScreeningSession', 'clientSubmission', 'clientFeedback', 'workOrder', 'interviewAssignment', 'vectorChunk', 'interview',
    'mockInterview', 'videoRoom', 'notification', 'application', 'candidateAICredential', 'candidateExperience', 'candidateEducation', 'candidateProject', 'candidate', 'job', 'vendor',
    'companySpoc', 'archivedCompanySpoc', 'companyGroup', 'companyDocument', 'staff', 'archivedStaff', 'company', 'erasureLog', 'aIConfig', 'legalSetting', 'rolePermission', 'role', 'city', 'companyMaster',
];
// Cleared by hand below: the marker must survive, and today's usage rows are what the
// daily AI budget is counted from (services/demo/aiGate.js).
const PARTLY_WIPED = ['jobOption', 'aiUsageLog', 'aILog'];

const modelName = (delegate) => delegate[0].toUpperCase() + delegate.slice(1);
const CHUNK = 500;
const UPLOADS_AT_ONCE = 8;

// What the two demo roles see beyond the shipped defaults.
const DEMO_ACCESS = {
    // There is no admin or BDM login, so work orders are for reading only, and nobody onboards companies.
    recruitment_manager: { roles_permissions: 'view', work_orders: 'view', company_creation: 'none' },
    // The reviews endpoint does not admit recruiters.
    recruiter: { roles_permissions: 'none', my_reviews: 'none', company_creation: 'none' },
};

const demoAccessFor = (roleDef, moduleKey) => (HIDDEN_MODULES.includes(moduleKey)
    ? 'none'
    : DEMO_ACCESS[roleDef.key]?.[moduleKey] ?? accessLevelFor(roleDef, moduleKey));

function referenceRows() {
    const roles = DEFAULT_ROLES.map(({ key, name, description, isSystem }) => ({ id: crypto.randomUUID(), key, name, description, isSystem }));
    const permissions = DEFAULT_ROLES.flatMap((def, i) => ALL_MODULES.map((m) => ({ roleId: roles[i].id, moduleKey: m.key, accessLevel: demoAccessFor(def, m.key) })));
    const options = [['city', DEFAULT_CITIES], ['department', DEFAULT_DEPARTMENTS], ['skill', DEFAULT_SKILLS]].flatMap(([type, labels]) => labels.map((label) => {
        const option = sanitizeOptionValue(type, label);
        return { type, label: option.label, normalizedLabel: option.normalizedLabel };
    }));
    return [['role', roles], ['rolePermission', permissions], ['jobOption', options]];
}

/** Hashed once, before the transaction: bcrypt is slow on purpose. */
async function demoHashes() {
    const [demo, unusable] = await Promise.all([bcrypt.hash(DEMO_PASSWORD, 10), bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10)]);
    return { demo, unusable };
}

/** Stores the seeded resumes and returns { urls: { applicant: url }, keys }. */
async function uploadResumes(storage) {
    const keys = [];
    const settled = await mapWithConcurrency(APPLICANTS, UPLOADS_AT_ONCE, async (a) => {
        const file = await fs.readFile(a.path);
        const put = () => storage.put(file, { fileName: a.fileName, prefix: 'resumes' });
        // One lost connection among this many files should not cost the whole reset.
        const stored = await put().catch(put);
        keys.push(stored.key);
        return [a.key, stored.url];
    });
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw Object.assign(failed.reason, { uploadedKeys: keys });
    return { urls: Object.fromEntries(settled.map((r) => r.value)), keys };
}

// A null in a Json column has to be Prisma.DbNull; leaving the key out means the same.
const withoutNulls = (row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

async function insert(tx, tables, encryptionKey) {
    let count = 0;
    for (const [delegate, rows] of tables) {
        const data = rows.map(withoutNulls);
        // The two Prisma clients keep different lists of encrypted columns. This applies
        // the screening client's; `tx` (the main client) then applies its own.
        encryptArgsInPlace(modelName(delegate), { data }, encryptionKey);
        for (let i = 0; i < data.length; i += CHUNK) await tx[delegate].createMany({ data: data.slice(i, i + CHUNK), skipDuplicates: delegate === 'jobOption' });
        count += data.length;
    }
    return count;
}

async function wipe(tx, now) {
    for (const delegate of WIPED) await tx[delegate].deleteMany({});
    await tx.jobOption.deleteMany({ where: { type: { not: DEMO_MARKER.type } } });
    // Created on first use by applicationController, outside the Prisma schema.
    const [{ notes }] = await tx.$queryRaw`SELECT to_regclass('resume_service.application_internal_notes')::text AS notes`;
    if (notes) await tx.$executeRawUnsafe('DELETE FROM resume_service.application_internal_notes');
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    await tx.aiUsageLog.deleteMany({ where: { createdAt: { lt: today } } });
    await tx.aILog.deleteMany({ where: { createdAt: { lt: today } } });
}

const writeDemo = (tx, { now, snapshots, hashes, resumeUrls, encryptionKey }) => insert(
    tx, [...referenceRows(), ...buildDemoRows({ now, snapshots, hashes, resumeUrls })], encryptionKey,
);

module.exports = { WIPED, PARTLY_WIPED, modelName, wipe, insert, writeDemo, demoHashes, uploadResumes, referenceRows };
