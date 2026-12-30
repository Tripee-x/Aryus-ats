const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { renderCandidateReportPdf } = require('./candidateReportPdf');

// pdfkit renders text as hex-string TJ arrays with per-glyph kerning
// adjustments, not literal `(text) Tj` — a naive substring search over the raw
// bytes finds nothing real. Real extraction needs a real PDF text layer, so
// this uses the same pdfjs-dist path the rest of this repo already reads PDFs
// with (services/ingestion/pdf.js), rather than inventing a second parser.
//
// Every text item is returned with its position (transform[4], transform[5]:
// x and baseline y measured from the BOTTOM of the page) so a test can assert
// where things were drawn, not just that they were drawn. Stream order is not
// enough for the footer: it is drawn first on every page, so a footer that
// lands on top of body text still reads as one contiguous string.
async function extractPages(buf) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    const pages = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
        const page = await doc.getPage(pageNo);
        const content = await page.getTextContent();
        const items = content.items
            .filter((item) => typeof item.str === 'string' && item.str.trim() !== '')
            .map((item) => ({ str: item.str, x: item.transform[4], y: item.transform[5] }));
        pages.push({ items, text: items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim() });
    }
    await doc.destroy();
    return pages;
}

// The bottom margin is 66pt: body text baselines are above it, the footer's are below it.
const BOTTOM_MARGIN = 66;
const isFooterItem = (item) => item.y < BOTTOM_MARGIN;

const allText = (pages) => pages.map((p) => p.text).join('\n');

const model = () => ({
    header: { candidateName: 'Meera Raghavan', jobTitle: 'Senior Backend Engineer', generatedAt: '2026-09-17', rubricVersion: 3, modelUsed: 'deepseek-v4-flash' },
    verdict: { score: 78, tone: 'strong', bandLabel: 'Strong match', label: 'Strong match', threshold: 75, needsReview: false },
    requirement: { notMet: false, notes: [], rubricScoreBefore: null },
    hardRequirements: [{
        ruleId: 'HF-MIN-YEARS-7', label: '7+ years of experience', state: 'met', stateLabel: 'Met',
        observed: 10.2, required: 7, unit: 'years', detail: 'total time worked across every role = 10.2 from role dates, at or above the required 7.',
    }],
    criteria: [
        {
            ruleId: 'P1-own', shortId: 'P1', label: 'Owned a system end to end', requirement: 'FULL-TEXT-P1 owned a system end to end with named scale.', tier: 'p0', tierLabel: 'Core signal',
            weight: 26, earned: 13, verdict: 'partial', state: 'partial', stateLabel: 'Partly met', evidence: { kind: 'quote', label: 'Evidence', text: 'Led a nine-member team.' },
        },
        {
            ruleId: 'R2-api', shortId: 'R2', label: 'Built production APIs', requirement: 'FULL-TEXT-R2 designed and built REST APIs in production.', tier: 'baseline', tierLabel: 'Essential',
            weight: 6, earned: 6, verdict: 'pass', state: 'met', stateLabel: 'Met', evidence: { kind: 'quote', label: 'Evidence', text: 'Built the order-tracking API.' },
        },
        {
            ruleId: 'R4-kafka', shortId: 'R4', label: 'Kafka in production', requirement: 'FULL-TEXT-R4 event-driven systems with Kafka.', tier: 'baseline', tierLabel: 'Essential',
            weight: 5, earned: 0, verdict: 'fail', state: 'not_met', stateLabel: 'Not met', evidence: { kind: 'none', label: '', text: 'No quote recorded for this verdict.' },
        },
    ],
    counts: { met: 1, partial: 1, notMet: 1, notAssessed: 0, total: 3 },
    years: { total: 10.2, source: 'role_dates', stated: 9, statedDiffers: true, text: 'Experience: 10.2 years, calculated from role dates.', claimText: 'The resume states 9 years of experience (a claim; role dates are what is scored).' },
    reviewReasons: [],
    scores: { p0: 78, realised: 71, evaluated: 78 },
    narrative: { domainProximity: 'Adjacent: payments, not lending', ownershipArc: 'IC to tech lead', craftSignals: 'Idempotent ledger' },
    risks: [{ note: 'Nine month gap', quote: 'Jan 2023 - Oct 2023', penalty: 5 }],
    recruiterRead: ['Line one', 'Line two'],
    appendix: {
        rules: [
            { ruleId: 'HF-MIN-YEARS-7', shortId: 'HF-MIN-YEARS-7', label: '7+ years of experience', tier: 'hard_filter', tierLabel: 'Hard requirement', weight: null, text: 'FULL-TEXT-HF total_experience_years >= 7' },
            { ruleId: 'P1-own', shortId: 'P1', label: 'Owned a system end to end', tier: 'p0', tierLabel: 'Core signal', weight: 26, text: 'FULL-TEXT-P1 owned a system end to end with named scale.' },
            { ruleId: 'R2-api', shortId: 'R2', label: 'Built production APIs', tier: 'baseline', tierLabel: 'Essential', weight: 6, text: 'FULL-TEXT-R2 designed and built REST APIs in production.' },
            { ruleId: 'R4-kafka', shortId: 'R4', label: 'Kafka in production', tier: 'baseline', tierLabel: 'Essential', weight: 5, text: 'FULL-TEXT-R4 event-driven systems with Kafka.' },
        ],
    },
});

const collect = async (m) => {
    const chunks = [];
    const out = new PassThrough();
    out.on('data', (c) => chunks.push(c));
    await renderCandidateReportPdf(m, out);
    return Buffer.concat(chunks);
};

const occurrences = (haystack, needle) => haystack.split(needle).length - 1;

test('it emits a real PDF, not an empty buffer', async () => {
    const buf = await collect(model());
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-', 'must start with the PDF magic bytes');
    assert.ok(buf.length > 1000, `suspiciously small: ${buf.length} bytes`);
    assert.ok(buf.toString('latin1').includes('%%EOF'), 'must be a complete document');
});

test('the candidate name, the ONE labelled score and the band label are in the document text', async () => {
    const pages = await extractPages(await collect(model()));
    const text = allText(pages);
    assert.ok(text.includes('Meera Raghavan'), 'the candidate name must appear');
    assert.ok(pages[0].text.includes('78'), 'the score must be on page 1');
    assert.ok(pages[0].text.includes('Match score'), 'the score line is labelled with what it is');
    assert.ok(pages[0].text.includes('Strong match'), 'the band is printed as its label');
    assert.ok(/Strong-match bar[^.]*75/.test(pages[0].text), 'the threshold the score was judged against is named');
});

test('no outcome word from the old vocabulary survives', async () => {
    const m = model();
    const text = allText(await extractPages(await collect(m)));
    for (const banned of ['P0 score', 'P0 —', 'P0 -', 'Meets the bar', 'Below the bar', 'Not evidenced', 'Unknown', 'Must-have coverage', 'MUST-HAVE COVERAGE']) {
        assert.ok(!text.includes(banned), `"${banned}" must not be printed`);
    }
    assert.ok(!/\breject(ed)?\b/i.test(text), 'the ATS recommends; nothing in a report says reject');
});

test('a model with empty sections still renders a valid document', async () => {
    const m = model();
    m.risks = [];
    m.recruiterRead = [];
    m.criteria = [];
    m.counts = { met: 0, partial: 0, notMet: 0, notAssessed: 0, total: 0 };
    m.hardRequirements = [];
    m.appendix = { rules: [] };
    m.years = null;
    const buf = await collect(m);
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(buf.toString('latin1').includes('%%EOF'));
});

test('a long risk list does not throw — it flows onto more pages', async () => {
    const m = model();
    m.risks = Array.from({ length: 40 }, (_, i) => ({ note: `Risk ${i}`, quote: 'q'.repeat(150), penalty: 1 }));
    const buf = await collect(m);
    assert.ok(buf.toString('latin1').includes('%%EOF'));
    assert.ok(buf.length > 3000);
});

test('a null-heavy model never prints "null"/"NaN"/"undefined" and shows real fallbacks', async () => {
    const m = {
        header: { candidateName: 'Null Heavy Candidate', jobTitle: 'Staff Engineer', generatedAt: '2026-09-18', rubricVersion: null, modelUsed: null },
        verdict: { score: null, tone: null, bandLabel: null, label: null, threshold: null, needsReview: false },
        requirement: { notMet: false, notes: [], rubricScoreBefore: null },
        hardRequirements: [{ ruleId: 'HF', label: null, state: 'not_assessed', stateLabel: 'Not assessed', observed: null, required: null, unit: '', detail: null }],
        criteria: [{
            ruleId: 'X', shortId: null, label: null, requirement: null, tier: 'baseline', tierLabel: null, weight: null, earned: null,
            verdict: null, state: 'not_assessed', stateLabel: 'Not assessed', evidence: { kind: 'none', label: null, text: null },
        }],
        counts: null,
        years: null,
        reviewReasons: [{ code: 'x', label: null, detail: null }],
        scores: { p0: null, realised: null, evaluated: null },
        narrative: { domainProximity: null, ownershipArc: null, craftSignals: null },
        risks: [{ note: 'Some risk', quote: null, penalty: null }],
        recruiterRead: [],
        appendix: null,
    };
    const buf = await collect(m);
    const pages = await extractPages(buf);
    const text = allText(pages);

    assert.ok(!text.includes('null'), 'must never print the literal string "null"');
    assert.ok(!text.includes('NaN'), 'must never print the literal string "NaN"');
    assert.ok(!text.includes('undefined'), 'must never print the literal string "undefined"');

    assert.ok(text.includes('Not yet scored'), 'a null verdict.score must fall back to "Not yet scored"');
    assert.ok(text.includes('Not yet assessed'), 'a null verdict.label must fall back to "Not yet assessed"');
    assert.ok(text.includes(`Rubric v${String.fromCodePoint(0x2014)}`), 'a null header.rubricVersion must fall back to an em dash in the footer');
    assert.ok(text.includes('not recorded'), 'a null header.modelUsed must fall back to "not recorded"');
    assert.ok(text.includes('Not available'), 'null narrative fields must fall back to "Not available"');
    assert.ok(text.includes('Not assessed'), 'a rule with no decided verdict says Not assessed');
});

test('the footer repeats on every page of a long, multi-page render, and never overlaps body text', async () => {
    const m = model();
    m.risks = Array.from({ length: 40 }, (_, i) => ({ note: `Risk ${i}`, quote: 'q'.repeat(150), penalty: 1 }));
    const pages = await extractPages(await collect(m));

    assert.ok(pages.length >= 2, `expected the long risk list to span multiple pages, got ${pages.length}`);
    pages.forEach((page, i) => {
        const low = page.items.filter(isFooterItem).map((it) => it.str).join(' ').replace(/\s+/g, ' ');
        assert.ok(/^Rubric v3 \| Model: deepseek-v4-flash \| Generated 2026-09-17$/.test(low), `page ${i + 1} footer band holds exactly the footer, got: "${low}"`);
    });
});

// A verdict label long enough to wrap would run past the fixed-height band and land, in white
// text, on the plain white page. The label is bounded to one line and truncated with an ellipsis.
test('a long verdict label is truncated with an ellipsis, not wrapped invisibly past the band', async () => {
    const m = model();
    const LONG_LABEL = 'This candidate would need visa sponsorship and has expressed strong interest in relocating for the right architecture-level role with significant ownership';
    m.verdict.label = LONG_LABEL;
    const text = allText(await extractPages(await collect(m)));
    assert.ok(text.includes('This candidate would need visa'), 'a meaningful prefix of the long label must still be present');
    assert.ok(text.includes(String.fromCodePoint(0x2026)), 'an overflowing label must be truncated with an ellipsis');
    assert.ok(!text.includes(LONG_LABEL), 'the full label should no longer appear verbatim once truncated');
});

// ── The layout ──────────────────────────────────────────────────────────────

test('page 1 is a one-page summary: headline, band, states of every criterion, years — and nothing else', async () => {
    const m = model();
    const pages = await extractPages(await collect(m));
    const first = pages[0].text;
    assert.ok(first.includes('Strong match') && first.includes('78'));
    assert.ok(first.includes('Met 7+ years of experience'), 'the hard requirement and its real gate result are on page 1');
    for (const c of m.criteria) {
        assert.ok(first.includes(`${c.stateLabel} ${c.label}`), `page 1 shows "${c.stateLabel} ${c.label}"`);
    }
    assert.ok(first.includes('Experience: 10.2 years, calculated from role dates.'));
    assert.ok(first.includes('The resume states 9 years of experience (a claim; role dates are what is scored).'));
    assert.ok(!first.includes('FULL-TEXT'), 'the rubric text is not on the summary page');
    assert.ok(!first.includes('Adjacent: payments'), 'narrative belongs after the summary');
    assert.ok(pages.length >= 2, 'the details start on their own page');
    assert.ok(pages[1].text.includes('Built the order-tracking API.'), 'page 2 carries the evidence');
});

test('the three states are printed as Met / Partly met / Not met', async () => {
    const text = allText(await extractPages(await collect(model())));
    assert.ok(text.includes('Partly met'));
    assert.ok(!text.includes('Not evidenced'));
    assert.ok(/1 met, 1 partly met, 1 not met/.test(text), 'the count line names all three states');
});

test('a criterion with no quote says so plainly, and a status word is not printed as evidence', async () => {
    const pages = await extractPages(await collect(model()));
    assert.ok(allText(pages).includes('No quote recorded for this verdict.'));
});

test('the rubric text is printed once, in the appendix', async () => {
    const pages = await extractPages(await collect(model()));
    const text = allText(pages);
    for (const marker of ['FULL-TEXT-P1', 'FULL-TEXT-R2', 'FULL-TEXT-R4', 'FULL-TEXT-HF']) {
        assert.equal(occurrences(text, marker), 1, `${marker} must appear exactly once`);
    }
    const appendixPage = pages.findIndex((p) => p.text.includes('FULL-TEXT-P1'));
    assert.ok(appendixPage >= 1, 'not on the summary page');
    assert.ok(pages[appendixPage].text.includes('Appendix'), 'under an appendix heading');
});

test('a low match shows the named requirement, the score before it and the review reason — never "Reject"', async () => {
    const m = model();
    m.verdict = { score: 3, tone: 'low', bandLabel: 'Low match', label: 'Low match', threshold: 75, needsReview: true };
    m.requirement = {
        notMet: true,
        notes: ['Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.'],
        rubricScoreBefore: 11,
    };
    m.hardRequirements = [{
        ruleId: 'HF-MIN-YEARS-7', label: '7+ years of experience', state: 'not_met', stateLabel: 'Not met',
        observed: 5.2, required: 7, unit: 'years', detail: 'total time worked across every role = 5.2 from role dates, below the required 7.',
    }];
    m.reviewReasons = [{ code: 'requirement_not_met', label: 'a hard requirement was not met; only its marks were withheld, the recruiter decides', detail: 'Sent for review: the shortfall is narrow.' }];
    const pages = await extractPages(await collect(m));
    const first = pages[0].text;
    assert.ok(first.includes('Low match'));
    assert.ok(first.includes('Requirement not met: 7+ years of experience (5.2 years vs 7 required). Only its marks were withheld; the recruiter decides.'));
    assert.ok(first.includes('Rubric score before the requirement: 11'), 'the pre-requirement number is labelled with what it is');
    assert.ok(first.includes('Not met'), 'the hard requirement shows its real gate result');
    assert.ok(first.includes('Sent for review'), 'a person is asked to look, and why');
    assert.ok(!/reject/i.test(allText(pages)));
});

test('no page is blank, and the body never runs into the footer band (long content)', async () => {
    const m = model();
    m.recruiterRead = Array.from({ length: 30 }, (_, i) => `Recruiter line ${i} ${'word '.repeat(40)}`);
    m.appendix.rules = Array.from({ length: 25 }, (_, i) => ({
        ruleId: `R${i}`, shortId: `R${i}`, label: `Rule ${i}`, tier: 'baseline', tierLabel: 'Essential', weight: 5, text: `${'requirement text '.repeat(60)} ${i}`,
    }));
    const pages = await extractPages(await collect(m));
    assert.ok(pages.length >= 4);
    pages.forEach((page, i) => {
        const body = page.items.filter((it) => !isFooterItem(it));
        assert.ok(body.length >= 3, `page ${i + 1} is blank (${body.length} body items)`);
        const low = page.items.filter(isFooterItem).map((it) => it.str).join(' ');
        assert.ok(low.startsWith('Rubric v3') && low.endsWith('2026-09-17'), `page ${i + 1}: something other than the footer sits in the footer band: "${low}"`);
    });
});

// ── Interview probes ─────────────────────────────────────────────────────────

const probeModel = () => {
    const m = model();
    m.probes = [
        { ruleId: 'IP1-tradeoffs', shortId: 'IP1', question: 'What did you try on the settlement engine that did not work, and why?', text: 'Probe in interview: What did you try on the settlement engine that did not work, and why?', tier: 'interview_probe', tierLabel: 'Interview probe' },
        { ruleId: 'IP2-scale', shortId: 'IP2', question: 'How did the queue behave at ten times the load?', text: 'Probe in interview: How did the queue behave at ten times the load?', tier: 'interview_probe', tierLabel: 'Interview probe' },
    ];
    return m;
};

test('each probe is printed on page 1 in the criteria table as "Probe in interview: <question>", after the verdict rows', async () => {
    const pages = await extractPages(await collect(probeModel()));
    const first = pages[0].text;
    assert.ok(first.includes('Probe in interview: What did you try on the settlement engine that did not work, and why?'), first);
    assert.ok(first.includes('Probe in interview: How did the queue behave at ten times the load?'));
    assert.ok(first.indexOf('Kafka in production') < first.indexOf('Probe in interview:'), 'probes follow the criteria');
    // The counts line describes verdicts only.
    assert.ok(first.includes('1 met, 1 partly met, 1 not met'));
});

test('a probe carries no verdict word and does not disturb the layout of a model with none', async () => {
    const withoutText = allText(await extractPages(await collect(model())));
    const withText = allText(await extractPages(await collect(probeModel())));
    assert.ok(!withoutText.includes('Probe in interview'));
    // The same three verdict states, once each on page 1; the probes added none.
    for (const word of ['Not assessed']) assert.ok(!withText.includes(word), word);
    assert.equal(occurrences(withText, 'Partly met'), occurrences(withoutText, 'Partly met'));
});

test('a model with no probes key, or an empty one, renders exactly as before', async () => {
    const a = allText(await extractPages(await collect(model())));
    const m = model();
    m.probes = [];
    const b = allText(await extractPages(await collect(m)));
    assert.equal(b, a);
});

// A frozen rubric that does not check every skill the job requires says so.
test('a coverage notice is printed on page 1 under its own heading; a model without one renders as before', async () => {
    const plain = allText(await extractPages(await collect(model())));
    assert.ok(!plain.includes('Not checked by this rubric'));
    const m = model();
    m.coverageNotice = 'The job description requires these, but no rule of this rubric scores them: Python; Django.';
    const pages = await extractPages(await collect(m));
    assert.ok(pages[0].text.includes('Not checked by this rubric'), pages[0].text);
    assert.ok(pages[0].text.includes('Python; Django.'));
    m.coverageNotice = null;
    assert.equal(allText(await extractPages(await collect(m))), plain);
});
