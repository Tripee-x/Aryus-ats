// A job's screening questions, normalized the same way for the single and the
// bulk upload panels, so both decide "this job has questions" from one rule.
export function jobScreeningQuestions(job) {
    let raw;
    try {
        raw = typeof job?.screeningQuestions === 'string' ? JSON.parse(job.screeningQuestions) : job?.screeningQuestions;
    } catch {
        raw = [];
    }
    return (Array.isArray(raw) ? raw : []).map((q) => {
        if (typeof q === 'string') return { question: q, type: 'text', required: true, options: [], answer: '' };
        return {
            question: typeof q === 'object' && q !== null ? (q.question || q.text || q.label || String(q || '')) : String(q || ''),
            type: q?.type || 'text',
            required: q?.required !== false,
            options: Array.isArray(q?.options) ? q.options : [],
            answer: ''
        };
    }).filter((q) => q.question.trim());
}
