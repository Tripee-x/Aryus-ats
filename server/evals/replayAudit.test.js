'use strict';

// The offline audit replay (evals/replayAudit.js) and its fixture pack
// (evals/fixtures/audit-2026-09-29/). Zero model calls: the model is a recorded stub.
//
// This file is a REGRESSION ANCHOR. It pins what the code did when the pack was recorded, so a
// later change can alter a behaviour on purpose and see exactly which lines of this file it moves:
//   - STORED_ANCHORS + the verdict / column tests: what the recorded run stored.
//   - KNOWN_MISMATCHES: where the current code disagrees with expected-truth.json. A change
//     that fixes one deletes its line (the "still a mismatch" test tells it to), and the row
//     is then covered by "every other truth row agrees".
//   - INTENTIONALLY_CHANGED: stored columns that changed on purpose since.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    SLUGS, loadAuditFixtures, reportModelFor, renderReportPdf, rescore, truthDiff, storedDiff,
    recordedModelOutput, shortRuleId, mismatchKey, mismatchesOf,
} = require('./replayAudit');

// What the recorded run stored. `realised` is the rubric score before any gate.
const STORED_ANCHORS = {
    rohan: { p0Score: 89, realised: 89, overallScore: 87, classification: 'P0' },
    vikram: { p0Score: 66, realised: 66, overallScore: 56, classification: 'Baseline' },
    sneha: { p0Score: 61, realised: 61, overallScore: 54, classification: 'Baseline' },
    ananya: { p0Score: 0, realised: 6, overallScore: 0, classification: 'Reject' },
    karan: { p0Score: 0, realised: 0, overallScore: 0, classification: 'Reject' },
};

// What a replay on TODAY's code produces, where the outcome changed on purpose. STORED_ANCHORS
// stays the record; each entry here gives the reason, so no anchor moves silently. `perRule`
// overrides one stored rule verdict (short id -> { verdict, earned }); `scoringPasses` is the
// CANDIDATE_SCORE calls a replay now makes when that changed (1, or 3 with the borderline
// second opinion).
const CHANGED_SINCE = {
    // Rohan has no entry: his 10.2 dated years are above the top of the 7-10 band, which counts as
    // met, so a replay reproduces the stored row.
    //
    // Vikram's 12.2 years used to read partial (2.5 of 5) for being above the band. He clears the 7+
    // requirement, so R1 is pass (5 of 5): realised 66 -> 68, overall 56 -> 57. Still Baseline and
    // still borderline, so the second opinion still runs (3 passes).
    vikram: {
        by: 'years above the band top are met',
        p0Score: 68, realised: 68, overallScore: 57, classification: 'Baseline',
        perRule: { R1: { verdict: 'pass', earned: 5 } },
    },
    // Ananya, stored as realised 6 and a flat 0 'Reject':
    //   R1: 5.2 dated years against 7 is 1.8 years short. A shortfall is graded by its size
    //       (yearsGap.js), so it reads Partly met and earns x0.8 = 4 of 5.
    //   R5: the matcher accepts word forms, so "Dockerized services" clears the keyword gate, and the
    //       stubbed clause grade (clause-verdicts.json) is partial: Docker and CI/CD, no Kubernetes.
    //       2.5 of 5.
    //   RF4 ("No role in work_experience mentions production operations ...") is an ABSENCE check
    //       (absenceFlag.js): the failed rules already charge the same fact, so it is dropped and there
    //       is no penalty.
    // A missed hard requirement is no longer collapsed into a low 'Reject' band: she is scored like
    // anyone else and the miss is named beside the score. So p0Score = realised = 13 and overall is
    // the ordinary Baseline sort key, 35.
    ananya: {
        by: 'word forms, clause grading, graded years shortfall, absence flags dropped, no Reject band',
        p0Score: 13, realised: 13, overallScore: 35, classification: 'Baseline',
        perRule: { R1: { verdict: 'partial', earned: 4 }, R5: { verdict: 'partial', earned: 2.5 } },
        // The years miss is computed in code, so the borderline second opinion cannot change the
        // outcome and is not bought: 1 scoring pass, not 3.
        scoringPasses: 1,
    },
    // Karan: 3.4 dated years against 7 is 3.6 years short, so R1 stays Not met but keeps x0.25 of its
    // 5 marks (1.25) and realised goes 0 -> 1. The red-flag penalty takes the headline back to 0. His
    // sort key is the ordinary Baseline floor, 30, not a 'Reject' band. One scoring pass, as for Ananya.
    karan: {
        by: 'graded years shortfall, no Reject band',
        p0Score: 0, realised: 1, overallScore: 30, classification: 'Baseline',
        perRule: { R1: { verdict: 'fail', earned: 1.25 } },
        scoringPasses: 1,
    },
    // Sneha: R4 and R5 no longer pass on a keyword alone. "Built a Kafka consumer service" and "worked
    // with DevOps to move them to Kubernetes" clear the gates, and the clause grades (stubbed,
    // clause-verdicts.json) are partial for both: 2.5 of 5 each. Realised 61 -> 56, overall 54 -> 52.
    sneha: {
        by: 'clause grading',
        p0Score: 56, realised: 56, overallScore: 52, classification: 'Baseline',
        perRule: { R4: { verdict: 'partial', earned: 2.5 }, R5: { verdict: 'partial', earned: 2.5 } },
    },
};

// The anchor a replay on today's code must reproduce: the stored row, plus the changes above.
function replayAnchor(slug) {
    const { by, perRule, scoringPasses, ...scores } = CHANGED_SINCE[slug] || {}; // eslint-disable-line no-unused-vars
    return { ...STORED_ANCHORS[slug], ...scores };
}
function replayPerRule(slug) {
    const overrides = (CHANGED_SINCE[slug] && CHANGED_SINCE[slug].perRule) || {};
    return fixtures.candidates[slug].score.scoreMetricsJson.per_rule.map((r) => {
        const o = overrides[shortRuleId(r.rule_id)] || {};
        return { rule_id: r.rule_id, verdict: o.verdict || r.verdict, earned: o.earned !== undefined ? o.earned : r.earned, weight: r.weight };
    });
}

// Every place the CURRENT code disagrees with expected-truth.json. Key = slug/kind/key.
// The JD asks for Python and no rule in the frozen rubric checks it.
const KNOWN_MISMATCHES = {
    'rohan/verdict/LANG-PYTHON': 'no rule checks Python',
    'vikram/verdict/LANG-PYTHON': 'no rule checks Python',
    'sneha/verdict/LANG-PYTHON': 'no rule checks Python',
    'ananya/verdict/LANG-PYTHON': 'no rule checks Python',
    'karan/verdict/LANG-PYTHON': 'no rule checks Python',
};

// Stored columns that changed on purpose since the recording: 'slug/column' -> the reason.
const DATED_YEARS = 'years come from role dates';
const INTENTIONALLY_CHANGED = {
    // Every candidate: the min-years evidence line now says the years came from role dates,
    // and the recruiter summary's Experience line carries the dated figure.
    ...Object.fromEntries(['rohan', 'vikram', 'sneha', 'ananya', 'karan'].flatMap((slug) => [
        [`${slug}/evidence`, DATED_YEARS], [`${slug}/summaryJson`, DATED_YEARS],
    ])),
    // The lens is stored as exactly its six string fields: file_name and red_flag_notes are no longer
    // kept, and an all-clear hm_flag ("No obvious flag - strong fit ...") is dropped, so the replayed
    // lens is the recorded model output through normaliseLens, not the raw object.
    ...Object.fromEntries(['rohan', 'vikram', 'sneha', 'ananya', 'karan'].map((slug) => [`${slug}/lensJson`,
        'six-field lens, no file_name/red_flag_notes, no verdict hm_flag'])),
    // Stated and dated years differ by more than a year: resume quality notes it.
    ...Object.fromEntries(['rohan', 'sneha', 'ananya', 'karan'].map((slug) => [`${slug}/resumeQualityJson`, DATED_YEARS])),
    // Vikram's "10 years in backend development" is read as his claim now, so the note appears.
    'vikram/resumeQualityJson': 'the loosely worded years claim is read and named',
    // The resume's claimed years, repeated as fact in the model's reasoning, become the dated figure
    // (yearsClaimRewrite.js): Rohan's stored "nine years" sits beside 10.2 from role dates.
    ...Object.fromEntries(['rohan', 'sneha', 'vikram', 'karan'].map((slug) => [`${slug}/reasoning`,
        'the claimed years in generated text become the dated figure'])),
    // Rohan: the R1 evidence line names the source of the years (per-rule metrics carry it); the scores are the stored ones.
    'rohan/scoreMetricsJson': `${DATED_YEARS}; the R1 detail names its source`,
    // Vikram: 12.2 years above the band top is Met, not partial: score columns move.
    ...Object.fromEntries(['overallScore', 'p0Score', 'mustHaveCredit', 'secondOpinionJson']
        .map((column) => [`vikram/${column}`, 'years above the band top are met, R1 partial -> pass'])),
    // Ananya: 5.2 dated years against 7 is a narrow miss (shortfall 26 % < 30 %), which a
    // person must look at, where 4 stated years was a wide one.
    'ananya/needsHumanReview': `${DATED_YEARS}; the miss is now narrow`,
    // Ananya: "Dockerized" now counts for R5, which moves the score columns, and the
    // pronoun guard rewrites "He passes ..." in the stored reasoning to "The candidate passes ...".
    ...Object.fromEntries(['overallScore', 'p0Score', 'scoreMetricsJson', 'mustHaveCredit', 'reasoning']
        .map((column) => [`ananya/${column}`, 'word forms (R5), pronoun guard, R5 clause graded'])),
    // Sneha's R4/R5 clause grades are partial, so her score columns move; Vikram's R4/R5 stay
    // pass but are now model-graded, which the per-rule metrics record.
    ...Object.fromEntries(['overallScore', 'p0Score', 'scoreMetricsJson', 'mustHaveCredit']
        .map((column) => [`sneha/${column}`, 'R4/R5 clause graded partial'])),
    'vikram/scoreMetricsJson': 'R4/R5 are model-graded (evaluator in the per-rule metrics)',
    // Karan: the gate's sentence now says a hard requirement was not met, instead of "candidate
    // explicitly failed a hard baseline filter" (Ananya's reasoning carries the same new sentence
    // and is listed above).
    'karan/reasoning': 'no "reject" wording in recruiter-readable text',
    // The gate no longer writes a 'Reject' classification or ceiling: a missed requirement is
    // banded by score. Ananya and Karan are Baseline with the ordinary sort key (30 floor).
    ...Object.fromEntries(['ananya', 'karan'].flatMap((slug) => [
        [`${slug}/classification`, 'banded by score, not by the miss'],
        [`${slug}/gateJson`, 'the gate writes no Reject ceiling'],
    ])),
    'karan/overallScore': 'the ordinary Baseline sort key (30 floor), not a flat 0',
    // Karan's R1 keeps x0.25 of its marks (3.6 years short), which moves the per-rule metrics and the
    // must-have credit. The metrics also carry rubric_score_before_flags and why a declared risk flag
    // did not fire: his RF4 is an absence check, so it is dropped.
    ...Object.fromEntries(['scoreMetricsJson', 'mustHaveCredit'].map((column) => [`karan/${column}`,
        'graded years shortfall; absence flags dropped with their reason'])),
    // The paid second opinion is skipped when the miss was computed in code, and the reason is recorded.
    ...Object.fromEntries(['ananya', 'karan'].map((slug) => [`${slug}/secondOpinionJson`,
        'second opinion skipped, miss computed in code; classifications read Baseline'])),
};

const fixtures = loadAuditFixtures();

// ── (a) the fixtures load ───────────────────────────────────────────────────

test('the fixture pack loads: job, JD, frozen rubric, five candidates, truth table', () => {
    const fx = loadAuditFixtures();
    assert.deepEqual(fx.slugs, ['rohan', 'vikram', 'sneha', 'ananya', 'karan']);

    assert.equal(fx.job.id, '27a76cf2-399f-473c-b6f7-bd5245f4c528');
    assert.equal(fx.job.minExperience, 7);
    assert.equal(fx.job.maxExperience, 10);
    assert.ok(fx.job.requiredSkills.includes('Python'), 'the JD requires Python ');
    assert.ok(fx.jd.includes('Python'));
    assert.equal(fx.jd.trim(), fx.job.description.trim());

    assert.equal(fx.rubric.id, '72ceb942-f2d9-4756-9789-3a07563b3157');
    assert.equal(fx.rubric.version, 1);
    assert.equal(fx.rubric.status, 'frozen');
    const dsl = fx.rubric.rubricDsl;
    for (const key of ['rubric_dsl', 'scoring_rubric', 'scoring_config', 'final_evaluation_prompt']) {
        assert.ok(dsl[key], `rubricDsl.${key} is present`);
    }
    assert.ok(fx.rubric.consensusJson && Array.isArray(fx.rubric.warnings));
    const rules = dsl.rubric_dsl.rules;
    assert.equal(rules.length, 16);
    assert.equal(fx.rubric.rules.length, 16, 'the RubricRule rows travel with the rubric');
    const disabled = rules.filter((r) => r.status === 'disabled');
    assert.deepEqual(disabled.map((r) => shortRuleId(r.rule_id)), ['R4'], 'the lost datastore rule is in the pack, disabled');
    assert.equal(rules.filter((r) => r.hard_filter === true).length, 1);
});

test('every candidate carries the stored score, its evidence and the resume text the app stored', () => {
    for (const slug of SLUGS) {
        const c = fixtures.candidates[slug];
        assert.equal(c.slug, slug);
        assert.equal(c.score.rubricVersionId, fixtures.rubric.id);
        assert.equal(c.score.applicationId, c.application.id);
        assert.equal(c.application.jobId, fixtures.job.id);
        assert.ok(c.application.resumeText.length > 1000, `${slug}: resume text is the stored extraction`);
        assert.ok(c.application.resumeText.startsWith(c.candidate.name), `${slug}: the resume starts with the candidate's name`);
        assert.ok(c.application.parsedResumeJson && Array.isArray(c.application.parsedResumeJson.work_experience), `${slug}: parsed facts`);
        assert.ok(c.evidence.length >= 10, `${slug}: the hard filter + 9 weighted rules (+ any red flag the model judged)`);
        assert.ok(c.evidence.every((e) => e.candidateScoreId === c.score.id));
        assert.equal(c.score.classification, STORED_ANCHORS[slug].classification);
        assert.equal(c.score.overallScore, STORED_ANCHORS[slug].overallScore);
        assert.equal(c.score.p0Score, STORED_ANCHORS[slug].p0Score);
        assert.equal(c.score.scoreMetricsJson.realized_score, STORED_ANCHORS[slug].realised);
    }
});

test('the pack holds decrypted values only: no ciphertext, and the application ids are the audit ones', () => {
    const prefixes = { rohan: '2b6efcdf', vikram: '1ac23b0d', sneha: '9bc309d5', ananya: '72d1bd00', karan: '4740b491' };
    for (const slug of SLUGS) {
        const c = fixtures.candidates[slug];
        assert.ok(c.application.id.startsWith(prefixes[slug]), `${slug} application id`);
        const text = JSON.stringify(c);
        assert.ok(!/"enc:|"encj:/.test(text), `${slug}: an encrypted value was left in the pack`);
        assert.equal(typeof c.score.summaryJson, 'object', `${slug}: summaryJson decrypted to an object`);
        assert.equal(typeof c.score.reasoning, 'string');
        assert.ok(c.score.lensJson && c.score.lensJson.ownership_arc, `${slug}: lensJson decrypted`);
    }
    assert.ok(!/"enc:|"encj:/.test(JSON.stringify(fixtures.rubric)));
});

test('expected-truth.json is a draft covering every candidate and every audited rule', () => {
    const { truth } = fixtures;
    assert.equal(truth.signedOff, false, 'flip to true only when a second person has checked the table');
    assert.equal(truth.source, 'hand-written for this fixture pack, not yet checked by a second person');
    for (const slug of SLUGS) {
        const t = truth.candidates[slug];
        assert.ok(t, slug);
        assert.deepEqual(
            Object.keys(t.rules),
            ['R1', 'R2', 'R4', 'R5', 'R6', 'P1', 'P2', 'P3', 'P4', 'LANG-PYTHON'],
            `${slug}: rules`,
        );
        for (const [rule, r] of Object.entries(t.rules)) {
            assert.ok(Array.isArray(r.verdicts) && r.verdicts.length > 0, `${slug} ${rule}: accepted verdicts`);
            assert.ok(r.verdicts.every((v) => ['pass', 'partial', 'fail'].includes(v)));
            assert.ok(r.reason && r.reason.length > 10, `${slug} ${rule}: one-line reason`);
        }
        assert.equal(typeof t.hardFilter.met, 'boolean');
        assert.ok(t.years.expected > 0 && t.years.tolerance > 0);
        assert.ok(t.redFlags.RF2);
    }
    // The verdicts that must never loosen.
    assert.deepEqual(truth.candidates.sneha.rules.R4.verdicts.includes('pass'), false, 'Sneha must NOT pass R4');
    assert.deepEqual(truth.candidates.sneha.rules.R5.verdicts.includes('pass'), false, 'Sneha must NOT pass R5');
    assert.deepEqual(truth.candidates.ananya.rules.R5.reasonMustNotSay, ['only in the skills list']);
    assert.equal(truth.candidates.ananya.hardFilter.met, false);
    assert.equal(truth.candidates.karan.redFlags.RF2.fires, true);
    for (const slug of SLUGS) assert.equal(truth.candidates[slug].rules.P2.probe, true, 'P2 is an interview probe');
});

// ── (b) the regression anchor: replay == stored ─────────────────────────────

for (const factsMode of ['reparse', 'stored']) {
    for (const slug of SLUGS) {
        test(`rescore(${slug}, facts=${factsMode}) reproduces the stored p0Score, realised score and every per-rule verdict`, async () => {
            const result = await rescore(slug, { fixtures, facts: factsMode });
            const stored = fixtures.candidates[slug].score;
            const anchor = replayAnchor(slug);

            assert.equal(result.p0Score, anchor.p0Score, 'p0Score');
            assert.equal(result.realised, anchor.realised, 'realised');
            assert.equal(result.overallScore, anchor.overallScore, 'overallScore');
            assert.equal(result.classification, anchor.classification, 'classification');

            // Rule by rule, in stored order: id, verdict, points earned and weight.
            assert.deepEqual(result.perRule, replayPerRule(slug));
            assert.equal(stored.p0Score, STORED_ANCHORS[slug].p0Score, 'the stored row itself never changes');
        });
    }
}

test('the verdict tallies: recorded as 8p+1part, 4p+5part, 4p+5part, 1p+8f, 9f; the intended changes moved Vikram, Sneha and Ananya', async () => {
    const tally = async (slug) => {
        const { perRule } = await rescore(slug, { fixtures });
        const n = (v) => perRule.filter((r) => r.verdict === v).length;
        return { pass: n('pass'), partial: n('partial'), fail: n('fail') };
    };
    // Years above the band top are met: Vikram's R1 partial -> pass (stored as 4p+5part).
    assert.deepEqual(await tally('rohan'), { pass: 8, partial: 1, fail: 0 });
    assert.deepEqual(await tally('vikram'), { pass: 5, partial: 4, fail: 0 });
    // R4 (Kafka consumer only) and R5 (DevOps moved it to Kubernetes) grade partial; stored as 4p+5part.
    assert.deepEqual(await tally('sneha'), { pass: 2, partial: 7, fail: 0 });
    // "Dockerized" clears R5's gate and its clause grades partial (no Kubernetes); R1 is 1.8 years short, so it
    // reads Partly met (x0.8), not fail. Stored as 1p+8f.
    assert.deepEqual(await tally('ananya'), { pass: 1, partial: 2, fail: 6 });
    assert.deepEqual(await tally('karan'), { pass: 0, partial: 0, fail: 9 });
});

test('a replay reproduces every other stored column too (narrative summary text aside), except the ones changed on purpose', async () => {
    for (const slug of SLUGS) {
        const result = await rescore(slug, { fixtures });
        const unexpected = storedDiff(slug, result, fixtures).filter((d) => !(`${slug}/${d.column}` in INTENTIONALLY_CHANGED));
        assert.deepEqual(
            unexpected.map((d) => d.column),
            [],
            `${slug}: the replay no longer reproduces ${unexpected.map((d) => d.column).join(', ')}. If a package changed it on `
            + 'purpose, add slug/column to INTENTIONALLY_CHANGED with the package and finding it belongs to.',
        );
    }
});

test('a replay uses exactly the two recorded model calls (plus the borderline second opinion), and no other', async () => {
    const allowed = new Set(['RESUME_LENS', 'CANDIDATE_SCORE']);
    for (const slug of SLUGS) {
        const { modelCalls } = await rescore(slug, { fixtures });
        assert.equal(modelCalls[0], 'RESUME_LENS');
        assert.ok(modelCalls.every((c) => allowed.has(c)), `${slug}: ${modelCalls.join(',')}`);
        // The audit run's second opinions (Vikram, Ananya, Karan) took three scoring passes; they are skipped now for a miss computed in code.
        const changed = CHANGED_SINCE[slug] && CHANGED_SINCE[slug].scoringPasses;
        const expectedPasses = changed || (fixtures.candidates[slug].score.secondOpinionJson ? 3 : 1);
        assert.equal(modelCalls.filter((c) => c === 'CANDIDATE_SCORE').length, expectedPasses, slug);
    }
});

test('a replay cannot spend: provider keys are blanked while it runs and restored after, and the clock is frozen then released', async () => {
    const before = { key: process.env.DEEPSEEK_API_KEY, groq: process.env.GROQ_API_KEY };
    process.env.DEEPSEEK_API_KEY = 'sentinel-not-a-real-key';
    delete process.env.GROQ_API_KEY;
    const RealDate = Date;
    try {
        await rescore('karan', { fixtures });
        assert.equal(process.env.DEEPSEEK_API_KEY, 'sentinel-not-a-real-key', 'restored, not left blank');
        assert.equal(process.env.GROQ_API_KEY, undefined, 'a variable that was unset stays unset');
        assert.equal(global.Date, RealDate, 'the real Date is back');
    } finally {
        if (before.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = before.key;
        if (before.groq !== undefined) process.env.GROQ_API_KEY = before.groq;
    }
});

test('a developer\'s SCREENING_* tuning variables cannot change what a replay means, and are restored after', async () => {
    const saved = { skip: process.env.SCREENING_SKIP_LENS, so: process.env.SCREENING_SECOND_OPINION };
    process.env.SCREENING_SKIP_LENS = 'true';
    process.env.SCREENING_SECOND_OPINION = 'false';
    try {
        const result = await rescore('vikram', { fixtures });
        assert.equal(result.modelCalls.filter((c) => c === 'RESUME_LENS').length, 1, 'the lens still ran');
        assert.equal(result.modelCalls.filter((c) => c === 'CANDIDATE_SCORE').length, 3, 'the second opinion still ran');
        assert.equal(result.p0Score, 68);
        assert.equal(process.env.SCREENING_SKIP_LENS, 'true');
        assert.equal(process.env.SCREENING_SECOND_OPINION, 'false');
    } finally {
        if (saved.skip === undefined) delete process.env.SCREENING_SKIP_LENS; else process.env.SCREENING_SKIP_LENS = saved.skip;
        if (saved.so === undefined) delete process.env.SCREENING_SECOND_OPINION; else process.env.SCREENING_SECOND_OPINION = saved.so;
    }
});

test('the clock is frozen at the moment the audit scored the candidate, so tenure does not drift with the calendar', async () => {
    const at = await rescore('ananya', { fixtures });
    // Nov 2022 - Present, read on 29 Sep 2026: 46 months. In January 2028 it reads 62.
    assert.equal(at.facts.work_experience[0].duration_months, 46);
    const later = await rescore('ananya', { fixtures, now: '2028-01-15T00:00:00Z' });
    assert.equal(later.facts.work_experience[0].duration_months, 62);
    assert.deepEqual(await rescore('ananya', { fixtures }).then((r) => r.perRule), at.perRule, 'default now is deterministic');
});

test('recordedModelOutput carries only what the model was asked: no deterministic rule, quotes split back into parts', () => {
    const rohan = fixtures.candidates.rohan;
    const out = recordedModelOutput(rohan).results[0];
    const ids = out.field_matches.map((m) => shortRuleId(m.rule_id)).sort();
    assert.deepEqual(ids, ['P1', 'P2', 'P3', 'P4', 'R2', 'R6'], 'R1, R4, R5 and the hard filter are decided in code');
    const p1 = out.field_matches.find((m) => shortRuleId(m.rule_id) === 'P1');
    assert.ok(Array.isArray(p1.value_from_resume) && p1.value_from_resume.length === 3, 'a compound quote is an array again');
    const r6 = out.field_matches.find((m) => shortRuleId(m.rule_id) === 'R6');
    assert.equal(typeof r6.value_from_resume, 'string');
    assert.equal(out.classification, 'P0');
    assert.equal(out.p0_score, 88, "the model's own claim, not the computed 89");

    // Ananya's stored reasoning starts with the gate's sentence; the model never wrote it.
    const ananya = recordedModelOutput(fixtures.candidates.ananya).results[0];
    assert.ok(!ananya.reasoning.startsWith('Server hard-filter gate'));
    assert.equal(ananya.red_flags_found.length, 1);
    assert.ok(ananya.red_flags_found[0].value_from_resume, 'a red flag keeps its quote');
});

test('rescore rejects an unknown candidate and a bad facts mode', async () => {
    await assert.rejects(() => rescore('nobody', { fixtures }), /Unknown audit candidate/);
    await assert.rejects(() => rescore('rohan', { fixtures, facts: 'guess' }), /facts must be/);
});

// ── (b2) displayed = applied: keyword rules with a clause ──

const shortIds = (ids) => ids.map(shortRuleId).sort();

test('a keyword rule is shown to the model only when its gate passes, and the model verdict is what counts', async () => {
    const shown = {};
    for (const slug of SLUGS) shown[slug] = shortIds((await rescore(slug, { fixtures })).shownToModel).filter((id) => id === 'R4' || id === 'R5');
    assert.deepEqual(shown, {
        rohan: ['R4', 'R5'],
        vikram: ['R4', 'R5'],
        sneha: ['R4', 'R5'],
        ananya: ['R5'], // no Kafka or equivalent anywhere: R4 fails at the gate
        karan: [], // Kafka, Docker and Kubernetes only in the skills list: both gates fail
    });
});

test('Karan\'s uncorroborated rules make no model request and stay fails computed in code', async () => {
    const karan = await rescore('karan', { fixtures });
    // The stub only answers a rule whose id is in the scorer prompt; neither R4 nor R5 was.
    assert.deepEqual(shortIds(karan.shownToModel).filter((id) => id === 'R4' || id === 'R5'), []);
    for (const id of ['R4', 'R5']) {
        const item = karan.evidence.find((e) => shortRuleId(e.ruleId) === id);
        assert.equal(item.verdict, 'fail');
        assert.equal(item.evaluator, 'deterministic', `${id} was decided in code`);
        assert.match(item.evidenceQuote, /appears only in the skills list/);
        assert.match(item.evidenceQuote, /wording was not graded/i);
    }
    // No new round-trip anywhere: the calls are the audit's own (lens + scoring passes).
    assert.ok(karan.modelCalls.every((c) => c === 'RESUME_LENS' || c === 'CANDIDATE_SCORE'));
    // One scoring pass: the miss is computed in code, so the borderline second opinion is skipped.
    assert.equal(karan.modelCalls.filter((c) => c === 'CANDIDATE_SCORE').length, 1);
});

test('Sneha R4 is partial and R5 is partial: naming the tool no longer buys a pass', async () => {
    const sneha = await rescore('sneha', { fixtures });
    const verdict = (id) => sneha.perRule.find((r) => shortRuleId(r.rule_id) === id).verdict;
    assert.equal(verdict('R4'), 'partial');
    assert.equal(verdict('R5'), 'partial');
    const item = sneha.evidence.find((e) => shortRuleId(e.ruleId) === 'R4');
    assert.equal(item.evaluator, 'model');
    assert.equal(item.quoteVerified, true, 'the clause grade is quoted from the resume and the quote traced');
    assert.equal(sneha.modelCalls.filter((c) => c === 'CANDIDATE_SCORE').length, 1, 'no extra call: the rules rode in the scorer call');
});

test('what stands is the model\'s clause verdict, not the keyword: a stub that says fail gives a fail', async () => {
    const quote = fixtures.clauseVerdicts.candidates.sneha.R4.quote;
    const result = await rescore('sneha', { fixtures, clauseVerdicts: {
        R4: { verdict: 'fail', quote }, R5: fixtures.clauseVerdicts.candidates.sneha.R5,
    } });
    assert.equal(result.perRule.find((r) => shortRuleId(r.rule_id) === 'R4').verdict, 'fail');
    // and the other way: pass is applied as given too
    const generous = await rescore('sneha', { fixtures, clauseVerdicts: {
        R4: { verdict: 'pass', quote }, R5: fixtures.clauseVerdicts.candidates.sneha.R5,
    } });
    assert.equal(generous.perRule.find((r) => shortRuleId(r.rule_id) === 'R4').verdict, 'pass');
});

test('the clause verdict stubs are labelled as stubs and every quote is a verbatim span of the resume', () => {
    assert.match(fixtures.clauseVerdicts.about, /STUBBED/);
    assert.match(fixtures.clauseVerdicts.about, /NOT recorded model output/);
    for (const [slug, rules] of Object.entries(fixtures.clauseVerdicts.candidates)) {
        for (const [id, grade] of Object.entries(rules)) {
            assert.ok(['pass', 'partial', 'fail'].includes(grade.verdict), `${slug} ${id}`);
            const text = fixtures.candidates[slug].application.resumeText.replace(/\s+/g, ' ');
            assert.ok(text.includes(grade.quote.replace(/\s+/g, ' ')), `${slug} ${id}: quote is not in the resume`);
        }
    }
});

test('the frozen audit rubric, recompiled through the lint, splits R1 and grades R4/R5 by clause', () => {
    const { applyRuleLint, evaluationModeOf, lintRubricRules } = require('../services/screening/rubricRuleLint');
    const dsl = JSON.parse(JSON.stringify(fixtures.rubric.rubricDsl));
    const rules = dsl.rubric_dsl.rules;
    const mode = (short) => evaluationModeOf(rules.find((r) => shortRuleId(r.rule_id) === short && r.status === 'active'));

    // As frozen: R4 and R5 are hybrid, R1 is a compound years rule the lint calls an error.
    assert.equal(mode('R4'), 'hybrid');
    assert.equal(mode('R5'), 'hybrid');
    assert.equal(mode('R1'), 'code');
    assert.equal(lintRubricRules(rules).length, 1);
    assert.match(lintRubricRules(rules)[0], /^Rule R1-work-experience-shows-the-6c9b37 /);

    const out = applyRuleLint({ rules, rubric: dsl.scoring_rubric });
    assert.deepEqual(out.split.map((s) => shortRuleId(s.rule_id)), ['R1']);
    assert.deepEqual(out.fellBack, [], 'the disabled datastore n_of_m rule is not touched');
    const years = rules.find((r) => shortRuleId(r.rule_id) === 'R1');
    assert.equal(years.description, 'total_experience_years in the 7-10 band');
    const qualifier = rules.find((r) => r.rule_id === out.split[0].qualifier_id);
    assert.equal(qualifier.evaluator, 'llm');
    assert.match(qualifier.description, /hands-on backend\/software engineering roles/);
    assert.match(qualifier.description, /adjacent engineering \(data, platform, DevOps\)/);
    assert.deepEqual(lintRubricRules(rules), [], 'nothing left that displays text the engine does not apply');
});

// ── (c) the truth table ─────────────────────────────────────────────────────

const rowsBySlug = {};
async function rowsFor(slug) {
    if (!rowsBySlug[slug]) rowsBySlug[slug] = truthDiff(slug, await rescore(slug, { fixtures }), fixtures);
    return rowsBySlug[slug];
}

test('truthDiff returns one row per verdict, hard filter, year total and red flag, in a fixed shape', async () => {
    for (const slug of SLUGS) {
        const rows = await rowsFor(slug);
        for (const r of rows) {
            assert.deepEqual(
                Object.keys(r).filter((k) => ['slug', 'kind', 'key', 'expected', 'actual', 'status', 'reason'].includes(k)).sort(),
                ['actual', 'expected', 'key', 'kind', 'reason', 'slug', 'status'],
            );
            assert.ok(r.status === 'ok' || r.status === 'mismatch');
        }
        const kinds = (k) => rows.filter((r) => r.kind === k);
        assert.equal(kinds('verdict').length, 10, `${slug}: 9 weighted rules + Python`);
        assert.equal(kinds('hardFilter').length, 1);
        assert.equal(kinds('years').length, 1);
        assert.equal(kinds('redFlag').length, 1);
    }
});

test('truthDiff marks a rule the rubric does not evaluate as a mismatch with a null actual, never as ok', async () => {
    const rows = await rowsFor('rohan');
    const python = rows.find((r) => r.key === 'LANG-PYTHON');
    assert.equal(python.status, 'mismatch');
    assert.equal(python.actual, null);
    assert.equal(python.inRubric, false);
});

test('truthDiff accepts any listed verdict and rejects the rest', () => {
    const base = { perRule: [], hardFilters: [], redFlags: [], evidence: [], experienceYears: 12.1 };
    const perRule = (verdict) => [{ rule_id: 'P1-work-experience-shows-the-9283d2', verdict }];
    const p1 = (verdict) => truthDiff('vikram', { ...base, perRule: perRule(verdict) }, fixtures).find((r) => r.key === 'P1');
    assert.equal(p1('pass').status, 'ok', 'Vikram P1 accepts pass');
    assert.equal(p1('partial').status, 'ok', 'and partial');
    assert.equal(p1('fail').status, 'mismatch');
    const years = (y) => truthDiff('vikram', { ...base, experienceYears: y }, fixtures).find((r) => r.kind === 'years');
    assert.equal(years(12.0).status, 'ok');
    assert.equal(years(10).status, 'mismatch', 'the stated figure is not the dates');
    assert.equal(years(null).status, 'mismatch');
});

test('truthDiff catches a reason that says the resume shows less than it does (the R5 guard)', () => {
    const base = { perRule: [], hardFilters: [], redFlags: [], experienceYears: 5.1 };
    const guard = (quote) => truthDiff('ananya', {
        ...base,
        evidence: [{ ruleId: 'R5-work-experience-contains-at-de8072', evidenceQuote: quote }],
    }, fixtures).find((r) => r.kind === 'reasonGuard');
    assert.equal(guard('Docker / Kubernetes appears only in the skills list; no work_experience entry describes doing it.').status, 'mismatch');
    assert.equal(guard('Dockerized services and set up GitHub Actions; no Kubernetes anywhere.').status, 'ok');
});

test('every truth row outside KNOWN_MISMATCHES agrees with the replay', async () => {
    const disagreements = [];
    for (const slug of SLUGS) {
        for (const r of mismatchesOf(await rowsFor(slug))) {
            if (!(mismatchKey(r) in KNOWN_MISMATCHES)) disagreements.push(`${mismatchKey(r)}: expected ${r.expected}, replay says ${r.actual}`);
        }
    }
    assert.deepEqual(disagreements, [], 'a new disagreement with the truth table: something regressed');
});

test('every KNOWN_MISMATCH is still a mismatch (delete the line when a package fixes it)', async () => {
    const current = new Set();
    for (const slug of SLUGS) for (const r of mismatchesOf(await rowsFor(slug))) current.add(mismatchKey(r));
    const fixed = Object.keys(KNOWN_MISMATCHES).filter((k) => !current.has(k));
    assert.deepEqual(fixed, [], `now agree with the truth table, remove from KNOWN_MISMATCHES: ${fixed.join(', ')}`);
    assert.equal(current.size, Object.keys(KNOWN_MISMATCHES).length);
});

// One TODO per known mismatch. Node reports them as todo while they fail and as passing
// todos once fixed, which is the visible flip; they never fail the suite.
for (const slug of SLUGS) {
    for (const [key, finding] of Object.entries(KNOWN_MISMATCHES).filter(([k]) => k.startsWith(`${slug}/`))) {
        test(`truth ${key}`, { todo: finding }, async () => {
            const row = (await rowsFor(slug)).find((r) => mismatchKey(r) === key);
            assert.equal(row.status, 'ok', `expected ${row.expected}, replay says ${row.actual}: ${row.reason}`);
        });
    }
}

test('the years the pipeline reads come from the role dates, not the stated sentence', async () => {
    const years = {};
    for (const slug of SLUGS) years[slug] = (await rescore(slug, { fixtures })).experienceYears;
    // The resumes state 9 / 10 / 7 / 4 / 2. The pipeline merges the dated
    // roles, bridging a one-month seam between back-to-back roles; that is why Ananya is 5.2
    // (62 months), where the draft truth table says ~5.1 (inside its tolerance).
    assert.deepEqual(years, { rohan: 10.2, vikram: 12.2, sneha: 9.2, ananya: 5.2, karan: 3.4 });
});

// ── the report, from the stored rows ────────────────────────────────────────

test('reportModelFor builds the report model from the stored rows, as downloadCandidateReport does', () => {
    for (const slug of SLUGS) {
        const model = reportModelFor(slug, fixtures);
        const c = fixtures.candidates[slug];
        assert.equal(model.header.candidateName, c.candidate.name);
        assert.equal(model.header.jobTitle, fixtures.job.title);
        assert.equal(model.header.rubricVersion, 1);
        assert.equal(model.header.modelUsed, 'deepseek-flash');
        assert.equal(model.scores.p0, STORED_ANCHORS[slug].p0Score);
        assert.equal(model.scores.realised, STORED_ANCHORS[slug].realised);
        // The model carries one row per scored rule (three-state), not mustHaves,
        // and prints only the recruiter-read point that adds facts (the rest restate the structured sections).
        assert.ok(model.counts.total > 0 && model.criteria.length === model.counts.total);
        assert.ok(Array.isArray(model.recruiterRead));
    }
});

test('renderReportPdf writes a PDF for each candidate', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-audit-'));
    try {
        for (const slug of SLUGS) {
            const out = await renderReportPdf(slug, path.join(dir, `${slug}.pdf`), fixtures);
            const bytes = fs.readFileSync(out);
            assert.equal(bytes.subarray(0, 5).toString(), '%PDF-', slug);
            assert.ok(bytes.length > 2000, `${slug}: a real document, not an empty shell`);
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── The years line, and rendering from rescored results ──────────

test('reportModelFor passes the stored parse facts, so the report has a years line', () => {
    for (const slug of SLUGS) {
        const model = reportModelFor(slug, fixtures);
        const stored = fixtures.candidates[slug].application.parsedResumeJson;
        assert.ok(model.years, `${slug}: no years line - the facts were not passed to the report model`);
        assert.equal(model.years.total, stored.total_experience_years, slug);
        // Rows stored before the years work carry no source: the report says so instead of claiming one.
        assert.match(model.years.text, /how it was measured was not recorded/, slug);
    }
});

test('reportModelFor with a rescore result reads the CURRENT scoring, not the stored rows', async () => {
    for (const slug of ['ananya', 'karan']) {
        const result = await rescore(slug, { fixtures });
        const stored = reportModelFor(slug, fixtures);
        const now = reportModelFor(slug, fixtures, { result });
        // The audit run scored both at 0 with the hard requirement as a reject; today the headline is the ordinary
        // score: the requirement's marks are withheld, the band follows the score, the miss is named.
        assert.equal(stored.verdict.score, 0, slug);
        assert.equal(now.verdict.score, result.p0Score, slug);
        // 0 and 1 against a bar of 75 are below 0.4 x the bar, so the same score-only rule reads "Low match".
        assert.equal(now.verdict.label, 'Low match', slug);
        assert.equal(now.requirement.notMet, true, slug);
        // The years are the ones counted from role dates, a labelled source, not the bare stored number.
        assert.match(now.years.text, /calculated from role dates/, slug);
        assert.equal(now.years.total, result.experienceYears, slug);
    }
});

test('the recruiter\'s read: the stored rows (no summary version) print one point, a rescore prints the whole current card', async () => {
    for (const slug of SLUGS) {
        const stored = reportModelFor(slug, fixtures);
        assert.ok(stored.recruiterRead.length <= 1, `${slug}: stale stored sentences are not printed`);
        for (const line of stored.recruiterRead) assert.match(line, /^Worth knowing/, slug);
        const result = await rescore(slug, { fixtures });
        const now = reportModelFor(slug, fixtures, { result });
        assert.deepEqual(now.recruiterRead.length, 5, slug);
        assert.deepEqual(now.recruiterRead, result.summary.keyPoints.map((l) => l.trim()).filter(Boolean), slug);
    }
});

test('a rescored low-match report says the requirement sentence once in its box and does not repeat it as a review reason', async () => {
    const result = await rescore('ananya', { fixtures });
    const model = reportModelFor('ananya', fixtures, { result });
    assert.equal(model.requirement.notes.length, 1);
    const sentence = model.requirement.notes[0];
    assert.equal(model.reviewReasons.some((r) => r.detail.includes(sentence)), false, JSON.stringify(model.reviewReasons));
    // What the review reason adds is kept: why a person is asked to look.
    assert.deepEqual(model.reviewReasons.map((r) => r.detail), ['Sent for review: the shortfall is narrow.']);
});

test('rescore hands back the review reasons the run would have logged (the report reads them)', async () => {
    const result = await rescore('ananya', { fixtures });
    assert.ok(Array.isArray(result.reviewReasons));
    assert.ok(result.reviewReasons.some((r) => r && r.code === 'requirement_not_met'), JSON.stringify(result.reviewReasons));
});

test('parseCliArgs: --pdf takes a directory, --rescored needs --pdf, the stored rows stay the default', () => {
    const { parseCliArgs } = require('./replayAudit');
    assert.deepEqual(parseCliArgs([]), { pdfDir: null, rescored: false });
    assert.deepEqual(parseCliArgs(['--pdf', '/tmp/x']), { pdfDir: '/tmp/x', rescored: false });
    assert.deepEqual(parseCliArgs(['--pdf', '/tmp/x', '--rescored']), { pdfDir: '/tmp/x', rescored: true });
    assert.deepEqual(parseCliArgs(['--rescored', '--pdf', '/tmp/x']), { pdfDir: '/tmp/x', rescored: true });
    assert.throws(() => parseCliArgs(['--pdf']), /usage/);
    assert.throws(() => parseCliArgs(['--rescored']), /usage/);
});

test('renderAllPdfs writes five PDFs to a temp dir, stored by default and from rescored results with rescored: true', async () => {
    const { renderAllPdfs } = require('./replayAudit');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-audit-all-'));
    try {
        const storedOut = await renderAllPdfs(path.join(dir, 'stored'), { fixtures });
        const rescoredOut = await renderAllPdfs(path.join(dir, 'rescored'), { fixtures, rescored: true });
        assert.deepEqual(storedOut.map((f) => path.basename(f)), SLUGS.map((s) => `${s}.pdf`));
        assert.deepEqual(rescoredOut.map((f) => path.basename(f)), SLUGS.map((s) => `${s}.pdf`));
        for (const f of [...storedOut, ...rescoredOut]) {
            assert.equal(fs.readFileSync(f).subarray(0, 5).toString(), '%PDF-', f);
            assert.ok(f.startsWith(dir), 'nothing is written outside the directory asked for');
        }
        // Two different renderings: the rescored Ananya report is not the stored one.
        const a = fs.readFileSync(path.join(dir, 'stored', 'ananya.pdf'));
        const b = fs.readFileSync(path.join(dir, 'rescored', 'ananya.pdf'));
        assert.notDeepEqual(a.subarray(0, 4000), b.subarray(0, 4000));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── helpers ─────────────────────────────────────────────────────────────────

test('shortRuleId reduces the compiler slug to the id a person reads', () => {
    assert.equal(shortRuleId('R1-work-experience-shows-the-6c9b37'), 'R1');
    assert.equal(shortRuleId('P4-work-experience-shows-the-c75c8f'), 'P4');
    assert.equal(shortRuleId('RF2-skills-lists-kafka-kubernetes-e6961b'), 'RF2');
    assert.equal(shortRuleId('HF-MIN-YEARS-7'), 'HF-MIN-YEARS-7');
    assert.equal(shortRuleId('R4'), 'R4');
});

test('requiring the replay module has no side effects: only fs and path at the top, the pipeline loads inside rescore()', () => {
    const src = fs.readFileSync(path.join(__dirname, 'replayAudit.js'), 'utf8');
    const topLevel = src.split('\n').filter((l) => /^const .* = require\(/.test(l));
    assert.ok(topLevel.every((l) => /'fs'|'path'/.test(l)), `top-level requires: ${topLevel.join(' | ')}`);
    assert.ok(!/dotenv|process\.env\.[A-Z_]+\s*=[^=]/.test(src.split('async function withoutProviderKeys')[0]), 'no env writes at load');
});

test('the replayed report carries the "not checked by this rubric" notice the production route computes', () => {
    for (const slug of SLUGS) {
        const stored = reportModelFor(slug, fixtures);
        assert.ok(stored.coverageNotice && /Python/.test(stored.coverageNotice), `${slug}: the frozen fixture rubric has no Python rule`);
        assert.ok(!/Kafka/.test(stored.coverageNotice), `${slug}: a skill a rule scores is not listed`);
    }
});
