const test = require('node:test');
const assert = require('node:assert/strict');

const { policyFor, TIERS, CALL_TYPES, resetWorkhorseLoadBalanceForTests } = require('./modelPolicy');

test('foundational rubric calls resolve to the PRO tier', () => {
    assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).tier, TIERS.PRO);
    assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).tier, TIERS.PRO);
});

test('ONCE-PER-JOB calls run on the PRO tier, deepseek-flash, reasoning off', () => {
    // compileForJob is synchronous and a recruiter is waiting on it, so this pair runs
    // on flash with reasoning off: pro with reasoning on measured 417s for one compile,
    // for structurally the same output. They stay tagged PRO (not folded into
    // WORKHORSE) so they can be moved independently of the per-candidate calls.
    for (const callType of [CALL_TYPES.JD_ANALYSIS, CALL_TYPES.RUBRIC_BUILD]) {
        const policy = policyFor(callType);
        assert.equal(policy.tier, TIERS.PRO, `${callType} must be PRO`);
        assert.equal(policy.provider, 'deepseek');
        assert.equal(policy.model, 'deepseek-flash');
        assert.equal(policy.reasoningEffort, 'none');
    }
});

test('JD_ANALYSIS and RUBRIC_BUILD can be reverted to pro-with-reasoning via env alone', () => {
    // Both per-job calls can be pointed at the pro model with reasoning on through env
    // vars only, without moving CANDIDATE_SCORE/RESUME_LENS.
    process.env.SCREENING_MODEL_JD_ANALYSIS = 'deepseek-v4-pro';
    process.env.SCREENING_REASONING_EFFORT_JD_ANALYSIS = 'high';
    process.env.SCREENING_MODEL_RUBRIC_BUILD = 'deepseek-v4-pro';
    process.env.SCREENING_REASONING_EFFORT_RUBRIC_BUILD = 'high';
    try {
        const jd = policyFor(CALL_TYPES.JD_ANALYSIS);
        assert.equal(jd.model, 'deepseek-v4-pro');
        assert.equal(jd.reasoningEffort, 'high');
        const rb = policyFor(CALL_TYPES.RUBRIC_BUILD);
        assert.equal(rb.model, 'deepseek-v4-pro');
        assert.equal(rb.reasoningEffort, 'high');
        // The per-candidate tier must be unaffected by a PRO-only override.
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-flash');
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'none');
    } finally {
        delete process.env.SCREENING_MODEL_JD_ANALYSIS;
        delete process.env.SCREENING_REASONING_EFFORT_JD_ANALYSIS;
        delete process.env.SCREENING_MODEL_RUBRIC_BUILD;
        delete process.env.SCREENING_REASONING_EFFORT_RUBRIC_BUILD;
    }
});

test('a tier-level reasoning-effort override on PRO applies to both once-per-job calls', () => {
    // A value distinct from every real default in this table ('high'/'medium'/
    // 'low'/'none'), so the assertion below only passes if the override
    // genuinely propagated rather than coincidentally matching a call's own
    // default.
    process.env.SCREENING_REASONING_EFFORT_PRO = 'pro-tier-test-override';
    try {
        assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).reasoningEffort, 'pro-tier-test-override');
        assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).reasoningEffort, 'pro-tier-test-override');
        // WORKHORSE-tier calls must be unaffected by a PRO-tier override — each
        // keeps its own default ('none' for both per-candidate calls).
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'none');
        assert.equal(policyFor(CALL_TYPES.RESUME_LENS).reasoningEffort, 'none');
    } finally {
        delete process.env.SCREENING_REASONING_EFFORT_PRO;
    }
});

test('ONCE-PER-CANDIDATE calls run on flash with reasoning off — this is the latency call', () => {
    // The lens and the score run for every resume, and again on borderline
    // candidates via the second-opinion pass, so whatever this tier costs in
    // latency is multiplied by batch size. Measured: pro with reasoning took about 3
    // minutes per candidate, flash about 15s.
    for (const callType of [CALL_TYPES.RESUME_LENS, CALL_TYPES.CANDIDATE_SCORE]) {
        const policy = policyFor(callType);
        assert.equal(policy.tier, TIERS.WORKHORSE, `${callType} must be WORKHORSE`);
        assert.equal(policy.provider, 'deepseek');
        assert.equal(policy.model, 'deepseek-flash');
        assert.equal(policy.reasoningEffort, 'none');
    }
});

test('PRO and WORKHORSE stay independently overridable', () => {
    // Both default to flash today, but they are separate tiers on purpose: what
    // matters is that they are not WELDED together — overriding one must never
    // move the other.
    const perJob = policyFor(CALL_TYPES.RUBRIC_BUILD);
    const perCandidate = policyFor(CALL_TYPES.CANDIDATE_SCORE);
    assert.equal(perJob.model, 'deepseek-flash');
    assert.equal(perCandidate.model, 'deepseek-flash');

    // A listed id, not an invented one: an unlisted DeepSeek id is refused and read
    // as the default, which would make this test prove nothing.
    process.env.SCREENING_MODEL_PRO = 'deepseek-v4-pro';
    try {
        assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).model, 'deepseek-v4-pro');
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-flash', 'WORKHORSE must not move with PRO');
    } finally {
        delete process.env.SCREENING_MODEL_PRO;
    }
});

test('extraction calls resolve to a model that can actually complete them', () => {
    // These decide nothing about a candidate, so the cheap tier is right for them —
    // but "cheap" has a floor: a reasoning model on a small token budget spends the
    // whole budget thinking and returns empty content, which is a silent failure,
    // not a cheaper answer. What this test guards is the thing that actually
    // matters: whichever tier they land on must have a real provider and model
    // behind it.
    for (const callType of [CALL_TYPES.STRUCTURED_PARSE, CALL_TYPES.OCR]) {
        const policy = policyFor(callType);
        assert.ok(policy.provider, `${callType} must resolve a provider`);
        assert.ok(policy.model, `${callType} must resolve a model`);
    }
});

test('extraction is on the LITE tier and stays independently overridable', () => {
    // Extraction defaults to LITE (DeepSeek flash, non-reasoning). Moving it to
    // another provider is a single env var, and must not move the judgement calls.
    assert.equal(policyFor(CALL_TYPES.STRUCTURED_PARSE).tier, TIERS.LITE);
    process.env.SCREENING_PROVIDER_STRUCTURED_PARSE = 'kimi';
    process.env.SCREENING_MODEL_STRUCTURED_PARSE = 'kimi-k2.7-code-highspeed';
    try {
        const policy = policyFor(CALL_TYPES.STRUCTURED_PARSE);
        assert.equal(policy.provider, 'kimi');
        assert.equal(policy.model, 'kimi-k2.7-code-highspeed');
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'deepseek', 'judgement calls stay put');
    } finally {
        delete process.env.SCREENING_PROVIDER_STRUCTURED_PARSE;
        delete process.env.SCREENING_MODEL_STRUCTURED_PARSE;
    }
});

test('extraction runs at temperature 0 — it is not creative work', () => {
    assert.equal(policyFor(CALL_TYPES.STRUCTURED_PARSE).temperature, 0);
    assert.equal(policyFor(CALL_TYPES.OCR).temperature, 0);
});

test('an unknown call type falls back to WORKHORSE instead of throwing', () => {
    const policy = policyFor('NOT_A_REAL_CALL');
    assert.equal(policy.tier, TIERS.WORKHORSE);
    assert.ok(policy.model, 'fallback must still yield a model name');
});

test('a per-call env override wins over the tier default', () => {
    process.env.SCREENING_MODEL_CANDIDATE_SCORE = 'deepseek-v4-pro';
    try {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-v4-pro');
    } finally {
        delete process.env.SCREENING_MODEL_CANDIDATE_SCORE;
    }
});

test('a per-call provider override wins over the tier default', () => {
    process.env.SCREENING_PROVIDER_JD_ANALYSIS = 'openai';
    try {
        assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).provider, 'openai');
    } finally {
        delete process.env.SCREENING_PROVIDER_JD_ANALYSIS;
    }
});

test('scoring runs at temperature 0 for repeatability', () => {
    assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).temperature, 0);
});

test('policyFor never throws on a nullish or non-string call type', () => {
    for (const bad of [null, undefined, 42, {}, []]) {
        assert.doesNotThrow(() => policyFor(bad));
    }
});

test('a nullish call type still resolves to a usable WORKHORSE policy', () => {
    const policy = policyFor(undefined);
    assert.equal(policy.tier, TIERS.WORKHORSE);
    assert.ok(policy.model, 'must still yield a model name');
    assert.ok(policy.provider, 'must still yield a provider');
    assert.equal(typeof policy.temperature, 'number');
});

test('a whole tier can be repointed at another provider via env vars', () => {
    process.env.SCREENING_PROVIDER_PRO = 'kimi';
    process.env.SCREENING_MODEL_PRO = 'kimi-k2.7-code';
    try {
        // RUBRIC_BUILD is the PRO-tier call; repointing the tier must carry it.
        const policy = policyFor(CALL_TYPES.RUBRIC_BUILD);
        assert.equal(policy.tier, TIERS.PRO);
        assert.equal(policy.provider, 'kimi');
        assert.equal(policy.model, 'kimi-k2.7-code');
        // …and must not drag the per-candidate tier along with it.
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'deepseek');
    } finally {
        delete process.env.SCREENING_PROVIDER_PRO;
        delete process.env.SCREENING_MODEL_PRO;
    }
});

test('a single call type can be moved off its tier without moving the rest', () => {
    // One call type can be pointed at a distinct model through env alone, and nothing
    // else on its tier moves with it. The value has to differ from the default that PRO
    // and WORKHORSE share, or "the sibling call still equals the default" would pass
    // even if the override had leaked. deepseek-v4-pro is that value: listed (unlisted
    // DeepSeek ids are refused) and not any tier's default.
    process.env.SCREENING_PROVIDER_CANDIDATE_SCORE = 'deepseek';
    process.env.SCREENING_MODEL_CANDIDATE_SCORE = 'deepseek-v4-pro';
    try {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-v4-pro');
        assert.equal(
            policyFor(CALL_TYPES.RESUME_LENS).model,
            'deepseek-flash',
            'the other per-candidate call must keep its own default, not the override'
        );
        assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).provider, 'deepseek', 'other calls must be unaffected');
    } finally {
        delete process.env.SCREENING_PROVIDER_CANDIDATE_SCORE;
        delete process.env.SCREENING_MODEL_CANDIDATE_SCORE;
    }
});

// ── Reasoning effort control (latency knob) ────────────────────────────────────
//
// Every call type defaults to 'none': the per-job calls sit on a synchronous
// compile path a recruiter is waiting on, and on the per-candidate calls reasoning
// cost about 3 minutes per candidate. The env overrides below are the only way
// reasoning comes back on.

test('RESUME_LENS and CANDIDATE_SCORE default reasoningEffort to "none"', () => {
    // Measured with reasoning on: CANDIDATE_SCORE ran 48-165s per candidate and
    // RESUME_LENS 15-96s, multiplied by every resume in a batch.
    assert.equal(policyFor(CALL_TYPES.RESUME_LENS).reasoningEffort, 'none');
    assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'none');
});

test('JD_ANALYSIS and RUBRIC_BUILD default reasoningEffort to "none"', () => {
    // These run once per job on the synchronous compile path a recruiter is waiting on.
    // Reasoning on measured 417s for a single compileForJob call; flash with 'none'
    // gave structurally the same output at roughly 1/10th the latency.
    assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).reasoningEffort, 'none');
    assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).reasoningEffort, 'none');
});

test('a per-call reasoning-effort env override wins over the default', () => {
    process.env.SCREENING_REASONING_EFFORT_CANDIDATE_SCORE = 'low';
    try {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'low');
    } finally {
        delete process.env.SCREENING_REASONING_EFFORT_CANDIDATE_SCORE;
    }
});

test('a tier-level reasoning-effort env override applies to every call on that tier', () => {
    process.env.SCREENING_REASONING_EFFORT_WORKHORSE = 'low';
    try {
        // Both WORKHORSE-tier calls must pick it up...
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'low');
        assert.equal(policyFor(CALL_TYPES.RESUME_LENS).reasoningEffort, 'low');
        // ...but a PRO-tier call must be unaffected: it keeps its own default ('none'),
        // not WORKHORSE's override.
        assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).reasoningEffort, 'none');
    } finally {
        delete process.env.SCREENING_REASONING_EFFORT_WORKHORSE;
    }
});

test('a per-call reasoning-effort override wins over a tier-level override', () => {
    process.env.SCREENING_REASONING_EFFORT_WORKHORSE = 'low';
    process.env.SCREENING_REASONING_EFFORT_CANDIDATE_SCORE = 'minimal';
    try {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).reasoningEffort, 'minimal');
        assert.equal(policyFor(CALL_TYPES.RESUME_LENS).reasoningEffort, 'low', 'the other workhorse call must still get the tier override');
    } finally {
        delete process.env.SCREENING_REASONING_EFFORT_WORKHORSE;
        delete process.env.SCREENING_REASONING_EFFORT_CANDIDATE_SCORE;
    }
});

test('STRUCTURED_PARSE and OCR default reasoningEffort to "none" — mechanical extraction, not judgement', () => {
    assert.equal(policyFor(CALL_TYPES.STRUCTURED_PARSE).reasoningEffort, 'none');
    assert.equal(policyFor(CALL_TYPES.OCR).reasoningEffort, 'none');
});

test('Kimi stays fully wired as a revert target, not deleted', () => {
    // The provider must be changeable without a code change. Repointing every tier
    // at Kimi has to produce a working Kimi policy for every call type.
    process.env.SCREENING_PROVIDER_PRO = 'kimi';
    process.env.SCREENING_MODEL_PRO = 'kimi-k2.7-code-highspeed';
    process.env.SCREENING_PROVIDER_WORKHORSE = 'kimi';
    process.env.SCREENING_MODEL_WORKHORSE = 'kimi-k2.7-code-highspeed';
    process.env.SCREENING_PROVIDER_LITE = 'kimi';
    process.env.SCREENING_MODEL_LITE = 'kimi-k2.7-code-highspeed';
    try {
        for (const callType of Object.values(CALL_TYPES)) {
            const policy = policyFor(callType);
            assert.equal(policy.provider, 'kimi', `${callType} must revert to Kimi`);
            assert.equal(policy.model, 'kimi-k2.7-code-highspeed');
        }
    } finally {
        for (const k of ['PRO', 'WORKHORSE', 'LITE']) {
            delete process.env[`SCREENING_PROVIDER_${k}`];
            delete process.env[`SCREENING_MODEL_${k}`];
        }
    }
});

// ── Failover chain ────────────────────────────────────────────────────────────

test('a tier fallback list becomes provider/model pairs after the primary', () => {
    process.env.SCREENING_FALLBACK_WORKHORSE = 'groq:openai/gpt-oss-120b, kimi';
    try {
        const policy = policyFor(CALL_TYPES.CANDIDATE_SCORE);
        assert.deepEqual(policy.fallbacks, [
            { provider: 'groq', model: 'openai/gpt-oss-120b' },
            { provider: 'kimi', model: null }, // null: the provider's own default model
        ]);
        // The PRO tier is untouched by a WORKHORSE fallback list.
        assert.deepEqual(policyFor(CALL_TYPES.RUBRIC_BUILD).fallbacks, []);
    } finally {
        delete process.env.SCREENING_FALLBACK_WORKHORSE;
    }
});

test('a call-type fallback list overrides the tier list, and the primary is never listed as its own fallback', () => {
    process.env.SCREENING_FALLBACK_WORKHORSE = 'groq';
    process.env.SCREENING_FALLBACK_CANDIDATE_SCORE = 'deepseek:deepseek-flash, openai:gpt-4o-mini';
    try {
        const policy = policyFor(CALL_TYPES.CANDIDATE_SCORE);
        // deepseek/deepseek-flash IS the primary here, so it is dropped.
        assert.deepEqual(policy.fallbacks, [{ provider: 'openai', model: 'gpt-4o-mini' }]);
        assert.deepEqual(policyFor(CALL_TYPES.RESUME_LENS).fallbacks, [{ provider: 'groq', model: null }]);
    } finally {
        delete process.env.SCREENING_FALLBACK_WORKHORSE;
        delete process.env.SCREENING_FALLBACK_CANDIDATE_SCORE;
    }
});

test('no fallback env means an empty chain — one provider, as before', () => {
    assert.deepEqual(policyFor(CALL_TYPES.CANDIDATE_SCORE).fallbacks, []);
});

test('POOL_SEARCH defaults to Groq with DeepSeek as failover, and env still overrides', () => {
    const policy = policyFor(CALL_TYPES.POOL_SEARCH);
    assert.equal(policy.provider, 'groq');
    assert.equal(policy.model, 'openai/gpt-oss-120b');
    assert.deepEqual(policy.fallbacks, [{ provider: 'deepseek', model: null }]);
    assert.equal(policyFor(CALL_TYPES.STRUCTURED_PARSE).provider, 'deepseek');
    process.env.SCREENING_PROVIDER_POOL_SEARCH = 'deepseek';
    try { assert.equal(policyFor(CALL_TYPES.POOL_SEARCH).provider, 'deepseek'); }
    finally { delete process.env.SCREENING_PROVIDER_POOL_SEARCH; }
});

// ── Config-only load balancing across providers ────────────────────────────
// Keys resolve per provider name (services/ai/providers.js <PROVIDER>_API_KEY),
// so only a DIFFERENT provider can take the other half. A deepseek fallback behind
// a deepseek primary would "alternate" onto the same key.
function withEnv(vars, fn) {
    const saved = {};
    for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; process.env[k] = v; }
    resetWorkhorseLoadBalanceForTests();
    try { return fn(); } finally {
        for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
        resetWorkhorseLoadBalanceForTests();
    }
}

test('load balancing is off by default even with a fallback configured', () => {
    withEnv({ SCREENING_FALLBACK_WORKHORSE: 'groq:openai/gpt-oss-120b' }, () => {
        for (let i = 0; i < 4; i += 1) {
            assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'deepseek');
        }
    });
});

test('the flag alone, with no fallback configured, changes nothing', () => {
    withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true' }, () => {
        for (let i = 0; i < 4; i += 1) {
            const policy = policyFor(CALL_TYPES.CANDIDATE_SCORE);
            assert.equal(policy.provider, 'deepseek');
            assert.equal(policy.model, 'deepseek-flash');
        }
    });
});

test('with both set and a different provider, every other WORKHORSE call goes to that provider, with the primary as its failover', () => {
    withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true', SCREENING_FALLBACK_WORKHORSE: 'groq:openai/gpt-oss-120b,kimi' }, () => {
        const calls = Array.from({ length: 4 }, () => policyFor(CALL_TYPES.CANDIDATE_SCORE));
        assert.deepEqual(calls.map((c) => `${c.provider}:${c.model}`), [
            'deepseek:deepseek-flash', 'groq:openai/gpt-oss-120b', 'deepseek:deepseek-flash', 'groq:openai/gpt-oss-120b',
        ]);
        // The primary keeps the configured chain; an alternated call fails over
        // to the real primary first, then the rest of the chain, never back
        // onto the provider that just failed.
        assert.deepEqual(calls[0].fallbacks, [{ provider: 'groq', model: 'openai/gpt-oss-120b' }, { provider: 'kimi', model: null }]);
        assert.deepEqual(calls[1].fallbacks, [{ provider: 'deepseek', model: 'deepseek-flash' }, { provider: 'kimi', model: null }]);
    });
});

test('a fallback with no model uses that provider\'s own default, never the primary\'s model id', () => {
    withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true', SCREENING_FALLBACK_WORKHORSE: 'kimi' }, () => {
        policyFor(CALL_TYPES.CANDIDATE_SCORE);
        const alternated = policyFor(CALL_TYPES.CANDIDATE_SCORE);
        assert.equal(alternated.provider, 'kimi');
        assert.equal(alternated.model, null, 'gateway.js fills in the provider default for a null model');
    });
});

test('a fallback on the primary\'s own provider is not balanced onto: it would be the same key and account', () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true', SCREENING_FALLBACK_WORKHORSE: 'deepseek:deepseek-v4-pro' }, () => {
            for (let i = 0; i < 4; i += 1) {
                const policy = policyFor(CALL_TYPES.CANDIDATE_SCORE);
                assert.equal(policy.provider, 'deepseek');
                assert.deepEqual(policy.fallbacks, [{ provider: 'deepseek', model: 'deepseek-v4-pro' }], 'still a failover hop');
            }
        });
    } finally {
        console.warn = originalWarn;
    }
    assert.equal(warnings.length, 1, 'warned once, not per call');
    assert.match(warnings[0], /Name a different provider/);
});

test('load balancing never touches a PRO-tier call', () => {
    withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true', SCREENING_FALLBACK_WORKHORSE: 'groq:openai/gpt-oss-120b' }, () => {
        for (let i = 0; i < 4; i += 1) {
            assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).provider, 'deepseek');
        }
    });
});

// ── DeepSeek model ids are limited to the provider's list ──────────────────
// DeepSeek lists exactly deepseek-flash and deepseek-v4-pro; deepseek-v4-flash
// is a legacy alias it answers with deepseek-flash. A SCREENING_MODEL_* override
// naming anything else would 400 every screening call, so it warns once, clearly,
// and falls back to the default.
function captureWarnings(fn) {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try { fn(); } finally { console.warn = originalWarn; }
    return warnings;
}

test('an unknown DeepSeek SCREENING_MODEL override falls back to the default, with one clear warning', () => {
    const { resetModelWarningsForTests } = require('./modelPolicy');
    resetModelWarningsForTests();
    const warnings = captureWarnings(() => withEnv({ SCREENING_MODEL_WORKHORSE: 'deepseek-v5-brand-new' }, () => {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-flash');
        assert.equal(policyFor(CALL_TYPES.RESUME_LENS).model, 'deepseek-flash');
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'deepseek');
    }));
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /SCREENING_MODEL_WORKHORSE=deepseek-v5-brand-new/);
    assert.match(warnings[0], /deepseek-flash/);
    resetModelWarningsForTests();
});

test('a per-call unknown DeepSeek override is named by its own variable', () => {
    const { resetModelWarningsForTests } = require('./modelPolicy');
    resetModelWarningsForTests();
    const warnings = captureWarnings(() => withEnv({ SCREENING_MODEL_JD_ANALYSIS: 'deepseek-chat' }, () => {
        assert.equal(policyFor(CALL_TYPES.JD_ANALYSIS).model, 'deepseek-flash');
    }));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /SCREENING_MODEL_JD_ANALYSIS=deepseek-chat/);
    resetModelWarningsForTests();
});

test('the legacy alias deepseek-v4-flash resolves to deepseek-flash, silently', () => {
    const { resetModelWarningsForTests } = require('./modelPolicy');
    resetModelWarningsForTests();
    const warnings = captureWarnings(() => withEnv({ SCREENING_MODEL_CANDIDATE_SCORE: 'deepseek-v4-flash' }, () => {
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).model, 'deepseek-flash');
    }));
    assert.deepEqual(warnings, []);
});

test('deepseek-v4-pro stays available as a screening override', () => {
    const warnings = captureWarnings(() => withEnv({ SCREENING_MODEL_PRO: 'deepseek-v4-pro' }, () => {
        assert.equal(policyFor(CALL_TYPES.RUBRIC_BUILD).model, 'deepseek-v4-pro');
    }));
    assert.deepEqual(warnings, []);
});

test('a provider without a published list is not judged: a Kimi override passes through', () => {
    const warnings = captureWarnings(() => withEnv({ SCREENING_PROVIDER_WORKHORSE: 'kimi', SCREENING_MODEL_WORKHORSE: 'kimi-k2.7-code' }, () => {
        const policy = policyFor(CALL_TYPES.CANDIDATE_SCORE);
        assert.equal(policy.provider, 'kimi');
        assert.equal(policy.model, 'kimi-k2.7-code');
    }));
    assert.deepEqual(warnings, []);
});

test('a DeepSeek fallback hop naming an unlisted model uses the provider default instead', () => {
    const { resetModelWarningsForTests } = require('./modelPolicy');
    resetModelWarningsForTests();
    const warnings = captureWarnings(() => withEnv({
        SCREENING_PROVIDER_WORKHORSE: 'kimi',
        SCREENING_MODEL_WORKHORSE: 'kimi-k2.7-code',
        SCREENING_FALLBACK_WORKHORSE: 'deepseek:deepseek-v5-brand-new,deepseek:deepseek-v4-flash',
    }, () => {
        assert.deepEqual(policyFor(CALL_TYPES.CANDIDATE_SCORE).fallbacks, [
            { provider: 'deepseek', model: null },
            { provider: 'deepseek', model: 'deepseek-flash' },
        ]);
    }));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /SCREENING_FALLBACK_WORKHORSE/);
    resetModelWarningsForTests();
});

test('checkScreeningModels warns at startup, once per bad variable, and returns what it found', () => {
    const { checkScreeningModels, resetModelWarningsForTests } = require('./modelPolicy');
    resetModelWarningsForTests();
    let found;
    const warnings = captureWarnings(() => withEnv({ SCREENING_MODEL_WORKHORSE: 'deepseek-v5-brand-new', SCREENING_MODEL_OCR: 'deepseek-v4-flash' }, () => {
        found = checkScreeningModels();
        checkScreeningModels();
        policyFor(CALL_TYPES.CANDIDATE_SCORE);
    }));
    assert.deepEqual(found, [{ variable: 'SCREENING_MODEL_WORKHORSE', value: 'deepseek-v5-brand-new', provider: 'deepseek', using: 'deepseek-flash' }]);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    resetModelWarningsForTests();
});

test('checkScreeningModels does not advance the WORKHORSE load-balance counter', () => {
    const { checkScreeningModels } = require('./modelPolicy');
    withEnv({ SCREENING_WORKHORSE_LOAD_BALANCE: 'true', SCREENING_FALLBACK_WORKHORSE: 'groq:openai/gpt-oss-120b' }, () => {
        checkScreeningModels();
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'deepseek');
        assert.equal(policyFor(CALL_TYPES.CANDIDATE_SCORE).provider, 'groq');
    });
});
