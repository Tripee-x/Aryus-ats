/**
 * The client's coarse pipeline vocabulary: applied / ats_reviewed / under_review /
 * interview_assigned / interview_completed / shortlisted / rejected / hired. Two
 * screens speak it (the staff Dashboard's stat tiles, and the Applicants list's
 * status filter) and it does not map onto a real `status` column: `status` only has
 * applied/in_progress/selected/rejected/withdrawn, so a value like "ats_reviewed"
 * sent straight to Prisma as `where: { status }` throws PrismaClientValidationError.
 *
 * One bucketing function, used by both screens, so they cannot drift into two
 * different definitions of "ats_reviewed"; see
 * applicationRepository.js's listAll.
 *
 *   rejected            status === 'rejected'
 *   hired               status === 'selected' AND pipelineStage === 'closing'
 *   shortlisted         status === 'selected' (any other stage)
 *   interview_completed has a ReviewAssignment at stage 'real_interview', submitted
 *   interview_assigned  has one at stage 'real_interview', not yet submitted
 *   under_review        any other pending ReviewAssignment, or moved past 'shortlist'
 *   ats_reviewed        has at least one CandidateScore, otherwise untouched
 *   applied             none of the above (freshly submitted)
 *
 * `hired` has no dedicated field anywhere in the schema; it is inferred. If that
 * inference is wrong for how hiring actually gets marked, the fix is a real
 * `hiredAt` (or similar) column, not a different guess here.
 */

'use strict';

const PIPELINE_BUCKET_KEYS = Object.freeze([
  'applied',
  'ats_reviewed',
  'under_review',
  'interview_assigned',
  'interview_completed',
  'shortlisted',
  'rejected',
  'hired',
]);

const PIPELINE_BUCKET_KEY_SET = new Set(PIPELINE_BUCKET_KEYS);

const isPipelineBucketKey = (value) => PIPELINE_BUCKET_KEY_SET.has(value);

/**
 * @param {object} app   needs: status, pipelineStage, scores (array), reviewAssignments (array of {stage, submittedAt})
 * @returns {string} one of PIPELINE_BUCKET_KEYS
 */
function bucketFor(app) {
  if (app.status === 'rejected') return 'rejected';
  if (app.status === 'selected') {
    return app.pipelineStage === 'closing' ? 'hired' : 'shortlisted';
  }

  const reviewAssignments = Array.isArray(app.reviewAssignments) ? app.reviewAssignments : [];
  const interview = reviewAssignments.find((a) => a.stage === 'real_interview');
  if (interview) return interview.submittedAt ? 'interview_completed' : 'interview_assigned';

  if (reviewAssignments.some((a) => !a.submittedAt)) return 'under_review';
  if (app.pipelineStage !== 'shortlist') return 'under_review';

  return (Array.isArray(app.scores) ? app.scores.length : 0) > 0 ? 'ats_reviewed' : 'applied';
}

module.exports = { PIPELINE_BUCKET_KEYS, isPipelineBucketKey, bucketFor };
