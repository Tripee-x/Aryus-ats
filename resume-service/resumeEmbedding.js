const EMBEDDING_MODEL = 'text-embedding-3-small';
const CHUNK_CHARS = 1500;
const OVERLAP_CHARS = 200;

// Contacts are identity, not professional content: they are removed before text is embedded or stored.
function redactContacts(text) {
    return String(text)
        .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi, '[email]')
        .replace(/(?<![\w+])\+?\d[\d ().-]{6,}\d(?!\w)/g, match => {
            const digits = match.replace(/\D/g, '');
            // Date ranges ("2019 - 2021") and short numbers are content, not phone numbers.
            return digits.length >= 10 && digits.length <= 15 && !/^\d{4}\s*[-.]\s*\d{4}$/.test(match) ? '[phone]' : match;
        })
        .replace(/\b(?:https?:\/\/)?(?:www\.)?linkedin\.com\/\S+/gi, '[profile]');
}

/** Paragraph-packed chunks of about CHUNK_CHARS, each starting with the tail of the previous one. */
function chunkText(text, size = CHUNK_CHARS, overlap = OVERLAP_CHARS) {
    const pieces = [];
    for (const paragraph of String(text).split(/\n\s*\n/).map(part => part.trim()).filter(Boolean)) {
        // A paragraph longer than a chunk is cut at line, then sentence, then hard boundaries.
        if (paragraph.length <= size) { pieces.push(paragraph); continue; }
        let rest = paragraph;
        while (rest.length > size) {
            const window = rest.slice(0, size);
            const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('. ') + 1);
            const at = cut > size / 2 ? cut : size;
            pieces.push(rest.slice(0, at).trim());
            rest = rest.slice(at).trim();
        }
        if (rest) pieces.push(rest);
    }
    const chunks = [];
    let current = '';
    for (const piece of pieces) {
        if (current && current.length + piece.length + 2 > size) {
            chunks.push(current);
            // slice(-0) would be the whole chunk, so no overlap must mean no tail.
            const tail = overlap > 0 ? current.slice(-overlap) : '';
            const carried = tail.slice(tail.indexOf(' ') + 1);
            current = carried ? `${carried}\n\n${piece}` : piece;
        } else current = current ? `${current}\n\n${piece}` : piece;
    }
    if (current) chunks.push(current);
    return chunks;
}

function projectText(project) {
    return [project.title, [project.role, project.organization].filter(Boolean).join(' at '),
        ...project.handsOnWork, project.outcomes.length ? `Outcomes: ${project.outcomes.join('; ')}` : '',
        project.tools.length ? `Tools: ${project.tools.join(', ')}` : ''].filter(Boolean).join('\n');
}

function meanVector(vectors) {
    if (!vectors.length) return null;
    const sum = new Array(vectors[0].length).fill(0);
    for (const vector of vectors) vector.forEach((value, i) => { sum[i] += value; });
    const norm = Math.hypot(...sum) || 1;
    return sum.map(value => value / norm);
}

/**
 * Embeds a resume's chunks and its projects in one request. The resume-level vector is the
 * normalized mean of its chunks, so it costs nothing extra and stays consistent with them.
 */
async function embedResume({ text, projects, getEmbeddings }) {
    // No embedding provider: store none. embedding_model stays null so a later run can find and embed these.
    if (!getEmbeddings) return { model: null, chunks: [], projectEmbeddings: [], resumeEmbedding: null };
    const chunks = chunkText(redactContacts(text));
    const projectInputs = projects.map(projectText);
    const vectors = await getEmbeddings([...chunks, ...projectInputs], { timeout: 60000, maxRetries: 2 });
    if (vectors.length !== chunks.length + projectInputs.length) throw new Error('EMBEDDING_COUNT_MISMATCH');
    const chunkVectors = vectors.slice(0, chunks.length);
    return {
        model: EMBEDDING_MODEL,
        chunks: chunks.map((content, index) => ({ content, embedding: chunkVectors[index] })),
        projectEmbeddings: vectors.slice(chunks.length),
        resumeEmbedding: meanVector(chunkVectors),
    };
}

module.exports = { embedResume, chunkText, redactContacts, projectText, meanVector, EMBEDDING_MODEL };
