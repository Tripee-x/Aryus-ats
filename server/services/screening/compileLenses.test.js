const test = require('node:test');
const assert = require('node:assert/strict');

const { LENSES, lensFor, applyLens, LENS_CLOSING } = require('./compileLenses');

test('there are three lenses and they fail in different directions', () => {
    assert.equal(LENSES.length, 3);
    assert.deepEqual(LENSES.map((l) => l.key), ['literalist', 'equivalence', 'risk']);
});

test('lensFor cycles so stances stay evenly represented at any compile count', () => {
    assert.equal(lensFor(0).key, 'literalist');
    assert.equal(lensFor(1).key, 'equivalence');
    assert.equal(lensFor(2).key, 'risk');
    // Five compiles: 2 literalist, 2 equivalence, 1 risk — not 1/1/3.
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => lensFor(i).key),
        ['literalist', 'equivalence', 'risk', 'literalist', 'equivalence']);
});

test('lensFor tolerates junk rather than throwing inside a fan-out', () => {
    assert.equal(lensFor(null).key, 'literalist');
    assert.equal(lensFor(undefined).key, 'literalist');
    assert.equal(lensFor(-1).key, 'risk');
});

test('the tuned prompt survives byte-identical as a prefix', () => {
    // Same guarantee promptAdapters gives: a change to the lenses can never silently
    // alter the instruction they qualify.
    const base = 'ANALYSIS:\n{"role":"x"}\n\nReturn this exact JSON: {}';
    const out = applyLens(base, lensFor(0));
    assert.ok(out.startsWith(base), 'the lens must be appended, never woven in');
    assert.ok(out.length > base.length);
});

test('applying no lens leaves the prompt untouched', () => {
    const base = 'ANALYSIS:\n{}';
    assert.equal(applyLens(base, null), base);
    assert.equal(applyLens(base, {}), base);
});

test('every lens produces a genuinely different prompt', () => {
    const base = 'ANALYSIS:\n{}';
    const rendered = LENSES.map((l) => applyLens(base, l));
    assert.equal(new Set(rendered).size, 3, 'two lenses produced the same prompt');
});

test('no lens overrides the output contract or the hard-filter default', () => {
    // A lens changes how the description is READ. If it touched the JSON shape or
    // reject_if_missing, the three outputs would stop being comparable and consensus
    // would be reconciling incommensurable things.
    for (const lens of LENSES) {
        assert.doesNotMatch(lens.text, /reject_if_missing/i, `${lens.key} touches the hard-filter contract`);
        assert.doesNotMatch(lens.text, /return (this|only) .*json/i, `${lens.key} restates the output contract`);
        assert.doesNotMatch(lens.text, /p0_weights|baseline_checks|red_flag_checks/i, `${lens.key} touches the schema`);
        assert.doesNotMatch(lens.text, /sum to (exactly )?100/i, `${lens.key} restates the weight rule`);
    }
});

test('each lens names its own stance so a compile can be attributed', () => {
    for (const lens of LENSES) {
        assert.match(lens.text, /READING STANCE FOR THIS COMPILE/);
        assert.ok(lens.label && lens.label.length > 3);
    }
});

// ── The must-cover list and the probe ask are not applyLens's job ─────────────────────────────────────────────────
// Both are the same for every lens, so they live in the build prompt itself (REQUIRED SKILLS in the job block, the probe
// rules in the static head). applyLens appends the stance and one closing line and nothing else, which keeps the part of
// the prompt that differs between builds small.

test('applyLens appends the stance and one closing line, and leaves the built prompt as an untouched prefix', () => {
    const base = 'ANALYSIS:\n{}';
    for (const lens of LENSES) {
        const out = applyLens(base, lens);
        assert.equal(out, `${base}\n\n${lens.text}\n\n${LENS_CLOSING}`);
        assert.match(LENS_CLOSING, /OUTPUT format above/);
    }
});

test('the old options are accepted and ignored: the must-cover list and probe brief are never appended', () => {
    const base = 'ANALYSIS:\n{}';
    for (const lens of LENSES) {
        assert.equal(applyLens(base, lens, { requiredSkills: ['Python', 'Redis'], interviewProbes: true }), applyLens(base, lens));
    }
    assert.equal(applyLens('BASE', null, { requiredSkills: ['Go'] }), 'BASE');
});

test('the three builds differ only in the stance that follows the shared prompt', () => {
    const base = 'SHARED PROMPT';
    const outs = LENSES.map((l) => applyLens(base, l));
    for (const out of outs) assert.ok(out.startsWith(`${base}\n\n`));
    assert.equal(new Set(outs.map((o) => o.slice(base.length))).size, 3);
    // About 70 tokens of stance is all that differs between builds (estimated chars/4).
    for (const l of LENSES) assert.ok(Math.ceil(l.text.length / 4) <= 110, `${l.key} stance is ${Math.ceil(l.text.length / 4)} tokens`);
});

test('no stance uses the words the new build prompt keeps out of model-written text', () => {
    for (const lens of LENSES) {
        assert.doesNotMatch(lens.text, /\breject(?:s|ed|ion)?\b|\bthe bar\b|disqualif|screen(?:s|ed)? out/i, `${lens.key} says a word WORDS forbids`);
    }
});
