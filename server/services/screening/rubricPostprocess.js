/**
 * The deterministic post-step of a new compile: no JD line is paid twice, and no single rule dominates.
 *
 * A model can quote one sentence of the description for two scored rules, or put 20-40 of the 100 points on one P0 signal. A rubric
 * like that scores one idea several times and lets one idea decide a candidate. The prompt asks for neither; this is the backstop for
 * a model that does it anyway, run on the weights after the last normaliseWeights (screeningPipeline.finishRubric), so it sees the
 * final numbers.
 *
 * (a) SHARED LINE. Two scored rules whose jd_quote spans are the same part of the description pay it twice. The "second payer" drops to
 *     the lowest weight of its pool and is labelled `jd_line_shared: <other rule id>`; what it gives up goes to the pool's other rules.
 *     The payer is the P0 rule when a P0 rule and a requirement share the line, and the lighter one when two P0 rules do (a tie: the
 *     later rule). Two requirements that share a line are not touched here: consensus already merges same-type rules on one line, and
 *     the legitimate case (one line naming three skills, each its own rule) quotes different words.
 * (b) MAX SHARE (only on a rubric with more than MIN_RULES_FOR_CAP scored rules). No scored rule holds more than MAX_RULE_SHARE of the 100. The excess goes to the other rules of the same pool in
 *     proportion to their weight (water-filling: a rule that reaches the cap stops receiving, repeat until stable); when a pool is too
 *     small to hold its share under the cap, the rest moves to the other pool the same way. A rule that was dropped under (a) never
 *     receives, and the years floor and every knockout keep exactly the weight they have (they are the recruiter's / the job's).
 * The total stays 100 (1 dp, drift on the rule with the most room). Every change is recorded for the compile warnings and the report.
 *
 * "Same part of the description" is measured on word positions (jdQuote.quoteTokenRange): the overlap is the share of the SHORTER
 * span that lies inside the other, and it counts when it reaches SHARED_LINE_OVERLAP. Two quotes from one line that cover different
 * words (a skills list split across three rules) do not overlap and are left alone. A quote that does not trace has no span and
 * never pairs.
 */

'use strict';

const { isScoredRule } = require('./ruleScope');
const { quoteTokenRange } = require('./jdQuote');

const COMPILER_VERSION = 'w3';
const MAX_RULE_SHARE = 20;
const SHARED_LINE_OVERLAP = 0.5;
const MIN_RULES_FOR_CAP = 5;
// A quote shorter than this does not pair. The prompt asks a skill rule for the shortest span, so a one- or two-word quote lies
// "inside" any longer quote that contains its first occurrence, and quoteTokenRange cannot say which line the rule meant.
const MIN_SPAN_TOKENS = 3;
// A move of the requirements' share larger than this is reported (the share is set by the job's level, and weight that spills across pools changes it).
const SHARE_REPORT_POINTS = 0.5;

const EPS = 1e-6;
const round1 = (n) => Math.round(n * 10) / 10;
const weightOf = (r) => Number(r.weight);
const isFree = (r) => !r.hard_filter; // a knockout / the years floor keeps its weight

/** Share of the shorter span that lies inside the other, 0..1; 0 when either has no span or the shorter has under MIN_SPAN_TOKENS words. */
const spanOverlap = (a, b) => {
    if (!a || !b || Math.min(a.size, b.size) < MIN_SPAN_TOKENS) return 0;
    let shared = 0;
    for (const position of a) if (b.has(position)) shared += 1;
    return shared / Math.min(a.size, b.size);
};

/**
 * Rule pairs that quote the same part of the description: [{ a, b, overlap }] over scored rules, `a` before `b` in rule order.
 * Exported for the zero-cost counting script and the compile probe.
 */
const sharedJdLinePairs = (rules, jdText) => {
    const scored = (Array.isArray(rules) ? rules : []).filter((r) => isScoredRule(r) && r.jd_quote);
    const spans = scored.map((r) => quoteTokenRange(r.jd_quote, jdText));
    const pairs = [];
    for (let i = 0; i < scored.length; i += 1) {
        for (let j = i + 1; j < scored.length; j += 1) {
            const overlap = spanOverlap(spans[i], spans[j]);
            if (overlap >= SHARED_LINE_OVERLAP) pairs.push({ a: scored[i], b: scored[j], overlap: round1(overlap * 100) / 100 });
        }
    }
    return pairs;
};

/** The largest weight a scored rule holds, and which rule it is ({ rule_id, weight } or null). */
const largestShare = (rules) => {
    let best = null;
    for (const r of (Array.isArray(rules) ? rules : [])) {
        if (isScoredRule(r) && (!best || weightOf(r) > best.weight)) best = { rule_id: r.rule_id, weight: weightOf(r) };
    }
    return best;
};

// Adds `amount` across `receivers` in proportion to their weight, none above the cap; whatever the cap refuses is returned.
const distribute = (receivers, amount, cap) => {
    let left = amount;
    let open = receivers.filter((r) => weightOf(r) < cap - EPS);
    while (left > EPS && open.length > 0) {
        const total = open.reduce((a, r) => a + weightOf(r), 0);
        let placed = 0;
        for (const r of open) {
            const want = total > 0 ? (left * weightOf(r)) / total : left / open.length;
            const give = Math.min(want, cap - weightOf(r));
            r.weight = weightOf(r) + give;
            placed += give;
        }
        left -= placed;
        if (placed <= EPS) break;
        open = open.filter((r) => weightOf(r) < cap - EPS);
    }
    return Math.max(0, left);
};

/**
 * Applies (a) and (b) to `config.rubric_dsl.rules` in place. Returns what it did:
 * { applied, sharedLines: [{ rule_id, shared_with, from, to }], capped: [{ rule_id, from, to }], unplaced, requirementShare: { before, after }, warnings }.
 * Never throws; a rubric with nothing to do is returned untouched with `applied: false`.
 */
const applyRubricPostprocess = (config, { jdText = '', cap = MAX_RULE_SHARE } = {}) => {
    const out = { applied: false, sharedLines: [], capped: [], unplaced: 0, requirementShare: null, warnings: [] };
    const rules = config && config.rubric_dsl && Array.isArray(config.rubric_dsl.rules) ? config.rubric_dsl.rules : [];
    const scored = rules.filter(isScoredRule);
    if (scored.length === 0) return out;
    const before = new Map(scored.map((r) => [r, weightOf(r)]));
    const requirementTotal = () => round1(scored.filter((r) => r.type === 'baseline').reduce((a, r) => a + weightOf(r), 0));
    const requirementBefore = requirementTotal();
    const total = round1(scored.reduce((a, r) => a + weightOf(r), 0));
    const poolOf = (type) => scored.filter((r) => r.type === type && isFree(r));
    const locked = new Set();

    // (a) The second payer of a shared line drops to the lowest weight of its pool.
    if (String(jdText || '').trim()) {
        const payers = new Map(); // rule -> the rule whose line it shares
        for (const { a, b } of sharedJdLinePairs(rules, jdText)) {
            let payer = null;
            let other = null;
            if (a.type === 'p0' && b.type !== 'p0') [payer, other] = [a, b];
            else if (b.type === 'p0' && a.type !== 'p0') [payer, other] = [b, a];
            else if (a.type === 'p0' && b.type === 'p0') [payer, other] = weightOf(a) < weightOf(b) ? [a, b] : [b, a];
            if (payer && isFree(payer) && !payers.has(payer)) payers.set(payer, other);
        }
        for (const [payer, other] of payers) {
            payer.jd_line_shared = other.rule_id;
            locked.add(payer);
        }
        // Per pool, once, after every payer is known, so the floor is the lowest weight among the rules that do NOT pay.
        for (const type of ['p0', 'baseline']) {
            const pool = poolOf(type);
            const dropping = pool.filter((r) => locked.has(r));
            const keepers = pool.filter((r) => !locked.has(r));
            if (dropping.length === 0 || keepers.length === 0) continue;
            const floor = Math.min(...keepers.map(weightOf));
            let freed = 0;
            for (const r of dropping) {
                if (weightOf(r) > floor) { freed += weightOf(r) - floor; r.weight = floor; }
            }
            if (freed > EPS) {
                const keeperTotal = keepers.reduce((a, r) => a + weightOf(r), 0);
                for (const r of keepers) r.weight = weightOf(r) + (freed * weightOf(r)) / keeperTotal;
            }
        }
        for (const r of locked) {
            out.sharedLines.push({ rule_id: r.rule_id, shared_with: r.jd_line_shared, from: round1(before.get(r)), to: round1(weightOf(r)) });
            // The weight it held before, recorded whether it fell or not, so the summary can tell "lowered" from "kept" (ruleWeightNote.js).
            r.weight_shared_from = round1(before.get(r));
        }
    }

    // (b) No scored rule above the cap: the excess goes to its pool, then to the other pool.
    // Five scored rules or fewer cannot hold 100 under a 20-point cap (5 x 20 is the whole of it), so a small rubric is left as it is.
    const overCap = (r) => isFree(r) && weightOf(r) > cap + EPS;
    if (scored.length > MIN_RULES_FOR_CAP && scored.some(overCap)) {
        let excess = { p0: 0, baseline: 0 };
        for (const r of scored.filter(overCap)) {
            if (!(r.type in excess)) continue;
            excess[r.type] += weightOf(r) - cap;
            r.weight = cap;
        }
        for (const type of ['p0', 'baseline']) {
            const other = type === 'p0' ? 'baseline' : 'p0';
            const receivers = (t) => poolOf(t).filter((r) => !locked.has(r));
            const left = distribute(receivers(type), excess[type], cap);
            out.unplaced += distribute(receivers(other), left, cap);
        }
        // What no free rule has room for (every one already at the cap) is handed back across the free, unlocked rules in proportion to
        // their weight, so those hold a little above the cap together; the alternative, one rule soaking it up, breaks the cap by the whole
        // amount and can quadruple the lightest rule. Kept out of the 1 dp drift step below, which only settles rounding.
        if (out.unplaced > EPS) {
            const holders = scored.filter((r) => isFree(r) && !locked.has(r));
            const held = holders.reduce((a, r) => a + weightOf(r), 0);
            for (const r of holders) r.weight = weightOf(r) + (held > 0 ? (out.unplaced * weightOf(r)) / held : out.unplaced / holders.length);
        }
        for (const r of scored) {
            if (weightOf(r) < before.get(r) - EPS && before.get(r) > cap + EPS) { r.weight_capped_from = round1(before.get(r)); out.capped.push({ rule_id: r.rule_id, from: round1(before.get(r)), to: round1(weightOf(r)) }); }
        }
    }

    // One decimal, total 100: the drift goes to the free rule with the most room under the cap.
    for (const r of scored) r.weight = round1(weightOf(r));
    // The total it was given (100 on a compile, whatever a stored rubric holds in a replay): the step moves weight, it never makes or loses any.
    const drift = round1(total - scored.reduce((a, r) => a + weightOf(r), 0));
    if (Math.abs(drift) >= 0.05) {
        const room = scored.filter((r) => isFree(r) && !locked.has(r)).sort((x, y) => (cap - weightOf(y)) - (cap - weightOf(x)))[0];
        if (room) room.weight = round1(weightOf(room) + drift);
    }
    out.applied = scored.some((r) => round1(weightOf(r)) !== round1(before.get(r))) || out.sharedLines.length > 0;

    out.requirementShare = { before: requirementBefore, after: requirementTotal() };
    for (const s of out.sharedLines) {
        // The drop is only to the lowest weight among the rules that do not pay: with equal weights the payer already holds it.
        out.warnings.push(s.from === s.to
            ? `Rule ${s.rule_id} quotes the same line of the description as rule ${s.shared_with}; it already held the lowest weight of its group (${s.to}), so its weight was kept and the line is still scored by both rules.`
            : `Rule ${s.rule_id} quotes the same line of the description as rule ${s.shared_with}; it was set to the lowest weight of its group (${s.from} to ${s.to}) so the line is not paid twice.`);
    }
    for (const c of out.capped) {
        out.warnings.push(`Rule ${c.rule_id} held ${c.from} of the 100 points; it was capped at ${c.to} and the excess shared among the other rules, so no single rule decides a score.`);
    }
    if (out.unplaced > 0.05) out.warnings.push(`${round1(out.unplaced)} points could not be placed under the ${cap}-point cap (every free rule was already at it); they were spread over the free rules in proportion, so those hold slightly more than ${cap}.`);
    if (Math.abs(out.requirementShare.after - out.requirementShare.before) >= SHARE_REPORT_POINTS) {
        out.warnings.push(`Moving weight off the heaviest rules changed the requirements' share of the 100 points from ${out.requirementShare.before} to ${out.requirementShare.after}: one group could not hold its share under the ${cap}-point cap.`);
    }
    return out;
};

module.exports = { applyRubricPostprocess, sharedJdLinePairs, largestShare, COMPILER_VERSION, MAX_RULE_SHARE, SHARED_LINE_OVERLAP };
