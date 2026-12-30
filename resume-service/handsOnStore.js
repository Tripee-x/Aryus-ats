const { randomUUID } = require('crypto');

// Embeddings are real[] because pgvector is not in this server's azure.extensions allow-list.
// Once it is: CREATE EXTENSION vector; ALTER TABLE ... ALTER COLUMN embedding TYPE vector(1536) USING embedding::vector;
// skill_id refers to external_jobs.skills, owned by the jobs pipeline, so it is not a foreign key:
// reloading that table must not be blocked by, or cascade into, candidate data.
const CANDIDATE = 'resume_service."ParsedResumeCandidate"(id) ON DELETE CASCADE';
const HANDS_ON_DDL = [
    `CREATE TABLE IF NOT EXISTS resume_service.candidate_hands_on (
        candidate_id text PRIMARY KEY REFERENCES ${CANDIDATE},
        extraction_version int NOT NULL, extraction_model text NOT NULL, source_sha256 text NOT NULL,
        dropped jsonb NOT NULL DEFAULT '{}'::jsonb,
        resume_embedding real[], embedding_model text, chunk_count int NOT NULL DEFAULT 0,
        extracted_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE TABLE IF NOT EXISTS resume_service.candidate_project (
        id text PRIMARY KEY, candidate_id text NOT NULL REFERENCES ${CANDIDATE}, position int NOT NULL,
        title text NOT NULL, context text NOT NULL, organization text, role text,
        period_text text, start_month date, end_month date, is_current boolean NOT NULL DEFAULT false,
        stated_duration_months int, dates_from text,
        hands_on_work jsonb NOT NULL, outcomes jsonb NOT NULL, embedding real[],
        UNIQUE (candidate_id, position))`,
    `CREATE TABLE IF NOT EXISTS resume_service.candidate_project_skill (
        project_id text NOT NULL REFERENCES resume_service.candidate_project(id) ON DELETE CASCADE,
        candidate_id text NOT NULL, position int NOT NULL, skill_name text NOT NULL,
        skill_id int, match_method text,
        PRIMARY KEY (project_id, skill_name))`,
    'CREATE INDEX IF NOT EXISTS candidate_project_skill_skill_idx ON resume_service.candidate_project_skill (skill_id)',
    'CREATE INDEX IF NOT EXISTS candidate_project_skill_candidate_idx ON resume_service.candidate_project_skill (candidate_id)',
    `CREATE TABLE IF NOT EXISTS resume_service.candidate_certification (
        id text PRIMARY KEY, candidate_id text NOT NULL REFERENCES ${CANDIDATE}, position int NOT NULL,
        name text NOT NULL, issuer text, year text,
        UNIQUE (candidate_id, position))`,
    `CREATE TABLE IF NOT EXISTS resume_service.resume_chunk (
        candidate_id text NOT NULL REFERENCES ${CANDIDATE}, chunk_index int NOT NULL,
        content text NOT NULL, embedding real[] NOT NULL,
        PRIMARY KEY (candidate_id, chunk_index))`,
    // One row per project: the "project table" with its skills and experience.
    `CREATE OR REPLACE VIEW resume_service.candidate_project_detail AS
        SELECT p.id AS project_id, p.candidate_id, c."candidateName" AS candidate_name, p.position, p.title, p.context,
            p.organization, p.role, p.period_text, p.start_month, p.end_month, p.is_current,
            CASE WHEN p.start_month IS NOT NULL AND (p.end_month IS NOT NULL OR p.is_current) THEN GREATEST(1,
                ((EXTRACT(YEAR FROM e.month) - EXTRACT(YEAR FROM p.start_month)) * 12
                    + EXTRACT(MONTH FROM e.month) - EXTRACT(MONTH FROM p.start_month))::int)
                ELSE p.stated_duration_months END AS duration_months,
            p.dates_from, p.hands_on_work, p.outcomes,
            COALESCE(s.skills, '[]'::jsonb) AS skills, COALESCE(s.skill_ids, '{}') AS skill_ids
        FROM resume_service.candidate_project p
        JOIN resume_service."ParsedResumeCandidate" c ON c.id = p.candidate_id
        CROSS JOIN LATERAL (SELECT COALESCE(p.end_month, date_trunc('month', now())::date) AS month) e
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('name', ps.skill_name, 'skillId', ps.skill_id, 'skill', sk.skill_name,
                    'match', ps.match_method) ORDER BY ps.position) AS skills,
                array_agg(DISTINCT ps.skill_id) FILTER (WHERE ps.skill_id IS NOT NULL) AS skill_ids
            FROM resume_service.candidate_project_skill ps
            LEFT JOIN external_jobs.skills sk ON sk.skill_id = ps.skill_id
            WHERE ps.project_id = p.id) s ON true`,
    // Hands-on months per candidate and skill. Overlapping projects count each month once;
    // projects with only a stated duration add it; projects with neither add nothing.
    `CREATE OR REPLACE VIEW resume_service.candidate_skill_experience AS
        WITH grouped AS (
            SELECT ps.candidate_id, ps.skill_id, COALESCE(MIN(sk.skill_name), MIN(ps.skill_name)) AS skill_name,
                array_agg(DISTINCT ps.skill_name) AS written_as, array_agg(DISTINCT ps.project_id) AS project_ids
            FROM resume_service.candidate_project_skill ps
            LEFT JOIN external_jobs.skills sk ON sk.skill_id = ps.skill_id
            GROUP BY ps.candidate_id, ps.skill_id, CASE WHEN ps.skill_id IS NULL THEN lower(ps.skill_name) END)
        SELECT g.candidate_id, g.skill_id, g.skill_name, g.written_as, cardinality(g.project_ids) AS projects,
            (COALESCE(dated.months, 0) + COALESCE(undated.months, 0))::int AS hands_on_months
        FROM grouped g
        LEFT JOIN LATERAL (
            SELECT COUNT(DISTINCT m) AS months FROM resume_service.candidate_project p,
                LATERAL (SELECT COALESCE(p.end_month, date_trunc('month', now())::date) AS last) e,
                generate_series(p.start_month, GREATEST(e.last - interval '1 month', p.start_month), interval '1 month') m
            WHERE p.id = ANY(g.project_ids) AND p.start_month IS NOT NULL AND (p.end_month IS NOT NULL OR p.is_current)) dated ON true
        LEFT JOIN LATERAL (
            SELECT SUM(p.stated_duration_months) AS months FROM resume_service.candidate_project p
            WHERE p.id = ANY(g.project_ids) AND NOT (p.start_month IS NOT NULL AND (p.end_month IS NOT NULL OR p.is_current))) undated ON true`,
];

async function ensureHandsOnTables(db) {
    for (const statement of HANDS_ON_DDL) await db.$executeRawUnsafe(statement);
}

const monthDate = month => (month ? `${month}-01` : null);

/**
 * Replace everything stored for one candidate in a single transaction, and only while the
 * stored resume is still the one that was read (sourceSha256). Returns false if it changed.
 */
async function saveHandsOn(db, { candidateId, sourceSha256, handsOn, embedding, matchSkill }) {
    const projects = handsOn.projects.map((project, position) => ({ ...project, id: randomUUID(), position,
        embedding: embedding.projectEmbeddings[position] }));
    const projectSkills = projects.flatMap(project => project.tools.map((name, position) => {
        const skill = matchSkill(name);
        return { project_id: project.id, candidate_id: candidateId, position, skill_name: name,
            skill_id: skill?.skillId ?? null, match_method: skill?.method ?? null };
    }));
    return db.$transaction(async tx => {
        const current = await tx.$queryRawUnsafe(`SELECT id FROM resume_service."ParsedResumeCandidate"
            WHERE id = $1 AND metadata::jsonb->'resumeAsset'->>'sha256' = $2 FOR UPDATE`, candidateId, sourceSha256);
        if (!current.length) return false;
        for (const table of ['candidate_project', 'candidate_certification', 'resume_chunk']) {
            await tx.$executeRawUnsafe(`DELETE FROM resume_service.${table} WHERE candidate_id = $1`, candidateId);
        }
        await tx.$executeRawUnsafe(`INSERT INTO resume_service.candidate_project (id, candidate_id, position, title, context,
                organization, role, period_text, start_month, end_month, is_current, stated_duration_months, dates_from,
                hands_on_work, outcomes, embedding)
            SELECT x.id, $2, x.position, x.title, x.context, x.organization, x.role, x.period, x.start_month, x.end_month,
                x.is_current, x.stated_duration_months, x.dates_from, x.hands_on_work, x.outcomes,
                ARRAY(SELECT jsonb_array_elements_text(x.embedding)::real)
            FROM jsonb_to_recordset($1::jsonb) AS x(id text, position int, title text, context text, organization text,
                role text, period text, start_month date, end_month date, is_current boolean, stated_duration_months int,
                dates_from text, hands_on_work jsonb, outcomes jsonb, embedding jsonb)`,
        JSON.stringify(projects.map(p => ({ id: p.id, position: p.position, title: p.title, context: p.context,
            organization: p.organization, role: p.role, period: p.period, start_month: monthDate(p.startMonth),
            end_month: monthDate(p.endMonth), is_current: p.isCurrent, stated_duration_months: p.statedDurationMonths,
            dates_from: p.datesFrom, hands_on_work: p.handsOnWork, outcomes: p.outcomes, embedding: p.embedding }))), candidateId);
        await tx.$executeRawUnsafe(`INSERT INTO resume_service.candidate_project_skill
                (project_id, candidate_id, position, skill_name, skill_id, match_method)
            SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(project_id text, candidate_id text, position int,
                skill_name text, skill_id int, match_method text)
            ON CONFLICT DO NOTHING`, JSON.stringify(projectSkills));
        await tx.$executeRawUnsafe(`INSERT INTO resume_service.candidate_certification (id, candidate_id, position, name, issuer, year)
            SELECT x.id, $2, x.position, x.name, x.issuer, x.year
            FROM jsonb_to_recordset($1::jsonb) AS x(id text, position int, name text, issuer text, year text)`,
        JSON.stringify(handsOn.certifications.map((cert, position) => ({ id: randomUUID(), position, ...cert }))), candidateId);
        await tx.$executeRawUnsafe(`INSERT INTO resume_service.resume_chunk (candidate_id, chunk_index, content, embedding)
            SELECT $2, x.chunk_index, x.content, ARRAY(SELECT jsonb_array_elements_text(x.embedding)::real)
            FROM jsonb_to_recordset($1::jsonb) AS x(chunk_index int, content text, embedding jsonb)`,
        JSON.stringify(embedding.chunks.map((chunk, index) => ({ chunk_index: index, ...chunk }))), candidateId);
        await tx.$executeRawUnsafe(`INSERT INTO resume_service.candidate_hands_on (candidate_id, extraction_version,
                extraction_model, source_sha256, dropped, resume_embedding, embedding_model, chunk_count, extracted_at)
            VALUES ($1, $2, $3, $4, $5::jsonb, ARRAY(SELECT jsonb_array_elements_text($6::jsonb)::real), $7, $8, $9::timestamptz)
            ON CONFLICT (candidate_id) DO UPDATE SET extraction_version = EXCLUDED.extraction_version,
                extraction_model = EXCLUDED.extraction_model, source_sha256 = EXCLUDED.source_sha256, dropped = EXCLUDED.dropped,
                resume_embedding = EXCLUDED.resume_embedding, embedding_model = EXCLUDED.embedding_model,
                chunk_count = EXCLUDED.chunk_count, extracted_at = EXCLUDED.extracted_at`,
        candidateId, handsOn.version, handsOn.model, sourceSha256, JSON.stringify(handsOn.dropped),
        JSON.stringify(embedding.resumeEmbedding || []), embedding.model, embedding.chunks.length, handsOn.extractedAt);
        // Results now live in these tables; drop the earlier copy kept in candidate metadata.
        await tx.$executeRawUnsafe(`UPDATE resume_service."ParsedResumeCandidate" SET metadata = (metadata::jsonb - 'handsOn')::text
            WHERE id = $1 AND metadata::jsonb ? 'handsOn'`, candidateId);
        return true;
    }, { timeout: 30000 });
}

module.exports = { ensureHandsOnTables, saveHandsOn, HANDS_ON_DDL };
