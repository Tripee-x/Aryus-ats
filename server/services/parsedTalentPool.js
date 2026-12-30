async function getParsedCandidates(db, query = {}) {
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 15));
    const params = [];
    const conditions = [];
    const mapped = `EXISTS (SELECT 1 FROM resume_service.parsed_to_naukri_candidate_mapping m
        JOIN resume_service.naukri_candidate_tracker n ON n.id = m."naukriCandidateId"
        WHERE m."parsedCandidateId" = p.id)`;
    if (query.status === 'mapped') conditions.push(mapped);
    if (query.status === 'unmapped') conditions.push(`NOT ${mapped}`);
    if (String(query.search || '').trim()) {
        params.push(`%${String(query.search).trim()}%`);
        conditions.push(`(p."candidateName" ILIKE $1 OR p.email ILIKE $1 OR p."phoneNumber" ILIKE $1
            OR p."workSummary" ILIKE $1 OR p."fileName" ILIKE $1 OR r.name ILIKE $1 OR p.metadata ILIKE $1)`);
    }
    const from = `FROM resume_service."ParsedResumeCandidate" p
        LEFT JOIN resume_service."SemanticResumeRole" r ON r.id = p."roleId"
        ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}`;
    return db.$transaction(async tx => {
        const [{ total }] = await tx.$queryRawUnsafe(`SELECT COUNT(*)::int AS total ${from}`, ...params);
        const rows = await tx.$queryRawUnsafe(`SELECT p.id, p."candidateName", p.email, p."phoneNumber",
            p."workSummary", p."fileName", p."createdAt", p.metadata, r.name AS role,
            (SELECT COALESCE(json_agg(matches), '[]'::json) FROM (
                SELECT DISTINCT n.id, n."candidateName", n.email, n."contactNo", n."sourceFileName", m."matchMethod"
                FROM resume_service.parsed_to_naukri_candidate_mapping m
                JOIN resume_service.naukri_candidate_tracker n ON n.id = m."naukriCandidateId"
                WHERE m."parsedCandidateId" = p.id ORDER BY n.id
            ) matches) AS mappings
            ${from} ORDER BY p."createdAt" DESC, p.id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...params, limit, (page - 1) * limit);
        return { success: true, total, page, totalPages: Math.max(1, Math.ceil(total / limit)), candidates: rows.map(row => {
            let meta = {};
            try { meta = JSON.parse(row.metadata || '{}') || {}; } catch { /* Missing extraction details. */ }
            const { metadata, ...candidate } = row;
            return { ...candidate, jobTitle: meta.originalJobTitle || null,
                yearsOfExperience: meta.yearsOfExperience ?? null,
                primarySkills: Array.isArray(meta.primarySkills) ? meta.primarySkills : [],
                technologies: Array.isArray(meta.technologies) ? meta.technologies : [] };
        }) };
    }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
}

module.exports = { getParsedCandidates };
