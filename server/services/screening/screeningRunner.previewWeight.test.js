// The weighted years floor is a hard requirement that also holds marks (ruleScope.isScoredRule), and the compile
// normalises it to 100 together with the other scored rules. previewWeightChange must therefore count it in the pool:
// renormalising only the other rules to 100 on top of the floor's own 30 would preview a scale of 130. The floor's weight
// is the compile's (rubricOverlay never lets a row edit move it), so it stays put and the other rules share what is left.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { previewWeightChange } = require('./screeningRunner');

const row = (over = {}) => ({ id: over.ruleId, type: 'p0', status: 'active', hardFilter: false, weight: 0, fieldTarget: null, ...over });
const floor = (weight = 30) => row({
    ruleId: 'HF-MIN-YEARS-4', type: 'baseline', hardFilter: true, weight, fieldTarget: 'total_experience_years',
});
const sum = (list) => list.reduce((a, r) => a + r.weight, 0);
const byId = (preview) => Object.fromEntries(preview.after.map((r) => [r.ruleId, r.weight]));

test('a weight edit never pushes the scale past 100 when the years floor holds 30', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 35 }), row({ ruleId: 'P2', weight: 35 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', weight: 50 }]);
    assert.equal(preview.totalAfter, 100);
    assert.equal(sum(preview.after), 100);
    const after = byId(preview);
    assert.equal(after['HF-MIN-YEARS-4'], 30, 'the floor keeps the compile\'s weight');
    assert.equal(after.P1 + after.P2, 70);
    assert.equal(after.P1, 41, 'P1 asked for 50 against 35: 50/85 of the 70 points left');
    assert.equal(after.P2, 29);
});

test('disabling a rule redistributes over the points the floor leaves, not over 100', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 30 }), row({ ruleId: 'P2', weight: 20 }), row({ ruleId: 'P3', weight: 20 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', status: 'disabled' }]);
    assert.equal(preview.totalAfter, 100);
    const after = byId(preview);
    assert.equal(after.P2, 35);
    assert.equal(after.P3, 35);
    assert.deepEqual(preview.droppedOut, [{ ruleId: 'P1', weightBefore: 30, weight: 0, reason: 'disabled' }]);
});

test('the floor itself is not reported as changed or dropped by an edit elsewhere', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 35 }), row({ ruleId: 'P2', weight: 35 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'P2', weight: 35 }]);
    assert.equal(preview.changed, false);
    assert.deepEqual(preview.droppedOut, []);
    const fl = preview.after.find((r) => r.ruleId === 'HF-MIN-YEARS-4');
    assert.equal(fl.weight, fl.weightBefore);
});

test('an edit that asks for another weight on the floor cannot move it (the overlay would ignore it)', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 70 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'HF-MIN-YEARS-4', weight: 60 }]);
    assert.equal(byId(preview)['HF-MIN-YEARS-4'], 30);
    assert.equal(preview.totalAfter, 100);
});

test('an edit that touches no weight reports the pool including the floor, at the stored total', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 35 }), row({ ruleId: 'P2', weight: 35 }), row({ ruleId: 'RF1', type: 'red_flag', weight: null })];
    const preview = previewWeightChange(rules, [{ ruleId: 'RF1', scorePenalty: 9 }]);
    assert.equal(preview.changed, false);
    assert.equal(preview.totalBefore, 100);
    assert.equal(preview.totalAfter, 100);
});

test('a legacy years gate with no weight is a plain gate: outside the pool, as before', () => {
    const gate = row({ ruleId: 'R1', type: 'baseline', hardFilter: true, weight: null, fieldTarget: 'total_experience_years' });
    const rules = [gate, row({ ruleId: 'P1', weight: 60 }), row({ ruleId: 'P2', weight: 40 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'P1', weight: 80 }]);
    assert.ok(!preview.after.some((r) => r.ruleId === 'R1'));
    assert.equal(preview.totalAfter, 100);
});

test('a non-years knockout with a stray weight is still never drawn into the pool', () => {
    const gate = row({ ruleId: 'R2', type: 'baseline', hardFilter: true, weight: 10, fieldTarget: 'certifications' });
    const preview = previewWeightChange([gate, row({ ruleId: 'P1', weight: 100 })], [{ ruleId: 'P1', weight: 80 }]);
    assert.ok(!preview.after.some((r) => r.ruleId === 'R2'));
    assert.equal(preview.totalAfter, 100);
});

test('when the floor is turned off as a knockout it joins the ordinary pool and shares the scale', () => {
    const rules = [floor(30), row({ ruleId: 'P1', weight: 70 })];
    const preview = previewWeightChange(rules, [{ ruleId: 'HF-MIN-YEARS-4', hardFilter: false }]);
    assert.equal(preview.totalAfter, 100);
    assert.equal(byId(preview)['HF-MIN-YEARS-4'], 30);
});
