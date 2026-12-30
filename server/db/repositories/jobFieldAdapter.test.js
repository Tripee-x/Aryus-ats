'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { jobToDomain, jobToRow } = require('./jobFieldAdapter');

test('required skills are readable under both names and survive a round trip', () => {
    const job = jobToDomain({ id: 'j', requiredSkills: '["Go","SQL"]' });
    assert.deepEqual([job.skills, job.requiredSkills], [['Go', 'SQL'], ['Go', 'SQL']]);
    assert.equal(jobToRow(job).requiredSkills, '["Go","SQL"]');
    assert.equal(jobToRow({ requiredSkills: ['Go'] }).requiredSkills, '["Go"]');
    assert.equal(jobToRow({ skills: ['Go'], requiredSkills: ['old'] }).requiredSkills, '["Go"]');
    assert.equal('requiredSkills' in jobToRow({ title: 't' }), false);
});
