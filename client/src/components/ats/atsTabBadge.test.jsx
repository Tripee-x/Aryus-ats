import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';
import HeadlineScore from './HeadlineScore';
import { atsTabBadge } from './atsDisplay';

// The candidate page's "ATS Screening" tab badge must show the header ring's number, never the banded
// 30-100 score.
afterEach(cleanup);

const advanced = { engine: 'advanced', p0Score: 68, band: 'Baseline', p0Threshold: 75 };

const ringText = (source, legacyScore) => {
    render(<HeadlineScore source={source} legacyScore={legacyScore} />);
    const text = screen.getByRole('img').textContent.replace(/^ATS/, '');
    cleanup();
    return text;
};

describe('atsTabBadge', () => {
    it.each([
        ['a P0 score, never the banded atsScore', advanced, 61],
        ['the stored JSON string', JSON.stringify({ ...advanced, p0Score: 82.6, band: 'P0' }), 74],
        ['a legacy score', {}, 72],
        ['a clamped score', { p0Score: 104, band: 'P0' }, 99],
    ])('matches the ring for %s', (_, source, legacyScore) => {
        expect(atsTabBadge(source, legacyScore)).toBe(ringText(source, legacyScore));
    });

    it('reads 68% for the fixture pair, not 61/100', () => {
        expect(atsTabBadge(advanced, 61)).toBe('68%');
    });

    it('says Pending while screening runs and ATS when nothing is scored', () => {
        expect(atsTabBadge(advanced, 61, true)).toBe('Pending');
        expect(atsTabBadge(null, null)).toBe('ATS');
    });

    it('is what the candidate page tab bars use', () => {
        const page = readFileSync(resolve(cwd(), 'src/pages/admin/CandidateDetailPage.jsx'), 'utf8');
        expect(page).toMatch(/case 'ats_screening':\s*return atsTabBadge\(atsBreakdown, app\.atsScore, staffScreeningPending\);/);
        expect(page).not.toMatch(/atsScore\}\/100/);
    });
});
