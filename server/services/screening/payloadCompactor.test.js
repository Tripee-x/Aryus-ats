const test = require('node:test');
const assert = require('node:assert/strict');

const { estimateTokens, compactResumeText, compactFacts } = require('./payloadCompactor');

test('estimateTokens approximates four characters per token', () => {
    assert.equal(estimateTokens('abcd'.repeat(100)), 100);
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens(null), 0);
});

test('compactResumeText collapses runs of blank lines and trailing spaces', () => {
    const { text } = compactResumeText('Line one   \n\n\n\n\nLine two\n\n\n');
    assert.equal(text, 'Line one\n\nLine two');
});

test('compactResumeText removes page headers repeated on every page', () => {
    const page = (n) => `Jane Doe - Curriculum Vitae\nPage ${n} of 3\nReal content for page ${n}.`;
    const { text, originalChars, compactedChars } = compactResumeText([page(1), page(2), page(3)].join('\n'));

    // The repeated identity line survives once; the duplicates are gone.
    assert.equal(text.match(/Curriculum Vitae/g).length, 1);
    assert.match(text, /Real content for page 1\./);
    assert.match(text, /Real content for page 3\./);
    assert.ok(compactedChars < originalChars);
});

test('compactResumeText strips page-number noise', () => {
    const { text } = compactResumeText('Content A\nPage 1 of 4\nContent B\n2 | 4\nContent C');
    assert.doesNotMatch(text, /Page 1 of 4/);
    assert.match(text, /Content A/);
    assert.match(text, /Content C/);
});

test('compactResumeText strips known boilerplate lines', () => {
    const { text } = compactResumeText('EXPERIENCE\nBuilt things.\nReferences available upon request\nDeclaration: the above is true.');
    assert.doesNotMatch(text, /References available/i);
    assert.doesNotMatch(text, /Declaration/i);
    assert.match(text, /Built things\./);
});

test('compactResumeText shortens long URLs to their domain', () => {
    const { text } = compactResumeText('Portfolio: https://www.example.com/a/very/long/path?with=query&more=params');
    assert.match(text, /example\.com/);
    assert.doesNotMatch(text, /very\/long\/path/);
});

test('compactResumeText never breaks a word when capping length', () => {
    const long = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} describing a real achievement.`).join('\n');
    const { text } = compactResumeText(long, { maxChars: 500 });
    assert.ok(text.length <= 500 + 80, 'cap should be respected within the notice suffix');
    assert.doesNotMatch(text, /Sentenc$/, 'must not cut mid-word');
});

test('compactResumeText records what it dropped when it must cap', () => {
    const long = Array.from({ length: 400 }, (_, i) => `Line ${i} of content.`).join('\n');
    const { droppedSections } = compactResumeText(long, { maxChars: 300 });
    assert.ok(droppedSections.length > 0, 'dropping content silently is not acceptable');
});

test('compactResumeText leaves a short resume untouched apart from whitespace', () => {
    const input = 'JANE DOE\n\nEXPERIENCE\nAcme - Engineer (2020-2024)\nBuilt the thing.';
    const { text, droppedSections } = compactResumeText(input);
    assert.equal(text, input);
    assert.deepEqual(droppedSections, []);
});

test('compactFacts keeps rubric-relevant fields and drops empties', () => {
    const out = compactFacts({
        name: 'Jane Doe',
        email: 'jane@example.com',
        phone: '',
        linkedin_url: null,
        total_experience_years: 6,
        skills: ['Go', 'Postgres'],
        certifications: [],
        publications: [],
        work_experience: [{ company: 'Acme', role: 'Engineer', start_date: '2020-01', end_date: '2024-01', description: 'x'.repeat(900) }],
    });

    assert.equal(out.name, 'Jane Doe');
    assert.equal(out.total_experience_years, 6);
    assert.deepEqual(out.skills, ['Go', 'Postgres']);
    assert.equal('phone' in out, false, 'empty fields must not consume tokens');
    assert.equal('certifications' in out, false);
    assert.equal('linkedin_url' in out, false);
    assert.ok(out.work_experience[0].description.length < 900, 'long descriptions must be trimmed');
});

test('compactFacts drops contact details that no rubric rule can use', () => {
    const out = compactFacts({ name: 'Jane', email: 'jane@example.com', phone: '555-1234', github_url: 'https://github.com/jane' });
    assert.equal('email' in out, false);
    assert.equal('phone' in out, false);
});

test('compactFacts never throws on malformed input', () => {
    for (const bad of [null, undefined, 'string', 42, { work_experience: 'nope' }]) {
        assert.doesNotThrow(() => compactFacts(bad));
    }
});

test('compactFacts carries deterministic timeline metrics through', () => {
    const out = compactFacts({
        name: 'Jo',
        work_experience: [{ company: 'C', role: 'R', start_date: '2020-01', end_date: '2022-01', duration_months: 24 }],
        career_gaps_months: [{ after_role: 'A', before_role: 'B', gap_months: 12 }],
        education_to_career_gap_months: 8,
        education_gap_months: [{ after: 'BSc', before: 'MSc', gap_months: 36 }],
    });
    assert.equal(out.work_experience[0].duration_months, 24);
    assert.equal(out.education_to_career_gap_months, 8);
    assert.equal(out.career_gaps_months[0].gap_months, 12);
    assert.equal(out.education_gap_months[0].gap_months, 36);
});

test('compactFacts gates optional sections but NEVER education or skills', () => {
    const facts = {
        name: 'Jo',
        work_experience: [{ company: 'C', role: 'R', start_date: '2020-01', end_date: '2022-01', duration_months: 24 }],
        education: [{ degree: 'B.Tech', year: 2019 }],
        skills: ['Node', 'SQL', 'AWS'],
        projects: [{ name: 'x' }],
        publications: [{ title: 'y' }],
        career_gaps_months: [{ after_role: 'A', before_role: 'B', gap_months: 12 }],
        education_to_career_gap_months: 8,
    };
    const full = compactFacts(facts);
    const scoped = compactFacts(facts, { allowlist: ['work_experience'] });

    assert.ok('work_experience' in scoped);
    assert.equal(scoped.name, 'Jo');                       // always-include
    assert.equal(scoped.education_to_career_gap_months, 8); // always-include

    // Genuinely optional sections are still gated away.
    assert.equal('projects' in scoped, false);
    assert.equal('publications' in scoped, false);

    // Education and skills are NOT. The rubric-build model labels nearly every rule
    // "work_experience", including rules whose text asks about a degree or a
    // language, so gating these on that label would starve the scorer of the fields
    // it is being asked to judge.
    assert.ok('education' in scoped);
    assert.ok('skills' in scoped);

    const { estimateTokens } = require('./payloadCompactor');
    assert.ok(estimateTokens(JSON.stringify(scoped)) < estimateTokens(JSON.stringify(full)));
});

test('certifications and projects are emitted when a rule asks for them', () => {
    // Both are legal rule targets in rubricCompiler.ALLOWED_FIELDS, so the rubric
    // model is told it may write rules against them. If compactFacts did not emit
    // them, any such rule would be permanently needs_review.
    const facts = {
        name: 'Jo',
        certifications: ['Certified Associate of the Indian Institute of Bankers (JAIIB)'],
        projects: [{ name: 'Ledger reconciler', description: 'Matched clearing files nightly.' }],
    };
    const out = compactFacts(facts, { allowlist: ['name', 'certifications', 'projects'] });
    assert.deepEqual(out.certifications, ['Certified Associate of the Indian Institute of Bankers (JAIIB)']);
    assert.equal(out.projects[0].name, 'Ledger reconciler');

    // Still gated when no rule references them.
    const gated = compactFacts(facts, { allowlist: ['name', 'work_experience'] });
    assert.equal('certifications' in gated, false);
    assert.equal('projects' in gated, false);
});

test('compactResumeText keeps a repeated employer name across promotion blocks', () => {
    const resume = [
        'EXPERIENCE',
        'Google Incorporated', 'Senior Staff Engineer (2023-2025)', 'Led the ranking team.',
        'Google Incorporated', 'Staff Engineer (2021-2023)', 'Owned the serving layer.',
        'Google Incorporated', 'Senior Engineer (2019-2021)', 'Built the indexing pipeline.',
    ].join('\n');
    const { text } = compactResumeText(resume);
    assert.equal((text.match(/Google Incorporated/g) || []).length, 3, 'employer name is content, not page furniture');
});

test('compactResumeText still removes a repeated letterhead header', () => {
    const page = (n) => `Jane Doe - Curriculum Vitae\nPage ${n} of 3\nContent for page ${n}.`;
    const { text } = compactResumeText([page(1), page(2), page(3)].join('\n'));
    assert.equal((text.match(/Curriculum Vitae/g) || []).length, 1);
    assert.match(text, /Content for page 3\./);
});

test('compactResumeText reports which repeated lines it dropped', () => {
    const page = (n) => `Jane Doe - Curriculum Vitae\nContent ${n}.`;
    const { droppedSections } = compactResumeText([page(1), page(2), page(3)].join('\n'));
    assert.ok(droppedSections.some(d => /Curriculum Vitae/.test(d)), 'the dropped text must be named, not just counted');
});

test('compactResumeText redacts an email address', () => {
    const { text } = compactResumeText('JANE DOE\njane.doe@example.com\nEXPERIENCE\nBuilt things.');
    assert.doesNotMatch(text, /jane\.doe@example\.com/);
    assert.match(text, /\[email\]/);
    assert.match(text, /Built things\./);
});

test('compactResumeText redacts a phone number', () => {
    const { text } = compactResumeText('JANE DOE\n+1 (555) 010-2030\nEXPERIENCE\nBuilt things.');
    assert.doesNotMatch(text, /555/);
    assert.match(text, /\[phone\]/);
});

test('compactResumeText redacts contact details fused into a page footer', () => {
    const page = (n) => `Content ${n}.\njane@example.com | +1 555 010 2030 | Page ${n} of 3`;
    const { text } = compactResumeText([page(1), page(2), page(3)].join('\n'));
    assert.doesNotMatch(text, /jane@example\.com/);
    assert.doesNotMatch(text, /555/);
});

test('compactResumeText does NOT mistake dates, metrics or money for phone numbers', () => {
    const resume = [
        'Worked 2020-2023 at Acme and 2018-2020 at Globex.',
        'Cut p99 latency from 800ms to 120ms in Q3 2021-03.',
        'Grew revenue from 1,200,000 to 4,500,000 and margin by 40%.',
        'Managed a team of 40 engineers across 3 offices.',
        'Employee ID 12345678 on record.',
    ].join('\n');
    const { text } = compactResumeText(resume);
    assert.doesNotMatch(text, /\[phone\]/, 'no non-phone figure may be redacted');
    assert.match(text, /2020-2023/);
    assert.match(text, /800ms to 120ms/);
    assert.match(text, /1,200,000 to 4,500,000/);
    assert.match(text, /team of 40 engineers/);
});

test('compactResumeText reports contact redactions', () => {
    const { droppedSections } = compactResumeText('jane@example.com\n+1 555 010 2030\nBuilt things.');
    assert.ok(droppedSections.some(d => /contact/i.test(d)));
});

test('an over-long resume keeps its trailing sections, thinning the middle instead', () => {
    // Resumes put EDUCATION, SKILLS and CERTIFICATIONS last. Filling from the top
    // until the budget runs out would discard exactly the most structured,
    // most rubric-relevant part of the document.
    const body = Array.from({ length: 900 }, (_, i) =>
        `Line ${i} describing a responsibility in some detail at a company doing real production work.`);
    const doc = ['MEERA RAGHAVAN', 'PROFILE', 'Backend engineer.', ...body,
        'EDUCATION', 'B.E. Computer Science, R.V. College of Engineering, 2018',
        'SKILLS', 'Go, Java, PostgreSQL, Kafka'].join('\n');

    const out = compactResumeText(doc);

    assert.ok(out.text.length <= 14000);
    assert.match(out.text, /MEERA RAGHAVAN/);                 // head survives
    assert.match(out.text, /B\.E\. Computer Science/);        // tail survives
    assert.match(out.text, /Go, Java, PostgreSQL, Kafka/);    // tail survives
    assert.ok(out.droppedSections.some(d => /omitted from the middle/.test(d)),
        JSON.stringify(out.droppedSections));
});

test('compactFacts sends a role stack on its own only when the description is not sent', () => {
    const facts = { work_experience: [{ role: 'Engineer', company: 'Acme', description: 'Node 20, Kafka, Redis. Built things.', stack: ['Node 20', 'Kafka', 'Redis'] }] };
    const withDescription = compactFacts(facts);
    assert.equal('stack' in withDescription.work_experience[0], false);
    assert.match(withDescription.work_experience[0].description, /Node 20/);
    const without = compactFacts(facts, { omitDescriptions: true });
    assert.deepEqual(without.work_experience[0].stack, ['Node 20', 'Kafka', 'Redis']);
    assert.equal('description' in without.work_experience[0], false);
});
