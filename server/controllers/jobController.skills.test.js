const test = require('node:test');
const assert = require('node:assert/strict');

const prisma = require('../utils/prismaClient');
const { getJobOptions, listPublicJobs } = require('./jobController');

// A stored catalog can hold "Go" and "Golang" side by side, and a candidate searching
// "k8s" has to find a job listing "Kubernetes".

const STAFF = { role: 'recruiter' };
const fakeRes = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

// The extended Prisma client hands out a fresh delegate per access, so the model
// object is swapped on the instance, not patched in place.
const stub = (model, methods) => {
    const original = Object.getOwnPropertyDescriptor(prisma, model);
    Object.defineProperty(prisma, model, { configurable: true, value: methods });
    return () => (original ? Object.defineProperty(prisma, model, original) : delete prisma[model]);
};

test('getJobOptions shows one entry for synonyms already stored as separate rows, rows untouched', async () => {
    const rows = ['Golang', 'Go', 'Figma', 'Postgres', 'PostgreSQL', 'Kubernetes', 'K8s'].map((label) => ({ type: 'skill', label }));
    const restore = [
        stub('jobOption', { findMany: async () => rows }),
        stub('job', { findMany: async () => [] }),
    ];
    try {
        const typed = fakeRes();
        await getJobOptions({ user: STAFF, query: { type: 'skill' } }, typed);
        assert.deepEqual(typed.body, ['Figma', 'Go', 'Kubernetes', 'PostgreSQL']);

        const grouped = fakeRes();
        await getJobOptions({ user: STAFF, query: {} }, grouped);
        assert.deepEqual(grouped.body.skills, ['Figma', 'Go', 'Kubernetes', 'PostgreSQL']);
        assert.equal(rows.length, 7);
    } finally { restore.forEach((fn) => fn()); }
});

test('a visitor or a candidate filters by what published jobs have; staff get the whole catalogue', async () => {
    const jobs = [{ location: 'Pune', department: 'Engineering', industryType: 'E-Commerce', workMode: 'hybrid', jobType: 'full_time', requiredSkills: '["Golang","Go"]' }];
    let where;
    const restore = [
        stub('jobOption', { findMany: async () => [{ type: 'department', label: 'Department of a draft' }, { type: 'city', label: 'Oslo' }] }),
        stub('job', { findMany: async (query) => { where = query.where; return jobs; } }),
    ];
    try {
        for (const user of [undefined, { role: 'candidate' }]) {
            const res = fakeRes();
            await getJobOptions({ user, query: {} }, res);
            assert.deepEqual(where, { status: 'published' });
            assert.deepEqual(res.body, { cities: ['Pune'], departments: ['Engineering'], skills: ['Go'], workModes: ['hybrid'], jobTypes: ['full_time'], industries: ['E-Commerce'] });
            const typed = fakeRes();
            await getJobOptions({ user, query: { type: 'department' } }, typed);
            assert.deepEqual(typed.body, ['Engineering']);
        }
        const res = fakeRes();
        await getJobOptions({ user: STAFF, query: {} }, res);
        assert.ok(res.body.departments.includes('Department of a draft') && res.body.cities.includes('Oslo'));
    } finally { restore.forEach((fn) => fn()); }
});

test('a skill filter matches a job whatever spelling either side used', async () => {
    const jobs = [
        { id: 1, requiredSkills: JSON.stringify(['Kubernetes', 'Docker']), preferredSkills: '[]' },
        { id: 2, requiredSkills: JSON.stringify(['Golang']), preferredSkills: '[]' },
        { id: 3, requiredSkills: JSON.stringify(['Figma']), preferredSkills: '[]' },
    ];
    const restore = stub('job', { findMany: async () => jobs });
    try {
        const ids = async (skills) => { const res = fakeRes(); await listPublicJobs({ query: { skills } }, res); return (res.body.jobs || res.body).map((j) => j.id); };
        assert.deepEqual(await ids('k8s'), [1]);
        assert.deepEqual(await ids('Go'), [2]);
        assert.deepEqual(await ids('Golang, figma'), [2, 3]);
    } finally { restore(); }
});

test('a skill filter never matches two different skills through shared letters', async () => {
    const jobs = [
        { id: 1, requiredSkills: JSON.stringify(['Golang']), preferredSkills: '[]' },
        { id: 2, requiredSkills: JSON.stringify(['Django']), preferredSkills: '[]' },
        { id: 3, requiredSkills: JSON.stringify(['MongoDB']), preferredSkills: '[]' },
    ];
    const restore = stub('job', { findMany: async () => jobs });
    try {
        const ids = async (skills) => { const res = fakeRes(); await listPublicJobs({ query: { skills } }, res); return (res.body.jobs || res.body).map((j) => j.id); };
        assert.deepEqual(await ids('MongoDB'), [3]);
        assert.deepEqual(await ids('Golang'), [1]);
        assert.deepEqual(await ids('Django'), [2]);
    } finally { restore(); }
});

test('a known skill never matches an unknown one through shared letters, but still matches as a whole word', async () => {
  const jobs = [
    { id: 1, requiredSkills: JSON.stringify(['MongoDB Atlas']), preferredSkills: '[]' },
    { id: 2, requiredSkills: JSON.stringify(['Data Structures and Algorithms']), preferredSkills: '[]' },
    { id: 3, requiredSkills: JSON.stringify(['Google Ads']), preferredSkills: '[]' },
    { id: 4, requiredSkills: JSON.stringify(['React Hooks']), preferredSkills: '[]' },
    { id: 5, requiredSkills: JSON.stringify(['Go microservices']), preferredSkills: '[]' },
  ];
  const restore = stub('job', { findMany: async () => jobs });
  try {
    const ids = async (skills) => { const res = fakeRes(); await listPublicJobs({ query: { skills } }, res); return (res.body.jobs || res.body).map((j) => j.id); };
    assert.deepEqual(await ids('Golang'), [5]);
    assert.deepEqual(await ids('React'), [4]);
  } finally { restore(); }
});
