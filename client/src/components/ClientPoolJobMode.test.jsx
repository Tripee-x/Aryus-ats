import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import ClientPoolJobMode from './ClientPoolJobMode';
import { isClientPoolJob } from '../utils/jobRecommendations';

describe('client pool jobs', () => {
    it('are chosen in the job form without needing a company', () => {
        const onSelect = vi.fn();
        render(<ClientPoolJobMode active={false} onSelect={onSelect} />);
        fireEvent.click(screen.getByRole('button', { name: /client pool/ }));
        expect(onSelect).toHaveBeenCalledWith(true);
    });

    it('are recognised by the pipeline setting only', () => {
        expect(isClientPoolJob({ pipelineConfig: '{"recommendationPool":"client_pool"}' })).toBe(true);
        expect(isClientPoolJob({ pipelineConfig: 'not json', company: { name: 'Client pool' } })).toBe(false);
    });
});
