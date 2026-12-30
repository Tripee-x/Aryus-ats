const test = require('node:test');
const assert = require('node:assert/strict');
const { chunkText, redactContacts, embedResume, meanVector } = require('./resumeEmbedding');
const { projectDates } = require('./handsOn');

test('redacts contacts but keeps dates and numbers that are content', () => {
    const out = redactContacts('Ravi K | ravi.k@example.com | +91 98765 43210 | linkedin.com/in/ravi-k\n2019 - 2021: cut weight by 12%, 400 parts');
    assert.ok(!out.includes('ravi.k@example.com') && !out.includes('98765') && !out.includes('linkedin.com/in'));
    assert.ok(out.includes('2019 - 2021') && out.includes('12%') && out.includes('400 parts'));
});

test('chunks by paragraph within the size limit, overlapping neighbours, losing nothing', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`.trim());
    const chunks = chunkText(paragraphs.join('\n\n'), 1000, 150);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every(chunk => chunk.length <= 1000 + 150));
    for (const paragraph of paragraphs) assert.ok(chunks.some(chunk => chunk.includes(paragraph)));
    assert.ok(chunks[1].startsWith('word'), 'second chunk starts with the tail of the first');
});

test('splits a paragraph longer than a chunk', () => {
    const chunks = chunkText('x'.repeat(3500), 1500, 0);
    assert.equal(chunks.join('').length, 3500);
});

test('embeds chunks and projects in one call and averages chunks into a unit resume vector', async () => {
    const calls = [];
    const getEmbeddings = async inputs => { calls.push(inputs); return inputs.map((_, i) => [i + 1, 0]); };
    const project = { title: 'Wing rib', role: 'Engineer', organization: 'Falkrin Aero', handsOnWork: ['Modelled brackets'], outcomes: [], tools: ['CATIA'] };
    const result = await embedResume({ text: 'Summary\n\nContact: a@b.com', projects: [project], getEmbeddings });
    assert.equal(calls.length, 1);
    assert.ok(!calls[0][0].includes('a@b.com'));
    assert.match(calls[0][1], /Wing rib\nEngineer at Falkrin Aero\nModelled brackets\nTools: CATIA/);
    assert.equal(result.chunks.length, 1);
    assert.deepEqual(result.projectEmbeddings, [[2, 0]]);
    assert.deepEqual(result.resumeEmbedding, [1, 0]);
    assert.deepEqual(meanVector([[3, 0], [0, 4]]).map(v => Math.round(v * 100) / 100), [0.6, 0.8]);
});

test('project dates: normalized, ongoing, stated duration, and nonsense rejected', () => {
    const now = new Date('2026-09-25');
    assert.deepEqual(projectDates({ startDate: 'Nov 2018', endDate: '2021-11', datesFrom: 'job' }, now),
        { startMonth: '2018-11', endMonth: '2021-11', isCurrent: false, datesFrom: 'job', statedDurationMonths: null });
    assert.deepEqual(projectDates({ startDate: '2019', endDate: '2021' }, now).endMonth, '2021-12');
    const current = projectDates({ startDate: '2024-03', endDate: 'Present', datesFrom: 'project' }, now);
    assert.equal(current.isCurrent, true);
    assert.equal(current.endMonth, null);
    assert.equal(projectDates({ startDate: '2022-05', endDate: '2020-01' }, now).startMonth, null, 'end before start');
    assert.equal(projectDates({ startDate: '2030-01', endDate: null }, now).startMonth, null, 'future start');
    assert.equal(projectDates({ startDate: null, endDate: null, statedDurationMonths: 6 }, now).statedDurationMonths, 6);
    assert.equal(projectDates({ statedDurationMonths: 'six' }, now).statedDurationMonths, null);
    assert.equal(projectDates({ endDate: 'present' }, now).isCurrent, false, 'ongoing needs a start');
});
