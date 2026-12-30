const test = require('node:test');
const assert = require('node:assert/strict');

const { assessResumeQuality } = require('./resumeQuality');

const GOOD_TEXT = `
JANE DOE
Senior Backend Engineer | jane@example.com

EXPERIENCE
Acme Corp - Staff Engineer (2021-03 to present)
  Owned the payments service end to end, cutting p99 latency from 800ms to 120ms.
Globex - Backend Engineer (2018-06 to 2021-02)
  Built the billing reconciliation pipeline in Go.

EDUCATION
B.Tech Computer Science, IIT Delhi, 2018
`;

const GOOD_STRUCTURED = {
    name: 'Jane Doe',
    total_experience_years: 6,
    work_experience: [
        { company: 'Acme Corp', role: 'Staff Engineer', start_date: '2021-03', end_date: 'present' },
        { company: 'Globex', role: 'Backend Engineer', start_date: '2018-06', end_date: '2021-02' },
    ],
    education: [{ degree: 'B.Tech', institution: 'IIT Delhi', year: '2018' }],
    skills: ['Go', 'Postgres'],
};

test('a well-formed resume is extractable, scoreable and has no ambiguities', () => {
    const q = assessResumeQuality(GOOD_TEXT, GOOD_STRUCTURED);
    assert.equal(q.textExtractable, true);
    assert.equal(q.scoreable, true);
    assert.deepEqual(q.ambiguities, []);
    assert.deepEqual(q.missingCriticalFields, []);
    assert.ok(q.score >= 70, `expected a high score, got ${q.score}`);
});

test('an empty resume is neither extractable nor scoreable', () => {
    const q = assessResumeQuality('', {});
    assert.equal(q.textExtractable, false);
    assert.equal(q.scoreable, false);
    assert.equal(q.wordCount, 0);
});

test('a near-empty resume from a scanned PDF is flagged as not extractable', () => {
    // A scanned page through a text-only extractor yields a handful of stray tokens —
    // below MIN_WORDS_UNREADABLE, genuinely nothing to read. Three words and up is
    // "thin but readable" (see the test below): a real distinction, not a typo.
    const q = assessResumeQuality('Jane   Doe \n', {});
    assert.equal(q.textExtractable, false);
    assert.equal(q.scoreable, false);
    assert.ok(q.ambiguities.some(a => /scanned|image|too little text/i.test(a)));
});

test('OCR garbage is detected even when the word count is high', () => {
    const garbage = Array.from({ length: 120 }, (_, i) => (i % 3 ? 'l1|' : 'rn~')).join(' ');
    const q = assessResumeQuality(garbage, {});
    assert.equal(q.scoreable, false);
    assert.ok(q.ambiguities.some(a => /garbled|unreadable|low-quality/i.test(a)));
});

// The garble check must count letters of every script. Counting only [a-zA-Z]
// would read Devanagari (and every other non-Latin script) as 100% symbols,
// indistinguishable from OCR garbage. This resume extracted cleanly; there is
// nothing wrong with it to detect.
test('genuine non-Latin prose is not misread as OCR garbage', () => {
    const hindi = 'मैंने पांच वर्षों तक सॉफ्टवेयर इंजीनियर के रूप में काम किया है और मैंने बैकएंड '
        + 'सिस्टम विकसित किए हैं जो स्केलेबल और विश्वसनीय हैं। मैंने एक छोटी टीम का नेतृत्व किया '
        + 'और उत्पादन सेवाओं का स्वामित्व लिया। मैंने कई परियोजनाओं पर काम किया है और मुझे बहुत अनुभव है।';
    const q = assessResumeQuality(hindi, {});
    assert.equal(q.textExtractable, true);
    assert.equal(q.scoreable, true);
    assert.ok(!q.ambiguities.some(a => /garbled/i.test(a)));
});

test('a missing candidate name is recorded as a missing critical field', () => {
    const q = assessResumeQuality(GOOD_TEXT, { ...GOOD_STRUCTURED, name: '' });
    assert.ok(q.missingCriticalFields.some(f => /name/i.test(f)));
});

test('work experience with no parseable dates is flagged as ambiguous', () => {
    const q = assessResumeQuality(GOOD_TEXT, {
        ...GOOD_STRUCTURED,
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: null, end_date: null }],
    });
    assert.ok(q.ambiguities.some(a => /dates/i.test(a)));
});

test('claimed years of experience conflicting with the dated history is flagged', () => {
    // Claims 15 years; the dated roles account for roughly 6.
    const q = assessResumeQuality(GOOD_TEXT, { ...GOOD_STRUCTURED, total_experience_years: 15 });
    assert.ok(q.ambiguities.some(a => /experience/i.test(a) && /conflict|inconsistent|does not match/i.test(a)));
});

test('an impossible date range is flagged', () => {
    const q = assessResumeQuality(GOOD_TEXT, {
        ...GOOD_STRUCTURED,
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2022-01', end_date: '2019-01' }],
    });
    assert.ok(q.ambiguities.some(a => /end.*before.*start|impossible/i.test(a)));
});

test('a resume with no work experience at all is flagged but still scoreable', () => {
    // A fresh graduate is a legitimate candidate, not an error. Flag, do not block.
    const q = assessResumeQuality(GOOD_TEXT, { name: 'Jane Doe', education: GOOD_STRUCTURED.education, work_experience: [] });
    assert.equal(q.scoreable, true);
    assert.ok(q.missingCriticalFields.some(f => /work experience/i.test(f)));
});

test('quality score rises with the number of populated fields', () => {
    const sparse = assessResumeQuality(GOOD_TEXT, { name: 'Jane Doe' });
    const rich = assessResumeQuality(GOOD_TEXT, GOOD_STRUCTURED);
    assert.ok(rich.score > sparse.score);
});

test('assessResumeQuality never throws on malformed structured input', () => {
    for (const bad of [null, undefined, 'a string', 42, { work_experience: 'not an array' }]) {
        assert.doesNotThrow(() => assessResumeQuality(GOOD_TEXT, bad));
    }
});

test('assessResumeQuality surfaces timeline_ambiguities so they reach human review', () => {
    const q = assessResumeQuality(
        'Jane Doe. Senior Engineer. Owned the billing platform end to end across several teams.',
        {
            name: 'Jane Doe',
            work_experience: [{ role: 'Engineer', company: 'Acme' }],
            timeline_ambiguities: ['Undated role (Engineer @ Acme): cannot compute its duration.'],
        },
    );
    assert.ok(q.ambiguities.some((a) => /Undated role/.test(a)));
});

// ─── Blocking vs advisory ──────────────────────────────────────────────────
//
// An untidy resume is not an unreadable one. Only the second needs a human.

test('partially undated roles are advisory, not blocking', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        work_experience: [
            { company: 'Acme', role: 'Engineer', start_date: '2019-01', end_date: '2022-03' },
            { company: 'Globex', role: 'Engineer' },
        ],
    });
    assert.ok(q.ambiguities.some(a => /unclear dates/.test(a)));
    assert.deepEqual(q.blocking, []);
});

test('no parseable dates anywhere IS blocking', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        work_experience: [{ company: 'Acme', role: 'Engineer' }],
    });
    assert.ok(q.blocking.some(a => /No employment dates/.test(a)));
});

test('a self-contradicting date range IS blocking', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        work_experience: [{ company: 'Acme', start_date: '2022-01', end_date: '2019-01' }],
    });
    assert.ok(q.blocking.some(a => /Impossible date range/.test(a)));
});

test('claiming MORE experience than the dated history supports IS blocking', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        total_experience_years: 12,
        work_experience: [{ company: 'Acme', start_date: '2021-01', end_date: '2023-01' }],
    });
    // The message names the direction, because "conflicts with" would read the same
    // for the case below, which is not a risk at all.
    assert.ok(q.blocking.some(a => /more than the dated history supports/.test(a)));
});

/**
 * The other direction: the resume states fewer years than its dates show. Even
 * when the difference is over the tolerance, that is a resume with nothing wrong
 * with it, so it must not block.
 */
test('understating your own experience by a normal margin is not blocking, and not a note', () => {
    // Three consecutive roles from 2017 to present, and a resume that says 7 years.
    // Nothing in the document contradicts anything.
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Arjun Rao',
        total_experience_years: 7,
        work_experience: [
            { company: 'A', start_date: '2017-01', end_date: '2019-01' },
            { company: 'B', start_date: '2019-01', end_date: '2022-01' },
            { company: 'C', start_date: '2022-01', end_date: '2024-08' },
        ],
    });
    assert.deepEqual(q.blocking, []);
    assert.equal(q.ambiguities.some(a => /dated history/.test(a)), false);
});

test('understating by an implausible margin is advisory — it can hold a candidate back', () => {
    // Stated 1 year over an eight-year history. Not a risk: a min_years floor reads the
    // dates, and the note says so. Said, and not blocking.
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        total_experience_years: 1,
        work_experience: [{ company: 'Acme', start_date: '2016-01', end_date: '2024-01' }],
    });
    assert.deepEqual(q.blocking, []);
    // Surfaced in `ambiguities`, which is shown to the recruiter and does not
    // force review on its own — the right destination for a note that is worth
    // reading and is nobody's fault.
    assert.ok(q.ambiguities.some(a => /well under the dated history/.test(a)));
});

// enrichTimeline makes total_experience_years the dated span and keeps the resume's own figure as
// stated_experience_years. This check must read the claim: reading the total would compare the dates with
// themselves, and "10 years of experience" over three dated years would not block.
test('an overstated claim still blocks once the timeline has made the dates the total', () => {
    const { enrichTimeline } = require('../ingestion/timeline');
    const facts = enrichTimeline({
        name: 'Alex Keyword',
        stated_experience_years: 10,
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2021-01', end_date: '2024-01' }],
    }, { now: new Date(2026, 8, 29) });
    assert.equal(facts.total_experience_years, 3);
    const q = assessResumeQuality('word '.repeat(200), facts);
    assert.ok(q.blocking.some(a => /Stated experience \(10 yrs\) is more than the dated history supports/.test(a)));
});

test('year-granularity timeline notes are neither surfaced nor blocking', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        work_experience: [{ company: 'Acme', start_date: '2019-01', end_date: '2022-03' }],
        timeline_ambiguities: ['Education is year-granular; gap computed to the year.'],
    });
    assert.deepEqual(q.blocking, []);
    assert.equal(q.ambiguities.some(a => /year-granular/.test(a)), false);
});

test('a parser timeline note is surfaced but does not force review on its own', () => {
    const q = assessResumeQuality('word '.repeat(200), {
        name: 'Jane Doe',
        work_experience: [{ company: 'Acme', start_date: '2019-01', end_date: '2022-03' }],
        timeline_ambiguities: ['Overlapping roles merged when computing the total.'],
    });
    assert.ok(q.ambiguities.some(a => /Overlapping roles/.test(a)));
    assert.deepEqual(q.blocking, []);
});
