'use strict';
// What a candidate or an anonymous visitor may see of a job. Everything else on the
// Job row (MCQ answer keys, interview questions, SPOC contact, pipeline config) is
// staff-only.
const STAFF_ROLES = new Set([
    'super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm',
    'hiring_manager', 'spoc', 'company_hr', 'company_admin', 'company_onboarder',
]);

function isStaffUser(user) {
    if (!user) return false;
    const roles = Array.isArray(user.roles) ? user.roles : (user.role ? [user.role] : []);
    return roles.some((r) => STAFF_ROLES.has(r));
}

const PUBLIC_JOB_SELECT = Object.freeze({
    id: true, title: true, department: true, location: true, jobType: true, workMode: true,
    status: true, description: true, requiredSkills: true, preferredSkills: true,
    minExperience: true, maxExperience: true, salaryMin: true, salaryMax: true,
    joiningDate: true, industryType: true, numberOfOpenings: true, educationQualification: true,
    screeningQuestions: true, createdAt: true, publishedAt: true,
    createdBy: { select: { companyName: true } },
    company: { select: { id: true, name: true, industry: true, logoUrl: true } },
});

const QUESTION_KEYS = ['id', 'question', 'type', 'options', 'required'];

function publicScreeningQuestions(raw) {
    let list = raw;
    if (typeof raw === 'string') { try { list = JSON.parse(raw); } catch { list = []; } }
    return (Array.isArray(list) ? list : []).map((q) => {
        if (typeof q === 'string') return { question: q };
        const out = {};
        for (const k of QUESTION_KEYS) if (q && q[k] !== undefined) out[k] = q[k];
        return out;
    });
}

function toPublicJob(job) {
    return { ...job, screeningQuestions: JSON.stringify(publicScreeningQuestions(job.screeningQuestions)) };
}

module.exports = { isStaffUser, PUBLIC_JOB_SELECT, toPublicJob, STAFF_ROLES };
