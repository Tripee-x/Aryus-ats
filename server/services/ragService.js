const OpenAI = require('openai');


// Built on first use, not at require time: the OpenAI constructor throws when
// OPENAI_API_KEY is unset, and this module is loaded by two controllers that
// every test of theirs has to require — a missing key must fail the embedding
// call, not the import.
let client = null;
const getClient = () => {
    if (!client) client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    return client;
};

const prisma = require('../utils/prismaClient');
const { aiGate } = require('./demo/aiGate');

const PLAIN_CONTEXT_CHARS = 2500;

const splitText = (text, chunkSize = 500, chunkOverlap = 100) => {
    const chunks = [];
    const normalized = text.replace(/\r\n/g, '\n');
    const paragraphs = normalized.split('\n\n').filter(p => p.trim());

    console.log(`[RAG] SplitText: Input length ${text.length} chars. Found ${paragraphs.length} paragraphs.`);

    for (const para of paragraphs) {
        if (para.length <= chunkSize) {
            chunks.push(para);
        } else {
            let start = 0;
            while (start < para.length) {
                const end = Math.min(start + chunkSize, para.length);
                chunks.push(para.slice(start, end));
                start += (chunkSize - chunkOverlap);
            }
        }
    }
    console.log(`[RAG] SplitText: Generated ${chunks.length} chunks.`);
    if (chunks.length > 0) {
        console.log(`[RAG] Sample Chunk [0]: "${chunks[0].substring(0, 50)}..."`);
    }
    return chunks;
};

const getEmbeddings = async (texts) => {
    try {
        // Nothing logs embedding spend, so the demo keeps the reservation as its record.
        const response = await aiGate.run({ provider: 'openai', model: 'text-embedding-3-small', usd: 0.001, keep: true }, () => getClient().embeddings.create({
            model: "text-embedding-3-small",
            input: texts,
        }));
        return response.data.map(d => d.embedding);
    } catch (error) {
        console.error("[RAG] Embedding Error:", error.message);
        throw error;
    }
};

const cosineSimilarity = (vecA, vecB) => {
    const dotProduct = vecA.reduce((sum, a, i) => sum + a * vecB[i], 0);
    const magA = Math.sqrt(vecA.reduce((sum, a) => sum + a * a, 0));
    const magB = Math.sqrt(vecB.reduce((sum, b) => sum + b * b, 0));
    return dotProduct / (magA * magB);
};

const getOrCreateVectorStore = async (interviewId, resumeText) => {
    try {
        const existingChunks = await prisma.vectorChunk.findMany({
            where: { interviewId: String(interviewId) },
            orderBy: { chunkIndex: 'asc' },
        });

        if (existingChunks && existingChunks.length > 0) {
            console.log(`[RAG] Found ${existingChunks.length} existing chunks for Interview ${interviewId} in PostgreSQL.`);
            return existingChunks.map(c => ({
                ...c,
                embedding: JSON.parse(c.embedding),
                index: c.chunkIndex,
            }));
        }
    } catch (err) {
        console.error("[RAG] Error checking PostgreSQL for Vector Store:", err);
    }

    console.log(`[RAG] Initializing Custom Vector Store for Interview ${interviewId}...`);

    try {
        const chunks = splitText(resumeText);
        if (chunks.length === 0) return [];

        const embeddings = await getEmbeddings(chunks);

        const store = chunks.map((text, i) => ({
            interviewId: String(interviewId),
            text,
            embedding: JSON.stringify(embeddings[i]),
            chunkIndex: i,
        }));

        await prisma.vectorChunk.createMany({ data: store });
        console.log(`[RAG] Saved ${store.length} chunks to PostgreSQL for Interview ${interviewId}.`);

        return store.map((c, i) => ({ ...c, embedding: embeddings[i], index: c.chunkIndex }));
    } catch (error) {
        console.error("[RAG] Failed to init store:", error);
        return [];
    }
};

const retrieveContextForStage = async (interviewId, resumeText, stage, sliceIndex = 0, totalSlices = 3) => {
    try {
        const store = await getOrCreateVectorStore(interviewId, resumeText);
        // Without embeddings (no OpenAI key) the interviewer still gets the start of the resume.
        if (store.length === 0) return String(resumeText || '').slice(0, PLAIN_CONTEXT_CHARS);

        let queryText = "";
        let limit = 3;
        let useSlicing = false;

        switch (stage) {
            case 'technical':
                queryText = "Technical skills, programming languages, frameworks, tools, database, cloud technologies";
                limit = 5;
                break;
            case 'projects':
                queryText = "Projects worked on, work experience, job history, case studies, achievements, contributions";
                limit = 20;
                useSlicing = true;
                break;
            default:
                queryText = "Summary, overview, introduction";
        }

        console.log(`[RAG] Retrieving for stage: ${stage}, Query: "${queryText}"`);

        const [queryEmbedding] = await getEmbeddings([queryText]);

        const scored = store.map(item => ({
            ...item,
            score: cosineSimilarity(queryEmbedding, Array.isArray(item.embedding) ? item.embedding : JSON.parse(item.embedding)),
        }));

        scored.sort((a, b) => b.score - a.score);

        console.log(`[RAG] Top 3 Scored Chunks for "${stage}":`);
        scored.slice(0, 3).forEach((chunk, i) => {
            console.log(`\n   --- Chunk #${i + 1} (Score: ${chunk.score.toFixed(4)}) ---\n${chunk.text}\n   ------------------------------------------`);
        });

        const relevantChunks = scored.slice(0, limit);
        relevantChunks.sort((a, b) => (a.index ?? a.chunkIndex) - (b.index ?? b.chunkIndex));

        let finalChunks = [];

        if (useSlicing && relevantChunks.length > 0) {
            const total = relevantChunks.length;
            const size = Math.ceil(total / (totalSlices || 3));
            const start = sliceIndex * size;
            const end = Math.min(start + size, total);
            finalChunks = relevantChunks.slice(start, end);
            console.log(`[RAG] Project Slice ${sliceIndex}/${totalSlices}: Chunks ${start}-${end} of ${total}`);
        } else {
            finalChunks = relevantChunks.slice(0, 5);
        }

        const context = finalChunks.map(c => c.text).join("\n\n");
        console.log(`[RAG] Retrieved ${finalChunks.length} chunks. Context Length: ${context.length} chars.`);
        return context;
    } catch (error) {
        console.error("[RAG] Retrieval failed:", error.message);
        return "";
    }
};

module.exports = {
    retrieveContextForStage,
    getOrCreateVectorStore
};
