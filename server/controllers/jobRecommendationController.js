const { selectTopMatches } = require('../services/topPoolMatches');
const { normalize } = require('../services/poolEvidenceMatcher');
const { loadHandsOnSkills } = require('../services/handsOnExperience');
const { isClientPoolJob } = require('../utils/clientPoolJob');
const { sendJobOpportunityInvitationEmail } = require('../services/emailService');

function createRecommendationHandler({ jobs, pool, allocatedCompanyIds }) {
    return async (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        try {
            const job = await jobs.job.findUnique({ where: { id: req.params.id }, include: { company: true } });
            if (!job) return res.status(404).json({ error: 'Job not found.' });
            const allowed = await allocatedCompanyIds(req.user);
            const ownsInternalJob = !req.user?.companyId && job.createdById && job.createdById === (req.user?.userId || req.user?.id);
            if ((allowed !== null && !allowed.includes(job.companyId) && !ownsInternalJob) ||
                (req.user?.companyId && req.user.companyId !== job.companyId) ||
                (req.user?.groupId && req.user.groupId !== job.groupId)) {
                return res.status(403).json({ error: 'You do not have access to this job.' });
            }
            if (!isClientPoolJob(job)) {
                return res.status(404).json({ error: 'Pool recommendations are available only for client pool jobs.' });
            }
            // This is the same parsed-resume source used by the existing Client pool.
            // Include resume-only records; tracker membership is not required for an uploaded resume.
            // Exclude unnamed candidates so only named profiles are recommended.
            const candidates = await pool.$queryRawUnsafe(`SELECT p.id, p."candidateName", p.location, p.email,
                p."phoneNumber", p.employer, p."fileName",
                p."workSummary", p.metadata, r.name AS role
                FROM resume_service."ParsedResumeCandidate" p
                LEFT JOIN resume_service."SemanticResumeRole" r ON r.id = p."roleId"
                WHERE p."candidateName" IS NOT NULL
                  AND TRIM(p."candidateName") != ''
                  AND LOWER(TRIM(p."candidateName")) NOT IN ('unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none')`);
            // Skills used on projects rank above skills that are only listed (topPoolMatches.js).
            const handsOn = await loadHandsOnSkills(pool, { normalize });
            const selected = selectTopMatches(job, candidates.map(candidate => ({ ...candidate, handsOn: handsOn.get(candidate.id) || [] })));
            const sourceById = new Map(candidates.map(candidate => [candidate.id, candidate]));
            const isNamed = (name) => {
                if (!name || typeof name !== 'string') return false;
                const clean = name.trim().toLowerCase();
                return clean !== '' && !['unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none'].includes(clean);
            };
            const results = selected.candidates
                .filter(match => isNamed(match.name))
                .map(match => {
                const source = sourceById.get(match.candidateId);
                let meta = {};
                try { meta = typeof source.metadata === 'string' ? JSON.parse(source.metadata) || {} : source.metadata || {}; } catch { /* Unknown extraction. */ }
                return { ...match, id: match.candidateId, resumeCandidateId: match.candidateId, origin: 'resume',
                    role: source.role || match.role, designation: match.role,
                    email: source.email || null, phone: source.phoneNumber || null,
                    employer: source.employer || meta.currentEmployer || null,
                    skills: Array.isArray(meta.primarySkills) ? meta.primarySkills : [],
                    technologies: Array.isArray(meta.technologies) ? meta.technologies : [],
                    resumeFile: source.fileName || null, resumeAvailable: meta.resumeAsset?.type === 'authenticated',
                    resumeVersions: Object.entries(meta.resumeAttachments || {}).filter(([hash, asset]) => /^[a-f0-9]{64}$/.test(hash) && asset?.type === 'authenticated')
                        .map(([hash, asset]) => ({ hash, extension: asset.extension })), status: 'resume_only' };
            });
            return res.json({ job: { id: job.id, title: job.title, company: job.company?.name || 'Client pool',
                location: job.location, workMode: job.workMode, minExperience: job.minExperience,
                maxExperience: job.maxExperience, requiredSkills: job.requiredSkills },
                algorithmVersion: 'adaptive-pool-v3', total: results.length, poolTotal: selected.poolTotal, candidates: results,
                generatedAt: new Date().toISOString() });
        } catch (error) {
            console.error('[jobRecommendations]', error.code || error.name);
            return res.status(503).json({ error: 'Recommendations could not be loaded. Your job is saved. Please retry.' });
        }
    };
}

function createSendRecommendationMailHandler({ jobs, allocatedCompanyIds }) {
    return async (req, res) => {
        try {
            const job = await jobs.job.findUnique({ where: { id: req.params.id }, include: { company: true } });
            if (!job) return res.status(404).json({ error: 'Job not found.' });

            const allowed = await allocatedCompanyIds(req.user);
            const ownsInternalJob = !req.user?.companyId && job.createdById && job.createdById === (req.user?.userId || req.user?.id);
            if ((allowed !== null && !allowed.includes(job.companyId) && !ownsInternalJob) ||
                (req.user?.companyId && req.user.companyId !== job.companyId) ||
                (req.user?.groupId && req.user.groupId !== job.groupId)) {
                return res.status(403).json({ error: 'You do not have access to this job.' });
            }
            if (!isClientPoolJob(job)) {
                return res.status(404).json({ error: 'Candidate invitations are available only for client pool jobs.' });
            }

            const {
                candidateName,
                recipientEmail,
                candidateId
            } = req.body || {};

            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!recipientEmail || typeof recipientEmail !== 'string' || !emailRegex.test(recipientEmail.trim())) {
                return res.status(400).json({ error: 'Please provide a valid recipient email address.' });
            }

            const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
            const jobLink = `${clientUrl}/jobs/${job.id}`;
            const companyName = job.company?.name;

            const emailResult = await sendJobOpportunityInvitationEmail({
                candidateName: candidateName || 'Candidate',
                candidateEmail: recipientEmail.trim(),
                jobTitle: job.title,
                companyName,
                jobLink,
                jobDetails: {
                    location: job.location,
                    workMode: job.workMode,
                    experience: job.minExperience != null ? `${job.minExperience}–${job.maxExperience || ''} years` : null
                }
            });

            return res.json({
                success: true,
                message: `Invitation email sent successfully to ${recipientEmail.trim()}.`,
                recipientEmail: recipientEmail.trim(),
                candidateName: candidateName || 'Candidate',
                jobTitle: job.title,
                messageId: emailResult?.messageId || null
            });
        } catch (error) {
            console.error('[sendRecommendationMail]', error);
            return res.status(500).json({ error: error.message || 'Failed to send invitation email. Please check SMTP settings and retry.' });
        }
    };
}

module.exports = { createRecommendationHandler, createSendRecommendationMailHandler };
