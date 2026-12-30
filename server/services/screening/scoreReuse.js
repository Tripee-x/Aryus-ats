'use strict';
// A score is reused, with no model call, when nothing it was computed from has
// changed: the application's latest CandidateScore was made against the job's
// current frozen rubric, from the same resume text.
//
// Scoring at temperature 0 on an unchanged resume and rubric buys a resample, not
// new information, and such repeats were measured at about 48% of all scoring
// tokens on a development database. A recruiter who wants one anyway sends
// `force: true`.
//
// The hash is of the exact resumeText the scorer reads (decrypted), stored on the
// score row at write time. An older row without a hash is never reused, so it is
// scored again.

const crypto = require('node:crypto');

const resumeHashOf = (text) => (text ? crypto.createHash('sha256').update(String(text)).digest('hex') : null);

// Forced re-scores of one application: at most one per this window.
const FORCED_RESCORE_WINDOW_MS = 10 * 60 * 1000;

async function findReusableScore(db, { applicationId, jobId, resumeText }) {
  const hash = resumeHashOf(resumeText);
  if (!hash || !applicationId || !jobId) return null;
  const [latest, frozen] = await Promise.all([
    db.candidateScore.findFirst({
      where: { applicationId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, rubricVersionId: true, resumeHash: true, overallScore: true, classification: true, createdAt: true },
    }),
    db.rubricVersion.findFirst({
      where: { jobId, status: 'frozen' },
      orderBy: { version: 'desc' },
      select: { id: true },
    }),
  ]);
  if (!latest || !frozen) return null;
  return latest.rubricVersionId === frozen.id && latest.resumeHash === hash ? latest : null;
}

module.exports = { resumeHashOf, findReusableScore, FORCED_RESCORE_WINDOW_MS };
