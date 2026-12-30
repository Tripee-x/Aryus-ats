// Hands-on experience per candidate and skill, from the resume_service project tables
// (resume-service/handsOnStore.js). Computed here rather than in the SQL views so it also
// works on databases without external_jobs.skills, which those views join.

const monthIndex = date => date.getUTCFullYear() * 12 + date.getUTCMonth();
const toDate = value => (value instanceof Date ? value : value ? new Date(value) : null);

/** Months a project covers: its dates when complete, else a duration the resume stated, else none. */
function projectMonths(project, now = new Date()) {
    const start = toDate(project.start_month);
    const end = project.is_current ? now : toDate(project.end_month);
    if (start && end) {
        // Same count as the candidate_skill_experience view: start month up to, not including, the end month; at least one.
        const from = monthIndex(start), last = Math.max(from, monthIndex(end) - 1);
        return { dated: Array.from({ length: last - from + 1 }, (_, i) => from + i), stated: 0 };
    }
    return { dated: [], stated: project.stated_duration_months || 0 };
}

/**
 * rows: one per (project, tool) with project dates. Returns Map candidateId ->
 * [{ skill, projects, months }], months counting overlapping projects once.
 */
function summarizeHandsOn(rows, normalize = value => String(value).toLowerCase().trim(), now = new Date()) {
    const byCandidate = new Map();
    for (const row of rows) {
        const key = normalize(row.skill_name);
        if (!key) continue;
        let skills = byCandidate.get(row.candidate_id);
        if (!skills) byCandidate.set(row.candidate_id, skills = new Map());
        let entry = skills.get(key);
        if (!entry) skills.set(key, entry = { skill: row.skill_name, key, projectIds: new Set(), months: new Set(), stated: 0 });
        if (entry.projectIds.has(row.project_id)) continue;
        entry.projectIds.add(row.project_id);
        const { dated, stated } = projectMonths(row, now);
        dated.forEach(month => entry.months.add(month));
        entry.stated += stated;
    }
    const result = new Map();
    for (const [candidateId, skills] of byCandidate) {
        result.set(candidateId, [...skills.values()].map(entry => ({ skill: entry.skill, key: entry.key,
            projects: entry.projectIds.size, months: entry.months.size + entry.stated }))
            .sort((a, b) => b.months - a.months || b.projects - a.projects || a.skill.localeCompare(b.skill)));
    }
    return result;
}

const PROJECT_TOOLS_SQL = `SELECT ps.candidate_id, ps.project_id, ps.skill_name,
        p.start_month, p.end_month, p.is_current, p.stated_duration_months
    FROM resume_service.candidate_project_skill ps
    JOIN resume_service.candidate_project p ON p.id = ps.project_id`;

/** Hands-on skills for the given candidates, or for everyone when ids is omitted. Empty when the tables do not exist. */
async function loadHandsOnSkills(db, { ids, normalize } = {}) {
    try {
        const rows = ids
            ? await db.$queryRawUnsafe(`${PROJECT_TOOLS_SQL} WHERE ps.candidate_id = ANY($1)`, ids)
            : await db.$queryRawUnsafe(PROJECT_TOOLS_SQL);
        return summarizeHandsOn(rows, normalize);
    } catch (error) {
        // 42P01: the hands-on tables are not on this database yet; rank on parsed skills alone.
        if (error.meta?.code === '42P01' || /does not exist/.test(error.message || '')) return new Map();
        throw error;
    }
}

module.exports = { loadHandsOnSkills, summarizeHandsOn, projectMonths };
