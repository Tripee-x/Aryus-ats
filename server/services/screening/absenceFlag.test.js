// A risk check phrased as an absence must not fire at scoring time on absence alone, because the failed rules already
// charge the same fact. These are compiled rule texts, plus other shapes the compiler writes for the same idea.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isAbsenceFlag, ABSENCE_DROP_REASON } = require('./absenceFlag');

const rf = (description, over = {}) => ({ rule_id: 'RF9', type: 'red_flag', description, ...over });

// The risk checks of a compiled Full Stack Engineer rubric.
const FULL_STACK = {
    RF1: 'Every role lists the same scope — feature work on an existing codebase — with no evidence of architectural ownership or increasing responsibility across the career.',
    RF2: 'The skills section lists NodeJS, Django, PostgreSQL, Webpack or distributed systems while no role or project description shows work in those technologies.',
    RF3: 'Titles and dates suggest senior-level seniority while the described work is limited to bug fixes, small UI changes or ticket execution.',
    RF4: 'The entire engineering history is academic research, coursework or personal projects with no full-time professional engineering role.',
    RF5: 'All experience is in low-traffic internal tools or prototypes with no exposure to high-scale web applications or production deployment.',
};

test('"only academic work" and "no production exposure" checks are absence flags', () => {
    assert.equal(isAbsenceFlag(rf(FULL_STACK.RF4, { rule_id: 'RF4' })), true);
    assert.equal(isAbsenceFlag(rf(FULL_STACK.RF5, { rule_id: 'RF5' })), true);
});

test('checks with a positive pattern to quote are not absence flags', () => {
    for (const id of ['RF1', 'RF2', 'RF3']) {
        assert.equal(isAbsenceFlag(rf(FULL_STACK[id], { rule_id: id })), false, id);
    }
});

test('a skills-list-against-roles check is a positive claim with a quotable half and keeps firing', () => {
    for (const text of [
        'skills lists Kafka, Kubernetes, Cassandra, and Redis but no work_experience or projects description connects any of them to a specific system, problem, or outcome.',
        'SQL appears in skills but no work_experience description shows window functions, CTEs, or warehouse-scale querying.',
        'skills lists Node.js, TypeScript, PostgreSQL, and AWS, but every work_experience and projects entry describing them is a personal project, bootcamp capstone, or college assignment with no employer, no users, and no production context.',
    ]) {
        assert.equal(isAbsenceFlag(rf(text)), false, text);
    }
});

test('a "No role ... production operations" check is an absence; the other checks of the same rubric are not', () => {
    assert.equal(isAbsenceFlag(rf('No role in work_experience mentions production operations — on-call, incident response, or debugging live systems — despite the candidate claiming senior backend experience.')), true);
    assert.equal(isAbsenceFlag(rf('work_experience shows 7+ years of experience but every role describes the same scope — building CRUD APIs or maintaining existing services — with no evidence of increasing system complexity or architectural ownership over time.')), false);
    // A proxy (employer type) is not an absence: a quote of the employer line is positive evidence, and the proxy scanner owns it.
    assert.equal(isAbsenceFlag(rf('Every backend role in work_experience is at a consultancy or staff-augmentation firm where the candidate was placed on client teams, with no role showing direct ownership of architecture or production outcomes.')), false);
    assert.equal(isAbsenceFlag(rf('work_experience shows four or more roles each lasting 12-18 months or less, with no promotions and no deepening scope across them.')), false);
});

test('other compiled wordings of the same absence are recognised', () => {
    for (const text of [
        'The candidate has no professional engineering experience, only coursework.',
        'All backend experience is academic, bootcamp, or personal-project based, with no professional role where production services were the job.',
        'All analytics experience comes from internships, coursework, Kaggle projects or a bootcamp capstone, with no full-time analyst role at a company.',
        'Does not mention any production deployment anywhere in the resume.',
        'Lacks any commercial engineering role.',
        'All data-infrastructure experience is academic, research or open-source contribution with no production on-call or operational accountability.',
        'Without any exposure to high-scale systems.',
    ]) {
        assert.equal(isAbsenceFlag(rf(text)), true, text);
    }
});

test('a check with a positive pattern to quote is not an absence', () => {
    for (const text of [
        'A project is described as substantial but the linked GitHub shows a single commit, a forked tutorial repo, or no README and no commit history — the claim does not match the artifact.',
        'work_experience shows multiple roles of 6-10 months each across different companies with no explanation.',
        'Titled as SDE-2 or mid-level but work_experience shows only feature implementation under close direction, with no schema design, no on-call, and no production ownership.',
        'Primary experience is frontend, mobile, manual QA, or support, with backend listed only as a secondary skill.',
        'work_experience uses passive contribution language (\'worked on\', \'contributed to\') with no owned outcomes.',
    ]) {
        assert.equal(isAbsenceFlag(rf(text)), false, text);
    }
});

test('only a rubric risk check can be an absence flag: a code-derived flag never is', () => {
    const years = 'The computed experience is below the 4 years required, with no role dates that reach it.';
    assert.equal(isAbsenceFlag({ rule_id: 'RF-YEARS-GAP', type: 'red_flag', source: 'code', description: 'no full-time professional experience of 4 years' }), false);
    assert.equal(isAbsenceFlag({ rule_id: 'RF-YEARS-GAP', type: 'red_flag', derived: true, description: years }), false);
    assert.equal(isAbsenceFlag({ rule_id: 'YR', type: 'red_flag', evaluator: 'deterministic', predicate: { type: 'min_years' }, description: 'no full-time professional role' }), false);
    // a scored rule phrased the same way is not a risk check at all
    assert.equal(isAbsenceFlag({ rule_id: 'R2', type: 'baseline', description: 'no full-time professional engineering role' }), false);
});

test('the check text may sit in `check`, `description` or `label`; junk never throws', () => {
    assert.equal(isAbsenceFlag({ type: 'red_flag', check: FULL_STACK.RF4 }), true);
    assert.equal(isAbsenceFlag({ type: 'red_flag', label: FULL_STACK.RF5 }), true);
    for (const junk of [null, undefined, 3, 'x', [], {}, { type: 'red_flag' }, { type: 'red_flag', description: 42 }]) {
        assert.equal(isAbsenceFlag(junk), false);
    }
});

test('the drop reason is the plain word', () => {
    assert.equal(ABSENCE_DROP_REASON, 'absence');
});
