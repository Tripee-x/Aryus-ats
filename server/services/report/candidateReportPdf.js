/**
 * Renders the candidate report view-model (built by candidateReportModel.js's
 * `buildCandidateReportModel`) as a real, text-based PDF. Pure rendering only:
 * no DB access, no Prisma, no Express — a model object and a writable stream
 * in, a fully-written PDF out.
 *
 * pdfkit over a screenshot-based PDF: the text stays selectable and
 * searchable, the file is a fraction of the size, and nothing here needs a
 * headless browser in production.
 *
 * SHAPE OF THE DOCUMENT. Page 1 is a one-page summary a recruiter can read
 * alone: the ONE headline (a labelled match score, its band and the bar it was judged against),
 * the requirement note when a hard requirement was not met (with the rubric score before it), why
 * a person is asked to look, each hard requirement's real gate result, every criterion as
 * Met / Partly met / Not met with its label only, and the years. The details start on page 2:
 * the evidence for each criterion, risk signals, narrative, the recruiter's read, and last an
 * appendix that prints the rubric's full text ONCE. Nothing here prints a status word as
 * evidence, "Reject", or "P0" as an outcome.
 *
 * LAYOUT DISCIPLINE. Every block is measured (`heightOfString`) and placed with `ensure()`, which
 * starts a new page BEFORE a block that would cross the bottom margin. Nothing is drawn at an
 * unmeasured position, so the body never runs into the footer band and no page is added for
 * content that does not follow. (`continued` text and explicit-y text would cross the margin and
 * cause blank pages and a footer drawn over body text.)
 *
 * NULLABLE FIELDS. `buildCandidateReportModel` is explicit that several
 * fields can legitimately be null for an unassessed or partially-scored
 * candidate: `verdict.score`, `verdict.label`, `header.rubricVersion`,
 * `header.modelUsed`, `narrative.*`, evidence text, `risks[].penalty` (real rows
 * never carry a per-item penalty at all). Every one of those is handled below
 * without ever printing the literal string "null" or coercing null to 0/false.
 */

'use strict';

const PDFDocument = require('pdfkit');
const vocab = require('../screening/displayVocabulary');

const PAGE_MARGINS = { top: 50, bottom: 66, left: 50, right: 50 };

const COLORS = {
    heading: '#111827',
    body: '#1f2937',
    muted: '#6b7280',
    rule: '#e5e7eb',
    good: '#15803d',
    partial: '#b45309',
    bad: '#b91c1c',
    onBand: '#ffffff',
    noteFill: '#fef3c7',
    noteText: '#78350f',
};

// How a band is drawn. The model hands over a tone, never the stored band enum, so this file cannot
// print (or be tempted to colour by) a word like "Reject".
const TONE_COLORS = {
    strong: '#15803d',
    partial: '#0369a1',
    low: '#b45309',
    unclassified: '#6b7280',
};

const STATE_COLORS = {
    met: COLORS.good,
    partial: COLORS.partial,
    not_met: COLORS.bad,
    not_assessed: COLORS.muted,
};

const NO_QUOTE = 'No quote recorded for this verdict.';

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const asArray = (v) => (Array.isArray(v) ? v : []);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// Renders any value as trimmed text, falling back to a human sentence rather
// than ever printing the literal string "null" or "undefined".
function textOf(v, fallback = 'Not available') {
    if (v === null || v === undefined) return fallback;
    const s = String(v).trim();
    return s || fallback;
}

const numberText = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));

function toneColor(tone) {
    return TONE_COLORS[tone] || TONE_COLORS.unclassified;
}

function stateColor(state) {
    return STATE_COLORS[state] || STATE_COLORS.not_assessed;
}

function contentWidth(doc) {
    return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}

// The lowest y a body block may end on: the page's own bottom margin. The footer lives below it.
const maxY = (doc) => doc.page.height - doc.page.margins.bottom;

// The most a single page can hold below the top margin.
const usableHeight = (doc) => maxY(doc) - doc.page.margins.top;

/**
 * Starts a new page when a block of `height` would cross the bottom margin. A block taller than a
 * whole page is left to flow (a new page for it would not help); everything else is placed whole.
 * Never adds a page when the cursor is already at the top of one.
 */
function ensure(doc, height) {
    if (doc.y + height <= maxY(doc)) return;
    if (height > usableHeight(doc)) return;
    if (doc.y <= doc.page.margins.top + 0.5) return;
    doc.addPage();
}

function gap(doc, points) {
    doc.y += points;
}

// A measured, wrapped paragraph at the left margin (plus `indent`).
function paragraph(doc, str, {
    indent = 0, font = 'Helvetica', size = 10, color = COLORS.body, after = 3, lineGap = 0,
} = {}) {
    const width = contentWidth(doc) - indent;
    doc.font(font).fontSize(size);
    const height = doc.heightOfString(str, { width, lineGap });
    ensure(doc, height);
    doc.fillColor(color).text(str, doc.page.margins.left + indent, doc.y, { width, lineGap });
    doc.y += after;
    doc.fillColor(COLORS.body);
}

function heading(doc, label, keepWith = 60) {
    // Room for the title and the start of what follows, so a heading is never stranded at the foot of a page.
    ensure(doc, keepWith);
    gap(doc, doc.y <= doc.page.margins.top + 0.5 ? 0 : 10);
    const left = doc.page.margins.left;
    doc.font('Helvetica-Bold').fontSize(12).fillColor(COLORS.heading)
        .text(label, left, doc.y, { width: contentWidth(doc) });
    const ruleY = doc.y + 2;
    doc.save()
        .moveTo(left, ruleY)
        .lineTo(doc.page.width - doc.page.margins.right, ruleY)
        .strokeColor(COLORS.rule)
        .lineWidth(1)
        .stroke()
        .restore();
    doc.y = ruleY + 8;
    doc.font('Helvetica').fontSize(10).fillColor(COLORS.body);
}

function muted(doc, str) {
    paragraph(doc, str, { color: COLORS.muted });
}

/**
 * One row of a state table: the state word (coloured), the label, the tier at the right, and an
 * optional muted line under the label. Measured as a whole so it is never split across pages.
 */
function stateRow(doc, { state, stateLabel, label, tier, detail, detailFont = 'Helvetica' }) {
    const left = doc.page.margins.left;
    const total = contentWidth(doc);
    const chipW = 76;
    const tierW = 92;
    const pad = 8;
    const labelX = left + chipW + pad;
    const labelW = total - chipW - tierW - pad * 2;

    doc.font('Helvetica-Bold').fontSize(10);
    const labelH = Math.max(doc.heightOfString(label, { width: labelW }), doc.currentLineHeight(true));
    let detailH = 0;
    if (detail) {
        doc.font(detailFont).fontSize(9);
        detailH = doc.heightOfString(detail, { width: total - chipW - pad });
    }
    const rowH = labelH + (detail ? detailH + 2 : 0) + 6;
    ensure(doc, rowH);

    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(stateColor(state))
        .text(textOf(stateLabel, 'Not assessed'), left, y, { width: chipW, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.body)
        .text(label, labelX, y, { width: labelW });
    if (tier) {
        doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted)
            .text(tier, left + total - tierW, y + 1, { width: tierW, align: 'right', lineBreak: false });
    }
    if (detail) {
        doc.font(detailFont).fontSize(9).fillColor(COLORS.muted)
            .text(detail, labelX, y + labelH + 2, { width: total - chipW - pad });
    }
    doc.y = y + rowH;
    doc.fillColor(COLORS.body).font('Helvetica').fontSize(10);
}

/**
 * One interview probe: "Probe in interview: <question>" where a verdict row would carry its state
 * word, with the tier at the right. A probe is an unscored question for the interviewer, so it has
 * no state word and nothing colours it.
 * Measured as a whole, like stateRow, so it is never split across pages.
 */
function probeRow(doc, probe) {
    const p = asObject(probe);
    const text = textOf(p.text, '');
    if (!text) return;
    const left = doc.page.margins.left;
    const total = contentWidth(doc);
    const chipW = 76;
    const tierW = 92;
    const pad = 8;
    const labelX = left + chipW + pad;
    const labelW = total - chipW - tierW - pad * 2;

    doc.font('Helvetica').fontSize(10);
    const textH = Math.max(doc.heightOfString(text, { width: labelW }), doc.currentLineHeight(true));
    const rowH = textH + 6;
    ensure(doc, rowH);

    const y = doc.y;
    doc.font('Helvetica').fontSize(10).fillColor(COLORS.body).text(text, labelX, y, { width: labelW });
    const tier = textOf(p.tierLabel, '');
    if (tier) {
        doc.font('Helvetica').fontSize(9).fillColor(COLORS.muted)
            .text(tier, left + total - tierW, y + 1, { width: tierW, align: 'right', lineBreak: false });
    }
    doc.y = y + rowH;
    doc.fillColor(COLORS.body).font('Helvetica').fontSize(10);
}

// ---- Page 1: the one-page summary -------------------------------------

function drawHeaderBlock(doc, model) {
    const header = asObject(model.header);
    const left = doc.page.margins.left;
    doc.font('Helvetica-Bold').fontSize(20).fillColor(COLORS.heading)
        .text(textOf(header.candidateName, 'Candidate'), left, doc.y, { width: contentWidth(doc) });
    doc.font('Helvetica').fontSize(12).fillColor(COLORS.muted)
        .text(textOf(header.jobTitle, 'Untitled role'), left, doc.y, { width: contentWidth(doc) });
}

// The ONE headline: a labelled match score, the band's label, and the bar it was judged against.
function drawHeadline(doc, model) {
    const verdict = asObject(model.verdict);
    const hasScore = isFiniteNumber(verdict.score);

    gap(doc, 10);
    const left = doc.page.margins.left;
    const top = doc.y;
    const width = contentWidth(doc);
    const height = 76;

    doc.save();
    doc.fillColor(toneColor(verdict.tone)).rect(left, top, width, height).fill();
    doc.restore();

    doc.fillColor(COLORS.onBand);
    if (hasScore) {
        doc.font('Helvetica').fontSize(9)
            .text('Match score', left + 18, top + 9, { width: width * 0.36, lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(36);
        const scoreText = numberText(verdict.score);
        doc.text(scoreText, left + 18, top + 22, { width: width * 0.36, lineBreak: false });
        const scoreWidth = doc.widthOfString(scoreText);
        doc.font('Helvetica').fontSize(12)
            .text('/ 100', left + 18 + scoreWidth + 6, top + 44, { width: width * 0.2, lineBreak: false });
    } else {
        doc.font('Helvetica-Bold').fontSize(18)
            .text('Not yet scored', left + 18, top + 28, { width: width * 0.38, lineBreak: false });
    }

    // The label must stay on one line: wrapped onto 3+ lines it would run past the bottom of this
    // fixed 76pt-tall band and land on the plain white page while still painted white — invisible.
    // `lineBreak: false` does nothing when a `width` is also given (pdfkit's `_text()`
    // wraps whenever `options.width` is set), so the label is bounded to exactly one line with
    // `height` and `ellipsis: true`: pdfkit's own LineWrapper then truncates with "…".
    const labelX = left + width * 0.42;
    doc.font('Helvetica-Bold').fontSize(15);
    const labelLineHeight = doc.currentLineHeight(true);
    doc.text(textOf(verdict.label, 'Not yet assessed'), labelX, top + 16, {
        width: width * 0.55,
        height: labelLineHeight,
        ellipsis: true,
    });
    if (isFiniteNumber(verdict.threshold)) {
        doc.font('Helvetica').fontSize(10)
            .text(`Strong-match bar for this role: ${numberText(verdict.threshold)}`, labelX, top + 44, { width: width * 0.55, lineBreak: false });
    }

    doc.fillColor(COLORS.body);
    doc.x = left;
    doc.y = top + height + 10;
}

// A hard requirement was not met: the sentence that names it, and the number the rubric had
// reached before it. Drawn as one filled note so it cannot be missed and is never a "Reject".
function drawRequirementNote(doc, model) {
    const requirement = asObject(model.requirement);
    if (!requirement.notMet) return;
    const notes = asArray(requirement.notes).map((n) => textOf(n, '')).filter(Boolean);
    const before = isFiniteNumber(requirement.rubricScoreBefore)
        ? `${vocab.RUBRIC_SCORE_BEFORE_REQUIREMENT}: ${numberText(requirement.rubricScoreBefore)} / 100`
        : '';
    if (!notes.length && !before) return;

    const left = doc.page.margins.left;
    const width = contentWidth(doc);
    const pad = 10;
    const inner = width - pad * 2;

    doc.font('Helvetica-Bold').fontSize(10.5);
    const noteHeights = notes.map((n) => doc.heightOfString(n, { width: inner }));
    doc.font('Helvetica').fontSize(10);
    const beforeH = before ? doc.heightOfString(before, { width: inner }) : 0;
    const height = pad * 2 + noteHeights.reduce((a, b) => a + b + 3, 0) + (before ? beforeH : 0) - (before ? 0 : 3);
    ensure(doc, height + 8);

    const top = doc.y;
    doc.save().fillColor(COLORS.noteFill).rect(left, top, width, height).fill().restore();
    let y = top + pad;
    notes.forEach((note, i) => {
        doc.font('Helvetica-Bold').fontSize(10.5).fillColor(COLORS.noteText)
            .text(note, left + pad, y, { width: inner });
        y += noteHeights[i] + 3;
    });
    if (before) {
        doc.font('Helvetica').fontSize(10).fillColor(COLORS.noteText)
            .text(before, left + pad, y, { width: inner });
    }
    doc.y = top + height + 8;
    doc.fillColor(COLORS.body).font('Helvetica').fontSize(10);
}

// Why a person is being asked to look, in the words stored on the run (read through
// readStoredReason by the model).
function drawReviewNote(doc, model) {
    const verdict = asObject(model.verdict);
    const reasons = asArray(model.reviewReasons)
        .map((r) => textOf(asObject(r).detail, '') || textOf(asObject(r).label, ''))
        .filter(Boolean);
    // The sentences the recruiter card carries for a row sent to review (every integrity finding, the run-drift note, a
    // missed stated requirement ...), so the report never says only "Sent for review" without saying what for.
    const sentences = asArray(model.reviewNeeded).map((r) => textOf(r, '')).filter(Boolean)
        .filter((line) => !reasons.some((reason) => reason === line));
    if (!verdict.needsReview && !reasons.length && !sentences.length) return;
    if (verdict.needsReview) {
        paragraph(doc, 'Sent for review: a person should look at this before relying on the score.', { font: 'Helvetica-Bold', color: COLORS.heading });
    }
    [...reasons, ...sentences].forEach((reason) => paragraph(doc, `•  ${reason}`, { indent: 8, size: 9, color: COLORS.muted, after: 2 }));
}

// How the number adds up: the one reconciling line, then every rule that earned marks and every mark
// lost, each as the stored verdict, its marks and its evidence. Drawn at the head of the details, where a recruiter who
// asks "why this number" looks next.
function drawScoreBreakdown(doc, model) {
    const ex = model.scoreExplanation;
    if (!ex || typeof ex !== 'object') return;
    heading(doc, 'How the score adds up');
    paragraph(doc, textOf(ex.line, ''), { font: 'Helvetica-Bold', color: COLORS.heading, after: 4 });
    const section = (title, lines, none) => {
        const list = asArray(lines).map((l) => textOf(l, '')).filter(Boolean);
        paragraph(doc, title, { font: 'Helvetica-Bold', size: 10, color: COLORS.heading, after: 2 });
        if (!list.length) paragraph(doc, textOf(none, 'None.'), { indent: 8, size: 9, color: COLORS.muted, after: 4 });
        list.forEach((l) => paragraph(doc, `•  ${l}`, { indent: 8, size: 9, after: 2 }));
        gap(doc, 3);
    };
    section('Why it is not lower: what earned marks', ex.higher, ex.higherEmptyText);
    section('Why it is not higher: what lost marks', [...asArray(ex.lower), ...asArray(ex.penalties)], ex.lowerEmptyText);
}

// What the resume claims and what its own dates support disagree. The number is unchanged.
function drawNeedsVerification(doc, model) {
    const notes = asArray(model.needsVerification).map((n) => textOf(n, '')).filter(Boolean);
    if (!notes.length) return;
    heading(doc, 'Needs verification');
    notes.forEach((n) => paragraph(doc, `•  ${n}`, { indent: 8, size: 9, color: COLORS.bad, after: 2 }));
}

function drawHardRequirements(doc, model) {
    const rows = asArray(model.hardRequirements);
    if (!rows.length) return;
    heading(doc, 'Hard requirements');
    rows.forEach((row) => {
        const r = asObject(row);
        const figures = isFiniteNumber(r.observed) && isFiniteNumber(r.required)
            ? `${numberText(r.observed)}${r.unit ? ` ${r.unit}` : ''} vs ${numberText(r.required)} required`
            : '';
        const detail = textOf(r.detail, '') || figures;
        stateRow(doc, {
            state: r.state,
            stateLabel: r.stateLabel,
            label: textOf(r.label, 'Requirement'),
            tier: vocab.TIER_LABELS.hard_filter,
            detail,
        });
    });
}

function countsLine(counts) {
    const c = asObject(counts);
    if (!isFiniteNumber(c.total)) return '';
    const parts = [`${c.met || 0} met`, `${c.partial || 0} partly met`, `${c.notMet || 0} not met`];
    if (c.notAssessed) parts.push(`${c.notAssessed} not assessed`);
    return parts.join(', ');
}

function drawCriteriaSummary(doc, model) {
    const criteria = asArray(model.criteria);
    const probes = asArray(model.probes);
    heading(doc, 'Criteria');
    if (!criteria.length && !probes.length) {
        muted(doc, 'No criteria recorded.');
        return;
    }
    if (!criteria.length) muted(doc, 'No criteria recorded.');
    const line = criteria.length ? countsLine(model.counts) : '';
    if (line) paragraph(doc, line, { font: 'Helvetica-Bold', color: COLORS.heading, after: 5 });
    criteria.forEach((criterion) => {
        const c = asObject(criterion);
        stateRow(doc, {
            state: c.state,
            stateLabel: c.stateLabel,
            label: textOf(c.label, 'Requirement'),
            tier: textOf(c.tierLabel, ''),
        });
    });
    // The interview probes close the table: unscored questions, never counted above.
    probes.forEach((probe) => probeRow(doc, probe));
}

function drawYears(doc, model) {
    const years = model.years;
    if (!years || typeof years !== 'object') return;
    heading(doc, 'Experience');
    paragraph(doc, textOf(years.text, ''));
    const claim = textOf(years.claimText, '');
    if (claim) paragraph(doc, claim, { color: COLORS.muted });
}

// Which required skills this rubric does not score. Printed on page 1 because a report that reads as
// fully assessed while a required skill has no rule is the one thing a recruiter cannot see for
// themselves; absent when the rubric covers everything the job requires.
function drawCoverageNotice(doc, model) {
    const notice = textOf(model.coverageNotice, '');
    if (!notice) return;
    heading(doc, 'Not checked by this rubric');
    paragraph(doc, notice, { color: COLORS.muted });
}

// ---- Pages 2+: the details -------------------------------------------

function drawEvidence(doc, model) {
    const criteria = asArray(model.criteria);
    heading(doc, 'Evidence for each criterion');
    if (!criteria.length) {
        muted(doc, 'No criteria recorded.');
        return;
    }
    criteria.forEach((criterion) => {
        const c = asObject(criterion);
        const evidence = asObject(c.evidence);
        const text = textOf(evidence.text, NO_QUOTE);
        let line = text;
        if (evidence.kind === 'quote') line = `${textOf(evidence.label, 'Evidence')}: “${text}”`;
        else if (evidence.kind === 'computed') line = `${textOf(evidence.label, 'Rule check')}: ${text}`;
        stateRow(doc, {
            state: c.state,
            stateLabel: c.stateLabel,
            label: textOf(c.label, 'Requirement'),
            tier: textOf(c.tierLabel, ''),
            detail: line,
            detailFont: evidence.kind === 'quote' ? 'Helvetica-Oblique' : 'Helvetica',
        });
    });
}

function drawRisks(doc, model) {
    heading(doc, 'Risk signals');
    const risks = asArray(model.risks);
    if (!risks.length) {
        muted(doc, 'No risk signals recorded.');
        return;
    }
    risks.forEach((risk, i) => {
        const r = asObject(risk);
        const penaltySuffix = isFiniteNumber(r.penalty) ? ` (-${r.penalty} pts)` : '';
        const quote = textOf(r.quote, '');
        // Kept together: a risk's note and its quote are one block.
        const width = contentWidth(doc);
        doc.font('Helvetica-Bold').fontSize(10);
        const noteH = doc.heightOfString(`${i + 1}. ${textOf(r.note, 'Risk')}${penaltySuffix}`, { width });
        let quoteH = 0;
        if (quote) {
            doc.font('Helvetica-Oblique').fontSize(9);
            quoteH = doc.heightOfString(`“${quote}”`, { width: width - 10 });
        }
        ensure(doc, noteH + quoteH + 6);
        paragraph(doc, `${i + 1}. ${textOf(r.note, 'Risk')}${penaltySuffix}`, { font: 'Helvetica-Bold', color: COLORS.bad, after: 1 });
        if (quote) paragraph(doc, `“${quote}”`, { indent: 10, font: 'Helvetica-Oblique', size: 9, color: COLORS.muted, after: 3 });
        gap(doc, 3);
    });
}

function drawNarrative(doc, model) {
    heading(doc, 'Narrative');
    const narrative = asObject(model.narrative);
    [
        ['Domain proximity', narrative.domainProximity],
        ['Ownership arc', narrative.ownershipArc],
        ['Craft signals', narrative.craftSignals],
    ].forEach(([label, value]) => {
        paragraph(doc, label, { font: 'Helvetica-Bold', color: COLORS.heading, after: 0 });
        paragraph(doc, textOf(value, 'Not available'), { after: 6 });
    });
}

function drawRecruiterRead(doc, model) {
    heading(doc, "Recruiter's read");
    const lines = asArray(model.recruiterRead).map((l) => textOf(l, '')).filter(Boolean);
    if (!lines.length) {
        muted(doc, 'Nothing further to note.');
        return;
    }
    lines.forEach((line) => paragraph(doc, `•  ${line}`, { after: 3 }));
}

// The rubric's full text, printed once. The summary and the evidence use each rule's label only.
// The appendix must not say that a hard requirement moves the score into a low band: a missed requirement
// cuts only its own marks and there is no low band.
function drawAppendix(doc, model) {
    const rules = asArray(asObject(model.appendix).rules);
    if (!rules.length) return;
    heading(doc, 'Appendix: the rubric', 170);
    muted(doc, `Each rule's full text, printed once. ${vocab.TIER_LABELS.p0} is the rubric's ${vocab.TIER_NAMES.p0} tier and ${vocab.TIER_LABELS.baseline} its ${vocab.TIER_NAMES.baseline} tier.`);
    rules.forEach((rule) => {
        const r = asObject(rule);
        const facts = [
            textOf(r.tierLabel, ''),
            isFiniteNumber(r.weight) ? `weight ${numberText(r.weight)}` : '',
            textOf(r.shortId, ''),
        ].filter(Boolean).join('  ·  ');
        const width = contentWidth(doc);
        doc.font('Helvetica-Bold').fontSize(10);
        const titleH = doc.heightOfString(textOf(r.label, 'Rule'), { width });
        doc.font('Helvetica').fontSize(9);
        const factsH = facts ? doc.heightOfString(facts, { width }) : 0;
        const bodyH = doc.heightOfString(textOf(r.text, ''), { width });
        // Title and facts stay with the first lines of the text.
        ensure(doc, Math.min(titleH + factsH + bodyH + 8, titleH + factsH + 40));
        paragraph(doc, textOf(r.label, 'Rule'), { font: 'Helvetica-Bold', color: COLORS.heading, after: 0 });
        if (facts) paragraph(doc, facts, { size: 9, color: COLORS.muted, after: 1 });
        paragraph(doc, textOf(r.text, ''), { size: 9, after: 8 });
    });
}

// ---- Footer, re-drawn on every page via pdfkit's `pageAdded` event -----

function footerLine(header) {
    const rubric = header.rubricVersion === null || header.rubricVersion === undefined
        ? '—'
        : String(header.rubricVersion);
    return [
        `Rubric v${rubric}`,
        `Model: ${textOf(header.modelUsed, 'not recorded')}`,
        `Generated ${textOf(header.generatedAt, '—')}`,
    ].join('   |   ');
}

function drawFooter(doc, header) {
    const { left, right, bottom } = doc.page.margins;
    const y = doc.page.height - bottom + 22;
    const width = doc.page.width - left - right;

    // The footer lives INSIDE the bottom margin band on purpose (that's the
    // only unused space on the page). Any `.text()` call that carries a
    // `width` — this one included; `lineBreak` does not change this — runs
    // through pdfkit's LineWrapper, which checks `document.y > page.maxY()`
    // (`page.maxY()` is `page.height - page.margins.bottom`) before drawing
    // anything. Drawing at `height - bottom + 22` is always past that line, so
    // every 'pageAdded' would re-trigger pagination: nextSection() ->
    // continueOnNewPage() -> addPage() -> another synchronous 'pageAdded' ->
    // drawFooter() -> the same failed check, forever. This does not depend on
    // long content: it happens on the very first doc.addPage() below, before
    // any body content is drawn, and ends in `RangeError: Maximum call stack
    // size exceeded`.
    //
    // With zlib compression on (pdfkit's default, i.e. without the
    // `compress: false` below), the same recursion aborts the whole process
    // instead of throwing. The runaway addPage() calls allocate zlib
    // CompressionStream objects for pages that are never used, and a GC pass
    // that collects one of those never-initialized streams trips Node's native
    // `Assertion failed: init_done_ && "close before init"` in node_zlib.cc,
    // which is fatal and cannot be caught. `compress: false` does not fix the
    // recursion; it removes the zlib object the crash needs, so any future bug
    // in this class fails one request instead of the process. It is defense in
    // depth, not an independent fix.
    //
    // Zeroing the bottom margin for the DURATION of this one draw stops
    // pdfkit from ever making the y > maxY comparison; nothing else on the
    // page reflows because content drawing has already finished for this
    // page by the time 'pageAdded' fires for the next one.
    doc.page.margins.bottom = 0;
    doc.save();
    doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted)
        .text(footerLine(header), left, y, { width, align: 'center', lineBreak: false });
    doc.restore();
    doc.page.margins.bottom = bottom;

    // pageAdded fires the instant a page is created (pdfkit already resets
    // x/y to the top margin before emitting it); put the cursor back there
    // so drawing the footer never disturbs where the content flow resumes.
    doc.x = left;
    doc.y = doc.page.margins.top;
    doc.fillColor(COLORS.body);
}

/**
 * Renders `model` (the shape `buildCandidateReportModel` produces) as a PDF
 * written to `stream`. Resolves on the stream's `finish` event, rejects on
 * `error` from either the stream or the document. Never calls `doc.end()`
 * more than once.
 */
function renderCandidateReportPdf(model, stream) {
    return new Promise((resolve, reject) => {
        const m = asObject(model);
        const header = asObject(m.header);

        let settled = false;
        const settle = (fn, arg) => {
            if (settled) return;
            settled = true;
            fn(arg);
        };

        // compress: false is defense in depth, not an independent bug fix — see
        // the long comment in drawFooter() above: it keeps a rendering-recursion
        // bug from aborting the whole Node process.
        const doc = new PDFDocument({ size: 'A4', margins: PAGE_MARGINS, autoFirstPage: false, bufferPages: false, compress: false });

        stream.on('finish', () => settle(resolve));
        stream.on('error', (err) => settle(reject, err));
        doc.on('error', (err) => settle(reject, err));

        // Draws the footer on the first page as well as every page pdfkit
        // adds afterwards, whether from an explicit addPage() or from ensure().
        doc.on('pageAdded', () => drawFooter(doc, header));

        doc.pipe(stream);
        doc.addPage();

        // Page 1: the one-page summary.
        drawHeaderBlock(doc, m);
        drawHeadline(doc, m);
        drawRequirementNote(doc, m);
        drawReviewNote(doc, m);
        drawHardRequirements(doc, m);
        drawCriteriaSummary(doc, m);
        drawYears(doc, m);
        drawCoverageNotice(doc, m);

        // Page 2 onwards: the details, then the rubric text once.
        doc.addPage();
        drawScoreBreakdown(doc, m);
        drawNeedsVerification(doc, m);
        drawEvidence(doc, m);
        drawRisks(doc, m);
        drawNarrative(doc, m);
        drawRecruiterRead(doc, m);
        drawAppendix(doc, m);

        doc.end();
    });
}

module.exports = { renderCandidateReportPdf };
