const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    jdCoverage, coverageGaps, coverageMessages, ruleCoversItem, requiredLines, parseRequiredSkills,
    requiredSkillsBrief, textNamesSkill, lineWouldBeCovered, COVERAGE_TAG,
} = require('./jdCoverage');
const { evaluationModeOf } = require('./rubricRuleLint');

const FIXTURES = path.join(__dirname, '..', '..', 'evals', 'fixtures', 'audit-2026-09-29');
const jdText = fs.readFileSync(path.join(FIXTURES, 'jd.txt'), 'utf8');
const job = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'job.json'), 'utf8'));
const recorded = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rubric.json'), 'utf8'));

const rule = (over) => ({
    rule_id: 'R1', type: 'baseline', status: 'active', hard_filter: false, evaluator: 'llm', predicate: null,
    weight: 10, label: '', description: '', ...over,
});
const skillsOf = (result) => result.uncovered.filter((i) => i.kind === 'skill').map((i) => i.text);

// ── A recorded compile ────────────────────────────────────────────────────────
//
// Python appears in this rubric 0 times although the job requires it, and the
// datastore rule is disabled.

test('a recorded rubric with no rule for them: Python and the datastores are reported uncovered', () => {
    const result = jdCoverage({ jdText, requiredSkills: job.requiredSkills, config: recorded.rubricDsl });
    const missing = skillsOf(result);
    for (const name of ['Python', 'Django', 'Fastapi', 'Postgresql', 'Mongodb', 'Cassandra']) {
        assert.ok(missing.includes(name), `${name} should be uncovered, got ${JSON.stringify(missing)}`);
    }
    // Rules that really name a skill still cover it.
    for (const name of ['Kafka', 'Docker', 'Kubernetes', 'Rest APIs', 'Microservices', 'Distributed Systems']) {
        assert.ok(!missing.includes(name), `${name} is named by a live rule, got ${JSON.stringify(missing)}`);
    }
});

test('the recorded datastore rule is DISABLED, so it covers nothing', () => {
    const rules = recorded.rubricDsl.rubric_dsl.rules;
    const disabled = rules.find((r) => r.status === 'disabled');
    assert.ok(disabled, 'fixture still holds the disabled n_of_m');
    assert.match(disabled.description, /PostgreSQL, MongoDB, Cassandra/);
    const result = jdCoverage({ jdText, requiredSkills: ['PostgreSQL'], rules: [disabled] });
    assert.deepEqual(skillsOf(result), ['PostgreSQL']);
    // Switched back on it would name them, which is what rebuilding it is for.
    const on = { ...disabled, status: 'active', evaluator: 'llm', predicate: null };
    assert.deepEqual(skillsOf(jdCoverage({ jdText, requiredSkills: ['PostgreSQL', 'MongoDB', 'Cassandra'], rules: [on] })), []);
});

test('a rule that names CI/CD only in prose covers it when its clause is graded, though the predicate never tests it', () => {
    const r5 = recorded.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id.startsWith('R5-'));
    assert.match(r5.description, /CI\/CD/);
    assert.equal(r5.predicate.type, 'corroborated');
    assert.deepEqual(r5.predicate.any_of, ['Docker', 'Kubernetes']);
    // The rule carries a PARTIAL/FAILS clause, so the hybrid evaluator grades that clause after the
    // keyword gate passes (rubricRuleLint.evaluationModeOf): its prose is applied, not just displayed.
    assert.equal(evaluationModeOf(r5), 'hybrid');
    const result = jdCoverage({ jdText, requiredSkills: ['Docker', 'Kubernetes', 'CI/CD'], rules: [r5] });
    assert.deepEqual(skillsOf(result), []);
});

test('displayed is not applied: the same predicate WITHOUT a graded clause covers only what it tests', () => {
    const r5 = recorded.rubricDsl.rubric_dsl.rules.find((r) => r.rule_id.startsWith('R5-'));
    const bare = { ...r5, description: r5.description.split(/ PARTIAL if:/)[0] };
    assert.equal(evaluationModeOf(bare), 'code');
    const result = jdCoverage({ jdText, requiredSkills: ['Docker', 'Kubernetes', 'CI/CD'], rules: [bare] });
    assert.deepEqual(skillsOf(result), ['CI/CD']);
});

test('the recorded description: every line of "Required Skills And Experience" is a required line', () => {
    const lines = requiredLines(jdText).map((l) => l.text);
    assert.ok(lines.includes('Production use of Kafka or another event streaming platform.'));
    assert.ok(lines.includes('Comfort with relational and NoSQL stores: PostgreSQL, MongoDB, and Cassandra.'));
    assert.ok(lines.length >= 8, `expected the section's lines, got ${lines.length}`);
    // Nothing from the responsibilities list or the about text.
    assert.ok(!lines.some((l) => /Coach newer engineers/.test(l)));
});

test('the recorded rubric leaves the datastore line uncovered (its rule is disabled)', () => {
    const result = jdCoverage({ jdText, requiredSkills: [], config: recorded.rubricDsl });
    const gaps = result.uncovered.filter((i) => i.kind === 'line').map((i) => i.text);
    assert.ok(gaps.some((t) => /PostgreSQL, MongoDB, and Cassandra/.test(t)), JSON.stringify(gaps));
    assert.ok(!gaps.some((t) => /Kafka/.test(t)), 'the Kafka line has a live rule');
});

// ── What counts as naming a skill ─────────────────────────────────────────────

test('a skill is named by any spelling of its family and by plurals', () => {
    assert.ok(textNamesSkill('production Postgres schema design', 'PostgreSQL'));
    assert.ok(textNamesSkill('shipped a microservice on AWS', 'Microservices'));
    assert.ok(textNamesSkill('built RESTful services', 'Rest APIs'));
    assert.ok(textNamesSkill('Jenkins and continuous integration pipelines', 'CI/CD'));
    assert.ok(textNamesSkill('machine-learning models in production', 'Machine Learning'));
    assert.ok(!textNamesSkill('production Postgres schema design', 'MongoDB'));
});

test('a short name is only trusted with its own capital: "go-live" does not name Go', () => {
    assert.equal(textNamesSkill('planned the go-live of the platform', 'Go'), false);
    assert.equal(textNamesSkill('services written in Go and Java', 'Go'), true);
    assert.equal(textNamesSkill('Go', 'go'), true);
});

test('a name inside a longer word is not the skill', () => {
    assert.equal(textNamesSkill('Javascript frameworks', 'Java'), false);
    assert.equal(textNamesSkill('Reactive programming', 'React'), false);
});

test('a red flag that mentions a skill does not check it', () => {
    const rf = rule({ rule_id: 'RF2', type: 'red_flag', description: 'skills lists Kafka, Redis and Cassandra but no role describes them' });
    assert.deepEqual(skillsOf(jdCoverage({ jdText: '', requiredSkills: ['Kafka', 'Redis'], rules: [rf] })), ['Kafka', 'Redis']);
});

test('a disabled rule and a rule the recruiter zeroed cover nothing', () => {
    const off = rule({ description: 'work_experience shows production Python services', status: 'disabled' });
    const zero = rule({ rule_id: 'R2', description: 'work_experience shows production Python services', weight: 0 });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['Python'], rules: [off, zero] })), ['Python']);
    const on = rule({ rule_id: 'R3', description: 'work_experience shows production Python services' });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['Python'], rules: [off, zero, on] })), []);
});

test('the rule\'s jd_quote does not make it check a skill the check text does not name', () => {
    const r = rule({
        description: 'work_experience shows the candidate owned a high-throughput system',
        jd_quote: 'Implement caching strategies using Redis to improve system performance',
    });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['Redis'], rules: [r] })), ['Redis']);
});

test('the PARTIAL and FAILS clauses are not the claim: a skill named only there is not checked', () => {
    const r = rule({ description: 'work_experience shows production services. PARTIAL if: some Python. FAILS if: only Python in skills.' });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['Python'], rules: [r] })), ['Python']);
});

test('a deterministic rule is evaluated by its predicate, not its prose', () => {
    const r = rule({
        evaluator: 'deterministic',
        predicate: { type: 'corroborated', any_of: ['Kafka', 'Pulsar'], in: 'work_experience' },
        description: 'work_experience describes event-driven systems with Kafka and Redis caching',
    });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['Kafka', 'Redis'], rules: [r] })), ['Redis']);
});

test('an n_of_m names nothing itself: the rules it counts do the checking', () => {
    const meta = rule({
        evaluator: 'deterministic', predicate: { type: 'n_of_m', n: 2, rule_ids: ['A', 'B'] },
        description: 'shows two of PostgreSQL, MongoDB, Cassandra',
    });
    assert.deepEqual(skillsOf(jdCoverage({ requiredSkills: ['PostgreSQL'], rules: [meta] })), ['PostgreSQL']);
});

// ── Required lines ────────────────────────────────────────────────────────────

const JD = [
    'Responsibilities',
    '- Mentor junior engineers.',
    '',
    'Required',
    '- 5+ years of Java backend development.',
    '- Strong experience with PostgreSQL schema design.',
    '- Kotlin is a plus.',
    '',
    'Nice to have',
    '- Terraform.',
].join('\n');

test('only the lines under the Required heading are required, minus optional lines', () => {
    const lines = requiredLines(JD).map((l) => l.text);
    assert.deepEqual(lines, ['5+ years of Java backend development.', 'Strong experience with PostgreSQL schema design.']);
});

test('a line is covered by a rule quoted from it, whatever the rule says', () => {
    const r = rule({ description: 'work_experience shows ownership', jd_quote: 'Strong experience with PostgreSQL schema design.' });
    const result = jdCoverage({ jdText: JD, rules: [r] });
    const line = result.items.find((i) => /PostgreSQL/.test(i.text));
    assert.equal(line.covered, true);
    assert.equal(result.items.find((i) => /Java/.test(i.text)).covered, false);
});

test('a line is covered by a rule that restates its distinctive words', () => {
    const r = rule({ description: 'work_experience shows production Java backend services', jd_quote: 'unrelated quote that does not trace' });
    const result = jdCoverage({ jdText: JD, rules: [r] });
    assert.equal(result.items.find((i) => /Java/.test(i.text)).covered, true);
});

test('one shared generic word does not cover a line', () => {
    const r = rule({ description: 'work_experience shows strong experience in general' });
    const result = jdCoverage({ jdText: JD, rules: [r] });
    assert.equal(result.covered.length, 0);
});

test('an optional tail of a required line is not asked for', () => {
    const jd = 'Requirements\n- Java is required, Kotlin is a plus.';
    const [line] = requiredLines(jd);
    assert.ok(line.tokens.has('java'));
    assert.ok(!line.tokens.has('kotlin'));
    const r = rule({ description: 'work_experience shows Java services in production' });
    assert.equal(jdCoverage({ jdText: jd, rules: [r] }).uncovered.length, 0);
});

test('a "(required)" heading and a curly apostrophe both open a required section', () => {
    const a = 'WHAT WE ARE LOOKING FOR (REQUIRED)\n- Production Go services.\n- Strong Kafka experience.';
    assert.equal(requiredLines(a).length, 2);
    const b = 'What Weʼre Looking For\n- Production Go services.';
    assert.equal(requiredLines(b).length, 1);
    const c = 'Required Skills & Qualifications\n- Production Go services.';
    assert.equal(requiredLines(c).length, 1);
    const d = 'Required Skills And Experience\n- Production Go services.';
    assert.equal(requiredLines(d).length, 1);
});

test('a description with no Required section has no required lines, only the skills list speaks', () => {
    const jd = 'We build payments.\n- Java\n- Kafka';
    assert.equal(requiredLines(jd).length, 0);
    assert.equal(jdCoverage({ jdText: jd, requiredSkills: ['Java'], rules: [] }).uncovered.length, 1);
});

// ── Messages ──────────────────────────────────────────────────────────────────

test('a gap reads as a recruiter would say it', () => {
    const result = jdCoverage({ jdText: '', requiredSkills: ['Python'], rules: [] });
    assert.deepEqual(coverageGaps(result).map((g) => g.message), ['Python is required by the JD but no rule checks it.']);
    assert.deepEqual(coverageMessages(result), [`${COVERAGE_TAG}Python is required by the JD but no rule checks it.`]);
});

test('a line that only restates an uncovered skill is folded into the skill message', () => {
    const jd = 'Required\n- Strong Python with Django.';
    const result = jdCoverage({ jdText: jd, requiredSkills: ['Python'], rules: [] });
    assert.equal(result.uncovered.length, 2);
    assert.deepEqual(coverageGaps(result).map((g) => g.kind), ['skill']);
});

test('a line no skill explains gets its own message', () => {
    const result = jdCoverage({ jdText: JD, requiredSkills: [], rules: [] });
    const gaps = coverageGaps(result);
    assert.equal(gaps.length, 2);
    assert.match(gaps[0].message, /^The JD requires "5\+ years of Java backend development\." but no rule checks it\.$/);
});

test('no job description and no skills is no gap', () => {
    assert.deepEqual(coverageGaps(jdCoverage({})), []);
    assert.deepEqual(coverageGaps(jdCoverage({ jdText: null, requiredSkills: null, rules: null })), []);
});

// ── Job.requiredSkills, however it is stored ──────────────────────────────────

test('requiredSkills parses the stored JSON text, a list, a comma string and objects', () => {
    assert.deepEqual(parseRequiredSkills('["Python","Django"]'), ['Python', 'Django']);
    assert.deepEqual(parseRequiredSkills(['Python', ' python ', '', 'Redis']), ['Python', 'Redis']);
    assert.deepEqual(parseRequiredSkills('Python, Django; Redis'), ['Python', 'Django', 'Redis']);
    assert.deepEqual(parseRequiredSkills([{ name: 'Python' }, { skill: 'Go' }]), ['Python', 'Go']);
    assert.deepEqual(parseRequiredSkills('[]'), []);
    assert.deepEqual(parseRequiredSkills(null), []);
    assert.deepEqual(parseRequiredSkills({}), []);
});

// ── Single-rule check used to find a rescue ───────────────────────────────────

test('ruleCoversItem answers for one rule, one item', () => {
    const r = rule({ description: 'work_experience shows production Python services' });
    assert.equal(ruleCoversItem(r, { kind: 'skill', text: 'Python' }), true);
    assert.equal(ruleCoversItem(r, { kind: 'skill', text: 'Redis' }), false);
    assert.equal(ruleCoversItem({ ...r, type: 'red_flag' }, { kind: 'skill', text: 'Python' }), false);
    assert.equal(ruleCoversItem({ ...r, status: 'disabled' }, { kind: 'skill', text: 'Python' }), false);
    const line = requiredLines(JD)[0];
    assert.equal(ruleCoversItem(rule({ description: 'shows Java backend development' }), { kind: 'line', text: line.text }, JD), true);
});

// ── The compile brief ─────────────────────────────────────────────────────────

test('the compile brief lists every required skill as a must-cover list', () => {
    const brief = requiredSkillsBrief(job.requiredSkills);
    assert.match(brief, /^MUST-COVER LIST/);
    for (const skill of ['Python', 'Django', 'Fastapi', 'Postgresql', 'Mongodb', 'Cassandra', 'Redis', 'Docker', 'CI/CD']) {
        assert.ok(brief.includes(skill), `brief names ${skill}`);
    }
    assert.match(brief, /must NAME the skill/);
    assert.match(brief, /does not make any skill a hard filter/);
});

test('the compile brief is empty when the job lists no required skills', () => {
    assert.equal(requiredSkillsBrief([]), '');
    assert.equal(requiredSkillsBrief('[]'), '');
    assert.equal(requiredSkillsBrief(undefined), '');
});

// ── Hard-wrapped bullets ──────────────────────────────────────────────────────

test('a hard-wrapped bullet is one required line, not two', () => {
    const jd = [
        'WHAT WE ARE LOOKING FOR (REQUIRED)',
        '• Strong Python. Comfortable with asyncio and writing production-grade services (FastAPI or',
        'similar).',
        '• Hands-on experience with at least one LLM orchestration framework — LangChain, LlamaIndex, DSPy or an',
        'equivalent in-house framework.',
        '• Git-based workflow, CI/CD, and the habit of writing tests.',
        'NICE TO HAVE',
        '• Experience with model serving infrastructure.',
    ].join('\n');
    const lines = requiredLines(jd);
    assert.equal(lines.length, 3, JSON.stringify(lines.map((l) => l.text)));
    assert.match(lines[0].text, /FastAPI or similar\)\.$/);
    // A rule quoted across the wrap still covers the whole line.
    const r = rule({ description: 'x', jd_quote: 'production-grade services (FastAPI or similar).' });
    assert.equal(jdCoverage({ jdText: jd, rules: [r] }).items[0].covered, true);
});

test('in a description with no bullets every line stands alone', () => {
    const jd = 'Required\nStrong Java services experience\nSolid PostgreSQL schema design';
    assert.equal(requiredLines(jd).length, 2);
});

// ── Listed skills the description itself files under Nice to have ─────────────

test('a listed skill named only under the description\'s Nice to have list is not asked for', () => {
    const jd = 'Required\n- 5+ years Java\n- Strong PostgreSQL schema design\n\nNICE TO HAVE\n- MLflow, Kubeflow or Airflow\n- vLLM serving';
    const result = jdCoverage({ jdText: jd, requiredSkills: ['Java', 'MLflow', 'vLLM', 'Airflow'], rules: [rule({ description: 'shows production Java services' })] });
    assert.deepEqual(skillsOf(result), []);
    assert.deepEqual(result.skipped.map((s) => s.text), ['MLflow', 'vLLM', 'Airflow']);
    assert.equal(result.requiredSkills, 1);
});

test('a listed skill that is ALSO named in a required line stays required', () => {
    const jd = 'What you will do\n- Build services in Go\n\nNice to have\n- Go generics';
    const result = jdCoverage({ jdText: jd, requiredSkills: ['Go'], rules: [] });
    // Named on a line no optional label covers ("Build services in Go"), so it stays.
    assert.deepEqual(skillsOf(result), ['Go']);
});

test('a listed skill the description never names stays required: it is the recruiter\'s own list', () => {
    const jd = 'Required\n- 5+ years Java\n\nNice to have\n- Terraform';
    assert.deepEqual(skillsOf(jdCoverage({ jdText: jd, requiredSkills: ['Product Management'], rules: [] })), ['Product Management']);
});

test('a trailing "is a plus" never removes a listed skill from the check', () => {
    // That reading is the reader's known weak spot; a skill it wrongly demoted would vanish.
    const jd = 'Requirements\n- Strong proficiency in Python, with Django and FastAPI; experience with Node.js is a plus.';
    const result = jdCoverage({ jdText: jd, requiredSkills: ['Python', 'Django'], rules: [] });
    assert.deepEqual(skillsOf(result), ['Python', 'Django']);
});

test('a heading that ran into the previous line is not a required line', () => {
    const jd = 'Required\n- Strong Java services experience\nRequirementsKey Responsibilities';
    assert.ok(!requiredLines(jd).some((l) => l.text === 'Key Responsibilities'));
});

test('a wrapped sentence with no bullets is one required line: the lower-case rest continues it', () => {
    const jd = 'What we are looking for\nSomeone who can explain why a settlement mismatch is hard and why\n"close enough" is not a valid answer.\nStrong Kafka experience in production';
    // The second line starts with a quote, not lower case, so it stands alone; the wrap
    // that starts in lower case joins.
    const wrapped = 'What we are looking for\nSomeone who can explain why a settlement mismatch\nis hard and why "close enough" is not a valid answer.\nStrong Kafka experience in production';
    assert.equal(requiredLines(wrapped).length, 2);
    assert.match(requiredLines(wrapped)[0].text, /mismatch is hard and why/);
    assert.equal(requiredLines(jd).length, 3);
});

test('a deterministic rule covers a line that names the skill its predicate tests', () => {
    const jd = 'Required\n- Experience with Kafka or an equivalent event streaming system in production';
    const r = rule({ evaluator: 'deterministic', predicate: { type: 'corroborated', skill: 'Kafka', in: 'work_experience' }, description: 'unrelated prose' });
    assert.equal(jdCoverage({ jdText: jd, rules: [r] }).uncovered.length, 0);
});

test('lineWouldBeCovered says whether a line the reader skipped would have been a gap', () => {
    const pythonLine = 'Strong proficiency in Python, with hands-on experience in Django and/or FastAPI; experience with Node.js is a plus.';
    // Nothing in the recorded rubric checks Python, Django or FastAPI.
    assert.equal(lineWouldBeCovered(recorded.rubricDsl.rubric_dsl.rules, pythonLine, jdText), false);
    const python = rule({ description: 'work_experience shows production Python services built with Django or FastAPI' });
    assert.equal(lineWouldBeCovered([python], pythonLine, jdText), true);
});

// ── The runtime notice for a rubric frozen without the coverage check ─────────────────────────
//
// The freeze gate cannot reach a rubric that is already frozen, and its reports would read as fully
// assessed while Python, Django and the datastores have no rule at all. The notice is the same
// deterministic comparison, worded for the report and the screen, and it blocks nothing.
const { uncheckedNotice } = require('./jdCoverage');

test('the recorded rubric yields a notice naming the unchecked skills, and quoting no JD line', () => {
    const notice = uncheckedNotice({ jdText, requiredSkills: job.requiredSkills, config: recorded.rubricDsl });
    assert.ok(notice, 'the frozen fixture has uncovered requirements');
    for (const name of ['Python', 'Django', 'Cassandra']) assert.ok(notice.text.includes(name), notice.text);
    assert.ok(!notice.text.includes('Kafka'), 'a skill a live rule names is not listed');
    assert.match(notice.text, /no rule of this rubric scores/);
    assert.ok(notice.count >= 6);
    // The JD's own sentences never reach a report: an uncovered line is counted, not quoted.
    for (const gap of coverageGaps(jdCoverage({ jdText, requiredSkills: job.requiredSkills, config: recorded.rubricDsl })).filter((g) => g.kind === 'line')) {
        assert.ok(!notice.text.includes(gap.text.slice(0, 30)), notice.text);
    }
});

test('a rubric that covers everything, or a job that lists nothing, gives no notice', () => {
    assert.equal(uncheckedNotice({}), null);
    const all = [rule({ rule_id: 'R1', description: 'work_experience shows Python services in production' })];
    assert.equal(uncheckedNotice({ jdText: '', requiredSkills: ['Python'], rules: all }), null);
});

test('a long list is cut with a count of the rest', () => {
    const skills = ['Alpha1', 'Alpha2', 'Alpha3', 'Alpha4', 'Alpha5', 'Alpha6', 'Alpha7', 'Alpha8', 'Alpha9', 'Alpha10'];
    const notice = uncheckedNotice({ jdText: '', requiredSkills: skills, rules: [], limit: 4 });
    assert.equal(notice.count, 10);
    assert.deepEqual(notice.items, ['Alpha1', 'Alpha2', 'Alpha3', 'Alpha4']);
    assert.match(notice.text, /Alpha1; Alpha2; Alpha3; Alpha4 and 6 more\./);
});

test('uncheckedNoticeFor reads the job row and a rubric row in either DSL shape, and never throws on missing pieces', () => {
    const { uncheckedNoticeFor } = require('./jdCoverage');
    const nested = uncheckedNoticeFor({ job: { description: jdText, requiredSkills: JSON.stringify(job.requiredSkills) }, rubricVersion: recorded });
    assert.ok(nested && nested.text.includes('Python'));
    const flat = uncheckedNoticeFor({
        job: { description: '', requiredSkills: ['Python'] },
        rubricVersion: { rubricDsl: { rules: [rule({ rule_id: 'R1', description: 'work_experience shows Java' })] } },
    });
    assert.ok(flat && flat.text.includes('Python'));
    assert.equal(uncheckedNoticeFor({}), null);
    assert.equal(uncheckedNoticeFor({ job: null, rubricVersion: null }), null);
    // No rubric to compare against is not "everything unchecked": nothing is said.
    assert.equal(uncheckedNoticeFor({ job: { description: jdText, requiredSkills: ['Python'] }, rubricVersion: null }), null);
});

// ── One synonym source: the canonical name a job stores is still found ────────

test('a skill stored under its canonical name is covered by a JD and rules that spell it the way the recruiter typed it', () => {
    const { sanitizeSkills } = require('../../utils/jobOptions');
    const typed = ['Golang', 'Express', 'Node', 'Vue', 'cpp', 'AngularJS'];
    const stored = sanitizeSkills(typed);
    assert.notDeepEqual(stored, typed, 'the fold really renames them');
    const jd = 'Requirements:\n- 3+ years building services in Golang\n- Express and Node experience\n- Vue and AngularJS front ends\n- Systems work in cpp';
    const rules = [
        rule({ rule_id: 'R1', predicate: { skill: 'Golang' }, description: 'work_experience shows Golang services' }),
        rule({ rule_id: 'R2', predicate: { any_of: ['Express', 'Node'] }, description: 'work_experience shows Express or Node' }),
        rule({ rule_id: 'R3', description: 'work_experience shows Vue or AngularJS front ends' }),
        rule({ rule_id: 'R4', description: 'work_experience shows cpp systems work' }),
    ];
    const result = jdCoverage({ jdText: jd, requiredSkills: stored, rules });
    assert.deepEqual(skillsOf(result), []);
});

test('the reverse: the typed name is required and the rule names the canonical one', () => {
    const rules = [rule({ rule_id: 'R1', description: 'work_experience shows Go services in production' })];
    assert.deepEqual(skillsOf(jdCoverage({ jdText: '', requiredSkills: ['Golang'], rules })), []);
    assert.ok(textNamesSkill('We need strong Golang experience.', 'Go'));
    assert.ok(textNamesSkill('Node experience', 'Node.js'));
    assert.ok(!textNamesSkill('a go-live plan', 'Go'), 'short names stay case-sensitive');
});

test('ordinary words that are also skill spellings do not name the skill', () => {
  assert.ok(!textNamesSkill('About the team\nRest of the team will mentor you', 'REST API'));
  assert.ok(!textNamesSkill('Stack\n- Rest of the stack is Go', 'REST API'));
  assert.ok(textNamesSkill('Stack\n- Rest APIs in Go', 'REST API'));
  assert.ok(!textNamesSkill('Mentors the rest of the team', 'REST API'));
  assert.ok(!textNamesSkill('data encrypted at rest', 'REST API'));
  assert.ok(!textNamesSkill('Can express ideas clearly to stakeholders', 'Express.js'));
  assert.ok(!textNamesSkill('Owns each node of the pipeline', 'Node.js'));
  assert.ok(!textNamesSkill('Works on the rails of the payments platform', 'Ruby on Rails'));
  assert.ok(textNamesSkill('Builds REST services', 'REST API'));
  assert.ok(textNamesSkill('Express and Node experience', 'Express.js'));
  assert.ok(textNamesSkill('Rails developer', 'Ruby on Rails'));
});

test('"Rest of ..." at a sentence start is not the REST skill, while REST APIs, RESTful and REST services still are', () => {
  assert.ok(!textNamesSkill('Rest of the team will mentor you.', 'REST API'));
  assert.ok(!textNamesSkill('You will own the service. Rest of the stack is Go.', 'REST API'));
  assert.ok(textNamesSkill('Design REST APIs for partners.', 'REST API'));
  assert.ok(textNamesSkill('Rest APIs are the contract. Rest services too.', 'REST API'));
  assert.ok(textNamesSkill('Strong Rest knowledge', 'REST API'), 'the capitalised spelling mid-sentence is as before');
  assert.ok(textNamesSkill('Node experience. Rest assured, we use Node.js.', 'Node.js'));
  assert.ok(!textNamesSkill('Rest assured, the team is friendly.', 'REST API'));
});
