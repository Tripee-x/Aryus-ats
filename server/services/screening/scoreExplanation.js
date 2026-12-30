'use strict';

/**
 * Why the score is what it is, in marks, from stored verdicts only.
 *
 * A recruiter who sees "56" has to be able to ask two questions and get a straight answer to both:
 * why is it not lower (what earned marks, and the words in the resume that earned them), and why is it
 * not higher (every mark lost, what was missing or only partly shown, and the closest evidence). The
 * answer is built here from the same per-rule marks scoreModel.js stored, so it cannot disagree with
 * the number: no model call, nothing re-derived from the resume.
 *
 * The scale. scoreModel scores `earned / total weight x 100` less any risk-check penalty (for a graded
 * rubric; a v1 one divides by the weight that could be decided). The rule weights of a
 * rubric do not always add to exactly 100 (the compiler rounds), so each rule's marks are rescaled by
 * 100 / total weight: then earned + lost is exactly 100 and a recruiter reading "22 marks lost" can add
 * up the lines below it and arrive at 100 minus the number on the screen, within the rounding of one
 * decimal per line.
 *
 * What is never done here: a quote is the gated, verified one the pipeline stored, verbatim, or there is
 * none. A line with nothing to quote says so. Nothing is paraphrased into evidence, and nothing here
 * changes a number.
 *
 * Also in this file, because they are the same job (explain the card from stored facts): the plain
 * sentences for an integrity finding, for the "Needs verification" note, and for every reason a row
 * is routed to a person.
 */

const { REVIEW_REASON, REVIEW_REASON_LABELS } = require('./reviewReasons');

const OUT_OF = 100;
// A rule that lost less than this is not listed as a loss: a stored mark is rounded to two decimals.
const NEGLIGIBLE_MARKS = 0.05;

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const finite = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

const clean = (value, limit = 200) => {
    const text = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    if (text.length <= limit) return text;
    return `${text.slice(0, limit - 1).trimEnd()}…`;
};

const ensureSentence = (text) => {
    const t = String(text || '').trim();
    if (!t) return '';
    return /[.!?…”"]$/.test(t) ? t : `${t}.`;
};

const capitalised = (text) => {
    const t = String(text || '').trim();
    return t ? t[0].toUpperCase() + t.slice(1) : '';
};

/** Marks as a person writes them: one decimal at most, no trailing ".0". */
const fmtMarks = (n) => {
    const r = Math.round(Number(n) * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const marksWord = (n) => `${fmtMarks(n)} mark${Math.round(Number(n) * 10) / 10 === 1 ? '' : 's'}`;

// The three states a recruiter reads for a rule, worded once (displayVocabulary.js VERDICT_STATE_LABELS).
const PARTIAL_FALLBACK = 'The resume shows this only in part.';
const FAIL_FALLBACK = 'Nothing in the resume shows this.';
const STATE_BY_VERDICT = { pass: 'Met', partial: 'Partly met', fail: 'Not met' };

// The one line each entry prints as. Kept as functions of the entry so a screen that names a rule differently (the PDF names
// every rule by the report's own label, and never repeats the rubric's grading wording) can render the same entries again.
const renderHigher = (h) => {
    const evidence = h.computed ? (h.quote ? ` — ${h.quote}` : '') : (h.quote ? ` — “${h.quote}”` : '');
    return `${h.label}${evidence} (+${marksWord(h.marks)}${h.status === 'Partly met' ? ', partly met' : ''})`;
};
const renderLower = (l) => {
    if (l.status === 'Not decided') {
        return `Not decided (${l.label}): ${String(l.missing).replace(/^Not decided: /, '').replace(/\.$/, '')}.${l.marksLost > NEGLIGIBLE_MARKS ? ` (-${marksWord(l.marksLost)})` : ''}`;
    }
    const lead = l.status === 'Partly met' ? 'Partly met' : 'Not met';
    // `marksNote` is why THIS rule's marks are what they are, when the card knows: a weight the compile LOWERED (ruleWeightNote.reducedText;
    // a rule that kept its weight has none), the description calling the rule optional, a three-way split resolved to its middle reading.
    return `${lead}: ${ensureSentence(l.label)} ${l.missing}${l.closest ? ` ${l.closest}` : ''}${l.marksNote ? ` ${l.marksNote}` : ''} (-${marksWord(l.marksLost)})`.replace(/\.\.+/g, '.');
};
const renderPenalty = (p) => `Risk signal: ${ensureSentence(p.note)}${p.quote ? ` “${p.quote}”` : ''} (-${marksWord(p.marks)})`;

// A deterministic rule's evidence text ends with a sentence about how the rule was graded, which is the
// engine's business and not the recruiter's ("The rule's PARTIAL/FAILS wording was not graded because ...").
const GRADING_TAIL = /\s*The rule[’']?s PARTIAL\/FAILS wording.*$/is;
// The requirement itself: the rule's text before its PASSES / PARTIAL / FAILS wording.
// The head only counts as "what the rule required" when it says more than the label already does: recruiterSummary
// fills the generic word "Requirement" when a rule has no description (rubric edited after scoring), and a head that
// repeats the label would print the same words twice.
const usableRequirementHead = (text, label) => {
    const head = requirementHead(text);
    if (!head || /^requirement$/i.test(head)) return '';
    if (label && head.toLowerCase().replace(/[\s.]+$/, '') === String(label).toLowerCase().replace(/[\s.]+$/, '')) return '';
    return head;
};
const requirementHead = (text) => String(text || '').split(/\b(?:PASSES|PARTIAL|FAILS)\s+if\b/i)[0].replace(/[\s;:,.-]+$/, '').trim();
const withoutGradingTail = (text) => String(text || '').replace(GRADING_TAIL, '').trim();

/**
 * @param {object} input
 * @param {object} input.metrics        scoreMetricsJson (per_rule, red_flag_penalty, thresholds.graded)
 * @param {number} input.shown          the score as the screen shows it (p0Score)
 * @param {(ruleId: string) => object} input.ruleInfo   { label, kind, status, quote, computed, verification, note, reasonCodes }
 * @param {object[]} [input.redFlags]   the gated risk flags, { note, quote, penalty }
 * @returns {object|null} null when the row stored no per-rule marks (a legacy score)
 */
function buildScoreExplanation({ metrics, shown, ruleInfo, redFlags = [] }) {
    const m = asObject(metrics);
    const per = asArray(m.per_rule).map(asObject).filter((p) => p.rule_id);
    const score = finite(shown);
    if (!per.length || score === null) return null;

    const graded = Boolean(asObject(m.thresholds).graded);
    const counted = (p) => p.counted !== false;
    const weightOf = (p) => finite(p.weight) || 0;
    const earnedOf = (p) => finite(p.earned) || 0;
    // The basis the stored score divided by: every scored rule when graded, the decided ones for a v1 rubric.
    const denominator = per.filter((p) => graded || counted(p)).reduce((a, p) => a + weightOf(p), 0);
    if (!(denominator > 0)) return null;
    const scale = OUT_OF / denominator;

    const infoOf = (ruleId) => asObject(ruleInfo ? ruleInfo(ruleId) : {});
    const higher = [];
    const lower = [];

    for (const p of per) {
        const id = String(p.rule_id);
        const info = infoOf(id);
        const label = clean(info.label || id, 110);
        const kind = info.kind || '';
        const verdict = String(p.verdict || '').toLowerCase();
        const rawQuote = String(info.quote || '');
        const quote = clean(info.quote, 170);
        const weight = weightOf(p) * scale;

        if (!counted(p)) {
            // Undecided. In a graded rubric it cost the whole rule; in a v1 rubric it cost nothing, and is listed
            // only so it is never invisible.
            const code = asArray(info.reasonCodes).map(String).find((c) => REVIEW_REASON_LABELS[c]);
            const why = code
                ? REVIEW_REASON_LABELS[code]
                : (verdict === 'needs_review' ? 'the engine could not settle it from the resume' : 'no verdict was recorded for it');
            const marksLost = graded ? weight : 0;
            const entry = {
                ruleId: id, label, kind, status: 'Not decided', verdict, marksLost: Math.round(marksLost * 10) / 10,
                weightMarks: Math.round(weight * 10) / 10, missing: `Not decided: ${why}.`, missingSource: 'verdict', closest: '', quote: '',
            };
            lower.push({ ...entry, text: renderLower(entry) });
            continue;
        }

        const earned = earnedOf(p) * scale;
        const lost = Math.max(0, weightOf(p) - earnedOf(p)) * scale;
        const status = STATE_BY_VERDICT[verdict] || 'Not decided';

        if (earned > NEGLIGIBLE_MARKS) {
            const entry = {
                ruleId: id, label, kind, status, verdict, marks: Math.round(earned * 10) / 10,
                weightMarks: Math.round(weight * 10) / 10, quote, computed: Boolean(info.computed),
                verification: info.verification || '',
            };
            higher.push({ ...entry, text: renderHigher(entry) });
        }

        if (lost > NEGLIGIBLE_MARKS) {
            // What was missing: the model's own sentence when the run kept one, the engine's calculation for a
            // rule it computes, then the rule's own wording for the partial or failing case, and last the plain fact
            // that follows from the verdict.
            let missing;
            let missingSource;
            if (info.note) { missing = ensureSentence(clean(withoutGradingTail(info.note), 240)); missingSource = 'note'; }
            else if (info.computed && rawQuote) { missing = ensureSentence(clean(withoutGradingTail(rawQuote), 240)); missingSource = 'computed'; }
            else if (verdict === 'partial' && info.partialClause) {
                // The rule's own wording for the partial case is what "only partly shown" means for THIS requirement.
                // The clause is rubric text (its "or ..." alternatives are not facts about this candidate), so it is framed as such.
                missing = `Matches the rule's partial case: ${ensureSentence(clean(info.partialClause, 220))}`; missingSource = 'rule';
            } else if (verdict !== 'partial' && usableRequirementHead(info.requirement, label)) {
                // What the rule required and the resume did not show. The FAILS clause describes what a resume shows when the
                // rule fails, so it is never printed as "Not shown".
                missing = `Not shown: ${ensureSentence(clean(usableRequirementHead(info.requirement, label), 200))}`; missingSource = 'rule';
            } else if (verdict !== 'partial' && info.failClause) {
                missing = `Matches the rule's failing case: ${ensureSentence(clean(info.failClause, 220))}`; missingSource = 'rule';
            } else {
                missing = verdict === 'partial' ? PARTIAL_FALLBACK : FAIL_FALLBACK; missingSource = 'verdict';
            }
            const closest = !info.computed && quote ? `Closest evidence: “${quote}”` : '';
            const entry = {
                ruleId: id, label, kind, status, verdict, marksLost: Math.round(lost * 10) / 10,
                weightMarks: Math.round(weight * 10) / 10, missing, missingSource, closest, quote: info.computed ? '' : quote,
                ...(info.marksNote ? { marksNote: clean(info.marksNote, 420) } : {}),
            };
            lower.push({ ...entry, text: renderLower(entry) });
        }
    }

    higher.sort((a, b) => (b.marks - a.marks) || (b.weightMarks - a.weightMarks) || a.ruleId.localeCompare(b.ruleId));
    lower.sort((a, b) => (b.marksLost - a.marksLost) || (b.weightMarks - a.weightMarks) || a.ruleId.localeCompare(b.ruleId));

    // Risk checks that took marks off. One entry per flag when the flags' own penalties add up to what was
    // taken; otherwise (a cap, or a flag stored without its figure) one entry carrying the total, so the
    // lines always add up.
    const penaltyTotal = Math.max(0, finite(m.red_flag_penalty) || 0);
    const penalties = [];
    if (penaltyTotal > 0) {
        const flags = asArray(redFlags).map(asObject).filter((f) => clean(f.note));
        const individual = flags.map((f) => ({ note: clean(f.note, 200), quote: clean(f.quote, 170), marks: Math.max(0, finite(f.penalty) || 0) }));
        const sum = individual.reduce((a, f) => a + f.marks, 0);
        if (individual.length && Math.abs(sum - penaltyTotal) < 0.5) {
            for (const f of individual.filter((x) => x.marks > 0)) penalties.push(f);
        } else {
            penalties.push({
                note: individual.length ? individual.map((f) => f.note).join(' ') : 'A risk check fired.',
                quote: individual.length === 1 ? individual[0].quote : '',
                marks: penaltyTotal,
            });
        }
        for (const p of penalties) p.text = renderPenalty(p);
    }

    const roundedScore = Math.round(score);
    const lostTotal = Math.max(0, OUT_OF - roundedScore);
    const line = lostTotal === 0
        ? `${roundedScore} of ${OUT_OF}: no marks lost.`
        : `${roundedScore} of ${OUT_OF}: ${lostTotal} mark${lostTotal === 1 ? '' : 's'} lost, listed below.`;

    return {
        shown: roundedScore,
        outOf: OUT_OF,
        line,
        // Both halves of the sum, unrounded to the line, for anything that wants to check the arithmetic.
        earnedMarks: Math.round(per.filter((p) => graded || counted(p)).reduce((a, p) => a + earnedOf(p) * scale, 0) * 10) / 10,
        lostMarks: Math.round(lower.reduce((a, l) => a + l.marksLost, 0) * 10) / 10,
        penaltyMarks: Math.round(penaltyTotal * 10) / 10,
        basis: graded ? 'all scored rules' : 'the rules that could be decided',
        higher,
        lower,
        penalties,
        // When a list is empty it says why, so no section is ever just blank.
        higherEmptyText: higher.length ? '' : 'No marks were earned: no requirement or signal was met, or partly met, in the resume.',
        lowerEmptyText: lower.length || penalties.length
            ? ''
            : 'No marks were lost: every scored requirement was fully met and no risk signal took marks off.',
    };
}

// ── Integrity findings, in words ───────────────────────────────────────────────

const SEVERITY_RANK = { high: 3, medium: 2, low: 1, info: 0 };
const detailOf = (f) => clean(f.matched_text || f.quarantined_text || '', 120);

// What is shown as "Needs verification": an inconsistency between what the resume
// claims and what its own dates support. The number stays evidence-based and nothing is rejected.
// An UNDERSTATED claim (the resume claims fewer years than its dates show) is not a risk and is not here.
const isVerificationFinding = (f) => {
    if (f.type === 'experience_inconsistent') return String(f.direction || 'overstated') !== 'understated';
    return f.type === 'overlapping_full_time_roles' || f.type === 'tenure_before_education';
};

const roleLabel = (r) => {
    const o = asObject(r);
    const title = clean(o.title || o.role_title, 60);
    const company = clean(o.company, 60);
    return [title, company].filter(Boolean).join(' at ');
};

/** The extra evidence a finding carries, as a clause, for the "Needs verification" sentence. */
function verificationDetail(f) {
    if (f.type === 'overlapping_full_time_roles') {
        const a = roleLabel(f.role_a);
        const b = roleLabel(f.role_b);
        const months = finite(f.overlap_months);
        return a && b ? ` Roles: ${a}; ${b}${months !== null ? `; overlap about ${months} month${months === 1 ? '' : 's'}` : ''}.` : '';
    }
    if (f.type === 'tenure_before_education') {
        const r = roleLabel({ title: f.role_title, company: f.company });
        return r ? ` Role: ${r}${f.start_date ? `, started ${clean(f.start_date, 30)}` : ''}.` : '';
    }
    if (f.type === 'experience_inconsistent') {
        const claimed = finite(f.claimed_years);
        const dated = finite(f.dated_years);
        const said = clean(f.stated_phrase, 140);
        return claimed !== null && dated !== null
            ? ` Claimed ${fmtMarks(claimed)} years, dated ${fmtMarks(dated)} years.${said ? ` The resume says: “${said}”.` : ''}`
            : '';
    }
    return '';
}

/**
 * One plain sentence per distinct finding of at least `minSeverity`, strongest first. Findings with the same
 * type and wording (three injected sentences) are one sentence that says how many.
 */
function integritySentences(findings, { minSeverity = 'medium' } = {}) {
    const floor = SEVERITY_RANK[minSeverity] ?? 2;
    const groups = new Map();
    for (const raw of asArray(findings)) {
        const f = asObject(raw);
        const rank = SEVERITY_RANK[String(f.severity || '').toLowerCase()] ?? 0;
        if (rank < floor || !clean(f.message)) continue;
        const key = `${f.type}|${f.message}`;
        if (!groups.has(key)) groups.set(key, { rank, items: [] });
        groups.get(key).items.push(f);
    }
    return [...groups.values()]
        .sort((a, b) => b.rank - a.rank)
        .map(({ items }) => {
            const first = items[0];
            const base = ensureSentence(clean(first.message, 320));
            const detail = detailOf(first);
            if (isVerificationFinding(first)) {
                return {
                    type: first.type,
                    verification: true,
                    sentence: `Needs verification: ${base}${verificationDetail(first)} The score is unchanged by this; a person should confirm it.`,
                };
            }
            let sentence = base;
            if (items.length > 1) sentence += detail ? ` ${items.length} instances; first: “${detail}”.` : ` (${items.length} instances.)`;
            else if (detail) sentence += ` Found: “${detail}”.`;
            return { type: first.type, verification: false, sentence };
        });
}

/** Findings that are neither a review reason nor a verification note (LOW severity): they are only worth knowing. */
function minorFindingSentences(findings) {
    return asArray(findings).map(asObject)
        .filter((f) => (SEVERITY_RANK[String(f.severity || '').toLowerCase()] ?? 0) < SEVERITY_RANK.medium && clean(f.message))
        .map((f) => ensureSentence(clean(f.message, 320)));
}

// ── Why a row is routed to a person ────────────────────────────────────────────

const GENERIC_REVIEW_SENTENCE = 'A person was asked to confirm this score; the engine did not record a more specific reason.';

// Codes whose sentence the card already states in full elsewhere (the integrity sentences, the run-drift note and the
// missed-requirement sentence), so they are not repeated from the reason record.
const COVERED_ELSEWHERE = new Set([
    REVIEW_REASON.INTEGRITY_FINDING, REVIEW_REASON.RUN_DRIFT, REVIEW_REASON.REQUIREMENT_NOT_MET, REVIEW_REASON.MACHINE_REJECT,
]);

/**
 * Every sentence for "Needs review", in the order a recruiter should read them. `existing` are sentences the
 * summary already built (the gate's own notes); the new ones are appended without repeating them.
 *
 * Returns { sentences, verificationNotes, generic } where `generic` is true when nothing more specific was
 * known and the one honest generic line stands in.
 */
function reviewReasonSentences({
    needsReview, integrityFindings = [], reviewReasons = [], runDriftNote = '', failedStatedPhrases = [], existing = [],
}) {
    const out = [];
    const seen = new Set();
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const add = (sentence) => {
        const s = String(sentence || '').trim();
        if (!s || seen.has(norm(s))) return;
        // The gate's own note arrives cut at the card's note length ("... please che…") while the reason record carries the same
        // sentence whole: one sentence that is the cut form of another is the same sentence, and the whole one is kept.
        const n = norm(s);
        const cutForm = (a, b) => a.length >= 40 && b.length > a.length && b.startsWith(a);
        const same = out.findIndex((o) => cutForm(norm(o), n) || cutForm(n, norm(o)));
        if (same >= 0) {
            if (n.length > norm(out[same]).length) { seen.delete(norm(out[same])); out[same] = s; seen.add(n); }
            return;
        }
        seen.add(n);
        out.push(s);
    };

    if (clean(runDriftNote)) add(clean(runDriftNote, 400));
    for (const s of asArray(existing)) add(s);

    const integrity = integritySentences(integrityFindings, { minSeverity: 'medium' });
    for (const i of integrity) add(i.sentence);
    const verificationNotes = integrity.filter((i) => i.verification).map((i) => i.sentence);

    if (needsReview) {
        // The pipeline's own review note and the stated_must_have_missing reason already quote the employer's phrase; the
        // bare sentence is only for a row that carries neither (an older card), so one miss is never listed twice.
        const mentioned = (phrase) => out.some((s) => norm(s).includes(norm(phrase)));
        for (const phrase of asArray(failedStatedPhrases)) {
            const p = clean(phrase, 160).replace(/[.;\s]+$/, '');
            const statedReason = asArray(reviewReasons).map(asObject).find((r) => r.code === REVIEW_REASON.STATED_MUST_HAVE_MISSING && r.forces_review === true);
            if (p && !mentioned(p) && !(statedReason && clean(statedReason.detail))) add(`The job description asks for “${p}” and the resume does not show it.`);
        }
        const verificationShown = integrity.some((i) => i.verification);
        for (const raw of asArray(reviewReasons)) {
            const r = asObject(raw);
            if (r.forces_review !== true || !r.code || COVERED_ELSEWHERE.has(r.code)) continue;
            if (r.code === REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION) {
                // The scanner's finding is worded as "Needs verification" with the figures; the reason record says the same
                // thing, so it is only read out when the row kept the reason and not the finding.
                if (verificationShown) continue;
                const note = `Needs verification: ${ensureSentence(clean(r.detail || r.label, 260))} The score is unchanged by this; a person should confirm it.`;
                add(note);
                verificationNotes.push(note);
                continue;
            }
            add(ensureSentence(capitalised(clean(r.detail || r.label || String(r.code).replace(/_/g, ' '), 260))));
        }
        // A reason the record carries for integrity but the findings list did not (an old caller): said in its words.
        if (!integrity.length) {
            const i = asArray(reviewReasons).map(asObject).find((r) => r.code === REVIEW_REASON.INTEGRITY_FINDING && r.forces_review === true);
            if (i) add(ensureSentence(capitalised(clean(i.detail || i.label, 260))));
        }
    }

    let generic = false;
    if (needsReview && out.length === 0) {
        out.push(GENERIC_REVIEW_SENTENCE);
        generic = true;
    }
    return { sentences: out, verificationNotes, generic };
}

module.exports = {
    buildScoreExplanation,
    renderHigher,
    renderLower,
    renderPenalty,
    PARTIAL_FALLBACK,
    FAIL_FALLBACK,
    integritySentences,
    minorFindingSentences,
    reviewReasonSentences,
    isVerificationFinding,
    fmtMarks,
    marksWord,
    GENERIC_REVIEW_SENTENCE,
    OUT_OF,
};
