const test = require('node:test');
const assert = require('node:assert/strict');

const { parseDurationRange, toEngineFacts } = require('./factsAdapter');
const { enrichTimeline } = require('../ingestion/timeline');

// ── parseDurationRange — real-world duration strings ──────────────────────────

test('parseDurationRange: "Jan 2020 - Present" -> open-ended present', () => {
    assert.deepEqual(parseDurationRange('Jan 2020 - Present'), { start_date: '2020-01', end_date: 'present' });
});

test('parseDurationRange: "January 2020 – Dec 2022" -> full month names, en dash', () => {
    assert.deepEqual(parseDurationRange('January 2020 – Dec 2022'), { start_date: '2020-01', end_date: '2022-12' });
});

test('parseDurationRange: "2020-2023" -> bare year range, no spaces', () => {
    assert.deepEqual(parseDurationRange('2020-2023'), { start_date: '2020-01', end_date: '2023-01' });
});

test('parseDurationRange: "2020 - 2023" -> bare year range, spaced dash', () => {
    assert.deepEqual(parseDurationRange('2020 - 2023'), { start_date: '2020-01', end_date: '2023-01' });
});

test('parseDurationRange: "03/2021 - 12/2022" -> MM/YYYY slash format', () => {
    assert.deepEqual(parseDurationRange('03/2021 - 12/2022'), { start_date: '2021-03', end_date: '2022-12' });
});

test('parseDurationRange: "2021-03 to 2022-12" -> already YYYY-MM, word separator', () => {
    assert.deepEqual(parseDurationRange('2021-03 to 2022-12'), { start_date: '2021-03', end_date: '2022-12' });
});

test('parseDurationRange: "Mar 2021 — Current" -> abbreviated month, em dash, Current', () => {
    assert.deepEqual(parseDurationRange('Mar 2021 — Current'), { start_date: '2021-03', end_date: 'present' });
});

test('parseDurationRange: "Since 2019" -> start only, implied ongoing', () => {
    assert.deepEqual(parseDurationRange('Since 2019'), { start_date: '2019-01', end_date: 'present' });
});

test('parseDurationRange: "2018" -> single year, start only, end null', () => {
    assert.deepEqual(parseDurationRange('2018'), { start_date: '2018-01', end_date: null });
});

test('parseDurationRange: empty string -> both null', () => {
    assert.deepEqual(parseDurationRange(''), { start_date: null, end_date: null });
});

test('parseDurationRange: null -> both null', () => {
    assert.deepEqual(parseDurationRange(null), { start_date: null, end_date: null });
});

test('parseDurationRange: undefined -> both null', () => {
    assert.deepEqual(parseDurationRange(undefined), { start_date: null, end_date: null });
});

test('parseDurationRange: garbage text -> both null', () => {
    assert.deepEqual(parseDurationRange('worked there a while, great vibes'), { start_date: null, end_date: null });
});

test('parseDurationRange: "until" separator and "Now"/"Ongoing" present-words', () => {
    assert.deepEqual(parseDurationRange('2019-06 until Now'), { start_date: '2019-06', end_date: 'present' });
    assert.deepEqual(parseDurationRange('2019-06 until Ongoing'), { start_date: '2019-06', end_date: 'present' });
});

test('parseDurationRange: present-words are case-insensitive', () => {
    assert.deepEqual(parseDurationRange('Jan 2020 - PRESENT'), { start_date: '2020-01', end_date: 'present' });
    assert.deepEqual(parseDurationRange('Jan 2020 - current'), { start_date: '2020-01', end_date: 'present' });
});

// ── toEngineFacts — camelCase -> snake_case mapping ───────────────────────────

const camelResume = {
    name: 'Jordan Rivera',
    email: 'jordan@example.com',
    phone: '+1 555 123 4567',
    location: 'Austin, TX',
    linkedIn: 'https://linkedin.com/in/jordanrivera',
    github: 'https://github.com/jordanrivera',
    skills: ['Node.js', 'PostgreSQL', 'AWS'],
    experience: [
        { company: 'Acme Corp', role: 'Senior Engineer', duration: 'Jan 2020 - Present', description: 'Led backend platform.' },
        { company: 'Beta Inc', role: 'Engineer', duration: '2016 - 2020', description: 'Built APIs.' },
    ],
    totalYearsExperience: '9',
    education: [{ degree: 'B.Tech Computer Science', institution: 'UT Austin', year: '2016' }],
    certifications: ['AWS Certified'],
    projects: [{ name: 'Side Project', description: 'A thing', technologies: ['Go'] }],
    tools: ['Docker', 'Kubernetes'],
    summary: 'Backend engineer with 9 years experience.',
};

test('toEngineFacts maps experience -> work_experience with parsed start/end dates', () => {
    const out = toEngineFacts(camelResume);
    assert.equal(out.work_experience.length, 2);
    assert.equal(out.work_experience[0].company, 'Acme Corp');
    assert.equal(out.work_experience[0].role, 'Senior Engineer');
    assert.equal(out.work_experience[0].description, 'Led backend platform.');
    assert.equal(out.work_experience[0].start_date, '2020-01');
    assert.equal(out.work_experience[0].end_date, 'present');
    assert.equal(out.work_experience[1].start_date, '2016-01');
    assert.equal(out.work_experience[1].end_date, '2020-01');
});

// The dated span of camelResume's roles (2016-01..present, no overlap), computed by
// the same timeline code the adapter runs, against the real clock the adapter uses.
const DATED_TOTAL = enrichTimeline({
    work_experience: [{ start_date: '2016-01', end_date: '2020-01' }, { start_date: '2020-01', end_date: 'present' }],
}).total_experience_years;

// The roles are dated 2016..present, so the dates are the total. The parser's
// stated 9 is coerced and kept as the claim it is.
test('toEngineFacts coerces a string totalYearsExperience to a finite number, kept as the claim', () => {
    const out = toEngineFacts(camelResume);
    assert.equal(out.stated_experience_years, 9);
    assert.equal(typeof out.stated_experience_years, 'number');
    assert.equal(out.total_experience_years, DATED_TOTAL);
    assert.equal(out.total_experience_source, 'role_dates');
    assert.ok(out.timeline_ambiguities.some((a) => /^Resume states 9 years of experience; role dates add up to/.test(a)));
});

test('toEngineFacts keeps the parser\'s stated claim and the dated total through the boundary', () => {
    const out = toEngineFacts({
        name: 'Alex Keyword',
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2021-01', end_date: '2024-01' }],
        total_experience_years: 3,
        total_experience_source: 'role_dates',
        stated_experience_years: 10,
    });
    assert.equal(out.total_experience_years, 3);
    assert.equal(out.total_experience_source, 'role_dates');
    assert.equal(out.stated_experience_years, 10);
    assert.ok(out.timeline_ambiguities.includes(
        'Resume states 10 years of experience; role dates add up to 3.0. The role dates are what is scored.'
    ));
});

test('toEngineFacts ignores an uncoercible stated total and computes from dated roles instead', () => {
    const out = toEngineFacts({ ...camelResume, totalYearsExperience: 'a lot' });
    // The garbage string must never leak as NaN; the deterministic timeline stage
    // fills the field from the role dates instead (overlap-merged, finite, > 0).
    assert.equal('total_experience_years' in out, true);
    assert.ok(Number.isFinite(out.total_experience_years) && out.total_experience_years > 0);
});

test('toEngineFacts computes total_experience_years from dated roles when no value is stated', () => {
    const { totalYearsExperience: _drop, ...rest } = camelResume;
    const out = toEngineFacts(rest);
    assert.equal('total_experience_years' in out, true);
    assert.ok(Number.isFinite(out.total_experience_years) && out.total_experience_years > 0);
});

test('toEngineFacts leaves total absent when there are no dated roles and no stated value', () => {
    const out = toEngineFacts({ name: 'No Dates', experience: [{ company: 'C', role: 'R' }] });
    assert.equal('total_experience_years' in out, false);
});

test('toEngineFacts passes through name, education, and skills', () => {
    const out = toEngineFacts(camelResume);
    assert.equal(out.name, 'Jordan Rivera');
    assert.deepEqual(out.education, [{ degree: 'B.Tech Computer Science', institution: 'UT Austin', year: '2016' }]);
    assert.deepEqual(out.skills, ['Node.js', 'PostgreSQL', 'AWS']);
});

test('toEngineFacts carries through non-empty certifications/projects/tools and drops empty ones', () => {
    const out = toEngineFacts(camelResume);
    assert.deepEqual(out.certifications, ['AWS Certified']);
    assert.deepEqual(out.projects, [{ name: 'Side Project', description: 'A thing', technologies: ['Go'] }]);
    assert.deepEqual(out.tools, ['Docker', 'Kubernetes']);

    const withEmpties = toEngineFacts({ ...camelResume, certifications: [], projects: [], tools: [] });
    assert.equal('certifications' in withEmpties, false);
    assert.equal('projects' in withEmpties, false);
    assert.equal('tools' in withEmpties, false);
});

test('toEngineFacts never emits contact/PII fields', () => {
    const out = toEngineFacts(camelResume);
    for (const field of ['email', 'phone', 'location', 'linkedIn', 'linkedin_url', 'github', 'github_url', 'links', 'address', 'summary']) {
        assert.equal(field in out, false, `${field} must not appear in engine facts`);
    }
});

// ── already-snake_case input / idempotency ────────────────────────────────────

test('toEngineFacts accepts an already snake_case object and preserves start_date/end_date verbatim', () => {
    const snakeInput = {
        name: 'Sam Lee',
        work_experience: [
            { company: 'Gamma LLC', role: 'Staff Engineer', start_date: '2018-04', end_date: 'present', description: 'x' },
        ],
        total_experience_years: 7,
        education: [{ degree: 'MS CS', institution: 'MIT', year: '2018' }],
        skills: ['Rust'],
    };
    const out = toEngineFacts(snakeInput);
    assert.equal(out.work_experience[0].start_date, '2018-04');
    assert.equal(out.work_experience[0].end_date, 'present');
    // A bare total with no provenance that the dates do not reproduce is the resume's
    // claim, not the total.
    const dated = enrichTimeline({ work_experience: [{ start_date: '2018-04', end_date: 'present' }] });
    assert.equal(out.total_experience_years, dated.total_experience_years);
    assert.equal(out.stated_experience_years, 7);
});

test('toEngineFacts is idempotent: applying it twice equals applying it once', () => {
    const once = toEngineFacts(camelResume);
    const twice = toEngineFacts(once);
    assert.deepEqual(twice, once);
});

test('toEngineFacts prefers an existing snake_case key when both camelCase and snake_case are present', () => {
    const mixed = {
        experience: [{ company: 'Wrong Co', role: 'Wrong Role', duration: '2000 - 2001' }],
        work_experience: [{ company: 'Right Co', role: 'Right Role', start_date: '2020-01', end_date: 'present' }],
        totalYearsExperience: 1,
        total_experience_years: 9,
    };
    const out = toEngineFacts(mixed);
    assert.equal(out.work_experience[0].company, 'Right Co');
    // The snake_case 9 still wins over the camelCase 1, as the claim. The total is
    // the dated span.
    assert.equal(out.stated_experience_years, 9);
    const dated = enrichTimeline({ work_experience: [{ start_date: '2020-01', end_date: 'present' }] });
    assert.equal(out.total_experience_years, dated.total_experience_years);
});

// ── JSON-string input ──────────────────────────────────────────────────────────

test('toEngineFacts accepts a JSON string of the parser output', () => {
    const out = toEngineFacts(JSON.stringify(camelResume));
    assert.equal(out.name, 'Jordan Rivera');
    assert.equal(out.work_experience.length, 2);
    assert.equal(out.total_experience_years, DATED_TOTAL); // dates, not the stated 9
    assert.equal(out.stated_experience_years, 9);
});

// ── malformed input never throws ───────────────────────────────────────────────

test('toEngineFacts never throws on malformed input', () => {
    for (const bad of [null, undefined, 42, 'not json at all {{{', [1, 2, 3], '', '   ', 'null']) {
        assert.doesNotThrow(() => toEngineFacts(bad));
        const out = toEngineFacts(bad);
        assert.equal(typeof out, 'object');
        assert.equal(Array.isArray(out), false);
    }
});

test('toEngineFacts on a malformed input produces no PII and no crash-prone fields', () => {
    const out = toEngineFacts(42);
    assert.deepEqual(out, {});
});

// ── per-role stack line ───────────────────────────────────────────────────────

test('toEngineFacts: a role keeps the stack list printed under its header', () => {
    const facts = toEngineFacts({
        work_experience: [{ role: 'Backend Engineer', company: 'Acme', stack: ['Node 20', 'Kafka', '', 7], start_date: '2022-01', end_date: 'present' }],
    });
    assert.deepEqual(facts.work_experience[0].stack, ['Node 20', 'Kafka']);
});

test('toEngineFacts: no stack, or an empty one, leaves no stack field', () => {
    const facts = toEngineFacts({ work_experience: [{ role: 'A', stack: [] }, { role: 'B' }, { role: 'C', stack: 'Node, Kafka' }] });
    assert.equal('stack' in facts.work_experience[0], false);
    assert.equal('stack' in facts.work_experience[1], false);
    assert.equal('stack' in facts.work_experience[2], false);
});

test('parseDurationRange: a non-breaking hyphen or minus sign between the dates is a range dash', () => {
    assert.deepEqual(parseDurationRange('Jan 2020 ‑ Mar 2022'), { start_date: '2020-01', end_date: '2022-03' });
    assert.deepEqual(parseDurationRange('2020−2023'), { start_date: '2020-01', end_date: '2023-01' });
});
