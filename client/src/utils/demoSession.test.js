import { describe, it, expect } from 'vitest';
import { demoDestination } from './demoSession';

describe('demoDestination', () => {
    it.each([
        ['manager', null, '/admin'],
        ['recruiter', '/admin/interviews', '/admin/interviews'],
        ['recruiter', '/candidate/tasks', '/admin'],
        ['candidate', '/candidate/tasks', '/candidate/tasks'],
        ['candidate', '/jobs/7/apply', '/jobs/7/apply'],
        ['recruiter', '/jobs/7/apply', '/admin'],
        ['candidate', '/interview/take/k', '/interview/take/k'],
        ['candidate', '/administrator', '/administrator'],
        ['manager', '/report/5', '/report/5'],
        ['manager', '/company/jobs', '/admin'],
        ['candidate', '/demo?redirect=/x', '/candidate/dashboard'],
        ['manager', '//evil.example/admin', '/admin'],
    ])('%s asking for %s opens %s', (role, redirect, expected) => {
        expect(demoDestination(role, redirect)).toBe(expected);
    });
});
