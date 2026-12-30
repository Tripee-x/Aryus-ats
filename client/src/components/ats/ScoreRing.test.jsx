import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import ScoreRing from './ScoreRing';
import { clampScore } from './atsDisplay';

// The arc's length is score/100 of the ring's circumference.
afterEach(cleanup);

const arcOf = (container) => container.querySelector('[data-part="arc"]');
const circumferenceOf = (container) => 2 * Math.PI * Number(container.querySelector('circle').getAttribute('r'));
const arcLength = (container) => {
    const arc = arcOf(container);
    return arc ? Number(arc.getAttribute('stroke-dasharray').split(' ')[0]) : 0;
};

describe('ScoreRing', () => {
    it.each([0, 37, 66, 100])('fills %i% of the circle and shows the number with %', (score) => {
        const { container } = render(<ScoreRing score={score} tone="Baseline" label={`ATS score ${score}%`} />);
        expect(arcLength(container)).toBeCloseTo((score / 100) * circumferenceOf(container), 6);
        expect(screen.getByRole('img', { name: `ATS score ${score}%` })).toHaveTextContent(`${score}%`);
    });

    it('draws only the empty track at 0 (no round-cap dot)', () => {
        const { container } = render(<ScoreRing score={0} tone="Reject" label="ATS score 0%" />);
        expect(arcOf(container)).toBeNull();
        expect(container.querySelectorAll('circle')).toHaveLength(1);
        expect(container.textContent).toBe('0%');
    });

    it('starts the arc at 12 o\'clock', () => {
        const { container } = render(<ScoreRing score={50} tone="P0" label="x" />);
        expect(arcOf(container).getAttribute('transform')).toBe('rotate(-90 20 20)');
    });

    it('clamps scores below 0 and above 100', () => {
        expect(clampScore(-12)).toBe(0);
        expect(clampScore(140)).toBe(100);
        expect(clampScore('not a number')).toBe(0);
        const low = render(<ScoreRing score={-12} label="low" />);
        expect(arcOf(low.container)).toBeNull();
        expect(low.container.textContent).toBe('0%');
        low.unmount();
        const high = render(<ScoreRing score={140} label="high" />);
        expect(arcLength(high.container)).toBeCloseTo(circumferenceOf(high.container), 6);
        expect(high.container.textContent).toBe('100%');
    });

    it('colours the arc by band, slate for legacy or unknown', () => {
        const tone = (t) => arcOf(render(<ScoreRing score={50} tone={t} label={String(t)} />).container).getAttribute('class');
        expect(tone('P0')).toMatch(/stroke-emerald-500/);
        expect(tone('Baseline')).toMatch(/stroke-amber-500/);
        expect(tone('Reject')).toMatch(/stroke-red-500/);
        expect(tone('legacy')).toMatch(/stroke-slate-400/);
        expect(tone(undefined)).toMatch(/stroke-slate-400/);
    });

    it('uses the label as its accessible name and tooltip, and a separate title when given', () => {
        render(<ScoreRing score={66} tone="Baseline" label="ATS score 66%, Baseline, threshold 78" />);
        expect(screen.getByRole('img', { name: 'ATS score 66%, Baseline, threshold 78' }))
            .toHaveAttribute('title', 'ATS score 66%, Baseline, threshold 78');
        cleanup();
        render(<ScoreRing score={72} tone="legacy" label="Legacy ATS score 72%" title="Legacy: the old banded number" />);
        expect(screen.getByRole('img', { name: 'Legacy ATS score 72%' })).toHaveAttribute('title', 'Legacy: the old banded number');
    });

    it('sizes sm for the table, md with an ATS caption, lg for the assessment', () => {
        const sm = render(<ScoreRing score={66} size="sm" label="sm" />);
        expect(screen.getByRole('img', { name: 'sm' })).toHaveStyle({ width: '40px' });
        expect(sm.container.textContent).toBe('66%');
        sm.unmount();
        const md = render(<ScoreRing score={66} size="md" label="md" />);
        expect(md.container.textContent).toBe('ATS66%');
        md.unmount();
        render(<ScoreRing score={66} size="lg" label="lg" />);
        expect(screen.getByRole('img', { name: 'lg' })).toHaveStyle({ width: '72px' });
    });

    it('turns the arc animation off for reduced motion', () => {
        const { container } = render(<ScoreRing score={66} label="x" />);
        expect(arcOf(container).getAttribute('class')).toMatch(/motion-reduce:transition-none/);
    });
});
