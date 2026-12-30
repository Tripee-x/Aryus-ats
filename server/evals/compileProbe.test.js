'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { probe } = require('./compileProbe');

const JD = [
    'Own event-driven architectures end to end across the payments platform.',
    'Build and optimize distributed systems that serve millions of requests.',
    'Review code, mentor engineers and raise the quality bar for the team.',
    'Run services in production with real uptime responsibility and on-call.',
    'Design APIs and data models that other teams build on.',
    'Work with PostgreSQL and Redis for storage and caching.',
].join('\n');

test('compileProbe --fake compiles in memory and reports level, weights, shared lines and the stamp', async () => {
    const r = await probe({ jdText: JD, minExperience: 8, title: 'Senior Backend Engineer', fake: true });
    assert.equal(r.level, 'senior');
    assert.equal(r.compilerVersion, 'w3');
    assert.ok(r.p0Signals.length >= 3);
    assert.ok(r.scoredRules.length >= 6);
    assert.ok(r.sharedLinePairs.length >= 1, 'the canned reply quotes each line from a baseline and a P0 rule');
    assert.ok(r.scoredRules.some((x) => x.jd_line_shared));
    assert.ok(r.largestShare.weight <= 20);
    assert.ok(Math.abs(r.scoredRules.reduce((a, x) => a + x.weight, 0) - 100) <= 1);
});
