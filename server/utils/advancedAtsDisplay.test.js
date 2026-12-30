const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAdvancedAtsBreakdown } = require('./advancedAtsDisplay');
const { SUMMARY_VERSION } = require('../services/screening/recruiterSummary');

const score = (over = {}) => ({
    id: 'score-1', p0Score: 78, mustHaveCredit: 0.45,
    summaryJson: { reason: 'Meets the bar.', whyStrong: ['Owned the module.'], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [] },
    resumeQualityJson: { ambiguities: [] },
    lensJson: null,
    ...over,
});

test('the risk card carries flags and timeline findings as data, and never a "pros" list', () => {
    const b = buildAdvancedAtsBreakdown(
        score({
            summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [{ note: 'Total experience is 1.7 years across three roles.', quote: 'Product Manager, 2023 - 2024' }], mustHaves: [], keyPoints: [] },
            resumeQualityJson: { ambiguities: ['Stated experience (7 yrs) exceeds the dated history (~0.8 yrs).'] },
        }),
        [],
        { career_gaps_months: [{ after_role: 'PM @ A', before_role: 'PM @ B', gap_months: 9 }], education_gap_months: [] }
    );
    assert.equal(b.engine, 'advanced');
    assert.deepEqual(b.hr.pros, [], 'a risk card has no pros — the empty list used to render as "No verified strengths recorded." under a real concern');
    assert.deepEqual(b.hr.flags, ['Total experience is 1.7 years across three roles.']);
    assert.deepEqual(b.hr.timeline.careerGaps, ['9-month gap between PM @ A and PM @ B']);
    assert.deepEqual(b.hr.timeline.educationGaps, []);
    assert.equal(b.hr.timeline.ambiguities.length, 1);
    assert.equal(b.hr.mustHavePct, 45);
    // Legacy keys are still there for older readers.
    assert.equal(b.hr.score, 45);
    assert.deepEqual(b.hr.concerns, b.hr.flags);
});

test('a clean resume has empty findings — not sentences claiming checks that are simply defaults', () => {
    const b = buildAdvancedAtsBreakdown(score(), [], {});
    assert.deepEqual(b.hr.flags, []);
    assert.deepEqual(b.hr.timeline, { careerGaps: [], educationGaps: [], ambiguities: [] });
    assert.equal(b.technical.score, 78);
});

// The applicants table and the candidate page must be able to read the raw P0 score
// and its band without reaching into the Technical card's shape, and without the
// 30-100 banded remap of overallScore.
test('the top-level P0 score, band and threshold are exposed for the headline display', () => {
    const b = buildAdvancedAtsBreakdown(
        score({ classification: 'P0', scoreMetricsJson: { thresholds: { p0_threshold: 75, min_coverage: 0.6 } } }),
        [], {}
    );
    assert.equal(b.p0Score, 78);
    assert.equal(b.band, 'P0');
    assert.equal(b.p0Threshold, 75);
});

// See docs/ATS_SCORING_STRATEGY.md §1-2: a missed hard requirement is
// a low match with a lowered score. `band` stays the stored enum for filters and old
// rows; `bandLabel` is the only band word a screen prints, and nothing else in the
// breakdown says reject.
test('a low match reads "Low match" with the lowered headline, and nothing displayed says reject', () => {
    const b = buildAdvancedAtsBreakdown(
        score({
            p0Score: 2, overallScore: 2, classification: 'Reject',
            scoreMetricsJson: { thresholds: { p0_threshold: 75, min_coverage: 0.6 }, realised_score: 6 },
            summaryJson: {
                reason: 'Requirement not met: 7+ years of experience (5.1 years vs 7 required). Only its marks were withheld; the recruiter decides.',
                whyStrong: [], whyCautious: ['Requirement not met: 7+ years of experience (5.1 years vs 7 required).'],
                redFlags: [], mustHaves: [], keyPoints: [],
            },
        }),
        [], {}
    );
    assert.equal(b.band, 'Reject', 'the stored code is unchanged');
    assert.equal(b.bandLabel, 'Low match');
    assert.equal(b.p0Score, 2);
    assert.equal(b.technical.score, 2, 'the Technical card shows the same headline');
    const shown = { ...b };
    delete shown.band; // the stored code; never printed
    assert.doesNotMatch(JSON.stringify(shown), /reject/i);
});

test('a missing classification or scoreMetricsJson reads as null, not a crash', () => {
    const b = buildAdvancedAtsBreakdown(score(), [], {});
    assert.equal(b.p0Score, 78);
    assert.equal(b.band, null);
    assert.equal(b.p0Threshold, null);
});

test('the "Why This Candidate" card never fabricates a strength beside a real flagged concern', () => {
    // An empty finding is an empty array, never synthesized prose inside the array: a
    // sentence such as "No verified strengths recorded." in `pros` would render as a green
    // positive bullet right beside a genuine concern.
    const b = buildAdvancedAtsBreakdown(
        score({
            summaryJson: { reason: 'r', whyStrong: [], whyCautious: ['No evidence of the required certification.'], redFlags: [], mustHaves: [], keyPoints: [] },
        }),
        [], {}
    );
    assert.deepEqual(b.technical.pros, [], 'no verified strengths — the empty list used to render as "No verified strengths recorded." beside a real flagged concern');
    assert.deepEqual(b.technical.concerns, ['No evidence of the required certification.']);
});

test('an older "Nothing flagged" line is reconciled with the timeline the card shows', () => {
    const b = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: ['a', 'b', 'c', 'd', 'Nothing flagged — the resume read cleanly and every claim above traces to a quote or a date calculation.'] } }),
        [],
        { career_gaps_months: [{ after_role: 'PM @ A', before_role: 'PM @ B', gap_months: 9 }] }
    );
    // The row is a stale one, so only the point that adds facts is served (printableKeyPoints).
    assert.deepEqual(b.keyPoints, ['Worth knowing: 9-month gap between PM @ A and PM @ B.']);
    // With no findings the stored line stands, on a row the current card wrote.
    const c = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', summaryVersion: SUMMARY_VERSION, whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: ['a', 'b', 'c', 'd', 'Nothing flagged — x'] } }),
        [], {}
    );
    assert.equal(c.keyPoints[4], 'Nothing flagged — x');
});

// The KEY SKILLS pills and "X of Y" come from the job's named skills but respect the
// rubric: a skill whose only rubric rule the recruiter set to weight 0 is neither shown
// as missing nor counted.
const { buildAdvancedSkillLists } = require('./advancedAtsDisplay');
const ruleRow = (over) => ({ ruleId: 'r', type: 'baseline', description: '', weight: 10, hardFilter: false, status: 'active', ...over });
test('a job skill whose only rubric rules are out of play is not a pill or a count', () => {
    const rules = [
        ruleRow({ ruleId: 'S1', description: 'skills lists Go or Golang', weight: 10 }),
        ruleRow({ ruleId: 'S2', description: 'skills lists Rust', weight: 0 }),
        ruleRow({ ruleId: 'S3', description: 'work_experience shows Kafka in production', weight: 5, status: 'disabled' }),
    ];
    const facts = { skills: ['Go'], work_experience: [] };
    const out = buildAdvancedSkillLists({}, rules, ['Go', 'Rust', 'Kafka', 'PostgreSQL'], facts);
    assert.deepEqual(out.matched, ['Go']);
    assert.deepEqual(out.missing, ['PostgreSQL'], 'Rust (weight 0) and Kafka (disabled) are out; a skill no rule names still counts');
});
test('a skill still counts while any rule naming it is in play, and with no rubric nothing changes', () => {
    const rules = [
        ruleRow({ ruleId: 'S2', description: 'skills lists Rust', weight: 0 }),
        ruleRow({ ruleId: 'P1', type: 'p0', description: 'Built systems software in Rust or C++', weight: 40 }),
        ruleRow({ ruleId: 'H1', description: 'At least 2 years of Postgres', weight: null, hardFilter: true }),
    ];
    const facts = { skills: [], work_experience: [] };
    assert.deepEqual(buildAdvancedSkillLists({}, rules, ['Rust', 'PostgreSQL'], facts).missing, ['Rust', 'PostgreSQL']);
    assert.deepEqual(buildAdvancedSkillLists({}, [], ['Rust', 'PostgreSQL'], facts).missing, ['Rust', 'PostgreSQL']);
});

// The client shows a low match with the requirement it missed and, labelled, the rubric
// score before that requirement lowered it. Both are already stored
// (metrics.realized_score; the recruiter summary's review notes), so the breakdown hands
// them over instead of leaving the client to guess.
test('a low match carries the rubric score before the requirement and the review notes', () => {
    const note = 'Requirement not met: 7+ years of experience (role dates show 5.1). Only its marks were withheld; the recruiter decides.';
    const b = buildAdvancedAtsBreakdown(
        score({
            p0Score: 2, overallScore: 2, classification: 'Reject',
            scoreMetricsJson: { thresholds: { p0_threshold: 75 }, realized_score: 7 },
            summaryJson: { reason: note, whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [], reviewNeeded: [note, 'Second note.'] },
        }),
        [], {}
    );
    assert.equal(b.realizedScore, 7);
    assert.deepEqual(b.reviewNeeded, [note, 'Second note.']);
});

test('realizedScore falls back to the summary scoreBasis, and both are empty when absent', () => {
    const viaSummary = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [], scoreBasis: { realized: 12.5 } } }),
        [], {}
    );
    assert.equal(viaSummary.realizedScore, 12.5);
    const none = buildAdvancedAtsBreakdown(score(), [], {});
    assert.equal(none.realizedScore, null);
    assert.deepEqual(none.reviewNeeded, []);
});

// The card states a missed requirement once (reason + experience line) and not in the
// review notes, so the list tooltip reads the sentences from their own field.
test('requirementNotes: the summary\'s sentences are handed over whole, and only strings', () => {
    const note = 'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.';
    const b = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: [], requirementNotes: [note, '', null, 7] } }),
        [], {}
    );
    assert.deepEqual(b.requirementNotes, [note]);
    // A row stored without the field has none, as an empty list, never undefined.
    assert.deepEqual(buildAdvancedAtsBreakdown(score(), [], {}).requirementNotes, []);
});


// ── Interview probes and the skill pills ──────────────────────────────────────────────────────
// An interview probe is never considered (ruleScope.js), so a probe that names a job skill must not
// be read as "some rule names it but none counts", the sign of a rule the recruiter zeroed. That would
// drop a required skill the resume lacks from both matched and missing.
test('an interview probe that names a required skill does not remove the skill from the table', () => {
    const p0 = ruleRow({ ruleId: 'R1', type: 'p0', description: 'work_experience shows Python services', weight: 20 });
    const probe = ruleRow({ ruleId: 'IP1', type: 'interview_probe', description: 'What tradeoffs did you make when you adopted Kafka?', weight: null });
    const facts = { skills: ['Python'], work_experience: [] };
    const withProbe = buildAdvancedSkillLists({}, [p0, probe], ['Python', 'Kafka'], facts);
    const withoutProbe = buildAdvancedSkillLists({}, [p0], ['Python', 'Kafka'], facts);
    assert.deepEqual(withoutProbe, { matched: ['Python'], missing: ['Kafka'] });
    assert.deepEqual(withProbe, withoutProbe, 'a probe is neither coverage nor a zeroed rule');
});

test('a skill named by a probe AND a zeroed rule is still out of play; the probe does not bring it back', () => {
    const zeroed = ruleRow({ ruleId: 'S2', description: 'skills lists Rust', weight: 0 });
    const probe = ruleRow({ ruleId: 'IP1', type: 'interview_probe', description: 'Where would you not use Rust?', weight: null });
    const out = buildAdvancedSkillLists({}, [zeroed, probe], ['Rust', 'Go'], { skills: ['Go'] });
    assert.deepEqual(out, { matched: ['Go'], missing: [] });
});

// ── Screen and PDF print the same card lines ──────────────────────────────────────────────────
const STALE_POINTS = ['Verdict: Meets the bar (score 72)', 'Experience: 4 years, not disqualifying on its own', 'Worth knowing: a 9-month gap.'];
test('a stored card the current summary did not write serves only "Worth knowing" - the rule the PDF applies', () => {
    const stale = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: STALE_POINTS } }), [], {}
    );
    assert.deepEqual(stale.keyPoints, ['Worth knowing: a 9-month gap.']);
    const older = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', summaryVersion: SUMMARY_VERSION - 1, whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: STALE_POINTS } }), [], {}
    );
    assert.deepEqual(older.keyPoints, ['Worth knowing: a 9-month gap.']);
    const current = buildAdvancedAtsBreakdown(
        score({ summaryJson: { reason: 'r', summaryVersion: SUMMARY_VERSION, whyStrong: [], whyCautious: [], redFlags: [], mustHaves: [], keyPoints: STALE_POINTS } }), [], {}
    );
    assert.deepEqual(current.keyPoints, STALE_POINTS);
});

// ── A red flag is a concern only when it fired with quoted evidence ───────────────────────────
test('a red flag with no quote is not listed as a concern; a quoted one is, with its note', () => {
    const b = buildAdvancedAtsBreakdown(
        score({
            summaryJson: {
                reason: 'r', whyStrong: [], whyCautious: [], mustHaves: [], keyPoints: [],
                redFlags: [
                    { note: 'Same scope repeated across all roles', quote: '', verification: 'unverified' },
                    { note: 'Gap after the last role is not explained.', quote: 'Jan 2023 - present: career break', verification: 'verified' },
                ],
            },
        }),
        [], {}
    );
    assert.deepEqual(b.hr.flags, ['Gap after the last role is not explained.']);
    assert.deepEqual(b.hr.concerns, b.hr.flags);
});

// ── The claimed years are shown only as a labelled claim ──────────────────────────────────────
test('lens and red-flag prose stating the resume claim as fact is relabelled beside the computed total', () => {
    const facts = { total_experience_years: 5.2, stated_experience_years: 4, total_experience_source: 'role_dates', career_gaps_months: [] };
    const b = buildAdvancedAtsBreakdown(
        score({
            summaryJson: {
                reason: 'r', whyStrong: [], whyCautious: [], mustHaves: [], keyPoints: [],
                redFlags: [{ note: 'Four years of backend roles with no on-call ownership.', quote: 'Backend Engineer, 2021-2025' }],
            },
            lensJson: { ownership_arc: 'Four years total, all as an individual contributor.', domain_proximity: 'Payments.' },
        }),
        [], facts
    );
    assert.equal(b.recruiterRead.ownershipArc, 'Resume states 4 years total, all as an individual contributor.');
    assert.deepEqual(b.hr.flags, ['Resume states 4 years of backend roles with no on-call ownership.']);
    // Without dated facts nothing is rewritten: there is no yardstick.
    const legacy = buildAdvancedAtsBreakdown(
        score({ lensJson: { ownership_arc: 'Four years total, all as an individual contributor.' } }), [], {}
    );
    assert.equal(legacy.recruiterRead.ownershipArc, 'Four years total, all as an individual contributor.');
});

// ── The coverage notice and the display version ───────────────────────────────────────────────
const { ATS_DISPLAY_VERSION } = require('./advancedAtsDisplay');

test('the breakdown carries the coverage notice text it is given, and null otherwise', () => {
    assert.equal(buildAdvancedAtsBreakdown(score(), [], {}).coverageNotice, null);
    const b = buildAdvancedAtsBreakdown(score(), [], {}, { coverageNotice: { text: 'Not checked: Python.' } });
    assert.equal(b.coverageNotice, 'Not checked: Python.');
    assert.equal(buildAdvancedAtsBreakdown(score(), [], {}, { coverageNotice: { text: '  ' } }).coverageNotice, null);
    assert.equal(buildAdvancedAtsBreakdown(score(), [], {}, { coverageNotice: null }).coverageNotice, null);
});

test('the breakdown is stamped with the display version, so a copy stored by older code is rebuilt on read', () => {
    assert.ok(Number.isInteger(ATS_DISPLAY_VERSION) && ATS_DISPLAY_VERSION >= 2);
    assert.equal(buildAdvancedAtsBreakdown(score(), [], {}).displayVersion, ATS_DISPLAY_VERSION);
});
