/**
 * Interview probes at compile time.
 *
 * Some things a hiring manager wants to ask cannot be shown by a resume at all: tradeoffs
 * made, what was tried and failed, how a disagreement was handled. Scoring them from
 * a resume is how a wrong number gets a confident line beside it. An `interview_probe`
 * (ruleScope.js) is therefore an unscored question: never briefed to the scorer, never
 * weighed, never a gate. This file produces them.
 *
 * No extra model call. The compile already makes its build calls; the ask is part of the
 * build prompt and the answer is one more field on the response, `interview_probes`. A
 * build that returns none simply yields none.
 *
 * Where they live: in rubric_dsl.rules only, as rules with no weight. Never in
 * scoring_rubric (baseline_checks / p0_weights / red_flag_checks): deterministicRules.
 * rubricForModel sends those arrays to the scorer, so a probe there would be briefed.
 * normaliseWeights and validateRubric skip them, so a probe cannot enter the 100-point
 * pool or be told off for being "two things at once".
 */

'use strict';

const { INTERVIEW_PROBE_TYPE } = require('./ruleScope');
const { scanRulesForProxies } = require('../compliance/proxyScanner');

// Enough to give an interviewer something to open with; more than this is a second
// rubric nobody reads.
const MAX_PROBES = 5;
const MAX_QUESTION_CHARS = 240;
// Two questions are the same when they share this much of their distinctive words. Low
// on purpose: the same question is reworded heavily between compiles.
const SAME_QUESTION = 0.4;

// The ask, as the static block of the build prompt (prompts/rubricBuild.js interpolates it before the job
// data, so it is part of the cached head and identical for every lens). The probe key lives in the one output
// schema and this is the rule for filling it. Tied to a JD line, in the second person,
// short, and free of the fairness list, pay and notice period, so a recruiter can read every probe aloud.
const INTERVIEW_PROBE_BRIEF = [
    'INTERVIEW PROBES (not scored). Up to 5 questions for things a resume cannot show (tradeoffs made, what was tried and dropped, a',
    'disagreement handled), each about something the description asks for, addressed to the candidate as "you", at most 25 words.',
    'Nothing personal, nothing on the FAIRNESS list, nothing about pay or notice period. An empty list when there is nothing to ask.',
].join('\n');

const STOP = new Set('about after also and are been did does for from have how into that the their them then there these they this was were what when where which who why will with would you your'.split(' '));
const tokensOf = (text) => new Set(String(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    // A crude stem, so "tried" and "try", "dropped" and "drop" meet.
    .map((w) => w.replace(/(?:ed|ing|es|s)$/, '').replace(/(.)\1$/, '$1')));
const similar = (a, b) => {
    if (a.size === 0 || b.size === 0) return false;
    const inter = [...a].filter((x) => b.has(x)).length;
    return inter / new Set([...a, ...b]).size >= SAME_QUESTION;
};

// A question about pay or notice period is not something a resume-derived probe should open with, and one on the
// fairness list must never be read aloud under the rubric's name. The prompt asks the model not to write them; this
// drops one that slipped through, with the same proxy patterns the freeze gate uses (deterministic, no model call).
const OFF_LIMITS_PROBE = /\b(?:salary|ctc|compensation|pay (?:expectation|scale)|notice period|current pay|plan(?:ning)? (?:a |to have )?(?:family|children|kids|baby)|get(?:ting)? married|pregnan\w*)\b/i;
const probeIsAllowed = (text) => !OFF_LIMITS_PROBE.test(text) && scanRulesForProxies([{ description: text }]).length === 0;

/** The questions in one compile output; anything that is not a short string is dropped. */
const probeQuestionsFrom = (data) => {
    const list = data && typeof data === 'object' ? data.interview_probes : null;
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
        const raw = typeof item === 'string' ? item : (item && typeof item === 'object' && typeof item.question === 'string' ? item.question : '');
        const text = raw.replace(/\s+/g, ' ').trim();
        if (text && probeIsAllowed(text)) out.push(text.slice(0, MAX_QUESTION_CHARS));
    }
    return out;
};

/**
 * The probes across every compile: one per distinct question, the ones more compiles
 * asked first (ties keep the order they arrived in), at most MAX_PROBES. Unscored, so
 * there is no quorum to clear - an interviewer loses nothing to a question too many.
 */
const collectProbeQuestions = (outputs) => {
    const clusters = [];
    (Array.isArray(outputs) ? outputs : []).forEach((data, compile) => {
        for (const question of probeQuestionsFrom(data)) {
            const tokens = tokensOf(question);
            const hit = clusters.find((c) => similar(c.tokens, tokens));
            if (hit) hit.compiles.add(compile);
            else clusters.push({ question, tokens, compiles: new Set([compile]), order: clusters.length });
        }
    });
    return clusters
        .sort((a, b) => b.compiles.size - a.compiles.size || a.order - b.order)
        .slice(0, MAX_PROBES)
        .map((c) => c.question);
};

const slugOf = (question) => String(question).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 4).join('-') || 'probe';

/** The rules for these questions: no weight, no gate, and nothing to read. */
const probeRulesFor = (questions) => (Array.isArray(questions) ? questions : []).map((question, i) => ({
    rule_id: `IP${i + 1}-${slugOf(question)}`,
    type: INTERVIEW_PROBE_TYPE,
    label: 'Interview probe',
    description: String(question),
    weight: null,
    hard_filter: false,
    status: 'active',
    evaluator: 'llm',
    source: 'model',
}));

/**
 * Add the probes to a compiled config's rubric_dsl.rules. Idempotent: a question already
 * present (same words) is not added again, so recompiling or re-attaching is a no-op.
 * Returns the rules that were added.
 */
const attachInterviewProbes = (config, questions) => {
    const rules = config && config.rubric_dsl && Array.isArray(config.rubric_dsl.rules) ? config.rubric_dsl.rules : null;
    if (!rules) return [];
    const present = rules.filter((r) => r && r.type === INTERVIEW_PROBE_TYPE).map((r) => tokensOf(r.description));
    const fresh = (Array.isArray(questions) ? questions : []).filter((q) => !present.some((t) => similar(t, tokensOf(q))));
    const taken = new Set(rules.map((r) => r && r.rule_id));
    const added = probeRulesFor(fresh);
    // Numbered after the probes already there, so an id never repeats.
    let n = present.length;
    for (const rule of added) {
        n += 1;
        rule.rule_id = rule.rule_id.replace(/^IP\d+-/, `IP${n}-`);
        while (taken.has(rule.rule_id)) rule.rule_id += '-2';
        taken.add(rule.rule_id);
    }
    rules.push(...added);
    return added;
};

module.exports = {
    INTERVIEW_PROBE_BRIEF, MAX_PROBES, probeQuestionsFrom, collectProbeQuestions, probeRulesFor, attachInterviewProbes,
};
