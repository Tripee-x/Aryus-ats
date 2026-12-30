/**
 * Who may act on a job's screening.
 *
 * roleGuard on the screening and ATS routes says a company_hr may shape a rubric
 * or re-score a candidate. It does not say which company's.
 *
 * Same three rules applicationController.getApplicantsByJob applies before it
 * lists a job's applicants: allocated staff only see their companies, a company
 * user only their own company, and within it only their group. An internal job
 * (no companyId) is open to any role the route already admits.
 */

'use strict';

const COMPANY_PORTAL = ['spoc', 'company_hr', 'company_admin'];

// The rules, with their two lookups injectable so the tests can
// drive every branch without a database.
function createJobAccess({ prisma, getAllocatedCompanyIds }) {
// null when allowed; { status, error } when not.
async function assertJobAccess(user, jobId) {
    if (!jobId) return { status: 404, error: 'Not found.' };
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { id: true, companyId: true, groupId: true } });
    if (!job) return { status: 404, error: 'Job not found.' };

    const allocated = await getAllocatedCompanyIds(user);
    if (allocated !== null && job.companyId && !allocated.includes(job.companyId)) {
        return { status: 403, error: 'Access denied: this job belongs to a company you are not allocated to.' };
    }

    const roles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
    const isStaff = roles.some(r => ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'].includes(r));
    const isCompanyUser = !isStaff && roles.some((r) => COMPANY_PORTAL.includes(r));
    if (isCompanyUser && user?.companyId) {
        if (job.companyId !== user.companyId) {
            return { status: 403, error: 'Access denied: this job belongs to another company.' };
        }
        if (user.groupId && job.groupId && job.groupId !== user.groupId) {
            return { status: 403, error: 'Access denied: this job belongs to another group.' };
        }
    }
    return null;
}

// Application- and score-addressed routes resolve up to the job first, then
// apply the same rule — a score id is not a capability.
async function jobIdOfApplication(applicationId) {
    if (!applicationId) return null;
    const a = await prisma.application.findUnique({ where: { id: applicationId }, select: { jobId: true } });
    return a?.jobId || null;
}

async function jobIdOfScore(scoreId) {
    if (!scoreId) return null;
    const s = await prisma.candidateScore.findUnique({
        where: { id: scoreId },
        select: { application: { select: { jobId: true } } },
    });
    return s?.application?.jobId || null;
}

// A bulk-upload batch is addressed the same way: resolve to its job with a
// narrow select before a handler reads the batch's items (candidate PII) or
// its job row — jobId is NOT NULL on BulkUploadBatch, so null here means "no
// such batch", exactly like a missing application or score above.
async function jobIdOfBatch(batchId) {
    if (!batchId) return null;
    const b = await prisma.bulkUploadBatch.findUnique({ where: { id: batchId }, select: { jobId: true } });
    return b?.jobId || null;
}

// Runs the check and answers the request itself when it fails. Returns true
// when the handler may continue.
async function guardJob(req, res, jobId) {
    const denied = await assertJobAccess(req.user, jobId);
    if (denied) { res.status(denied.status).json({ error: denied.error }); return false; }
    return true;
}

return { assertJobAccess, jobIdOfApplication, jobIdOfScore, jobIdOfBatch, guardJob };
}

const bound = createJobAccess({
    prisma: require('./prismaClient'),
    getAllocatedCompanyIds: require('./staffCompanyHelper').getAllocatedCompanyIds,
});

module.exports = { ...bound, createJobAccess, COMPANY_PORTAL };
