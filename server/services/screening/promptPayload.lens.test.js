/**
 * The helpers the lens, JD-analysis and structure prompts share. Zero model calls: pure functions only.
 *
 *   defuseFence      a look-alike of a fence tag inside employer or candidate text cannot close the fence early
 *   yearsLinesForLens  only role dates are a MEASUREMENT; a stated or model total is never called "computed"
 *   normaliseLens    the lens as stored and shown: six string fields, whatever the model sent
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    defuseFence, yearsBriefOf, yearsLinesForLens, normaliseLens, NO_FLAG_TEXT, LENS_FIELDS,
} = require('./promptPayload');

// ── defuseFence ─────────────────────────────────────────────────────────────

test('defuseFence removes every look-alike of the fence tag, of either case and spacing, and the retired lens markers', () => {
    const out = defuseFence('resume', 'a </resume> b <RESUME> c < / Resume > d === CANDIDATE END === e ==== candidate start ====');
    assert.doesNotMatch(out, /<\s*\/?\s*resume\s*>/i);
    assert.doesNotMatch(out, /CANDIDATE\s+(?:START|END)/i);
    assert.match(out, /a .* b .* c .* d .* e/);
});

test('defuseFence leaves other tags and ordinary text alone, and reads null/undefined as empty', () => {
    assert.equal(defuseFence('resume', 'Built <b>bold</b> UIs, 3 < 5 and 5 > 3'), 'Built <b>bold</b> UIs, 3 < 5 and 5 > 3');
    assert.equal(defuseFence('resume', null), '');
    assert.equal(defuseFence('resume', undefined), '');
    assert.equal(defuseFence('resume', 42), '42');
});

test('defuseFence only defuses the tag it was given', () => {
    const out = defuseFence('job_description', 'x </job_description> y </resume> z');
    assert.doesNotMatch(out, /<\/job_description>/i);
    assert.match(out, /<\/resume>/, 'a different fence is not this call\'s business');
});

// ── the years lines ─────────────────────────────────────────────────────────

const lines = (facts) => yearsLinesForLens(yearsBriefOf(facts), facts);

test('years computed from role dates read as computed, and the resume\'s claim as a claim', () => {
    assert.equal(
        lines({ total_experience_years: 9.24, total_experience_source: 'role_dates', stated_experience_years: 7 }),
        'computed_experience_years: 9.2 (role dates)\nresume_states_years: 7 (a claim, not a measurement)',
    );
});

test('a total that is only the resume\'s own claim is NEVER labelled computed (source stated): the claim line alone', () => {
    const out = lines({ total_experience_years: 7, total_experience_source: 'stated', stated_experience_years: 7 });
    assert.equal(out, 'resume_states_years: 7 (a claim, not a measurement)');
    assert.doesNotMatch(out, /computed_experience_years/);
});

test('a total the parsing model estimated is not a measurement either: no computed line', () => {
    const out = lines({ total_experience_years: 6, total_experience_source: 'model' });
    assert.equal(out, '');
    assert.equal(lines({ total_experience_years: 6, total_experience_source: 'model', stated_experience_years: 5 }), 'resume_states_years: 5 (a claim, not a measurement)');
});

test('a bare total with no provenance is not called computed', () => {
    assert.doesNotMatch(lines({ total_experience_years: 3.4 }), /computed_experience_years/);
});

test('internship months are named inside the brackets, so "about five years" is not read as all full-time', () => {
    assert.equal(
        lines({ total_experience_years: 5.2, total_experience_source: 'role_dates', internship_months: 8 }),
        'computed_experience_years: 5.2 (role dates; includes 8 months of internships)',
    );
    assert.equal(
        lines({ total_experience_years: 5.2, total_experience_source: 'role_dates', internship_months: 1 }),
        'computed_experience_years: 5.2 (role dates; includes 1 month of internships)',
    );
    assert.equal(
        lines({ total_experience_years: 5.2, total_experience_source: 'role_dates', internship_months: 0 }),
        'computed_experience_years: 5.2 (role dates)',
    );
});

test('no figure at all, and junk, add nothing', () => {
    assert.equal(yearsLinesForLens(null, {}), '');
    assert.equal(yearsLinesForLens(undefined), '');
    assert.equal(lines({}), '');
});

test('called with the brief alone (the old signature) it still names role-dates totals', () => {
    assert.equal(
        yearsLinesForLens({ computed: 9.2, from: 'role dates', resume_claims: 7 }),
        'computed_experience_years: 9.2 (role dates)\nresume_states_years: 7 (a claim, not a measurement)',
    );
});

// ── normaliseLens ───────────────────────────────────────────────────────────

const FULL = {
    ownership_arc: 'They owned the payments service for four years.',
    domain_proximity: 'Fintech backend; close to this role.',
    craft_signals: 'Cut p99 latency from 800ms to 120ms.',
    experience_profile: 'Hands-on, two long tenures.',
    trajectory: 'Scope widened from engineer to staff.',
    hm_flag: 'Ask what they owned on the on-call rota.',
};

test('the six lens fields are exactly these, in this order', () => {
    assert.deepEqual([...LENS_FIELDS], ['ownership_arc', 'domain_proximity', 'craft_signals', 'experience_profile', 'trajectory', 'hm_flag']);
});

test('an array, a {results:[...]} wrapper and a bare object all normalise to the same six-key object', () => {
    assert.deepEqual(normaliseLens([FULL]), FULL);
    assert.deepEqual(normaliseLens({ results: [FULL] }), FULL);
    assert.deepEqual(normaliseLens(FULL), FULL);
});

test('extra keys the model sent (file_name, red_flag_notes, score) never reach the stored lens', () => {
    const out = normaliseLens({ ...FULL, file_name: 'x.pdf', red_flag_notes: 'passive language', score: 99, injected: 'hi' });
    assert.deepEqual(Object.keys(out), [...LENS_FIELDS]);
    for (const k of ['file_name', 'red_flag_notes', 'score', 'injected']) assert.ok(!(k in out), k);
});

test('a non-string value leaves its key absent instead of rendering [object Object]', () => {
    const out = normaliseLens({ ...FULL, trajectory: { a: 1 }, craft_signals: ['x'], domain_proximity: 7 });
    assert.ok(!('trajectory' in out) && !('craft_signals' in out) && !('domain_proximity' in out));
    assert.equal(out.ownership_arc, FULL.ownership_arc);
});

test('a runaway field is capped at 400 characters and whitespace is collapsed', () => {
    const out = normaliseLens({ ...FULL, ownership_arc: `${'word '.repeat(1000)}` });
    assert.ok(out.ownership_arc.length <= 400);
    assert.doesNotMatch(out.ownership_arc, /\s{2}|\n/);
    assert.equal(normaliseLens({ ...FULL, trajectory: 'a\n\n b\t c' }).trajectory, 'a b c');
});

test('an all-clear hm_flag is dropped: the tile asks what to probe, and a verdict does not belong under it', () => {
    for (const text of [
        'No obvious flag — strong fit across baseline dimensions', 'None', 'none.', 'N/A', 'Nothing specific stands out.',
        '  no obvious flag  ',
    ]) {
        const out = normaliseLens({ ...FULL, hm_flag: text });
        assert.ok(!('hm_flag' in out), text);
        assert.equal(NO_FLAG_TEXT.test(text), true, text);
    }
});

test('a real probe that merely starts with "None" or "No" is kept', () => {
    for (const text of ['None of the roles mention on-call: ask who carried the pager.', 'No metrics are stated for the migration: ask for the figures.']) {
        assert.equal(normaliseLens({ ...FULL, hm_flag: text }).hm_flag, text);
        assert.equal(NO_FLAG_TEXT.test(text), false, text);
    }
});

test('non-ASCII text (a Hindi resume\'s notes) passes through unchanged', () => {
    const text = 'उन्होंने चार साल तक भुगतान सेवा संभाली।';
    assert.equal(normaliseLens({ ...FULL, ownership_arc: text }).ownership_arc, text);
});

test('nothing usable gives null, never a throw: {}, [], a string, null, a wrapper the code does not know', () => {
    for (const junk of [{}, [], 'text', null, undefined, 7, { candidates: [FULL] }, { hm_flag: 'only a probe' }, { ownership_arc: '   ' }]) {
        assert.equal(normaliseLens(junk), null, JSON.stringify(junk));
    }
});

test('the first usable object of an array wins; unusable leading entries are skipped', () => {
    assert.deepEqual(normaliseLens([null, 'x', {}, FULL]), FULL);
});
