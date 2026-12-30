const path = require('path');
const crypto = require('crypto');
const prisma = require('../utils/resumePrismaClient');
const { getTalentPoolStats, mappingSelection } = require('../services/talentPoolStats');
const { getParsedCandidates } = require('../services/parsedTalentPool');
const { getRecruiterDirectory, getRecruiterFacets } = require('../services/recruiterTalentPool');
const cloudinary = require('../config/cloudinary');
const { downloadAsset, TYPES } = require('../services/secureResumeStorage');
const { projectMonths, summarizeHandsOn } = require('../services/handsOnExperience');
const { encrypt, decrypt } = require('../utils/encryption');

async function resolveCandidateResume(candidateId) {
    let rows = await prisma.$queryRawUnsafe(
        `SELECT id, "candidateName", "fileName", metadata 
         FROM resume_service."ParsedResumeCandidate" 
         WHERE id = $1`,
        candidateId
    );
    if (!rows.length) {
        rows = await prisma.$queryRawUnsafe(
            `SELECT p.id, p."candidateName", p."fileName", p.metadata 
             FROM resume_service.parsed_to_naukri_candidate_mapping m
             JOIN resume_service."ParsedResumeCandidate" p ON p.id = m."parsedCandidateId"
             WHERE m."naukriCandidateId" = $1
             ORDER BY CASE m."matchMethod" WHEN 'EXACT_BOTH' THEN 0 WHEN 'EMAIL_MATCH' THEN 1 ELSE 2 END
             LIMIT 1`,
            candidateId
        );
    }
    return rows[0] || null;
}

exports.downloadResume = async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const candidate = await resolveCandidateResume(req.params.id);
        if (!candidate) return res.status(404).json({ error: 'Candidate resume not found.' });

        if (req.query?.hash && !/^[a-f0-9]{64}$/.test(req.query.hash)) {
            return res.status(400).json({ error: 'Invalid resume version.' });
        }
        const meta = JSON.parse(candidate.metadata || '{}');
        const asset = req.query?.hash ? meta.resumeAttachments?.[req.query.hash] : meta.resumeAsset;
        if (!asset) return res.status(404).json({ error: 'Resume has not been uploaded yet.' });
        if (asset.cloudName !== cloudinary.config().cloud_name) throw new Error('CLOUD_ACCOUNT_MISMATCH');
        const buffer = await downloadAsset(cloudinary, asset);

        let filename = candidate.fileName ? path.basename(candidate.fileName) : '';
        if (!filename || filename === 'resume') {
            const safeName = (candidate.candidateName || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_');
            filename = `${safeName}_Resume.${asset.extension}`;
        }
        if (!path.extname(filename)) {
            filename = `${filename}.${asset.extension}`;
        }

        const isInline = req.query?.disposition === 'inline' || req.query?.inline === 'true';
        const disposition = isInline ? 'inline' : 'attachment';

        res.setHeader('Content-Type', TYPES[asset.extension] || 'application/octet-stream');
        res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(filename)}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.send(buffer);
    } catch {
        return res.status(502).json({ error: 'Unable to retrieve the secure resume. Please retry.' });
    }
};

exports.getResumeViewerDetails = async (req, res) => {
    try {
        const candidate = await resolveCandidateResume(req.params.id);
        if (!candidate) return res.status(404).json({ error: 'Candidate resume not found.' });

        const hash = req.query?.hash;
        if (hash && !/^[a-f0-9]{64}$/.test(hash)) {
            return res.status(400).json({ error: 'Invalid resume version.' });
        }

        const meta = JSON.parse(candidate.metadata || '{}');
        const asset = hash ? meta.resumeAttachments?.[hash] : meta.resumeAsset;
        if (!asset) return res.status(404).json({ error: 'Resume asset not available.' });

        let filename = candidate.fileName ? path.basename(candidate.fileName) : '';
        if (!filename || filename === 'resume') {
            const safeName = (candidate.candidateName || 'candidate').replace(/[^a-zA-Z0-9_-]/g, '_');
            filename = `${safeName}_Resume.${asset.extension}`;
        }
        if (!path.extname(filename)) {
            filename = `${filename}.${asset.extension}`;
        }

        let signedUrl = null;
        if (asset.cloudName === cloudinary.config().cloud_name) {
            signedUrl = cloudinary.utils.private_download_url(asset.publicId, asset.extension, {
                resource_type: 'raw',
                type: 'authenticated',
                secure: true,
                expires_at: Math.floor(Date.now() / 1000) + 1800
            });
        }

        return res.json({
            success: true,
            candidateId: candidate.id,
            candidateName: candidate.candidateName,
            fileName: filename,
            extension: asset.extension,
            isPdf: asset.extension === 'pdf',
            bytes: asset.bytes,
            url: signedUrl,
            streamUrl: `/api/ats/client-pool/resumes/${encodeURIComponent(candidate.id)}/download?disposition=inline${hash ? `&hash=${hash}` : ''}`
        });
    } catch (error) {
        console.error('getResumeViewerDetails error:', error);
        return res.status(500).json({ error: 'Unable to get resume preview details.' });
    }
};

// Projects, hands-on work, skill experience and certifications from the resume_service
// hands-on tables (scripts/backfillHandsOn.js). handsOn is null until the resume is processed.
exports.getHandsOnDetails = async (req, res) => {
    try {
        const candidate = await resolveCandidateResume(req.params.id);
        if (!candidate) return res.status(404).json({ error: 'Candidate resume not found.' });
        const [run] = await prisma.$queryRawUnsafe(`SELECT extracted_at AS "extractedAt"
            FROM resume_service.candidate_hands_on WHERE candidate_id = $1`, candidate.id);
        if (!run) return res.json({ success: true, handsOn: null });
        // Base tables only: the detail views join external_jobs.skills, which not every database has.
        const [projectRows, tools, certifications] = await Promise.all([
            prisma.$queryRawUnsafe(`SELECT id, title, context, organization, role, period_text AS period,
                    start_month, end_month, is_current, stated_duration_months, dates_from AS "datesFrom",
                    hands_on_work AS "handsOnWork", outcomes
                FROM resume_service.candidate_project WHERE candidate_id = $1 ORDER BY position`, candidate.id),
            prisma.$queryRawUnsafe(`SELECT project_id, skill_name, skill_id FROM resume_service.candidate_project_skill
                WHERE candidate_id = $1 ORDER BY position`, candidate.id),
            prisma.$queryRawUnsafe(`SELECT name, issuer, year FROM resume_service.candidate_certification
                WHERE candidate_id = $1 ORDER BY position`, candidate.id),
        ]);
        const month = date => (date ? new Date(date).toISOString().slice(0, 7) : null);
        const projects = projectRows.map(p => {
            const { dated, stated } = projectMonths(p);
            return { title: p.title, context: p.context, organization: p.organization, role: p.role, period: p.period,
                startMonth: month(p.start_month), endMonth: month(p.end_month), isCurrent: p.is_current,
                durationMonths: dated.length || stated || null, datesFrom: p.datesFrom, handsOnWork: p.handsOnWork, outcomes: p.outcomes,
                skills: tools.filter(t => t.project_id === p.id).map(t => ({ name: t.skill_name, skillId: t.skill_id })) };
        });
        const byProject = new Map(projectRows.map(p => [p.id, p]));
        const handsOnSkills = (summarizeHandsOn(tools.map(t => ({ ...byProject.get(t.project_id), ...t, candidate_id: candidate.id })))
            .get(candidate.id) || []).slice(0, 50).map(s => ({ skillId: null, skill: s.skill, projects: s.projects, months: s.months }));
        return res.json({ success: true, handsOn: { projects, handsOnSkills, certifications, extractedAt: run.extractedAt } });
    } catch (error) {
        // Hands-on tables not on this database yet: the same as a resume not processed.
        if (error.meta?.code === '42P01') return res.json({ success: true, handsOn: null });
        console.error('Hands-on details failed:', error.code || error.name);
        return res.status(500).json({ error: 'Unable to load project details.' });
    }
};

exports.getDirectory = async (req, res) => {
    try { return res.json(await getRecruiterDirectory(prisma, req.query)); }
    catch (error) { console.error('Directory failed:', error.code || error.name, error.meta?.message || error.message); return res.status(500).json({ error: 'Unable to load talent pool.' }); }
};
exports.getDirectoryFilters = async (req, res) => {
    try { return res.json(await getRecruiterFacets(prisma)); }
    catch (error) { console.error('Directory filters failed:', error.code || error.name, error.meta?.message || error.message); return res.status(500).json({ error: 'Unable to load filters.' }); }
};

exports.getParsedCandidates = async (req, res) => {
    try { return res.json(await getParsedCandidates(prisma, req.query)); }
    catch (error) {
        console.error('Parsed candidates failed:', error.code || error.name);
        return res.status(500).json({ error: 'Failed to load parsed resume candidates.' });
    }
};

/**
 * GET /api/ats/client-pool/stats
 * Aggregates high-level metrics for all candidates from Naukri Candidate Tracker.
 */
exports.getStats = async (req, res) => {
    try { return res.json(await getTalentPoolStats(prisma)); }
    catch (error) {
        console.error('Talent pool stats failed:', error.code || error.name, error.message);
        return res.status(500).json({ error: 'Failed to fetch tracker statistics.' });
    }
};

/**
 * GET /api/ats/client-pool/candidates
 * Displays all candidates from naukri_candidate_tracker, with parsed resume enrichment.
 * Filters: withResumeOnly, preferredLocation, currentLocation, employer, expMin, expMax, search, sortBy.
 */
exports.getCandidates = async (req, res) => {
    try {
        const {
            search = '',
            withResumeOnly = 'false',
            withoutResumeOnly = 'false',
            sourceFileName = '',
            preferredLocation = '',
            currentLocation = '',
            employer = '',
            expRange = '',
            sortBy = 'recent',
            page = 1,
            limit = 12
        } = req.query;

        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 12));
        const offset = (pageNum - 1) * limitNum;

        const whereConditions = [
            `n."candidateName" IS NOT NULL AND TRIM(n."candidateName") != '' AND LOWER(TRIM(n."candidateName")) NOT IN ('unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none')`
        ];
        const params = [];

        // Checkbox filter: show with resumes only
        if (withResumeOnly === 'true' || withResumeOnly === true) {
            whereConditions.push(`p.id IS NOT NULL`);
        }
        if (withoutResumeOnly === 'true' || withoutResumeOnly === true) {
            whereConditions.push(`p.id IS NULL`);
        }
        if (sourceFileName) {
            params.push(sourceFileName);
            whereConditions.push(`n."sourceFileName" = $${params.length}`);
        }

        // Preferred Location filter
        if (preferredLocation && preferredLocation !== 'All') {
            params.push(`%${preferredLocation.trim()}%`);
            whereConditions.push(`n."preferredLocation" ILIKE $${params.length}`);
        }

        // Current Location filter
        if (currentLocation && currentLocation !== 'All') {
            params.push(currentLocation.trim());
            whereConditions.push(`n."currentLocation" = $${params.length}`);
        }

        // Employer filter
        if (employer && employer !== 'All') {
            params.push(`%${employer.trim()}%`);
            whereConditions.push(`n."currentEmployer" ILIKE $${params.length}`);
        }

        // Experience Range filter
        if (expRange && expRange !== 'All') {
            if (expRange === '0-3') {
                whereConditions.push(`COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) <= 3`);
            } else if (expRange === '4-7') {
                whereConditions.push(`COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) BETWEEN 4 AND 7`);
            } else if (expRange === '8-12') {
                whereConditions.push(`COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) BETWEEN 8 AND 12`);
            } else if (expRange === '12+') {
                whereConditions.push(`COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) > 12`);
            }
        }

        // Multi-term search with configurable AND / OR matching mode
        const searchMode = (req.query.searchMode || 'AND').toString().trim().toUpperCase() === 'OR' ? 'OR' : 'AND';
        let rawTerms = [];
        if (Array.isArray(req.query.searchTerms)) {
            rawTerms.push(...req.query.searchTerms);
        } else if (typeof req.query.searchTerms === 'string' && req.query.searchTerms.trim()) {
            try {
                const parsed = JSON.parse(req.query.searchTerms);
                if (Array.isArray(parsed)) rawTerms.push(...parsed);
                else rawTerms.push(req.query.searchTerms);
            } catch {
                rawTerms.push(...req.query.searchTerms.split(','));
            }
        }
        if (search && search.trim() && rawTerms.length === 0) {
            const rawSearch = search.trim();
            if (rawSearch.includes(',')) {
                rawTerms.push(...rawSearch.split(','));
            } else {
                rawTerms.push(rawSearch);
            }
        }

        const cleanTerms = [...new Set(rawTerms.map(t => String(t || '').trim()).filter(Boolean))];
        if (cleanTerms.length > 0) {
            const termConds = [];
            for (const t of cleanTerms) {
                params.push(`%${t}%`);
                const pIdx = params.length;
                termConds.push(`(
                    n."candidateName" ILIKE $${pIdx} OR 
                    n.email ILIKE $${pIdx} OR 
                    n."contactNo" ILIKE $${pIdx} OR 
                    n."designation" ILIKE $${pIdx} OR
                    n."currentEmployer" ILIKE $${pIdx} OR
                    n."resumeTitle" ILIKE $${pIdx} OR
                    n."preferredLocation" ILIKE $${pIdx} OR
                    n."currentLocation" ILIKE $${pIdx} OR
                    p."workSummary" ILIKE $${pIdx} OR
                    p.metadata ILIKE $${pIdx} OR
                    r.name ILIKE $${pIdx}
                )`);
            }
            const joinOp = searchMode === 'OR' ? ' OR ' : ' AND ';
            whereConditions.push(`(${termConds.join(joinOp)})`);
        }

        const whereSql = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

        // Sorting
        let orderSql = 'ORDER BY n."createdAt" DESC';
        if (sortBy === 'exp_desc') {
            orderSql = `ORDER BY COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) DESC, n."createdAt" DESC`;
        } else if (sortBy === 'exp_asc') {
            orderSql = `ORDER BY COALESCE(SUBSTRING(n."workExp" FROM '([0-9]+)\\s*[yY]')::int, 0) ASC, n."createdAt" DESC`;
        } else if (sortBy === 'name') {
            orderSql = 'ORDER BY n."candidateName" ASC';
        } else if (sortBy === 'has_resume') {
            orderSql = 'ORDER BY (CASE WHEN p.id IS NOT NULL THEN 1 ELSE 0 END) DESC, n."createdAt" DESC';
        } else if (sortBy === 'confidence') {
            orderSql = 'ORDER BY p."roleConfidence" DESC NULLS LAST, n."createdAt" DESC';
        }

        orderSql += ', n.id ASC';

        // Total count query
        const countQuery = `
            SELECT COUNT(DISTINCT n.id)::int as total
            FROM resume_service.naukri_candidate_tracker n
            LEFT JOIN (
                ${mappingSelection}
            ) m ON m."naukriCandidateId" = n.id
            LEFT JOIN resume_service."ParsedResumeCandidate" p ON m."parsedCandidateId" = p.id
            LEFT JOIN resume_service."SemanticResumeRole" r ON p."roleId" = r.id
            ${whereSql}
        `;
        const countRes = await prisma.$queryRawUnsafe(countQuery, ...params);
        const total = countRes[0]?.total || 0;

        // Data query
        params.push(limitNum);
        const limitParamIdx = params.length;
        params.push(offset);
        const offsetParamIdx = params.length;

        const dataQuery = `
            SELECT 
                n.id,
                n."candidateName",
                n."contactNo",
                n.email,
                n."workExp",
                n."annualSalary",
                n."currentLocation",
                n."preferredLocation",
                n."currentEmployer",
                n.designation,
                n."resumeTitle",
                n."ugCourse",
                n."pgCourse",
                n."lastActive",
                n."sourceFileName",
                n."createdAt",
                p.id as "parsedCandidateId",
                p."workSummary",
                p."roleConfidence",
                p."fileName" as "parsedFileName",
                p.metadata as "parsedMetadata",
                r.name as "matchedRoleName",
                m."matchMethod"
            FROM resume_service.naukri_candidate_tracker n
            LEFT JOIN (
                ${mappingSelection}
            ) m ON m."naukriCandidateId" = n.id
            LEFT JOIN resume_service."ParsedResumeCandidate" p ON m."parsedCandidateId" = p.id
            LEFT JOIN resume_service."SemanticResumeRole" r ON p."roleId" = r.id
            ${whereSql}
            ${orderSql}
            LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}
        `;

        const rows = await prisma.$queryRawUnsafe(dataQuery, ...params);

        const candidates = rows.map(r => {
            let parsedMeta = {};
            if (r.parsedMetadata) {
                try {
                    parsedMeta = typeof r.parsedMetadata === 'string' ? JSON.parse(r.parsedMetadata) : r.parsedMetadata;
                } catch {
                    parsedMeta = {};
                }
            }

            const hasResume = Boolean(r.parsedCandidateId);

            return {
                id: r.id,
                candidateName: r.candidateName || 'Unnamed Candidate',
                contactNo: r.contactNo || null,
                email: r.email || null,
                workExp: r.workExp || null,
                annualSalary: r.annualSalary || null,
                currentLocation: r.currentLocation || null,
                preferredLocation: r.preferredLocation || null,
                currentEmployer: r.currentEmployer || null,
                designation: r.designation || null,
                resumeTitle: r.resumeTitle || null,
                ugCourse: r.ugCourse || null,
                pgCourse: r.pgCourse || null,
                lastActive: r.lastActive || null,
                sourceFileName: r.sourceFileName || null,
                createdAt: r.createdAt,

                // Parsed resume details if attached
                hasResume,
                parsedCandidateId: r.parsedCandidateId || null,
                matchMethod: r.matchMethod || null,
                matchedRoleName: r.matchedRoleName || null,
                roleConfidence: r.roleConfidence != null ? Math.round(r.roleConfidence * 100) : null,
                workSummary: r.workSummary || null,
                parsedFileName: r.parsedFileName || null,
                primarySkills: Array.isArray(parsedMeta.primarySkills) ? parsedMeta.primarySkills : [],
                technologies: Array.isArray(parsedMeta.technologies) ? parsedMeta.technologies : [],
                domainKeywords: Array.isArray(parsedMeta.domainKeywords) ? parsedMeta.domainKeywords : [],
                topMatches: Array.isArray(parsedMeta.topMatches) ? parsedMeta.topMatches : []
            };
        });

        return res.json({
            success: true,
            total,
            page: pageNum,
            limit: limitNum,
            totalPages: Math.ceil(total / limitNum) || 1,
            candidates
        });
    } catch (error) {
        console.error('clientPoolController.getCandidates error:', error);
        return res.status(500).json({ error: 'Failed to retrieve candidates from Naukri Candidate Tracker.' });
    }
};

/**
 * GET /api/ats/client-pool/candidates/:id
 * Detailed view of candidate from naukri_candidate_tracker with parsed resume comparison.
 */
exports.getCandidateById = async (req, res) => {
    try {
        const { id } = req.params;
        const rows = await prisma.$queryRawUnsafe(`
            SELECT 
                n.*,
                p.id as "parsedCandidateId",
                p."workSummary",
                p."roleConfidence",
                p."fileName" as "parsedFileName",
                p.metadata as "parsedMetadata",
                r.name as "matchedRoleName",
                r.description as "matchedRoleDescription",
                m."matchMethod"
            FROM resume_service.naukri_candidate_tracker n
            LEFT JOIN (
                ${mappingSelection}
            ) m ON m."naukriCandidateId" = n.id
            LEFT JOIN resume_service."ParsedResumeCandidate" p ON m."parsedCandidateId" = p.id
            LEFT JOIN resume_service."SemanticResumeRole" r ON p."roleId" = r.id
            WHERE n.id = $1
            LIMIT 1
        `, id);

        if (!rows.length) {
            return res.status(404).json({ error: 'Candidate not found.' });
        }

        const r = rows[0];
        let parsedMeta = {};
        if (r.parsedMetadata) {
            try {
                parsedMeta = typeof r.parsedMetadata === 'string' ? JSON.parse(r.parsedMetadata) : r.parsedMetadata;
            } catch {
                parsedMeta = {};
            }
        }

        return res.json({
            success: true,
            candidate: {
                id: r.id,
                candidateName: r.candidateName,
                contactNo: r.contactNo,
                email: r.email,
                workExp: r.workExp,
                annualSalary: r.annualSalary,
                currentLocation: r.currentLocation,
                preferredLocation: r.preferredLocation,
                currentEmployer: r.currentEmployer,
                designation: r.designation,
                resumeTitle: r.resumeTitle,
                ugCourse: r.ugCourse,
                pgCourse: r.pgCourse,
                ageDob: r.ageDob,
                postalAddress: r.postalAddress,
                lastActive: r.lastActive,
                sourceFileName: r.sourceFileName,
                createdAt: r.createdAt,

                hasResume: Boolean(r.parsedCandidateId),
                matchMethod: r.matchMethod,
                parsedResume: r.parsedCandidateId ? {
                    id: r.parsedCandidateId,
                    matchedRoleName: r.matchedRoleName,
                    matchedRoleDescription: r.matchedRoleDescription,
                    roleConfidence: r.roleConfidence != null ? Math.round(r.roleConfidence * 100) : null,
                    workSummary: r.workSummary,
                    parsedFileName: r.parsedFileName,
                    metadata: parsedMeta
                } : null
            }
        });
    } catch (error) {
        console.error('clientPoolController.getCandidateById error:', error);
        return res.status(500).json({ error: 'Failed to retrieve candidate profile.' });
    }
};

/**
 * POST /api/ats/client-pool/sync-naukri
 * Syncs and updates the parsed_to_naukri_candidate_mapping table.
 */
exports.syncNaukri = async (req, res) => {
    try {
        const matches = await prisma.$queryRawUnsafe(`
            SELECT 
                p.id as "parsedCandidateId",
                COALESCE(p."candidateName", n."candidateName") as "candidateName",
                LOWER(TRIM(COALESCE(p.email, n."normalizedEmail", 'no-email@unknown.com'))) as email,
                COALESCE(
                    NULLIF(REGEXP_REPLACE(p."phoneNumber", '[^0-9]', '', 'g'), ''),
                    NULLIF(REGEXP_REPLACE(n."normalizedPhone", '[^0-9]', '', 'g'), ''),
                    '0000000000'
                ) as phone,
                n.id as "naukriCandidateId",
                CASE 
                    WHEN LOWER(TRIM(p.email)) = LOWER(TRIM(n."normalizedEmail")) 
                         AND RIGHT(REGEXP_REPLACE(p."phoneNumber", '[^0-9]', '', 'g'), 10) = RIGHT(REGEXP_REPLACE(n."normalizedPhone", '[^0-9]', '', 'g'), 10)
                    THEN 'EXACT_BOTH'
                    WHEN LOWER(TRIM(p.email)) = LOWER(TRIM(n."normalizedEmail"))
                    THEN 'EMAIL_MATCH'
                    ELSE 'PHONE_MATCH'
                END as "matchMethod"
            FROM resume_service."ParsedResumeCandidate" p
            JOIN resume_service.naukri_candidate_tracker n
              ON (
                  (p.email IS NOT NULL AND LOWER(TRIM(p.email)) = LOWER(TRIM(n."normalizedEmail")))
                  OR
                  (p."phoneNumber" IS NOT NULL AND RIGHT(REGEXP_REPLACE(p."phoneNumber", '[^0-9]', '', 'g'), 10) = RIGHT(REGEXP_REPLACE(n."normalizedPhone", '[^0-9]', '', 'g'), 10))
              )
        `);

        let upsertCount = 0;
        for (const m of matches) {
            const cleanPhoneDigits = m.phone.length > 10 ? m.phone.slice(-10) : m.phone;
            const cleanEmailStr = m.email.toLowerCase().trim();

            await prisma.$executeRawUnsafe(`
                INSERT INTO resume_service.parsed_to_naukri_candidate_mapping 
                    (email, phone, "parsedCandidateId", "naukriCandidateId", "candidateName", "matchMethod", "matchedAt", "updatedAt")
                VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
                ON CONFLICT (email, phone) 
                DO UPDATE SET 
                    "parsedCandidateId" = EXCLUDED."parsedCandidateId",
                    "naukriCandidateId" = EXCLUDED."naukriCandidateId",
                    "candidateName" = EXCLUDED."candidateName",
                    "matchMethod" = EXCLUDED."matchMethod",
                    "updatedAt" = NOW();
            `, cleanEmailStr, cleanPhoneDigits, m.parsedCandidateId, m.naukriCandidateId, m.candidateName, m.matchMethod);
            upsertCount++;
        }

        return res.json({
            success: true,
            message: `Naukri mapping synced successfully. ${upsertCount} records mapped.`,
            matchesFound: matches.length,
            upsertCount
        });
    } catch (error) {
        console.error('clientPoolController.syncNaukri error:', error);
        return res.status(500).json({ error: 'Failed to sync Naukri tracker mapping.' });
    }
};

/**
 * GET /api/ats/client-pool/export
 * Exports all Naukri candidates with attached resume info to CSV.
 */
exports.exportCandidatesCsv = async (req, res) => {
    try {
        const rows = await prisma.$queryRawUnsafe(`
            SELECT 
                n."candidateName",
                n.email,
                n."contactNo",
                n."currentEmployer",
                n.designation,
                n."annualSalary",
                n."workExp",
                n."currentLocation",
                n."preferredLocation",
                n."resumeTitle",
                n."ugCourse",
                n."pgCourse",
                n."lastActive",
                n."sourceFileName",
                (CASE WHEN p.id IS NOT NULL THEN 'YES' ELSE 'NO' END) as "hasParsedResume",
                r.name as "matchedRoleName",
                p."roleConfidence",
                p."workSummary",
                p."fileName" as "parsedFileName",
                p.metadata as "parsedMetadata"
            FROM resume_service.naukri_candidate_tracker n
            LEFT JOIN (
                ${mappingSelection}
            ) m ON m."naukriCandidateId" = n.id
            LEFT JOIN resume_service."ParsedResumeCandidate" p ON m."parsedCandidateId" = p.id
            LEFT JOIN resume_service."SemanticResumeRole" r ON p."roleId" = r.id
            ORDER BY (CASE WHEN p.id IS NOT NULL THEN 1 ELSE 0 END) DESC, n."createdAt" DESC
        `);

        const headers = [
            'Candidate Name', 'Email', 'Phone Number', 'Current Employer', 'Designation',
            'Annual Salary (CTC)', 'Work Experience', 'Current Location', 'Preferred Location',
            'Has Parsed Resume', 'Matched Role (AI)', 'Match Confidence (%)', 'Key Skills (AI)',
            'Work Summary', 'Resume Title', 'UG Course', 'PG Course', 'Last Active', 'Source File'
        ];

        const escapeCsv = (val) => {
            if (val === null || val === undefined) return '""';
            const s = String(val).replace(/"/g, '""');
            return `"${s}"`;
        };

        const csvLines = [headers.map(escapeCsv).join(',')];

        rows.forEach(r => {
            let meta = {};
            if (r.parsedMetadata) {
                try {
                    meta = typeof r.parsedMetadata === 'string' ? JSON.parse(r.parsedMetadata) : r.parsedMetadata;
                } catch {
                    meta = {};
                }
            }

            const skillsStr = Array.isArray(meta.primarySkills) ? meta.primarySkills.join('; ') : '';
            const conf = r.roleConfidence != null ? Math.round(r.roleConfidence * 100) : '';

            const line = [
                r.candidateName || '',
                r.email || '',
                r.contactNo || '',
                r.currentEmployer || '',
                r.designation || '',
                r.annualSalary || '',
                r.workExp || '',
                r.currentLocation || '',
                r.preferredLocation || '',
                r.hasParsedResume || 'NO',
                r.matchedRoleName || '',
                conf,
                skillsStr,
                r.workSummary || '',
                r.resumeTitle || '',
                r.ugCourse || '',
                r.pgCourse || '',
                r.lastActive || '',
                r.sourceFileName || ''
            ];

            csvLines.push(line.map(escapeCsv).join(','));
        });

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="Naukri_Client_Pool_Candidates_Export.csv"');
        return res.status(200).send(csvLines.join('\r\n'));
    } catch (error) {
        console.error('clientPoolController.exportCandidatesCsv error:', error);
        return res.status(500).json({ error: 'Failed to export candidates CSV.' });
    }
};

// Notes are free text about a candidate, stored in a raw table the Prisma
// encryption extension never sees: encrypt here, as Note.content is
// (utils/prismaEncryption). decrypt() passes a legacy plaintext row through.
const decryptNoteRow = (row) => (row ? { ...row, content: decrypt(row.content) } : row);

let tableEnsured = false;
async function ensureNotesTable() {
    if (tableEnsured) return;
    try {
        await prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS resume_service.talent_candidate_notes (
                id TEXT PRIMARY KEY,
                "candidateId" TEXT NOT NULL,
                "authorId" TEXT,
                "authorName" TEXT,
                "authorRole" TEXT,
                "authorType" TEXT DEFAULT 'staff',
                "content" TEXT NOT NULL,
                "createdAt" TIMESTAMPTZ DEFAULT NOW()
            )
        `);
        await prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_talent_candidate_notes_cand ON resume_service.talent_candidate_notes("candidateId")
        `);
        tableEnsured = true;
    } catch (e) {
        console.error('ensureNotesTable error:', e.code || e.name);
    }
}

/**
 * GET /api/ats/client-pool/candidates/:id/notes
 * Fetches all recruiter/team notes for a specific candidate in the client pool.
 */
exports.getCandidateNotes = async (req, res) => {
    try {
        await ensureNotesTable();
        const { id } = req.params;
        const notes = await prisma.$queryRawUnsafe(`
            SELECT id, "candidateId", "authorId", "authorName", "authorRole", "authorType", content, "createdAt"
            FROM resume_service.talent_candidate_notes
            WHERE "candidateId" = $1
            ORDER BY "createdAt" ASC
        `, id);
        return res.json((notes || []).map(decryptNoteRow));
    } catch (error) {
        // Code only: a database error can echo a row, and a row here is a note.
        console.error('clientPoolController.getCandidateNotes error:', error.code || error.name);
        return res.status(500).json({ error: 'Failed to retrieve candidate notes.' });
    }
};

/**
 * POST /api/ats/client-pool/candidates/:id/notes
 * Adds a new note/discussion message for a talent candidate.
 */
exports.addCandidateNote = async (req, res) => {
    try {
        await ensureNotesTable();
        const { id } = req.params;
        const { content } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ error: 'Note content cannot be empty.' });
        }

        const noteId = crypto.randomUUID();
        const authorId = req.user?.id || req.user?.userId || null;
        const authorName = req.user?.name || req.user?.email || 'Admin';
        const userRoles = Array.isArray(req.user?.roles) ? req.user.roles : (req.user?.role ? [req.user.role] : []);
        const authorRole = userRoles[0] ? userRoles[0].replace(/_/g, ' ') : 'Recruiter';
        const authorType = 'staff';

        await prisma.$executeRawUnsafe(`
            INSERT INTO resume_service.talent_candidate_notes (
                id, "candidateId", "authorId", "authorName", "authorRole", "authorType", content, "createdAt"
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        `, noteId, id, authorId, authorName, authorRole, authorType, encrypt(content.trim()));

        const [created] = await prisma.$queryRawUnsafe(`
            SELECT id, "candidateId", "authorId", "authorName", "authorRole", "authorType", content, "createdAt"
            FROM resume_service.talent_candidate_notes
            WHERE id = $1
        `, noteId);

        return res.status(201).json(decryptNoteRow(created));
    } catch (error) {
        console.error('clientPoolController.addCandidateNote error:', error.code || error.name);
        return res.status(500).json({ error: 'Failed to save candidate note.' });
    }
};
