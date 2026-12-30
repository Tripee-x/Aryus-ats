import { isFailedReport, reportScore } from '../../utils/interviewScore';

// null means the round has no score, and Number(null) is 0, so it is checked first.
export const numberOrNull = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value));

// The overall score out of 100. Older reports carry `overall_rating` out of 10 instead.
export const overallReportScore = (report) => {
    const score = reportScore(report);
    if (score !== null || isFailedReport(report)) return score;
    const rating = numberOrNull(report?.overall_rating);
    return rating === null ? null : rating * 10;
};

// What a score tile says: the number, or why there is none.
export const roundScoreText = (score, held) => (score !== null ? `${score}/100` : held ? 'Not scored' : 'Not held');

// The rounds an interview really has, from its question counts. `videoRoundEnabled`
// only says whether a video round may start, not that there is one.
export const interviewRoundsLabel = (assignment, settings = {}) => {
    let mcq = assignment.mcqQuestions;
    try { mcq = JSON.parse(mcq); } catch { /* not JSON: use the setting below */ }
    const mcqCount = Array.isArray(mcq) && mcq.length > 0 ? mcq.length : Number(settings.mcqQuestions) || 0;
    const hasVideo = Number(assignment.videoQuestionCount) > 0;
    const rounds = [mcqCount > 0 && 'MCQ', Number(assignment.questionCount) > 0 && 'Chat', hasVideo && 'Video'].filter(Boolean).join(' + ');
    const videoLocked = assignment.applicationId && hasVideo && settings.workflow !== 'ai_round' && !settings.videoRoundEnabled;
    return videoLocked ? `${rounds} (video not open yet)` : rounds;
};

// An answer the server could not transcribe: nobody assessed it, so it has no score.
export const isNotAssessed = (round) => Boolean(round?.transcriptionFailed && !round.transcript);

// The video round as a whole: `average` over the answers that were assessed,
// and the `score` and `text` its tile shows.
export const videoRoundSummary = (rounds, report) => {
    const lost = rounds.filter(isNotAssessed).length;
    const scores = rounds
        .map((round, index) => (isNotAssessed(round) ? null : numberOrNull(round?.aiAnalysis?.score ?? report?.video_round_ratings?.[index]?.score)))
        .filter((score) => score !== null);
    const average = scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : null;
    if (rounds.length > 0 && lost === rounds.length) return { average, score: null, text: 'Not assessed' };
    // The stored average may count a lost answer as 0.
    const score = lost ? average : numberOrNull(report?.video_average_score);
    return { average, score, text: roundScoreText(score, rounds.length > 0) };
};
