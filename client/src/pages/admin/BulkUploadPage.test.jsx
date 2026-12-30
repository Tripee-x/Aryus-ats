import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom';

vi.mock('../../api/apiClient', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
import apiClient from '../../api/apiClient';
import { BulkUploadPanel } from './BulkUploadPage';

// A refresh mid-batch rejoins the batch saved in localStorage. It used to come
// back with the job title blank, because only the batch id was restored and the
// job lived in React state. The status response carries the batch's jobId, so
// the rejoined batch names its job again.
describe('BulkUploadPanel refresh restore', () => {
    beforeEach(() => {
        localStorage.setItem('bulkUploadBatchId', 'batch-1');
        apiClient.get.mockImplementation((url) => {
            if (url === '/jobs') return Promise.resolve({ data: [{ id: 'job-1', status: 'published', title: 'Example Backend Role' }] });
            if (url === '/ats/bulk-upload/batch-1/status') {
                return Promise.resolve({ data: { batchId: 'batch-1', status: 'parsed', jobId: 'job-1', screeningMode: 'deferred', items: [] } });
            }
            return Promise.reject(new Error(`unexpected GET ${url}`));
        });
    });
    afterEach(() => {
        cleanup();
        localStorage.clear();
        vi.clearAllMocks();
    });

    it('rejoins the saved batch with its job, not a blank title', async () => {
        render(<MemoryRouter><BulkUploadPanel /></MemoryRouter>);
        expect(await screen.findByText('Review Batch — Example Backend Role')).toBeInTheDocument();
    });
});

it('says once that resumes were saved but not scored, and why', async () => {
    const reason = 'You have used your share of the AI allowance for today.';
    localStorage.setItem('bulkUploadBatchId', 'batch-2');
    apiClient.get.mockImplementation((url) => Promise.resolve({ data: url === '/jobs'
        ? [{ id: 'job-1', status: 'published', title: 'Example Backend Role' }]
        : {
            batchId: 'batch-2', status: 'committing', jobId: 'job-1', screeningMode: 'deferred', items: [
                { id: '1', status: 'scoring', applicationId: 'a1', candidateName: 'Example One' },
                { id: '2', status: 'failed', applicationId: 'a2', candidateName: 'Example Two', failureReason: reason },
                { id: '3', status: 'failed', applicationId: 'a3', candidateName: 'Example Three', failureReason: reason },
                { id: '4', status: 'failed', applicationId: null, fileName: 'broken.pdf', failureReason: 'This file is damaged.' },
            ],
        } }));
    render(<MemoryRouter><BulkUploadPanel /></MemoryRouter>);
    expect(await screen.findByText('2 resumes were saved but not scored.')).toBeInTheDocument();
    expect(screen.getAllByText(reason)).toHaveLength(1);
    expect(screen.getAllByText('Not scored')).toHaveLength(2);
    expect(screen.getByText('This file is damaged.')).toBeInTheDocument();
    cleanup();
    localStorage.clear();
});
