'use strict';
/**
 * What a candidate may see of their own application, rounds and interviews.
 *
 * Allowlists on purpose: a new column stays private until it is named here. Staff
 * notes, scores, reviewers, feedback and rejection reasons are never in them.
 */
const pick = (row, keys) => Object.fromEntries(keys.filter((key) => row?.[key] !== undefined).map((key) => [key, row[key]]));

const parse = (raw) => {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return null; }
};

const APPLICATION_KEYS = [
    'id', 'jobId', 'candidateId', 'job', 'status', 'pipelineStage', 'createdAt', 'assignmentSummary', 'companySelectionStatus', 'offerStatus',
    // Entered or uploaded by the candidate; the application form offers them again.
    'totalExperience', 'currentCompany', 'currentCTC', 'expectedCTC', 'noticePeriod', 'workAuthorization',
    'experienceDetails', 'educationDetails', 'projectDetails', 'resumeUrl', 'resumeFileName', 'resumeText',
];
// `notes` is the message to the candidate typed when a round is scheduled.
const ROUND_KEYS = [
    'roundNumber', 'roundName', 'roundType', 'schedulingMethod', 'status', 'interviewDate', 'interviewStartTime', 'interviewEndTime',
    'scheduledAt', 'scheduledEndTime', 'meetingLink', 'location', 'proposedSlots', 'candidateSelectedSlot', 'notes',
];
const SETTING_KEYS = ['workflow', 'requireCamera', 'videoRoundEnabled', 'mcqQuestions', 'chatQuestions', 'videoQuestions', 'completeBy'];
const RESUME_KEYS = [
    'name', 'email', 'phone', 'location', 'linkedIn', 'github', 'totalYearsExperience', 'currentCompany',
    'experience', 'education', 'projects', 'skills',
];

const roundsForCandidate = (rounds) => {
    const list = parse(rounds);
    return Array.isArray(list) ? list.map((round) => pick(round, ROUND_KEYS)) : [];
};

const settingsForCandidate = (settings) => pick(parse(settings), SETTING_KEYS);

const resumeForCandidate = (parsedResume) => {
    const parsed = parse(parsedResume);
    return parsed && typeof parsed === 'object' ? pick(parsed, RESUME_KEYS) : null;
};

/** `flowState` is the progress of the assigned interview (getAssignmentInterviewState). */
const assignmentForCandidate = (assignment, flowState) => ({
    ...pick(assignment, ['id', 'status', 'interviewId', 'scheduledAt']),
    ...pick(flowState, ['completeBy', 'mcqCompleted', 'chatCompleted', 'videoCompleted', 'videoRoundEnabled']),
});

const applicationForCandidate = (application) => {
    // Rounds are stored twice; interviewResults can also hold an archive of earlier
    // attempts, which is for staff.
    const rounds = roundsForCandidate(application.companyRounds);
    const resume = resumeForCandidate(application.parsedResume);
    return {
        ...pick(application, APPLICATION_KEYS),
        companyRounds: JSON.stringify(rounds.length > 0 ? rounds : roundsForCandidate(application.interviewResults)),
        interviewResults: '[]',
        parsedResume: resume && JSON.stringify(resume),
    };
};

/** One of the candidate's interviews. The report belongs to them only for a mock. */
const interviewForCandidate = (interview, { isMock }) => ({
    ...pick(interview, ['id', 'jobRole', 'createdAt']),
    aiReport: isMock ? interview.aiReport : null,
});

module.exports = {
    applicationForCandidate, assignmentForCandidate, interviewForCandidate, resumeForCandidate, roundsForCandidate, settingsForCandidate,
};
