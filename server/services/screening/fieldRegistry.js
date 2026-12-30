/**
 * The field registry — every field the engine produces, and where a person sees it.
 *
 * WHY
 *
 * The screening result carries far more than any screen shows. Without a declared
 * place for each field, two things go wrong at once: fields are produced on every
 * candidate and reach nobody, and the recruiter panel fills up with blocks that
 * duplicate each other.
 *
 * WHAT THIS IS
 *
 * Every produced field is declared here with exactly ONE tier:
 *
 *   CARD   the ten-second read. Verdict, why, three highlights, one risk line.
 *          Capped hard — a card that grows is a card nobody reads.
 *   FULL   behind "Read full assessment". The working detail: must-haves, per-rule
 *          contributions, risks with their quotes, caveats.
 *   AUDIT  behind a second step. The prompt that was sent, the consensus ledger,
 *          model-vs-computed drift, verification levels — everything needed to
 *          explain a verdict months later, and nothing a recruiter reads to decide.
 *
 * A produced field with no tier fails the registry's test, and a registered field the
 * engine no longer produces fails it too, so adding a field to the result and
 * forgetting to place it is caught.
 *
 * Placement is a judgement call and is meant to be argued with. Moving a field
 * between tiers is a one-line change here.
 */

'use strict';

const TIER = Object.freeze({
    CARD: 'card',
    FULL: 'full',
    AUDIT: 'audit',
});

// How many bullets the card may carry. Not a style preference: the card exists to be
// read without opening anything, and every line added is a line of the next
// candidate's card that does not get read.
const CARD_MAX_HIGHLIGHTS = 3;

/**
 * Top-level keys of the object scoreCandidate returns.
 *
 * `why` is for whoever has to decide whether a placement is right — the registry is
 * a design document that happens to be executable.
 */
const RESULT_FIELDS = Object.freeze({
    // ── The card ────────────────────────────────────────────────────────────
    classification: { tier: TIER.CARD, why: 'the verdict itself' },
    overall_score: { tier: TIER.CARD, why: 'the number the verdict rests on' },
    confidence: { tier: TIER.CARD, why: 'how much weight to put on the verdict — it gates the clear-miss ladder (which low matches skip the Review Queue), so it is not decoration' },
    recruiter_summary: { tier: TIER.CARD, why: 'the assembled card and everything behind it; tiered again in SUMMARY_FIELDS' },
    needs_human_review: { tier: TIER.CARD, why: 'whether this verdict stands on its own or is waiting for a person' },
    candidate_name: { tier: TIER.CARD, why: 'who this is about' },
    model_info: { tier: TIER.AUDIT, why: 'which provider, model and latency produced this — the first thing anyone asks when two runs disagree' },

    // ── Read full ───────────────────────────────────────────────────────────
    evidence_items: { tier: TIER.FULL, why: 'the per-rule verdicts and their quotes — the canonical evidence block' },
    field_matches: { tier: TIER.FULL, why: "the model's per-rule answers, before gating" },
    baseline_failures: { tier: TIER.FULL, why: 'which essential requirements were missed' },
    baseline_pass: { tier: TIER.FULL, why: 'whether every hard filter cleared' },
    red_flags: { tier: TIER.FULL, why: 'verified risk signals, with the quote behind each' },
    red_flag_notes: { tier: TIER.FULL, why: 'risk signals the score already carries (a scored rule on the same skill was marked down): shown as free notes, never charged twice' },
    strengths: { tier: TIER.FULL, why: 'what this person is good at — a result listing only faults is an argument, not an assessment' },
    resume_quality: { tier: TIER.FULL, why: 'whether the document could be read well enough to judge' },
    baseline_review_notes: { tier: TIER.FULL, why: 'what a human is being asked to confirm and why' },
    evidence_warnings: { tier: TIER.FULL, optional: true, why: 'claims that could not be traced; absent when everything traced' },
    reasoning: { tier: TIER.FULL, why: "the model's own account, kept but never treated as the verdict" },

    // ── Audit ───────────────────────────────────────────────────────────────
    prompt_snapshot: { tier: TIER.AUDIT, why: 'the verbatim prompt behind this result — "show me what was actually sent"' },
    score_metrics: { tier: TIER.AUDIT, why: 'per-rule weight, verdict and credit: the arithmetic behind the number' },
    model_reported: { tier: TIER.AUDIT, why: "the model's own headline figures, kept for comparison and never used as the score" },
    score_drift: { tier: TIER.AUDIT, why: 'the gap between what the model claimed and what its own verdicts imply — the clearest available signal that a run was unstable' },
    p0_score: { tier: TIER.AUDIT, why: 'internal band, not recruiter vocabulary' },
    lens_degraded: { tier: TIER.AUDIT, why: 'part of the interpretive read did not complete' },
    lens_json: { tier: TIER.FULL, optional: true, why: "the interpretive read itself — ownership arc, domain proximity, craft signals, trajectory — a recruiter's narrative, not raw evidence; absent when lens_degraded" },
    second_opinion: { tier: TIER.AUDIT, why: 'the escalation pass: whether it ran, which rules disagreed, what was softened' },
    evidence_cards: { tier: TIER.AUDIT, why: 'half of what the model was actually shown — without it the call cannot be reconstructed' },
    evidence_cards_dropped: { tier: TIER.AUDIT, why: 'cards discarded as untraceable' },
    strengths_dropped: { tier: TIER.AUDIT, why: 'strengths discarded as unevidenced — a degraded run, reported rather than hidden' },
    red_flags_dropped: { tier: TIER.AUDIT, why: 'risk claims the gate refused for having no traceable quote' },
    red_flags_found: { tier: TIER.AUDIT, why: "the model's raw, ungated risk claims — never recruiter-facing" },
    token_estimate: { tier: TIER.AUDIT, why: 'what this candidate cost to judge' },
    gate_ceiling: { tier: TIER.AUDIT, optional: true, why: 'the cap the hard-filter gate applied, and why; absent on a clean pass' },
    hard_filter_coverage: { tier: TIER.AUDIT, optional: true, why: 'structurally_unprovable is one of the two flags that force a low match into the Review Queue, so the interlock must be re-checkable from the record. Written on every path, and absent only on a rubric with no hard filters at all, where the gate is a genuine no-op' },
    review_reasons: { tier: TIER.AUDIT, why: 'the machine-readable vocabulary of which gate fired, so review load is aggregable' },
    edge_case_flags: { tier: TIER.AUDIT, why: 'the safety interlock inputs, NAMED — so a stored row says what queued a low match for review' },
    model_claimed: { tier: TIER.AUDIT, optional: true, why: "the model's pre-gate classification snapshot; attached only when the gate took a snapshot" },
});

/**
 * Keys of the recruiter summary — the object the panel actually renders.
 */
const SUMMARY_FIELDS = Object.freeze({
    // ── The card: this is the entire ten-second read ────────────────────────
    verdictLabel: { tier: TIER.CARD, why: 'the verdict in a recruiter\'s words, never P0/Baseline/Reject' },
    score: { tier: TIER.CARD, why: 'the number, on the one scale the whole product uses' },
    reason: { tier: TIER.CARD, why: 'the ONE thing that decided this, from cap_reason — a score and a label together still do not say why' },
    keyPoints: { tier: TIER.CARD, why: `the ${CARD_MAX_HIGHLIGHTS}-point read; point 5 names edge cases and is never dropped for space` },
    confidenceLabel: { tier: TIER.CARD, why: 'how much weight to put on the above' },
    coveragePercent: { tier: TIER.CARD, why: 'how much of the checklist could be judged — a 90 on 40% is a different claim from a 90 on full coverage' },
    oneLine: { tier: TIER.CARD, why: 'the single-sentence read; produced for every candidate' },
    headline: { tier: TIER.CARD, why: 'the summary sentence naming the candidate' },
    provisionalVerdict: { tier: TIER.CARD, why: 'whether this verdict is waiting on a person' },

    // ── Read full ───────────────────────────────────────────────────────────
    mustHaves: { tier: TIER.FULL, why: 'each essential requirement, met or not, with its quote' },
    contributions: { tier: TIER.FULL, why: 'per-rule weight and points earned — the canonical answer to "why this number", with the duplicate evidence trail merged in' },
    redFlags: { tier: TIER.FULL, why: 'risk signals in their own block, never mixed with the positives' },
    undecided: { tier: TIER.FULL, why: 'requirements that could not be judged and count as zero' },
    whyStrong: { tier: TIER.FULL, why: 'the case for this person' },
    whyCautious: { tier: TIER.FULL, why: 'the case against, from gated evidence only' },
    scoreBasis: { tier: TIER.FULL, why: 'realized vs evaluated and the weights behind them' },
    reviewNeeded: { tier: TIER.FULL, why: 'everything a human must personally resolve, in one place' },
    scoreExplanation: { tier: TIER.FULL, why: 'why the number is what it is, in marks: every rule that earned marks with its quote, every mark lost with what was missing and the closest evidence, reconciled to the shown score; null for a score with no per-rule marks' },
    scoreLine: { tier: TIER.FULL, why: 'the one line that reconciles the marks to the number: "78 of 100: 22 marks lost, listed below"' },
    verificationNotes: { tier: TIER.FULL, why: 'where the resume\'s own claim and its dates disagree (years claimed against dated, overlapping full-time roles), with the figures; the number is unchanged' },
    redFlagNotes: { tier: TIER.FULL, why: 'risk signals the score already carries, as free notes that say no marks were taken (never listed among the marks lost)' },
    requirementNotes: { tier: TIER.FULL, why: 'the sentence for each missed hard requirement, whole: the card states it once in the reason and once on the experience line, so the list tooltip and review queue read it from here' },

    // ── Audit ───────────────────────────────────────────────────────────────
    modelVsComputed: { tier: TIER.AUDIT, why: "the model's number against the one computed from its own verdicts" },
    summaryVersion: { tier: TIER.AUDIT, why: 'which generation of the card wrote this row; the candidate report trusts the stored sentences only at or above the current version' },
    dropped: { tier: TIER.AUDIT, why: 'claims the engine made and could not evidence — withheld from the recruiter on purpose, but discarding them silently would hide a degraded run' },
});

const ALL = Object.freeze({ ...RESULT_FIELDS, ...SUMMARY_FIELDS });

const tierOf = (field) => (ALL[field] ? ALL[field].tier : null);

const fieldsInTier = (tier, table = RESULT_FIELDS) => Object.entries(table)
    .filter(([, meta]) => meta.tier === tier)
    .map(([field]) => field);

/**
 * Which produced fields have no declared tier.
 *
 * Called by the registry's own test against a real scoring result, so adding a field
 * to the engine and forgetting to place it fails the suite rather than quietly
 * producing something no screen will ever show.
 */
const unregistered = (producedKeys, table = RESULT_FIELDS) => producedKeys
    .filter((key) => !Object.prototype.hasOwnProperty.call(table, key));

/**
 * Which declared fields the engine no longer produces.
 *
 * The other direction, and the one that rots quietly: a registry listing fields that
 * vanished two refactors ago reads as coverage while describing nothing.
 */
const stale = (producedKeys, table = RESULT_FIELDS) => {
    const produced = new Set(producedKeys);
    return Object.entries(table)
        // A field marked optional is produced only on some paths — gate_ceiling on a
        // demotion, evidence_warnings when something failed to trace. Absent is a
        // real answer for those, so their absence is not staleness. Everything else
        // is expected on every candidate, and its disappearance is exactly the rot
        // this check exists to catch.
        .filter(([key, meta]) => !meta.optional && !produced.has(key))
        .map(([key]) => key);
};

module.exports = {
    TIER,
    CARD_MAX_HIGHLIGHTS,
    RESULT_FIELDS,
    SUMMARY_FIELDS,
    tierOf,
    fieldsInTier,
    unregistered,
    stale,
};
