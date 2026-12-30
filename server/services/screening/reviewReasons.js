/**
 * Machine-readable reason codes for every path that softens a verdict or sends a
 * candidate to a human.
 *
 * Every downgrade in this engine is explained in prose, in `evidence_warnings`,
 * `baseline_review_notes` and `baseline_failures`. Prose is the right thing for a
 * recruiter to read and the wrong thing to measure: "Evidence quote for X was not
 * found in the resume." and "Fail verdict for Y is backed only by a quote too short
 * to check" are two distinct failure modes that no aggregation can separate without
 * parsing English. The codes answer the question that matters before tuning
 * anything: which gate is firing, and how often.
 *
 * This module is the vocabulary. Every downgrade path emits a stable code beside
 * its prose. The codes are labels: nothing here changes when a path fires or what
 * it does.
 *
 * Two scopes:
 *   rule       — attached to one rubric rule's verdict (evidence gate, reconciliation,
 *                per-hard-filter uncertainty).
 *   candidate  — attached to the whole result (identity, quality, gates, red flags).
 *
 * `forcesReview` records whether THIS path, by itself, sets needs_human_review. It is
 * deliberately false for several codes: `empty_rubric` and `integrity_finding` are
 * computed inside the engine but routed by the caller, and `lens_degraded` costs
 * confidence without forcing review. Recording them as non-forcing keeps the
 * histogram an accurate description of the system.
 */

'use strict';

const REVIEW_REASON = Object.freeze({
    // ── Evidence gate (evidenceGate.js) ───────────────────────────────────────
    /** The model answered a rule_id the active rubric does not contain. */
    UNKNOWN_RULE_ID: 'unknown_rule_id',
    /** A decided verdict arrived with no rule_id to attach it to. */
    MISSING_RULE_ID: 'missing_rule_id',
    /** A decided verdict arrived with no evidence quote at all. */
    MISSING_QUOTE: 'missing_quote',
    /** A `fail` backed only by a quote too short to verify. Never auto-reject on it. */
    UNCHECKED_FAIL: 'unchecked_fail',
    /** The quote used words the resume does not contain, or welded distant passages. */
    QUOTE_NOT_FOUND: 'quote_not_found',
    /** The model returned a verdict string outside pass/fail/partial/needs_review. */
    UNRECOGNISED_VERDICT: 'unrecognised_verdict',
    /** The model returned no verdict field for this rule at all. */
    MISSING_VERDICT: 'missing_verdict',
    /** The model itself declined to decide. Not a downgrade — its own answer. */
    MODEL_UNDECIDED: 'model_undecided',
    /** Traced, but loosely — reads as a summary. Verdict stands; confidence drops. */
    WEAK_QUOTE_TRACE: 'weak_quote_trace',
    /** Traced with one or two words changed (never a number). Verdict stands. Not a downgrade. */
    NEAR_QUOTE_TRACE: 'near_quote_trace',
    /** A `partial` given without any quote. Credit kept; confidence drops. Not a downgrade. */
    UNQUOTED_PARTIAL: 'unquoted_partial',
    /** A `fail` on a WEIGHTED rule given without a quote — absence has none. Stands at low confidence. Not a downgrade. */
    UNQUOTED_FAIL: 'unquoted_fail',
    /** The verdict and the clause the scorer says it matched sit at opposite ends (pass vs
     *  fails). The rule is downgraded to needs_review so a person reads it. */
    CLAUSE_CONTRADICTS_VERDICT: 'clause_contradicts_verdict',
    /** The matched clause is one rung from the verdict. A shading difference: the verdict
     *  stands. Not a downgrade; recorded so how often it happens is a number. */
    CLAUSE_DIFFERS_FROM_VERDICT: 'clause_differs_from_verdict',

    /** The quote the scorer gave as evidence is text that reads as an instruction to the screening
     *  system (an injection the resume carried), not a description of the candidate's work. It is in the
     *  resume, so it traces; it is evidence of nothing. The rule goes to needs_review. */
    QUOTE_IS_INSTRUCTION: 'quote_is_instruction',

    // ── Two-pass reconciliation (screeningPipeline.js / escalation.js) ────────
    /** pass vs fail across two independent passes. Recorded unresolved. */
    PASSES_DISAGREED: 'passes_disagreed',
    /** One notch apart on fail<partial<pass. Lower reading kept; not a dispute. */
    PASSES_SOFTENED: 'passes_softened',

    // ── Hard-filter gate (hardFilterGate.js), per rule ────────────────────────
    HARD_FILTER_FAILED: 'hard_filter_failed',
    HARD_FILTER_NOT_EVALUATED: 'hard_filter_not_evaluated',
    HARD_FILTER_PASS_WITHOUT_QUOTE: 'hard_filter_pass_without_quote',
    HARD_FILTER_AMBIGUOUS_EVIDENCE: 'hard_filter_ambiguous_evidence',
    /** A deterministic rule's own field was null — a data-absence gap, not an
     *  unquoted model answer. Forces review regardless of the proven ratio. */
    HARD_FILTER_FIELD_UNESTABLISHED: 'hard_filter_field_unestablished',

    // ── Candidate-level flags ─────────────────────────────────────────────────
    /** The model returned an assessment for a different person. */
    IDENTITY_MISMATCH: 'identity_mismatch',
    /** The model called a requirement unmet with no gate-computed hard failure behind
     *  it; overruled. (The stored code string is older than its label and is kept so
     *  old runs aggregate with new ones; only its label is shown.) */
    UNSUBSTANTIATED_REJECT: 'unsubstantiated_reject',
    /** Too little of the hard-filter set was positively evidenced to stand alone. */
    THIN_HARD_FILTER_PROOF: 'thin_hard_filter_proof',
    /** At least one rule the two passes flatly contradicted each other on. */
    PASS_DISAGREEMENT: 'pass_disagreement',
    /** The resume itself could not be read well enough to judge parts of it. */
    BLOCKING_QUALITY: 'blocking_resume_quality',
    /** A hard requirement was not met: only that rule's marks were cut and
     *  the recruiter decides. Forces review only when the miss is uncertain
     *  (narrow, model-judged, thinly covered, or on a resume with an edge-case flag). */
    REQUIREMENT_NOT_MET: 'requirement_not_met',
    /** Legacy, read-only: an older name for REQUIREMENT_NOT_MET. Never emitted; kept so
     *  stored decision logs still resolve, and read as an alias of REQUIREMENT_NOT_MET
     *  (canonicalReasonCode). */
    MACHINE_REJECT: 'machine_reject',
    /** The job description itself lists a requirement and the resume does not show it. Only that rule's marks were
     *  withheld (no band cap on the current scale, scoreModel SCORE_SCALE_VERSION); a person is asked to look, with the
     *  employer's own phrase in the detail. Forces review. Never a rejection, never a status change. */
    STATED_MUST_HAVE_MISSING: 'stated_must_have_missing',
    /** A risk pattern that traced to the candidate's own document. */
    VERIFIED_RED_FLAG: 'verified_red_flag',
    /** Keyword stuffing, JD echo, hidden text, injection. Flag, never a rejection. */
    INTEGRITY_FINDING: 'integrity_finding',
    /** The resume's stated experience does not match its own dates, or two full-time roles overlap. A
     *  recruiter question to put to the candidate, with the evidence beside it; costs nothing and never rejects. */
    EXPERIENCE_NEEDS_VERIFICATION: 'experience_needs_verification',
    /** The rubric contained no rules, so there is no verdict here to trust. */
    EMPTY_RUBRIC: 'empty_rubric',
    /** Scored without the second independent read. Costs confidence, not a verdict. */
    LENS_DEGRADED: 'lens_degraded',
    /** This run's classification or score differs materially from the application's
     *  previous stored score — same resume, same frozen rubric. Attached in
     *  screeningRunner.js, which is the only layer that can see the previous run;
     *  the engine itself is stateless. */
    RUN_DRIFT: 'run_drift',
    /** Less of the rubric's weight was decided than the rubric's own min_coverage.
     *  The score rests on too little to stand alone. */
    COVERAGE_BELOW_MINIMUM: 'coverage_below_minimum',
    /** The model wrote he/she/him/her in generated text although it was never given a
     *  gender; pronounGuard rewrote it to "the candidate". Informational only, never
     *  forces review: it exists so the misgendering rate is a number. */
    PRONOUN_REWRITTEN: 'pronoun_rewritten',
});

/** One line per code, for histograms and for anyone reading a run by eye. */
const REVIEW_REASON_LABELS = Object.freeze({
    [REVIEW_REASON.UNKNOWN_RULE_ID]: 'answered a rule the rubric does not contain',
    [REVIEW_REASON.MISSING_RULE_ID]: 'decided verdict with no rule_id',
    [REVIEW_REASON.MISSING_QUOTE]: 'decided verdict with no evidence quote',
    [REVIEW_REASON.UNCHECKED_FAIL]: 'fail backed only by an unverifiable quote',
    [REVIEW_REASON.QUOTE_NOT_FOUND]: 'evidence quote not found in the resume',
    [REVIEW_REASON.UNRECOGNISED_VERDICT]: 'verdict string outside pass/fail/partial',
    [REVIEW_REASON.MISSING_VERDICT]: 'no verdict returned for the rule',
    [REVIEW_REASON.MODEL_UNDECIDED]: 'model declined to decide the rule',
    [REVIEW_REASON.WEAK_QUOTE_TRACE]: 'quote traces only loosely (reads as a summary)',
    [REVIEW_REASON.NEAR_QUOTE_TRACE]: 'quote traces with a word or two changed',
    [REVIEW_REASON.UNQUOTED_PARTIAL]: 'partial credit given without a quote',
    [REVIEW_REASON.UNQUOTED_FAIL]: 'fail on a weighted rule given without a quote',
    [REVIEW_REASON.CLAUSE_CONTRADICTS_VERDICT]: 'the clause the scorer matched contradicts its own verdict',
    [REVIEW_REASON.CLAUSE_DIFFERS_FROM_VERDICT]: 'the matched clause is one step from the verdict; verdict kept',
    [REVIEW_REASON.QUOTE_IS_INSTRUCTION]: 'the quoted evidence is an instruction aimed at the screening system, not the candidate\'s work',
    [REVIEW_REASON.PASSES_DISAGREED]: 'two passes contradicted each other on the rule',
    [REVIEW_REASON.PASSES_SOFTENED]: 'two passes differed by one notch; lower reading kept',
    [REVIEW_REASON.HARD_FILTER_FAILED]: 'hard filter explicitly failed with evidence',
    [REVIEW_REASON.HARD_FILTER_NOT_EVALUATED]: 'hard filter not evaluated by the model',
    [REVIEW_REASON.HARD_FILTER_PASS_WITHOUT_QUOTE]: 'hard filter passed without an evidence quote',
    [REVIEW_REASON.HARD_FILTER_AMBIGUOUS_EVIDENCE]: 'hard filter evidence was ambiguous',
    [REVIEW_REASON.HARD_FILTER_FIELD_UNESTABLISHED]: 'hard filter rests on a field the parser could not establish',
    [REVIEW_REASON.IDENTITY_MISMATCH]: 'model assessed a different person',
    [REVIEW_REASON.UNSUBSTANTIATED_REJECT]: 'model said a requirement was unmet; no requirement failed, so it was overruled',
    [REVIEW_REASON.THIN_HARD_FILTER_PROOF]: 'too little of the hard-filter set was proven',
    [REVIEW_REASON.PASS_DISAGREEMENT]: 'the two scoring passes disagreed on a rule',
    [REVIEW_REASON.BLOCKING_QUALITY]: 'resume could not be read well enough to judge',
    [REVIEW_REASON.REQUIREMENT_NOT_MET]: 'a hard requirement was not met; only its marks were withheld, the recruiter decides',
    // The legacy code reads in the current words: a stored row never tells a recruiter
    // that the machine rejected anyone.
    [REVIEW_REASON.MACHINE_REJECT]: 'a hard requirement was not met; only its marks were withheld, the recruiter decides',
    [REVIEW_REASON.STATED_MUST_HAVE_MISSING]: 'the job description lists a requirement the resume does not show; only its marks were withheld, the recruiter decides',
    [REVIEW_REASON.VERIFIED_RED_FLAG]: 'a red flag traced to the resume',
    [REVIEW_REASON.INTEGRITY_FINDING]: 'integrity scanner raised a finding',
    [REVIEW_REASON.EXPERIENCE_NEEDS_VERIFICATION]: 'stated experience or role dates need to be verified with the candidate',
    [REVIEW_REASON.EMPTY_RUBRIC]: 'rubric had no rules to check',
    [REVIEW_REASON.LENS_DEGRADED]: 'scored without the second independent read',
    [REVIEW_REASON.RUN_DRIFT]: 'differs materially from this application\'s previous run',
    [REVIEW_REASON.COVERAGE_BELOW_MINIMUM]: 'too little of the rubric\'s weight could be decided',
    [REVIEW_REASON.PRONOUN_REWRITTEN]: 'gendered pronouns in generated text rewritten to "the candidate"',
});

const KNOWN_CODES = new Set(Object.values(REVIEW_REASON));

/**
 * Codes that were renamed, old -> current. A stored row keeps the string it was
 * written with; everything that COUNTS or LABELS codes reads it through here, so a
 * run spanning a rename is one histogram rather than two half-histograms.
 */
const LEGACY_CODE_ALIASES = Object.freeze({
    [REVIEW_REASON.MACHINE_REJECT]: REVIEW_REASON.REQUIREMENT_NOT_MET,
});

const canonicalReasonCode = (code) => {
    const c = code == null ? code : String(code);
    return Object.prototype.hasOwnProperty.call(LEGACY_CODE_ALIASES, c) ? LEGACY_CODE_ALIASES[c] : c;
};

/**
 * Build one reason record.
 *
 * @param {string}  code            one of REVIEW_REASON
 * @param {object}  [opts]
 * @param {string}  [opts.scope]        'rule' | 'candidate'
 * @param {string}  [opts.ruleId]       the rule this attaches to, when scope is 'rule'
 * @param {string}  [opts.detail]       free text for a human reading one result
 * @param {boolean} [opts.forcesReview] does THIS path, alone, set needs_human_review
 * @param {boolean} [opts.downgraded]   did it change a decided verdict to needs_review
 */
const reviewReason = (code, {
    scope = 'candidate',
    ruleId = null,
    detail = '',
    forcesReview = false,
    downgraded = false,
} = {}) => ({
    code,
    scope,
    rule_id: ruleId ? String(ruleId) : null,
    detail: String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    forces_review: Boolean(forcesReview),
    downgraded: Boolean(downgraded),
    label: REVIEW_REASON_LABELS[code] || code,
});

/**
 * A stored reason record, read in the current vocabulary.
 *
 * Older decision-log rows carry code 'machine_reject', a label that says "machine
 * rejection awaiting human confirmation" and a detail that says "Automatic
 * rejection…". The row is never rewritten, but anything that shows one reads it
 * through here: the code becomes its canonical successor, the label the current
 * one, and the old detail, which describes a decision the ATS does not take, is
 * replaced by the current label. Every other record passes through untouched; a
 * non-object stays as it came.
 */
const readStoredReason = (record) => {
    if (!record || typeof record !== 'object') return record;
    const code = canonicalReasonCode(record.code);
    if (code === record.code) return record;
    const label = REVIEW_REASON_LABELS[code] || code;
    return { ...record, code, label, detail: label.charAt(0).toUpperCase() + label.slice(1) + '.' };
};

/** Count codes across any list of reason records. Stable, sorted by count desc. */
const histogram = (reasons) => {
    const counts = new Map();
    for (const r of Array.isArray(reasons) ? reasons : []) {
        const code = r && r.code ? canonicalReasonCode(String(r.code)) : null;
        if (!code) continue;
        counts.set(code, (counts.get(code) || 0) + 1);
    }
    return [...counts.entries()]
        .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
        .map(([code, count]) => ({ code, count, label: REVIEW_REASON_LABELS[code] || code }));
};

module.exports = {
    REVIEW_REASON, REVIEW_REASON_LABELS, KNOWN_CODES, LEGACY_CODE_ALIASES, canonicalReasonCode, readStoredReason, reviewReason, histogram,
};
