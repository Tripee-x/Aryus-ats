const test = require('node:test');
const assert = require('node:assert/strict');

const { parseExperience } = require('./resumeParser');
const { extractTechnologies } = require('./techLexicon');

/**
 * Parsing accuracy on the layouts an intake form depends on. When any of these go
 * wrong the form shows Company, Role, Location and Technologies empty, with the
 * employer's name sitting inside the job description, even though the text
 * extracted from the PDF is clean.
 */

// The hard layout: title beside the dates, employer underneath.
const RESUME = `Karan Sample

Frontend Developer

Indore, Madhya Pradesh | +91 90000 00011 | karan.sample@example.com

EXPERIENCE

Frontend Developer Sep 2024 – Present

Pixelweave Digital Studio, Indore

• Build client marketing websites in React and Next.js with Tailwind CSS.

Junior Web Developer Jul 2023 – Aug 2024

Aarambh Media, Indore

• Converted PSD and Figma designs into responsive HTML pages.

SKILLS

Frontend: React, Next.js, JavaScript, Tailwind CSS

PROJECTS

MoodBoard — a Next.js app that generates colour palettes from an uploaded image. Built with canvas API and
deployed on Vercel.

Portfolio site — behance.net/karansample — 3D hero section built with Three.js.

EDUCATION

B.C.A., Bachelor of Computer Applications — Devi Ahilya Vishwavidyalaya, Indore, 2023. 72%.
`;

test('a two-word job title beside the dates is a TITLE, not a location', () => {
  // A place check that matches any one or two capitalised words reads "Frontend
  // Developer" as a place and blanks it. With the title gone, the "employer on the
  // following line" branch never fires either, losing the role, the company AND
  // the location at once.
  const roles = parseExperience([
    'Frontend Developer Sep 2024 – Present',
    '',
    'Pixelweave Digital Studio, Indore',
    '',
    '• Build client marketing websites in React.',
  ]);

  assert.equal(roles.length, 1);
  assert.equal(roles[0].role, 'Frontend Developer');
  assert.equal(roles[0].company, 'Pixelweave Digital Studio');
  assert.equal(roles[0].location, 'Indore');
  // And the employer line must not have leaked into the description.
  assert.ok(!/Pixelweave/.test(roles[0].description || ''), 'employer must not appear in the description');
});

test('the five most common two-word titles all survive', () => {
  for (const title of ['Frontend Developer', 'Software Engineer', 'Product Manager', 'Data Scientist', 'Backend Developer']) {
    const [role] = parseExperience([`${title} Jan 2020 – Dec 2022`, '', 'Acme Corp, Pune']);
    assert.equal(role.role, title, `${title} was not recorded as the role`);
    assert.equal(role.company, 'Acme Corp', `${title} lost its company`);
  }
});

test('a real location beside the dates is still treated as one', () => {
  const [role] = parseExperience(['Bengaluru Jan 2020 – Dec 2022', '', 'Acme Corp']);
  assert.equal(role.location, 'Bengaluru');
  assert.equal(role.company, 'Acme Corp');
});

test('technologies are read out of the project sentence, not just a Tech: label', () => {
  assert.deepEqual(
    extractTechnologies('a Next.js app that generates colour palettes. Built with canvas API and deployed on Vercel.'),
    ['Next.js', 'Canvas API', 'Vercel']
  );
  assert.deepEqual(extractTechnologies('3D hero section built with Three.js.'), ['Three.js']);
});

test('prose words that spell a language do not become one', () => {
  // "we had to go to production and see a c program run" must not credit Go and C.
  assert.deepEqual(extractTechnologies('we had to go to production and see a c program run'), []);
  assert.deepEqual(extractTechnologies('Wrote services in Go and C'), ['Go', 'C']);
});

test('a framework does not also credit the language inside its name', () => {
  // "Tailwind CSS" must not yield both Tailwind CSS and CSS.
  assert.deepEqual(extractTechnologies('Styled with Tailwind CSS'), ['Tailwind CSS']);
  // A genuine standalone mention still counts.
  assert.deepEqual(extractTechnologies('Wrote HTML, CSS and JavaScript'), ['HTML', 'CSS', 'JavaScript']);
});

test('the candidate\'s own skills list catches tools the lexicon has never heard of', () => {
  assert.deepEqual(
    extractTechnologies('Built the pipeline on Frobnicator', { extraVocabulary: ['Frobnicator'] }),
    ['Frobnicator']
  );
});

test('"rest" the English word is not the REST skill, while REST, REST APIs, RESTful and REST services are', () => {
  const { extractTechnologies: extract } = require('./techLexicon');
  assert.deepEqual(extract('Worked with the rest of the team'), []);
  assert.deepEqual(extract('Rest of the day was spent on reviews'), []);
  assert.deepEqual(extract('Skills: Go, REST, gRPC'), ['Go', 'REST APIs', 'gRPC']);
  assert.deepEqual(extract('Designed REST APIs'), ['REST APIs']);
  assert.deepEqual(extract('Built RESTful services'), ['REST APIs']);
  assert.deepEqual(extract('Exposed rest services to partners'), ['REST APIs']);
  // Only the English phrase is refused; a title-cased or lowercase item in a list or a recruiter's query still names the skill.
  assert.deepEqual(extract('Skills: Java, Spring Boot, Rest, MySQL'), ['Java', 'Spring Boot', 'REST APIs', 'MySQL']);
  assert.deepEqual(extract('Spring Boot (Rest)'), ['Spring Boot', 'REST APIs']);
  assert.deepEqual(extract('rest and graphql'), ['REST APIs', 'GraphQL']);
  assert.deepEqual(extract('the rest of the team'), []);
  assert.deepEqual(extract('Rest assured, it shipped'), []);
});
