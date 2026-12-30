'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const headline = require('./headlineScore');
const vocab = require('./displayVocabulary');

// Three surfaces (the PDF, the recruiter summary, the client) print the same facts.
// displayVocabulary.js is the one place their words live, so they cannot drift apart.

test('the band words are headlineScore\'s own, not a second copy', () => {
    assert.equal(vocab.BAND_LABELS, headline.BAND_LABELS, 're-exported by reference, so two copies can never drift');
    assert.equal(vocab.bandLabelOf, headline.bandLabelOf);
    assert.equal(vocab.bandLabelOf('P0'), 'Strong match');
    assert.equal(vocab.bandLabelOf('Baseline'), 'Partial match');
    assert.equal(vocab.bandLabelOf('Reject'), 'Low match');
    assert.equal(vocab.bandLabelOf('nonsense'), null);
});

test('a verdict is one of three states, plus Not assessed when the rule was genuinely not evaluated', () => {
    assert.deepEqual({ ...vocab.VERDICT_STATE_LABELS }, {
        met: 'Met', partial: 'Partly met', not_met: 'Not met', not_assessed: 'Not assessed',
    });
    // The stored per_rule verdict codes.
    assert.equal(vocab.stateOfVerdict('pass'), 'met');
    assert.equal(vocab.stateOfVerdict('partial'), 'partial');
    assert.equal(vocab.stateOfVerdict('fail'), 'not_met');
    // A rule nobody could decide is "Not assessed", never "Not met" and never "Met".
    assert.equal(vocab.stateOfVerdict('needs_review'), 'not_assessed');
    assert.equal(vocab.stateOfVerdict('not_evaluated'), 'not_assessed');
    assert.equal(vocab.stateOfVerdict(undefined), 'not_assessed');
    assert.equal(vocab.stateOfVerdict(null), 'not_assessed');
    assert.equal(vocab.stateOfVerdict('garbage'), 'not_assessed');
});

test('the words a stored summary already uses read as the same three states', () => {
    for (const [word, state] of [
        ['Met', 'met'], ['Partly met', 'partial'], ['Partial', 'partial'], ['Not met', 'not_met'],
        ['Needs checking', 'not_assessed'], ['Not checked', 'not_assessed'],
        ['pass', 'met'], ['PASS', 'met'], [' fail ', 'not_met'],
    ]) {
        assert.equal(vocab.stateOfVerdict(word), state, word);
    }
    assert.equal(vocab.stateLabelOfVerdict('partial'), 'Partly met');
    assert.equal(vocab.stateLabelOfVerdict('unheard-of'), 'Not assessed');
});

test('a rule\'s tier is read the way scoreModel.js uses rule types, and P0 is never an outcome word', () => {
    // R1-R6 are type baseline (graded, weighted), P1-P4 are type p0, HF-* are baseline with
    // hard_filter true (weight null: a gate, never a weighted rule), RF* are red_flag.
    assert.equal(vocab.tierOfRule({ type: 'baseline', hard_filter: false, weight: 5 }), 'baseline');
    assert.equal(vocab.tierOfRule({ type: 'p0', weight: 26 }), 'p0');
    assert.equal(vocab.tierOfRule({ type: 'baseline', hard_filter: true, weight: null }), 'hard_filter');
    assert.equal(vocab.tierOfRule({ type: 'red_flag' }), 'red_flag');
    assert.equal(vocab.tierOfRule({ type: 'baseline', hardFilter: true }), 'hard_filter', 'the RubricRule row shape too');
    assert.equal(vocab.tierOfRule({ type: 'interview_probe' }), 'interview_probe');
    assert.equal(vocab.tierOfRule({ type: 'something-new' }), 'baseline', 'an unknown type is shown as the plainest tier, not dropped');
    assert.equal(vocab.tierOfRule(null), 'baseline');

    assert.equal(vocab.tierLabelOfRule({ type: 'p0' }), vocab.TIER_LABELS.p0);
    for (const tier of ['hard_filter', 'baseline', 'p0', 'red_flag', 'interview_probe']) {
        assert.ok(vocab.TIER_LABELS[tier], `${tier} has a label`);
    }
    // "P0" is only the name of a rubric tier: no display word for a tier or a band may print it as an
    // outcome ("P0 score", "P0 - must-have"), and no display word may say Reject.
    for (const word of [...Object.values(vocab.TIER_LABELS), ...Object.values(vocab.BAND_LABELS), ...Object.values(vocab.VERDICT_STATE_LABELS)]) {
        assert.ok(!/\bP0\b/.test(word), `"${word}" must not print P0`);
        assert.ok(!/reject/i.test(word), `"${word}" must not say reject`);
    }
    assert.equal(vocab.TIER_NAMES.p0, 'P0', 'the tier name itself is kept, for a legend that says which tier is which');
});

test('the requirement sentence: named, with observed vs required, and it says the recruiter decides', () => {
    assert.equal(
        vocab.requirementNotMetSentence({ label: '7+ years of experience', observed: 5.2, required: 7, unit: 'years' }),
        'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.'
    );
    // No numbers to show: the miss is still named.
    assert.equal(
        vocab.requirementNotMetSentence({ label: 'Work authorisation.' }),
        'Requirement not met: Work authorisation. Only its marks were withheld; the recruiter decides.'
    );
    assert.equal(
        vocab.requirementNotMetSentence({}),
        'Requirement not met: a hard requirement for this role. Only its marks were withheld; the recruiter decides.'
    );
    assert.equal(
        vocab.requirementNotMetSentence({ label: '7+ years', observed: 3, required: 7 }),
        'Requirement not met: 7+ years (3 vs 7 required). Only its marks were withheld; the recruiter decides.'
    );
    assert.equal(vocab.RUBRIC_SCORE_BEFORE_REQUIREMENT, 'Rubric score before the requirement');
});

// The sentence says only the requirement's own marks were withheld, because that is all a miss costs. Older
// stored rows end with a different tail ("Score lowered; ..."), so the pattern that recognises the sentence
// reads both, and new sentences never use the old one.
test('the requirement sentence never says the score was lowered, and its pattern still reads stored rows that do', () => {
    const fresh = vocab.requirementNotMetSentence({ label: '7+ years', observed: 3, required: 7 });
    assert.doesNotMatch(fresh, /score lowered/i);
    assert.ok(fresh.endsWith(vocab.REQUIREMENT_NOT_MET_TAIL));
    const sentence = new RegExp(`Requirement not met:.*?${vocab.REQUIREMENT_TAIL_PATTERN}`);
    assert.match(fresh, sentence);
    assert.match('Requirement not met: 7+ years (3 vs 7 required). Score lowered; the recruiter decides.', sentence,
        'a review note in the older stored wording');
    assert.doesNotMatch('Requirement not met: 7+ years. Something else entirely.', sentence);
});

// ── The interview probe line ─────────────────────────────────────────────────

test('a probe is read as "Probe in interview: <question>" and never as a verdict', () => {
    assert.equal(vocab.INTERVIEW_PROBE_PREFIX, 'Probe in interview:');
    assert.equal(
        vocab.probeText('What was tried on the settlement engine, and why was it dropped?'),
        'Probe in interview: What was tried on the settlement engine, and why was it dropped?'
    );
    // Whitespace collapses, and a question that already carries the prefix is not doubled.
    assert.equal(vocab.probeText('  Tell  me\nabout a rollback.  '), 'Probe in interview: Tell me about a rollback.');
    assert.equal(vocab.probeText('Probe in interview: Tell me about a rollback.'), 'Probe in interview: Tell me about a rollback.');
    assert.equal(vocab.probeText('probe in interview - Tell me about a rollback.'), 'Probe in interview: Tell me about a rollback.');
    // Nothing to ask is not a line.
    assert.equal(vocab.probeText(''), '');
    assert.equal(vocab.probeText(null), '');
});

test('the question of a probe rule is read from either rule shape, question first', () => {
    assert.equal(vocab.probeQuestionOf({ type: 'interview_probe', question: 'Q one?', description: 'D' }), 'Q one?');
    assert.equal(vocab.probeQuestionOf({ type: 'interview_probe', description: 'Q two?' }), 'Q two?');
    assert.equal(vocab.probeQuestionOf({ type: 'interview_probe', label: 'Q three?' }), 'Q three?');
    assert.equal(vocab.probeQuestionOf({ type: 'interview_probe' }), '');
    assert.equal(vocab.probeQuestionOf(null), '');
    // The "FAILS if" scaffolding written for the model is never a question for a person.
    assert.equal(vocab.probeQuestionOf({ type: 'interview_probe', description: 'Ask about ownership. FAILS if: nothing.' }), 'Ask about ownership.');
});
