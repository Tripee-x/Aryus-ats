// Use the same valid, deterministic mapping for statistics, listings and exports.
const mappingSelection = `
    SELECT DISTINCT ON (m."naukriCandidateId") m."naukriCandidateId", m."parsedCandidateId", m."matchMethod"
    FROM resume_service.parsed_to_naukri_candidate_mapping m
    JOIN resume_service."ParsedResumeCandidate" valid ON valid.id = m."parsedCandidateId"
    WHERE m."naukriCandidateId" IS NOT NULL
    ORDER BY m."naukriCandidateId",
        CASE m."matchMethod" WHEN 'EXACT_BOTH' THEN 0 WHEN 'EMAIL_MATCH' THEN 1 ELSE 2 END,
        m."updatedAt" DESC NULLS LAST, m."parsedCandidateId", m.email, m.phone
`;

async function getTalentPoolStats(prisma) {
    return prisma.$transaction(async tx => {
        const [sources, parsed, jobs, current, preferred, employers, roles, parsedQuality] = await Promise.all([
            tx.$queryRawUnsafe(`SELECT n."sourceFileName", COUNT(*)::int AS count,
                COUNT(m."parsedCandidateId")::int AS "matchedCount", MAX(n."uploadedAt") AS "lastImportedAt"
                FROM resume_service.naukri_candidate_tracker n
                LEFT JOIN (${mappingSelection}) m ON m."naukriCandidateId" = n.id
                GROUP BY n."sourceFileName" ORDER BY count DESC, n."sourceFileName"`),
            tx.$queryRawUnsafe(`SELECT COUNT(*)::int AS count,
                COUNT(*) FILTER (WHERE NOT EXISTS (
                    SELECT 1 FROM resume_service.parsed_to_naukri_candidate_mapping m
                    JOIN resume_service.naukri_candidate_tracker n ON n.id = m."naukriCandidateId"
                    WHERE m."parsedCandidateId" = p.id
                ))::int AS "unmatchedCount" FROM resume_service."ParsedResumeCandidate" p`),
            tx.$queryRawUnsafe(`SELECT status, COUNT(*)::int AS count FROM resume_service."ResumeIngestionJob" GROUP BY status`),
            tx.$queryRawUnsafe(`SELECT "currentLocation" AS location, COUNT(*)::int AS count
                FROM resume_service.naukri_candidate_tracker WHERE NULLIF(TRIM("currentLocation"), '') IS NOT NULL
                GROUP BY "currentLocation" ORDER BY count DESC, location`),
            tx.$queryRawUnsafe(`SELECT "preferredLocation" FROM resume_service.naukri_candidate_tracker
                WHERE NULLIF(TRIM("preferredLocation"), '') IS NOT NULL`),
            tx.$queryRawUnsafe(`SELECT COALESCE(comp.name, n."currentEmployer") AS employer, COUNT(*)::int AS count
                FROM resume_service.naukri_candidate_tracker n
                LEFT JOIN public."CompanyMaster" comp ON comp.id = n."companyMasterId"::text
                WHERE NULLIF(TRIM(COALESCE(comp.name, n."currentEmployer")), '') IS NOT NULL
                  AND LOWER(TRIM(COALESCE(comp.name, n."currentEmployer"))) NOT IN (
                    '...', '-', '--', '---', 'n/a', 'na', 'none', 'null', 'undefined',
                    'confidential', 'career confidential', 'aerospace industry', 'automotive industry', 'it industry', 'other'
                  )
                GROUP BY COALESCE(comp.name, n."currentEmployer") ORDER BY count DESC, employer`),
            tx.$queryRawUnsafe(`SELECT r.name AS role, COUNT(*)::int AS count
                FROM resume_service."ParsedResumeCandidate" p
                JOIN resume_service."SemanticResumeRole" r ON r.id = p."roleId"
                GROUP BY r.name ORDER BY count DESC, role`),
            tx.$queryRawUnsafe(`SELECT
                COUNT(*) FILTER (WHERE NULLIF(TRIM(location), '') IS NOT NULL)::int AS "withLocation",
                COUNT(*) FILTER (WHERE NULLIF(TRIM(employer), '') IS NOT NULL)::int AS "withEmployer",
                COUNT(*) FILTER (WHERE metadata::jsonb->'resumeAsset'->>'type' = 'authenticated')::int AS "withBlob"
                FROM resume_service."ParsedResumeCandidate"`),
        ]);
        const totalCandidates = sources.reduce((sum, row) => sum + row.count, 0);
        const withResumeCount = sources.reduce((sum, row) => sum + row.matchedCount, 0);
        const directoryCandidateCount = parsed[0].count + totalCandidates - withResumeCount;
        const locations = new Map();
        for (const row of preferred) {
            const unique = new Set(row.preferredLocation.split(/[,/]/).map(value => value.trim().toLowerCase()).filter(Boolean));
            for (const location of unique) locations.set(location, (locations.get(location) || 0) + 1);
        }
        return {
            success: true, totalCandidates, directoryCandidateCount, withResumeCount,
            withoutResumeCount: totalCandidates - withResumeCount,
            resumeCoverageRate: totalCandidates ? Math.round(withResumeCount / totalCandidates * 100) : 0,
            sourceFiles: sources, sourceFileCount: sources.filter(row => row.sourceFileName?.trim()).length,
            parsedResumeCount: parsed[0].count, unmatchedParsedCount: parsed[0].unmatchedCount,
            ingestion: Object.fromEntries(jobs.map(row => [row.status, row.count])),
            topCurrentLocations: current, topEmployers: employers,
            topPreferredLocations: [...locations].sort((a, b) => b[1] - a[1]).map(([location, count]) => ({ location, count })),
            rolesBreakdown: roles, withLocationCount: parsedQuality[0].withLocation,
            withEmployerCount: parsedQuality[0].withEmployer, withBlobCount: parsedQuality[0].withBlob,
            updatedAt: new Date().toISOString(),
        };
    }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
}

module.exports = { getTalentPoolStats, mappingSelection };
