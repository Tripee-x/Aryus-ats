// One row per parsed candidate, plus Excel candidates without a parsed resume.
const directorySql = `
    SELECT p.id, p.id AS "resumeCandidateId", 'resume' AS origin, COALESCE(p."candidateName", n."candidateName", 'Unnamed candidate') AS name,
        p.email, p."phoneNumber" AS phone, r.name AS role,
        COALESCE(NULLIF(p.metadata::jsonb->>'originalJobTitle', ''), n.designation) AS designation,
        p.metadata::jsonb->>'yearsOfExperience' AS experience,
        COALESCE(city_p.name, city_n.name, p.location, n."currentLocation", p.metadata::jsonb->>'location') AS location,
        COALESCE(p."cityId", n."cityId", city_p.id, city_n.id) AS "cityId",
        COALESCE(comp_p.name, comp_n.name, p.employer, n."currentEmployer", p.metadata::jsonb->>'currentEmployer', p.metadata::jsonb->>'company') AS employer,
        COALESCE(p."companyMasterId"::text, n."companyMasterId"::text, comp_p.id, comp_n.id) AS "companyMasterId",
        n."preferredLocation", n."annualSalary", n."workExp",
        p."workSummary" AS summary, p.metadata::jsonb->'primarySkills' AS skills,
        p.metadata::jsonb->'technologies' AS technologies,
        COALESCE(p.metadata::jsonb->'domainKeywords', '[]'::jsonb) AS "domainKeywords",
        n."resumeTitle" AS "resumeTitle",
        n."ugCourse" AS "ugCourse",
        p."fileName" AS "resumeFile", (p.metadata::jsonb->'resumeAsset'->>'type' = 'authenticated') IS TRUE AS "resumeAvailable",
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('hash', key, 'extension', value->>'extension')), '[]'::jsonb)
            FROM jsonb_each(COALESCE(p.metadata::jsonb->'resumeAttachments', '{}'::jsonb))) AS "resumeVersions",
        n."sourceFileName" AS "excelFile", m."matchMethod",
        CASE WHEN n.id IS NULL THEN 'resume_only' ELSE 'mapped' END AS status, p."createdAt"
    FROM resume_service."ParsedResumeCandidate" p
    LEFT JOIN resume_service."SemanticResumeRole" r ON r.id = p."roleId"
    LEFT JOIN public."City" city_p ON city_p.id = p."cityId"
    LEFT JOIN public."CompanyMaster" comp_p ON comp_p.id = p."companyMasterId"::text
    LEFT JOIN LATERAL (
        SELECT map."naukriCandidateId", map."matchMethod" FROM resume_service.parsed_to_naukri_candidate_mapping map
        JOIN resume_service.naukri_candidate_tracker valid ON valid.id = map."naukriCandidateId"
        WHERE map."parsedCandidateId" = p.id
        ORDER BY CASE map."matchMethod" WHEN 'EXACT_BOTH' THEN 0 WHEN 'EMAIL_MATCH' THEN 1 ELSE 2 END,
            map."updatedAt" DESC NULLS LAST, map."naukriCandidateId" LIMIT 1
    ) m ON true
    LEFT JOIN resume_service.naukri_candidate_tracker n ON n.id = m."naukriCandidateId"
    LEFT JOIN public."City" city_n ON city_n.id = n."cityId"
    LEFT JOIN public."CompanyMaster" comp_n ON comp_n.id = n."companyMasterId"::text
    WHERE COALESCE(p."candidateName", n."candidateName") IS NOT NULL
      AND TRIM(COALESCE(p."candidateName", n."candidateName")) != ''
      AND LOWER(TRIM(COALESCE(p."candidateName", n."candidateName"))) NOT IN ('unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none')
    UNION ALL
    SELECT n.id, NULL::text, 'excel', COALESCE(n."candidateName", 'Unnamed candidate'), n.email, n."contactNo",
        NULL, n.designation, NULL, COALESCE(city_n2.name, n."currentLocation") AS location, n."cityId",
        COALESCE(comp_n2.name, n."currentEmployer") AS employer,
        COALESCE(n."companyMasterId"::text, comp_n2.id) AS "companyMasterId",
        n."preferredLocation", n."annualSalary", n."workExp",
        n."resumeTitle", '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, n."resumeTitle", n."ugCourse", NULL, false, '[]'::jsonb, n."sourceFileName", NULL, 'excel_only', n."createdAt"
    FROM resume_service.naukri_candidate_tracker n
    LEFT JOIN public."City" city_n2 ON city_n2.id = n."cityId"
    LEFT JOIN public."CompanyMaster" comp_n2 ON comp_n2.id = n."companyMasterId"::text
    WHERE NOT EXISTS (SELECT 1 FROM resume_service.parsed_to_naukri_candidate_mapping m
        JOIN resume_service."ParsedResumeCandidate" p ON p.id = m."parsedCandidateId" WHERE m."naukriCandidateId" = n.id)
      AND n."candidateName" IS NOT NULL
      AND TRIM(n."candidateName") != ''
      AND LOWER(TRIM(n."candidateName")) NOT IN ('unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none')
`;

function extractSearchTokens(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
        const out = [];
        for (const item of raw) {
            out.push(...extractSearchTokens(item));
        }
        return [...new Set(out)];
    }
    if (typeof raw !== 'string') return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];

    const tokens = [];
    const regex = /"([^"]+)"|'([^']+)'|([^\s,]+)/g;
    let match;
    while ((match = regex.exec(trimmed)) !== null) {
        const token = match[1] || match[2] || match[3];
        if (token && token.trim() && !['AND', 'OR', '&&', '||'].includes(token.trim().toUpperCase())) {
            tokens.push(token.trim());
        }
    }
    return [...new Set(tokens)];
}

async function getRecruiterDirectory(db, query = {}) {
    const params = [], conditions = [];
    for (const key of ['role', 'designation', 'status']) {
        if (query[key]) { params.push(String(query[key])); conditions.push(`d.${key} = $${params.length}`); }
    }
    if (query.location) {
        params.push(String(query.location).trim());
        const pLoc = `$${params.length}`;
        conditions.push(`(
            d.location = ${pLoc} 
            OR LOWER(TRIM(d.location)) = LOWER(TRIM(${pLoc}))
            OR d."cityId"::text = ${pLoc}
        )`);
    }
    if (query.cityId) {
        params.push(String(query.cityId));
        conditions.push(`d."cityId"::text = $${params.length}`);
    }
    if (query.company) {
        params.push(String(query.company).trim());
        const pComp = `$${params.length}`;
        conditions.push(`(
            d.employer = ${pComp} 
            OR LOWER(TRIM(d.employer)) = LOWER(TRIM(${pComp}))
            OR d."companyMasterId"::text = ${pComp}
            OR EXISTS (
                SELECT 1 FROM public."CompanyMaster" cm
                WHERE cm.id = d."companyMasterId"::text
                  AND (cm.name = ${pComp} OR LOWER(TRIM(cm.name)) = LOWER(TRIM(${pComp})) OR cm.aliases ILIKE '%' || ${pComp} || '%')
            )
        )`);
    }
    if (query.companyMasterId) {
        params.push(String(query.companyMasterId));
        conditions.push(`d."companyMasterId"::text = $${params.length}`);
    }

    // Multi-select skills filter
    let skillsList = [];
    if (Array.isArray(query.skills)) {
        skillsList = query.skills.map(s => String(s).trim()).filter(Boolean);
    } else if (typeof query.skills === 'string' && query.skills.trim()) {
        skillsList = query.skills.split(',').map(s => s.trim()).filter(Boolean);
    }
    if (skillsList.length > 0) {
        const skillConditions = [];
        for (const skill of skillsList) {
            params.push(skill.toLowerCase());
            params.push(`%${skill}%`);
            const pExact = `$${params.length - 1}`;
            const pLike = `$${params.length}`;
            skillConditions.push(`(
                EXISTS (
                    SELECT 1 FROM jsonb_array_elements_text(COALESCE(NULLIF(d.skills, 'null'::jsonb), '[]'::jsonb)) sk
                    WHERE LOWER(TRIM(sk)) = ${pExact} OR sk ILIKE ${pLike}
                )
                OR EXISTS (
                    SELECT 1 FROM jsonb_array_elements_text(COALESCE(NULLIF(d.technologies, 'null'::jsonb), '[]'::jsonb)) tc
                    WHERE LOWER(TRIM(tc)) = ${pExact} OR tc ILIKE ${pLike}
                )
                OR d.summary ILIKE ${pLike}
            )`);
        }
        conditions.push(`(${skillConditions.join(' OR ')})`);
    }

    if (query.sourceFile) { params.push(String(query.sourceFile)); conditions.push(`d."excelFile" = $${params.length}`); }

    // Multi-keyword search with configurable AND / OR matching mode
    let searchMode = (query.searchMode || 'AND').toString().trim().toUpperCase();
    if (searchMode !== 'OR') searchMode = 'AND';

    // Auto-detect OR if user typed 'OR' between keywords and no explicit searchMode was passed
    if (!query.searchMode && typeof query.search === 'string' && /\s+OR\s+/i.test(query.search)) {
        searchMode = 'OR';
    }

    const rawTokens = [];
    if (query.searchTerms) {
        rawTokens.push(...extractSearchTokens(query.searchTerms));
    }
    if (query.search) {
        rawTokens.push(...extractSearchTokens(query.search));
    }

    const cleanSearchTerms = [...new Set(rawTokens.filter(t => t && t.length > 0))];

    if (cleanSearchTerms.length > 0) {
        const searchConds = [];
        for (const term of cleanSearchTerms) {
            params.push(`%${term}%`);
            const p = `$${params.length}`;
            searchConds.push(`concat_ws(' ', d.name, d.email, d.phone, d.role, d.designation, d.employer, d.location, d."preferredLocation", d.summary, d."resumeTitle", d."ugCourse", d."resumeFile", d."excelFile", d.skills::text, d.technologies::text, d."domainKeywords"::text, d."workExp", d.experience) ILIKE ${p}`);
        }
        const joinOp = searchMode === 'OR' ? ' OR ' : ' AND ';
        conditions.push(`(${searchConds.join(joinOp)})`);
    }
    const years = `COALESCE(CASE WHEN d.experience ~ '^[0-9]+([.][0-9]+)?$' THEN d.experience::numeric END,
        substring(d."workExp" FROM '([0-9]+)')::numeric)`;
    const ranges = { '0-3': `${years} < 4`, '4-7': `${years} >= 4 AND ${years} < 8`, '8-12': `${years} >= 8 AND ${years} < 13`, '13+': `${years} >= 13` };
    if (ranges[query.experience]) conditions.push(`(${ranges[query.experience]})`);
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 15));
    const order = { name: 'd.name ASC', experience: `${years} DESC NULLS LAST`, recent: 'd."createdAt" DESC' }[query.sort] || 'd."createdAt" DESC';
    return db.$transaction(async tx => {
        const [{ total }] = await tx.$queryRawUnsafe(`WITH directory AS (${directorySql}) SELECT COUNT(*)::int AS total FROM directory d ${where}`, ...params);
        const candidates = await tx.$queryRawUnsafe(`WITH directory AS (${directorySql}) SELECT d.* FROM directory d ${where}
            ORDER BY ${order}, d.origin, d.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, ...params, limit, (page - 1) * limit);
        return { success: true, candidates, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
}

async function getRecruiterFacets(db) {
    const years = `COALESCE(CASE WHEN d.experience ~ '^[0-9]+([.][0-9]+)?$' THEN d.experience::numeric END,
        substring(d."workExp" FROM '([0-9]+)')::numeric)`;
    const rows = await db.$queryRawUnsafe(`WITH directory AS (${directorySql})
        SELECT 'role' AS kind, TRIM(d.role) AS value, COUNT(*)::int AS count 
        FROM directory d 
        WHERE NULLIF(TRIM(d.role), '') IS NOT NULL AND TRIM(d.role) NOT IN ('...', '-', 'N/A', 'na', 'none') 
        GROUP BY TRIM(d.role)
        UNION ALL 
        SELECT 'designation', TRIM(d.designation), COUNT(*)::int 
        FROM directory d 
        WHERE NULLIF(TRIM(d.designation), '') IS NOT NULL AND TRIM(d.designation) NOT IN ('...', '-', 'N/A', 'na', 'none') 
        GROUP BY TRIM(d.designation)
        UNION ALL 
        SELECT 'company', COALESCE(comp.name, TRIM(d.employer)) AS value, COUNT(*)::int 
        FROM directory d 
        LEFT JOIN public."CompanyMaster" comp ON comp.id = d."companyMasterId"::text
        WHERE NULLIF(TRIM(COALESCE(comp.name, d.employer)), '') IS NOT NULL 
          AND LOWER(TRIM(COALESCE(comp.name, d.employer))) NOT IN (
            '...', '-', '--', '---', 'n/a', 'na', 'none', 'null', 'undefined',
            'confidential', 'career confidential', 'aerospace industry', 'automotive industry', 'it industry', 'other'
          ) 
        GROUP BY COALESCE(comp.name, TRIM(d.employer))
        UNION ALL 
        SELECT 'location', MIN(TRIM(d.location)) AS value, COUNT(*)::int 
        FROM directory d 
        WHERE NULLIF(TRIM(d.location), '') IS NOT NULL AND TRIM(d.location) NOT IN ('...', '-', 'N/A', 'na', 'none') 
        GROUP BY LOWER(TRIM(d.location))
        UNION ALL 
        SELECT 'experience',
            CASE
                WHEN ${years} < 4 THEN '0-3 years'
                WHEN ${years} < 8 THEN '4-7 years'
                WHEN ${years} < 13 THEN '8-12 years'
                WHEN ${years} >= 13 THEN '13+ years'
                ELSE 'Not specified'
            END AS value, COUNT(*)::int AS count FROM directory d GROUP BY 2
        UNION ALL 
        SELECT 'status', d.status, COUNT(*)::int FROM directory d GROUP BY d.status
        UNION ALL
        SELECT 'skills', s.skill_elem, COUNT(DISTINCT d.id)::int
        FROM directory d,
             LATERAL (
                 SELECT DISTINCT TRIM(elem) AS skill_elem
                 FROM jsonb_array_elements_text(
                     COALESCE(NULLIF(d.skills, 'null'::jsonb), '[]'::jsonb) ||
                     COALESCE(NULLIF(d.technologies, 'null'::jsonb), '[]'::jsonb)
                 ) AS elem
                 WHERE NULLIF(TRIM(elem), '') IS NOT NULL
                   AND length(TRIM(elem)) >= 2
                   AND LOWER(TRIM(elem)) NOT IN ('n/a', 'na', 'none', 'null', '...', '-', 'other', 'etc')
             ) s
        GROUP BY s.skill_elem
        HAVING COUNT(DISTINCT d.id) >= 2
    `);

    const facets = rows.reduce((result, row) => {
        (result[row.kind] ||= []).push(row);
        return result;
    }, {});

    // Sort company, location, role, designation alphabetically and deduplicate case variations
    for (const kind of ['role', 'designation', 'company', 'location']) {
        if (facets[kind]) {
            const uniqueMap = new Map();
            for (const item of facets[kind]) {
                const key = (item.value || '').trim().toLowerCase();
                if (!uniqueMap.has(key)) {
                    uniqueMap.set(key, { ...item });
                } else {
                    uniqueMap.get(key).count += item.count;
                }
            }
            facets[kind] = [...uniqueMap.values()].sort((a, b) => 
                (a.value || '').localeCompare(b.value || '', undefined, { sensitivity: 'base' })
            );
        }
    }

    // Deduplicate and sort skills by count descending
    if (facets.skills) {
        const ACRONYM_MAP = {
            'catia': 'CATIA',
            'enovia': 'ENOVIA',
            '3dexperience': '3DEXPERIENCE',
            'delmia': 'DELMIA',
            'simulia': 'SIMULIA',
            'solidworks': 'SolidWorks',
            'autocad': 'AutoCAD',
            'cad': 'CAD',
            'cam': 'CAM',
            'cae': 'CAE',
            'plm': 'PLM',
            'bom': 'BOM',
            'dfmea': 'DFMEA',
            'gd&t': 'GD&T',
            'gdt': 'GD&T',
            'api': 'API',
            'aws': 'AWS',
            'jira': 'JIRA',
            'sap': 'SAP',
            'python': 'Python',
            'creo': 'CREO',
            'teamcenter': 'Teamcenter',
            'mql': 'MQL',
            'tcl': 'TCL',
            'jpo': 'JPO',
            '3dx': '3DX',
            'ansys': 'ANSYS',
            'matlab': 'MATLAB',
            'devops': 'DevOps',
            'ci/cd': 'CI/CD'
        };

        const formatSkillName = (str) => {
            if (!str) return '';
            return str.split(/\s+/).map(w => {
                const lower = w.toLowerCase();
                if (ACRONYM_MAP[lower]) return ACRONYM_MAP[lower];
                return w.charAt(0).toUpperCase() + w.slice(1);
            }).join(' ');
        };

        const skillMap = new Map();
        for (const item of facets.skills) {
            const key = (item.value || '').trim().toLowerCase();
            if (!skillMap.has(key)) {
                skillMap.set(key, { ...item, value: formatSkillName(item.value) });
            } else {
                const cur = skillMap.get(key);
                cur.count += item.count;
            }
        }
        facets.skills = [...skillMap.values()]
            .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
            .slice(0, 150);
    }

    return { success: true, facets };
}

// The whole directory, unpaged, for ranking in memory (poolSearch.js). Same rows and
// the same exclusions as the paged view, so a search never finds someone the
// directory would hide.
async function loadDirectory(db) {
    return db.$queryRawUnsafe(`WITH directory AS (${directorySql}) SELECT d.* FROM directory d`);
}

module.exports = { getRecruiterDirectory, getRecruiterFacets, loadDirectory };
