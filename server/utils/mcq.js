'use strict';
const { randomInt } = require('node:crypto');
// MCQ grading stays server-side: candidates must never receive `correctOption`,
// and submitted results must be computed here, not trusted from the client.
const list = (x) => (Array.isArray(x) ? x : []);
const stripAnswers = (questions, { keepExplanation = false } = {}) => list(questions).map((q) => ({
    question: q.question, options: list(q.options), ...(q.type ? { type: q.type } : {}),
    ...(keepExplanation && q.explanation ? { explanation: q.explanation } : {}),
}));
const gradeMcq = (questions, selected) => list(questions).map((q, i) => {
    const s = Number.isInteger(selected && selected[i]) ? selected[i] : null;
    return { question: q.question, selectedOption: s, correctOption: q.correctOption, isCorrect: s !== null && s === q.correctOption };
});
const selectedFrom = (body) => {
    if (Array.isArray(body && body.selectedOptions)) return body.selectedOptions.map((s) => (Number.isInteger(s) ? s : null));
    return list(body && body.results).map((r) => (Number.isInteger(r && r.selectedOption) ? r.selectedOption : null));
};
// What a non-staff submitter gets back: never correctOption/isCorrect (that would let a
// candidate submit blanks, read the answer key off the response, then resubmit correctly).
const candidateSubmitResponse = (results) => ({
    answered: list(results).filter((r) => r.selectedOption !== null && r.selectedOption !== undefined).length,
    total: list(results).length,
});
// True once this interview already holds a graded (non-empty) mcqResults array, so a
// second /api/mcq/submit call should be rejected rather than overwriting the first grade.
const alreadySubmitted = (rawMcqResults) => {
    let parsed;
    try { parsed = JSON.parse(rawMcqResults || '[]'); } catch { parsed = []; }
    return Array.isArray(parsed) && parsed.length > 0;
};
// Per-question review for a completed interview's own report: keeps isCorrect and the
// candidate's own selectedOption (needed for the Correct/Wrong review UI) but never
// exposes correctOption, so the answer key isn't handed out even after grading.
const maskResultsForReport = (results) => list(results).map((r) => ({
    question: r.question, selectedOption: r.selectedOption, isCorrect: r.isCorrect,
}));
// Whether a report response may include correctOption. Staff always can. A candidate can
// only for their OWN already-submitted mock interview — mock interviews are self-serve
// practice with per-candidate questions, so revealing the answer key after grading is
// intended product behaviour there. An assigned interview's MCQ bank is shared across a
// job's candidates, so it stays masked for non-staff regardless of submission state.
const canRevealMcqAnswers = ({ isStaff, isMock, submitted }) => Boolean(isStaff || (isMock && submitted));
// What getReport puts in the response for mcqQuestions. When reveal isn't allowed, the
// question's `explanation` text must be dropped along with `correctOption` — an
// AI-generated MCQ explanation can name the correct choice outright (e.g. "so option B is
// correct"), and a mock candidate can open their report before finishing the MCQ round.
const questionsForReport = (questions, canReveal) => (canReveal ? list(questions) : stripAnswers(questions));
// The MCQ bank and graded results are stored as JSON strings, and several candidate
// responses hand the stored string straight back (the client JSON.parses it). These mask
// the same way as stripAnswers / maskResultsForReport and return a string again, so the
// field keeps its shape. Unparseable input masks to '[]'.
const parseList = (raw) => {
    if (Array.isArray(raw)) return raw;
    try { return list(JSON.parse(raw || '[]')); } catch { return []; }
};
const stripAnswersJson = (raw) => JSON.stringify(stripAnswers(parseList(raw)));
const maskResultsJson = (raw) => JSON.stringify(maskResultsForReport(parseList(raw)));
// Wording that only makes sense in the order the model wrote: "all of the above", "both A
// and B", "A) ...", or an explanation that says "option B" or "the first option".
const REFERS_TO_POSITION = /\b(?:all|none|both|neither|either|any) of (?:the (?:above|other|options|answers|choices)|these|those|them)\b|\b(?:both|neither|either) \(?[A-D]\)? (?:and|or|nor)\b|\b(?:options?|answers?|choices?) \(?["']?(?:[A-D]|[1-4])\b|\([A-D]\)|\b(?:first|second|third|fourth|last) (?:option|answer|choice)\b/i;
const LABELLED = /^\s*\(?[A-D][).:]\s/;
const IN_ORDER = /^(?:yes|no|true|false)$/i;
const canShuffle = (q) => Boolean(q) && Array.isArray(q.options) && q.options.length > 2
    && Number.isInteger(q.correctOption) && q.correctOption >= 0 && q.correctOption < q.options.length
    && !q.options.some((o) => LABELLED.test(o) || IN_ORDER.test(String(o).trim()))
    && ![q.question, q.explanation, ...q.options].some((text) => REFERS_TO_POSITION.test(text || ''));
/**
 * New questions with their options in random order: models tend to put the right answer
 * first. For freshly generated questions only. Saved answers are positions in the saved order.
 */
const shuffleOptions = (questions) => (!Array.isArray(questions) ? questions : questions.map((q) => {
    if (!canShuffle(q)) return q;
    const order = q.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i -= 1) {
        const j = randomInt(i + 1);
        [order[i], order[j]] = [order[j], order[i]];
    }
    return { ...q, options: order.map((i) => q.options[i]), correctOption: order.indexOf(q.correctOption) };
}));
module.exports = {
    shuffleOptions,
    stripAnswers, gradeMcq, selectedFrom, candidateSubmitResponse, alreadySubmitted, maskResultsForReport,
    canRevealMcqAnswers, questionsForReport, stripAnswersJson, maskResultsJson,
};
