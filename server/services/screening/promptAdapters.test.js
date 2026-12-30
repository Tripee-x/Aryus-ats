const test = require('node:test');
const assert = require('node:assert/strict');

const { adaptSystemPrompt, DEEPSEEK_OUTPUT_DISCIPLINE } = require('./promptAdapters');
const jdAnalysis = require('./prompts/jdAnalysis');
const candidateScore = require('./prompts/candidateScore');
const rubricBuild = require('./prompts/rubricBuild');

test('the tuned prompt survives adaptation byte-for-byte', () => {
    // The whole premise of this file: output discipline is APPENDED, never edited
    // in. Every word of the recruiter reasoning must still be there, in order, as a
    // contiguous prefix. If this fails, someone has started rewording tuned text to
    // suit a model, which is the thing the adapter exists to prevent.
    for (const prompt of [jdAnalysis, candidateScore, rubricBuild]) {
        const adapted = adaptSystemPrompt(prompt.system, 'deepseek');
        assert.ok(
            adapted.startsWith(prompt.system),
            'the tuned prompt must remain an untouched prefix of the adapted one'
        );
    }
});

test('an unknown provider gets the tuned prompt exactly as written', () => {
    // The important default. A new provider must never be silently handed another
    // model's output rules — adapting is an explicit, measured decision.
    for (const provider of ['openai', 'groq', 'anthropic', 'brand-new-provider', '', null, undefined]) {
        assert.equal(adaptSystemPrompt(jdAnalysis.system, provider), jdAnalysis.system);
    }
});

test('Kimi is untouched — its measured output already fits its budget', () => {
    assert.equal(adaptSystemPrompt(jdAnalysis.system, 'kimi'), jdAnalysis.system);
});

test('DeepSeek gets the output-discipline block, and only once', () => {
    const adapted = adaptSystemPrompt(jdAnalysis.system, 'deepseek');
    assert.ok(adapted.includes(DEEPSEEK_OUTPUT_DISCIPLINE));
    assert.ok(adapted.length > jdAnalysis.system.length);
    assert.equal(
        adapted.split('OUTPUT DISCIPLINE').length - 1,
        1,
        'the block must not be appended more than once'
    );
});

test('provider matching is case-insensitive', () => {
    const lower = adaptSystemPrompt(jdAnalysis.system, 'deepseek');
    for (const variant of ['DeepSeek', 'DEEPSEEK', 'deepSeek']) {
        assert.equal(adaptSystemPrompt(jdAnalysis.system, variant), lower);
    }
});

test('the discipline block constrains FORM without licensing less analysis', () => {
    // A brevity instruction that reads as "do less work" is a screening-quality
    // regression wearing a cost-saving costume. The block must say so explicitly.
    const block = DEEPSEEK_OUTPUT_DISCIPLINE.toLowerCase();
    assert.ok(block.includes('form only'), 'must scope itself to form');
    assert.ok(
        block.includes('never license less analysis'),
        'must explicitly refuse to be read as licence for less analysis'
    );
});

test('adapting never throws on a non-string system prompt', () => {
    for (const bad of [null, undefined, 42, {}, []]) {
        assert.doesNotThrow(() => adaptSystemPrompt(bad, 'deepseek'));
        assert.equal(typeof adaptSystemPrompt(bad, 'deepseek'), 'string');
    }
});
