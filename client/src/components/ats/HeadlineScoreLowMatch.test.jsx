import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import HeadlineScore from './HeadlineScore';

// A Baseline row scoring below 0.4 x the strong-match bar reads "Low match" and is drawn red; the same
// row at 40 against 72 stays "Partial match" and amber.
afterEach(cleanup);

const marcus = { engine: 'advanced', p0Score: 0, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72 };
const priya = { engine: 'advanced', p0Score: 40, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72 };

describe('HeadlineScore, the low-match line', () => {
    it('full: Marcus-shaped reads Low match beside a red ring, even when the stored label says Partial match', () => {
        const { container } = render(<HeadlineScore source={marcus} variant="full" />);
        expect(screen.getByText('Low match')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/Partial match/);
        expect(container.querySelector('[data-part="arc"]')).toBeNull(); // a zero score has no arc
        expect(screen.getByText('Low match')).toHaveClass('text-red-600');
        expect(screen.getByRole('img', { name: 'ATS score 0%, Low match, threshold 72' })).toBeInTheDocument();
    });

    it('stacked: a Low match with a score draws a red arc', () => {
        const { container } = render(<HeadlineScore source={{ ...marcus, p0Score: 20 }} variant="stacked" />);
        expect(container.querySelector('[data-part="arc"]')).toHaveClass('stroke-red-500');
        expect(screen.getByRole('img', { name: 'ATS score 20%, Low match, threshold 72' })).toBeInTheDocument();
    });

    it('full: Priya-shaped keeps Partial match, amber', () => {
        const { container } = render(<HeadlineScore source={priya} variant="full" />);
        expect(screen.getByText('Partial match')).toHaveClass('text-amber-700');
        expect(container.textContent).not.toMatch(/Low match/);
        expect(container.querySelector('[data-part="arc"]')).toHaveClass('stroke-amber-500');
    });

    it('a strong match is untouched', () => {
        render(<HeadlineScore source={{ p0Score: 95, band: 'P0', bandLabel: 'Strong match', p0Threshold: 72 }} variant="full" />);
        expect(screen.getByText('Strong match')).toHaveClass('text-emerald-700');
    });
});
