'use strict';
// Knockouts decide candidacies without a person, so they come from the structured
// job fields a recruiter typed, as arithmetic, never from a model's reading of the
// JD. A model's reading is not stable (1/0/1 knockouts across three compiles of one
// JD) and can invent a condition ("product company, not services firms").
//
// THE KNOCKOUT DECISION LIVES TWICE (rubricOverlay.js has the full story).
// rubric_dsl.rules[].hard_filter is what the freeze screen counts and what the
// rule rows are written from; scoring_rubric.baseline_checks[].reject_if_missing
// is what hardFilterRules reads when it scores a candidate. Every change below is
// made to both copies, or the scorer keeps enforcing a knockout the recruiter
// was told is gone and never enforces the one taken from the job.
const { tracesToJd } = require('./jdQuote');
const { normalizeScoredWeights, buildScoringConfig, CLAIM_END_RE } = require('./rubricCompiler');
const { isScoredRule, isYearsFloorRule } = require('./ruleScope');
const { yearsRuleText, yearsRuleLabel } = require('./rubricRuleLint');
const { parseRequiredSkills, textNamesSkill } = require('./jdCoverage');

const asArray = (v) => (Array.isArray(v) ? v : []);

// The second copy of a rule, by id: baseline and P0 items of scoring_rubric.
const checkOf = (config, ruleId) => {
    const rubric = (config && config.scoring_rubric) || {};
    return [...asArray(rubric.baseline_checks), ...asArray(rubric.p0_weights)]
        .find((item) => item && item.rule_id === ruleId) || null;
};

// A rule whose authority is not a JD quote: the job's own fields (a typed minimum experience), the job record's required skills
// (a skill the description never wrote), or the recruiter (a rule that came from a parameter or feedback
// says so with origin "recruiter" and has no JD line to cite).
const fromJobFields = (r) => Boolean(r && (
    (r.provenance && (r.provenance.created_from === 'job_fields' || r.provenance.threshold_from === 'job_fields'
        || r.provenance.created_from === 'job_required_skills' || r.provenance.created_from === 'recruiter'))
    || r.origin === 'recruiter'
));

const isYearsKnockout = (r) => r && r.hard_filter && r.evaluator === 'deterministic'
    && r.predicate && r.predicate.type === 'min_years';

function applyStructuredKnockouts(config, jobFacts = {}) {
    const rules = config.rubric_dsl.rules;
    const demoted = [];
    const added = [];
    const min = Number(jobFacts.minExperience);
    const hasMin = Number.isFinite(min) && min > 0;
    for (const r of rules) {
        if (!r || !r.hard_filter) continue;
        const check = checkOf(config, r.rule_id);
        if (isYearsKnockout(r)) {
            if (hasMin) {
                // The floor the compile itself wrote, kept for the report: the job's field replaces it just below, and
                // ensureOneYearsRule tells the recruiter when the two disagree.
                const written = Number(r.predicate.value ?? r.predicate.n ?? r.predicate.min);
                r.predicate = { ...r.predicate, value: min };
                // The threshold is the job's now, so the rule answers to the job
                // field, not to a JD citation (disableUntraceable skips it).
                r.provenance = { ...(r.provenance || {}), threshold_from: 'job_fields' };
                if (Number.isFinite(written) && r.provenance.model_floor === undefined) r.provenance.model_floor = written;
                if (check) check.predicate = { ...(check.predicate || r.predicate), value: min };
            }
            continue;
        }
        r.hard_filter = false;
        r.demoted_from_hard_filter = true;
        // Lands at the weight its compiles proposed (compileRubric keeps it beside the gate's null weight), not at the pool
        // average: the build prompt asks for a weight on every check, mandatory ones included.
        if (!(Number(r.weight) > 0) && Number(r.proposed_weight) > 0) r.weight = Number(r.proposed_weight);
        if (check) check.reject_if_missing = false;
        demoted.push(r.rule_id);
    }
    if (hasMin && !rules.some(isYearsKnockout)) {
        const id = `HF-MIN-YEARS-${min}`;
        const label = `${min}+ years of experience`;
        const description = `total_experience_years >= ${min} (from the job's minimum experience field)`;
        const predicate = { type: 'min_years', field: 'total_experience_years', value: min };
        const provenance = { created_from: 'job_fields' };
        rules.push({ rule_id: id, type: 'baseline', status: 'active', hard_filter: true, weight: null, label,
            description, field_target: 'total_experience_years',
            field_targets: ['total_experience_years', 'work_experience'], evaluator: 'deterministic',
            predicate, provenance });
        if (config.scoring_rubric) {
            config.scoring_rubric.baseline_checks = [...asArray(config.scoring_rubric.baseline_checks), {
                rule_id: id, check: description, label, resume_field: ['total_experience_years', 'work_experience'],
                predicate: { ...predicate }, reject_if_missing: true, status: 'active', source: 'job_fields', provenance,
            }];
        }
        added.push(id);
    }
    // A demoted knockout is an ordinary graded must-have now, and takes the place
    // in the pools compile gives every other one: a share of must_have_weight_share,
    // with the P0 rules rescaled into the rest of the 100.
    if (demoted.length) normalizeScoredWeights(rules, config.scoring_config || buildScoringConfig());
    return { demoted, added };
}

// ── ONE YEARS RULE ──────────────────────────────────────────────────────────────────────────────────────────
//
// Compiles can write years several times: a scored `range 7-10` welded to "hands-on backend", say, beside the job-field gate
// with weight null. A recruiter would then read two years rules, and a miss would withhold marks only if the model happened to
// write the scored one, because a knockout with no weight is not in the scored pool.
//
// After consensus and after applyStructuredKnockouts, every active rule that is a numeric years predicate on
// total_experience_years (a model-written min_years or range, the job-field gate, a promoted prose claim) is MERGED into one:
//
//   min_years, value = the job's minimum when it has one (else the compile's own floor; a band is just its floor: above the top
//   is Met), a hard requirement (so "Requirement not met" is still raised), and a REAL WEIGHT (the median of what its
//   compiles proposed, else the must-have average) so a miss costs only this rule's own marks (ruleScope.isScoredRule counts it).
//   How much of them: the size of the shortfall decides (yearsGap.js), all of them only beyond 4 years short.
//
// The others are disabled with a reason, not deleted, so the audit still shows what the compiles wrote. A rule with no floor
// (an "at most N years" limit, which screens on age) or a floor of zero is disabled and never a requirement. The qualifier a
// compile welded to its years ("hands-on backend roles") was split off at compile time (rubricRuleLint) and is untouched: the
// KIND of experience is its own prose check.

const YEARS_FIELD = 'total_experience_years';
const isYearsPredicateRule = (r) => Boolean(r) && r.status !== 'disabled' && (r.type === 'baseline' || r.type === 'p0')
    && Boolean(r.predicate) && (r.predicate.type === 'min_years' || r.predicate.type === 'range')
    && String(r.predicate.field || YEARS_FIELD) === YEARS_FIELD;

const floorOf = (predicate) => {
    const p = predicate || {};
    const n = p.type === 'min_years' ? Number(p.value ?? p.n ?? p.min) : (p.min === undefined || p.min === null ? NaN : Number(p.min));
    return Number.isFinite(n) ? n : null;
};

// What THIS compile wrote, before the job field replaced it (see applyStructuredKnockouts).
const writtenFloorOf = (r) => {
    const recorded = Number(r && r.provenance && r.provenance.model_floor);
    if (Number.isFinite(recorded)) return recorded;
    return fromJobFields(r) ? null : floorOf(r.predicate);
};

const median = (values) => {
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round2 = (n) => Math.round(n * 100) / 100;

// What the years rule weighs when no compile proposed a weight: what one more must-have weighs. With other scored must-haves it
// is their average (neither free nor dominant). With none it is a LONE must-have: the weight that gives it a share of the 100 against
// the P0 pool, the pool split's must_have_weight_share but never more than LONE_YEARS_MAX_SHARE.
// Either way the final weight pass rescales everything to 100.
const DEFAULT_MUST_HAVE_SHARE = 30;
// A LONE years rule never holds more than this share of the score: years are one coarse proxy, and the qualitative P0
// rules should carry the score, not a head count of years. For comparison, a compiled years rule beside other must-haves
// weighs 3-5. A recruiter who configures a smaller must_have_weight_share still gets the smaller figure.
const LONE_YEARS_MAX_SHARE = 10;
const mustHaveAverage = (config, exclude) => {
    const rules = config.rubric_dsl.rules;
    const others = rules.filter((r) => !exclude.has(r) && r.type === 'baseline' && isScoredRule(r)).map((r) => Number(r.weight));
    if (others.length) return others.reduce((a, b) => a + b, 0) / others.length;
    const share = Number(config.scoring_config && config.scoring_config.must_have_weight_share);
    const configured = Number.isFinite(share) && share > 0 && share < 100 ? share : DEFAULT_MUST_HAVE_SHARE;
    const mustHaveShare = Math.min(configured, LONE_YEARS_MAX_SHARE);
    const p0Total = rules.filter((r) => !exclude.has(r) && r.type === 'p0' && isScoredRule(r)).reduce((a, r) => a + Number(r.weight), 0);
    return p0Total > 0 ? (p0Total * mustHaveShare) / (100 - mustHaveShare) : mustHaveShare;
};

function ensureOneYearsRule(config, jobFacts = {}) {
    const rules = config.rubric_dsl.rules;
    const out = { kept: null, floor: null, jdFloor: null, source: null, mismatch: false, merged: [], dropped: [], created: null };
    const group = rules.filter(isYearsPredicateRule);
    if (group.length === 0) return out;

    const min = Number(jobFacts.minExperience);
    const hasMin = Number.isFinite(min) && min > 0;
    const usable = group.filter((r) => floorOf(r.predicate) !== null && floorOf(r.predicate) > 0);
    const baseline = usable.filter((r) => r.type === 'baseline');
    let keeper = baseline.find(isYearsKnockout) || baseline[0] || null;

    // The JD's own figure: the first floor a compile wrote (the keeper's before any other), never the job field's copy.
    const written = [keeper, ...group].filter(Boolean).map(writtenFloorOf).find((n) => Number.isFinite(n) && n > 0);
    out.jdFloor = written === undefined ? null : written;
    const floor = hasMin ? min : (usable.length ? floorOf((keeper || usable[0]).predicate) : null);
    out.floor = floor;
    out.source = floor === null ? null : (hasMin ? 'job_fields' : 'jd');
    out.mismatch = hasMin && out.jdFloor !== null && out.jdFloor !== min;

    const disable = (r, reason) => {
        r.status = 'disabled';
        r.hard_filter = false;
        r.disabled_reason = reason;
        if (keeper) r.merged_into = keeper.rule_id;
        const copy = checkOf(config, r.rule_id);
        if (copy) { copy.status = 'disabled'; copy.reject_if_missing = false; }
    };
    const dropReason = (r) => (floorOf(r.predicate) === null
        ? 'An upper limit on years is not a requirement (it would screen on age).'
        : 'A years minimum of zero asks for nothing.');

    if (floor === null) {
        for (const r of group) { disable(r, dropReason(r)); out.dropped.push(r.rule_id); }
        return out;
    }

    // Already one, weighted, mandatory, on the right value: nothing to do (and a second pass must not move a weight).
    if (group.length === 1 && keeper === group[0] && isYearsFloorRule(keeper) && keeper.hard_filter
        && Number(keeper.weight) > 0 && floorOf(keeper.predicate) === floor) {
        out.kept = keeper.rule_id;
        return out;
    }

    const proposed = group.flatMap((r) => [Number(r.weight), Number(r.proposed_weight)]).filter((n) => Number.isFinite(n) && n > 0);
    const weight = round2(proposed.length ? median(proposed) : mustHaveAverage(config, new Set(group)));

    if (!keeper) {
        // Only a p0 signal or nothing usable carried the years: the one rule is the job-field rule, in the baseline pool.
        const id = `HF-MIN-YEARS-${floor}`;
        const predicate = { type: 'min_years', field: YEARS_FIELD, value: floor };
        keeper = {
            rule_id: id, type: 'baseline', status: 'active', hard_filter: true, weight, evaluator: 'deterministic', predicate,
            field_target: YEARS_FIELD, field_targets: [YEARS_FIELD, 'work_experience'], source: 'job_fields',
            provenance: { created_from: hasMin ? 'job_fields' : 'compile' },
        };
        rules.push(keeper);
        if (config.scoring_rubric) {
            config.scoring_rubric.baseline_checks = [...asArray(config.scoring_rubric.baseline_checks), {
                rule_id: id, check: '', label: '', resume_field: [YEARS_FIELD, 'work_experience'], predicate: { ...predicate },
                reject_if_missing: true, status: 'active', source: 'job_fields', provenance: keeper.provenance, weight,
            }];
        }
        out.created = id;
    }

    keeper.predicate = { type: 'min_years', field: YEARS_FIELD, value: floor };
    keeper.evaluator = 'deterministic';
    keeper.predicate_error = undefined;
    keeper.hard_filter = true;
    keeper.weight = weight;
    keeper.proposed_weight = undefined;
    keeper.description = yearsRuleText(keeper);
    keeper.label = yearsRuleLabel(keeper);
    const targets = [YEARS_FIELD, ...asArray(keeper.field_targets).filter((f) => f && f !== YEARS_FIELD)];
    if (!targets.includes('work_experience')) targets.push('work_experience');
    keeper.field_targets = targets;
    keeper.field_target = YEARS_FIELD;
    keeper.provenance = { ...(keeper.provenance || {}), ...(hasMin ? { threshold_from: 'job_fields' } : {}) };
    if (Number.isFinite(out.jdFloor) && keeper.provenance.model_floor === undefined && hasMin) keeper.provenance.model_floor = out.jdFloor;

    const copy = checkOf(config, keeper.rule_id);
    if (copy) {
        copy.check = keeper.description;
        copy.label = keeper.label;
        copy.predicate = { ...keeper.predicate };
        copy.reject_if_missing = true;
        copy.weight = weight;
        copy.status = 'active';
        copy.resume_field = [...targets];
    }
    if (Array.isArray(config.required_resume_fields) && !config.required_resume_fields.includes(YEARS_FIELD)) {
        config.required_resume_fields.push(YEARS_FIELD);
    }

    for (const r of group) {
        if (r === keeper) continue;
        const unusableRule = !usable.includes(r);
        disable(r, unusableRule ? dropReason(r) : 'Merged into the one years rule');
        (unusableRule ? out.dropped : out.merged).push(r.rule_id);
    }
    out.kept = keeper.rule_id;
    return out;
}

// Whole-token containment on the same fold the evidence gate uses, plus the
// typography an honest quote may differ in (jdQuote.js). Not verifyQuote itself:
// that answers "could this resume quote be checked", so it passes anything under
// three words and anything against an empty source. A JD citation is a claim
// about the JD however short it is ("services firms"), so it has to be there.
//
// The scored weight each disabled rule held is recorded on it, as a share of the
// scored weight before any was disabled. validateRubric reads those shares: a
// compile that lost most of its weight this way is blocked, not frozen,
// and a share survives the renormalisation that follows, where a weight does not.
const scoredWeightOf = (r) => (r && r.status !== 'disabled' && isScoredRule(r) ? Number(r.weight) : 0);

// A rule with no traceable quote that NAMES a required skill of the job record which the description never writes. The build
// prompt tells the model to give such a skill jd_quote "" (the description has no span for it); the rule is the only thing
// that checks a skill the recruiter listed, so it stays, marked as coming from the job record.
const namesUnwrittenRequiredSkill = (r, jdText, skills) => {
    if (skills.length === 0) return false;
    const claim = String(r.description || '').split(CLAIM_END_RE)[0];
    const listed = r.predicate && Array.isArray(r.predicate.any_of) ? r.predicate.any_of.join(' ') : '';
    const text = `${r.label || ''} ${claim} ${listed} ${(r.predicate && (r.predicate.skill || r.predicate.evidence)) || ''}`;
    return skills.some((skill) => !textNamesSkill(jdText, skill) && textNamesSkill(text, skill));
};

function disableUntraceable(config, jdText, { requiredSkills = [] } = {}) {
    const disabled = [];
    const rules = config.rubric_dsl.rules;
    const skills = parseRequiredSkills(requiredSkills);
    const scoredBefore = rules.reduce((sum, r) => sum + scoredWeightOf(r), 0);
    for (const r of rules) {
        if (!r || r.type === 'red_flag' || r.status === 'disabled' || fromJobFields(r)) continue;
        const q = String(r.jd_quote || '').trim();
        if (q && tracesToJd(q, jdText)) continue;
        if (namesUnwrittenRequiredSkill(r, jdText, skills)) {
            r.provenance = { ...(r.provenance || {}), created_from: 'job_required_skills' };
            const kept = checkOf(config, r.rule_id);
            if (kept) kept.provenance = r.provenance;
            continue;
        }
        const share = scoredBefore > 0 ? scoredWeightOf(r) / scoredBefore : 0;
        r.status = 'disabled';
        r.disabled_reason = q ? 'Its JD quote is not in the job description.' : 'No JD line was cited for this rule.';
        r.untraceable = true;
        r.untraceable_weight_share = Math.round(share * 10000) / 10000;
        const check = checkOf(config, r.rule_id);
        if (check) check.status = 'disabled';
        disabled.push(r.rule_id);
    }
    return { disabled };
}

module.exports = { applyStructuredKnockouts, ensureOneYearsRule, disableUntraceable };
