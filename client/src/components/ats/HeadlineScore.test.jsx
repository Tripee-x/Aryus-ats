import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom';
import HeadlineScore from './HeadlineScore';
import { headlineScoreOf, headlineText, headlineLabel } from './atsDisplay';

// Every headline shows the raw P0 score, the band it earned and the rubric's threshold through this
// one helper and component, never the banded 30-100 score. A row the advanced engine never scored
// keeps its old number, labelled as legacy.
const advanced = { engine: 'advanced', p0Score: 68, band: 'Baseline', p0Threshold: 75, technical: { score: 68 } };

afterEach(cleanup);

describe('headlineScoreOf', () => {
    it('reads the raw P0 score, band and threshold, never the banded atsScore', () => {
        expect(headlineScoreOf(advanced, 61)).toEqual({ kind: 'p0', p0Score: 68, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 75, realizedScore: null });
    });

    it('reads the stored JSON string the list endpoints return', () => {
        expect(headlineScoreOf(JSON.stringify(advanced), 61).p0Score).toBe(68);
    });

    it('reads a flat serializer row (bulk upload, review queue) with the same fields', () => {
        expect(headlineScoreOf({ p0Score: 80, band: 'P0', p0Threshold: null }, 74)).toEqual({ kind: 'p0', p0Score: 80, band: 'P0', bandLabel: 'Strong match', p0Threshold: null, realizedScore: null });
    });

    it('falls back to the legacy number when there is no P0 score', () => {
        // A legacy-engine breakdown (no engine, no p0Score), and an advanced copy
        // written before the P0 fields existed.
        expect(headlineScoreOf({ skillMatch: { score: 70 } }, 72)).toEqual({ kind: 'legacy', score: 72 });
        expect(headlineScoreOf({ engine: 'advanced', technical: { score: 55 } }, 59)).toEqual({ kind: 'legacy', score: 59 });
    });

    it('says not scored when there is neither', () => {
        expect(headlineScoreOf(null, null)).toEqual({ kind: 'none' });
        expect(headlineScoreOf('not json', undefined)).toEqual({ kind: 'none' });
    });

    it('words the headline once, for badges and toasts alike', () => {
        expect(headlineText(headlineScoreOf(advanced, 61))).toBe('ATS 68% · Partial match');
        expect(headlineText(headlineScoreOf({}, 72))).toBe('Legacy ATS 72%');
        expect(headlineText(headlineScoreOf({}, null))).toBe(null);
    });

    it('names the ring with score, band and threshold in words', () => {
        expect(headlineLabel(headlineScoreOf(advanced))).toBe('ATS score 68%, Partial match, threshold 75');
        expect(headlineLabel(headlineScoreOf({ p0Score: 80, band: 'P0', p0Threshold: null }))).toBe('ATS score 80%, Strong match');
        expect(headlineLabel(headlineScoreOf({ p0Score: 40 }))).toBe('ATS score 40%, not assessed');
        expect(headlineLabel(headlineScoreOf({}, 72))).toBe('Legacy ATS score 72%');
        expect(headlineLabel(headlineScoreOf(null, null))).toBe(null);
    });
});

const noP0Text = (container) => {
    expect(container.textContent).not.toMatch(/P0/);
    expect(container.textContent).not.toMatch(/\/100/);
};

describe('HeadlineScore', () => {
    it('pill: a ring showing the percentage, band and threshold in its name and tooltip', () => {
        const { container } = render(<HeadlineScore source={advanced} legacyScore={61} />);
        const ring = screen.getByRole('img', { name: 'ATS score 68%, Partial match, threshold 75' });
        expect(ring).toHaveAttribute('title', 'ATS score 68%, Partial match, threshold 75');
        expect(ring).toHaveTextContent('68%');
        expect(screen.queryByText(/61/)).toBeNull();
        noP0Text(container);
    });

    it('stacked (table cell) is the small ring alone: no "P0" text, no band word', () => {
        const { container } = render(<HeadlineScore source={{ ...advanced, band: 'P0', p0Score: 82 }} legacyScore={61} variant="stacked" />);
        const ring = screen.getByRole('img', { name: /ATS score 82%, Strong match, threshold 75/ });
        expect(ring).toHaveStyle({ width: '40px', height: '40px' });
        expect(container.textContent).toBe('82%');
        noP0Text(container);
    });

    it('full (assessment headline) is a large ring with the band and threshold in words', () => {
        const { container } = render(<HeadlineScore source={advanced} variant="full" />);
        expect(screen.getByRole('img', { name: 'ATS score 68%, Partial match, threshold 75' })).toHaveStyle({ width: '72px' });
        expect(screen.getByText('68%')).toBeInTheDocument();
        expect(screen.getByText('Partial match')).toBeInTheDocument();
        expect(screen.getByText('Threshold 75')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/\/100/);
    });

    it('no tooltip names the P0 tier as an outcome (full and legacy variants)', () => {
        // "P0" is a rubric tier name, never an outcome word (docs/ATS_SCORING_STRATEGY.md §2).
        const { container } = render(<HeadlineScore source={advanced} variant="full" />);
        render(<HeadlineScore source={{}} legacyScore={72} variant="full" />, { container: container.appendChild(document.createElement('div')) });
        const titles = [...container.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
        expect(titles.length).toBeGreaterThanOrEqual(3);
        for (const title of titles) expect(title).not.toMatch(/\bP0\b/);
        expect(screen.getByText('Threshold 75')).toHaveAttribute('title', 'The score this rubric requires for a Strong match');
    });

    it('shows a legacy number in a slate ring labelled legacy', () => {
        render(<HeadlineScore source={{}} legacyScore={72} variant="stacked" />);
        const ring = screen.getByRole('img', { name: 'Legacy ATS score 72%' });
        expect(ring.getAttribute('title')).toMatch(/^Legacy ATS score 72%\. The old banded ATS number/);
        expect(ring).toHaveTextContent('72%');
        expect(ring.querySelector('[data-part="arc"]')).toHaveClass('stroke-slate-400');
    });

    it('renders the page\'s own empty state when nothing is scored', () => {
        const { container } = render(<HeadlineScore source={null} legacyScore={null} />);
        expect(container).toBeEmptyDOMElement();
        render(<HeadlineScore source={null} legacyScore={null} empty={<span>—</span>} />);
        expect(screen.getByText('—')).toBeInTheDocument();
    });
});


// The ATS never rejects (docs/ATS_SCORING_STRATEGY.md §1). A candidate who missed a hard requirement
// is a LOW MATCH with a lowered score, the miss is named, and the rubric score before it is shown,
// labelled. The stored enum `Reject` is a code (it still picks the ring's tone) and is never printed.
describe('HeadlineScore: a low match never says Reject', () => {
    const note = 'Requirement not met: 7+ years of experience (role dates show 5.1). Score lowered; the recruiter decides.';
    const lowMatch = {
        engine: 'advanced', p0Score: 2, band: 'Reject', bandLabel: 'Low match', p0Threshold: 75,
        realizedScore: 7, reviewNeeded: [note],
    };

    it('full: "Low match", the requirement reason, and the labelled pre-requirement score', () => {
        const { container } = render(<HeadlineScore source={lowMatch} variant="full" />);
        expect(screen.getByText('Low match')).toBeInTheDocument();
        expect(screen.getByText(note)).toBeInTheDocument();
        expect(screen.getByText('Rubric score before the requirement: 7%')).toBeInTheDocument();
        // The headline number is p0Score (the lowered one), the same as the server's.
        expect(screen.getByRole('img', { name: 'ATS score 2%, Low match, threshold 75' })).toHaveTextContent('2%');
        expect(container.textContent).not.toMatch(/reject/i);
    });

    it('full: still names the miss for a payload that carries no note or mandatory list', () => {
        render(<HeadlineScore source={{ p0Score: 4, band: 'Reject' }} variant="full" />);
        expect(screen.getByText('Low match')).toBeInTheDocument();
        expect(screen.getByText(/Requirement not met: a hard requirement was not met/)).toBeInTheDocument();
        expect(screen.queryByText(/Rubric score before the requirement/)).toBeNull();
    });

    it('full: uses the mandatory checks the gate marked Not met when there is no note', () => {
        render(<HeadlineScore variant="full" source={{ p0Score: 4, band: 'Reject', mustHaves: [{ label: '7+ years of experience', status: 'Not met' }] }} />);
        expect(screen.getByText('Requirement not met: 7+ years of experience')).toBeInTheDocument();
    });

    it('pill and stacked: the ring is named "Low match" and its tooltip carries the reason', () => {
        for (const variant of ['pill', 'stacked']) {
            const { container, unmount } = render(<HeadlineScore source={lowMatch} variant={variant} />);
            const ring = screen.getByRole('img', { name: 'ATS score 2%, Low match, threshold 75' });
            expect(ring.getAttribute('title')).toMatch(/^ATS score 2%, Low match, threshold 75\. Requirement not met: 7\+ years of experience/);
            expect(container.textContent).toMatch(/2%$/);
            expect(ring.getAttribute('title')).not.toMatch(/reject/i);
            expect(ring.getAttribute('aria-label')).not.toMatch(/reject/i);
            unmount();
        }
    });

    it('prefers the server\'s bandLabel over the band code', () => {
        render(<HeadlineScore source={{ p0Score: 50, band: 'Baseline', bandLabel: 'Partial match' }} variant="full" />);
        expect(screen.getByText('Partial match')).toBeInTheDocument();
        cleanup();
        // The code and the label may disagree (a newer label set); the label is what is printed.
        render(<HeadlineScore source={{ p0Score: 50, band: 'Baseline', bandLabel: 'Some newer wording' }} variant="full" />);
        expect(screen.getByText('Some newer wording')).toBeInTheDocument();
        expect(screen.queryByText('Baseline')).toBeNull();
    });

    it('falls back to the mirror for an old payload with no bandLabel (Reject reads Low match)', () => {
        const { container } = render(<HeadlineScore source={{ p0Score: 2, band: 'Reject' }} variant="full" />);
        expect(screen.getByText('Low match')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/reject/i);
        expect(container.textContent).not.toMatch(/\bP0\b|Baseline/);
    });

    it('keeps the ring\'s tone keyed on the stored code', () => {
        const { container } = render(<HeadlineScore source={lowMatch} variant="stacked" />);
        expect(container.querySelector('[data-part="arc"]')).toHaveClass('stroke-red-500');
    });

    it('a row with a missed requirement, banded by score, keeps the note but prints no "before the requirement" copy of its own headline', () => {
        render(<HeadlineScore source={{ p0Score: 41, band: 'Baseline', realizedScore: 41, reviewNeeded: [note] }} variant="full" />);
        expect(screen.getByText(note)).toBeInTheDocument();
        expect(screen.queryByText(/before the requirement/)).toBeNull();
    });

    it('a strong or partial match shows no requirement reason and no pre-requirement score', () => {
        render(<HeadlineScore source={{ p0Score: 82, band: 'P0', realizedScore: 82, mustHaves: [{ label: 'x', status: 'Not met' }] }} variant="full" />);
        expect(screen.getByText('Strong match')).toBeInTheDocument();
        expect(screen.queryByText(/Requirement not met/)).toBeNull();
        expect(screen.queryByText(/before the requirement/)).toBeNull();
    });
});
