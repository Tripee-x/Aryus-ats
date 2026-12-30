/**
 * Consensus rubric compilation.
 *
 * Why
 *
 * Compiling a rubric is a model call, and measured against one job description
 * three compiles produced 14, 15 and 16 rules, with the hard-filter count swinging
 * between 2 and 5 and only 41% of the rule text in common. Not one P0 signal
 * survived verbatim across all three. Candidate scoring is only as reproducible as
 * the rubric it is scored against, so that variance sits upstream of every
 * guarantee the engine makes about a candidate.
 *
 * Compilation happens once per job and is then frozen, so its cost is amortised
 * across every candidate screened for that role. That makes it the one place in
 * the pipeline where paying three times over is worth it.
 *
 * How
 *
 * Compile N times independently, then keep the rules that most compiles agreed on.
 * Agreement cannot be by string equality — the same requirement comes back worded
 * differently every time — so rules are matched by what they actually check: their
 * type, their target field, and the overlap of the meaningful words in their claim.
 *
 * A rule that appears in a majority of compiles is a requirement the model reliably
 * reads out of this job description. A rule that appears once is that compile's
 * idiosyncrasy, and is dropped.
 *
 * The compiles are not identical draws. Repeating one prompt at one temperature
 * suppresses sampling noise but not prompt-induced bias: a requirement the phrasing
 * hides is hidden in every draw, and quorum would certify the shared blind spot as
 * agreement. So each compile reads the description from a different stance
 * (compileLenses.js) — literalist, equivalence-aware, risk-first — chosen to fail in
 * different directions, and quorum means "two different readers agreed" rather than
 * "the same reader answered twice".
 *
 * Weights are averaged across the compiles that produced the rule, then normalised
 * back to 100. Hard-filter status is majority-voted, which matters most of all: it
 * is the difference between a permissive screen and a strict one, and it was the
 * least stable thing measured.
 *
 * Pure except for the injected compile function. Deterministic given the same set
 * of compiles.
 */

'use strict';

const { compileRubric, CLAIM_END_RE } = require('./rubricCompiler');
const { buildFinalEvaluationPrompt } = require('./finalEvaluationPrompt');
const { tracesToJd, quoteTokenRange } = require('./jdQuote');
const { isMetaPredicate } = require('./predicates');
const { jdCoverage, ruleCoversItem, parseRequiredSkills } = require('./jdCoverage');

// Words too common to carry meaning when deciding whether two rules ask the same
// thing. Without this every rule matches every other on "work_experience contains".
const STOP = new Set([
    'work', 'experience', 'contains', 'shows', 'describes', 'with', 'that', 'this',
    'from', 'have', 'has', 'and', 'the', 'for', 'role', 'roles', 'candidate',
    'least', 'their', 'them', 'they', 'been', 'were', 'where', 'which', 'must',
    'total', 'years', 'year', 'including', 'such', 'through', 'across', 'into',
]);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Ends at the first PARTIAL-if or FAILS-if anchor (rubricBuild.js puts PARTIAL
// between the claim and FAILS), so the PARTIAL clause's wording does not feed
// the Jaccard clustering below as if it were part of the claim — see
// rubricCompiler.js's CLAIM_END_RE for the shared boundary.
const claimOf = (rule) => String(rule.description || '').split(CLAIM_END_RE)[0];

const meaningfulTokens = (text) => new Set(
    String(text).toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 3 && !STOP.has(w))
);

const jaccard = (a, b) => {
    if (a.size === 0 && b.size === 0) return 1;
    const inter = [...a].filter((x) => b.has(x)).length;
    return inter / (new Set([...a, ...b]).size);
};

// Two rules ask the same thing when they are the same KIND of rule and their
// claims share enough distinctive vocabulary. Tuned deliberately low: the same
// requirement is genuinely reworded heavily between compiles, and the cost of
// splitting one requirement into two clusters (it then looks like a minority rule
// and gets dropped) is worse than the cost of merging two near-duplicates.
const SIMILARITY_THRESHOLD = 0.28;

// Two more ways to be the same requirement.
//
// Vocabulary overlap alone splits one JD line into as many clusters as there are wordings of it: a datastore requirement
// (relational and NoSQL stores, PostgreSQL, MongoDB, Cassandra) read three ways gives three clusters at 1/3 each, and
// quorum drops all three. So two rules of one type ALSO cluster when
//
//   * both are years rules (a min_years or range on total_experience_years): there is one years requirement per job; or
//   * both were quoted from the SAME span of the description (their located spans overlap by SPAN_OVERLAP of the shorter one)
//     AND they share something: a little vocabulary (SPAN_JACCARD_FLOOR) or a named skill (their any_of lists intersect).
//
// The guard is the second condition. One line can carry several requirements ("Python (Django/FastAPI) and/or Node.js"), and a
// Python rule and a Django rule quoted from it ask for different named skills: disjoint any_of and no shared vocabulary, so they
// stay apart. A quote that does not trace has no span, so a rule with one can only cluster by vocabulary.
const SPAN_OVERLAP = 0.6;
const SPAN_JACCARD_FLOOR = 0.12;

const isYearsShape = (r) => Boolean(r && r.predicate && (r.predicate.type === 'min_years' || r.predicate.type === 'range')
    && String(r.predicate.field || 'total_experience_years') === 'total_experience_years');

const namedSkillsOf = (r) => {
    const p = r && r.predicate && typeof r.predicate === 'object' ? r.predicate : {};
    return new Set([...(Array.isArray(p.any_of) ? p.any_of : []), p.skill, p.evidence]
        .filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().toLowerCase()));
};

/** How much of the shorter span lies inside the longer, 0..1; 0 when either has no span. */
const quoteOverlap = (a, b) => {
    if (!a || !b || a.size === 0 || b.size === 0) return 0;
    let shared = 0;
    for (const position of a) if (b.has(position)) shared += 1;
    return shared / Math.min(a.size, b.size);
};

const tokensOfRule = (r) => r._tokens || meaningfulTokens(claimOf(r));
const spanOfRule = (r, jdText) => (r._span !== undefined ? r._span : (jdText ? quoteTokenRange(r.jd_quote, jdText) : null));

// How well two rules are the same requirement: -1 when they are not, otherwise a score to rank candidate clusters by. A rule joins
// the BEST cluster, not the first that will have it: the looser span rule would otherwise let a rule join an earlier, worse cluster
// that merely shares a JD line and a word (a plain datastore claim joining a PostgreSQL rule ahead of the n_of_m it restates, say).
const requirementAffinity = (a, b, { jdText = '' } = {}) => {
    if (a.type !== b.type) return -1;
    if (isYearsShape(a) && isYearsShape(b)) return 3;
    const similarity = jaccard(tokensOfRule(a), tokensOfRule(b));
    if (similarity >= SIMILARITY_THRESHOLD) return 1 + similarity;
    if (quoteOverlap(spanOfRule(a, jdText), spanOfRule(b, jdText)) < SPAN_OVERLAP) return -1;
    if (similarity >= SPAN_JACCARD_FLOOR) return similarity;
    const skillsA = namedSkillsOf(a);
    return [...namedSkillsOf(b)].some((skill) => skillsA.has(skill)) ? similarity : -1;
};

const sameRequirement = (a, b, ctx) => requirementAffinity(a, b, ctx) >= 0;

const median = (xs) => {
    const s = [...xs].sort((p, q) => p - q);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Cluster equivalent rules across compiles and keep those a majority agreed on.
 *
 * @param {object[]} configs  compiled rubric configs (post compileRubric)
 * @param {object}   [opts]
 * @param {number}   [opts.minShare]  fraction of compiles a rule must appear in (default 0.5)
 * @param {string}   [opts.level]     job level for the scoring defaults (rubricCompiler levelOf; default 'senior')
 * @param {string}   [opts.jdText]    the description; quotes are traced against it and, with requiredSkills, coverage is checked
 * @param {string[]|string} [opts.requiredSkills] Job.requiredSkills; every entry must end up checked by a kept rule
 * @returns {{config: object, report: object}}
 */
const consensusRubric = (configs, { minShare = 0.5, jdAnalysis = null, requested = null, lenses = [], level = 'senior', jdText = '', requiredSkills = [] } = {}) => {
    // `lenses` arrives parallel to `configs` — one lens key per build the caller
    // launched, in build order. Keeping each survivor's ORIGINAL index (not its
    // position in the filtered array) is what lets the report below say which
    // lens a kept compile actually came from, rather than just how many kept.
    const usableIndexes = [];
    const usable = (Array.isArray(configs) ? configs : []).filter((c, i) => {
        const ok = c && c.rubric_dsl && Array.isArray(c.rubric_dsl.rules) && c.rubric_dsl.rules.length > 0;
        if (ok) usableIndexes.push(i);
        return ok;
    });
    if (usable.length === 0) throw new Error('Cannot build a consensus rubric from zero usable compiles.');

    // Every rule from every compile, tagged with which compile produced it.
    const all = [];
    usable.forEach((config, i) => {
        for (const rule of config.rubric_dsl.rules) {
            all.push({
                ...rule, _compile: i, _tokens: meaningfulTokens(claimOf(rule)),
                // Where in the description its quote lies (null with no description or a quote that does not trace).
                _span: String(jdText || '').trim() ? quoteTokenRange(rule.jd_quote, jdText) : null,
            });
        }
    });

    // Greedy clustering. A rule joins the best cluster it matches; a cluster holds
    // at most one rule per compile, so a compile that emits two similar rules cannot
    // vote twice for the same requirement.
    const clusters = [];
    for (const rule of all) {
        // The BEST open cluster (highest affinity, the earliest on a tie), not the first that will have it.
        let target = null;
        let best = -1;
        for (const c of clusters) {
            if (c.compiles.has(rule._compile)) continue;
            const affinity = requirementAffinity(c.exemplar, rule, { jdText });
            if (affinity > best) { best = affinity; target = c; }
        }
        if (target) {
            target.members.push(rule);
            target.compiles.add(rule._compile);
        } else {
            clusters.push({ exemplar: rule, members: [rule], compiles: new Set([rule._compile]) });
        }
    }

    // Floor of one, not two.
    //
    // With a floor of two, two surviving compiles would need unanimity: losing a
    // compile to a provider timeout would make the rubric stricter and silently
    // drop every requirement the two did not word similarly enough to cluster.
    // Degradation must loosen, never tighten, because a rubric hardened by an
    // infrastructure failure penalises people for a reason nobody chose.
    //
    // At three compiles this is max(1, ceil(1.5)) = 2, a majority. At two it is 1
    // (the union of both reads) and at one it is trivially 1. What stops the looser
    // quorum from letting a lone compile mint a knockout is the hard-filter vote
    // below, which counts against ALL compiles rather than against the members of
    // one cluster.
    const quorum = Math.max(1, Math.ceil(usable.length * minShare));
    const keptSet = new Set(clusters.filter((c) => c.compiles.size >= quorum));

    // The clearest wording wins: the member whose claim is closest to the cluster's
    // average vocabulary, so the surviving text is representative rather than
    // whichever compile happened to be first.
    const bestOf = (c) => c.members.reduce((a, b) => {
        const scoreOf = (r) => c.members.reduce((sum, o) => sum + jaccard(r._tokens, o._tokens), 0);
        return scoreOf(a) >= scoreOf(b) ? a : b;
    });

    // ── What the description requires is not lost at quorum ──────────────────────
    //
    // Quorum answers "did the readers agree?", and it is right to drop a rule one lens
    // invented. It has no way to know that the dropped rule was the ONLY rule anywhere
    // that checked something the description calls required, or that a surviving n_of_m
    // counts rules nobody kept. Two rescues, both deterministic, both recorded in
    // report.coverage and neither ever able to mint a knockout (the hard-filter vote
    // below counts against ALL compiles, so a rescued rule from one compile is a scored
    // requirement, never a gate):
    //
    //   1. n_of_m members. An n_of_m is only as real as the rules it counts, and those
    //      are written by the compile that wrote it. Keep them, as plain rules.
    //   2. JD coverage. A dropped claim that alone checks a required line of the
    //      description, or a required skill of the job record, is kept.
    const rescued = [];
    const claimOfCluster = (c) => claimOf(bestOf(c)).slice(0, 120);
    const clusterBySource = new Map();
    for (const c of clusters) for (const m of c.members) clusterBySource.set(`${m._compile}::${m.rule_id}`, c);
    const metaRefs = (best) => (best.predicate && isMetaPredicate(best.predicate) && Array.isArray(best.predicate.rule_ids)
        ? best.predicate.rule_ids
        : []);

    for (let changed = true; changed;) {
        changed = false;
        for (const c of clusters) {
            if (!keptSet.has(c)) continue;
            const best = bestOf(c);
            for (const id of metaRefs(best)) {
                const member = clusterBySource.get(`${best._compile}::${id}`);
                if (!member || keptSet.has(member)) continue;
                keptSet.add(member);
                rescued.push({
                    reason: 'n_of_m_member',
                    for: best.rule_id,
                    type: member.exemplar.type,
                    claim: claimOfCluster(member),
                    agreement: member.compiles.size / usable.length,
                });
                changed = true;
            }
        }
    }

    const skills = parseRequiredSkills(requiredSkills);
    const coverageChecked = Boolean(String(jdText || '').trim()) || skills.length > 0;
    if (coverageChecked) {
        // Re-measured after every rescue: one kept rule can cover several items.
        for (let guard = 0; guard <= clusters.length; guard += 1) {
            const views = clusters.filter((c) => keptSet.has(c)).map(bestOf);
            const { uncovered } = jdCoverage({ jdText, requiredSkills: skills, rules: views });
            let progressed = false;
            for (const item of uncovered) {
                const candidates = clusters
                    .filter((c) => !keptSet.has(c) && c.members.some((m) => ruleCoversItem(m, item, jdText)))
                    // The claim most compiles proposed, then the earliest: stable, no coin toss.
                    .sort((a, b) => (b.compiles.size - a.compiles.size) || (clusters.indexOf(a) - clusters.indexOf(b)));
                if (candidates.length === 0) continue;
                keptSet.add(candidates[0]);
                rescued.push({
                    reason: 'jd_coverage',
                    for: item.text,
                    type: candidates[0].exemplar.type,
                    claim: claimOfCluster(candidates[0]),
                    agreement: candidates[0].compiles.size / usable.length,
                });
                progressed = true;
                break;
            }
            if (!progressed) break;
        }
    }

    const kept = clusters.filter((c) => keptSet.has(c));
    const dropped = clusters.filter((c) => !keptSet.has(c));

    // The id each kept cluster leaves with. Model-written ids ("B4a") are chosen per
    // compile, so two compiles can hand the same id to different requirements; a
    // clash is made unique here, and an n_of_m is re-pointed through this table, so
    // the rules it counts are the rules it was written about.
    const finalIds = new Map();
    const takenIds = new Set();
    for (const c of kept) {
        const wanted = bestOf(c).rule_id;
        let id = wanted;
        for (let n = 2; takenIds.has(id); n += 1) id = `${wanted}-${n}`;
        takenIds.add(id);
        finalIds.set(c, id);
    }
    const idOf = (c) => finalIds.get(c);

    const rebuild = (type, pick) => kept
        .filter((c) => c.exemplar.type === type)
        .map((c) => pick(bestOf(c), c));

    // A rule's PREDICATE has to survive reconciliation or the whole deterministic
    // path silently disappears at consensus: compileRubric reads `item.predicate`,
    // and a rebuilt item that does not carry one comes back out as an ordinary prose
    // rule for a model to interpret. Taken from the exemplar — the member whose
    // wording best represents the cluster — so the predicate travels with the text
    // it belongs to.
    const predicateOf = (best) => {
        if (!best.predicate || typeof best.predicate !== 'object') return undefined;
        if (!isMetaPredicate(best.predicate)) return best.predicate;
        // An n_of_m counts rules by id, and the ids in it are the ones its own compile
        // used. Re-pointed at what those rules are called in THIS rubric; an id that
        // matches nothing is left as written, for the compile's repair step to see.
        const ids = metaRefs(best).map((id) => {
            const member = clusterBySource.get(`${best._compile}::${id}`);
            return member && keptSet.has(member) ? idOf(member) : id;
        });
        return { ...best.predicate, rule_ids: ids };
    };

    // The JD citation travels with the exemplar too, unless it is not in the JD and
    // another compile's citation of the same requirement is: the compile pipeline
    // disables a rule whose quote does not trace (knockouts.js), so keeping the
    // exemplar's paraphrase would switch off a requirement a compile did quote
    // honestly. With no JD to check against, the exemplar's quote is used.
    const quoteOf = (best, c) => {
        if (!String(jdText || '').trim() || tracesToJd(best.jd_quote, jdText)) return best.jd_quote;
        const traced = c.members.find((m) => tracesToJd(m.jd_quote, jdText));
        return traced ? traced.jd_quote : best.jd_quote;
    };

    const baseline = rebuild('baseline', (best, c) => ({
        rule_id: idOf(c),
        check: best.description,
        label: best.label,
        jd_quote: quoteOf(best, c),
        resume_field: best.field_targets || best.field_target,
        predicate: predicateOf(best),
        // Median of what the compiles thought this must-have was worth. Knockouts
        // ignore it (they are gates, not scored rules) — compileRubric decides that.
        // A mandatory member's weight is null by design, so its PROPOSAL (rubricCompiler proposed_weight) is what it voted.
        weight: median(c.members.map((m) => (m.weight === null || m.weight === undefined ? Number(m.proposed_weight) : Number(m.weight)))
            .filter((n) => Number.isFinite(n) && n > 0)) || undefined,
        // Majority vote across ALL compiles, not across the members of this cluster.
        // This is the least stable and most consequential property a rule has — it
        // decides whether the rule can end a candidacy — so the denominator matters:
        // against `c.members.length`, a requirement that appeared in one compile out
        // of two would pass the vote (1 > 0.5) and become a knockout on the strength
        // of a single read. Against `usable.length` it needs a genuine majority of
        // the compiles that ran.
        reject_if_missing: c.members.filter((m) => m.hard_filter).length > usable.length / 2,
        // The losing side of that vote is kept.
        //
        // The majority rule above is right to be strict: it stops a single over-eager
        // read from making a rubric that rejects everyone. But the minority view can
        // matter. If one read out of three says "being a hands-on backend engineer is
        // non-negotiable here" and is discarded silently, the rubric cannot rule out a
        // Head of Product and nobody is told why.
        //
        // The vote decides the DEFAULT. The tally travels with the rule so the rubric
        // screen can put it to the person who is about to freeze it, which is where a
        // judgement this consequential belongs.
        hard_filter_votes: {
            for: c.members.filter((m) => m.hard_filter).length,
            of: usable.length,
        },
        _agreement: c.compiles.size / usable.length,
    }));

    const p0Raw = rebuild('p0', (best, c) => ({
        rule_id: idOf(c),
        signal: best.description,
        label: best.label,
        jd_quote: quoteOf(best, c),
        resume_field: best.field_targets || best.field_target,
        predicate: predicateOf(best),
        weight: median(c.members.map((m) => Number(m.weight)).filter(Number.isFinite)) || 0,
        _agreement: c.compiles.size / usable.length,
    }));

    // Renormalise to 100 — medians of medians do not sum.
    const weightSum = p0Raw.reduce((a, r) => a + r.weight, 0);
    const p0 = weightSum > 0
        ? p0Raw.map((r) => ({ ...r, weight: Math.round((r.weight / weightSum) * 100) }))
        : p0Raw;
    if (p0.length > 0) {
        const drift = 100 - p0.reduce((a, r) => a + r.weight, 0);
        p0[0].weight += drift; // absorb rounding on the heaviest rule
    }

    const redFlags = rebuild('red_flag', (best, c) => ({
        rule_id: idOf(c),
        check: best.description,
        label: best.label,
        resume_field: best.field_targets || best.field_target,
        // Median rather than max: a penalty one compile out of three invented should
        // not become the rubric's position on how much a risk signal costs.
        score_penalty: median(c.members.map((m) => Number(m.score_penalty)).filter(Number.isFinite)) || 0,
        deprioritize_if_present: true,
        _agreement: c.compiles.size / usable.length,
    }));

    // Carry the richest surrounding prose from whichever compile produced most rules.
    const richest = usable.reduce((a, b) => (a.rubric_dsl.rules.length >= b.rubric_dsl.rules.length ? a : b));

    // Calibration anchors are the one genuinely generative part of the scorer
    // instruction, so they are model-written, as three short fields. Take the first
    // complete set.
    const calibration = usable
        .map((c) => c.scoring_calibration)
        .find((c) => c && typeof c === 'object' && (c.top || c.mid || c.weak)) || {};

    // scoring_config travels with the rules; without it, any p0_threshold,
    // min_coverage or must_have_weight_share a compile proposed would be discarded
    // and the consensus rubric would fall back to the computed defaults. Taken from
    // the richest compile, which is the same source the surrounding prose comes from.
    const suppliedScoringConfig = isPlainObject(richest.scoring_config)
        ? richest.scoring_config
        : undefined;

    const merged = compileRubric({
        screening_summary: richest.screening_summary,
        scoring_calibration: calibration,
        ...(suppliedScoringConfig ? { scoring_config: suppliedScoringConfig } : {}),
        scoring_rubric: { baseline_checks: baseline, p0_weights: p0, red_flag_checks: redFlags },
    }, { level });

    // Assembled, not selected from one of the builds. It is built from the
    // RECONCILED rules, so the scorer is told a rule is a hard filter if and only if
    // consensus actually marked it one, and no build spends output tokens on a
    // prompt that would be thrown away.
    merged.final_evaluation_prompt = buildFinalEvaluationPrompt({
        rubric: merged,
        jdAnalysis,
        calibration,
    });

    // One report shape for every compile count, including one. The report is stored
    // and shown to a recruiter, so no field may be absent for some counts.
    const compilesRequested = Number.isFinite(Number(requested))
        ? Number(requested)
        : (Array.isArray(configs) ? configs.length : usable.length);

    // One number for "how much did the compiles agree", so a screen has something to
    // show without doing arithmetic.
    //
    // Averaging over the kept clusters only would be nearly circular: they are the
    // output of the majority quorum above, so the dropped clusters, where the real
    // disagreement concentrates, would never enter the sum. On this module's three
    // test fixtures (~41% rule-text overlap) that formula gives 92.
    //
    // So EVERY distinct cluster is scored, kept and dropped alike, on the two things
    // "agreement" means here:
    //   - Breadth: what fraction of usable compiles proposed this claim at all.
    //     A claim one lens invented (dropped) scores low here no matter how it's
    //     worded; a claim every compile proposed scores 1.
    //   - Depth: for compiles that DID propose it, how much of the actual rule
    //     TEXT they have in common (mean pairwise `jaccard` of `_tokens`).
    //     SIMILARITY_THRESHOLD is deliberately loose (0.28, see above) so that a
    //     genuinely reworded duplicate isn't split into two minority clusters —
    //     which means membership alone cannot tell "worded almost identically"
    //     from "barely over the merge threshold". Depth can.
    // A cluster with one member has no second reader to agree with, so it scores
    // 0 on depth. That is correct for a dropped idiosyncrasy, and also for the
    // single-compile case, where nothing exists to measure agreement against.
    const clusterAgreement = (c) => {
        const breadth = c.compiles.size / usable.length;
        if (c.members.length < 2) return 0;
        let pairSum = 0;
        let pairs = 0;
        for (let i = 0; i < c.members.length; i += 1) {
            for (let j = i + 1; j < c.members.length; j += 1) {
                pairSum += jaccard(c.members[i]._tokens, c.members[j]._tokens);
                pairs += 1;
            }
        }
        const depth = pairSum / pairs;
        return breadth * depth;
    };

    const agreementScore = clusters.length === 0
        ? 0
        : Math.round(
            (clusters.reduce((sum, c) => sum + clusterAgreement(c), 0) / clusters.length) * 100
        );

    return {
        config: merged,
        report: {
            compiles: usable.length,
            compilesRequested,
            // Which reading stances actually survived. A rubric reconciled from the
            // literalist and equivalence lenses is a different artifact from one
            // reconciled from literalist and risk, and "2 of 3 compiles" alone
            // cannot say which.
            //
            // Indexed by ORIGINAL build position (usableIndexes), not by a
            // positional slice(0, usable.length): a compile that compiled fine at
            // the transport layer and then got DISCARDED here by the usable filter
            // (empty/missing rubric_dsl.rules) still held its slot in `lenses`, so
            // truncating from the front reports whichever lens happened to be
            // first rather than the lens that belongs to the compile that
            // actually survived into `kept`.
            lenses: Array.isArray(lenses)
                ? usableIndexes.map((i) => lenses[i]).filter((l) => l !== undefined)
                : [],
            // A rubric reconciled from fewer compiles than were asked for is a
            // weaker artifact than one built from all of them, so the report says so.
            degraded: usable.length < compilesRequested || usable.length < 2,
            consensus: usable.length > 1,
            quorum,
            kept: kept.length,
            dropped: dropped.length,
            agreementScore,
            ruleCountsPerCompile: usable.map((c) => c.rubric_dsl.rules.length),
            hardFilterCountsPerCompile: usable.map((c) => c.rubric_dsl.rules.filter((r) => r.hard_filter).length),
            // The single highest-value artifact of paying for several compiles:
            // the requirements the model read out of the description that did not
            // survive quorum. A recruiter can decide to put one back.
            droppedClaims: dropped.map((c) => ({
                agreement: c.compiles.size / usable.length,
                type: c.exemplar.type,
                claim: claimOf(c.exemplar).slice(0, 120),
            })),
            // What the job record required and what became of it: the claims quorum
            // would have lost that were kept because nothing else checked them, and
            // whatever is STILL unchecked, which the freeze gate turns into a named
            // error. `checked: false` when there was no description or skills list.
            coverage: coverageChecked
                ? {
                    checked: true,
                    rescued,
                    uncovered: jdCoverage({ jdText, requiredSkills: skills, config: merged }).uncovered
                        .map((i) => ({ kind: i.kind, text: i.text })),
                }
                : { checked: false, rescued: [], uncovered: [] },
        },
    };
};

module.exports = { consensusRubric, meaningfulTokens, jaccard, SIMILARITY_THRESHOLD, sameRequirement, quoteOverlap };
