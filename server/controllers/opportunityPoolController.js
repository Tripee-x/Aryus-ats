const opportunityPoolService = require('../services/opportunityPoolService');

/**
 * Controller for Opportunity Pool (Scraped Job Descriptions)
 */

exports.getStats = async (req, res) => {
    try {
        const stats = await opportunityPoolService.getOpportunityStats();
        return res.json(stats);
    } catch (err) {
        console.error('Error fetching opportunity pool stats:', err);
        return res.status(500).json({ error: 'Failed to retrieve opportunity stats' });
    }
};

exports.getFilters = async (req, res) => {
    try {
        const filters = await opportunityPoolService.getOpportunityFilters();
        return res.json(filters);
    } catch (err) {
        console.error('Error fetching opportunity pool filters:', err);
        return res.status(500).json({ error: 'Failed to retrieve opportunity filters' });
    }
};

exports.getDirectory = async (req, res) => {
    try {
        const result = await opportunityPoolService.getOpportunityDirectory(req.query);
        return res.json(result);
    } catch (err) {
        console.error('Error fetching opportunity pool directory:', err);
        return res.status(500).json({ error: 'Failed to retrieve opportunities' });
    }
};

exports.getJobById = async (req, res) => {
    try {
        const { id } = req.params;
        const job = await opportunityPoolService.getOpportunityById(id);
        if (!job) {
            return res.status(404).json({ error: 'Opportunity not found' });
        }
        return res.json(job);
    } catch (err) {
        console.error('Error fetching opportunity detail:', err);
        return res.status(500).json({ error: 'Failed to retrieve opportunity details' });
    }
};

/**
 * GET /api/ats/opportunity-pool/jobs/:id/recommendations
 * Finds matching candidates from the talent pool for an external Opportunity Job
 */
exports.getOpportunityRecommendations = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const { id } = req.params;
        const oppJob = await opportunityPoolService.getOpportunityById(id);
        if (!oppJob) {
            return res.status(404).json({ error: 'Opportunity job not found.' });
        }

        const matchJob = {
            id: oppJob.id,
            title: oppJob.title,
            company: oppJob.company,
            minExperience: oppJob.experienceMin != null ? Number(oppJob.experienceMin) : null,
            maxExperience: oppJob.experienceMax != null ? Number(oppJob.experienceMax) : null,
            requiredSkills: oppJob.skills || [],
            preferredSkills: oppJob.preferredSkills || [],
            location: (oppJob.locations || []).join(', '),
            acceptedCities: oppJob.locations || [],
            workMode: oppJob.workingType?.toLowerCase().includes('remote') ? 'remote' : 'onsite',
            description: oppJob.description,
        };

        const targetPrisma = require('../utils/resumePrismaClient');
        const candidates = await targetPrisma.$queryRawUnsafe(`SELECT p.id, p."candidateName", p.location, p.email,
            p."phoneNumber", p.employer, p."fileName",
            p."workSummary", p.metadata, r.name AS role
            FROM resume_service."ParsedResumeCandidate" p
            LEFT JOIN resume_service."SemanticResumeRole" r ON r.id = p."roleId"
            WHERE p."candidateName" IS NOT NULL
              AND TRIM(p."candidateName") != ''
              AND LOWER(TRIM(p."candidateName")) NOT IN ('unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none')`);

        const { selectTopMatches } = require('../services/topPoolMatches');
        const selected = selectTopMatches(matchJob, candidates);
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
                try {
                    meta = typeof source?.metadata === 'string' ? JSON.parse(source.metadata) || {} : source?.metadata || {};
                } catch { /* ignore */ }

                return {
                    ...match,
                    id: match.candidateId,
                    resumeCandidateId: match.candidateId,
                    origin: 'resume',
                    role: source?.role || match.role,
                    designation: match.role,
                    email: source?.email || null,
                    phone: source?.phoneNumber || null,
                    employer: source?.employer || meta.currentEmployer || null,
                    skills: Array.isArray(meta.primarySkills) ? meta.primarySkills : [],
                    technologies: Array.isArray(meta.technologies) ? meta.technologies : [],
                    resumeFile: source?.fileName || null,
                    resumeAvailable: meta.resumeAsset?.type === 'authenticated',
                    resumeVersions: Object.entries(meta.resumeAttachments || {})
                        .filter(([hash, asset]) => /^[a-f0-9]{64}$/.test(hash) && asset?.type === 'authenticated')
                        .map(([hash, asset]) => ({ hash, extension: asset.extension })),
                    status: 'resume_only',
                };
            });

        return res.json({
            job: {
                id: oppJob.id,
                title: oppJob.title,
                company: oppJob.company,
                location: (oppJob.locations || []).join(', '),
                workMode: oppJob.workingType,
                minExperience: oppJob.experienceMin,
                maxExperience: oppJob.experienceMax,
                requiredSkills: oppJob.skills,
                preferredSkills: oppJob.preferredSkills,
                url: oppJob.url,
                openings: oppJob.openings,
                description: oppJob.description,
                isOpportunity: true,
            },
            algorithmVersion: 'adaptive-pool-v3',
            total: results.length,
            poolTotal: selected.poolTotal,
            candidates: results,
            generatedAt: new Date().toISOString(),
        });
    } catch (err) {
        console.error('Error fetching opportunity recommendations:', err);
        return res.status(500).json({ error: 'Failed to generate recommendations for opportunity job.' });
    }
};

/**
 * POST /api/ats/opportunity-pool/jobs/:id/recommendations/send-mail
 * Send job opportunity invitation email for an Opportunity Job
 */
exports.sendOpportunityRecommendationMail = async (req, res) => {
    try {
        const { id } = req.params;
        const oppJob = await opportunityPoolService.getOpportunityById(id);
        if (!oppJob) return res.status(404).json({ error: 'Opportunity job not found.' });

        const { candidateName, recipientEmail } = req.body || {};
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!recipientEmail || typeof recipientEmail !== 'string' || !emailRegex.test(recipientEmail.trim())) {
            return res.status(400).json({ error: 'Please provide a valid recipient email address.' });
        }

        const { sendJobOpportunityInvitationEmail } = require('../services/emailService');
        const emailResult = await sendJobOpportunityInvitationEmail({
            candidateName: candidateName || 'Candidate',
            candidateEmail: recipientEmail.trim(),
            jobTitle: oppJob.title,
            companyName: oppJob.company,
            jobLink: oppJob.url || `${process.env.CLIENT_URL || 'http://localhost:5173'}/admin/opportunity-pool`,
            jobDetails: {
                location: (oppJob.locations || []).join(', '),
                workMode: oppJob.workingType,
                experience: oppJob.experienceStr,
            },
        });

        return res.json({
            success: true,
            message: `Invitation email sent successfully to ${recipientEmail.trim()}.`,
            recipientEmail: recipientEmail.trim(),
            candidateName: candidateName || 'Candidate',
            jobTitle: oppJob.title,
            messageId: emailResult?.messageId || null,
        });
    } catch (error) {
        console.error('[sendOpportunityRecommendationMail]', error);
        return res.status(500).json({ error: error.message || 'Failed to send invitation email.' });
    }
};
