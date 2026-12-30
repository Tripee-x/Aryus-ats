/**
 * Interview questions should read as driven by the job description, not the resume.
 *
 * generateChatResponse builds one interview turn's system prompt out of a
 * REQUIREMENTS block (job role, tech stack, target experience, the JD text)
 * followed by a single Task: line that tells the model what to do this turn. The
 * back half of an interview (currentQ > 3) runs in stage 'projects', so that
 * stage's Task: line has to tie its project question to the job requirements, as
 * the 'technical' stage's line does. Without it the questions follow the resume only.
 *
 * generateChatResponse always calls the module's own live `router`, which resolves
 * its provider and model from prisma and builds a real `openai` SDK client. Both are
 * replaced through the require cache, so this drives the real prompt-building code
 * and only intercepts the network-facing edges.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const stub = (request, exports) => {
    const filename = require.resolve(request);
    const mod = new Module(filename);
    mod.filename = filename;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[filename] = mod;
    return exports;
};

const captured = [];

stub('../utils/prismaClient', {
    // Deliberately throws: readActiveValue's own try/catch (services/groq.js)
    // falls back to the Groq default on any failure, so this needs no real
    // schema to stay decoupled from the DB entirely.
    aIConfig: { findUnique: async () => { throw new Error('no db in this test'); } },
});

class FakeOpenAI {
    constructor(cfg) { this.cfg = cfg; }

    get chat() {
        return {
            completions: {
                create: async (params) => {
                    captured.push(params);
                    return {
                        choices: [{ message: { content: 'What would you change about that design?' } }],
                        usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
                    };
                },
            },
        };
    }
}
stub('openai', FakeOpenAI);

const { generateChatResponse } = require('./groq');

const JD = 'Own our real-time payments ledger. Must have production Kafka and idempotent settlement experience.';

const taskLineOf = (params) => {
    const system = params.messages.find((m) => m.role === 'system').content;
    const marker = '\nTask: ';
    const idx = system.lastIndexOf(marker);
    assert.ok(idx !== -1, `no Task: line found in system prompt:\n${system}`);
    return system.slice(idx + marker.length);
};

test('a projects-stage question is instructed to ground itself in the JD, not the resume alone', async () => {
    captured.length = 0;
    await generateChatResponse(
        'Backend Engineer',
        'irrelevant here — resume content comes via context.retrievedContext',
        [],
        'candidate turn',
        4, // aiMessageCount -> currentQ = 5 -> stage defaults to 'projects'
        { jobDescription: JD, retrievedContext: 'Built a checkout retries system in Node.js.' },
    );

    assert.equal(captured.length, 1);
    const task = taskLineOf(captured[0]);
    assert.match(task, /job description|requirement/i,
        `the projects-stage task instruction must steer toward the JD, got: "${task}"`);
});

test('a technical-stage question names the job requirements', async () => {
    captured.length = 0;
    await generateChatResponse(
        'Backend Engineer',
        'irrelevant here',
        [],
        'candidate turn',
        1, // currentQ = 2 -> stage 'technical'
        { jobDescription: JD, retrievedContext: 'Skilled in Node.js and Postgres.' },
    );

    const task = taskLineOf(captured[0]);
    assert.match(task, /job requirement/i, `technical stage must stay JD-anchored, got: "${task}"`);
});

test('the intro turn is unaffected — no JD-steering needed for a background question', async () => {
    captured.length = 0;
    await generateChatResponse('Backend Engineer', '', [], 'hello', 0, { jobDescription: JD });

    const task = taskLineOf(captured[0]);
    assert.match(task, /introduction question/i);
});
