import { describe, it, expect } from 'vitest';
import { reportScore, averageReportScore } from './interviewScore';

// A failed report stores score: null, and older failed reports carry a made-up passing 75.
// Number(null) is 0, so a plain Number.isFinite(Number(x)) check would read that null as a real 0.
describe('reportScore', () => {
    it('returns a real score as a number', () => {
        expect(reportScore({ score: 82 })).toBe(82);
        expect(reportScore({ score: '64' })).toBe(64);
        expect(reportScore({ score: 0 })).toBe(0);
    });
    it('returns null for a missing or null score, not 0', () => {
        expect(reportScore(null)).toBe(null);
        expect(reportScore({})).toBe(null);
        expect(reportScore({ score: null })).toBe(null);
        expect(reportScore({ score: '' })).toBe(null);
        expect(reportScore({ score: 'n/a' })).toBe(null);
    });
    it('returns null for a failed generation, including an older one that stored 75', () => {
        expect(reportScore({ score: 75, generation_failed: true })).toBe(null);
        expect(reportScore({ score: 75, summary: 'AI analysis failed. Defaulting to passing score due to technical issues.' })).toBe(null);
    });
});

describe('averageReportScore', () => {
    it('averages only the reports that carry a real score', () => {
        const reports = [{ score: 80 }, { score: 60 }, { score: 75, generation_failed: true }, { score: null }];
        expect(averageReportScore(reports)).toBe(70);
    });
    it('is null when nothing is scored', () => {
        expect(averageReportScore([{ score: null, generation_failed: true }])).toBe(null);
        expect(averageReportScore([])).toBe(null);
    });
});
