/**
 * Unit tests for syncApplicationWithLatestScore (applicationController.js), driven
 * through its optional { prismaClient } argument, so no live Postgres is needed.
 *
 * screeningBridge's getServices().db is a separate client (it decrypts
 * summaryJson/lensJson). It is stubbed through the require cache, so requiring the
 * controller needs no live DB or DeepSeek key.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

let latestScore = null;
stub('../utils/prismaClient', { application: {}, rubricRule: {}, candidateScore: {} });
stub('../services/screeningBridge', {
    getServices: () => ({
        db: {
            candidateScore: {
                findUnique: async ({ where }) => (latestScore && where.id === latestScore.id ? latestScore : null),
            },
        },
    }),
});

const { syncApplicationWithLatestScore, isBreakdownCurrent } = require('./applicationController');
const { ATS_DISPLAY_VERSION } = require('../utils/advancedAtsDisplay');

test('isBreakdownCurrent is the single staleness predicate shared by the controller and the backfill script', () => {
    // This rule is shared with scripts/syncApplicationScores.js, so a row with no p0Score
    // key is re-synced by the script as well.
    assert.equal(isBreakdownCurrent(null, 'score-1'), false, 'no stored copy at all is stale');
    assert.equal(isBreakdownCurrent({ engine: 'advanced', scoreId: 'score-1' }, 'score-1'), false, 'an older shape (no p0Score key) is stale even when scoreId matches');
    assert.equal(isBreakdownCurrent({ engine: 'advanced', scoreId: 'score-0', p0Score: 70 }, 'score-1'), false, 'pointing at an older score is stale');
    assert.equal(isBreakdownCurrent({ engine: 'legacy', scoreId: 'score-1', p0Score: 70 }, 'score-1'), false, 'a non-advanced engine copy is never current');
    assert.equal(isBreakdownCurrent({ engine: 'advanced', scoreId: 'score-1', p0Score: null, displayVersion: ATS_DISPLAY_VERSION }, 'score-1'), true, 'a copy with the p0Score key is current even when p0Score is null (the key still exists)');
    // A copy written by older display code (no version, or a lower one) is rebuilt on read.
    assert.equal(isBreakdownCurrent({ engine: 'advanced', scoreId: 'score-1', p0Score: 70 }, 'score-1'), false, 'no displayVersion: written by older display code');
    assert.equal(isBreakdownCurrent({ engine: 'advanced', scoreId: 'score-1', p0Score: 70, displayVersion: ATS_DISPLAY_VERSION - 1 }, 'score-1'), false);
});

test('an application row whose stored copy is older than the latest CandidateScore self-heals to the latest one on read', async () => {
    latestScore = {
        id: 'score-new',
        overallScore: 81,
        rubricVersionId: null,
        summaryJson: { reason: 'r', whyStrong: ['Shipped the migration solo.'], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
        resumeQualityJson: { ambiguities: [] },
        lensJson: null,
        mustHaveCredit: 0.6,
        p0Score: 70,
    };

    const applicationRow = {
        id: 'app-1',
        atsScore: 52,
        // The stale case: this copy was built from an older score row, and a newer
        // CandidateScore exists that the row was never synced to.
        atsBreakdown: JSON.stringify({ engine: 'advanced', scoreId: 'score-old', technical: { score: 52, pros: ['stale copy'], concerns: [] } }),
        parsedResume: null,
    };

    const persistedWrites = [];
    const fakePrisma = {
        candidateScore: {
            findFirst: async ({ where, orderBy, select }) => {
                assert.equal(where.applicationId, applicationRow.id);
                assert.deepEqual(orderBy, { createdAt: 'desc' });
                assert.deepEqual(select, { id: true });
                return { id: latestScore.id };
            },
        },
        rubricRule: { findMany: async () => [] },
        application: {
            update: async ({ where, data }) => {
                assert.equal(where.id, applicationRow.id);
                persistedWrites.push(data);
                return { ...applicationRow, ...data };
            },
        },
    };

    const healed = await syncApplicationWithLatestScore(applicationRow, { prismaClient: fakePrisma });

    const healedBreakdown = JSON.parse(healed.atsBreakdown);
    assert.equal(healedBreakdown.scoreId, 'score-new', 'reading the row rebuilds the copy from the newest score, not the one it was scored under');
    assert.equal(healed.atsScore, 70, 'the score number moves with the breakdown, not just the payload; it is the computed score the ring shows');
    // The rebuilt copy is persisted (one prisma.application.update call), not just
    // handed back to this one caller.
    assert.equal(persistedWrites.length, 1);
    assert.equal(JSON.parse(persistedWrites[0].atsBreakdown).scoreId, 'score-new');
});

test('a row already pointing at the latest score but with no p0Score key is still rebuilt', async () => {
    latestScore = {
        id: 'score-current',
        overallScore: 78,
        rubricVersionId: null,
        summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
        resumeQualityJson: { ambiguities: [] },
        lensJson: null,
        mustHaveCredit: 0.5,
        p0Score: 78,
        classification: 'Baseline',
    };

    const applicationRow = {
        id: 'app-3',
        atsScore: 60,
        // scoreId already matches the latest score, but this copy has no top-level
        // p0Score/band/p0Threshold fields (buildAdvancedAtsBreakdown always sets
        // p0Score, if only to null), so it must still be treated as stale.
        atsBreakdown: JSON.stringify({ engine: 'advanced', scoreId: 'score-current', technical: { score: 60, pros: [], concerns: [] } }),
        parsedResume: null,
    };

    const persistedWrites = [];
    const fakePrisma = {
        candidateScore: { findFirst: async () => ({ id: 'score-current' }) },
        rubricRule: { findMany: async () => [] },
        application: {
            update: async ({ where, data }) => {
                assert.equal(where.id, applicationRow.id);
                persistedWrites.push(data);
                return { ...applicationRow, ...data };
            },
        },
    };

    const healed = await syncApplicationWithLatestScore(applicationRow, { prismaClient: fakePrisma });

    assert.equal(persistedWrites.length, 1, 'a breakdown without p0Score must be rebuilt even when scoreId already matches');
    const healedBreakdown = JSON.parse(healed.atsBreakdown);
    assert.ok('p0Score' in healedBreakdown, 'the rebuilt breakdown carries the new top-level p0Score key');
    assert.equal(healedBreakdown.p0Score, 78);
    assert.equal(healedBreakdown.band, 'Baseline');
});

test('a row already built from the latest score is left untouched — no write on every read', async () => {
    latestScore = { id: 'score-current' };
    const applicationRow = {
        id: 'app-2',
        atsScore: 90,
        // The current shape (it carries the p0Score key, even if it were null), already
        // pointing at the latest score: nothing to rebuild.
        atsBreakdown: JSON.stringify({ engine: 'advanced', scoreId: 'score-current', p0Score: 90, band: 'P0', displayVersion: ATS_DISPLAY_VERSION }),
    };
    let updateCalls = 0;
    const fakePrisma = {
        candidateScore: { findFirst: async () => ({ id: 'score-current' }) },
        rubricRule: { findMany: async () => [] },
        application: { update: async () => { updateCalls++; return applicationRow; } },
    };

    const result = await syncApplicationWithLatestScore(applicationRow, { prismaClient: fakePrisma });

    assert.equal(updateCalls, 0, 'the row already points at the newest score — reading it must not write');
    assert.equal(result, applicationRow);
});

test('a copy written by older display code is rebuilt once, and the rebuild carries which required skills the rubric does not score', async () => {
    latestScore = {
        id: 'score-current', overallScore: 70, rubricVersionId: 'rv-1', p0Score: 70, classification: 'Baseline',
        summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
        resumeQualityJson: { ambiguities: [] }, lensJson: null, mustHaveCredit: 0.5,
    };
    const applicationRow = {
        id: 'app-4', jobId: 'job-1', atsScore: 70,
        // Everything else is right; only the display version is missing.
        atsBreakdown: JSON.stringify({ engine: 'advanced', scoreId: 'score-current', p0Score: 70 }),
        parsedResume: null,
    };
    const writes = [];
    const fakePrisma = {
        candidateScore: { findFirst: async () => ({ id: 'score-current' }) },
        rubricRule: { findMany: async () => [] },
        job: { findUnique: async () => ({ description: 'Required:\n- Python services in production', requiredSkills: JSON.stringify(['Python', 'Kafka']) }) },
        rubricVersion: { findUnique: async () => ({ rubricDsl: { rubric_dsl: { rules: [
            { rule_id: 'R1', type: 'p0', status: 'active', weight: 10, description: 'work_experience shows Kafka in production', evaluator: 'llm', predicate: null, hard_filter: false },
        ] } } }) },
        application: { update: async ({ data }) => { writes.push(data); return { ...applicationRow, ...data }; } },
    };
    const healed = await syncApplicationWithLatestScore(applicationRow, { prismaClient: fakePrisma });
    assert.equal(writes.length, 1);
    const b = JSON.parse(healed.atsBreakdown);
    assert.equal(b.displayVersion, ATS_DISPLAY_VERSION);
    assert.match(b.coverageNotice, /Python/);
    assert.ok(!/Kafka/.test(b.coverageNotice), 'a skill a rule scores is not listed');
});

test('a job or rubric lookup that fails costs the coverage notice, never the score write', async () => {
    latestScore = {
        id: 'score-current', overallScore: 70, rubricVersionId: 'rv-1', p0Score: 70, classification: 'Baseline',
        summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
        resumeQualityJson: { ambiguities: [] }, lensJson: null, mustHaveCredit: 0.5,
    };
    const applicationRow = { id: 'app-5', jobId: 'job-1', atsScore: 1, atsBreakdown: null, parsedResume: null };
    const fakePrisma = {
        candidateScore: { findFirst: async () => ({ id: 'score-current' }) },
        rubricRule: { findMany: async () => [] },
        job: { findUnique: async () => { throw new Error('db down'); } },
        rubricVersion: { findUnique: async () => { throw new Error('db down'); } },
        application: { update: async ({ data }) => ({ ...applicationRow, ...data }) },
    };
    const healed = await syncApplicationWithLatestScore(applicationRow, { prismaClient: fakePrisma });
    const b = JSON.parse(healed.atsBreakdown);
    assert.equal(b.coverageNotice, null);
    assert.equal(b.p0Score, 70);
});
