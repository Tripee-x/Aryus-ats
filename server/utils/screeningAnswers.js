const safeArray = (value) => {
    if (Array.isArray(value)) return value;
    try {
        const parsed = JSON.parse(value || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const questionText = (question) => String(
    typeof question === 'string'
        ? question
        : question?.question || question?.text || question?.label || ''
).trim();

const normalizeScreeningQuestions = (value) => safeArray(value)
    .map((question) => ({
        question: questionText(question),
        type: typeof question === 'object' && question !== null ? question.type || 'text' : 'text',
        required: typeof question === 'object' && question !== null ? question.required !== false : true,
        options: typeof question === 'object' && question !== null && Array.isArray(question.options)
            ? question.options
            : []
    }))
    .filter((question) => question.question);

const answerText = (answer) => String(answer?.answer ?? answer ?? '').trim();

const canonicalizeScreeningAnswers = (questionsValue, answersValue) => {
    const questions = normalizeScreeningQuestions(questionsValue);
    const answers = safeArray(answersValue);
    return questions.map((question, index) => ({
        question: question.question,
        type: question.type,
        required: question.required,
        answer: answerText(answers[index])
    }));
};

const getScreeningCompletion = (questionsValue, answersValue) => {
    const questions = normalizeScreeningQuestions(questionsValue);
    const answers = safeArray(answersValue);
    const requiredIndexes = questions
        .map((question, index) => (question.required ? index : -1))
        .filter((index) => index >= 0);
    const answeredCount = questions.reduce((count, _question, index) => (
        count + (answerText(answers[index]) ? 1 : 0)
    ), 0);
    const missingRequired = requiredIndexes.filter((index) => !answerText(answers[index]));

    return {
        questionCount: questions.length,
        answeredCount,
        missingRequiredCount: missingRequired.length,
        complete: questions.length === 0 || (answeredCount > 0 && missingRequired.length === 0)
    };
};

// Bulk uploads and "score now" single uploads rank candidates before anyone has
// collected screening answers; answers arriving later never re-score a resume
// (shouldScoreWhenAnswersArrive below). Waiting for the answers would leave bulk
// candidates on jobs with screening questions without a score or a report.
function shouldWaitForScreening(application, job) {
    if (!application || application.submissionSource !== 'staff_submission') return false;
    if (application.screeningMode === 'deferred' || application.screeningMode === 'not_required') return false;
    return !getScreeningCompletion(job && job.screeningQuestions, application.questionnaireAnswers).complete;
}

// Late screening answers never change a
// resume-based score. The scoring engine reads the resume, never
// questionnaireAnswers, so re-scoring when answers arrive buys a resample (or,
// after a re-freeze, a paid score that moved for a reason unrelated to the
// answers). An application with a resume file keeps its stored score and band;
// the answers are recorded and shown next to it. An application scored from the
// entered profile alone (no file) has its answers as evidence, so it is scored
// once they exist. A resume-based application with no score yet (an ai_call row
// that was waiting for its call) gets its first score: the answers ended the
// wait, they are not read. The same per-application markers the candidate page
// uses for "Entered Details (No File)".
function applicationHasResumeFile(application) {
    return Boolean(application && (application.resumeFileName || application.resumeUrl));
}

function shouldScoreWhenAnswersArrive(application, { hasScore } = {}) {
    if (!applicationHasResumeFile(application)) return true;
    return !hasScore;
}

module.exports = {
    safeArray,
    normalizeScreeningQuestions,
    canonicalizeScreeningAnswers,
    getScreeningCompletion,
    shouldWaitForScreening,
    applicationHasResumeFile,
    shouldScoreWhenAnswersArrive
};
