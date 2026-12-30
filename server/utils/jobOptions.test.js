const test = require('node:test');
const assert = require('node:assert/strict');

const {
    formatLabel, canonicalSkill, uniqueSkillLabels, sanitizeSkills, sanitizeOptionValue, DEFAULT_SKILLS,
} = require('./jobOptions');

// The skill catalog stores display names ("NestJS", "PostgreSQL", "GitHub Actions") and
// folds synonyms such as "Go" and "Golang" into one.

test('common technologies get their proper display name, however they were typed', () => {
    const cases = {
        nestjs: 'NestJS', 'Nest.js': 'NestJS', postgresql: 'PostgreSQL', Postgresql: 'PostgreSQL',
        mongodb: 'MongoDB', javascript: 'JavaScript', typescript: 'TypeScript', 'github actions': 'GitHub Actions',
        'tailwind css': 'Tailwind CSS', kubernetes: 'Kubernetes', 'next js': 'Next.js', 'express.js': 'Express.js',
        'rest apis': 'REST API', 'ci/cd': 'CI/CD', python: 'Python', docker: 'Docker', aws: 'AWS', ai: 'AI',
    };
    for (const [typed, shown] of Object.entries(cases)) assert.equal(formatLabel('skill', typed), shown, typed);
});

test('synonyms fold to one name: Go/Golang, Postgres/PostgreSQL, Node/Node.js, K8s/Kubernetes', () => {
    assert.equal(formatLabel('skill', 'Golang'), 'Go');
    assert.equal(formatLabel('skill', 'go'), 'Go');
    assert.equal(formatLabel('skill', 'Postgres'), 'PostgreSQL');
    assert.equal(formatLabel('skill', 'node'), 'Node.js');
    assert.equal(formatLabel('skill', 'NodeJS'), 'Node.js');
    assert.equal(formatLabel('skill', 'K8s'), 'Kubernetes');
    assert.equal(formatLabel('skill', 'mongo'), 'MongoDB');
    assert.equal(formatLabel('skill', 'JS'), 'JavaScript');
});

test('sanitizeSkills collapses synonyms in one list to a single entry', () => {
    assert.deepEqual(sanitizeSkills(['Golang', 'Go', 'Postgres', 'PostgreSQL', 'node', 'Node.js']), ['Go', 'PostgreSQL', 'Node.js']);
});

test('the normalized label is the key of the canonical name, so Go and Golang are one catalog row', () => {
    assert.equal(sanitizeOptionValue('skill', 'Golang').normalizedLabel, sanitizeOptionValue('skill', 'Go').normalizedLabel);
});

test('uniqueSkillLabels folds a catalog that already holds both spellings', () => {
    assert.deepEqual(uniqueSkillLabels(['Golang', 'Go', 'Postgres', 'PostgreSQL', 'Figma']), ['Go', 'PostgreSQL', 'Figma']);
});

test('ambiguous short spellings are not renamed: Spring, .NET, S3, Lambda, Canvas stay as typed', () => {
    assert.equal(formatLabel('skill', 'Spring'), 'Spring');
    assert.equal(formatLabel('skill', '.NET'), '.NET');
    assert.equal(formatLabel('skill', 'S3'), 'S3');
    assert.equal(formatLabel('skill', 'lambda'), 'Lambda');
    assert.equal(canonicalSkill('Spring'), null);
});

test('an unknown skill typed as an acronym or CamelCase keeps the way it was typed', () => {
    assert.equal(formatLabel('skill', 'SAP'), 'SAP');
    assert.equal(formatLabel('skill', 'GitLab'), 'GitLab');
    assert.equal(formatLabel('skill', 'iOS'), 'iOS');
    assert.equal(formatLabel('skill', 'apache airflow'), 'Apache Airflow');
});

test('every seeded default skill is already in its canonical form, so stored values do not move', () => {
    for (const skill of DEFAULT_SKILLS) assert.equal(formatLabel('skill', skill), skill, skill);
});

test('cities and departments keep their own formatting', () => {
    assert.equal(formatLabel('city', 'bengaluru, india'), 'Bengaluru');
    assert.equal(formatLabel('city', 'navi mumbai'), 'Navi Mumbai');
    assert.equal(formatLabel('department', 'it support'), 'IT Support');
    assert.equal(formatLabel('department', 'human resources'), 'Human Resources');
});

test('more common spellings fold: C++/cpp, .NET/dotnet, GitHub, NLP, LLM, Power BI, SAP typed in lower case', () => {
    const cases = {
        cpp: 'C++', dotnet: '.NET', github: 'GitHub', Github: 'GitHub', gitlab: 'GitLab', nlp: 'NLP', llm: 'LLM',
        'power bi': 'Power BI', powerbi: 'Power BI', sap: 'SAP', 'natural language processing': 'NLP',
        'amazon web services': 'AWS', 'google cloud': 'GCP', 'spring boot': 'Spring Boot', sklearn: 'scikit-learn',
    };
    for (const [typed, shown] of Object.entries(cases)) assert.equal(formatLabel('skill', typed), shown, typed);
});

test('formatting a canonical name again gives the same name, so re-saving a job does not change its skills', () => {
    for (const typed of ['golang', 'k8s', 'node', 'postgres', 'github actions', 'Apache Airflow', 'SAP']) {
        const once = formatLabel('skill', typed);
        assert.equal(formatLabel('skill', once), once, typed);
    }
});

test('skillSpellings lists the canonical name and its spellings; distinct frameworks are not folded', () => {
  const { skillSpellings, canonicalSkill: canon } = require('./jobOptions');
  const go = skillSpellings('Golang').map((s) => s.toLowerCase());
  assert.ok(go.includes('go') && go.includes('golang'));
  assert.deepEqual(skillSpellings('NotATechnologyAtAll'), []);
  assert.equal(canon('AngularJS'), null, 'AngularJS is not Angular');
  assert.equal(canon('Angular'), 'Angular');
  assert.equal(canon('Rails'), 'Ruby on Rails');
});
