/**
 * The demo has no video round. Every visitor can open the staff side, so a recording or
 * a picture of one visitor would be seen by the others: nothing from a camera, a
 * microphone or a screen is taken there (guard.js refuses the uploads). An interview
 * with a video round could then never be finished, so the round is left out wherever a
 * job or an interview is set up. Outside the demo nothing changes.
 */
'use strict';

const { DemoError, isDemoMode, NO_CAPTURE } = require('./config');

const NO_VIDEO = `${NO_CAPTURE} There is therefore no video round. The question and chat rounds do work here.`;
const LEFT_OUT = `The video round was left out. ${NO_CAPTURE}`;
const ONLY_VIDEO = `${NO_CAPTURE} Add chat or multiple-choice questions instead.`;

/** The number of video questions an interview set up here can really have. */
const videoQuestionsHere = (count) => (isDemoMode() ? 0 : count);

/**
 * `settings` with the video questions this deployment can hold, plus the notice for
 * whoever asked for more. Throws when nothing would be left of the interview.
 */
function fitVideoRound(settings) {
    if (!settings.videoQuestions || !isDemoMode()) return { settings, notice: undefined };
    if (!settings.mcqQuestions && !settings.chatQuestions) throw new DemoError('DEMO_VIDEO_UNAVAILABLE', ONLY_VIDEO);
    return { settings: { ...settings, videoQuestions: 0 }, notice: LEFT_OUT };
}

module.exports = { NO_VIDEO, videoQuestionsHere, fitVideoRound };
