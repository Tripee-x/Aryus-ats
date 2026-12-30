import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
vi.mock('../../components/ats/AdminSidebar', () => ({ default: () => <div /> }));
vi.mock('../../components/company/CompanySidebar', () => ({ default: () => <div /> }));
import apiClient from '../../api/apiClient';
import ScreeningRubricPage from './ScreeningRubricPage';

// The rubric screen speaks the words the PDF and the
// recruiter card speak (Core signal / Essential / Hard requirement / Risk check / Interview probe), an
// interview probe is a question and not a weighted rule, and a years requirement offers no partial state.
const rules = [
    { ruleId: 'P1', type: 'p0', description: 'Backend services in production', weight: 26, status: 'active', hardFilter: false, fieldTarget: 'work_experience' },
    { ruleId: 'R1', type: 'baseline', description: 'Has shipped Docker containers', weight: 10, status: 'active', hardFilter: false, fieldTarget: 'skills' },
    {
        ruleId: 'HF-YEARS', type: 'baseline', hardFilter: true, weight: null, status: 'active', fieldTarget: 'work_experience',
        description: '7+ years of experience. PASSES: 7 or more years. PARTIAL if: 5 to 7 years. FAILS if: under 5 years.',
    },
    { ruleId: 'RF1', type: 'red_flag', description: 'Job hopping every few months', weight: null, status: 'active', hardFilter: false, scorePenalty: 5 },
    {
        ruleId: 'IP1', type: 'interview_probe', weight: null, status: 'active', hardFilter: false,
        description: 'What did you try first, and what failed? PARTIAL if: they name one attempt. FAILS if: they cannot say.',
    },
];
const rubric = {
    id: 'rv1', version: 3, status: 'draft', rules, coverage: {}, consensus: null,
    rubricDsl: { rubric_dsl: { rules: [
        { rule_id: 'HF-YEARS', predicate: { type: 'range', field: 'total_experience_years', min: 7, max: 12 } },
    ] } },
    penaltyLimits: { perFlag: 15, total: 25 },
};

const open = async () => {
    render(
        <MemoryRouter initialEntries={['/admin/jobs/job-1/rubric']}>
            <Routes><Route path="/admin/jobs/:id/rubric" element={<ScreeningRubricPage />} /></Routes>
        </MemoryRouter>
    );
    await screen.findByText('The checklist');
};
const rowOf = (text) => screen.getByText(text, { exact: false }).closest('div.px-6');

it('says that the rubric did not load instead of offering to make a new one', async () => {
    localStorage.setItem('user', JSON.stringify({ role: 'admin' }));
    let broken = true;
    apiClient.get.mockImplementation((url) => {
        if (url === '/jobs/job-1') return Promise.resolve({ data: { job: { id: 'job-1', title: 'Backend Engineer' } } });
        return broken ? Promise.reject({ response: { status: 500, data: { error: 'Something went wrong on our side.' } } }) : Promise.resolve({ data: { rubric } });
    });
    render(
        <MemoryRouter initialEntries={['/admin/jobs/job-1/rubric']}>
            <Routes><Route path="/admin/jobs/:id/rubric" element={<ScreeningRubricPage />} /></Routes>
        </MemoryRouter>
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on our side.');
    expect(screen.queryByText(/No rubric for this role yet|Generate from job description/)).toBeNull();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The checklist')).toBeInTheDocument();
    cleanup();
});

describe('ScreeningRubricPage rule rows', () => {
    beforeEach(() => {
        localStorage.setItem('user', JSON.stringify({ role: 'admin' }));
        apiClient.get.mockImplementation((url) => {
            if (url === '/jobs/job-1') return Promise.resolve({ data: { job: { id: 'job-1', title: 'Backend Engineer' } } });
            if (url === '/screening/jobs/job-1/rubric') return Promise.resolve({ data: { rubric } });
            return Promise.reject(new Error(`unexpected GET ${url}`));
        });
    });
    afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

    it.each([
        [{ scoringStarted: 0, notScored: 0 }, 'Rubric finalised. New applicants will be scored against it.'],
        [{ scoringStarted: 2, notScored: 0 }, 'Rubric finalised. Scoring 2 waiting candidates.'],
        [{ scoringStarted: 0, notScored: 1, message: 'Live AI is off in the demo.' }, 'Rubric finalised. 1 waiting candidate not scored. Live AI is off in the demo.'],
    ])('finalising reports what happened to the waiting candidates: %j', async (answer, sentence) => {
        apiClient.post.mockResolvedValue({ data: { rubric: { ...rubric, status: 'frozen' }, ...answer } });
        await open();
        fireEvent.click(screen.getByRole('button', { name: /Finalise & start screening/ }));
        expect(await screen.findByText(sentence)).toBeInTheDocument();
    });

    it('shows an interview probe as a question: labelled, no weight box, no share of the score', async () => {
        await open();
        const row = rowOf('What did you try first');
        expect(within(row).getByText('Interview probe')).toBeInTheDocument();
        expect(within(row).getByText(/Probe in interview/i)).toBeInTheDocument();
        expect(within(row).getByText(/not scored/i)).toBeInTheDocument();
        expect(within(row).queryByRole('spinbutton')).toBeNull();
        expect(row.textContent).not.toMatch(/interview_probe|% of score|ignored/);
        // The scaffolding written for the scorer is not part of the question.
        expect(row.textContent).not.toMatch(/PARTIAL if|FAILS if/);
    });

    it('does not count a probe in the scored checks or in anyone\'s share of the score', async () => {
        await open();
        const scored = screen.getByText('Scored checks').nextSibling;
        expect(scored).toHaveTextContent('2');
        // 26 + 10 = 36 scored weight: the Core signal holds 72% and the Essential 28%; a probe never shifts them.
        expect(within(rowOf('Backend services in production')).getByText('72% of score')).toBeInTheDocument();
        expect(within(rowOf('Has shipped Docker')).getByText('28% of score')).toBeInTheDocument();
    });

    it('reads the tier in the vocabulary of the report, not the retired words', async () => {
        await open();
        expect(within(rowOf('Backend services in production')).getByText('Core signal')).toBeInTheDocument();
        expect(within(rowOf('Has shipped Docker')).getByText('Essential')).toBeInTheDocument();
        expect(within(rowOf('Job hopping')).getByText('Risk check')).toBeInTheDocument();
        expect(within(rowOf('7+ years')).getByText('Hard requirement')).toBeInTheDocument();
        const page = document.body.textContent;
        expect(page).not.toMatch(/Critical signal|Mandatory|Baseline\b/);
    });

    it('shows a years requirement without any partial clause (it is Met or Not met)', async () => {
        await open();
        const row = rowOf('7+ years');
        expect(row.textContent).toMatch(/PASSES: 7 or more years/);
        expect(row.textContent).toMatch(/FAILS if: under 5 years/);
        expect(row.textContent).not.toMatch(/partial/i);
    });
});
