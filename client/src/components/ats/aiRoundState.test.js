import { describe, expect, it } from 'vitest';
import { aiRoundStateOf } from './aiRoundState';

describe('AI interview tab without a report', () => {
    it.each([
        [null, /Not Yet Assigned/],
        [{ id: 'a', status: 'PENDING', interview: null, completeBy: '2026-12-31T10:00:00Z' }, /Assessment Assigned/],
        [{ id: 'a', status: 'IN_PROGRESS', interview: { id: 'i' } }, /In Progress/],
        [{ id: 'a', status: 'PENDING', interview: null, expired: true }, /Not Completed In Time/],
        [{ id: 'a', status: 'COMPLETED', interview: { id: 'i' } }, /Completed/],
    ])('%j', (assignment, title) => {
        expect(aiRoundStateOf(assignment).title).toMatch(title);
    });
});
