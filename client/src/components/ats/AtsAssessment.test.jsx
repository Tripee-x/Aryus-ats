import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import apiClient from '../../api/apiClient';
import { RiskChecksCard, ATSFirstRoundScoresSection, RecruiterReadSection, ScoreAuditSection } from './AtsAssessment';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

// An empty `pros` array must not read "No verified strengths recorded." beside a real flagged concern
// on the risk card: that says the opposite of what the engine found. This renders the actual card, so
// the check holds wherever the sentence might come from.
//
// The risk card is `RiskChecksCard`, taking the `hr` shape buildAdvancedAtsBreakdown() returns: {
// flags, timeline: { careerGaps, educationGaps, ambiguities }, mustHavePct }.
describe('RiskChecksCard', () => {
    it('never claims no verified strengths recorded beside a real flagged concern', () => {
        const hr = {
            score: 62,
            mustHavePct: 62,
            pros: [],
            concerns: ['Resume claims 5 years with a tool the role requires 8+ years in.'],
            flags: ['Resume claims 5 years with a tool the role requires 8+ years in.'],
            timeline: {
                careerGaps: [],
                educationGaps: [],
                ambiguities: [],
            },
        };

        render(<RiskChecksCard hr={hr} />);

        expect(screen.queryByText(/no verified strengths recorded/i)).toBeNull();
        // Not a vacuous assertion: the flagged concern itself must actually render,
        // proving this mounted the real card rather than an empty/error state.
        expect(screen.getByText(/Resume claims 5 years/i)).toBeInTheDocument();
    });
});

// The report PDF is built from a CandidateScore row, so an application scored by
// the legacy engine (an atsScore but no score row) always got a 409 from the
// download. The detail API already says whether a row exists: the synced
// breakdown's scoreId, or latestScoreId. No row, no button.
describe('ATSFirstRoundScoresSection download button', () => {
    const legacyDisplay = {
        needsDetailedReview: false,
        technical: { score: 70, pros: [], concerns: [], mappingSummary: '' },
        hr: { score: 70, pros: [], concerns: [], consistency: '', educationGap: '', careerGap: '' },
    };
    const renderSection = (app, atsBreakdown) => render(
        <ATSFirstRoundScoresSection app={app} atsBreakdown={atsBreakdown} atsReviewDisplay={legacyDisplay} screeningPending={false} />
    );

    it('is not offered for a legacy score with no CandidateScore row', () => {
        renderSection({ id: 'app-1', atsScore: 72, latestScoreId: null }, { skillMatch: { score: 70, weight: 50 } });
        expect(screen.queryByRole('button', { name: /download report/i })).toBeNull();
    });

    it('is offered when the application has a CandidateScore row', () => {
        renderSection({ id: 'app-2', atsScore: 72, latestScoreId: 'score-1' }, { skillMatch: { score: 70, weight: 50 } });
        expect(screen.getByRole('button', { name: /download report/i })).toBeInTheDocument();
    });

    it('is offered when only the synced breakdown names the score row', () => {
        renderSection({ id: 'app-3', atsScore: 72, latestScoreId: null }, { scoreId: 'score-2' });
        expect(screen.getByRole('button', { name: /download report/i })).toBeInTheDocument();
    });
});


// The ATS recommends and HR decides (docs/ATS_SCORING_STRATEGY.md §1-3): a candidate who missed a hard
// requirement is a Low match with a lowered score, the miss is named, and every per-criterion verdict
// is one of three states (Met / Partly met / Not met). A partial is never collapsed into met or not
// met, and never printed as the engine's raw word.
describe('ATSFirstRoundScoresSection: a low match', () => {
    const display = {
        needsDetailedReview: false,
        technical: { score: 4, pros: [], concerns: [], mappingSummary: '' },
        hr: { score: 0, pros: [], concerns: [], consistency: '', educationGap: '', careerGap: '' },
    };
    const lowMatch = {
        engine: 'advanced', p0Score: 4, band: 'Reject', bandLabel: 'Low match', p0Threshold: 75, scoreId: 'score-9',
        realizedScore: 14, hr: {},
        mustHaves: [{ label: '7+ years of experience', status: 'Not met', quote: '' }],
        reviewNeeded: ['Requirement not met: 7+ years of experience (role dates show 5.1). Score lowered; the recruiter decides.'],
    };

    it('says Low match, names the miss, shows the pre-requirement score, and never says Reject', () => {
        const { container } = render(
            <ATSFirstRoundScoresSection app={{ id: 'a', atsScore: 4 }} atsBreakdown={lowMatch} atsReviewDisplay={display} screeningPending={false} />
        );
        expect(screen.getByText('Low match')).toBeInTheDocument();
        expect(screen.getByText(/Requirement not met: 7\+ years of experience \(role dates show 5\.1\)/)).toBeInTheDocument();
        expect(screen.getByText('Rubric score before the requirement: 14%')).toBeInTheDocument();
        expect(screen.getByRole('img', { name: /ATS score 4%, Low match/ })).toHaveTextContent('4%');
        expect(container.textContent).not.toMatch(/reject/i);
    });
});

describe('RecruiterReadSection: mandatory requirements in three states', () => {
    const breakdown = (mustHaves) => ({ engine: 'advanced', mustHaves, keyPoints: [], recruiterRead: null });

    it('shows Met, Partly met and Not met, never the engine\'s raw "Partial"', () => {
        const { container } = render(<RecruiterReadSection atsBreakdown={breakdown([
            { label: 'Has a degree', status: 'Met', quote: '' },
            { label: 'Has shipped Docker', status: 'Partial', quote: 'containerised the build' },
            { label: '7+ years of experience', status: 'Not met', quote: '' },
        ])} />);
        expect(screen.getByText('Met')).toBeInTheDocument();
        expect(screen.getByText('Partly met')).toBeInTheDocument();
        expect(screen.getByText('Not met')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/\bPartial\b/);
        // The header counts each state it names.
        expect(screen.getByText('1 not met')).toBeInTheDocument();
        expect(screen.getByText('1 partly met')).toBeInTheDocument();
    });

    it('a requirement nobody decided reads Not assessed, whichever old word the payload carries', () => {
        // One vocabulary with the PDF and the recruiter card (displayVocabulary.js): the
        // undecided state is "Not assessed", never a fifth word.
        const { container } = render(<RecruiterReadSection atsBreakdown={breakdown([
            { label: 'A', status: 'Needs checking', quote: '' },
            { label: 'B', status: 'Not checked', quote: '' },
            { label: 'C', status: 'Not assessed', quote: '' },
        ])} />);
        expect(screen.getAllByText('Not assessed')).toHaveLength(3);
        expect(container.textContent).not.toMatch(/Needs checking|Not checked/);
    });

    it('does not claim a missed requirement rules anyone out', () => {
        const { container } = render(<RecruiterReadSection atsBreakdown={{ engine: 'advanced', mustHaves: [], keyPoints: ['one point'], recruiterRead: null }} />);
        expect(container.textContent).not.toMatch(/ruled out|rule anyone out|automatically/i);
        expect(container.textContent).toMatch(/lowers no candidate's score/);
    });
});

describe('ScoreAuditSection: the arithmetic in the same words and numbers', () => {
    const audit = {
        scoreId: 'score-9',
        computed: {
            classification: 'Reject', overallScore: 4, p0Score: 4, realizedScore: 14, evaluatedScore: 20,
            verifiedQuoteRate: 1, coverage: 1, quotesChecked: 3, quotesVerified: 3,
            capReason: 'hard_requirement_failed', confidence: 'high',
        },
        modelReported: { classification: 'Reject', overallScore: 31, p0Score: 20 },
        drift: { classificationDiffers: false, overallDelta: -27, p0Delta: -16 },
        model: { model: 'stub', latency_ms: 1000 },
        rules: [
            { ruleId: 'R1', type: 'p0', weight: 10, verdict: 'pass', earned: 10, criteria: 'Has a degree', reviewReasons: [] },
            { ruleId: 'R2', type: 'p0', weight: 10, verdict: 'partial', earned: 5, criteria: 'Has shipped Docker', reviewReasons: [] },
            { ruleId: 'R3', type: 'hard_filter', weight: null, verdict: 'fail', earned: 0, criteria: '7+ years', reviewReasons: ['machine_reject', 'hard_filter_failed'] },
            { ruleId: 'R4', type: 'p0', weight: 5, verdict: 'needs_review', earned: 0, criteria: 'Owns a system', reviewReasons: [] },
        ],
        secondOpinion: null,
    };

    const open = async () => {
        apiClient.get.mockResolvedValue({ data: audit });
        const view = render(<ScoreAuditSection scoreId="score-9" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        return view;
    };

    // Interview probes: unscored questions for the interviewer. They follow the rules table as their own
    // list, in the server's words, and carry no verdict word.
    it('lists each interview probe as "Probe in interview: <question>", apart from the verdict rows', async () => {
        apiClient.get.mockResolvedValue({ data: { ...audit, probes: [
            { ruleId: 'IP1', question: 'What was tried and dropped on the settlement engine?', text: 'Probe in interview: What was tried and dropped on the settlement engine?' },
            { ruleId: 'IP2', question: 'How did the queue behave at ten times the load?', text: 'Probe in interview: How did the queue behave at ten times the load?' },
        ] } });
        const { container } = render(<ScoreAuditSection scoreId="score-9" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        expect(screen.getByText('Probe in interview: What was tried and dropped on the settlement engine?')).toBeInTheDocument();
        expect(screen.getByText('Probe in interview: How did the queue behave at ten times the load?')).toBeInTheDocument();
        // Not in the rules table: the table's rows are the four rules only.
        expect(container.querySelectorAll('tbody tr')).toHaveLength(4);
        expect(container.textContent).toMatch(/not scored/i);
    });

    it('shows no probe list at all when the rubric has none, or the audit predates probes', async () => {
        const { container } = await open();
        expect(container.textContent).not.toMatch(/Probe in interview/);
        cleanup();
        apiClient.get.mockResolvedValue({ data: { ...audit, probes: [] } });
        const again = render(<ScoreAuditSection scoreId="score-9" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        expect(again.container.textContent).not.toMatch(/Probe in interview/);
    });

    it('prints the second-opinion trigger without the P0 tier code', async () => {
        apiClient.get.mockResolvedValue({ data: { ...audit, secondOpinion: {
            ran: true, agreed: true, reason: 'computed P0 score 71 sits within 12 points of the 75 threshold',
        } } });
        const { container } = render(<ScoreAuditSection scoreId="score-9" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        expect(container.textContent).toMatch(/computed match score 71 sits within 12 points of the 75 strong-match threshold/);
        expect(container.textContent).not.toMatch(/\bP0\b/);
    });

    it('shows three verdict states, the band as Low match, and no Reject', async () => {
        const { container } = await open();
        expect(screen.getByText('Met')).toBeInTheDocument();
        expect(screen.getByText('Partly met')).toBeInTheDocument();
        expect(screen.getByText('Not met')).toBeInTheDocument();
        expect(screen.getByText('Not assessed')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/Needs checking/);
        expect(container.textContent).not.toMatch(/\b(pass|partial|fail|needs_review)\b/);
        expect(container.textContent).not.toMatch(/reject/i);
        expect(container.textContent).not.toMatch(/machine/i);
    });

    it('the headline number is p0Score, and the pre-requirement score is labelled as such', async () => {
        await open();
        const tile = screen.getByText('Computed').parentElement;
        expect(tile).toHaveTextContent('4');
        expect(tile).toHaveTextContent('Low match');
        expect(tile).toHaveTextContent('Rubric score before the requirement 14');
        // The banded sort value is not offered as the score.
        expect(tile.textContent).not.toMatch(/\b31\b/);
        const model = screen.getByText('Model said').parentElement;
        expect(model).toHaveTextContent('20');
        expect(model).toHaveTextContent('Low match');
    });

    it('reads the legacy machine_reject reason code as requirement not met', async () => {
        await open();
        expect(screen.getByText(/requirement not met, hard filter failed/)).toBeInTheDocument();
    });
});

// The same words as the PDF, years never partial, and risk checks read the right way round.
describe('one vocabulary with the report: Hard requirement and Essential, never "must-have"', () => {
    it('names the mandatory list "Hard requirements", as the PDF and the recruiter card do', () => {
        const { container } = render(<RecruiterReadSection atsBreakdown={{ engine: 'advanced', keyPoints: [], recruiterRead: null,
            mustHaves: [{ label: '7+ years of experience', status: 'Not met', quote: '' }] }} />);
        expect(container.textContent).toMatch(/Hard requirements for this role/);
        expect(container.textContent).not.toMatch(/Mandatory for this role/);
    });

    it('the empty state says no hard requirement is set, and still says a miss lowers no score', () => {
        const { container } = render(<RecruiterReadSection atsBreakdown={{ engine: 'advanced', mustHaves: [], keyPoints: ['one point'], recruiterRead: null }} />);
        expect(container.textContent).toMatch(/No hard requirement set for this role/);
        expect(container.textContent).toMatch(/lowers no candidate's score/);
        expect(container.textContent).not.toMatch(/mandatory/i);
    });

    it('labels the share of graded Essentials as "Essentials evidenced", not must-haves', () => {
        const { container } = render(<RiskChecksCard hr={{ mustHavePct: 62, flags: [], timeline: { careerGaps: [], educationGaps: [], ambiguities: [] } }} />);
        expect(screen.getByText('Essentials evidenced:')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/must-have/i);
    });

    it('says what decided the band in the words of the recruiter card', async () => {
        const audit = {
            scoreId: 's', computed: { classification: 'Baseline', p0Score: 60, capReason: 'stated_must_have_missing', confidence: 'high' },
            rules: [], secondOpinion: null,
        };
        apiClient.get.mockResolvedValue({ data: audit });
        const { container } = render(<ScoreAuditSection scoreId="s" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        expect(container.textContent).not.toMatch(/must-have/i);
        expect(container.textContent).toMatch(/job description lists as required is missing/);
    });
});

describe('ScoreAuditSection: years is Met or Not met, and a risk check reads the right way round', () => {
    const base = {
        scoreId: 's', computed: { classification: 'Reject', p0Score: 4, realizedScore: 14, capReason: 'hard_requirement_failed', confidence: 'high' },
        secondOpinion: null,
    };
    const years = 'work_experience shows 5-7 years. PASSES: 5 to 7 years. PARTIAL if: 4 to 5 years. FAILS if: under 4 years.';
    const audit = {
        ...base,
        rules: [
            { ruleId: 'HF1', type: 'hard_filter', weight: null, verdict: 'fail', earned: 0, evaluator: 'deterministic', criteria: years, reviewReasons: [] },
            { ruleId: 'R2', type: 'p0', weight: 10, verdict: 'partial', earned: 5, evaluator: 'llm', criteria: 'Docker in production. PASSES: shipped. PARTIAL if: only dev use.', reviewReasons: [] },
            { ruleId: 'RF1', type: 'red_flag', weight: null, verdict: 'fail', earned: 0, evaluator: 'llm', criteria: 'Same scope repeated across all roles', reviewReasons: [] },
            { ruleId: 'RF2', type: 'red_flag', weight: null, verdict: 'pass', earned: 0, evaluator: 'llm', criteria: 'Job hopping every few months', quote: 'four roles in two years', reviewReasons: [] },
        ],
    };
    const open = async (data = audit) => {
        apiClient.get.mockResolvedValue({ data });
        const view = render(<ScoreAuditSection scoreId="s" />);
        fireEvent.click(screen.getByRole('button', { name: /show the arithmetic/i }));
        await screen.findByText('Computed');
        return view;
    };
    const rowOf = (view, id) => [...view.container.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(id));

    it('never puts a PARTIAL clause on a years rule, but leaves a model-graded rule\'s guidance alone', async () => {
        const view = await open();
        const yearsRow = rowOf(view, 'HF1');
        expect(yearsRow.querySelector('[title]').getAttribute('title')).not.toMatch(/partial/i);
        expect(yearsRow.querySelector('[title]').getAttribute('title')).toMatch(/FAILS if: under 4 years/);
        expect(rowOf(view, 'R2').querySelector('[title]').getAttribute('title')).toMatch(/PARTIAL if: only dev use/);
    });

    it('a stored partial on a years rule is shown as stored, with the reason it is not offered today', async () => {
        const view = await open({ ...base, rules: [
            { ruleId: 'HF1', type: 'hard_filter', weight: null, verdict: 'partial', earned: 0, evaluator: 'deterministic', criteria: '7+ years of experience', reviewReasons: [] },
            { ruleId: 'R2', type: 'p0', weight: 10, verdict: 'partial', earned: 5, evaluator: 'llm', criteria: 'Has shipped Docker', reviewReasons: [] },
        ] });
        expect(rowOf(view, 'HF1').textContent).toMatch(/Partly met/);
        expect(rowOf(view, 'HF1').textContent).toMatch(/scored before years became Met or Not met/i);
        expect(rowOf(view, 'R2').textContent).not.toMatch(/scored before years/i);
    });

    it('a risk check that was not found reads "Not found", never "Not met"; one that fired reads "Found"', async () => {
        const view = await open();
        const clear = rowOf(view, 'RF1');
        const fired = rowOf(view, 'RF2');
        expect(clear.textContent).toMatch(/Not found/);
        expect(clear.textContent).not.toMatch(/Not met|Met\b/);
        expect(fired.textContent).toMatch(/Found/);
        expect(fired.textContent).toMatch(/four roles in two years/);
    });

    it('prints the rule tier in words, not the stored code', async () => {
        const view = await open();
        expect(rowOf(view, 'HF1').textContent).toMatch(/Hard requirement/);
        expect(rowOf(view, 'R2').textContent).toMatch(/Core signal/);
        expect(rowOf(view, 'RF1').textContent).toMatch(/Risk check/);
        expect(view.container.textContent).not.toMatch(/\bhard_filter\b|\bred_flag\b|\bp0\b/);
    });

    it('says a computed rule was calculated by the engine, not that it was computed from dates', async () => {
        const view = await open();
        expect(rowOf(view, 'HF1').textContent).toMatch(/calculated by rule/);
        expect(view.container.textContent).not.toMatch(/computed from dates/);
    });
});
