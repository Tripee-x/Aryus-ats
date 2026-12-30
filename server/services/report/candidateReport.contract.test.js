'use strict';

/**
 * CONTRACT: what the candidate report displays is what was decided.
 *
 * Runs over the five stored CandidateScore fixtures in evals/fixtures/audit-2026-09-29 (Rohan, Vikram,
 * Sneha, Ananya, Karan) and asserts, for the report MODEL and for the PDF it renders:
 *
 *   - the displayed state of every rule equals its stored per_rule verdict (three states: a stored
 *     partial is "Partly met", never "Not evidenced"),
 *   - the headline equals headlineScore(): the P0 score and the band label, no banded overallScore,
 *   - the hard requirement shown equals the gate result (gateJson / summaryJson.mustHaves),
 *   - a missed hard requirement is named "Requirement not met: ..." with the rubric score before it,
 *   - no "Reject" / "rejected" / "Below the bar" / "Meets the bar", and no he/she/him/her in text the
 *     ATS generated (quotes from the resume are the candidate's own words and are left alone),
 *   - the PDF: no blank page, the footer never mixed with body text, the rubric text printed once,
 *     and page 1 a one-page summary.
 *
 * Zero model calls. The fixtures are stored rows; nothing here scores anything.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { loadAuditFixtures, reportModelFor } = require('../../evals/replayAudit');
const { buildCandidateReportModel } = require('./candidateReportModel');
const { renderCandidateReportPdf } = require('./candidateReportPdf');
const { headlineScore } = require('../screening/headlineScore');
const vocab = require('../screening/displayVocabulary');
const { displayDescriptionOf, isYearsRule } = require('../screening/rubricRuleLint');

const fixtures = loadAuditFixtures();
const SLUGS = fixtures.slugs;
assert.equal(SLUGS.length, 5, 'the contract runs over all five audit fixtures');

const BANNED_WORDS = /\b(reject|rejected|rejection|rejects)\b|Below the bar|Meets the bar|Not evidenced|P0 score/i;
const GENDERED = /\b(he|she|him|his|her|hers|himself|herself)\b/i;

const scoreOf = (slug) => fixtures.candidates[slug].score;

// The model as the (stored-row) replay builds it, and with the resume facts the controller passes.
const storedModel = (slug) => reportModelFor(slug, fixtures);
const withFactsModel = (slug) => {
    const c = fixtures.candidates[slug];
    return buildCandidateReportModel({
        application: { id: c.application.id, candidate: { name: c.candidate.name }, job: { title: fixtures.job.title }, parsedResumeJson: c.application.parsedResumeJson },
        score: { ...c.score, createdAt: new Date(c.score.createdAt), updatedAt: new Date(c.score.updatedAt) },
        rubric: fixtures.rubric,
    });
};

// Text the ATS generated: everything in the model except verbatim quotes from the resume.
function generatedTextOf(model) {
    const copy = JSON.parse(JSON.stringify(model));
    for (const c of copy.criteria) if (c.evidence.kind === 'quote') c.evidence.text = '';
    for (const r of copy.risks) r.quote = '';
    return JSON.stringify(copy);
}

// ── PDF plumbing ────────────────────────────────────────────────────────────

const BOTTOM_MARGIN = 66;
const isFooterItem = (item) => item.y < BOTTOM_MARGIN;

async function renderToBuffer(model) {
    const chunks = [];
    const out = new PassThrough();
    out.on('data', (c) => chunks.push(c));
    await renderCandidateReportPdf(model, out);
    return Buffer.concat(chunks);
}

async function extractPages(buf) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        const items = content.items
            .filter((i) => typeof i.str === 'string' && i.str.trim() !== '')
            .map((i) => ({ str: i.str, y: i.transform[5] }));
        pages.push({ items, text: items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim() });
    }
    await doc.destroy();
    return pages;
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const occurrences = (haystack, needle) => haystack.split(needle).length - 1;

const pdfCache = new Map();
async function pdfOf(slug) {
    if (!pdfCache.has(slug)) pdfCache.set(slug, extractPages(await renderToBuffer(withFactsModel(slug))));
    return pdfCache.get(slug);
}

// ── Model contract ──────────────────────────────────────────────────────────

for (const slug of SLUGS) {
    test(`[${slug}] every rule's displayed state is its stored per_rule verdict`, () => {
        const model = storedModel(slug);
        const perRule = scoreOf(slug).scoreMetricsJson.per_rule;
        assert.equal(model.criteria.length, perRule.length, 'one row per scored rule, none dropped');
        for (const stored of perRule) {
            const row = model.criteria.find((c) => c.ruleId === stored.rule_id);
            assert.ok(row, `${stored.rule_id} is displayed`);
            assert.equal(row.verdict, stored.verdict);
            const expectedState = { pass: 'met', partial: 'partial', fail: 'not_met' }[stored.verdict] || 'not_assessed';
            assert.equal(row.state, expectedState, `${stored.rule_id}: ${stored.verdict} must display as ${expectedState}`);
            assert.equal(row.stateLabel, vocab.VERDICT_STATE_LABELS[expectedState]);
        }
        const partials = perRule.filter((p) => p.verdict === 'partial').length;
        assert.equal(model.counts.partial, partials, 'stored partials are counted as Partly met');
        assert.equal(model.counts.met + model.counts.partial + model.counts.notMet + model.counts.notAssessed, perRule.length);
    });

    test(`[${slug}] the headline is headlineScore(): the P0 score and the band label`, () => {
        const model = storedModel(slug);
        const headline = headlineScore(scoreOf(slug));
        assert.equal(model.verdict.score, headline.p0Score);
        assert.equal(model.verdict.bandLabel, headline.bandLabel);
        assert.equal(model.verdict.label, headline.bandLabel);
        assert.equal(model.verdict.threshold, headline.p0Threshold);
        // The banded overallScore is a different number for Rohan, Vikram and Sneha (87, 56, 54 vs 89, 66, 61).
        if (scoreOf(slug).overallScore !== scoreOf(slug).p0Score) {
            assert.notEqual(model.verdict.score, scoreOf(slug).overallScore, 'overallScore must not be the headline');
        }
        assert.ok(['Strong match', 'Partial match', 'Low match'].includes(model.verdict.label));
    });

    test(`[${slug}] the hard requirement shown is the gate's result, never Unknown`, () => {
        const model = storedModel(slug);
        const score = scoreOf(slug);
        assert.equal(model.hardRequirements.length, 1);
        const shown = model.hardRequirements[0];
        assert.equal(shown.ruleId, 'HF-MIN-YEARS-7');
        const gateFailed = score.gateJson.ceiling === 'Reject';
        assert.equal(shown.state, gateFailed ? 'not_met' : 'met', 'shown result equals gateJson');
        assert.equal(shown.stateLabel, gateFailed ? 'Not met' : 'Met');
        // ... and equals what the recruiter summary stored for it.
        assert.equal(shown.stateLabel, score.summaryJson.mustHaves[0].status);
        assert.equal(shown.required, 7);
        assert.ok(shown.detail.length > 0, 'the gate\'s own sentence is shown');
        assert.equal(model.requirement.notMet, gateFailed);
    });

    test(`[${slug}] a missed requirement is named with the rubric score before it; a met one adds no note`, () => {
        const model = withFactsModel(slug);
        const score = scoreOf(slug);
        if (score.gateJson.ceiling === 'Reject') {
            assert.equal(model.requirement.notes.length, 1);
            assert.match(model.requirement.notes[0], /^Requirement not met: 7\+ years of experience \(\d+(\.\d)? years vs 7 required\)\. Only its marks were withheld; the recruiter decides\.$/);
            assert.equal(model.requirement.rubricScoreBefore, score.scoreMetricsJson.realized_score);
        } else {
            assert.deepEqual(model.requirement.notes, []);
            assert.equal(model.requirement.rubricScoreBefore, null);
        }
    });

    test(`[${slug}] the model says no Reject / rejected / Below the bar / Meets the bar and misgenders no one`, () => {
        const model = withFactsModel(slug);
        assert.ok(!BANNED_WORDS.test(JSON.stringify(model)), `banned wording in the model: ${JSON.stringify(model).match(BANNED_WORDS)}`);
        const generated = generatedTextOf(model);
        assert.ok(!GENDERED.test(generated), `gendered pronoun in generated text: ${generated.match(GENDERED)}`);
    });

    test(`[${slug}] years come from role dates when the row says so, with a labelled claim when the stated figure differs`, () => {
        const model = withFactsModel(slug);
        const facts = fixtures.candidates[slug].application.parsedResumeJson;
        assert.equal(model.years.total, facts.total_experience_years);
        // The stored fixtures predate the source field: the bare number is shown, no source is claimed.
        assert.equal(model.years.source, null);
        assert.match(model.years.text, /how it was measured was not recorded/);
        // Fresh facts (the parser's shape): dates, with the stated figure as a claim.
        const fresh = buildCandidateReportModel({
            application: { candidate: { name: 'x' }, job: { title: 'y' } },
            score: scoreOf(slug),
            rubric: fixtures.rubric,
            facts: { total_experience_years: 10.2, stated_experience_years: 9, total_experience_source: 'role_dates' },
        });
        assert.equal(fresh.years.text, 'Experience: 10.2 years, calculated from role dates.');
        assert.equal(fresh.years.claimText, 'The resume states 9 years of experience (a claim; role dates are what is scored).');
    });
}

test('the five fixtures cover the cases that matter: 11 stored partials, two low matches', () => {
    const partials = SLUGS.reduce((n, slug) => n + storedModel(slug).counts.partial, 0);
    assert.equal(partials, 11, 'Rohan 1 + Vikram 5 + Sneha 5: the partials the old report printed as Not evidenced');
    assert.deepEqual(SLUGS.filter((s) => storedModel(s).verdict.label === 'Low match').sort(), ['ananya', 'karan']);
});

// ── PDF contract ────────────────────────────────────────────────────────────

for (const slug of SLUGS) {
    test(`[${slug}] PDF: page 1 is a one-page summary holding the headline, every state, the gate and the years`, async () => {
        const pages = await pdfOf(slug);
        const model = withFactsModel(slug);
        const first = pages[0].text;

        assert.ok(first.includes('Match score'), 'one labelled score line');
        assert.ok(first.includes(norm(model.verdict.label)), 'the band label');
        assert.ok(first.includes(String(model.verdict.score)), 'the headline score');
        assert.ok(first.includes(`Strong-match bar for this role: ${model.verdict.threshold}`));
        for (const c of model.criteria) {
            assert.ok(first.includes(`${c.stateLabel} ${c.label}`), `page 1 shows "${c.stateLabel} ${c.label}"`);
        }
        for (const h of model.hardRequirements) {
            assert.ok(first.includes(`${h.stateLabel} ${h.label}`), `page 1 shows the gate result "${h.stateLabel} ${h.label}"`);
        }
        for (const note of model.requirement.notes) assert.ok(first.includes(note), 'the requirement note is on page 1');
        if (model.requirement.notMet) {
            assert.ok(first.includes(`Rubric score before the requirement: ${model.requirement.rubricScoreBefore}`));
        }
        assert.ok(first.includes(model.years.text), 'the years are on page 1');
        assert.ok(!first.includes('Appendix'), 'the rubric text is not on the summary page');
        assert.ok(pages.length >= 2 && pages.length <= 6, `${pages.length} pages`);
    });

    test(`[${slug}] PDF: every criterion's state word on the page is its stored verdict's`, async () => {
        const first = (await pdfOf(slug))[0].text;
        for (const stored of scoreOf(slug).scoreMetricsJson.per_rule) {
            const row = withFactsModel(slug).criteria.find((c) => c.ruleId === stored.rule_id);
            const word = { pass: 'Met', partial: 'Partly met', fail: 'Not met' }[stored.verdict];
            assert.ok(first.includes(`${word} ${row.label}`), `${stored.rule_id} (${stored.verdict}) must read "${word} ${row.label}"`);
            // Not under either wrong state word.
            for (const wrong of ['Met', 'Partly met', 'Not met', 'Not assessed'].filter((w) => w !== word)) {
                const collides = first.includes(`${wrong} ${row.label}`);
                assert.ok(!collides, `${stored.rule_id} must not also read "${wrong} ${row.label}"`);
            }
        }
    });

    test(`[${slug}] PDF: no blank page, and only the footer sits in the footer band`, async () => {
        const pages = await pdfOf(slug);
        pages.forEach((page, i) => {
            const body = page.items.filter((it) => !isFooterItem(it));
            assert.ok(body.length >= 3, `page ${i + 1} of ${pages.length} is blank`);
            const low = norm(page.items.filter(isFooterItem).map((it) => it.str).join(' '));
            assert.match(low, /^Rubric v1 \| Model: deepseek-flash \| Generated \d{4}-\d{2}-\d{2}T[\d:.]+Z$/, `page ${i + 1}: footer band holds "${low}"`);
        });
    });

    test(`[${slug}] PDF: the rubric text is printed once, in the appendix`, async () => {
        const pages = await pdfOf(slug);
        const text = pages.map((p) => p.text).join(' ');
        const rules = fixtures.rubric.rubricDsl.rubric_dsl.rules.filter((r) => (r.status || 'active') === 'active' && r.description);
        assert.ok(rules.length >= 10);
        for (const rule of rules) {
            // A years rule prints what it checks, not its stored "PARTIAL if 5-7 years" wording.
            // (The two years rules share their closing sentence, so their probe is the head of the text.)
            const probe = norm(displayDescriptionOf(rule)).slice(isYearsRule(rule) ? 0 : 40, 100);
            assert.equal(occurrences(text, probe), 1, `${rule.rule_id}: "${probe}" must appear exactly once`);
        }
        const appendixPage = pages.findIndex((p) => p.text.includes('Appendix: the rubric'));
        assert.ok(appendixPage >= 1);
        // A disabled rule is not part of what was applied, so it is not printed.
        const disabled = fixtures.rubric.rubricDsl.rubric_dsl.rules.find((r) => r.status === 'disabled');
        assert.equal(occurrences(text, norm(displayDescriptionOf(disabled)).slice(40, 100)), 0);
        // No years rule promises partial credit anywhere in the report.
        assert.ok(!/PARTIAL if:? total_experience_years|PARTIAL if:? \d/i.test(text), 'no "PARTIAL if <years>" text');
    });

    test(`[${slug}] PDF: no Reject / rejected / Below the bar / Meets the bar / P0 score, no gendered pronoun in generated text`, async () => {
        const pages = await pdfOf(slug);
        const text = pages.map((p) => p.text).join('\n');
        assert.ok(!BANNED_WORDS.test(text), `banned wording in the PDF: ${text.match(BANNED_WORDS)}`);
        assert.ok(!/P0 —|P0 -|Unknown/.test(text));
        // The PDF's own generated text = everything except the resume quotes.
        const model = withFactsModel(slug);
        let generated = text;
        for (const c of model.criteria) if (c.evidence.kind === 'quote') generated = generated.split(norm(c.evidence.text)).join('');
        for (const r of model.risks) if (r.quote) generated = generated.split(norm(r.quote)).join('');
        assert.ok(!GENDERED.test(generated), `gendered pronoun in the PDF text: ${generated.match(GENDERED)}`);
    });
}

test('PDF: a low match reads "Low match" with the named requirement; a strong match carries no requirement note', async () => {
    for (const slug of ['ananya', 'karan']) {
        const first = (await pdfOf(slug))[0].text;
        assert.ok(first.includes('Low match'), slug);
        assert.ok(first.includes('Requirement not met: 7+ years of experience'), slug);
        assert.ok(first.includes('Only its marks were withheld; the recruiter decides.'), slug);
    }
    const rohan = (await pdfOf('rohan'))[0].text;
    assert.ok(rohan.includes('Strong match'));
    assert.ok(!rohan.includes('Requirement not met'));
});
