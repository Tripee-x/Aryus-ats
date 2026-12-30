const { createHash } = require('crypto');
const { taxonomy, nameKey, normalizeRole } = require('./taxonomy');
const { IngestionError } = require('./extraction');
const EMBEDDING_MODEL = 'text-embedding-3-small';
const hash = text => createHash('sha256').update(text).digest('hex');

function cosine(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length ||
        [...a, ...b].some(value => !Number.isFinite(value))) throw new IngestionError('INVALID_EMBEDDING', true);
    const magnitude = Math.hypot(...a) * Math.hypot(...b);
    if (!magnitude) throw new IngestionError('INVALID_EMBEDDING', true);
    return a.reduce((sum, value, i) => sum + value * b[i], 0) / magnitude;
}

function candidateText(data) {
    return [data.normalizedRole, data.currentOrPrimaryJobTitle, data.workSummary,
        ...data.primarySkills, ...data.technologies, ...data.domainKeywords].filter(Boolean).join('. ');
}

function rankRoles(data, vector, roles) {
    const evidence = ` ${[...data.primarySkills, ...data.technologies, ...data.domainKeywords].join(' ').toLowerCase()} `;
    return roles.map(role => {
        const similarity = cosine(vector, JSON.parse(role.embedding));
        const terms = JSON.parse(role.evidenceTerms);
        const matched = terms.filter(term => new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'i').test(evidence)).length;
        const skillMatch = terms.length ? matched / terms.length : 0;
        const agreement = nameKey(data.normalizedRole) === role.normalizedName ? 1 : 0;
        const score = 0.60 * Math.max(0, similarity) + 0.25 * skillMatch + 0.15 * agreement;
        return { role, similarity, skillMatch, agreement, score };
    }).sort((a, b) => b.score - a.score || b.similarity - a.similarity);
}

function createClassifier(prisma, embed, config) {
    async function embeddings(texts) {
        try {
            const vectors = await embed(texts, { timeout: 60000, maxRetries: 2 });
            if (vectors.length !== texts.length) throw new Error('Wrong vector count');
            vectors.forEach(vector => cosine(vector, vector));
            return vectors;
        } catch (error) {
            throw new IngestionError('EMBEDDING_FAILED', !error.status || error.status === 429 || error.status >= 500);
        }
    }

    async function seed() {
        if (!embed) return;
        const existing = await prisma.semanticResumeRole.findMany();
        const pending = taxonomy.filter(role => !existing.some(stored => stored.normalizedName === nameKey(role.name) &&
            stored.embeddingModel === EMBEDDING_MODEL && stored.contentHash === hash(role.description)));
        for (let start = 0; start < pending.length; start += 16) {
            const batch = pending.slice(start, start + 16);
            const vectors = await embeddings(batch.map(role => role.description));
            for (const [index, role] of batch.entries()) {
                const data = { name: role.name, normalizedName: nameKey(role.name), description: role.description,
                    source: 'PREDEFINED', evidenceTerms: JSON.stringify(role.terms), embedding: JSON.stringify(vectors[index]),
                    embeddingModel: EMBEDDING_MODEL, contentHash: hash(role.description) };
                await prisma.semanticResumeRole.upsert({ where: { normalizedName: data.normalizedName }, create: data, update: data });
            }
        }
    }

    // Without an embedding provider: reuse a role with the same normalized name, else record a discovered one
    // with no vector. Such roles are ignored by embedding ranking until they are re-embedded.
    async function classifyByName(data) {
        const name = normalizeRole(data.normalizedRole);
        const description = `${name}. Professional function: ${name}. Domain and technical skills: ${
            [...data.primarySkills, ...data.technologies, ...data.domainKeywords].join(', ')}.`;
        const role = await prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72849103)`;
            const exact = await tx.semanticResumeRole.findUnique({ where: { normalizedName: nameKey(name) } });
            if (exact) return exact;
            return tx.semanticResumeRole.create({ data: { name, normalizedName: nameKey(name), description,
                source: 'DISCOVERED', evidenceTerms: JSON.stringify([...new Set([...data.technologies, ...data.domainKeywords].map(s => s.toLowerCase()))]),
                embedding: '[]', embeddingModel: 'none', contentHash: hash(description) } });
        }, { timeout: 15000 });
        return { role, confidence: 0, topMatches: [], decision: role.source === 'DISCOVERED' && role.embeddingModel === 'none'
            ? 'DISCOVERED_WITHOUT_EMBEDDING' : 'NAME_MATCH' };
    }

    async function classify(data) {
        if (!embed) return classifyByName(data);
        const [vector] = await embeddings([candidateText(data)]);
        const roles = await prisma.semanticResumeRole.findMany({ where: { embeddingModel: EMBEDDING_MODEL } });
        const ranked = rankRoles(data, vector, roles);
        const topMatches = ranked.slice(0, 3).map(item => ({ role: item.role.name, similarity: item.similarity,
            score: item.score, skillMatch: item.skillMatch, agreement: item.agreement }));
        // Embeddings and evidence must agree. No single keyword can bypass the semantic floor.
        const best = ranked.find(item => item.similarity >= config.similarityThreshold &&
            item.score >= config.scoreThreshold && (item.agreement || item.skillMatch >= 0.5));
        if (best) return { role: best.role, confidence: best.score, topMatches, decision: 'MATCHED' };

        const name = normalizeRole(data.normalizedRole);
        // No candidate contacts, employer names or personal summary in shared role descriptions.
        const description = `${name}. Professional function: ${name}. Domain and technical skills: ${
            [...data.primarySkills, ...data.technologies, ...data.domainKeywords].join(', ')}.`;
        const [roleVector] = await embeddings([description]);
        // Serialize the final compare/create across workers, including semantically equivalent names.
        const role = await prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(72849103)`;
            const current = await tx.semanticResumeRole.findMany({ where: { embeddingModel: EMBEDDING_MODEL } });
            // Any model: a name-only role from classifyByName must be reused, not duplicated.
            const exact = await tx.semanticResumeRole.findUnique({ where: { normalizedName: nameKey(name) } });
            if (exact) return exact;
            const near = current.map(item => ({ role: item, similarity: cosine(roleVector, JSON.parse(item.embedding)) }))
                .sort((a, b) => b.similarity - a.similarity)[0];
            if (near && near.similarity >= config.dedupThreshold) return near.role;
            return tx.semanticResumeRole.create({ data: { name, normalizedName: nameKey(name), description,
                source: 'DISCOVERED', evidenceTerms: JSON.stringify([...new Set([...data.technologies, ...data.domainKeywords].map(s => s.toLowerCase()))]),
                embedding: JSON.stringify(roleVector), embeddingModel: EMBEDDING_MODEL, contentHash: hash(description) } });
        }, { timeout: 15000 });
        const existingMatch = ranked.find(item => item.role.id === role.id);
        return { role, confidence: existingMatch?.score ?? 0, topMatches,
            decision: role.source === 'DISCOVERED' ? 'DISCOVERED_OR_REUSED' : 'ROLE_DESCRIPTION_MATCH' };
    }
    return { seed, classify };
}
module.exports = { createClassifier, cosine, candidateText, rankRoles, EMBEDDING_MODEL };
