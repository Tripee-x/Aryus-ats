import { expect, it } from 'vitest';
import { visibleStageKeysOf } from './pipelineStages';
import { formatLabel } from '../../utils/formatLabel';

it('draws the stage the candidate is in, in its place, when the job does not list it', () => {
    const job = ['shortlist', 'manager_approval', 'real_interview'];
    expect(visibleStageKeysOf(job, 'ai_round')).toEqual(['shortlist', 'manager_approval', 'ai_round', 'real_interview']);
    expect(visibleStageKeysOf(job, 'closing')).toEqual([...job, 'closing']);
    expect(visibleStageKeysOf(job, 'manager_approval')).toBe(job);
    expect(visibleStageKeysOf(job, 'not_a_stage')).toBe(job);
});

it('writes short forms in capitals', () => {
    expect(['ats_reviewed', 'ai_round', 'hr_admin', 'full_time', ''].map(formatLabel)).toEqual(['ATS Reviewed', 'AI Round', 'HR Admin', 'Full Time', '—']);
});
