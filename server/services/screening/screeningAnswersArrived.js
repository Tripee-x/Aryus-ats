'use strict';
// The one place that decides what happens when screening answers arrive after
// an application was created (the rule is shouldScoreWhenAnswersArrive
// in utils/screeningAnswers.js). Every writer of late answers calls this after
// saving them. Today that is the AI phone screening's completion
// (services/voiceScreeningService.js finishScreening); nothing else updates
// questionnaireAnswers after an application exists.
//
// A resume-based application that already has a score is left alone: no job is
// queued, so no model is called, and its CandidateScore row, score and band stay
// as they are. Anything else goes through the scoring queue, not an in-process
// call, so the job is durable and, for an ai_call bulk row, carries its
// BulkUploadItem: onSettled (services/jobs/index.js) then moves that row from
// waiting_for_screening to scored.
const { shouldScoreWhenAnswersArrive } = require('../../utils/screeningAnswers');

async function onScreeningAnswersArrived(applicationId, { prisma, enqueueScore, source }) {
    const application = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { id: true, resumeFileName: true, resumeUrl: true, atsScore: true },
    });
    if (!application) return { status: 'missing' };

    const latest = await prisma.candidateScore.findFirst({
        where: { applicationId },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
    });
    // atsScore too: an older application can have a score of record with no
    // CandidateScore row behind it.
    const hasScore = Boolean(latest) || application.atsScore != null;

    if (!shouldScoreWhenAnswersArrive(application, { hasScore })) {
        await prisma.activityLog.create({
            data: {
                applicationId,
                action: 'screening_answers_recorded',
                details: JSON.stringify({ source, rescored: false, reason: 'resume_score_kept', scoreId: latest ? latest.id : null }),
            },
        });
        return { status: 'kept_score', scoreId: latest ? latest.id : null };
    }

    const item = await prisma.bulkUploadItem.findFirst({
        where: { applicationId, status: 'waiting_for_screening' },
        select: { id: true },
    });
    const bulkItemId = item ? item.id : null;
    await enqueueScore({ applicationId, bulkItemId });
    return { status: 'queued', bulkItemId };
}

module.exports = { onScreeningAnswersArrived };
