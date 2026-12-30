// The order of the pipeline, as in server/utils/pipelineConfig.js.
const STAGE_ORDER = [
    'shortlist', 'recruiter_screen', 'manager_approval', 'bdm_submission', 'client_review', 'pm_approval',
    'ai_round', 'ai_review', 'tech_team_review', 'client_submission', 'real_interview', 'management_round',
    'document_check', 'closing',
];

// The stages to draw: the job's own, plus the one the candidate is in. A
// candidate can be in a stage the job does not list (an AI round assigned by
// hand, a direct closing); without it every stage would read "Upcoming".
export function visibleStageKeysOf(enabledKeys, currentKey) {
    const rank = STAGE_ORDER.indexOf(currentKey);
    if (rank === -1 || enabledKeys.includes(currentKey)) return enabledKeys;
    const next = enabledKeys.findIndex((key) => STAGE_ORDER.indexOf(key) > rank);
    return next === -1
        ? [...enabledKeys, currentKey]
        : [...enabledKeys.slice(0, next), currentKey, ...enabledKeys.slice(next)];
}
