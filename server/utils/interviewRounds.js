// Which rounds of an interview are finished.
const CHAT_VIDEO_NEXT_MESSAGE = "Thanks for the responses. Please proceed to the video round when you're ready.";
const CHAT_COMPLETE_MESSAGE = "Thanks for your responses. Your AI assessment has been submitted for review.";
const CHAT_COMPLETION_MESSAGES = [CHAT_VIDEO_NEXT_MESSAGE, CHAT_COMPLETE_MESSAGE];

const listOf = (value) => {
    if (!value) return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const getCompletedVideoRounds = (interview) => listOf(interview?.videoRounds)
    .filter((round) => round && (round.submitted || round.transcript || round.videoPath));

const isChatRoundComplete = (interview) => {
    if (!interview) return false;
    if (Number(interview.questionCount ?? 0) <= 0) return true;
    const lastAiMessage = listOf(interview.chatTranscript).reverse().find((item) => item?.sender === 'ai');
    return CHAT_COMPLETION_MESSAGES.includes(lastAiMessage?.text);
};

const isVideoRoundComplete = (interview) => {
    if (!interview) return false;
    const totalRounds = Number(interview.videoQuestionCount ?? 0);
    return totalRounds <= 0 || getCompletedVideoRounds(interview).length >= totalRounds;
};

// The first unfinished round of a mock interview, in the order they are held; null when all are done.
const nextMockRound = (mock, interview) => {
    if (listOf(mock.mcqQuestions).length > 0 && listOf(interview.mcqResults).length === 0) return 'mcq';
    if (!isChatRoundComplete(interview)) return 'chat';
    return isVideoRoundComplete(interview) ? null : 'video';
};

// Records that a mock is over, so the candidate's list stops saying "In Progress".
const completeMockIfDone = async (prisma, mock, interview) => {
    if (mock?.status !== 'active' || nextMockRound(mock, interview)) return;
    await prisma.mockInterview.updateMany({ where: { id: mock.id, status: 'active' }, data: { status: 'completed' } });
};

module.exports = {
    CHAT_VIDEO_NEXT_MESSAGE, CHAT_COMPLETE_MESSAGE, CHAT_COMPLETION_MESSAGES,
    getCompletedVideoRounds, isChatRoundComplete, isVideoRoundComplete, nextMockRound, completeMockIfDone,
};
