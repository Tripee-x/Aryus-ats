'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

let counts = {};
const file = require.resolve('../utils/prismaClient');
require.cache[file] = { id: file, filename: file, loaded: true, exports: {
    application: { count: async ({ where }) => counts[where.status] || 0 },
    workOrder: { groupBy: async () => [] },
    company: { findMany: async () => [] },
} };
const { getAnalytics } = require('./adminDashboardController');

async function rates(now) {
    counts = now;
    let body;
    await getAnalytics({ user: { userId: 'u', role: 'super_admin', roles: ['super_admin'] }, query: {} }, { status() { return this; }, json(b) { body = b; } });
    return [body.interviewFunnel.aiPassRate, body.interviewFunnel.hireRate];
}

test('the dashboard rates count the people who already moved on, and never pass 100%', async () => {
    assert.deepEqual(await rates({ interview_completed: 1, shortlisted: 1, hired: 2 }), [75, 67]);
    assert.deepEqual(await rates({ shortlisted: 0, hired: 3 }), [100, 100]);
    assert.deepEqual(await rates({ interview_completed: 4 }), [0, 0]);
    assert.deepEqual(await rates({}), [0, 0]);
});
