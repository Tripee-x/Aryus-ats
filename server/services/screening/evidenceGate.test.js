const test = require('node:test');
const assert = require('node:assert/strict');

const {
    compactQuote,
    normalizeVerdict,
    verifyQuote,
    validateScoringEvidence,
} = require('./evidenceGate');

const RESUME = `
JANE DOE
Senior Backend Engineer

EXPERIENCE
Acme Corp — Staff Engineer (2021-03 to present)
  Owned the payments service end to end, cutting p99 latency from 800ms to 120ms.
  Led a team of four engineers through a zero-downtime migration.

Globex — Backend Engineer (2018-06 to 2021-02)
  Built the billing reconciliation pipeline in Go.

EDUCATION
B.Tech Computer Science, IIT Delhi, 2018
`;

test('compactQuote collapses whitespace', () => {
    assert.equal(compactQuote('  a\n\n  b   c '), 'a b c');
});

test('compactQuote truncates past the limit with an ellipsis', () => {
    const out = compactQuote('x'.repeat(300));
    assert.equal(out.length, 220);
    assert.ok(out.endsWith('...'));
});

test('compactQuote handles null and numbers', () => {
    assert.equal(compactQuote(null), '');
    assert.equal(compactQuote(7), '7');
});

test('compactQuote rejects non-primitive values instead of stringifying them', () => {
    assert.equal(compactQuote({ nonsense: true }), '');
    assert.equal(compactQuote(['a', 'b']), '');
    assert.equal(compactQuote(true), '');
    assert.equal(compactQuote(() => 'x'), '');
});

test('compactQuote still accepts strings and numbers', () => {
    assert.equal(compactQuote('  hello   world '), 'hello world');
    assert.equal(compactQuote(7), '7');
    assert.equal(compactQuote(0), '0');
});

test('normalizeVerdict maps synonyms onto the canonical four', () => {
    assert.equal(normalizeVerdict('passed'), 'pass');
    assert.equal(normalizeVerdict('YES'), 'pass');
    assert.equal(normalizeVerdict('match'), 'pass');
    assert.equal(normalizeVerdict('failed'), 'fail');
    assert.equal(normalizeVerdict('reject'), 'fail');
    assert.equal(normalizeVerdict('partial'), 'partial');
    assert.equal(normalizeVerdict('who knows'), 'needs_review');
    assert.equal(normalizeVerdict(null), 'needs_review');
});

test('verifyQuote accepts an exact substring of the resume', () => {
    assert.equal(verifyQuote('Owned the payments service end to end', RESUME), true);
});

test('verifyQuote accepts a quote whose whitespace differs from the source', () => {
    assert.equal(verifyQuote('Owned   the payments\nservice end to end', RESUME), true);
});

test('verifyQuote accepts a quote that differs only in case or punctuation', () => {
    assert.equal(verifyQuote('owned the payments service, end to end.', RESUME), true);
});

test('verifyQuote accepts a truncated quote ending in an ellipsis', () => {
    assert.equal(verifyQuote('Owned the payments service end to...', RESUME), true);
});

test('verifyQuote REJECTS a fabricated quote that is not in the resume', () => {
    assert.equal(verifyQuote('Scaled the platform to 40 million daily users', RESUME), false);
});

test('verifyQuote rejects a quote that mixes real phrases from different places', () => {
    assert.equal(verifyQuote('Owned the billing reconciliation service end to end', RESUME), false);
});

test('verifyQuote returns true when there is no source text to check against', () => {
    // Cannot verify is not the same as fabricated. The caller decides what to do;
    // this function must not report a false negative when it has nothing to compare.
    assert.equal(verifyQuote('anything at all', ''), true);
    assert.equal(verifyQuote('anything at all', null), true);
});

test('verifyQuote treats a very short quote as unverifiable-but-acceptable', () => {
    // Single tokens like "Go" or "2018" appear everywhere; substring matching on them
    // is meaningless, so they are not treated as fabrication evidence. Using words
    // absent from RESUME (rather than the real word "Go") pins the short-circuit: this
    // must pass because of the length guard, never because of an accidental substring
    // match.
    assert.equal(verifyQuote('zzz qqq', RESUME), true);
});

test('verifyQuote REJECTS a real fragment with a fabricated metric appended', () => {
    // The resume says "cutting p99 latency from 800ms to 120ms". "zero" is invented.
    assert.equal(verifyQuote('cutting p99 latency to zero', RESUME), false);
});

test('verifyQuote REJECTS a real fragment with a fabricated tail', () => {
    assert.equal(verifyQuote('Led a team of four hundred engineers', RESUME), false);
});

test('verifyQuote REJECTS a quote whose every word exists but never contiguously', () => {
    assert.equal(verifyQuote('payments team migration latency Globex', RESUME), false);
});

test('verifyQuote does not verify a non-verbatim quote with a dropped interior word', () => {
    // Not a verbatim span, so not verifiable. This routes to human review, never to a
    // rejection — the safe direction for a fabrication guard.
    assert.equal(verifyQuote('Owned the payments service end to end, cutting p99 from 800ms to 120ms', RESUME), false);
});

test('verifyQuote still accepts an exact short quote', () => {
    assert.equal(verifyQuote('Built the billing reconciliation pipeline in Go', RESUME), true);
});

test('verifyQuote REJECTS a real sentence with its metric swapped for a number from elsewhere', () => {
    assert.equal(verifyQuote('owned the payments service end to end cutting p99 latency from 800ms to 2018', RESUME), false);
});

test('verifyQuote REJECTS an inflated metric even when the phrasing is otherwise genuine', () => {
    assert.equal(verifyQuote('cutting p99 latency from 800ms to 5ms', RESUME), false);
});

test('verifyQuote REJECTS a fabricated team size inside a genuine phrase', () => {
    assert.equal(verifyQuote('Led a team of 40 engineers through a zero-downtime migration', RESUME), false);
});

test('verifyQuote accepts the genuine metric sentence verbatim', () => {
    assert.equal(verifyQuote('cutting p99 latency from 800ms to 120ms', RESUME), true);
});

test('verifyQuote REJECTS a word-form number substituted for the real one', () => {
    // Resume says "a team of four engineers". "forty" is fabricated.
    assert.equal(verifyQuote('Led a team of forty engineers through a zero-downtime migration', RESUME), false);
});

test('verifyQuote REJECTS a fabrication padded with genuine trailing words', () => {
    assert.equal(verifyQuote('Led a team of four hundred engineers through a zero-downtime migration', RESUME), false);
});

test('verifyQuote REJECTS two genuine runs stitched into one false composite claim', () => {
    // Both halves are real but describe two different employers.
    assert.equal(verifyQuote('Owned the payments service end to end, Built the billing reconciliation pipeline in Go', RESUME), false);
});

test('verifyQuote accepts a genuine quote whose word was split by a PDF line break', () => {
    const messy = 'Owned the pay-\nments service end to end, cutting p99 latency from 800ms to 120ms.';
    assert.equal(verifyQuote('Owned the payments service end to end', messy), true);
});

test('verifyQuote accepts a genuine quote across a hyphenated line-wrapped source with differing whitespace', () => {
    const messy = 'Built   the billing recon-\n  ciliation pipeline in Go';
    assert.equal(verifyQuote('built the billing reconciliation pipeline in go', messy), true);
});

test('verifyQuote matches a hyphenated compound regardless of a line break inside it', () => {
    const wrapped = 'Led a team of four engineers through a zero-\ndowntime migration';
    assert.equal(verifyQuote('through a zero-downtime migration', wrapped), true);
});

test('verifyQuote matches a hyphenated compound when only the quote is wrapped', () => {
    const source = 'Led a team of four engineers through a zero-downtime migration';
    assert.equal(verifyQuote('through a zero-\ndowntime migration', source), true);
});

test('verifyQuote folds a multi-hyphen compound consistently', () => {
    assert.equal(verifyQuote('owned end-to-end delivery', 'She owned end-to-\nend delivery of the platform'), true);
});

test('verifyQuote REJECTS a quote that drops a negating prefix', () => {
    assert.equal(verifyQuote('technical background in the relevant field',
        'Candidate has a non-technical background in the relevant field, per self-assessment.'), false);
});

test('verifyQuote REJECTS a quote that drops a negating prefix on a compliance claim', () => {
    assert.equal(verifyQuote('compliant with the audit requirements last year',
        'Prior employer systems were found non-compliant with the audit requirements last year.'), false);
});

test('verifyQuote REJECTS a quote that inflates co-founder to founder', () => {
    assert.equal(verifyQuote('founder of a fintech startup that later raised a Series A',
        'She was a co-founder of a fintech startup that later raised a Series A round.'), false);
});

test('verifyQuote REJECTS a quote matching only mid-token', () => {
    assert.equal(verifyQuote('0ms to 120ms', 'cutting p99 latency from 800ms to 120ms'), false);
});

test('verifyQuote accepts a genuine quote despite a zero-width space in the source', () => {
    assert.equal(verifyQuote('built the payments pipeline end to end',
        'built the pay​ments pipeline end to end'), true);
});

test('verifyQuote accepts a genuine quote despite a PDF ligature in the source', () => {
    assert.equal(verifyQuote('Improved efficiency of the deployment pipeline',
        'Sarah Improved eﬃciency of the deployment pipeline at Acme'), true);
});

test('verifyQuote accepts a genuine quote despite a soft hyphen in the source', () => {
    // U+00AD soft hyphen — an invisible optional-hyphenation artifact from PDF extraction.
    assert.equal(verifyQuote('the payments reconciliation pipeline',
        'built the pay­ments reconciliation pipeline in Go'), true);
});

test('verifyQuote accepts a genuine quote when OCR substituted an em-dash for a hyphen', () => {
    assert.equal(verifyQuote('a zero-downtime migration project',
        'ran a zero—downtime migration project last year'), true);
});

test('verifyQuote accepts a genuine quote that is the entire source text', () => {
    // Boundary padding must not break a match that starts at position 0 and ends at the end.
    assert.equal(verifyQuote('built the billing reconciliation pipeline in Go',
        'built the billing reconciliation pipeline in Go'), true);
});

test('validateScoringEvidence downgrades a pass with no quote to needs_review', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        candidate_name: 'Jane Doe',
        field_matches: [
            { rule_id: 'R1', match: 'pass', criteria_checked: '3 years backend', value_from_resume: '' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(result.confidence, 'low');
    assert.ok(result.evidence_warnings.some(w => /Missing evidence/.test(w)));
});

test('validateScoringEvidence downgrades a pass whose quote is not in the resume', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1',
                match: 'pass',
                criteria_checked: 'owned a service',
                value_from_resume: 'Scaled the platform to 40 million daily users',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
    assert.equal(result.confidence, 'low');
    assert.ok(result.evidence_warnings.some(w => /not found in the resume/.test(w)));
});

test('validateScoringEvidence keeps a pass whose quote is genuinely in the resume', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        confidence: 'high',
        field_matches: [
            {
                rule_id: 'R1',
                match: 'pass',
                criteria_checked: 'owned a service',
                value_from_resume: 'Owned the payments service end to end',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, true);
    assert.equal(result.confidence, 'high');
    assert.equal(result.evidence_warnings, undefined);
});

test('validateScoringEvidence downgrades a verdict citing an unknown rule_id', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'GHOST', match: 'pass', value_from_resume: 'Owned the payments service end to end' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(result.evidence_warnings.some(w => /Unknown rule_id/.test(w)));
});

test('validateScoringEvidence downgrades a pass with a missing rule_id', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { match: 'pass', criteria_checked: 'something', value_from_resume: 'Built the billing reconciliation pipeline in Go' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
});

test('validateScoringEvidence also gates a fabricated FAIL, not just a pass', () => {
    // A fabricated rejection is the most harmful direction of error.
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'R1', match: 'fail', value_from_resume: 'Has no professional experience whatsoever' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
});

test('validateScoringEvidence does not mutate the input result', () => {
    const input = { field_matches: [{ rule_id: 'R1', match: 'pass', value_from_resume: '' }] };
    validateScoringEvidence(input, { validRuleIds: new Set(['R1']), resumeText: RESUME });
    assert.equal(input.confidence, undefined);
    assert.equal(input.evidence_warnings, undefined);
});

test('validateScoringEvidence tolerates a result with no field_matches', () => {
    const { result, evidenceItems } = validateScoringEvidence({}, {});
    assert.deepEqual(evidenceItems, []);
    assert.equal(result.evidence_warnings, undefined);
});

// --- A content-free (too-short-to-check) quote must never auto-reject. ---

test('validateScoringEvidence downgrades a FAIL whose quote is too short to check, and marks it unchecked (not verified)', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'R1', match: 'fail', criteria_checked: '3 years backend', value_from_resume: 'N/A' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    // Never true for a quote that was never actually checked.
    assert.equal(evidenceItems[0].quote_verified, null);
    assert.equal(result.confidence, 'low');
    assert.ok(result.evidence_warnings.some(w => /too short|unchecked|not checked|cannot be checked/i.test(w)));
    // The ATS never rejects anyone, so no warning a recruiter can read says it was
    // "rejecting": the fail was not counted, the score was not lowered.
    assert.ok(result.evidence_warnings.every(w => !/reject/i.test(w)), result.evidence_warnings.join(' | '));
});

test('validateScoringEvidence downgrades a FAIL for each of several content-free quotes a model writes for a failing check', () => {
    for (const quote of ['None found', 'N/A', '3 years']) {
        const { evidenceItems } = validateScoringEvidence({
            field_matches: [{ rule_id: 'R1', match: 'fail', value_from_resume: quote }],
        }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

        assert.equal(evidenceItems[0].verdict, 'needs_review', `"${quote}" must be downgraded, not rejected`);
        assert.equal(evidenceItems[0].quote_verified, null, `"${quote}" must be marked unchecked`);
    }
});

test('validateScoringEvidence does NOT downgrade a PASS whose quote is too short to check', () => {
    // A short, uncheckable quote is accepted on a pass; only a fail on unchecked
    // evidence is unsafe to accept.
    const { evidenceItems } = validateScoringEvidence({
        confidence: 'high',
        field_matches: [
            { rule_id: 'R1', match: 'pass', criteria_checked: '3 years backend', value_from_resume: 'N/A' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, null);
});

test('validateScoringEvidence still marks quote_verified false (not null) for a checkable FAIL quote that is fabricated', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'R1', match: 'fail', value_from_resume: 'Scaled the platform to 40 million daily users' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

// ── compactQuote must not destroy genuine evidence ─────────────────────────────
//
// If truncation cuts mid-word, the boundary-aligned matcher correctly rejects the
// partial token and every quote longer than compactQuote's limit is falsely
// reported unverified. Truncation is what must respect words; loosening the
// matcher is what lets "technical" match inside "nontechnical".

const LONG_QUOTE_RESUME = `
Zenith Payments — Backend Engineer (2021-06 to present)
  Owned the reconciliation service end to end, cutting nightly batch failures from 12/week to under 1/week.
  Migrated the ledger datastore from MySQL to Postgres with zero downtime, serving 40M transactions/month.
  On-call for the payments pipeline; led incident response for three P1 outages.
`;

test('a genuine quote longer than the compaction limit still verifies after compaction', () => {
    const genuine = `Owned the reconciliation service end to end, cutting nightly batch failures from 12/week to under 1/week.
  Migrated the ledger datastore from MySQL to Postgres with zero downtime, serving 40M transactions/month.
  On-call for the payments pipeline; led incident response for three P1 outages.`;

    assert.ok(genuine.length > 220, 'fixture must exceed the compaction limit to exercise the path');
    assert.equal(verifyQuote(genuine, LONG_QUOTE_RESUME), true, 'sanity: the raw quote is genuinely verbatim');

    const compacted = compactQuote(genuine);
    assert.ok(compacted.length <= 220, 'compaction must still bound the length');
    assert.equal(
        verifyQuote(compacted, LONG_QUOTE_RESUME),
        true,
        'compaction must not turn a truthful candidate\'s real evidence into an unverifiable quote'
    );
});

test('compactQuote never cuts a word in half', () => {
    const source = 'alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu extra padding words here';
    const compacted = compactQuote(source, 60);

    const body = compacted.replace(/\.{3,}$/, '').trim();
    const lastWord = body.split(' ').pop();
    assert.ok(
        source.split(/\s+/).includes(lastWord),
        `truncation left a partial token "${lastWord}" that does not exist in the source`
    );
});

test('a fabricated long quote is still rejected after compaction', () => {
    const fabricated = `Owned the reconciliation service end to end, cutting nightly batch failures from 12/week to under 1/week.
  Migrated the ledger datastore from MySQL to Oracle with zero downtime, serving 900M transactions/month.
  On-call for the payments pipeline; led incident response for three P1 outages.`;

    assert.equal(
        verifyQuote(compactQuote(fabricated), LONG_QUOTE_RESUME),
        false,
        'the word-boundary fix must not weaken the fabrication guard'
    );
});

// ─── Graded verification ───────────────────────────────────────────────────
//
// The contract: DELETIONS are tolerated, INSERTIONS and REORDERINGS are not.
// Every fabrication verifyQuote rejects must still fail here, or the loosening
// has cost the fabrication guard its whole reason to exist.

const { classifyQuote, VERIFICATION } = require('./evidenceGate');

const levelOf = (quote, source = RESUME) => classifyQuote(quote, source).level;

test('classifyQuote grades a character-perfect quote as exact', () => {
    assert.equal(levelOf('cutting p99 latency from 800ms to 120ms'), VERIFICATION.EXACT);
});

test('classifyQuote grades a dropped interior word as strong, not fabricated', () => {
    // Every word is the candidate's, in their order, with "latency" omitted.
    assert.equal(
        levelOf('Owned the payments service end to end, cutting p99 from 800ms to 120ms'),
        VERIFICATION.STRONG
    );
});

test('classifyQuote grades a quote with several words dropped as strong', () => {
    assert.equal(levelOf('Owned the payments service cutting p99 latency'), VERIFICATION.STRONG);
});

test('classifyQuote treats a quote too short to check as unchecked, never fabricated', () => {
    assert.equal(levelOf('zzz qqq'), VERIFICATION.UNCHECKED);
    assert.equal(classifyQuote('anything at all', '').level, VERIFICATION.UNCHECKED);
});

// ── Every fabrication verifyQuote catches must still be NONE ──

test('classifyQuote REJECTS a wholly fabricated quote', () => {
    assert.equal(levelOf('Scaled the platform to 40 million daily users'), VERIFICATION.NONE);
});

test('classifyQuote REJECTS a swapped metric', () => {
    assert.equal(levelOf('cutting p99 latency from 800ms to 5ms'), VERIFICATION.NONE);
});

test('classifyQuote REJECTS a metric swapped for a real number from elsewhere in the document', () => {
    // "2018" IS in the resume (education year), so an order-only check would pass
    // this. The gap bound is what catches it.
    assert.equal(
        levelOf('owned the payments service end to end cutting p99 latency from 800ms to 2018'),
        VERIFICATION.NONE
    );
});

test('classifyQuote REJECTS a fabricated team size', () => {
    assert.equal(levelOf('Led a team of 40 engineers through a zero-downtime migration'), VERIFICATION.NONE);
    assert.equal(levelOf('Led a team of forty engineers through a zero-downtime migration'), VERIFICATION.NONE);
    assert.equal(levelOf('Led a team of four hundred engineers'), VERIFICATION.NONE);
});

test('classifyQuote REJECTS two genuine runs stitched across different employers', () => {
    assert.equal(
        levelOf('Owned the payments service end to end, Built the billing reconciliation pipeline in Go'),
        VERIFICATION.NONE
    );
});

test('classifyQuote REJECTS a reordered quote whose every word exists', () => {
    assert.equal(levelOf('payments team migration latency Globex'), VERIFICATION.NONE);
});

test('classifyQuote REJECTS a claim reattributed to the wrong employer', () => {
    assert.equal(levelOf('Owned the billing reconciliation service end to end'), VERIFICATION.NONE);
});

test('classifyQuote REJECTS a dropped negating prefix', () => {
    assert.equal(
        classifyQuote('technical background in the relevant field',
            'Candidate has a non-technical background in the relevant field.').level,
        VERIFICATION.NONE
    );
});

test('classifyQuote REJECTS co-founder inflated to founder', () => {
    assert.equal(
        classifyQuote('founder of a fintech startup that later raised a Series A',
            'She was a co-founder of a fintech startup that later raised a Series A round.').level,
        VERIFICATION.NONE
    );
});

test('classifyQuote REJECTS an invented word appended to a real fragment', () => {
    assert.equal(levelOf('cutting p99 latency to zero'), VERIFICATION.NONE);
});

// ── Quotes taken from the compacted copy ──

test('classifyQuote traces a quote to the compacted text the model was actually shown', () => {
    // The compactor redacts contact details, so this line exists only in the
    // compacted copy. Verifying against the original alone would report a truthful
    // quote as fabricated.
    const original = 'Contact jane@example.com — Owned the payments platform end to end.';
    const compacted = 'Contact [email] — Owned the payments platform end to end.';
    assert.equal(classifyQuote('Owned the payments platform end to end', [original, compacted]).level,
        VERIFICATION.EXACT);
});

test('classifyQuote still rejects a fabrication that appears in neither source', () => {
    const original = 'Owned the payments platform end to end.';
    const compacted = 'Owned the payments platform end to end.';
    assert.equal(classifyQuote('Owned the trading platform end to end', [original, compacted]).level,
        VERIFICATION.NONE);
});

test('validateScoringEvidence KEEPS a pass whose quote dropped an interior word', () => {
    const { result, evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1',
                match: 'pass',
                criteria_checked: 'owned a service',
                value_from_resume: 'Owned the payments service end to end, cutting p99 from 800ms to 120ms',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, true);
    assert.equal(evidenceItems[0].verification_level, VERIFICATION.STRONG);
    assert.equal(result.confidence, undefined);
});

test('validateScoringEvidence verifies against the compacted text it was given', () => {
    const original = 'Reach me on jane@example.com. Built the billing reconciliation pipeline in Go.';
    const compacted = 'Reach me on [email]. Built the billing reconciliation pipeline in Go.';
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1',
                match: 'pass',
                criteria_checked: 'built a pipeline',
                value_from_resume: 'Built the billing reconciliation pipeline in Go',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: original, sourceTexts: [compacted] });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, true);
});

// ─── Multi-span evidence ───────────────────────────────────────────────────
//
// Compound rubric rules ("typed language AND production Postgres") cannot be
// evidenced by any single resume passage. The model's only recourse is to quote
// both places, and a welded string is not a contiguous span, so each part has to
// be traced on its own.

test('classifyQuote accepts several genuine excerpts joined by an ellipsis', () => {
    assert.equal(
        levelOf('Owned the payments service end to end... Built the billing reconciliation pipeline in Go'),
        VERIFICATION.MULTI
    );
});

test('one fabricated fragment condemns the whole multi-span quote', () => {
    assert.equal(
        levelOf('Owned the payments service end to end... Scaled the platform to 40 million daily users'),
        VERIFICATION.NONE
    );
});

test('an ellipsis does NOT license a reordered composite', () => {
    // Ellipsis means "text omitted", not "any words, any order".
    assert.equal(
        levelOf('Built the billing reconciliation pipeline in Go... Led a team of forty engineers'),
        VERIFICATION.NONE
    );
});

test('a COMMA-welded composite is still a fabrication, not an excerpt', () => {
    // A comma asserts the resume says this continuously. It does not.
    assert.equal(
        levelOf('Owned the payments service end to end, Built the billing reconciliation pipeline in Go'),
        VERIFICATION.NONE
    );
});

test('validateScoringEvidence accepts an ARRAY of quotes, verifying each separately', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [{
            rule_id: 'R1',
            match: 'pass',
            criteria_checked: 'typed language AND production Postgres',
            value_from_resume: [
                'Built the billing reconciliation pipeline in Go',
                'Owned the payments service end to end',
            ],
        }],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, true);
    assert.equal(evidenceItems[0].verification_level, VERIFICATION.MULTI);
});

test('an array containing one fabricated quote is still rejected', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [{
            rule_id: 'R1',
            match: 'pass',
            criteria_checked: 'two things',
            value_from_resume: [
                'Built the billing reconciliation pipeline in Go',
                'Scaled the platform to 40 million daily users',
            ],
        }],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

// ── Who decided each item ───────────────────────────────────────────────────
// quote_verified is null for both "not checked" and "there was nothing to check"
// (a computed verdict is arithmetic, not a claim about the resume). Only
// `evaluator` separates them once the row is stored, so the model's items must be
// stamped too.

test('a model-evaluated item records that the model evaluated it', () => {
    const quote = 'Rewrote the matching engine in Go to handle partial settlement files.';
    const { evidenceItems } = validateScoringEvidence({
        candidate_name: 'Jane Doe',
        field_matches: [
            { rule_id: 'R1', match: 'pass', criteria_checked: 'ownership', value_from_resume: quote },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: quote });

    assert.equal(evidenceItems[0].evaluator, 'model',
        'a model verdict must say so, or it is indistinguishable from an unstamped row');
});

// ── NEAR tolerance: one drifted word is copying error, not fabrication ────────

test('a quote with one word in a different form (payment/payments) traces NEAR and the verdict stands', () => {
    // Resume: "Owned the payments service end to end, cutting p99 latency from 800ms to 120ms."
    // Model wrote "Owned the payment service" — singular for plural, one inflection in nine tokens.
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1', match: 'pass', criteria_checked: 'owned a service',
                value_from_resume: 'Owned the payment service end to end, cutting p99 latency from 800ms to 120ms',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(evidenceItems[0].quote_verified, true);
    assert.equal(evidenceItems[0].verification_level, 'near');
    assert.ok(evidenceItems[0].review_reasons.includes('near_quote_trace'));
    assert.equal(evidenceItems[0].confidence, 'medium');
});

test('a drifted NUMBER never traces — numbers are the claim', () => {
    // Resume says "team of four engineers"; the model wrote "team of five engineers".
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1', match: 'pass', criteria_checked: 'led a team',
                value_from_resume: 'Led a team of 5 engineers through a zero-downtime migration',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

test('a different word is a substitution, not drift — still fabrication', () => {
    // "checkout platform globally" for "payments service end to end": different words, not forms.
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1', match: 'pass', criteria_checked: 'owned a service',
                value_from_resume: 'Owned the checkout platform globally, cutting p99 latency from 800ms to 120ms',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

// ── partial is evidence too: graded when quoted, flagged when not ─────────────

test('a partial backed by a fabricated quote is downgraded to needs_review', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1', match: 'partial', criteria_checked: 'owned a service',
                value_from_resume: 'Scaled the platform to 40 million daily users',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

test('a partial with a real quote keeps its credit and is marked verified', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            {
                rule_id: 'R1', match: 'partial', criteria_checked: 'owned a service',
                value_from_resume: 'Built the billing reconciliation pipeline in Go',
            },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'partial');
    assert.equal(evidenceItems[0].quote_verified, true);
    assert.equal(evidenceItems[0].verification_level, 'exact');
});

test('a partial with no quote keeps its credit but is flagged, never zeroed', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'R1', match: 'partial', criteria_checked: 'owned a service', value_from_resume: '' },
        ],
    }, { validRuleIds: new Set(['R1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'partial');
    assert.equal(evidenceItems[0].quote_verified, null);
    assert.equal(evidenceItems[0].confidence, 'low');
    assert.ok(evidenceItems[0].review_reasons.includes('unquoted_partial'));
});

// ── fail on a WEIGHTED rule: absence has no quote ─────────────────────────────

test('on a weighted rule, a fail with no quote stands at low confidence and is labelled', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'P1', match: 'fail', criteria_checked: 'shipped an ML feature', value_from_resume: '' },
        ],
    }, { validRuleIds: new Set(['P1']), weightedRuleIds: new Set(['P1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'fail');
    assert.equal(evidenceItems[0].quote_verified, null);
    assert.equal(evidenceItems[0].confidence, 'low');
    assert.ok(evidenceItems[0].review_reasons.includes('unquoted_fail'));
});

test('on a weighted rule, a fail with an uncheckable quote ("N/A") stands too', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'P1', match: 'fail', criteria_checked: 'shipped an ML feature', value_from_resume: 'N/A' },
        ],
    }, { validRuleIds: new Set(['P1']), weightedRuleIds: new Set(['P1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'fail');
    assert.equal(evidenceItems[0].quote_verified, null);
    assert.ok(evidenceItems[0].review_reasons.includes('unchecked_fail'));
});

test('on a weighted rule, a fail on a FABRICATED quote is still downgraded — the guard is about invention', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'P1', match: 'fail', criteria_checked: 'x', value_from_resume: 'Has no professional experience whatsoever' },
        ],
    }, { validRuleIds: new Set(['P1']), weightedRuleIds: new Set(['P1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].quote_verified, false);
});

test('a HARD FILTER fail with no quote is still downgraded, whatever weightedRuleIds says', () => {
    const { evidenceItems } = validateScoringEvidence({
        field_matches: [
            { rule_id: 'R1', match: 'fail', criteria_checked: '3 years backend', value_from_resume: '' },
        ],
    }, { validRuleIds: new Set(['R1', 'P1']), weightedRuleIds: new Set(['P1']), resumeText: RESUME });

    assert.equal(evidenceItems[0].verdict, 'needs_review');
});

// ── The matched clause ───────────────────────────────────────────────────────
//
// Each per-rule answer may name which of the rule's own clauses the resume matched
// (pass | partial | fails) and excerpt it. A verdict and a clause on opposite ends contradict
// each other; the gate sends that rule to a person through the same downgrade every other
// unusable verdict takes (verdict -> needs_review, a warning, low confidence), and never
// rejects on it. A verdict with no clause, as in older stored scores, is untouched.

const { REVIEW_REASON } = require('./reviewReasons');

const CLAUSE_QUOTE = 'Owned the payments service end to end, cutting p99 latency from 800ms to 120ms.';
const clauseMatch = (extra) => ({
    rule_id: 'R1', criteria_checked: 'owned a service', value_from_resume: CLAUSE_QUOTE, ...extra,
});
const gateClause = (match, options = {}) => validateScoringEvidence(
    { field_matches: [match] },
    { validRuleIds: new Set(['R1']), resumeText: RESUME, ...options }
);

test('a pass whose matched clause is the FAILS clause is sent to a person, not scored', () => {
    const { result, evidenceItems, reasons } = gateClause(clauseMatch({
        match: 'pass', matched_clause: 'fails', clause_excerpt: 'only tuned queries, never owned the service',
    }));
    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.equal(evidenceItems[0].confidence, 'low');
    assert.ok(evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
    const record = reasons.find((r) => r.code === REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT);
    assert.equal(record.rule_id, 'R1');
    assert.equal(record.downgraded, true);
    assert.match(record.detail, /pass/);
    assert.match(record.detail, /fails/);
    // The rule is low confidence (asserted above) and the warning is kept, but the whole answer is not marked low:
    // low confidence buys the paid second opinion, and a repeat of the same prompt cannot lift a self-contradiction
    // (secondOpinionTriggers.test.js).
    assert.notEqual(result.confidence, 'low');
    assert.ok(result.evidence_warnings.some((w) => /matched clause/i.test(w)), JSON.stringify(result.evidence_warnings));
});

test('a fail whose matched clause is the PASSES clause is sent to a person too, even on a weighted rule', () => {
    const { evidenceItems } = gateClause(
        clauseMatch({ match: 'fail', matched_clause: 'pass', clause_excerpt: 'owned the service end to end' }),
        { weightedRuleIds: new Set(['R1']) }
    );
    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
});

test('the contradiction wins over the quote check: no second reason is piled on', () => {
    const { evidenceItems } = gateClause(clauseMatch({
        match: 'pass', matched_clause: 'fails', value_from_resume: 'Scaled the platform to 40 million daily users',
    }));
    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.deepEqual(evidenceItems[0].review_reasons, [REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT]);
});

test('a verdict and clause that agree keep the verdict, and the clause is recorded on the item', () => {
    for (const [match, clause] of [['pass', 'pass'], ['partial', 'partial'], ['fail', 'fails']]) {
        const { evidenceItems } = gateClause(clauseMatch({ match, matched_clause: clause, clause_excerpt: '  owned   the service ' }));
        assert.equal(evidenceItems[0].verdict, match, match);
        assert.equal(evidenceItems[0].matched_clause, clause);
        assert.equal(evidenceItems[0].clause_excerpt, 'owned the service');
        assert.ok(!evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
        assert.ok(!evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_DIFFERS_FROM_VERDICT));
    }
});

test('a one-notch difference stands - a shading difference, not a contradiction - and is only labelled', () => {
    for (const [match, clause] of [['pass', 'partial'], ['partial', 'pass'], ['partial', 'fails'], ['fail', 'partial']]) {
        const { result, evidenceItems, reasons } = gateClause(clauseMatch({ match, matched_clause: clause }));
        assert.equal(evidenceItems[0].verdict, match, `${match}/${clause}`);
        assert.ok(evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_DIFFERS_FROM_VERDICT));
        const record = reasons.find((r) => r.code === REVIEW_REASON.CLAUSE_DIFFERS_FROM_VERDICT);
        assert.equal(record.downgraded, false);
        assert.equal(record.forces_review, false);
        assert.equal(result.confidence, undefined, 'a shading difference does not lower confidence on its own');
    }
});

test('an old verdict with no matched clause is exactly what it always was', () => {
    const { evidenceItems } = gateClause(clauseMatch({ match: 'pass' }));
    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(Object.prototype.hasOwnProperty.call(evidenceItems[0], 'matched_clause'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(evidenceItems[0], 'clause_excerpt'), false);
    assert.deepEqual(evidenceItems[0].review_reasons, []);
});

test('a clause word the gate does not understand is no clause at all', () => {
    const { evidenceItems } = gateClause(clauseMatch({ match: 'pass', matched_clause: 'maybe', clause_excerpt: {} }));
    assert.equal(evidenceItems[0].verdict, 'pass');
    assert.equal(Object.prototype.hasOwnProperty.call(evidenceItems[0], 'matched_clause'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(evidenceItems[0], 'clause_excerpt'), false);
});

test('an undecided verdict has nothing for a clause to contradict', () => {
    const { evidenceItems } = gateClause(clauseMatch({ match: 'needs_review', matched_clause: 'fails' }));
    assert.equal(evidenceItems[0].verdict, 'needs_review');
    assert.ok(!evidenceItems[0].review_reasons.includes(REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT));
    assert.equal(evidenceItems[0].matched_clause, 'fails', 'still recorded for the audit');
});
