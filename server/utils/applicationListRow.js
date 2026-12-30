'use strict';
/**
 * What an applicant row in a list carries. A scored application is about 35 KB (the full score
 * breakdown, the resume text, the parsed resume), so a list of 64 was over 2 MB. A list shows a name,
 * a score, a stage and a few facts; everything else comes from GET /applications/:id when the
 * candidate is opened.
 */

// The columns the applicants table, the dashboard rows and their side panels read
// (client: ApplicantsTable.jsx, HeadlineScore.jsx, PipelineStatusTag.jsx).
const APPLICANT_LIST_SELECT = Object.freeze({
    id: true, jobId: true, candidateId: true, status: true, pipelineStage: true, createdAt: true,
    totalExperience: true, noticePeriod: true,
    atsScore: true, atsBreakdown: true, atsFailureReason: true, matchedSkills: true, missingSkills: true, aiSummary: true,
    duplicateOfId: true, companyRounds: true, companySelectionStatus: true, offerStatus: true, interviewAssignmentId: true,
    candidate: { select: { id: true, name: true, email: true, phone: true } },
    job: { select: { id: true, title: true, department: true } },
    // Only whether there is one: it makes the stage read "Sent to Client".
    clientSubmission: { select: { id: true } },
});

const FOLLOW_UP_COLUMNS = Object.freeze({ id: true, status: true, pipelineStage: true, nextFollowUpDate: true, followUpNotes: true });
const REVIEW_COLUMNS = Object.freeze({ id: true, status: true, pipelineStage: true, reviewerAssignments: true, interviewAssignmentId: true });

const objectOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arrayOf = (v) => (Array.isArray(v) ? v : []);
const aboutRequirement = (note) => /requirement.not.met|reject/i.test(JSON.stringify(note) || '');

/** The stored breakdown (a JSON string) cut down to what a score ring and its tooltip need, as the same kind of string. */
function listBreakdown(stored) {
    if (!stored) return stored;
    let full;
    try { full = JSON.parse(stored); } catch { return null; }
    const b = objectOf(full);
    const summary = objectOf(b.recruiterSummary);
    const scoreOf = (part) => (part ? { score: part.score } : undefined);
    const requirementNotes = [b.requirementNotes, summary.requirementNotes, b.reviewNeeded, summary.reviewNeeded]
        .flatMap(arrayOf).filter(aboutRequirement);
    // Only rows stored with the old low band explain themselves with these two.
    const lowBand = b.band === 'Reject';
    return JSON.stringify({
        engine: b.engine,
        p0Score: b.p0Score,
        p0Threshold: b.p0Threshold,
        band: b.band,
        bandLabel: b.bandLabel,
        technical: scoreOf(b.technical),
        hr: scoreOf(b.hr),
        requirementNotes: requirementNotes.length ? [...new Set(requirementNotes)] : undefined,
        realizedScore: lowBand
            ? b.realizedScore ?? objectOf(b.scoreBasis).realized ?? objectOf(summary.scoreBasis).realized ?? objectOf(b.scoreMetricsJson).realized_score
            : undefined,
        mustHaves: lowBand
            ? [...arrayOf(b.mustHaves), ...arrayOf(summary.mustHaves)].filter(Boolean).map(({ label, status }) => ({ label, status }))
            : undefined,
    });
}

/** One row of an applicants list. Call it last: the range filter and the score sort read the stored breakdown. */
const applicantListRow = (application) => ({ ...application, atsBreakdown: listBreakdown(application.atsBreakdown) });

module.exports = { APPLICANT_LIST_SELECT, FOLLOW_UP_COLUMNS, REVIEW_COLUMNS, listBreakdown, applicantListRow };
