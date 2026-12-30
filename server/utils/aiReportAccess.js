const AI_REVIEW_OWNER_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager'];

const safeParseArray = (value) => {
    if (!value) return [];
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const isAiReviewOwner = (user) => AI_REVIEW_OWNER_ROLES.includes(user?.role);

const canAccessApplicationAiReport = (user, application) => {
    if (isAiReviewOwner(user)) return true;
    if (!application || application.pipelineStage !== 'tech_team_review') return false;

    return safeParseArray(application.reviewerAssignments).some((assignment) => (
        assignment?.stage === 'tech_team_review' && assignment?.reviewerId === user?.userId
    ));
};

const redactInterviewAssessment = (interview) => {
    if (!interview) return interview;
    return {
        ...interview,
        aiReport: null,
        chatTranscript: '[]',
        videoRounds: '[]'
    };
};

module.exports = {
    AI_REVIEW_OWNER_ROLES,
    isAiReviewOwner,
    canAccessApplicationAiReport,
    redactInterviewAssessment
};
