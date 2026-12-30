'use strict';

// The wording of a stored card is corrected when it is read; its numbers and verdicts are not.

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildApplicationScoreCopy } = require('../../utils/advancedAtsDisplay');
const { buildCandidateReportModel } = require('../report/candidateReportModel');
const { createScreeningRunner } = require('./screeningRunner');
const snapshots = require('../../demo/snapshots');

const LINE = '4+ years building and operating production backend services';
const scoreOf = (key) => snapshots.backend.applicants[key].score;
const RAW_FIELD = /work_experience/;

test('a requirement matched to an unrelated line of the job description is named by its own label', () => {
    const stored = scoreOf('H');
    assert.ok(JSON.stringify(stored.summaryJson).includes(LINE), 'the stored card quotes the unrelated line');
    const before = JSON.stringify(stored);
    const { atsBreakdown, atsScore, aiSummary } = buildApplicationScoreCopy({ score: stored });
    const text = JSON.stringify([atsBreakdown, aiSummary]);
    assert.ok(!text.includes(LINE));
    assert.ok(atsBreakdown.reviewNeeded.some((s) => s.includes('does not show: "Distributed systems work"')), atsBreakdown.reviewNeeded.join('\n'));
    assert.ok(text.includes('4+ years of experience'), 'the years requirement that was met is still listed');
    assert.doesNotMatch(text, RAW_FIELD);
    assert.equal(atsScore, stored.p0Score);
    assert.deepEqual(atsBreakdown.scoreExplanation.lower.map((l) => l.marksLost), stored.summaryJson.scoreExplanation.lower.map((l) => l.marksLost));
    assert.equal(JSON.stringify(stored), before, 'the stored row is not changed');
});

test('a line of the job description that is about the requirement is still quoted', () => {
    const { atsBreakdown } = buildApplicationScoreCopy({ score: scoreOf('B') });
    assert.match(atsBreakdown.reviewNeeded.join('\n'), /Comfortable in a typed or enterprise backend language: Go, Java/);
});

test('the report reads the same words as the page', () => {
    const score = scoreOf('H');
    const model = buildCandidateReportModel({
        application: {}, score, rubric: snapshots.backend.rubric, reviewReasons: score.decisions[0].detailJson.reviewReasons,
    });
    const text = JSON.stringify({ ...model, appendix: null });
    assert.ok(!text.includes(LINE));
    assert.match(JSON.stringify(model.reviewReasons), /Distributed systems work/);
    assert.doesNotMatch(text, RAW_FIELD);
});

test('the review queue and the audit view read the same words as the page', async () => {
    const score = { ...scoreOf('H'), application: {}, createdAt: new Date(0) };
    const runner = createScreeningRunner({ screeningRepo: { reviewQueue: async () => [score], scoreWithEvidence: async () => score } });
    const queue = JSON.stringify((await runner.reviewQueue()).data);
    assert.ok(!queue.includes(LINE));
    assert.match(queue, /Distributed systems work/);
    assert.doesNotMatch(queue, RAW_FIELD);
    const { rules } = await runner.scoreAudit({ scoreId: 's' });
    assert.ok(rules.length);
    assert.doesNotMatch(JSON.stringify(rules.map((r) => r.quote)), RAW_FIELD);
});
