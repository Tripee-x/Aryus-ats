'use strict';

/**
 * Text and helpers the two rubric-compile prompts share (rubricBuild.js, rubricSynthesize.js).
 *
 * The build prompt and the feedback-synthesis prompt both write rules a recruiter reads and a scorer
 * applies, so both owe the same fairness rules and the same field list. With separate copies, a rule the
 * build would have refused could come back through a recruiter's feedback.
 * One constant, two callers, and a test that reads both rendered prompts.
 */

// Protected attributes and their proxies. Kept in step with services/compliance/proxyScanner.js, which is
// the deterministic backstop: this text asks the model not to write these rules, the scanner blocks a
// freeze that contains one anyway. India-specific proxies are named because the scanner's list of them is
// a pattern list, not an understanding.
const FAIRNESS = `FAIRNESS. No check, partial/fails text, red flag or probe may use or infer: age (or a birth or graduation year as its proxy), gender, marital or family status, pregnancy, religion, caste, community, region or nationality of origin, native language (a language the work is conducted in is allowed), disability, health, appearance, or name; employer or institution prestige, brand or type ("tier-1", "IIT", "product company", "not from services or consulting firms"); or a career or education gap as a reason on its own.`;

// The resume sections a rule may read. A rule that names anything else can never be evaluated (the scorer has
// no such field). `name` is deliberately absent: no rule may legitimately read a name (FAIRNESS), and code adds
// it to the scorer's payload on its own (rubricCompiler derives required_resume_fields).
const RESUME_FIELDS = `  work_experience (each role: company, role, start_date, end_date, type, description, duration_months)
  total_experience_years (number, computed from role dates)
  education (degree, institution, year, start_year, end_year)
  skills (list of strings)
  projects, certifications (only when the description asks for them)
  career_gaps_months, education_gap_months, education_to_career_gap_months (computed)`;

// The fence the build and synthesis prompts put around the job description. A pasted description that
// contains the closing literal would end the fence and turn everything after it into "instructions"; the
// literals are replaced in the PROMPT copy only. Quotes are still traced against the raw description
// (knockouts.disableUntraceable), and a description that really contained the literal would lose a quote
// that spans it, a price worth paying for a prompt nobody can break out of.
const FENCE_LITERALS = /<<<\s*JOB_DESCRIPTION|JOB_DESCRIPTION\s*>>>/gi;
const neutraliseFence = (text) => String(text === null || text === undefined ? '' : text).replace(FENCE_LITERALS, '[fence]');

// What the build prompt is told of the JD analysis. The whole analysis is 1,649 estimated tokens on the recorded job;
// the build prompt names seven of its keys and never mentions gap_questions (417, and the recruiter's answers to them
// arrive separately: an unanswered one only invites the model to guess), vague_requirements, jd_quality_score,
// inferred_not_explicit or conflicting_requirements. The full analysis still goes to consensus and to the scorer's
// instruction (screeningPipeline); this is a projection for one prompt, not a change to the stored analysis.
const BUILD_ANALYSIS_KEYS = Object.freeze(['role', 'one_liner', 'role_type', 'role_context', 'baseline_signals', 'p0_signals', 'red_flags']);
const analysisForBuild = (analysis) => {
    const source = analysis && typeof analysis === 'object' && !Array.isArray(analysis) ? analysis : {};
    return Object.fromEntries(BUILD_ANALYSIS_KEYS.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
};

/**
 * The rubric as the synthesis prompt is shown it: ONE projection, not the stored DSL, which holds the same rules twice
 * (rubric_dsl.rules and scoring_rubric) plus a final_evaluation_prompt.
 * This is each ACTIVE rule once, with exactly the keys the model returns and must keep byte-identical (rule_id, label, check or signal,
 * jd_quote, origin, resume_field, reject_if_missing, weight, predicate, score_penalty), plus the calibration anchors. A disabled rule is
 * out of play and an interview probe is not the model's to touch (the caller re-attaches the probes), so neither is sent.
 *
 * `origin` says where a rule's authority comes from: "jd" (a quote of the description), "recruiter" (a parameter or feedback) or
 * "job" (the job record: its minimum experience or a required skill). The synthesis output carries it back, and knockouts.js does not
 * ask a recruiter or job-record rule for a JD quote.
 */
const originOf = (rule) => {
    const from = rule.provenance && rule.provenance.created_from;
    if (rule.origin === 'recruiter' || from === 'recruiter') return 'recruiter';
    if (rule.origin === 'job' || from === 'job_fields' || from === 'job_required_skills' || (rule.provenance && rule.provenance.threshold_from === 'job_fields' && !rule.jd_quote)) return 'job';
    return 'jd';
};
const fieldsOfRule = (rule) => (Array.isArray(rule.field_targets) && rule.field_targets.length > 0 ? rule.field_targets : rule.field_target);
const rubricForSynthesis = (config) => {
    if (!config || typeof config !== 'object') return null;
    const calibration = config.scoring_calibration || null;
    const rules = config.rubric_dsl && Array.isArray(config.rubric_dsl.rules) ? config.rubric_dsl.rules : null;
    // A raw config (no compiled DSL): its own scoring_rubric is all there is.
    if (!rules) return { scoring_calibration: calibration, scoring_rubric: config.scoring_rubric || {} };
    const live = rules.filter((r) => r && typeof r === 'object' && r.status !== 'disabled' && r.type !== 'interview_probe');
    const base = (r) => ({ rule_id: r.rule_id, label: r.label, jd_quote: r.jd_quote, origin: originOf(r), resume_field: fieldsOfRule(r), predicate: r.predicate || null });
    return {
        scoring_calibration: calibration,
        scoring_rubric: {
            baseline_checks: live.filter((r) => r.type === 'baseline').map((r) => ({
                rule_id: r.rule_id, label: r.label, check: r.description, jd_quote: r.jd_quote, origin: originOf(r), resume_field: fieldsOfRule(r),
                reject_if_missing: Boolean(r.hard_filter), weight: r.weight === undefined ? null : r.weight, predicate: r.predicate || null,
            })),
            p0_weights: live.filter((r) => r.type === 'p0').map((r) => ({ ...base(r), signal: r.description, weight: r.weight === undefined ? null : r.weight })),
            red_flag_checks: live.filter((r) => r.type === 'red_flag').map((r) => ({
                rule_id: r.rule_id, label: r.label, check: r.description, resume_field: fieldsOfRule(r), score_penalty: r.score_penalty || 0,
            })),
        },
    };
};

module.exports = { FAIRNESS, RESUME_FIELDS, neutraliseFence, FENCE_LITERALS, analysisForBuild, BUILD_ANALYSIS_KEYS, rubricForSynthesis };
