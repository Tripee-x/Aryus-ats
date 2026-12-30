const targetPrisma = require('../utils/resumePrismaClient');
const { resolveCanonicalCompany, cleanCompanyString } = require('../utils/companyNormalizer');
const { resolveCanonicalCity } = require('../utils/cityNormalizer');

/**
 * Opportunity Pool Service
 * Provides analytics, filters, and directory search for external Job Descriptions
 * in the external_jobs PostgreSQL schema.
 */

/**
 * Helper to safely serialize BigInts to string/number
 */
function serializeBigInts(obj) {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj === 'bigint') return Number(obj);
    if (Array.isArray(obj)) return obj.map(serializeBigInts);
    if (typeof obj === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            out[k] = serializeBigInts(v);
        }
        return out;
    }
    return obj;
}

/**
 * 1. Overview & Recruiting Intelligence Stats
 */
async function getOpportunityStats() {
    // Total jobs and active openings
    const [totalAgg] = await targetPrisma.$queryRawUnsafe(`
        SELECT 
            COUNT(*)::int as total_jobs,
            COUNT(*)::int as total_openings,
            COUNT(DISTINCT company)::int as total_companies
        FROM external_jobs.external_jobs
    `);

    // Top hiring companies
    const rawCompanies = await targetPrisma.$queryRawUnsafe(`
        SELECT company, COUNT(*)::int as count, AVG(company_rating)::numeric(3,1) as avg_rating
        FROM external_jobs.external_jobs
        WHERE company IS NOT NULL AND TRIM(company) != ''
        GROUP BY company
        ORDER BY count DESC
        LIMIT 50
    `);

    // Normalize companies to merge variants
    const companyMap = new Map();
    for (const r of rawCompanies) {
        const canonical = resolveCanonicalCompany(r.company);
        const name = canonical?.name || cleanCompanyString(r.company) || r.company.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!companyMap.has(key)) {
            companyMap.set(key, { company: name, count: 0, rating: r.avg_rating ? Number(r.avg_rating) : null });
        }
        const entry = companyMap.get(key);
        entry.count += r.count;
        if (!entry.rating && r.avg_rating) entry.rating = Number(r.avg_rating);
    }
    const topEmployers = [...companyMap.values()].sort((a, b) => b.count - a.count).slice(0, 10);

    // Top In-demand Skills
    const topSkills = await targetPrisma.$queryRawUnsafe(`
        SELECT s.skill_name, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.skill_ids) AS u(skill_id)
        JOIN external_jobs.skills s ON s.skill_id = u.skill_id
        GROUP BY s.skill_name
        ORDER BY count DESC
        LIMIT 15
    `);

    // Top Locations (Cities + Unmapped Locations normalized)
    const rawCities = await targetPrisma.$queryRawUnsafe(`
        SELECT c.city_name, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.city_ids) AS u(city_id)
        JOIN external_jobs.cities c ON c.city_id = u.city_id
        GROUP BY c.city_name
        ORDER BY count DESC
    `);

    const rawUnmapped = await targetPrisma.$queryRawUnsafe(`
        SELECT u.loc as loc_name, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.unmapped_locations) AS u(loc)
        WHERE u.loc IS NOT NULL AND TRIM(u.loc) != ''
        GROUP BY u.loc
    `);

    const cityMap = new Map();
    for (const r of rawCities) {
        const canonical = resolveCanonicalCity(r.city_name);
        const name = canonical?.name || r.city_name.trim();
        if (!name) continue;
        cityMap.set(name, (cityMap.get(name) || 0) + r.count);
    }
    for (const r of rawUnmapped) {
        const canonical = resolveCanonicalCity(r.loc_name);
        const name = canonical?.name || r.loc_name.trim();
        if (!name) continue;
        cityMap.set(name, (cityMap.get(name) || 0) + r.count);
    }
    const topLocations = [...cityMap.entries()]
        .map(([name, count]) => ({ location: name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 20);

    // Experience distribution
    const expDistribution = await targetPrisma.$queryRawUnsafe(`
        SELECT 
            CASE 
                WHEN experience_min <= 2 THEN '0-2 yrs (Entry)'
                WHEN experience_min <= 5 THEN '3-5 yrs (Mid)'
                WHEN experience_min <= 8 THEN '6-8 yrs (Senior)'
                ELSE '9+ yrs (Lead/Principal)'
            END as bracket,
            COUNT(*)::int as count
        FROM external_jobs.external_jobs
        WHERE experience_min IS NOT NULL
        GROUP BY 1
        ORDER BY MIN(experience_min)
    `);

    // Department breakdown
    const departmentBreakdown = await targetPrisma.$queryRawUnsafe(`
        SELECT d.name as department, COUNT(*)::int as count
        FROM external_jobs.external_jobs j
        JOIN external_jobs.departments d ON j.department_id = d.department_id
        GROUP BY d.name
        ORDER BY count DESC
        LIMIT 20
    `);

    return serializeBigInts({
        totalJobs: totalAgg?.total_jobs || 0,
        totalOpenings: totalAgg?.total_openings || 0,
        totalCompanies: companyMap.size || totalAgg?.total_companies || 0,
        totalLocations: cityMap.size || 0,
        topEmployers,
        topSkills,
        topLocations,
        expDistribution,
        departmentBreakdown,
        updatedAt: new Date().toISOString()
    });
}

/**
 * 2. Distinct Filter Facets
 */
async function getOpportunityFilters() {
    // Companies
    const rawCompanies = await targetPrisma.$queryRawUnsafe(`
        SELECT company, COUNT(*)::int as count
        FROM external_jobs.external_jobs
        WHERE company IS NOT NULL AND TRIM(company) != ''
        GROUP BY company
        ORDER BY count DESC
    `);
    const compMap = new Map();
    for (const r of rawCompanies) {
        const canonical = resolveCanonicalCompany(r.company);
        const name = canonical?.name || cleanCompanyString(r.company) || r.company.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!compMap.has(key)) {
            compMap.set(key, { value: name, count: 0 });
        }
        compMap.get(key).count += r.count;
    }
    const companies = [...compMap.values()].sort((a, b) => a.value.localeCompare(b.value));

    // Locations (Resolved Cities + Unmapped)
    const rawCities = await targetPrisma.$queryRawUnsafe(`
        SELECT c.city_name as name, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.city_ids) AS u(city_id)
        JOIN external_jobs.cities c ON c.city_id = u.city_id
        GROUP BY c.city_name
    `);
    const rawUnmapped = await targetPrisma.$queryRawUnsafe(`
        SELECT u.loc as name, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.unmapped_locations) AS u(loc)
        WHERE u.loc IS NOT NULL AND TRIM(u.loc) != ''
        GROUP BY u.loc
    `);
    const locMap = new Map();
    for (const r of [...rawCities, ...rawUnmapped]) {
        const canonical = resolveCanonicalCity(r.name);
        const name = canonical?.name || r.name.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!locMap.has(key)) {
            locMap.set(key, { value: name, count: 0 });
        }
        locMap.get(key).count += r.count;
    }
    const locations = [...locMap.values()].sort((a, b) => a.value.localeCompare(b.value));

    // Skills
    const rawSkills = await targetPrisma.$queryRawUnsafe(`
        SELECT s.skill_name as value, COUNT(*)::int as count
        FROM external_jobs.external_jobs j,
             UNNEST(j.skill_ids) AS u(skill_id)
        JOIN external_jobs.skills s ON s.skill_id = u.skill_id
        GROUP BY s.skill_name
        ORDER BY count DESC
        LIMIT 150
    `);

    // Departments
    const rawDepartments = await targetPrisma.$queryRawUnsafe(`
        SELECT d.name as value, COUNT(*)::int as count
        FROM external_jobs.external_jobs j
        JOIN external_jobs.departments d ON j.department_id = d.department_id
        GROUP BY d.name
        ORDER BY count DESC
    `);

    return serializeBigInts({
        facets: {
            company: companies,
            location: locations,
            skills: rawSkills,
            department: rawDepartments
        }
    });
}

/**
 * 3. Paginated, Filtered Directory
 */
async function getOpportunityDirectory(params = {}) {
    const page = Math.max(1, parseInt(params.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(params.limit, 10) || 15));
    const offset = (page - 1) * limit;

    const whereConditions = [];
    const queryParams = [];
    let paramIdx = 1;

    // Search keyword
    if (params.search && params.search.trim()) {
        const searchPattern = `%${params.search.trim()}%`;
        queryParams.push(searchPattern);
        whereConditions.push(`(
            j.title ILIKE $${paramIdx} 
            OR j.company ILIKE $${paramIdx} 
            OR j.description ILIKE $${paramIdx}
            OR EXISTS (
                SELECT 1 FROM external_jobs.skills s 
                WHERE s.skill_id = ANY(j.skill_ids) AND s.skill_name ILIKE $${paramIdx}
            )
        )`);
        paramIdx++;
    }

    // Company filter
    if (params.company && params.company.trim()) {
        const comp = params.company.trim();
        const canonical = resolveCanonicalCompany(comp);
        if (canonical && canonical.aliases && canonical.aliases.length > 0) {
            const aliasPatterns = canonical.aliases.map(a => `%${a}%`);
            queryParams.push(aliasPatterns);
            whereConditions.push(`(
                j.company ILIKE ANY($${paramIdx}::text[])
            )`);
            paramIdx++;
        } else {
            queryParams.push(`%${comp}%`);
            whereConditions.push(`j.company ILIKE $${paramIdx}`);
            paramIdx++;
        }
    }

    // Location filter
    if (params.location && params.location.trim()) {
        const loc = params.location.trim();
        const canonical = resolveCanonicalCity(loc);
        const searchLoc = canonical?.name || loc;
        queryParams.push(`%${searchLoc}%`);
        whereConditions.push(`(
            EXISTS (
                SELECT 1 FROM external_jobs.cities c 
                WHERE c.city_id = ANY(j.city_ids) AND c.city_name ILIKE $${paramIdx}
            )
            OR EXISTS (
                SELECT 1 FROM UNNEST(j.unmapped_locations) AS u(loc)
                WHERE u.loc ILIKE $${paramIdx}
            )
        )`);
        paramIdx++;
    }

    // Skills filter (multi-select: comma separated or array)
    if (params.skills) {
        const skillList = Array.isArray(params.skills) 
            ? params.skills.map(s => s.trim()).filter(Boolean)
            : params.skills.split(',').map(s => s.trim()).filter(Boolean);

        if (skillList.length > 0) {
            queryParams.push(skillList);
            whereConditions.push(`(
                EXISTS (
                    SELECT 1 FROM external_jobs.skills s 
                    WHERE s.skill_id = ANY(j.skill_ids) AND s.skill_name = ANY($${paramIdx}::text[])
                )
            )`);
            paramIdx++;
        }
    }

    // Department filter
    if (params.department && params.department.trim()) {
        queryParams.push(params.department.trim());
        whereConditions.push(`d.name = $${paramIdx}`);
        paramIdx++;
    }

    // Experience bracket
    if (params.experience && params.experience.trim()) {
        const exp = params.experience.trim();
        if (exp === '0-2') {
            whereConditions.push(`j.experience_min <= 2`);
        } else if (exp === '3-5') {
            whereConditions.push(`j.experience_min >= 3 AND j.experience_min <= 5`);
        } else if (exp === '6-8') {
            whereConditions.push(`j.experience_min >= 6 AND j.experience_min <= 8`);
        } else if (exp === '9+' || exp === '9') {
            whereConditions.push(`j.experience_min >= 9`);
        }
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // Count total matching
    const countSql = `
        SELECT COUNT(*)::int as count 
        FROM external_jobs.external_jobs j
        LEFT JOIN external_jobs.departments d ON j.department_id = d.department_id
        ${whereClause}
    `;
    const [{ count: total }] = await targetPrisma.$queryRawUnsafe(countSql, ...queryParams);

    // Sorting
    let orderBy = 'j.job_id DESC';
    if (params.sort === 'experience') {
        orderBy = 'j.experience_min DESC NULLS LAST, j.job_id DESC';
    } else if (params.sort === 'company') {
        orderBy = 'j.company ASC, j.job_id DESC';
    } else if (params.sort === 'title') {
        orderBy = 'j.title ASC, j.job_id DESC';
    } else if (params.sort === 'recent') {
        orderBy = 'COALESCE(j.posted_date, j.first_seen_date) DESC NULLS LAST, j.job_id DESC';
    }

    // Query jobs page
    const selectSql = `
        SELECT 
            j.job_id,
            j.title,
            j.company,
            j.experience_min,
            j.experience_max,
            j.salary_min,
            j.salary_max,
            j.openings,
            j.applicant_count,
            j.company_rating,
            j.company_reviews,
            j.company_badges,
            j.posted_raw,
            j.posted_date,
            j.first_seen_date,
            j.source,
            j.url,
            j.contract_type,
            j.role_family,
            j.seniority_level,
            j.description,
            d.name as department,
            rc.name as role_category,
            it.name as industry_type,
            COALESCE(
                (SELECT array_agg(c.city_name) FROM external_jobs.cities c WHERE c.city_id = ANY(j.city_ids)),
                '{}'
            ) as resolved_cities,
            j.unmapped_locations,
            COALESCE(
                (SELECT array_agg(s.skill_name) FROM external_jobs.skills s WHERE s.skill_id = ANY(j.skill_ids)),
                '{}'
            ) as resolved_skills,
            COALESCE(
                (SELECT array_agg(s.skill_name) FROM external_jobs.skills s WHERE s.skill_id = ANY(j.preferred_skill_ids)),
                '{}'
            ) as resolved_preferred_skills,
            COALESCE(
                (SELECT array_agg(ed.degree_name) FROM external_jobs.education_degrees ed WHERE ed.degree_id = ANY(j.accepted_degree_ids)),
                '{}'
            ) as accepted_degrees,
            COALESCE(
                (SELECT array_agg(es.specialization_name) FROM external_jobs.education_specializations es WHERE es.specialization_id = ANY(j.accepted_degree_specialization_ids)),
                '{}'
            ) as accepted_specializations
        FROM external_jobs.external_jobs j
        LEFT JOIN external_jobs.departments d ON j.department_id = d.department_id
        LEFT JOIN external_jobs.role_categories rc ON j.role_category_id = rc.role_category_id
        LEFT JOIN external_jobs.industry_types it ON j.industry_type_id = it.industry_type_id
        ${whereClause}
        ORDER BY ${orderBy}
        LIMIT $${paramIdx} OFFSET $${paramIdx + 1}
    `;

    queryParams.push(limit, offset);
    const rows = await targetPrisma.$queryRawUnsafe(selectSql, ...queryParams);

    // Format output jobs
    const jobs = rows.map(r => {
        // Canonical company
        const canonicalComp = resolveCanonicalCompany(r.company);
        const displayName = canonicalComp?.name || r.company;

        // Combined normalized locations
        const locSet = new Set();
        (r.resolved_cities || []).forEach(c => {
            const canonical = resolveCanonicalCity(c);
            locSet.add(canonical?.name || c);
        });
        (r.unmapped_locations || []).forEach(c => {
            const canonical = resolveCanonicalCity(c);
            locSet.add(canonical?.name || c);
        });
        const locations = [...locSet];

        return {
            id: Number(r.job_id),
            title: r.title,
            company: displayName,
            originalCompany: r.company,
            companyRating: r.company_rating ? Number(r.company_rating) : null,
            companyReviews: r.company_reviews || 0,
            companyBadges: r.company_badges || [],
            locations,
            department: r.department,
            roleCategory: r.role_category,
            industryType: r.industry_type,
            experienceMin: r.experience_min,
            experienceMax: r.experience_max,
            experienceStr: r.experience_min != null && r.experience_max != null
                ? `${r.experience_min}-${r.experience_max} yrs`
                : r.experience_min != null
                    ? `${r.experience_min}+ yrs`
                    : 'Not specified',
            salaryMin: r.salary_min ? Number(r.salary_min) : null,
            salaryMax: r.salary_max ? Number(r.salary_max) : null,
            openings: r.openings || 1,
            applicantCount: r.applicant_count || null,
            postedRaw: r.posted_raw || (r.first_seen_date ? new Date(r.first_seen_date).toLocaleDateString() : 'Recent'),
            source: r.source || 'Job Board',
            url: r.url,
            contractType: r.contract_type,
            seniorityLevel: r.seniority_level,
            description: r.description,
            skills: r.resolved_skills || [],
            preferredSkills: r.resolved_preferred_skills || [],
            degrees: r.accepted_degrees || [],
            specializations: r.accepted_specializations || []
        };
    });

    return serializeBigInts({
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
        jobs
    });
}

/**
 * 4. Full Job Description Detail by ID
 */
async function getOpportunityById(jobId) {
    const id = BigInt(jobId);
    const [job] = await targetPrisma.$queryRawUnsafe(`
        SELECT 
            j.*,
            d.name as department_name,
            rc.name as role_category_name,
            it.name as industry_type_name,
            COALESCE(
                (SELECT array_agg(c.city_name) FROM external_jobs.cities c WHERE c.city_id = ANY(j.city_ids)),
                '{}'
            ) as resolved_cities,
            COALESCE(
                (SELECT array_agg(s.skill_name) FROM external_jobs.skills s WHERE s.skill_id = ANY(j.skill_ids)),
                '{}'
            ) as resolved_skills,
            COALESCE(
                (SELECT array_agg(s.skill_name) FROM external_jobs.skills s WHERE s.skill_id = ANY(j.preferred_skill_ids)),
                '{}'
            ) as resolved_preferred_skills,
            COALESCE(
                (SELECT array_agg(ed.degree_name) FROM external_jobs.education_degrees ed WHERE ed.degree_id = ANY(j.accepted_degree_ids)),
                '{}'
            ) as accepted_degrees,
            COALESCE(
                (SELECT array_agg(es.specialization_name) FROM external_jobs.education_specializations es WHERE es.specialization_id = ANY(j.accepted_degree_specialization_ids)),
                '{}'
            ) as accepted_specializations
        FROM external_jobs.external_jobs j
        LEFT JOIN external_jobs.departments d ON j.department_id = d.department_id
        LEFT JOIN external_jobs.role_categories rc ON j.role_category_id = rc.role_category_id
        LEFT JOIN external_jobs.industry_types it ON j.industry_type_id = it.industry_type_id
        WHERE j.job_id = $1
        LIMIT 1
    `, id);

    if (!job) return null;

    // Canonical company
    const canonicalComp = resolveCanonicalCompany(job.company);

    // Combined normalized locations
    const locSet = new Set();
    (job.resolved_cities || []).forEach(c => {
        const canonical = resolveCanonicalCity(c);
        locSet.add(canonical?.name || c);
    });
    (job.unmapped_locations || []).forEach(c => {
        const canonical = resolveCanonicalCity(c);
        locSet.add(canonical?.name || c);
    });

    return serializeBigInts({
        id: Number(job.job_id),
        title: job.title,
        company: canonicalComp?.name || job.company,
        originalCompany: job.company,
        companyRating: job.company_rating ? Number(job.company_rating) : null,
        companyReviews: job.company_reviews || 0,
        companyBadges: job.company_badges || [],
        locations: [...locSet],
        department: job.department_name,
        roleCategory: job.role_category_name,
        industryType: job.industry_type_name,
        naukriRole: job.naukri_role,
        roleFamily: job.role_family,
        seniorityLevel: job.seniority_level,
        contractType: job.contract_type,
        isFullTime: job.is_full_time,
        workingType: job.working_type,
        experienceMin: job.experience_min,
        experienceMax: job.experience_max,
        experienceStr: job.experience_min != null && job.experience_max != null
            ? `${job.experience_min}-${job.experience_max} yrs`
            : job.experience_min != null
                ? `${job.experience_min}+ yrs`
                : 'Not specified',
        salaryMin: job.salary_min ? Number(job.salary_min) : null,
        salaryMax: job.salary_max ? Number(job.salary_max) : null,
        openings: job.openings || 1,
        applicantCount: job.applicant_count || null,
        postedRaw: job.posted_raw,
        postedDate: job.posted_date,
        firstSeenDate: job.first_seen_date,
        lastSeenDate: job.last_seen_date,
        source: job.source,
        url: job.url,
        description: job.description,
        skills: job.resolved_skills || [],
        preferredSkills: job.resolved_preferred_skills || [],
        certifications: job.certifications || [],
        degrees: job.accepted_degrees || [],
        specializations: job.accepted_specializations || []
    });
}

module.exports = {
    getOpportunityStats,
    getOpportunityFilters,
    getOpportunityDirectory,
    getOpportunityById,
};
