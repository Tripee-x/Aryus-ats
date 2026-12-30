const { hardFilterRules } = require('./rubricCompiler');
const { quoteTextOf } = require('./evidenceGate');
const { REVIEW_REASON, reviewReason } = require('./reviewReasons');
const { hasYearsShortfall } = require('./yearsGap');

/**
 * Server-side AND gate over hard filters.
 *
 * The model can reason about evidence, but the server does not take its final
 * classification on trust: every active hard baseline rule is re-checked here.
 *
 * The split between FAILURE and UNCERTAINTY is the whole point:
 *   - explicit fail (the requirement is not met)  -> recorded; the requirement's marks are 0
 *   - not evaluated / no quote / ambiguous        -> needs_human_review
 *
 * No candidate is rejected by a machine (docs/ATS_SCORING_STRATEGY.md), and a miss is not
 * a band. An explicit failure is recorded (baseline_pass false, the FAILED line, a
 * hard_filter_failed reason naming the rule) and the recruiter decides. It writes no
 * classification, no ceiling and no number: the candidate is scored normally by computeScore,
 * the requirement's own rule loses its marks, and the band follows the score. The stored enum
 * value 'Reject' survives only on older rows; nothing here changes an application's status.
 */

const EXPLICIT_FAIL = new Set(['fail', 'failed', 'no', 'reject']);
const SATISFIES = new Set(['pass', 'partial']);

const uniq = (list) => [...new Set(list)];

/**
 * How much of the hard-filter set must be positively evidenced before the result
 * is treated as a decision rather than as a question for a human.
 *
 * Forcing review on any single unproven hard filter reads as caution, but it
 * compounds: with five hard filters, one missed quote anywhere sends a strong
 * candidate to the queue, and the model misses one somewhere most of the time.
 * The queue then fills with candidates nobody actually doubts, and the genuinely
 * uncertain ones become indistinguishable inside it.
 *
 * Two thirds is the point where "the model mostly evidenced this" stops being a
 * fair description. Below it, the result really is too thin to stand on. At or
 * above it, the gaps are recorded and the confidence drops, but the verdict is
 * allowed to be a verdict.
 */
const MIN_PROVEN_HARD_FILTER_RATIO = 2 / 3;

// Confidence never RISES here. This gate only ever learns reasons for doubt.
const lowerConfidence = (current, floor) => {
    const order = { high: 3, medium: 2, low: 1 };
    const now = order[String(current || '').toLowerCase()] || 3;
    return order[floor] < now ? floor : (String(current || '').toLowerCase() || floor);
};

// A Reject is only ever legitimate when THIS gate found a hard-requirement
// failure of its own. The model's own classification/baseline_pass claim is not
// evidence — an elaborate "Vibes were off" style rejection with no substantiated
// hard-filter failure must never stand as-is.
const claimsReject = (item) => {
    const classification = String(item.classification || '').trim().toLowerCase();
    return classification === 'reject' || item.baseline_pass === false;
};

const enforceHardFilters = (results, rubricConfig) => {
    const hardRules = hardFilterRules(rubricConfig);

    const out = [];

    for (const item of results || []) {
        if (!item || typeof item !== 'object') continue;

        const normalized = { ...item };
        const matches = Array.isArray(normalized.field_matches) ? normalized.field_matches : [];

        const matchesByRule = {};
        for (const match of matches) {
            if (!match || typeof match !== 'object') continue;
            const ruleId = String(match.rule_id || '').trim().toLowerCase();
            if (ruleId) matchesByRule[ruleId] = (matchesByRule[ruleId] || []).concat([match]);
        }

        // What the MODEL claimed, snapshotted before this gate overwrites any of it.
        //
        // This gate rewrites classification / p0_score / overall_score / confidence
        // in place, and scoreModel.computeScore reads `model_reported` off the gated
        // object further downstream. Without the snapshot the gate's own values would be
        // recorded as the model's, and `score_drift` (the gap between the model's
        // headline numbers and what its per-rule verdicts imply, an instability signal)
        // would be lost on exactly the highest-stakes outcomes.
        //
        // Taken lazily, immediately before the first write: a result this gate leaves
        // untouched must come back untouched. Taken once — if a snapshot is already
        // present it is the ORIGINAL model claim and must not be overwritten by a
        // later pass's already-gated values.
        const snapshotModelClaim = () => {
            if (normalized.model_claimed && typeof normalized.model_claimed === 'object') return;
            normalized.model_claimed = {
                classification: item.classification ?? null,
                p0_score: item.p0_score ?? null,
                overall_score: item.overall_score ?? null,
                confidence: item.confidence ?? null,
            };
        };

        const hardFailures = [];
        const hardUncertain = [];
        // The subset of hardUncertain that is not merely unproven but structurally
        // unprovable from what the parser recovered: a deterministic rule (e.g.
        // min_years) came back needs_review because ITS OWN FIELD was null, not
        // because the model failed to quote it. That is a data-absence gap, and the
        // proven-ratio rescue below was tuned for proof gaps — a resume that defeats
        // the parser must never be indistinguishable from one that is merely one
        // unquoted rule short. See MIN_PROVEN_HARD_FILTER_RATIO.
        const hardStructuralGaps = [];
        // The machine-readable twin of the two prose arrays above: one record per
        // hard filter that did not cleanly clear, carrying a stable code and the
        // rule it belongs to. Purely a label — the prose, and every decision taken
        // from it below, is unchanged.
        const reasons = [];
        const noteRule = (code, rule, detail) => reasons.push(reviewReason(code, {
            scope: 'rule', ruleId: rule.ruleId || null, detail,
        }));

        for (const rule of hardRules) {
            const ruleKey = rule.ruleId ? String(rule.ruleId).trim().toLowerCase() : '';
            const ruleMatches = ruleKey ? (matchesByRule[ruleKey] || []) : [];

            const withVerdict = (m) => String(m.match || '').trim().toLowerCase();
            // Shared reader: value_from_resume may be a string or an array, and
            // reading it any other way turns an evidenced pass into
            // "passed without an evidence quote".
            const withQuote = quoteTextOf;

            // A years shortfall reads Partly met at the top of its ladder but is still a requirement that was NOT met:
            // it must record the miss here exactly as a plain fail does. Only a computed years_gap counts; a model's "partial" never does.
            const failingMatch = ruleMatches.find((m) => EXPLICIT_FAIL.has(withVerdict(m)) || hasYearsShortfall(m));
            const satisfyingMatch = ruleMatches.find((m) => SATISFIES.has(withVerdict(m)) && withQuote(m));

            if (ruleMatches.length === 0) {
                hardUncertain.push(`${rule.check} -> NOT EVALUATED by the model — needs human review.`);
                noteRule(REVIEW_REASON.HARD_FILTER_NOT_EVALUATED, rule, rule.check);
            } else if (failingMatch) {
                const quote = withQuote(failingMatch);
                hardFailures.push(
                    `${rule.check} -> FAILED because ${quote || 'no supporting resume evidence was provided.'}`
                );
                noteRule(REVIEW_REASON.HARD_FILTER_FAILED, rule, rule.check);
            } else if (satisfyingMatch) {
                // Satisfied with evidence — nothing to record.
            } else {
                const hasSatisfyingVerdictWithoutQuote = ruleMatches.some((m) => SATISFIES.has(withVerdict(m)));
                // A deterministic rule (deterministicRules.js) reporting needs_review
                // means predicates.js could not read its own field from the parsed
                // facts (e.g. total_experience_years is null) — the engine's own
                // output, never a model quote. Checked before the generic "ambiguous
                // evidence" fallback, which is the wrong label for a fact that does
                // not exist yet.
                const structuralGap = ruleMatches.find(
                    (m) => String(m.evaluator || '').toLowerCase() === 'deterministic'
                        && withVerdict(m) === 'needs_review'
                );
                if (hasSatisfyingVerdictWithoutQuote) {
                    hardUncertain.push(`${rule.check} -> passed without an evidence quote — needs human review.`);
                    noteRule(REVIEW_REASON.HARD_FILTER_PASS_WITHOUT_QUOTE, rule, rule.check);
                } else if (structuralGap) {
                    const detail = withQuote(structuralGap)
                        || 'the underlying field could not be established from this resume';
                    const note = `${rule.check} -> ${detail} — this hard requirement rests on data the parser `
                        + `never recovered, not merely an unquoted answer.`;
                    hardUncertain.push(note);
                    hardStructuralGaps.push(note);
                    noteRule(REVIEW_REASON.HARD_FILTER_FIELD_UNESTABLISHED, rule, rule.check);
                } else {
                    hardUncertain.push(`${rule.check} -> ambiguous evidence — needs human review.`);
                    noteRule(REVIEW_REASON.HARD_FILTER_AMBIGUOUS_EVIDENCE, rule, rule.check);
                }
            }
        }

        // ── COVERAGE IS RECORDED FOR EVERY CANDIDATE, ON EVERY PATH ──────────
        //
        // `structurally_unprovable` is one of the two flags that veto auto-rejection,
        // so it must be on every row: a stored failure has to be re-checkable against
        // the rule that permitted it, and a clean pass distinguishable from a row
        // predating the field.
        //
        // Computed here so every branch below writes the same shape.
        const totalHardRules = hardRules.length;
        const provenRatio = totalHardRules === 0
            ? 1
            : (totalHardRules - hardUncertain.length) / totalHardRules;
        const structurallyUnprovable = hardStructuralGaps.length > 0;
        const tooThin = provenRatio < MIN_PROVEN_HARD_FILTER_RATIO;
        // Only meaningful on the unproven path — an explicit failure rejects on its
        // own evidence and is not "forced to review" by thinness.
        const forceReview = hardUncertain.length > 0 && (tooThin || structurallyUnprovable);

        // Only when there is something to cover. A rubric with no hard filters at
        // all leaves the result untouched — the gate is a genuine no-op there, and
        // a `total: 0` record would carry no information while breaking that
        // guarantee.
        if (totalHardRules > 0) {
            normalized.hard_filter_coverage = {
                total: totalHardRules,
                proven: totalHardRules - hardUncertain.length,
                unproven: hardUncertain.length,
                ratio: Number(provenRatio.toFixed(3)),
                forced_review: forceReview,
                structurally_unprovable: structurallyUnprovable,
            };
        }

        if (hardFailures.length > 0) {
            snapshotModelClaim();
            const existing = (normalized.baseline_failures || [])
                .map((x) => String(x))
                .filter((x) => x.trim());

            normalized.baseline_pass = false;
            normalized.baseline_failures = uniq([...existing, ...hardFailures, ...hardUncertain]);
            // No number here. The gate cannot know the rubric's weights, and a flat 0
            // would make every missed requirement look the same whatever the rubric
            // found. computeScore sets both scores from the verdicts, and the pipeline always
            // overwrites these two fields with its numbers. Null, not the model's
            // claim, so nothing between here and there can read a model number off a
            // gated miss (the claim itself is kept in model_claimed).
            normalized.p0_score = null;
            normalized.overall_score = null;
            // No 'Reject' classification and no 'Reject' ceiling. A missed
            // requirement costs its own rule's marks and nothing else, so the band is whatever
            // computeScore finds. A model that claimed
            // 'Reject' is not stood behind (the claim is kept in model_claimed); any other
            // classification is left for computeScore to replace, as it always does.
            if (String(normalized.classification || '').trim().toLowerCase() === 'reject') {
                normalized.classification = 'Baseline';
            }
            normalized.confidence = 'low';

            const reasoning = String(normalized.reasoning || '').trim();
            const gateReason = 'Server hard-filter gate: a hard requirement was not met. Only that requirement\'s marks '
                + 'were withheld; the rest of the score is unchanged and the recruiter decides.';
            normalized.reasoning = `${gateReason} ${reasoning}`.trim();
        } else if (claimsReject(normalized)) {
            // The model claims Reject / baseline_pass=false, but this gate computed
            // zero hard-requirement failures — there is nothing to substantiate the
            // rejection. Do not accept it: demote to Baseline and route to a human
            // instead of rejecting the candidate on unverifiable grounds.
            snapshotModelClaim();
            const existingNotes = (normalized.baseline_review_notes || [])
                .map((x) => String(x))
                .filter((x) => x.trim());
            // Worded for the recruiter who reads it: no internal vocabulary, and no
            // "Reject" on a screen that must never say it.
            const note = 'Server hard-filter gate: the scoring model marked this candidate as not meeting a '
                + 'requirement, but no hard requirement failed on the server\'s own check — kept as a partial '
                + 'match, not a low match.';

            // With hard filters on the rubric this is a real disagreement — the model
            // says a requirement failed, the gate found no such failure — and a
            // person should settle it. With NO hard filters the rubric cannot reject
            // anyone, so a Reject claim is a prompt slip, not a finding: demote it,
            // note it, keep confidence low, but do not summon a human for it.
            // Measured: 5 of 10 candidates on one hard-filter-free job were queued
            // for review over exactly this.
            const disputable = hardRules.length > 0;
            normalized.classification = 'Baseline';
            normalized.baseline_pass = true;
            // The model's own baseline_failures lines go with the Reject they explained. They are neither
            // quote-verified nor pronoun-guarded, and kept they would reach the recruiter's concerns as
            // "FAILED because ..." beside a candidate the gate has just said failed nothing. The gate writes
            // its own, verified lines when a requirement really fails.
            normalized.baseline_failures = [];
            if (disputable) {
                normalized.needs_human_review = true;
                // Low confidence also buys a second scoring pass (escalation.js);
                // on a rubric that cannot reject, the engine is not unsure — the
                // model misused a field — so the confidence is left as computed.
                normalized.confidence = 'low';
            }
            normalized.gate_ceiling = 'Baseline';
            normalized.baseline_review_notes = uniq([...existingNotes, note]);
            reasons.push(reviewReason(REVIEW_REASON.UNSUBSTANTIATED_REJECT, {
                detail: note, forcesReview: disputable,
            }));

            const score = Number(normalized.overall_score);
            normalized.overall_score = Number.isFinite(score) ? Math.min(score, 69) : 69;
            // p0_score is left exactly as the model reported it — only the
            // overall_score (which drives ranking/routing) is capped.
        } else if (hardUncertain.length > 0) {
            // No explicit failure, but some hard filters are unproven. Never reject —
            // the question is only whether this is thin enough to need a human.
            snapshotModelClaim();
            // tooThin, structurallyUnprovable and forceReview are computed above, with
            // the coverage record every branch writes. A structural gap forces
            // review UNCONDITIONALLY — it bypasses the ratio rather than feeding into
            // it, because no amount of OTHER hard filters being proven substitutes for
            // the fact that this one rests on data the parser never recovered.
            const existingNotes = (normalized.baseline_review_notes || [])
                .map((x) => String(x))
                .filter((x) => x.trim());
            normalized.baseline_review_notes = uniq([...existingNotes, ...hardUncertain]);

            if (forceReview) {
                normalized.confidence = 'low';
                normalized.needs_human_review = true;
                if (tooThin) {
                    reasons.push(reviewReason(REVIEW_REASON.THIN_HARD_FILTER_PROOF, {
                        detail: `${totalHardRules - hardUncertain.length}/${totalHardRules} hard filters positively evidenced `
                            + `(ratio ${provenRatio.toFixed(3)}, minimum ${MIN_PROVEN_HARD_FILTER_RATIO.toFixed(3)}).`,
                        forcesReview: true,
                    }));
                }
                if (structurallyUnprovable) {
                    reasons.push(reviewReason(REVIEW_REASON.HARD_FILTER_FIELD_UNESTABLISHED, {
                        detail: hardStructuralGaps.join(' '),
                        forcesReview: true,
                    }));
                }

                normalized.gate_ceiling = 'Baseline';
                if (String(normalized.classification || '').trim().toUpperCase() === 'P0') {
                    normalized.classification = 'Baseline';
                    const score = Number(normalized.overall_score);
                    if (Number.isFinite(score)) {
                        normalized.overall_score = Math.min(score, 69);
                    }
                }
            } else {
                // Most of the bar was cleared with evidence. The verdict stands and P0
                // is still reachable; the doubt is carried by confidence and by the
                // notes above, which is what those fields are for.
                normalized.confidence = lowerConfidence(normalized.confidence, 'medium');
            }
        }

        // Attached only when this gate actually had something to say. A result the
        // gate leaves untouched must come back untouched — that invariant is what
        // makes "the gate ran and found nothing" distinguishable from "the gate
        // never ran", and an always-present empty array would erase it.
        if (reasons.length > 0) normalized.review_reasons = reasons;

        out.push(normalized);
    }

    return out;
};

module.exports = { enforceHardFilters };
