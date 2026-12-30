/**
 * The JD analysis as the pipeline keeps it.
 *
 * The model's answer feeds the resume lens, the rubric build and the rubric screen, so its types, counts and
 * enums are checked before it is stored as `jdAnalysisJson`. Its red flags are checked too, because a model
 * writes judgements the rest of the system forbids: employer type ("entire backend experience is at
 * consultancies", a proxy proxyScanner.js and rubricBuild.js both refuse), career gaps and "overqualification"
 * (proxies for caregiving, illness, parental leave and age), motive guesses. A red flag reaches a recruiter only
 * when a resume line can be quoted for it; an absence or a guess about character can never be evidenced.
 * The prompt says so, and this is the deterministic backstop for the model that ignores the prompt.
 *
 * Pure, never throws, never mutates its input. Anything that is not an object is returned as it came, so a
 * garbage answer fails downstream.
 *
 * @returns {{analysis: any, dropped: Array<{field: string, reason: string, text?: string}>}} `dropped` says what
 *          was removed and why; the compile turns it into an advisory warning so nothing is lost silently.
 */

'use strict';

const RED_FLAG_RISK_TYPES = Object.freeze(['tenure_pattern', 'seniority_mismatch', 'skills_unsupported', 'domain_mismatch', 'academic_only']);
const ORG_STAGES = Object.freeze(['pre-seed', 'seed', 'series-a-b', 'series-c-plus', 'enterprise', 'unknown']);
const GAP_IMPACTS = Object.freeze(['baseline', 'p0', 'red_flag']);

// p0_signals 4: the prompt asks for 3 to 4. Four ideas of what a strong hire shows is plenty; a fifth is paid out of the same 100 and tends to restate another.
const CAPS = Object.freeze({ baseline_signals: 8, p0_signals: 4, red_flags: 5, gap_questions: 4 });

// Judgements about the person that are never a resume pattern: employer type or brand, career gaps, age,
// family, style. Word-bounded and specific on purpose: "a gap between the listed skills and the work" is a real
// skills pattern and must survive, "a gap between roles" must not.
const FAIRNESS_FLAG = new RegExp(
    '\\b(?:'
    + 'career gaps?|employment gaps?|(?:long |large |unexplained )?gaps? (?:between|in) (?:roles|jobs|employment|positions|work)'
    + '|over-?qualif\\w*|under-?qualif\\w*'
    + '|consultanc\\w*|staff[- ]augmentation|services?[- ](?:based )?(?:compan\\w*|firms?)|product[- ](?:based )?compan\\w*|outsourc\\w*'
    + '|age|maternity|paternity|parental leave|pregnan\\w*'
    + '|passive|writing style'
    + ')\\b',
    'i',
);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean) : []);
const lower = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

const qualityScoreOf = (v) => {
    if (typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '')) return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : null;
};

const roleContextOf = (rc) => {
    const c = isPlainObject(rc) ? rc : {};
    const stage = lower(c.org_stage);
    return {
        ...c,
        seniority_level: lower(c.seniority_level),
        archetype: lower(c.archetype),
        people_management: c.people_management === true || lower(c.people_management) === 'true',
        org_stage: ORG_STAGES.includes(stage) ? stage : 'unknown',
        domain_constraints: typeof c.domain_constraints === 'string' ? c.domain_constraints.trim() : '',
    };
};

const normaliseJdAnalysis = (raw) => {
    if (!isPlainObject(raw)) return { analysis: raw, dropped: [] };
    const dropped = [];

    // Overflow is dropped in order, and said so: the first entries are the ones the model ranked highest.
    const capped = (field, list) => {
        if (list.length > CAPS[field]) {
            for (const item of list.slice(CAPS[field])) {
                dropped.push({ field, text: typeof item === 'string' ? item : item.flag, reason: `more than ${CAPS[field]} entries` });
            }
        }
        return list.slice(0, CAPS[field]);
    };

    const redFlags = [];
    for (const entry of Array.isArray(raw.red_flags) ? raw.red_flags : []) {
        const flag = isPlainObject(entry) && typeof entry.flag === 'string' ? entry.flag.trim() : '';
        const type = isPlainObject(entry) ? lower(entry.risk_type) : '';
        if (!flag) { dropped.push({ field: 'red_flags', reason: 'it named no pattern' }); continue; }
        if (!RED_FLAG_RISK_TYPES.includes(type)) { dropped.push({ field: 'red_flags', text: flag, reason: `its type "${type || 'none'}" is not a resume pattern (gaps and overqualification are not flags)` }); continue; }
        if (FAIRNESS_FLAG.test(flag)) { dropped.push({ field: 'red_flags', text: flag, reason: 'it judged employer type, a career gap, age, family or writing style' }); continue; }
        redFlags.push({ flag, risk_type: type });
    }

    const gapQuestions = [];
    for (const entry of Array.isArray(raw.gap_questions) ? raw.gap_questions : []) {
        if (!isPlainObject(entry) || typeof entry.question !== 'string' || !entry.question.trim()) continue;
        const q = { ...entry, question: entry.question.trim() };
        if (!GAP_IMPACTS.includes(lower(entry.impacts))) delete q.impacts; else q.impacts = lower(entry.impacts);
        if (!Array.isArray(q.options)) delete q.options; else q.options = strings(q.options);
        gapQuestions.push(q);
    }

    const analysis = {
        ...raw,
        baseline_signals: capped('baseline_signals', strings(raw.baseline_signals)),
        p0_signals: capped('p0_signals', strings(raw.p0_signals)),
        red_flags: capped('red_flags', redFlags),
        vague_requirements: strings(raw.vague_requirements),
        conflicting_requirements: strings(raw.conflicting_requirements),
        gap_questions: gapQuestions.slice(0, CAPS.gap_questions),
        role_context: roleContextOf(raw.role_context),
        jd_quality_score: qualityScoreOf(raw.jd_quality_score),
    };
    return { analysis, dropped };
};

/** One advisory sentence for the compile's warnings, or null when nothing was dropped. */
const dropWarning = (dropped) => {
    const flags = (Array.isArray(dropped) ? dropped : []).filter((d) => d && d.field === 'red_flags');
    if (flags.length === 0) return null;
    const reasons = [...new Set(flags.map((d) => d.reason).filter(Boolean))];
    const count = flags.length;
    return `${count} red flag${count === 1 ? '' : 's'} from the JD analysis ${count === 1 ? 'was' : 'were'} dropped: ${reasons.join('; ')}.`;
};

module.exports = { normaliseJdAnalysis, dropWarning, RED_FLAG_RISK_TYPES, ORG_STAGES };
