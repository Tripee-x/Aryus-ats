const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseResume,
  parseName,
  parseExperience,
  parseEducation,
  parseProjects,
  parseSkills,
  parseCertifications,
  parseTotalExperience,
  parseStatedExperience,
  findDateRange,
  parseDateToken,
  splitSections,
} = require('./resumeParser');
const AUDIT_RESUMES = require('./__fixtures__/auditResumes20260929');

// The date the expected figures were computed for. Injected so "Present" is
// deterministic; the parser reads the real clock otherwise.
const AUDIT_NOW = new Date(2026, 8, 29);

const FULL_RESUME = `
PRIYA NAIR
priya.nair@example.com | +91 98765 43210 | linkedin.com/in/priyanair

SUMMARY
Backend engineer with 6 years of experience building payment systems.

EXPERIENCE
Zenith Payments — Backend Engineer
2021-06 to Present
  Owned the reconciliation service end to end, cutting nightly batch failures.
  Migrated the ledger datastore from MySQL to Postgres with zero downtime.

Quicksort Labs — Software Engineer
Jan 2019 - May 2021
  Built internal tooling in Node.js and Go for the data platform team.

EDUCATION
B.Tech Computer Science, National Institute of Technology Trichy, 2018

SKILLS
Node.js, Go, PostgreSQL, Kafka, Docker, Kubernetes
`;

const GRADUATE_RESUME = `
ANJALI SHARMA
anjali@example.com

EDUCATION
B.Tech Computer Science, VIT Vellore University, 2025

SKILLS
Python, Java, SQL, React
`;

test('parses a full resume into the engine facts shape', () => {
  const facts = parseResume(FULL_RESUME, { now: AUDIT_NOW });

  assert.equal(facts.name, 'PRIYA NAIR');
  // An explicit statement does not win over the dates. The dates (2019-01..2021-05 + 2021-06..now, a
  // one-month seam) are the total; the sentence is kept as the claim it is.
  assert.equal(facts.total_experience_years, 7.7, 'role dates, not the candidate\'s sentence');
  assert.equal(facts.stated_experience_years, 6);
  assert.equal(facts.work_experience.length, 2);
  assert.ok(facts.skills.includes('Node.js'));
  assert.ok(facts.skills.includes('PostgreSQL'));
  assert.equal(facts.education.length, 1);
  assert.equal(facts.education[0].year, 2018);
});

test('emits ONLY snake_case engine field names — never camelCase (trap #9)', () => {
  const facts = parseResume(FULL_RESUME);

  assert.ok('work_experience' in facts, 'the engine reads work_experience, not experience');
  assert.ok('total_experience_years' in facts, 'the engine reads total_experience_years, not totalYearsExperience');
  assert.equal(facts.experience, undefined);
  assert.equal(facts.totalYearsExperience, undefined);

  for (const role of facts.work_experience) {
    assert.ok('start_date' in role, 'the engine reads start_date, not startDate');
    assert.ok('end_date' in role);
    assert.equal(role.startDate, undefined);
    assert.equal(role.duration, undefined);
  }
});

test('extracts role dates in the engine YYYY-MM format', () => {
  const roles = parseResume(FULL_RESUME).work_experience;
  assert.equal(roles[0].start_date, '2021-06');
  assert.equal(roles[0].end_date, 'present');
  assert.equal(roles[1].start_date, '2019-01');
  assert.equal(roles[1].end_date, '2021-05');
});

test('extracts company and role separately', () => {
  const roles = parseResume(FULL_RESUME).work_experience;
  assert.equal(roles[0].company, 'Zenith Payments');
  assert.equal(roles[0].role, 'Backend Engineer');
});

test('attaches bullet text to the role it belongs to', () => {
  const roles = parseResume(FULL_RESUME).work_experience;
  assert.match(roles[0].description, /reconciliation service/);
  assert.match(roles[1].description, /internal tooling/);
  assert.doesNotMatch(roles[1].description, /reconciliation/, 'descriptions must not bleed between roles');
});

// ── Absence is not an error ────────────────────────────────────────────────────

test('a graduate with no work history parses successfully with the field simply ABSENT', () => {
  const facts = parseResume(GRADUATE_RESUME);
  assert.equal(facts.name, 'ANJALI SHARMA');
  assert.equal(facts.work_experience, undefined, 'absent, not an empty-array-as-failure');
  assert.equal(facts.total_experience_years, undefined, 'absent — never 0, which would read as a disqualifying fact');
  assert.ok(facts.education.length > 0);
  assert.ok(facts.skills.length > 0);
});

test('parseResume never throws on junk input', () => {
  for (const bad of [null, undefined, '', 42, {}, 'aaaa', '\n\n\n']) {
    assert.doesNotThrow(() => parseResume(bad));
  }
  assert.deepEqual(parseResume(''), {});
});

// ── Date handling ──────────────────────────────────────────────────────────────

test('parses the date formats resumes actually use', () => {
  assert.equal(parseDateToken('Jan 2020'), '2020-01');
  assert.equal(parseDateToken('January 2020'), '2020-01');
  assert.equal(parseDateToken('2020-03'), '2020-03');
  assert.equal(parseDateToken('03/2020'), '2020-03');
  assert.equal(parseDateToken('2020'), '2020-01');
  assert.equal(parseDateToken('Present'), 'present');
  assert.equal(parseDateToken('nonsense'), null);
});

// The LLM fallback (resumeStructurer.js) returns whatever format the resume itself
// used, not the ISO shape it is asked for. This is the same parser the
// deterministic path trusts, so it has to cover the space a model might plausibly
// copy verbatim, not just what code written by hand tends to emit.
test('covers month-name variants: abbreviation, full name, case, period, apostrophe year', () => {
  assert.equal(parseDateToken('Sept 2020'), '2020-09');
  assert.equal(parseDateToken('JUNE 2020'), '2020-06');
  assert.equal(parseDateToken('june 2020'), '2020-06');
  assert.equal(parseDateToken('Jun. 2020'), '2020-06');
  assert.equal(parseDateToken("Jun '20"), '2020-06');
  assert.equal(parseDateToken('Jun 20'), '2020-06');
  assert.equal(parseDateToken('Jun2020'), '2020-06', 'no space between month and year');
  assert.equal(parseDateToken('  Jun 2020  '), '2020-06', 'surrounding whitespace');
});

test('covers numeric variants: slash, dash, dot, either order', () => {
  assert.equal(parseDateToken('2020/06'), '2020-06');
  assert.equal(parseDateToken('06-2020'), '2020-06');
  assert.equal(parseDateToken('06.2020'), '2020-06');
  assert.equal(parseDateToken('2020.06'), '2020-06');
});

// A day component appears whenever a resume (or a model told to "copy exactly as
// written") includes one. Nothing downstream needs day precision — timeline.js's
// math is monthly — so the day is read only far enough to confirm this is a date,
// then discarded. It is never guessed at when the string doesn't have one.
test('day-inclusive dates are truncated to the month, in either date order', () => {
  assert.equal(parseDateToken('2020-06-15'), '2020-06', 'full ISO with day');
  assert.equal(parseDateToken('15 June 2020'), '2020-06', 'day month year');
  assert.equal(parseDateToken('15 Jun, 2020'), '2020-06', 'day abbr, year');
  assert.equal(parseDateToken('June 15, 2020'), '2020-06', 'month day, year');
  assert.equal(parseDateToken('Jun 15 2020'), '2020-06', 'abbr day year, no comma');
});

test('present has real synonyms on a resume, not just the literal word', () => {
  assert.equal(parseDateToken('Current'), 'present');
  assert.equal(parseDateToken('now'), 'present');
  assert.equal(parseDateToken('ongoing'), 'present');
  assert.equal(parseDateToken('till date'), 'present');
  assert.equal(parseDateToken('till now'), 'present');
  assert.equal(parseDateToken('Till Present'), 'present');
});

// A quarter or a season has no month it can become without guessing — every real
// alternative (Q1->Jan? Q1->Mar? fiscal or calendar?) is a fabrication wearing a
// number, and a fabricated month is indistinguishable downstream from a real one
// once it enters duration arithmetic. null is the correct, permanent answer here,
// not a gap — see predicates.js's needs_review-on-missing-value path, which is
// what actually handles it.
test('a quarter or a season is left unparsed rather than guessed at', () => {
  assert.equal(parseDateToken('Q2 2020'), null);
  assert.equal(parseDateToken('Summer 2020'), null);
  assert.equal(parseDateToken('Spring 2020'), null);
  assert.equal(parseDateToken('2020 - 2023'), null, 'a whole range is not one date token');
});

test('finds a date range regardless of separator style', () => {
  for (const line of [
    'Engineer 2019 - 2021',
    'Engineer Jan 2019 to May 2021',
    'Engineer 01/2019 – 05/2021',
    'Engineer 2019-01 until 2021-05',
  ]) {
    assert.ok(findDateRange(line), `should find a range in: ${line}`);
  }
  assert.equal(findDateRange('No dates in this line at all'), null);
});

test('sums dated roles when no total is stated', () => {
  const roles = [
    { start_date: '2019-01', end_date: '2021-01' },
    { start_date: '2021-01', end_date: '2023-01' },
  ];
  assert.equal(parseTotalExperience('no statement here', roles), 4);
});

test('returns null (not 0) for total experience when nothing is datable', () => {
  assert.equal(parseTotalExperience('no dates', []), null);
});

// ── Years come from role dates, not the candidate's sentence ───────────────────
//
// The resume's own "N years of experience" sentence is a claim and must not be
// printed as the total. Expected values are the overlap-merged span of each resume's
// own dated roles with "Present" = 29 Sep 2026, computed by hand. An end month is a
// month still held, so roles whose dates abut ("Feb 2018" then "Mar 2018") are
// unbroken and the one-month seam counts (timeline.js mergedSpanMonths):
//   Rohan  2016-07..2018-02 (19) +1 2018-03..2021-06 (39) +1 2021-07..now (62) = 122 -> 10.2
//   Sneha  2017-07..2019-05 (22) +1 2019-06..2021-12 (30) +1 2022-01..now (56) = 110 ->  9.2
//   Vikram 2014-07..2016-12 (29) +1 2017-01..2020-03 (38) +1 2020-04..now (77) = 146 -> 12.2
//   Ananya 2021-07..2022-07 (12) +1 2022-08..now (49)                          =  62 ->  5.2
//   Karan  2023-01..2023-06 (5) then 2023-09..now (36); a 3-month gap, not bridged = 41 -> 3.4
const AUDIT_EXPECTED = [
  { key: 'rohan', years: 10.2, stated: 9, noted: true },
  { key: 'sneha', years: 9.2, stated: 7, noted: true },
  // "10 years in backend development" is a claim too.
  { key: 'vikram', years: 12.2, stated: 10, noted: true },
  { key: 'ananya', years: 5.2, stated: 4, noted: true },
  { key: 'karan', years: 3.4, stated: 2, noted: true },
];

for (const { key, years, stated, noted } of AUDIT_EXPECTED) {
  test(`resume "${key}": total is ${years} from role dates, stated ${stated ?? 'nothing'}`, () => {
    const facts = parseResume(AUDIT_RESUMES[key], { now: AUDIT_NOW });
    assert.equal(facts.total_experience_years, years);
    assert.equal(facts.total_experience_source, 'role_dates');
    assert.equal(facts.stated_experience_years, stated);
    const note = (facts.timeline_ambiguities || []).find((a) => /^Resume states/.test(a));
    if (noted) {
      assert.equal(
        note,
        `Resume states ${stated} years of experience; role dates add up to ${years.toFixed(1)}. The role dates are what is scored.`
      );
    } else {
      assert.equal(note, undefined);
    }
  });
}

test('the gaming case: "10 years of experience" over one dated 3-year role scores 3.0, and the claim is named', () => {
  const facts = parseResume(`
ALEX KEYWORD
alex@example.com

SUMMARY
Engineer with 10 years of experience in Kafka, Kubernetes and Docker.

EXPERIENCE
Acme Corp — Software Engineer
Jan 2021 - Jan 2024
  Built services.

SKILLS
Kafka, Kubernetes, Docker
`, { now: AUDIT_NOW });
  assert.equal(facts.total_experience_years, 3);
  assert.equal(facts.total_experience_source, 'role_dates');
  assert.equal(facts.stated_experience_years, 10);
  assert.ok(facts.timeline_ambiguities.includes(
    'Resume states 10 years of experience; role dates add up to 3.0. The role dates are what is scored.'
  ));
});

test('a resume whose roles carry no dates uses the stated figure, and says where it came from', () => {
  const facts = parseResume(`
MEERA DAS
meera@example.com

SUMMARY
Operations lead with 8 years of experience in logistics.

EXPERIENCE
Acme Logistics — Operations Lead
  Ran the regional dispatch team.

SKILLS
Excel, SAP
`, { now: AUDIT_NOW });
  assert.equal(facts.total_experience_years, 8);
  assert.equal(facts.total_experience_source, 'stated');
  assert.equal(facts.stated_experience_years, 8);
});

test('parseTotalExperience reads the dates even when a sentence states otherwise', () => {
  const roles = [{ start_date: '2021-01', end_date: '2024-01' }];
  assert.equal(parseTotalExperience('Engineer with 10 years of experience.', roles), 3);
  assert.equal(parseTotalExperience('Engineer with 10 years of experience.', []), 10);
});

test('parseTotalExperience merges overlapping roles instead of adding them', () => {
  const roles = [
    { start_date: '2020-01', end_date: '2022-01' },
    { start_date: '2021-01', end_date: '2023-01' },
  ];
  assert.equal(parseTotalExperience('', roles), 3);
});

// ── Name and section extraction ────────────────────────────────────────────────

test('picks the name, not the email, phone, or a summary sentence', () => {
  assert.equal(parseName(['PRIYA NAIR', 'priya@example.com']), 'PRIYA NAIR');
  assert.equal(parseName(['priya@example.com', 'Priya Nair']), 'Priya Nair');
  assert.equal(parseName(['+91 98765 43210', 'Rahul Menon']), 'Rahul Menon');
  assert.equal(parseName(['experienced backend engineer seeking roles', 'Sara Khan']), 'Sara Khan');
});

// A two-column CV often puts its sidebar first, so the first header line can be
// the sidebar's own heading. "CONTACT" is one capitalised word, which is exactly
// what a name looks like to the shape checks, but it is not the name.
test('a section heading at the top of the header is never taken as the name', () => {
  const headings = [
    'CONTACT', 'CONTACT INFORMATION', 'PROFILE', 'SUMMARY', 'RESUME', 'CURRICULUM VITAE', 'CV',
    'OBJECTIVE', 'EXPERIENCE', 'EDUCATION', 'SKILLS', 'PERSONAL DETAILS', 'ABOUT ME',
  ];
  for (const heading of headings) {
    assert.equal(parseName([heading, 'Priya Sample']), 'Priya Sample', `${heading} was taken as the name`);
    assert.equal(parseName([`${heading}:`, 'Priya Sample']), 'Priya Sample', `${heading}: was taken as the name`);
    assert.equal(parseName([heading.toLowerCase().replace(/^./, (c) => c.toUpperCase()), 'Priya Sample']), 'Priya Sample');
  }
  assert.equal(parseName(['Contact Information :', 'PRIYA SAMPLE', 'priya.sample@example.com']), 'PRIYA SAMPLE');
  // Only headings: nothing is a name.
  assert.equal(parseName(['CONTACT', 'PERSONAL DETAILS']), null);
  // A real name that merely contains a heading word is still a name.
  assert.equal(parseName(['Profile Sample']), 'Profile Sample');
});

test('a two-column resume whose sidebar heading comes first still yields the name', () => {
  const facts = parseResume([
    'CONTACT',
    'priya.sample@example.com',
    '+91 90000 00005',
    'Priya Sample',
    '',
    'EXPERIENCE',
    'Example Corp — Software Engineer',
    'Jan 2020 - Present',
  ].join('\n'));
  assert.equal(facts.name, 'Priya Sample');
});

// A two-column CV with the dates in a narrow left column, top-aligned with a
// larger job-title line on the right. The date's baseline sits above the title's,
// so extraction emits the date as its OWN line and the header BELOW it, with
// nothing beside the dates and only the previous role's last bullet above them.
// The company and title must be read from below, not folded into the description.
function renderTwoColumnResume() {
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 54 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Helvetica').fontSize(18).text('Priya Sample', 54, 54);
    doc.fontSize(11).text('priya.sample@example.com | +91 90000 00005', 54, 80);
    doc.fontSize(13).text('EXPERIENCE', 54, 120);
    const roles = [
      ['Jan 2021 - Present', ['Senior Software Engineer, Example Labs'],
        ['Built the payments ledger service in Go and PostgreSQL.', 'Cut p99 latency of the settlement API by forty percent.']],
      ['Jun 2018 - Dec 2020', ['Software Engineer — Sample Systems Pvt Ltd, Pune'],
        ['Maintained the order pipeline in Java and Kafka.']],
      ['Jul 2016 - May 2018', ['Backend Developer', 'Placeholder Tech Solutions, Mumbai'],
        ['Wrote REST services in Node.js for the billing team.']],
    ];
    let y = 145;
    for (const [dates, header, bullets] of roles) {
      doc.fontSize(9).text(dates, 54, y, { width: 110 });
      doc.fontSize(11).text(header[0], 180, y + 9, { width: 360 });
      y += 25;
      for (const line of [...header.slice(1), ...bullets.map((b) => `• ${b}`)]) {
        doc.text(line, 180, y, { width: 360 });
        y += 16;
      }
      y += 10;
    }
    doc.end();
  });
}

test('a two-column resume with the dates above the header still yields company and title', async () => {
  const { extractPdf } = require('./pdf');
  const { text } = await extractPdf(await renderTwoColumnResume());
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // The fixture reproduces the layout: the dates are a line of their own, the
  // header is the next line.
  assert.equal(lines[lines.indexOf('Jan 2021 - Present') + 1], 'Senior Software Engineer, Example Labs');

  const roles = parseResume(text).work_experience;
  assert.equal(roles.length, 3);
  assert.deepEqual(roles.map((r) => [r.company, r.role, r.location || null]), [
    ['Example Labs', 'Senior Software Engineer', null],
    ['Sample Systems Pvt Ltd', 'Software Engineer', 'Pune'],
    ['Placeholder Tech Solutions', 'Backend Developer', 'Mumbai'],
  ]);
  // The header is a header, not the first sentence of the description.
  assert.equal(roles[0].description, 'Built the payments ledger service in Go and PostgreSQL. Cut p99 latency of the settlement API by forty percent.');
  assert.equal(roles[2].description, 'Wrote REST services in Node.js for the billing team.');
});

test('dates on their own line: the header below is read without inventing an employer', () => {
  const roleOf = (lines) => parseExperience(lines).map((r) => [r.company, r.role, r.location || null]);
  // A place under the "Title, Employer" line is not the employer.
  assert.deepEqual(roleOf(['Jan 2021 - Present', 'Data Analyst, Example Labs', 'Pune, India', '• Built dashboards.']),
    [['Example Labs', 'Data Analyst', null]]);
  // A title whose own comma is part of it, with the employer on the next line.
  assert.deepEqual(roleOf(['Jan 2021 - Present', 'Officer, Core Banking Support', 'Sample Bank Ltd', '• Ran settlements.']),
    [['Sample Bank Ltd', 'Officer, Core Banking Support', null]]);
  // A comma before the dash: the side naming a job is the title, whichever
  // separator comes first.
  assert.deepEqual(roleOf(['Jan 2021 - Present', 'Director, Sample Ventures Pvt Ltd | Pune', '• Ran the fund.']),
    [['Sample Ventures Pvt Ltd | Pune', 'Director', null]]);
  // A bare title with no employer line: the title is still recovered.
  assert.deepEqual(roleOf(['Jan 2021 - Present', 'Backend Developer', '• Wrote services in Node.js.']),
    [[null, 'Backend Developer', null]]);
  // A line below that names no job is left alone.
  assert.deepEqual(roleOf(['Jan 2021 - Present', 'Example Labs', '• Wrote services in Node.js.']),
    [[null, null, null]]);
  // The header ABOVE the dates still wins.
  assert.deepEqual(roleOf(['Example Labs — Backend Developer', 'Jan 2021 - Present', 'Data Analyst, Other Corp']),
    [['Example Labs', 'Backend Developer', null]]);
});

test('parses education degree, institution and year', () => {
  const entries = parseEducation(['B.Tech Computer Science, National Institute of Technology Trichy, 2018']);
  assert.equal(entries.length, 1);
  assert.match(entries[0].degree, /B\.Tech/i);
  assert.equal(entries[0].year, 2018);
});

test('parses a comma-separated skills line and strips a leading label', () => {
  const skills = parseSkills(['Languages: Python, Java, Go']);
  assert.deepEqual(skills, ['Python', 'Java', 'Go']);
});

test('detects internships as an employment type so junior roles count correctly', () => {
  const roles = parseExperience([
    'Acme Corp — Software Intern (Internship)',
    'Jun 2023 - Aug 2023',
    '  Built a reporting dashboard.',
  ]);
  assert.equal(roles.length, 1);
  assert.equal(roles[0].type, 'internship');
});

// ── PDF-shaped input ──────────────────────────────────────────────────────────
//
// pdfjs emits a blank line between every rendered line, so the immediate
// predecessor of a date line is usually "". Reading only that line would miss the
// employer name and file every candidate as having worked at a city.

const PDF_SHAPED = `
MEERA RAGHAVAN

Senior Backend Engineer · Bengaluru

EXPERIENCE

Zenith Payments — Senior Backend Engineer

June 2021 – Present · Bengaluru

•  Owned the settlement reconciliation service end to end.

Northwind Software — Backend Engineer

January 2019 – May 2021 · Pune

•  Built and maintained the billing service in Go.
`;

test('employer names survive blank lines between every line (real PDF extraction)', () => {
  const roles = parseResume(PDF_SHAPED).work_experience;

  assert.equal(roles.length, 2);
  assert.equal(roles[0].company, 'Zenith Payments');
  assert.equal(roles[0].role, 'Senior Backend Engineer');
  assert.equal(roles[1].company, 'Northwind Software');
});

test('a trailing location on the date line is never mistaken for the employer', () => {
  const roles = parseResume(PDF_SHAPED).work_experience;
  for (const role of roles) {
    assert.doesNotMatch(role.company, /Bengaluru|Pune/, `filed a city as the employer: ${role.company}`);
  }
});

test('dates still parse correctly from a PDF-shaped date line with a location suffix', () => {
  const roles = parseResume(PDF_SHAPED).work_experience;
  assert.equal(roles[0].start_date, '2021-06');
  assert.equal(roles[0].end_date, 'present');
  assert.equal(roles[1].start_date, '2019-01');
  assert.equal(roles[1].end_date, '2021-05');
});

test('a genuine one-line "Company — Role, City" heading still splits on the company', () => {
  // The common single-line format must keep working too.
  const roles = parseResume(`
EXPERIENCE
Acme Corp — Backend Engineer
2019 - 2021
  Did the work.
`).work_experience;
  assert.equal(roles[0].company, 'Acme Corp');
  assert.equal(roles[0].role, 'Backend Engineer');
});

test('a bare TECHNICAL heading is recognised as the skills section', () => {
    // The whole stack can sit under a bare "TECHNICAL" heading. Missing it parses as
    // zero skills, so any rubric rule targeting `skills` has nothing to read.
    const facts = parseResume([
        'FATIMA SHEIKH', '', 'EMPLOYMENT', '',
        'Deccan Bank — Assistant Manager', 'April 2019 – Present', '',
        'TECHNICAL', '', 'Java, PostgreSQL, Oracle, PL/SQL, shell scripting',
    ].join('\n'));
    assert.ok(facts.skills.includes('Java'), JSON.stringify(facts.skills));
    assert.ok(facts.skills.includes('PostgreSQL'), JSON.stringify(facts.skills));
});

test('an unrecognised heading does not leak its content into the section above', () => {
    // "OTHER" must end the section above it, or its prose is appended to SKILLS and
    // the candidate comes out with the skills "OTHER" and "reconciliation at scale".
    const facts = parseResume([
        'MEERA RAGHAVAN', '', 'SKILLS', '', 'Go, Java, PostgreSQL', '',
        'OTHER', '', 'Speaker at BangPypers 2023 on reconciliation at scale',
    ].join('\n'));
    assert.deepEqual(facts.skills, ['Go', 'Java', 'PostgreSQL']);
});

test('the candidate name is never mistaken for a section heading', () => {
    // A name is all-caps and two words — indistinguishable from a heading by
    // shape alone. Losing it is worse than any leakage.
    const facts = parseResume(['PRIYA NAIR', 'priya@example.com', '', 'EXPERIENCE', '', 'Acme — Engineer'].join('\n'));
    assert.equal(facts.name, 'PRIYA NAIR');
});

// ── The "title beside the dates, employer underneath" layout ────────────────────
// Read wrongly, every role has the job title stored as the employer, and later
// employers are the trailing words of the previous role's last bullet
// ("production launches.", "backlog.").
const TITLE_FIRST_RESUME = [
    'Ananya Rao', '',
    'AI Engineer — LLM Systems & Applied ML', '',
    'Bengaluru, Karnataka | +91 90000 00012 | ananya@example.com | github.com/ananyarao', '',
    'PROFESSIONAL EXPERIENCE', '',
    'Senior AI Engineer Aug 2024 – Present', '',
    'Finlytica Technologies Pvt. Ltd., Bengaluru', '',
    '• Owned the retrieval-augmented generation stack behind the policy assistant.', '',
    '• Served as on-call owner for AI services and mentored two juniors through their first', '',
    'production launches.', '',
    'Machine Learning Engineer Jul 2022 – Jul 2024', '',
    'Quantly Analytics, Pune', '',
    '• Built a document-classification pipeline over scanned insurance claims.', '',
].join('\n');

test('reads the employer from the line BELOW a dated job title', () => {
    const roles = parseExperience(splitSections(TITLE_FIRST_RESUME.split('\n')).experience);

    assert.equal(roles.length, 2);
    assert.equal(roles[0].company, 'Finlytica Technologies Pvt. Ltd.');
    assert.equal(roles[0].role, 'Senior AI Engineer');
    assert.equal(roles[0].location, 'Bengaluru');
    assert.equal(roles[0].start_date, '2024-08');
    assert.equal(roles[0].end_date, 'present');
});

test('the tail of the previous role’s bullet list is never recorded as an employer', () => {
    const roles = parseExperience(splitSections(TITLE_FIRST_RESUME.split('\n')).experience);

    assert.equal(roles[1].company, 'Quantly Analytics');
    assert.equal(roles[1].role, 'Machine Learning Engineer');
    assert.ok(!roles.some((r) => r.company === 'production launches.'), JSON.stringify(roles.map((r) => r.company)));
});

test('the employer line is not also swallowed into the description', () => {
    const roles = parseExperience(splitSections(TITLE_FIRST_RESUME.split('\n')).experience);
    assert.ok(!/Finlytica/.test(roles[0].description || ''), roles[0].description);
});

test('a long employer — role header line is still read as a header', () => {
    // 84 characters of pure header. A length-only test for "is this prose?" would throw
    // the employer away on exactly the resumes that spell the job title out.
    const roles = parseExperience([
        'Deccan Mercantile Bank — Assistant Manager, Technology (Payments Operations Systems)',
        'April 2019 – Present · Hyderabad',
        '• Owned the in-house reconciliation platform.',
    ]);
    assert.equal(roles[0].company, 'Deccan Mercantile Bank');
    assert.equal(roles[0].role, 'Assistant Manager, Technology (Payments Operations Systems)');
});

// ── A bare job title mid-EXPERIENCE is not an unknown section heading ───────────
// Measured on 236 resumes, 22 give a second or third role's title its own bare
// line — "Associate Product Manager", no company, no date on that line — with the
// employer and dates on the line below. To looksLikeHeading that is a short,
// title-case, unpunctuated line; read as an UNKNOWN section heading it would close
// EXPERIENCE right there and silently drop every role beneath it, and with them
// total_experience_years.
test('a bare job title mid-EXPERIENCE does not close the section and orphan the roles below it', () => {
    // A bare title line, then employer, location and dates combined on the line
    // below with a middot separator. Company and role are checked here too, not only
    // the section boundary.
    const sections = splitSections([
        'EXPERIENCE',
        'Product Manager — Lending Platform',
        'Kissht · Mumbai · Jan 2025 – Present',
        'Own the underwriting decisioning surface.',
        'Associate Product Manager',
        'Kissht · Mumbai · Aug 2024 – Dec 2024',
        'Owned the repayment reminder system.',
        'Software Engineer — Backend',
        'Cred · Bengaluru · Jul 2022 – Jul 2024',
        'Built the rewards ledger service.',
    ]);

    // Must stay empty: roles 2 and 3 would land here if a bare title closed EXPERIENCE.
    assert.deepEqual(sections.unrecognised, undefined);

    const roles = parseExperience(sections.experience);
    assert.equal(roles.length, 3);
    assert.equal(roles[0].start_date, '2025-01');
    assert.equal(roles[0].end_date, 'present');
    assert.equal(roles[0].role, 'Product Manager — Lending Platform');
    assert.ok(/Kissht/.test(roles[0].company), JSON.stringify(roles[0]));
    assert.equal(roles[1].start_date, '2024-08');
    assert.equal(roles[1].end_date, '2024-12');
    assert.equal(roles[1].role, 'Associate Product Manager');
    assert.ok(/Kissht/.test(roles[1].company), JSON.stringify(roles[1]));
    assert.equal(roles[2].start_date, '2022-07');
    assert.equal(roles[2].end_date, '2024-07');
    assert.equal(roles[2].role, 'Software Engineer — Backend');
    assert.ok(/Cred/.test(roles[2].company), JSON.stringify(roles[2]));
});

test('a multi-employer career of bare job titles does not parse to zero roles', () => {
    // Every role is introduced by a bare title. If the FIRST one closed EXPERIENCE,
    // the section would end before any role was recorded, giving zero roles and
    // total_experience_years=undefined.
    const facts = parseResume([
        'Priya Menon', '',
        'EXPERIENCE', '',
        'Senior Product Manager', '',
        'Vantage Fintech · Bengaluru · Jan 2023 – Present', '',
        'Owned the lending product line.', '',
        'Product Manager', '',
        'Northbridge Payments · Pune · Jun 2020 – Dec 2022', '',
        'Owned merchant onboarding.', '',
        'Associate Product Manager', '',
        'Northbridge Payments · Pune · Jul 2018 – May 2020', '',
        'Supported the pricing team.',
    ].join('\n'));

    assert.equal(facts.work_experience.length, 3);
    assert.notEqual(facts.total_experience_years, undefined);
    // 2018-07 .. present is at least this many years, whatever "present" resolves
    // to — the point is a number came out at all, not that it stayed undefined.
    assert.ok(facts.total_experience_years > 5, facts.total_experience_years);
});

test('a bare job title heading exemption is scoped to the experience section, not education', () => {
    // looksLikeHeading is not blunted generally — only a bare TITLE-shaped line while
    // already inside EXPERIENCE is spared. An institution name outside that section
    // still closes a section.
    const sections = splitSections([
        'EDUCATION',
        'B.Tech, Computer Science',
        'Manager Training Institute',
        '2016 - 2020',
    ]);
    assert.ok(Array.isArray(sections.unrecognised) && sections.unrecognised.length > 0);
});

// ── "CAREER HISTORY" is an experience heading ────────────────────────────────
// If SECTION_PATTERNS.experience misses it and no earlier heading matched, the
// entire employment history stays inside `header` and parseExperience never sees
// it: roles=0, total_experience_years=undefined.
test('CAREER HISTORY is recognised as the experience section heading', () => {
    const sections = splitSections([
        'Arjun Sample-Northfield',
        'CAREER HISTORY',
        'Director, Systems Engineering — Packet Transport',
        'Juniper Networks, Plano, TX',
        'Led a 41-person systems engineering organisation.',
    ]);
    assert.ok(
        sections.experience.some((l) => /Director, Systems Engineering/.test(l)),
        JSON.stringify(sections)
    );
});

// ── "MY JOURNEY" is an experience heading ────────────────────────────────────
// Some resumes use narrative headings: SUMMARY / WHAT I BRING / MY JOURNEY /
// LEARNING PATH instead of the usual SUMMARY / SKILLS / EXPERIENCE / EDUCATION.
// "MY JOURNEY" is the one that introduces the roles. "WHAT I BRING" is the skills
// heading (it lists tools, not roles) and stays unrecognised — adding it to
// SECTION_PATTERNS.experience would misfile a skills list as a job.
test('MY JOURNEY is recognised as the experience section heading', () => {
    const sections = splitSections([
        'SUMMARY',
        'Generative AI engineer with two years of experience.',
        'WHAT I BRING',
        'Generative AI, Python, LangChain, OpenAI API',
        'MY JOURNEY',
        'Generative AI Engineer — Featherstone AI',
        'Jul 2024 – Present | Hyderabad',
        '  Deployed a RAG-based assistant for an enterprise client.',
        'LEARNING PATH',
        'B.Tech CSE — Lakeview Institute of Technology',
    ]);
    assert.ok(
        sections.experience.some((l) => /Generative AI Engineer/.test(l)),
        JSON.stringify(sections)
    );
    // "WHAT I BRING" is a skills heading on this resume, not an experience one —
    // its content must not be swept into `experience`.
    assert.ok(
        !sections.experience.some((l) => /LangChain/.test(l)),
        JSON.stringify(sections)
    );

    const roles = parseExperience(sections.experience);
    assert.equal(roles.length, 1);
    assert.equal(roles[0].start_date, '2024-07');
    assert.equal(roles[0].end_date, 'present');
});

// ── "Bare title, then Company · City · Date" keeps company and role apart ───────
// A role's title on its own bare line, then the employer/city/date combined on the
// line below with a middot or comma separator. The default reading ("no separator
// on the dated line -> previous line is the company, dated-line leftover is the
// role") assumes the layout the OTHER way around ("Zenith Payments" over "Backend
// Engineer  2021-06 to Present") and would transpose the two fields here. Decided
// the same way as the dash split: only when exactly one side names a job.
test('a bare title line over "Company · City · Date" is not swapped', () => {
    const roles = parseExperience([
        'Associate Product Manager',
        'Urban Company · Gurugram · Jul 2022 – Aug 2023',
        '  Owned the customer booking flow.',
    ]);
    assert.equal(roles[0].role, 'Associate Product Manager');
    assert.ok(
        /Urban Company/.test(roles[0].company),
        JSON.stringify(roles[0])
    );
});

test('a bare title line over "Company, City | Date" (comma/pipe variant) is not swapped', () => {
    // The same bare-title-then-employer-line shape, but the employer/city
    // separator is a comma and the date is set off with a pipe rather than a
    // middot. The comma inside the dated line must not be read as a company/role
    // separator before the previous line is consulted: that would discard the real
    // title and file the city as the role.
    const roles = parseExperience([
        'Transport Systems Architect',
        'Oldwell Legacy Systems Group → Newell Communications, Ottawa | 09/2019 – present',
        '  Own the behavioural specification for the transceiver module family.',
    ]);
    assert.equal(roles[0].role, 'Transport Systems Architect');
    assert.ok(
        /Newell Communications/.test(roles[0].company),
        JSON.stringify(roles[0])
    );
    assert.equal(roles[0].location, 'Ottawa');
});

// ── That rule is scoped to a BARE title line, not a combined one ───────────────
// Here the line above names both the role AND the company; the dated line below
// carries only a location ("Bengaluru (Hybrid)"), no employer at all. Judging the
// shape by the absence of a role word on the dated line would make the location the
// company. A place with its work mode in brackets is recognised as a place
// (isLocationOnly), so the dated line contributes only the location and the
// combined line above is split the way every other "Role — Company" line is.
test('a "Role — Company" combined line over a place with a work mode reads title, company and location', () => {
    const roles = parseExperience([
        'Senior Software Engineer — Northwind',
        'Bengaluru (Hybrid) | March 2022 – Present',
        '  Own the catalog ingestion and quality service.',
    ]);
    assert.equal(roles[0].company, 'Northwind');
    assert.equal(roles[0].role, 'Senior Software Engineer');
    assert.equal(roles[0].location, 'Bengaluru (Hybrid)');
});

// "Title, Company (City)" beside the dates is title first, although the first side
// of a comma is the employer for "Acme Corp, Bengaluru".
test('"Title, Company (City)" beside the dates is title first', () => {
    const roles = parseExperience(['Senior Backend Engineer, Verdant Systems (Chennai) Jul 2024 – Present']);
    assert.equal(roles[0].role, 'Senior Backend Engineer');
    assert.equal(roles[0].company, 'Verdant Systems');
    assert.equal(roles[0].location, 'Chennai');
});

test('a title with its own comma keeps it: "Tech Lead, Backend, Company (City)"', () => {
    const roles = parseExperience(['Tech Lead, Backend, Zephyrix Systems (Pune) 2024-09 – Present']);
    assert.equal(roles[0].role, 'Tech Lead, Backend');
    assert.equal(roles[0].company, 'Zephyrix Systems');
    assert.equal(roles[0].location, 'Pune');
});

test('"Title, Company, City" beside the dates is title, company, location', () => {
    const roles = parseExperience(['2021-11 – 2024-07 Software Engineer, Zenvoy Labs, Noida']);
    assert.equal(roles[0].role, 'Software Engineer');
    assert.equal(roles[0].company, 'Zenvoy Labs');
    assert.equal(roles[0].location, 'Noida');
});

test('a one-word title keeps the comma that follows it ("Officer, Core Banking Support")', () => {
    const roles = parseExperience(['Officer, Core Banking Support Jan 2021 – Present']);
    assert.notEqual(roles[0].company, 'Core Banking Support');
});

test('a technology list under the header is the role\'s stack, never its company', () => {
    const roles = parseExperience([
        'Senior Software Engineer, Inkwell Software (Kolkata) July 2024 – Present',
        'NestJS, TypeScript, PostgreSQL, MongoDB, Redis, Kafka, Go',
        '• Own the points and rewards service for a loyalty platform.',
    ]);
    assert.equal(roles[0].company, 'Inkwell Software');
    assert.deepEqual(roles[0].stack, ['NestJS', 'TypeScript', 'PostgreSQL', 'MongoDB', 'Redis', 'Kafka', 'Go']);
    // The line stays in the description too: everything that reads it still sees it.
    assert.match(roles[0].description, /^NestJS, TypeScript, PostgreSQL/);
});

test('a company line is not mistaken for a stack, and a role without one has no stack field', () => {
    const roles = parseExperience([
        'Backend Engineer', 'Quantly Analytics, Pune', 'Jan 2020 – Dec 2022', '• Built the billing service.',
    ]);
    assert.equal('stack' in roles[0], false);
});

test('a stack that wraps onto a second line is one stack', () => {
    const roles = parseExperience([
        'Senior Software Engineer, Marlow Commerce (Bengaluru) Mar \'25 – Present',
        'Node 22, NestJS 11, TypeScript 5,',
        'Jest, kafkajs, Jenkins, EKS',
        '• Build and maintain services.',
    ]);
    assert.deepEqual(roles[0].stack, ['Node 22', 'NestJS 11', 'TypeScript 5', 'Jest', 'kafkajs', 'Jenkins', 'EKS']);
});

// "Acme Systems, Pune" has the shape of "City, Region". Filing it as a location
// would cost the role its employer.
test('"Company, City | dates" under a title line is the employer and its city', () => {
    const roles = parseExperience([
        'Senior Backend Engineer, Payments Platform',
        'Acme Systems, Pune | 03/2020 – 05/2022',
        '• Built the settlement service.',
    ]);
    assert.equal(roles[0].company, 'Acme Systems');
    assert.equal(roles[0].location, 'Pune');
    assert.equal(roles[0].role, 'Senior Backend Engineer, Payments Platform');
});

test('"City, Region" beside the dates is still only a location', () => {
    const roles = parseExperience(['Pune, Maharashtra  Jan 2020 – Dec 2022', 'Acme Corp']);
    assert.equal(roles[0].location, 'Pune, Maharashtra');
});

test('a bullet and a printed tenure after the range are not part of the header', () => {
    const roles = parseExperience([
        'Data Analyst (Junior) — Beta Corp',
        'Pune • Mar 2022 – Present (2 yrs 1 mo)',
        '• Built dashboards.',
    ]);
    assert.equal(roles[0].company, 'Beta Corp');
    assert.equal(roles[0].role, 'Data Analyst (Junior)');
    assert.equal(roles[0].location, 'Pune');
});

test('a job title keeps everything after its own comma', () => {
    const roles = parseExperience(['Deccan Mercantile Bank — Officer, Core Banking Support', 'June 2016 – March 2019']);
    assert.equal(roles[0].role, 'Officer, Core Banking Support');
});

test('a parenthesised job title keeps its closing bracket', () => {
    const roles = parseExperience(['Software Engineer (Backend) Jul 2021 – Jun 2022', 'Quantly Analytics, Pune']);
    assert.equal(roles[0].role, 'Software Engineer (Backend)');
});

test('the employer above the dates still wins — the common layout is untouched', () => {
    const roles = parseExperience(['Zenith Payments — Backend Engineer', '2021-06 to Present', '  Owned reconciliation.']);
    assert.equal(roles[0].company, 'Zenith Payments');
    assert.equal(roles[0].role, 'Backend Engineer');
});

// ── Education detail the intake forms ask for ───────────────────────────────────
test('parses field of study and grade out of an education line', () => {
    const entries = parseEducation([
        'B.Tech, Computer Science and Engineering — National Institute of Technology, Surathkal, 2021. CGPA 8.7/10.',
    ]);
    assert.equal(entries[0].degree, 'B.Tech');
    assert.equal(entries[0].fieldOfStudy, 'Computer Science and Engineering');
    assert.equal(entries[0].institution, 'National Institute of Technology');
    assert.equal(entries[0].year, 2021);
    assert.equal(entries[0].grade, '8.7/10');
});

test('field of study is read from the degree phrase itself when there is no separate part', () => {
    const entries = parseEducation(['B.Tech Computer Science, National Institute of Technology Trichy, 2018']);
    assert.match(entries[0].degree, /B\.Tech/i);
    assert.equal(entries[0].fieldOfStudy, 'Computer Science');
});

test('a missing grade is absent rather than invented', () => {
    const entries = parseEducation(['B.Sc Physics, Fergusson College, 2015']);
    assert.equal(entries[0].grade, undefined);
});

// ── Projects ───────────────────────────────────────────────────────────────────
test('parses a projects section that was previously discarded', () => {
    const facts = parseResume([
        'ANANYA RAO', '',
        'SELECTED PROJECTS & OPEN SOURCE', '',
        'rag-eval-kit (github.com/ananyarao/rag-eval-kit) — open-source harness for regression-testing RAG',
        'pipelines. Used by three companies in production.',
        'Contributor to Hugging Face peft — merged two PRs improving LoRA adapter merge behaviour.',
    ].join('\n'));

    assert.equal(facts.projects.length, 2);
    assert.equal(facts.projects[0].name, 'rag-eval-kit');
    assert.match(facts.projects[0].description, /open-source harness/);
    assert.match(facts.projects[0].description, /Used by three companies/, 'a wrapped line joins the entry above it');
    assert.equal(facts.projects[1].name, 'Contributor to Hugging Face peft');
});

test('a projects heading does not leak its content into skills', () => {
    const facts = parseResume([
        'ANANYA RAO', '',
        'SKILLS', '', 'Python, Go, PostgreSQL', '',
        'SELECTED PROJECTS & OPEN SOURCE', '',
        'rag-eval-kit — a harness. 1.2k stars, used by three companies in production.',
    ].join('\n'));

    assert.deepEqual(facts.skills, ['Python', 'Go', 'PostgreSQL']);
    assert.ok(!facts.skills.includes('stars'));
});

test('labelled technologies attach to the project above them', () => {
    const entries = parseProjects(['Ledger Reconciler — matches bank files nightly.', 'Tech: Go, PostgreSQL, Kafka']);
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].technologies, ['Go', 'PostgreSQL', 'Kafka']);
});

// ── Which side of the dash is the employer ────────────────────────────────────
//
// Both conventions are common and a dash carries no order of its own. Assuming
// employer-first misfiled 28 of 31 roles measured across ten resumes: a recruiter
// then reads that a candidate works at a company called "Senior Product Manager",
// and every rule reasoning about employer context is reading a title.

test('title-first: "Senior Product Manager — Vantage Fintech Pvt Ltd" reads the right way round', () => {
  const roles = parseExperience(['Senior Product Manager — Vantage Fintech Pvt Ltd, Chennai', '2022 – Present']);
  assert.equal(roles[0].role, 'Senior Product Manager');
  assert.equal(roles[0].company, 'Vantage Fintech Pvt Ltd');
});

test('employer-first still reads the right way round', () => {
  // The employer-first shape must keep working too.
  const roles = parseExperience(['Zenith Payments — Backend Engineer', '2021-06 to Present']);
  assert.equal(roles[0].company, 'Zenith Payments');
  assert.equal(roles[0].role, 'Backend Engineer');
});

test('a seniority abbreviation counts as a job title', () => {
  // "VP of Product" contains none of the title NOUNS, so without the seniority
  // abbreviations it would read as a company name.
  const roles = parseExperience(['VP of Product — Orbit Financial Technologies, Gurugram', '2021 – Present']);
  assert.equal(roles[0].role, 'VP of Product');
  assert.equal(roles[0].company, 'Orbit Financial Technologies');
});

test('a job title containing its own comma survives the split', () => {
  // The comma is deliberately excluded from orientation detection: it is the one
  // separator whose order IS conventional, and "Officer, Core Banking Support" is
  // a single title that happens to contain one.
  const roles = parseExperience(['Deccan Mercantile Bank — Officer, Core Banking Support', 'June 2016 – March 2019']);
  assert.equal(roles[0].company, 'Deccan Mercantile Bank');
  assert.equal(roles[0].role, 'Officer, Core Banking Support');
});

test('when BOTH sides name a job, the original order is left alone', () => {
  // "Senior Product Manager (Freelance) — Independent Consultant" is genuinely
  // ambiguous: for a freelancer the second half is both a title and the de-facto
  // employer. Guessing would be worse than being predictable.
  const roles = parseExperience(['Senior Product Manager (Freelance/Contract) — Independent Consultant, Dubai', '04/2023 – Present']);
  assert.equal(roles[0].company, 'Senior Product Manager (Freelance/Contract)');
});

// Without `certifications` in parseResume's output, every rule targeting it reads
// an absent section and can only come back needs_review.

test('a certifications section reaches the facts the scorer is sent', () => {
  const facts = parseResume(`
ANAND KRISHNAN
anand@example.com

EXPERIENCE
Meridian Bank — Credit Analyst
2019-04 to Present
  Owned the receivables reconciliation workflow.

CERTIFICATIONS
Certified Associate of the Indian Institute of Bankers (JAIIB)
AWS Certified Solutions Architect – Associate, 2022
`);
  assert.deepEqual(facts.certifications, [
    'Certified Associate of the Indian Institute of Bankers (JAIIB)',
    'AWS Certified Solutions Architect – Associate, 2022',
  ]);
});

test('a labelled certifications list splits on its own commas', () => {
  assert.deepEqual(
    parseCertifications(['Certifications: AWS SAA, PMP, Certified Scrum Master']),
    ['AWS SAA', 'PMP', 'Certified Scrum Master']
  );
});

test('a bare certification line is one claim, not two', () => {
  // "Chartered Accountant, ICAI" is a credential and the body that issued it.
  // Splitting it would hand the scorer a certification nobody claimed.
  assert.deepEqual(
    parseCertifications(['Chartered Accountant, ICAI']),
    ['Chartered Accountant, ICAI']
  );
});

test('semicolons and pipes separate certifications wherever they appear', () => {
  assert.deepEqual(
    parseCertifications(['CFA Level II; FRM Part 1 | Six Sigma Green Belt']),
    ['CFA Level II', 'FRM Part 1', 'Six Sigma Green Belt']
  );
});

test('bullets and a bare year are not certifications of their own', () => {
  assert.deepEqual(
    parseCertifications(['• PMP', '2021', '  ', '— CSM']),
    ['PMP', 'CSM']
  );
});

test('the same certification listed twice is recorded once', () => {
  assert.deepEqual(parseCertifications(['PMP', 'PMP']), ['PMP']);
});

test('a resume with no certifications section has no certifications field', () => {
  const facts = parseResume(FULL_RESUME);
  assert.equal('certifications' in facts, false);
});

test('a LICENSES heading fills the same field', () => {
  const facts = parseResume(`
RAVI IYER

EXPERIENCE
Apex Logistics — Operations Lead
2020-01 to Present
  Ran the dispatch desk.

LICENSES
Commercial Pilot Licence (DGCA)
`);
  assert.deepEqual(facts.certifications, ['Commercial Pilot Licence (DGCA)']);
});

// A two-column resume whose sidebar starts with a section heading has an EMPTY
// header block (nothing precedes the first heading), so the name has to be found
// right above the contact line further down.
test('with an empty header block, the name is the line directly above the contact line', () => {
  const facts = parseResume([
    'TECHNICAL SKILLS',
    'Java • Spring Boot • Kafka',
    'EDUCATION',
    'B.Tech, Example Institute of Technology, 2019',
    'Asha Rao',
    '+91 98765 43210 | asha.rao@example.test',
    'EXPERIENCE',
    'Senior Engineer — Northwind Labs',
    'Jan 2020 – Present',
  ].join('\n'));
  assert.equal(facts.name, 'Asha Rao');
});

test('the line above the contact line may be separated from it by a job title', () => {
  const facts = parseResume('SKILLS\nJava, Kafka\nASHA RAO\nSenior Software Engineer\nasha.rao@example.test\n');
  assert.equal(facts.name, 'ASHA RAO');
});

test('the fallback never returns a heading, job title, skill list, company or school as the name', () => {
  for (const above of [
    'EXPERIENCE',
    'PROJECTS',
    'Contact',
    'Senior Software Engineer',
    'Java, Spring Boot, Kafka',
    'Java • Spring Boot',
    'Northwind Technologies Pvt Ltd',
    'Example Institute of Technology',
    'B.Tech Computer Science',
    'Pune, Maharashtra',
  ]) {
    const facts = parseResume(`SKILLS\nGit\n${above}\n+91 98765 43210 | asha.rao@example.test\n`);
    assert.equal(facts.name, undefined, `"${above}" was taken as the name`);
  }
});

// A CONTACT block's "[pin] Pune, Maharashtra" line reads "Pune, Maharashtra" once
// its icon is gone, and starts with a capital. A place is never the name.
test('parseName skips a "City, Region" or two-word-city line above the name', () => {
  for (const place of ['Pune, Maharashtra', 'Bengaluru, Karnataka', 'Navi Mumbai', 'New Delhi', 'Pune, India']) {
    const facts = parseResume(`CONTACT\n${place}\n+91 98765 43210\nasha.rao@example.test\nAsha Rao\nSoftware Engineer\n`
      + 'EXPERIENCE\nSoftware Engineer, Northwind Labs, 2021 - Present\n');
    assert.equal(facts.name, 'Asha Rao', place);
  }
});

test('parseName still returns a one-word name and a name followed by a credential', () => {
  assert.equal(parseResume('Karthik\nkarthik@example.test\nEXPERIENCE\nEngineer, Northwind, 2020 - 2022\n').name, 'Karthik');
  assert.equal(parseResume('Asha Rao, MBA\nasha.rao@example.test\nEXPERIENCE\nAnalyst, Northwind, 2020 - 2022\n').name, 'Asha Rao');
});

// The empty-header fallback must not return a skill, a school, a company, a
// project title or a referee just because that line sits directly above the first
// contact line, and it must recognise "+91 98765 43210"-style phones.
test('the empty-header fallback reads grouped phone formats as the contact line', () => {
  for (const phone of ['+91 98765 43210', '+91-98765-43210', 'Phone: +91 98765 43210']) {
    const facts = parseResume(`TECHNICAL SKILLS\nJava, Kafka\nASHA RAO\n${phone}\nasha.rao@example.test\n`);
    assert.equal(facts.name, 'ASHA RAO', phone);
  }
  // Name / title / phone with no email is also an employer's shape ("Acme
  // Retail / Store Manager / Tel: ..."), so a phone-only contact line does not
  // vouch for the line above the title.
  const titled = parseResume('SKILLS\nJava\nASHA RAO\nData Analyst\n+91 98765 43210\n');
  assert.equal(titled.name, undefined, 'job title between the name and a phone-only contact');
});

// Nor may the fallback return a referee under a non-standard heading, or an
// employer from the experience section.
test('the empty-header fallback needs the email to spell the name, and skips any references block', () => {
  const cases = {
    employer: 'SKILLS\nJava, SQL\nEXPERIENCE\nAcme Retail\nStore Manager\nTel: 080 2567 8901\nJan 2020 - Present\n',
    refereeDetails: 'SKILLS\nJava\nREFERENCE DETAILS\nRohan Mehta\nProject Manager\n+91 91234 56780\n',
    refereeEmail: 'SKILLS\nJava\nACADEMIC REFERENCES\nRohan Mehta\nrohan.mehta@example.test\n',
    refereeThenCandidate: 'SKILLS\nTally\nLANGUAGES\nEnglish\nREFERENCE DETAILS\nRohan Mehta\nFinance Manager\n+91 91234 56780\n'
      + 'Asha Rao\nasha.rao@example.test | +91 98765 43210\nEXPERIENCE\nAccounts Executive, Example Retail, Apr 2019 - Present\n',
    unrelatedEmail: 'SKILLS\nJava\nRohan Mehta\nops@northwind.example.test\n',
  };
  for (const [kind, text] of Object.entries(cases)) {
    assert.equal(parseResume(text).name, undefined, kind);
  }
  assert.equal(parseResume('SKILLS\nJava\nASHA RAO\nData Analyst\nasharao91@example.test\n').name, 'ASHA RAO');
});

// Extraction turns a leading icon glyph into "| ", so "[pin] Bengaluru" above the
// name is recognisable as a contact field and does not become the name.
test('an icon-led place line above the name is never the name', () => {
  const { normaliseExtractedText } = require('./extract');
  const PIN = '\uF041'; const PHONE = '\uF095'; const MAIL = '\uF0E0';
  const contactFirst = (place) => `CONTACT\n${PHONE} +91 98765 43210\n${MAIL} asha.rao@example.test\n${PIN} ${place}\n`
    + 'ASHA RAO\nSoftware Engineer\nEXPERIENCE\nSoftware Engineer, Northwind Labs, Mar 2021 - Present\n';
  for (const place of ['Bengaluru, KA', 'Bengaluru', 'Pune, Maharashtra, India']) {
    assert.equal(parseResume(normaliseExtractedText(contactFirst(place))).name, 'ASHA RAO', place);
  }
  const above = `${PIN} Mumbai, MH\nAsha Rao\nasha.rao@example.test\nEXPERIENCE\nAnalyst, Northwind, 2020 - 2022\n`;
  assert.equal(parseResume(normaliseExtractedText(above)).name, 'Asha Rao');
  // Sections and roles still read through the marker.
  const iconHeadings = normaliseExtractedText(`Asha Rao\n${MAIL} asha.rao@example.test\n\uF0B1 EXPERIENCE\n`
    + `Software Engineer, Northwind Labs\n\uF073 Mar 2021 - Present ${PIN} Mumbai, MH\n`);
  const facts = parseResume(iconHeadings);
  assert.equal(facts.name, 'Asha Rao');
  assert.equal(facts.work_experience.length, 1);
  assert.equal(facts.work_experience[0].start_date, '2021-03');
  assert.equal(facts.work_experience[0].location, 'Mumbai, MH');
});

test('the empty-header fallback never returns a skill, school, company, project or referee', () => {
  for (const above of [
    'Spring Boot', 'Machine Learning', 'React Native', 'Google Cloud', 'Aws Certified',
    'St Xavier High School', 'Delhi Public School', 'Saint Xavier High',
    'Acme Retail', 'Smart Attendance',
  ]) {
    const facts = parseResume(`SKILLS\nGit\n${above}\n+91 98765 43210 | asha.rao@example.test\n`);
    assert.equal(facts.name, undefined, `"${above}" was taken as the name`);
  }
  const referee = parseResume('OBJECTIVE\nTo work in a growth-oriented firm.\nEDUCATION\nB.Tech CSE 2019\n'
    + 'REFERENCES\nRohan Mehta\nrohan.mehta@example.test\n');
  assert.equal(referee.name, undefined, 'referee');
  const refereeTitled = parseResume('SKILLS\nJava\nREFERENCES\nKaran Shah\nProject Manager\n+91 91234 56780\n');
  assert.equal(refereeTitled.name, undefined, 'referee with a title');
  const roll = parseResume('EDUCATION\nDelhi Public School\nRoll Number 20211045678\nSKILLS\nJava\n');
  assert.equal(roll.name, undefined, 'a roll number is not a contact line');
});

// A sidebar that ends "REFERENCES / Available on request" must not swallow the
// main column's name and contact block, or the empty-header fallback has no
// contact line to stand on.
test('the empty-header fallback reads the name after a references-on-request sidebar', () => {
  const cases = {
    profile: 'SKILLS\nTally\nExcel\nREFERENCES\nAvailable on request\nASHA RAO\nAccounts Executive\n'
      + 'asha.rao@example.test | +91 98765 43210\nPROFILE\nAccounts executive with five years in retail.\n',
    professionalSummary: 'SKILLS\nTally\nExcel\nREFERENCES\nAvailable upon request\nASHA RAO\nasha.rao@example.test\n'
      + '+91 98765 43210\nPROFESSIONAL SUMMARY\nAccounts executive with five years in retail.\n',
  };
  for (const [kind, text] of Object.entries(cases)) {
    assert.equal(parseResume(text).name, 'ASHA RAO', kind);
  }
  // A referee named under the heading is still not the candidate.
  assert.equal(parseResume('SKILLS\nTally\nREFERENCES\nRohan Mehta\nrohan.mehta@example.test\n').name, undefined);
});


// ── The stated claim, in the phrasings resumes actually use ───────────────────────────────────────
//
// "10 years in backend development", "Over 8 years building distributed systems" and "10+ years working
// with Java" are claims just like "N years of experience". Each must be labelled as one, so the
// "(resume states N)" note can be raised beside the dated figure.

const inSummary = (sentence) => parseStatedExperience(sentence, { summaryText: sentence });

test('stated claim: the summary phrasings a resume uses beyond "N years of experience"', () => {
  const cases = [
    ['Lead engineer with 10 years in backend development using Java and Spring Boot.', 10],
    ['Over 8 years building distributed systems for payments.', 8],
    ['10+ years working with Java and Kafka.', 10],
    ['Engineer with 6.5 years of professional experience in fintech.', 6.5],
    ['Experience: 6 years across backend and data platforms.', 6],
    ['Backend developer with more than 12 years as an individual contributor.', 12],
    ['Software engineer, 7 yrs hands-on experience with Python.', 7],
  ];
  for (const [sentence, years] of cases) assert.equal(inSummary(sentence), years, sentence);
});

test('stated claim: the strict phrase still counts anywhere in the resume, the loose ones only in the summary', () => {
  assert.equal(parseStatedExperience('Some text. 9 years of experience in payments.'), 9);
  assert.equal(parseStatedExperience('Lead engineer with 10 years in backend development.'), null, 'no summary given: strict phrase only');
  assert.equal(parseStatedExperience('Built for 5 years in production at Acme.', { summaryText: 'Backend engineer, Java.' }), null,
    'a duration in a role bullet is not the total, and only the summary may state one loosely');
});

test('stated claim: durations that are not a career total are not read as one', () => {
  for (const sentence of [
    'Led a 5 years old migration programme.',
    'Certified in 3 years of Azure training.',
    'Age 34 years, married.',
    'Two years ago I moved to Pune.',
    'Owned a 24/7 service for 2 years at Acme.',
  ]) assert.equal(inSummary(sentence), null, sentence);
});

test('stated claim: through parseResume, the loose phrasing is named beside the dated figure', () => {
  const facts = parseResume(`
VIKRAM TEST
vikram@example.com

SUMMARY
Lead engineer with 10 years in backend development using Java.

EXPERIENCE
Acme Corp — Software Engineer
Jan 2014 - Jan 2026
  Built services.

SKILLS
Java
`, { now: AUDIT_NOW });
  assert.equal(facts.stated_experience_years, 10);
  assert.equal(facts.total_experience_years, 12);
  assert.ok(facts.timeline_ambiguities.some((a) => /^Resume states 10 years of experience; role dates add up to 12\.0/.test(a)));
});

// ── The name is never a city, and the email picks it out of a sidebar CV ───────
// A two-column CV extracts its sidebar first: email, phone, CITY, links, then the
// skills and education blocks, and only then the real name above the headline. The
// header block is just the sidebar, whose one capitalised word is the city.
const SIDEBAR_CV = `tarasingh@example.com
+91 58526 32056
Chandigarh
linkedin.com/in/tara-singh

SKILLS
Backend: Node.js 18/20, TypeScript, NestJS 9/10, Express

EDUCATION
B.E., Electronics and Communication Engineering,
IIIT Allahabad
2018 - 2022 | CGPA 8.4/10

Tara Singh
Backend Engineer | Node.js, NestJS, Kafka

SUMMARY
3.5 years on event pipelines in Node.js and NestJS.

EXPERIENCE
Backend Engineer, Xylo Solutions (Chandigarh) Nov 2024 – Present
Node.js 20, NestJS 10, Kafka (MSK), MQTT, PostgreSQL, Redis
• Own the telemetry ingestion path.
`;

test('a bare city in the contact block is not the name; the line the email spells is', () => {
  assert.equal(parseResume(SIDEBAR_CV, { now: AUDIT_NOW }).name, 'Tara Singh');
});

test('parseName skips a bare known city, state or country', () => {
  for (const place of ['Indore', 'Noida', 'Bengaluru', 'Kochi', 'Pune', 'Tamil Nadu', 'Pune, Maharashtra, India']) {
    assert.equal(parseName([place]), null, place);
    assert.equal(parseName([place, 'Priya Nair']), 'Priya Nair', place);
  }
});

test('a one-word real name still reads as the name', () => {
  assert.equal(parseName(['Karthik']), 'Karthik');
});

test('with no email to check, the header name stands', () => {
  const cv = 'PRIYA NAIR\nBackend engineer\n\nEXPERIENCE\nZenith Payments — Backend Engineer\n2021-06 to Present\n';
  assert.equal(parseResume(cv, { now: AUDIT_NOW }).name, 'PRIYA NAIR');
});

test('the header name that the email spells is kept even when another line also reads as a name', () => {
  const cv = 'Nisha Pillai\nnisha.pillai7@example.com | +91 90000 00012\n\nSKILLS\nNode.js, Go\n\nReferee\nRavi Kumar\n';
  assert.equal(parseResume(cv, { now: AUDIT_NOW }).name, 'Nisha Pillai');
});

test('a header line that is prose, not a name, loses to the line the email spells', () => {
  const cv = 'Dedicated and driven engineer who loves shipping\nasha.rao@example.com\n\nAsha Rao\nBackend Engineer\n';
  assert.equal(parseResume(cv, { now: AUDIT_NOW }).name, 'Asha Rao');
});

// ── OCR typography in dates ───────────────────────────────────────────────────
test('findDateRange reads a curly-apostrophe year ("Dec ‘22 — Jun ’25")', () => {
  const range = findDateRange('Software Engineer II, Lumio Commerce (Bengaluru) Dec ‘22 — Jun ’25');
  assert.equal(range.start_date, '2022-12');
  assert.equal(range.end_date, '2025-06');
  // matchedText is the line's own text, so removing it leaves the header intact.
  assert.equal('Software Engineer II, Lumio Commerce (Bengaluru) Dec ‘22 — Jun ’25'.replace(range.matchedText, '').trim(),
    'Software Engineer II, Lumio Commerce (Bengaluru)');
});

test('findDateRange reads prime, double-curly and backtick apostrophes', () => {
  for (const apostrophe of ['‘', '’', '′', '“', '”', '`', '´']) {
    const range = findDateRange(`Apr ${apostrophe}21 – Dec ${apostrophe}22`);
    assert.deepEqual([range.start_date, range.end_date], ['2021-04', '2022-12'], apostrophe);
  }
});

test('findDateRange reads dash look-alikes between the dates', () => {
  for (const dash of ['‐', '‑', '‒', '―', '−']) {
    const range = findDateRange(`Jan 2019 ${dash} Mar 2021`);
    assert.deepEqual([range.start_date, range.end_date], ['2019-01', '2021-03'], dash);
  }
});

test('parseDateToken reads a curly-apostrophe month-year', () => {
  assert.equal(parseDateToken('Dec ‘22'), '2022-12');
});

test('a role whose dates use curly apostrophes is kept, with its employer and location', () => {
  const roles = parseExperience([
    'Senior Software Engineer, Thistle Technologies (Chandigarh) Jun ’25 — Present',
    'Go 1.22, PostgreSQL, Redis, MongoDB, NestJS, EKS, Grafana',
    '* Own the settlement reconciliation service.',
    'Software Engineer II, Lumio Commerce (Bengaluru) Dec ‘22 — Jun ’25',
    'NestJS, TypeScript, PostgreSQL, Redis, MongoDB, S3',
    '* Built policy quote APIs.',
    'Software Engineer, Nexora Networks (Nagpur) Apr ’21 — Dec ‘22',
    'Node.js, Express, PostgreSQL, MongoDB, Redis, BullMQ',
  ]);
  assert.equal(roles.length, 3);
  assert.deepEqual(roles.map((r) => [r.start_date, r.end_date]), [['2025-06', 'present'], ['2022-12', '2025-06'], ['2021-04', '2022-12']]);
  assert.deepEqual(roles.map((r) => r.company), ['Thistle Technologies', 'Lumio Commerce', 'Nexora Networks']);
});

// ── A title beside the dates with no employer line keeps its title ────────────

const rolesOf = (body) => parseResume(`Asha Rao\nasha.rao@example.com\n\nEXPERIENCE\n${body}`, { now: AUDIT_NOW })
  .work_experience.map((r) => ({ role: r.role, company: r.company, location: r.location || null, stack: r.stack || null }));
const TITLEISH = /engineer|developer|manager|analyst/i;

test('a single role with a title beside the dates and a technology line below keeps the title and the stack', () => {
  const [r] = rolesOf('Software Engineer Jan 2020 - Dec 2022\nPython, Django, PostgreSQL, AWS\n');
  assert.equal(r.role, 'Software Engineer');
  assert.equal(r.company, null);
  assert.deepEqual(r.stack, ['Python', 'Django', 'PostgreSQL', 'AWS']);
});

test('two roles under one employer each keep their title and their own stack, and no company is a job title', () => {
  const body = 'Senior Backend Engineer Jan 2022 - Aug 2026\nNode.js, Kafka, Redis, PostgreSQL\n• Own the ingestion path.\n'
    + 'Backend Engineer Jan 2020 - Dec 2021\nJava, Spring Boot, MySQL, Docker\n• Built the billing service.\n';
  const roles = rolesOf(body);
  assert.deepEqual(roles.map((r) => r.role), ['Senior Backend Engineer', 'Backend Engineer']);
  assert.deepEqual(roles[0].stack, ['Node.js', 'Kafka', 'Redis', 'PostgreSQL']);
  assert.deepEqual(roles[1].stack, ['Java', 'Spring Boot', 'MySQL', 'Docker']);
  for (const r of roles) assert.ok(!r.company || !TITLEISH.test(r.company), String(r.company));

  const withHeader = rolesOf(`Acme Corp, Pune\nSenior Backend Engineer | Jan 2022 - Aug 2026\nNode.js, Kafka, Redis, PostgreSQL\n• Own.\nBackend Engineer | Jan 2020 - Dec 2021\nJava, Spring Boot, MySQL, Docker\n• Built.\n`);
  assert.deepEqual(withHeader.map((r) => r.role), ['Senior Backend Engineer', 'Backend Engineer']);
  for (const r of withHeader) assert.ok(!r.company || !TITLEISH.test(r.company), String(r.company));
});

test('"Company, City  dates" with the title on the next line: the city is never the title', () => {
  const [a] = rolesOf('Zeta Payments, Bengaluru Jun 2019 - Dec 2022\nBackend Engineer\n• Built payouts.\n');
  assert.deepEqual([a.role, a.company, a.location], ['Backend Engineer', 'Zeta Payments', 'Bengaluru']);
  const [b] = rolesOf('Infosys Limited, Bengaluru Jun 2019 - Dec 2022\nSenior Systems Engineer\n• x\n');
  assert.deepEqual([b.role, b.company, b.location], ['Senior Systems Engineer', 'Infosys Limited', 'Bengaluru']);
  const [c] = rolesOf('Zeta Payments, Bengaluru Jun 2019 - Dec 2022\n• Built payouts.\n');
  assert.equal(c.role, null);
  assert.equal(c.company, 'Zeta Payments');
});

test('a bracket after the employer is a location only when it is a place or a work mode', () => {
  const [a] = rolesOf('Software Engineer, Acme Corp (Contract) Jan 2020 - Dec 2022\n• x\n');
  assert.equal(a.location, null);
  const [b] = rolesOf('Backend Engineer, Stripe (Payments) Jan 2020 - Dec 2022\n• x\n');
  assert.equal(b.location, null);
  assert.equal(b.role, 'Backend Engineer');
  const [c] = rolesOf('Backend Engineer, Stripe (Remote) Jan 2020 - Dec 2022\n• x\n');
  assert.equal(c.location, 'Remote');
});

// A specialty after the comma is not the employer when a real employer line sits underneath.
test('"Title, Specialty  dates" over a real employer line keeps the title whole and takes the employer below', () => {
  const roles = parseExperience(['Software Engineer, Backend    Mar 2019 – Dec 2021', 'Infosys Limited, Pune', '• Built services.']);
  assert.equal(roles[0].role, 'Software Engineer, Backend');
  assert.equal(roles[0].company, 'Infosys Limited');
  assert.equal(roles[0].location, 'Pune');
});

test('two roles with "Title, Specialty" headers each keep their employer', () => {
  const roles = parseExperience([
    'Software Engineer, Backend    Mar 2019 – Dec 2021', 'Infosys Limited, Pune', '• Built services.',
    'Data Scientist, Payments    Jan 2022 – Present', 'Flipkart Internet Pvt Ltd, Bengaluru', '• Built models.',
  ]);
  assert.equal(roles.length, 2);
  assert.deepEqual(roles.map((r) => r.company), ['Infosys Limited', 'Flipkart Internet Pvt Ltd']);
  assert.deepEqual(roles.map((r) => r.role), ['Software Engineer, Backend', 'Data Scientist, Payments']);
});

test('"Title, Company  dates" with no employer line still reads title then employer', () => {
  const roles = parseExperience(['Backend Engineer, Razorpay    Mar 2019 – Dec 2021', '• Built services.']);
  assert.equal(roles[0].role, 'Backend Engineer');
  assert.equal(roles[0].company, 'Razorpay');
});

// A city line under "Title, Company  dates" is the office, not an employer line.
test('"Title, Company  dates" over a city line reads title then employer, the city is the location', () => {
  const [a] = parseExperience(['Data Analyst, Flipkart    Jan 2020 – Present', 'Bengaluru, Karnataka', '• Built dashboards.']);
  assert.deepEqual([a.role, a.company, a.location], ['Data Analyst', 'Flipkart', 'Bengaluru, Karnataka']);
  assert.equal(a.description, 'Built dashboards.');
  const [b] = parseExperience(['Senior Software Engineer, PhonePe    Jan 2020 – Present', 'Remote, India', '• Built services.']);
  assert.deepEqual([b.role, b.company, b.location], ['Senior Software Engineer', 'PhonePe', 'Remote, India']);
  const [c] = parseExperience(['Senior Software Engineer, PhonePe    Jan 2020 – Present', 'Pune, India', '• Built services.']);
  assert.deepEqual([c.role, c.company, c.location], ['Senior Software Engineer', 'PhonePe', 'Pune, India']);
  const [d] = parseExperience(['Data Analyst, Flipkart    Jan 2020 – Present', 'Pune (Hybrid)', '• Built dashboards.']);
  assert.deepEqual([d.role, d.company, d.location], ['Data Analyst', 'Flipkart', 'Pune (Hybrid)']);
});

test('two "Title, Company  dates" roles over city lines each keep title, employer and city', () => {
  const roles = parseExperience([
    'Senior Developer, Zomato    Jan 2021 – Present', 'Gurugram, Haryana', '• Built apps.',
    'Software Engineer, Infosys    Jan 2018 – Dec 2020', 'Pune, Maharashtra', '• Built services.',
  ]);
  assert.equal(roles.length, 2);
  assert.deepEqual(roles.map((r) => [r.role, r.company, r.location]), [
    ['Senior Developer', 'Zomato', 'Gurugram, Haryana'],
    ['Software Engineer', 'Infosys', 'Pune, Maharashtra'],
  ]);
});

test('a one-word employer line under "Title, Specialty  dates" is still the employer, not a city', () => {
  const [a] = parseExperience(['Software Engineer, Backend    Mar 2019 – Dec 2021', 'Infosys', '• Built services.']);
  assert.equal(a.role, 'Software Engineer, Backend');
  assert.equal(a.company, 'Infosys');
});

// In each of these, something that is not the employer is easy to file as one.
test('a title-only header over a city line files the city as the location, never as the employer', () => {
  const [a] = parseExperience(['Senior Backend Engineer    Jan 2021 – Present', 'Bengaluru', '• Built services.']);
  assert.deepEqual([a.role, a.company, a.location], ['Senior Backend Engineer', null, 'Bengaluru']);
  const [b] = parseExperience(['Senior Backend Engineer    Jan 2021 – Present', 'Bengaluru, Karnataka', '• Built services.']);
  assert.deepEqual([b.role, b.company, b.location], ['Senior Backend Engineer', null, 'Bengaluru, Karnataka']);
  assert.equal(b.description, 'Built services.');
});

test('"Title at Company" over a city line keeps the split and files the city as the location', () => {
  const [a] = parseExperience(['Senior Backend Engineer at Acme Payments    Jan 2021 – Present', 'Bengaluru', '• Built services.']);
  assert.deepEqual([a.role, a.company, a.location], ['Senior Backend Engineer', 'Acme Payments', 'Bengaluru']);
});

test('a real employer line under a title header is still the employer', () => {
  const [a] = parseExperience(['Senior Backend Engineer    Jan 2021 – Present', 'Acme Payments', '• Built services.']);
  assert.deepEqual([a.role, a.company], ['Senior Backend Engineer', 'Acme Payments']);
});

test('a team or specialty word after a comma is not the employer', () => {
  const [a] = parseExperience(['Software Engineer, Payments Team    Jan 2021 – Present', 'Bengaluru', '• Built services.']);
  assert.notEqual(a.company, 'Payments Team');
  assert.equal(a.company, null);
  assert.match(a.role, /Software Engineer/);
  const [b] = parseExperience(['Software Engineer, Backend Platform    Jan 2021 – Present', '• Built services.']);
  assert.notEqual(b.company, 'Backend Platform');
  assert.equal(b.company, null);
});

test('a bullet under a dated title is never its employer line', () => {
  const [a] = parseExperience(['Senior Backend Engineer    Jan 2021 – Present', '- Built payment services in Go', '- Ran the on-call rota']);
  assert.equal(a.company, null);
  assert.equal(a.role, 'Senior Backend Engineer');
  const [b] = parseExperience(['Senior Backend Engineer    Jan 2021 – Present', 'Built payment services in Go']);
  assert.equal(b.company, null);
});

test('a team word does not stop a real company suffix or a named employer', () => {
  const [a] = parseExperience(['Software Engineer, Payments Platform Technologies Pvt. Ltd.    Jan 2021 – Present', '• Built services.']);
  assert.equal(a.company, 'Payments Platform Technologies Pvt. Ltd.');
  const [b] = parseExperience(['Software Engineer, Acme Payments    Jan 2021 – Present', '• Built services.']);
  assert.equal(b.company, 'Acme Payments');
});

test('a brand or legal name that starts with a verb is still the employer under a dated title header', () => {
  for (const name of ['Integrated Data Systems Pvt Ltd', 'Supported Living Services Ltd', 'Built.io']) {
    const [e] = parseExperience(['Senior Engineer    Jan 2021 – Present', name, '• Built services.']);
    assert.equal(e.company, name);
  }
});

test('a work sentence ending in a generic company word is not the employer under a dated title header', () => {
  for (const x of ['Built scalable payment services', 'Developed internal tooling software', 'Led the platform group', 'Integrated payment solutions']) {
    const [e] = parseExperience(['Senior Engineer    Jan 2021 – Present', x, '• Built services.']);
    assert.equal(e.company, null, x);
  }
});
