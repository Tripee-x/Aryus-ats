const prisma = require('../utils/prismaClient');
const { isDemoMode, isDemoAccountId } = require('./demo/config');
const { parseApplicantResume } = require('./screeningBridge');

const safeParseList = (value) => {
    if (Array.isArray(value)) return value;
    if (!value) return [];
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

/**
 * Fetch candidate's stored relational profile data (experiences, educations, projects).
 */
async function getCandidateProfileData(candidateId) {
    if (!candidateId) return { hasData: false, experiences: [], educations: [], projects: [] };

    const [experiences, educations, projects] = await Promise.all([
        prisma.candidateExperience.findMany({
            where: { candidateId },
            orderBy: { createdAt: 'asc' }
        }),
        prisma.candidateEducation.findMany({
            where: { candidateId },
            orderBy: { createdAt: 'asc' }
        }),
        prisma.candidateProject.findMany({
            where: { candidateId },
            orderBy: { createdAt: 'asc' }
        })
    ]);

    const hasData = experiences.length > 0 || educations.length > 0 || projects.length > 0;

    return {
        hasData,
        experiences,
        educations,
        projects
    };
}

/**
 * Synchronize candidate profile with verified or extracted experience, education, and projects.
 */
async function syncCandidateProfileData(candidateId, { experiences = [], educations = [], projects = [], skills = null }) {
    if (isDemoMode() && isDemoAccountId(candidateId)) return;
    if (!candidateId) return;

    const cleanExperiences = safeParseList(experiences)
        .map((item) => ({
            candidateId,
            company: String(item?.company || '').trim(),
            role: String(item?.role || '').trim(),
            duration: String(item?.duration || '').trim() || null,
            location: String(item?.location || '').trim() || null,
            description: String(item?.description || '').trim() || null,
            isCurrent: Boolean(item?.isCurrent)
        }))
        .filter((item) => item.company || item.role || item.description);

    const cleanEducations = safeParseList(educations)
        .map((item) => ({
            candidateId,
            institution: String(item?.institution || '').trim(),
            degree: String(item?.degree || '').trim(),
            fieldOfStudy: String(item?.fieldOfStudy || '').trim() || null,
            year: String(item?.year || '').trim() || null,
            grade: String(item?.grade || '').trim() || null
        }))
        .filter((item) => item.institution || item.degree || item.fieldOfStudy);

    const cleanProjects = safeParseList(projects)
        .map((item) => {
            const rawTech = item?.technologies;
            const techString = Array.isArray(rawTech)
                ? JSON.stringify(rawTech.map((t) => String(t).trim()).filter(Boolean))
                : (typeof rawTech === 'string' && rawTech.trim()
                    ? (rawTech.startsWith('[') ? rawTech : JSON.stringify(rawTech.split(',').map((t) => t.trim()).filter(Boolean)))
                    : '[]');

            return {
                candidateId,
                name: String(item?.name || '').trim(),
                technologies: techString,
                description: String(item?.description || '').trim() || null,
                link: String(item?.link || '').trim() || null
            };
        })
        .filter((item) => item.name || item.description);

    const ops = [];

    if (cleanExperiences.length > 0) {
        ops.push(prisma.candidateExperience.deleteMany({ where: { candidateId } }));
        ops.push(prisma.candidateExperience.createMany({ data: cleanExperiences }));
    }

    if (cleanEducations.length > 0) {
        ops.push(prisma.candidateEducation.deleteMany({ where: { candidateId } }));
        ops.push(prisma.candidateEducation.createMany({ data: cleanEducations }));
    }

    if (cleanProjects.length > 0) {
        ops.push(prisma.candidateProject.deleteMany({ where: { candidateId } }));
        ops.push(prisma.candidateProject.createMany({ data: cleanProjects }));
    }

    if (skills) {
        ops.push(prisma.candidate.update({
            where: { id: candidateId },
            data: { skills: typeof skills === 'string' ? skills : JSON.stringify(skills) }
        }));
    }

    if (ops.length > 0) {
        try {
            await prisma.$transaction(ops);
        } catch (err) {
            console.error('[syncCandidateProfileData] Error syncing profile:', err);
        }
    }
}

/**
 * Smart resolver: returns existing DB profile data if available (0 LLM tokens).
 * If missing, falls back to parsing rawText via LLM and saves to DB.
 */
async function resolveStructuredResumeData(candidateId, rawText, fallbackData = {}) {
    // 1. Check if candidate already has structured profile records in DB
    const dbProfile = await getCandidateProfileData(candidateId);

    if (dbProfile.hasData) {
        const experience = dbProfile.experiences.map((exp) => ({
            company: exp.company,
            role: exp.role,
            duration: exp.duration || '',
            location: exp.location || '',
            description: exp.description || ''
        }));

        const education = dbProfile.educations.map((edu) => ({
            institution: edu.institution,
            degree: edu.degree,
            fieldOfStudy: edu.fieldOfStudy || '',
            year: edu.year || '',
            grade: edu.grade || ''
        }));

        const projects = dbProfile.projects.map((proj) => {
            let tech = [];
            try {
                tech = JSON.parse(proj.technologies || '[]');
            } catch {
                tech = proj.technologies ? [proj.technologies] : [];
            }
            return {
                name: proj.name,
                technologies: tech,
                description: proj.description || '',
                link: proj.link || ''
            };
        });

        return {
            fromDatabase: true,
            experience,
            education,
            projects,
            totalYearsExperience: fallbackData.totalExperience || 0,
            currentCompany: experience[0]?.company || fallbackData.currentCompany || '',
            currentCTC: fallbackData.currentCTC || '',
            expectedCTC: fallbackData.expectedCTC || '',
            noticePeriod: fallbackData.noticePeriod || '',
            workAuthorization: fallbackData.workAuthorization || ''
        };
    }

    // 2. If no DB records exist but we have resume text, extract using LLM
    if (rawText && rawText.trim()) {
        console.log(`[resolveStructuredResumeData] No DB records for candidate ${candidateId}. Scraping with LLM...`);
        const parsed = await parseApplicantResume(rawText);

        // 3. Persist the extracted data so the next call needs no LLM tokens
        if (candidateId && parsed) {
            syncCandidateProfileData(candidateId, {
                experiences: parsed.experience || [],
                educations: parsed.education || [],
                projects: parsed.projects || [],
                skills: parsed.skills || null
            }).catch((err) => console.error('[resolveStructuredResumeData] Async sync error:', err));
        }

        return {
            fromDatabase: false,
            ...(parsed || {})
        };
    }

    return {
        fromDatabase: false,
        experience: fallbackData.experience || [],
        education: fallbackData.education || [],
        projects: fallbackData.projects || []
    };
}

module.exports = {
    getCandidateProfileData,
    syncCandidateProfileData,
    resolveStructuredResumeData
};
