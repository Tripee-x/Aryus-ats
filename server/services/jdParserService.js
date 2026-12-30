const { createModelRouter, logUsage } = require('./groq');
const prisma = require('../utils/prismaClient');
const { isDemoError } = require('./demo/config');

// JD parsing follows the admin AI Usage screen's model pick, like the interview chat.
// groq.js's own router reads the same "primary_model" AIConfig row but is private to
// that module, so this is a second instance of the shared createModelRouter factory
// rather than a second routing implementation. cacheTtlMs is 0 because this instance
// is out of reach of groq.js's invalidateModelCache() hook: with no cache, an admin's
// change is visible on the very next JD parse.
const createJDParserRouter = (overrides = {}) => createModelRouter({
    readActiveValue: async () => {
        const cfg = await prisma.aIConfig.findUnique({ where: { key: 'primary_model' } });
        return cfg?.value || null;
    },
    cacheTtlMs: 0,
    ...overrides,
});

/**
 * Interview questions, as their own pass.
 *
 * Extraction runs at temperature 0.1, which is right for parsing a salary but makes
 * every question come out phrased the same bland way, and tends to produce essay
 * topics ("Discuss your experience with Kafka and its role in microservices") rather
 * than questions anyone can answer.
 *
 * So this is a separate call: warmer, fed the requirements extraction already found
 * rather than re-reading the prose, with the failure mode named explicitly in
 * the prompt and worked examples of the two shapes that do work.
 */
const createGenerateJdQuestions = ({ router }) => async (jdText, extracted = {}, { maxQuestions } = {}) => {
    const requirements = [
        ...(extracted.mustHaveCriteria || []),
        ...(extracted.requiredSkills || []),
        ...(extracted.responsibilities || []),
    ].filter(Boolean).slice(0, maxQuestions || 20);

    // Nothing to cover means no question worth asking the model for - a sparse
    // JD (no must-haves, no required skills, no responsibilities extracted)
    // would otherwise still pay for a real model call to write questions about
    // requirements that don't exist.
    if (requirements.length === 0) return [];

    const prompt = `You are a senior engineer who has interviewed hundreds of candidates for this role.

Write interview questions for this job. Cover the requirements below, one question each, in requirement order. ${maxQuestions ? `Write at most ${maxQuestions} questions.` : 'Write between 5 and 12 questions — as many as the requirements justify, no padding.'}

REQUIREMENTS TO COVER:
${requirements.map((r, i) => `${i + 1}. ${r}`).join('\n')}

JOB DESCRIPTION (for context only — the requirements above are what you are testing):
${String(jdText || '').slice(0, 3000)}

HOW TO WRITE THEM — this is the part that matters:

Each question must be one a candidate can actually answer out loud in two minutes. Two shapes work:

GOOD (a concrete situation, then a direct ask):
  "A Kafka consumer group falls two million messages behind. What do you check first?"
  "A Postgres query that ran in 40ms now takes 4 seconds after the table hit 50 million rows. Walk me through finding out why."

GOOD (a direct question about a named technology in the requirements):
  "How does a Kafka consumer group rebalance, and what breaks for in-flight messages while it does?"
  "When would you reach for a partial index instead of a composite one?"

BAD — never write questions like these:
  "Discuss your experience with Kafka event streaming and its role in microservices architecture."
  "Tell us about your background in database optimization."
  "What are your thoughts on distributed systems?"
Those are topics, not questions. They invite a rehearsed speech and separate nobody from anybody.

RULES:
- Name the specific technology, pattern or responsibility from the requirements. No generic "a database", "a message queue".
- One question per requirement. Do not ask two variants of the same thing.
- No question may begin with "Discuss", "Tell us about", "Describe your experience with", or "What are your thoughts on".
- Every question ends with a question mark.
- Do not ask about anything absent from the requirements and the JD.

Return ONLY a JSON array of strings. No markdown, no numbering, no commentary.`;

    const t0 = Date.now();
    try {
        const { completion, provider, model } = await router.chatCompletion({
            messages: [{ role: 'user', content: prompt }],
            // Warmer than extraction's 0.1 on purpose: this pass is writing prose,
            // and at 0.1 every question reads the same way.
            temperature: 0.6,
        });
        logUsage('jd_questions', model, completion.usage, Date.now() - t0, {}, provider);

        const text = completion.choices[0]?.message?.content || '[]';
        const match = text.match(/\[[\s\S]*\]/);
        const parsed = JSON.parse(match ? match[0] : text);
        if (!Array.isArray(parsed)) return [];

        return parsed
            .map((q) => String(q || '').trim())
            // A string with no question mark is a topic, which is the exact
            // failure this pass exists to stop - drop it rather than ship it.
            .filter((q) => q.endsWith('?'))
            .slice(0, maxQuestions || 12);
    } catch (err) {
        console.error('[JD Questions] Error:', err.message);
        return [];
    }
};

// `router` is the same instance passed in for extraction — not the module's
// default-bound `generateJdQuestions` — so a caller (or a test) that injects a
// fake router for parsing gets that same fake for questions too, rather than
// silently falling through to the real DB-backed, network-calling default.
const createParseJDText = ({ router }) => {
    const generateQuestions = createGenerateJdQuestions({ router });

    // `maxQuestions`: for a caller that uses only so many. Writing them is the slow part.
    return async (jdText, { maxQuestions } = {}) => {
        const prompt = `You are a job description parser. Analyze the following Job Description and extract structured data.

Return ONLY valid JSON with this EXACT structure (no markdown, no explanation):
{
  "jobTitle": "extracted job title",
  "department": "extracted department (e.g. Engineering, Marketing, Finance)",
  "location": "city or region (e.g. Bangalore, Remote, Mumbai)",
  "jobType": "full_time | part_time | contract | internship",
  "workMode": "onsite | remote | hybrid",
  "numberOfOpenings": 1,
  "minExperience": 3,
  "maxExperience": 7,
  "salaryMin": null,
  "salaryMax": null,
  "educationQualification": "e.g. Bachelor's in Computer Science or equivalent",
  "industryType": "e.g. Financial Technology, Healthcare, E-Commerce",
  "requiredSkills": ["skill1", "skill2"],
  "preferredSkills": ["skill1", "skill2"],
  "responsibilities": ["resp1", "resp2"],
  "mustHaveCriteria": ["criteria1"],
  "educationRequirements": ["degree1"],
  "certifications": ["cert1"],
  "description": "well-formatted markdown description reconstructed from the JD"
}

Rules:
- salaryMin / salaryMax: extract numeric value in the same unit as stated (LPA if Indian, USD/year if international). Use null if not mentioned.
- numberOfOpenings: integer, default 1 if not stated.
- workMode: infer from keywords — "remote" → remote, "hybrid" → hybrid, anything else → onsite.
- description: rewrite the JD as clean, well-structured markdown (use ## headings for sections like Responsibilities, Requirements, Benefits).
- If a field is not found, use null or [].

JOB DESCRIPTION:
${jdText}`;

        const t0 = Date.now();
        try {
            const { completion, provider, model } = await router.chatCompletion({
                messages: [{ role: 'user', content: prompt }],
                temperature: 0.1,
            });
            logUsage('jd_parse', model, completion.usage, Date.now() - t0, {}, provider);

            const text = completion.choices[0]?.message?.content || '{}';
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : JSON.parse(text);

            // If description wasn't extracted / is too short, fall back to raw JD text
            if (!parsed.description || parsed.description.length < 100) {
                parsed.description = jdText.trim();
            }

            parsed.interviewQuestions = await generateQuestions(jdText, parsed, { maxQuestions });

            return parsed;
        } catch (err) {
            if (isDemoError(err)) throw err;
            console.error('[JD Parser] Error:', err.message);
            return {
                jobTitle: null, department: null, location: null,
                jobType: null, workMode: null, numberOfOpenings: null,
                minExperience: null, maxExperience: null,
                salaryMin: null, salaryMax: null,
                educationQualification: null, industryType: null,
                requiredSkills: [], preferredSkills: [],
                responsibilities: [], mustHaveCriteria: [],
                educationRequirements: [], certifications: [],
                interviewQuestions: [],
                description: jdText.trim(),
            };
        }
    };
};

const parseJDText = createParseJDText({ router: createJDParserRouter() });
const generateJdQuestions = createGenerateJdQuestions({ router: createJDParserRouter() });

module.exports = {
    parseJDText,
    createParseJDText,
    createJDParserRouter,
    createGenerateJdQuestions,
    generateJdQuestions,
};
