/**
 * Pipeline Configuration Utility
 * Manages the customizable per-job recruitment pipeline.
 */

const ALL_PIPELINE_STAGES = [
    { key: 'shortlist',         label: 'Shortlist / ATS Review', description: 'First-round technical and HR ATS scoring with manager shortlisting', skippable: false, statusLabel: 'Shortlist Review' },
    { key: 'recruiter_screen',  label: 'Recruiter Screen',   description: 'Recruiter screens and approves the profile internally',            skippable: true,  statusLabel: 'Recruiter Screen' },
    { key: 'manager_approval',  label: 'Manager Approval',   description: 'Recruitment Manager reviews and approves before client submission', skippable: true,  statusLabel: 'Manager Approval' },
    { key: 'bdm_submission',    label: 'Client Submission',  description: 'Recruitment Manager submits an approved profile to the client',    skippable: true,  statusLabel: 'Client Submission' },
    { key: 'client_review',     label: 'Client Review',      description: 'Client TA team reviews the submitted profile against the JD',      skippable: true,  statusLabel: 'Client Review' },
    { key: 'pm_approval',       label: 'PM Approval',        description: 'Project Manager approves profile and requests interview scheduling', skippable: true,  statusLabel: 'PM Approval' },
    { key: 'ai_round',          label: 'AI Round',           description: 'Single AI assessment containing selected chat and video parts',       skippable: true, statusLabel: 'AI Round' },
    { key: 'ai_review',         label: 'AI Review',          description: 'Staff reviews the combined AI assessment report',                   skippable: true,  statusLabel: 'AI Review' },
    { key: 'tech_team_review',  label: 'Tech Team Review',   description: 'Recruitment Manager forwards the completed AI assessment to the technical team', skippable: true, statusLabel: 'Tech Team Review' },
    { key: 'client_submission', label: 'Sent to Client',     description: 'Recruitment Manager sends the completed candidate package to the client', skippable: true, statusLabel: 'Sent to Client' },
    { key: 'real_interview',    label: 'Live Interview',     description: 'Real interview via Teams/Video call with staff',                   skippable: true,  statusLabel: 'Live Interview' },
    { key: 'management_round',  label: 'Management Round',   description: 'Final management review and approval',                             skippable: true,  statusLabel: 'Management Round' },
    { key: 'document_check',    label: 'Document Verification', description: 'Background check and document upload/verification',             skippable: true,  statusLabel: 'Document Check' },
    { key: 'closing',           label: 'Closing',            description: 'Final hiring decision - selected or rejected',                     skippable: true, statusLabel: 'Closing' }
];

// Role gates: defines which roles can advance a candidate OUT of that stage.
// Internal staff can manage operational progression; super admin and HR admin can override.
const INTERNAL_STAFF_GATES = ['recruitment_manager', 'hr_admin', 'super_admin', 'recruiter', 'bdm', 'hiring_manager'];
const STAGE_ROLE_GATES = {
    recruiter_screen: INTERNAL_STAFF_GATES,
    manager_approval: INTERNAL_STAFF_GATES,
    bdm_submission:   INTERNAL_STAFF_GATES,
    client_review:    INTERNAL_STAFF_GATES,
    pm_approval:      INTERNAL_STAFF_GATES,
};

const DEFAULT_STAGE_KEYS = ALL_PIPELINE_STAGES.map(s => s.key);
const REQUESTED_FLOW_DEFAULTS = ['shortlist', 'ai_round', 'ai_review', 'tech_team_review', 'client_submission', 'document_check'];
const LEGACY_STAGE_ALIASES = {
    mcq_round: 'ai_round',
    chat_round: 'ai_round',
    video_round: 'ai_round',
    chat_review: 'ai_review',
    video_review: 'ai_review'
};

const NON_SKIPPABLE_STAGES = ALL_PIPELINE_STAGES.filter(s => !s.skippable).map(s => s.key);

/**
 * Parse pipeline config from a Job record.
 */
const parsePipelineConfig = (job) => {
    if (!job || !job.pipelineConfig) return { stages: REQUESTED_FLOW_DEFAULTS };
    try {
        const config = typeof job.pipelineConfig === 'string' ? JSON.parse(job.pipelineConfig) : job.pipelineConfig;
        if (config && Array.isArray(config.stages) && config.stages.length > 0) return validatePipelineConfig(config);
        return { stages: REQUESTED_FLOW_DEFAULTS };
    } catch {
        return { stages: REQUESTED_FLOW_DEFAULTS };
    }
};

/**
 * Get the ordered list of enabled pipeline stage keys for a job.
 */
const getJobPipeline = (job) => {
    const config = parsePipelineConfig(job);
    // Ensure non-skippable stages are always included, in correct order
    const enabledSet = new Set(config.stages);
    for (const key of NON_SKIPPABLE_STAGES) {
        enabledSet.add(key);
    }
    // Return stages in master order, filtered to enabled ones
    return DEFAULT_STAGE_KEYS.filter(key => enabledSet.has(key));
};

/**
 * Get the next stage after the given current stage, skipping disabled stages. A candidate can be at
 * a stage the job leaves out (an AI interview given by hand), and goes on to the next one it has.
 * Returns null if at the end.
 */
const getNextStage = (job, currentStage) => {
    const pipeline = getJobPipeline(job);
    const normalizedCurrentStage = LEGACY_STAGE_ALIASES[currentStage] || currentStage;
    const position = DEFAULT_STAGE_KEYS.indexOf(normalizedCurrentStage);
    if (position === -1) return null;
    return pipeline.find((key) => DEFAULT_STAGE_KEYS.indexOf(key) > position) || null;
};

/**
 * The job's pipeline as one candidate goes through it: the job's own stages, the two AI stages when
 * an AI interview was given, and the stage the candidate is at. In the form the job stores it.
 */
const pipelineConfigFor = (application) => {
    const stored = application.job?.pipelineConfig;
    if (!stored) return stored;
    const current = LEGACY_STAGE_ALIASES[application.pipelineStage] || application.pipelineStage;
    const extra = [...(application.interviewAssignmentId ? ['ai_round', 'ai_review'] : []), current];
    let config;
    try { config = typeof stored === 'string' ? JSON.parse(stored) : stored; } catch { return stored; }
    if (!Array.isArray(config?.stages)) return stored;
    const stages = config.stages.map((key) => LEGACY_STAGE_ALIASES[key] || key);
    const missing = DEFAULT_STAGE_KEYS.filter((key) => extra.includes(key) && !stages.includes(key));
    if (missing.length === 0) return stored;
    const all = DEFAULT_STAGE_KEYS.filter((key) => stages.includes(key) || missing.includes(key));
    const shown = { ...config, stages: all };
    return typeof stored === 'string' ? JSON.stringify(shown) : shown;
};

/**
 * Validate a pipeline config object. Returns sanitized config.
 */
const validatePipelineConfig = (config) => {
    if (!config || !Array.isArray(config.stages)) {
        return { stages: REQUESTED_FLOW_DEFAULTS };
    }

    const validKeys = new Set(DEFAULT_STAGE_KEYS);
    const filteredStages = [];
    for (const key of config.stages) {
        const normalizedKey = LEGACY_STAGE_ALIASES[key] || key;
        if (validKeys.has(normalizedKey) && !filteredStages.includes(normalizedKey)) {
            filteredStages.push(normalizedKey);
        }
    }

    // Ensure non-skippable stages are included
    for (const key of NON_SKIPPABLE_STAGES) {
        if (!filteredStages.includes(key)) {
            // Insert at correct position
            const masterIdx = DEFAULT_STAGE_KEYS.indexOf(key);
            let insertIdx = 0;
            for (let i = 0; i < filteredStages.length; i++) {
                if (DEFAULT_STAGE_KEYS.indexOf(filteredStages[i]) < masterIdx) {
                    insertIdx = i + 1;
                }
            }
            filteredStages.splice(insertIdx, 0, key);
        }
    }

    return { stages: filteredStages };
};

/**
 * Map a pipeline stage key to a legacy application status value for backward compatibility.
 */
const stageToStatus = (stageKey) => {
    const map = {
        applied:           'applied',
        ats_review:        'ats_reviewed',
        shortlist:         'shortlisted',
        recruiter_screen:  'under_review',
        manager_approval:  'under_review',
        bdm_submission:    'under_review',
        client_review:     'under_review',
        pm_approval:       'under_review',
        ai_round:          'interview_assigned',
        ai_review:         'under_review',
        tech_team_review:  'under_review',
        client_submission: 'under_review',
        mcq_round:         'interview_assigned',
        chat_round:        'interview_assigned',
        chat_review:       'under_review',
        video_round:       'interview_assigned',
        video_review:      'under_review',
        real_interview:    'interview_in_progress',
        management_round:  'under_review',
        document_check:    'under_review',
        closing:           'hired'
    };
    return map[stageKey] || stageKey;
};

module.exports = {
    ALL_PIPELINE_STAGES,
    DEFAULT_STAGE_KEYS,
    NON_SKIPPABLE_STAGES,
    LEGACY_STAGE_ALIASES,
    STAGE_ROLE_GATES,
    parsePipelineConfig,
    getJobPipeline,
    getNextStage,
    pipelineConfigFor,
    validatePipelineConfig,
    stageToStatus
};
