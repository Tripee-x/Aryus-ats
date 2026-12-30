'use strict';

// The model never sees a gender (the name is masked to [[NAME]] and
// prompts/resumeLens.js says "they or the name") but can still guess one. More prompt
// text does not fix that reliably, so the generated text is checked in code instead.

const test = require('node:test');
const assert = require('node:assert/strict');

const { pronounGuard, guardNarrative } = require('./pronounGuard');
const { REVIEW_REASON } = require('./reviewReasons');

// [input, expected output]
const REWRITES = [
    // The typical lens sentence.
    ['Nothing in the resume shows him owning a service.', 'Nothing in the resume shows the candidate owning a service.'],
    ['Nothing in the resume shows him owning a service or being on call for it.',
        'Nothing in the resume shows the candidate owning a service or being on call for it.'],
    // Subject pronouns keep the verb agreeing.
    ['He has shipped two APIs.', 'The candidate has shipped two APIs.'],
    ['She owns the payouts charter.', 'The candidate owns the payouts charter.'],
    ['The work is solid, and he has held it for two years.', 'The work is solid, and the candidate has held it for two years.'],
    // Sentence-start capitalisation, in the middle of a paragraph and after a newline.
    ['Strong build record. She led the migration. He was not on call.',
        'Strong build record. The candidate led the migration. The candidate was not on call.'],
    ['First line.\nHis team was small.', 'First line.\nThe candidate\'s team was small.'],
    ['"He shipped it," the note says.', '"The candidate shipped it," the note says.'],
    // Possessives.
    ['His team of four shipped the API.', 'The candidate\'s team of four shipped the API.'],
    ['It reads as contribution on his team, not ownership.', 'It reads as contribution on the candidate\'s team, not ownership.'],
    ['The design credit is hers.', 'The design credit is the candidate\'s.'],
    ['Her team of four shipped the API.', 'The candidate\'s team of four shipped the API.'],
    ['Owned the service and her on-call rota.', 'Owned the service and the candidate\'s on-call rota.'],
    // "her" as an object.
    ['Nothing suggests the team relied on her.', 'Nothing suggests the team relied on the candidate.'],
    ['The manager promoted her to lead.', 'The manager promoted the candidate to lead.'],
    ['They gave her the ownership of billing.', 'They gave the candidate the ownership of billing.'],
    ['It shows her and the team shipping together.', 'It shows the candidate and the team shipping together.'],
    ['The role let her lead the launch.', 'The role let the candidate lead the launch.'],
    // Objects and reflexives.
    ['The resume gives him no credit for the launch.', 'The resume gives the candidate no credit for the launch.'],
    ['Taught himself Go on the job.', 'Taught themselves Go on the job.'],
    ['She taught herself Go on the job.', 'The candidate taught themselves Go on the job.'],
    // Contractions.
    ["He's owned the billing service since 2022.", 'The candidate has owned the billing service since 2022.'],
    ["She's the on-call owner today.", 'The candidate is the on-call owner today.'],
    ["He'll need to show scale.", 'The candidate will need to show scale.'],
    // Curly apostrophes, as pasted from a document.
    ['He’s been the owner since 2022.', 'The candidate has been the owner since 2022.'],
    // Paired forms collapse to one phrase instead of repeating it.
    ['He/she owned the service.', 'The candidate owned the service.'],
    ['Shows his or her ownership clearly.', 'Shows the candidate\'s ownership clearly.'],
    ['Shows his/her ownership clearly.', 'Shows the candidate\'s ownership clearly.'],
    ['Nothing shows him or her leading.', 'Nothing shows the candidate leading.'],
    // Several in one string.
    ['He said his team trusted him.', 'The candidate said the candidate\'s team trusted the candidate.'],
    // Trailing pronoun at the end of the text.
    ['The lead role went to her', 'The lead role went to the candidate'],
];

for (const [input, expected] of REWRITES) {
    test(`rewrites: ${input.slice(0, 60)}`, () => {
        const out = pronounGuard(input);
        assert.equal(out.text, expected);
        assert.ok(out.replaced >= 1);
    });
}

// Text that must come back untouched, with replaced 0.
const UNTOUCHED = [
    'The candidate owned the payouts service and their team of four.',
    'They shipped the API and their manager trusted them.',
    'Nothing in the resume shows Ananya owning a service.',
    'There is nothing here about the theme, the shell, the hero banner or Hershey.',
    'Here, where the ether is thin, the herbs were their own.',
    'The shelf, shear and sheet-metal work is unrelated.',
    'Worked on the HE sector and the HIS and HER modules of the record system.',
    'Then he-said-she-said style docs are not a pronoun use.',
    'Owned the Heroku deployments and the Hermes service.',
    'Shepherded the migration.',
    '',
];

for (const input of UNTOUCHED) {
    test(`leaves alone: ${input.slice(0, 60) || '(empty)'}`, () => {
        const out = pronounGuard(input);
        assert.equal(out.text, input);
        assert.equal(out.replaced, 0);
    });
}

test('replaced counts every rewrite', () => {
    assert.equal(pronounGuard('He said his team trusted him.').replaced, 3);
    assert.equal(pronounGuard('Neutral text.').replaced, 0);
    assert.equal(pronounGuard('He/she and his or her team.').replaced, 2);
});

test('is idempotent: a rewritten string passes through unchanged', () => {
    const once = pronounGuard('He said his team trusted him. She taught herself Go.').text;
    const twice = pronounGuard(once);
    assert.equal(twice.text, once);
    assert.equal(twice.replaced, 0);
});

test('non-strings pass through without throwing', () => {
    for (const v of [null, undefined, 42, {}, [], true]) {
        const out = pronounGuard(v);
        assert.equal(out.text, v);
        assert.equal(out.replaced, 0);
    }
});

// ── guardNarrative: the recruiter-facing strings of a scored result ───────────

const scored = () => ({
    candidate_name: '[[NAME]]',
    reasoning: 'Solid backend work. Nothing shows him owning a service.',
    field_matches: [
        { rule_id: 'R1', match: 'partial', value_from_resume: 'He led the team of four', note: 'Her scope is one team.' },
        { rule_id: 'R2', match: 'fail', value_from_resume: '', note: 'No evidence.' },
    ],
    red_flags: [{ rule_id: 'RF1', evidence_quote: 'She left after a month', note: 'Short stay; she left after a month.' }],
    strengths: [{ rule_id: 'R3', claim: 'His caching work cut load.', evidence_quote: 'His caching work' }],
    evidence_items: [{ rule_id: 'R1', evidence_quote: 'He led the team of four' }],
    lens_json: {
        file_name: 'her_resume.pdf',
        ownership_arc: 'Nothing in the resume shows him owning a service.',
        domain_proximity: 'Startup food delivery; he has not worked at scale.',
        craft_signals: 'Built APIs, Redis caching and queues.',
        red_flag_notes: ['She has a one-year role.'],
        hm_flag: false,
    },
    review_reasons: [],
});

test('guardNarrative rewrites the generated narrative fields and nothing else', () => {
    const result = scored();
    const replaced = guardNarrative(result);
    assert.equal(replaced, 7);
    assert.equal(result.reasoning, 'Solid backend work. Nothing shows the candidate owning a service.');
    assert.equal(result.field_matches[0].note, 'The candidate\'s scope is one team.');
    assert.equal(result.red_flags[0].note, 'Short stay; the candidate left after a month.');
    assert.equal(result.strengths[0].claim, 'The candidate\'s caching work cut load.');
    assert.equal(result.lens_json.ownership_arc, 'Nothing in the resume shows the candidate owning a service.');
    assert.equal(result.lens_json.domain_proximity, 'Startup food delivery; the candidate has not worked at scale.');
    assert.deepEqual(result.lens_json.red_flag_notes, ['The candidate has a one-year role.']);
    assert.equal(result.lens_json.hm_flag, false);
});

test('guardNarrative never edits quotes taken from the resume or the file name', () => {
    const result = scored();
    guardNarrative(result);
    assert.equal(result.field_matches[0].value_from_resume, 'He led the team of four');
    assert.equal(result.red_flags[0].evidence_quote, 'She left after a month');
    assert.equal(result.strengths[0].evidence_quote, 'His caching work');
    assert.equal(result.evidence_items[0].evidence_quote, 'He led the team of four');
    assert.equal(result.lens_json.file_name, 'her_resume.pdf');
});

test('guardNarrative records one informational, non-forcing review reason with the count', () => {
    const result = scored();
    const replaced = guardNarrative(result);
    const reasons = result.review_reasons.filter((r) => r.code === REVIEW_REASON.PRONOUN_REWRITTEN);
    assert.equal(reasons.length, 1);
    assert.equal(reasons[0].scope, 'candidate');
    assert.equal(reasons[0].forces_review, false);
    assert.equal(reasons[0].downgraded, false);
    assert.match(reasons[0].detail, new RegExp(`\\b${replaced}\\b`));
});

test('guardNarrative on neutral text changes nothing and records nothing', () => {
    const result = {
        reasoning: 'They own the billing service.',
        field_matches: [{ rule_id: 'R1', note: 'Met.' }],
        lens_json: { ownership_arc: 'They owned it.' },
        review_reasons: [],
    };
    const before = JSON.stringify(result);
    assert.equal(guardNarrative(result), 0);
    assert.equal(JSON.stringify(result), before);
});

test('guardNarrative copes with a missing lens, missing arrays and a missing review_reasons list', () => {
    const result = { reasoning: 'He led it.', lens_json: null };
    assert.equal(guardNarrative(result), 1);
    assert.equal(result.reasoning, 'The candidate led it.');
    assert.equal(result.review_reasons.length, 1);
    assert.equal(guardNarrative(null), 0);
    assert.equal(guardNarrative({}), 0);
});
