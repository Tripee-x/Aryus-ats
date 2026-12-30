const test = require('node:test');
const assert = require('node:assert/strict');
const { ruleIsConsidered } = require('./ruleScope');

test('a scored rule counts only with a positive weight', () => {
    assert.equal(ruleIsConsidered({ type: 'p0', weight: 20 }), true);
    assert.equal(ruleIsConsidered({ type: 'p0', weight: 0 }), false);
    assert.equal(ruleIsConsidered({ type: 'baseline', weight: null }), true, 'a v1 unweighted check still counts');
    assert.equal(ruleIsConsidered({ type: 'baseline' }), true, 'no weight key at all: unweighted, counts');
    assert.equal(ruleIsConsidered({ type: 'p0', weight: '0' }), false);
});

test('a mandatory check always counts, whatever its weight', () => {
    assert.equal(ruleIsConsidered({ type: 'baseline', hard_filter: true, weight: null }), true);
    assert.equal(ruleIsConsidered({ type: 'baseline', hardFilter: true, weight: 0 }), true);
});

test('a risk check counts even at penalty 0 — it still routes to a human', () => {
    assert.equal(ruleIsConsidered({ type: 'red_flag', weight: null, score_penalty: 0 }), true);
});

test('disabled never counts, regardless of type or weight', () => {
    assert.equal(ruleIsConsidered({ type: 'p0', weight: 50, status: 'disabled' }), false);
    assert.equal(ruleIsConsidered({ type: 'baseline', hard_filter: true, status: 'disabled' }), false);
    assert.equal(ruleIsConsidered({ type: 'red_flag', status: 'disabled' }), false);
});

test('junk never counts and never throws', () => {
    assert.equal(ruleIsConsidered(null), false);
    assert.equal(ruleIsConsidered('P1'), false);
});

// ── Interview probes ─────────────────────────────────────────────────────────

const { isInterviewProbe, INTERVIEW_PROBE_TYPE } = require('./ruleScope');

test('an interview probe is recognised in both rule shapes and never counts', () => {
    assert.equal(INTERVIEW_PROBE_TYPE, 'interview_probe');
    assert.equal(isInterviewProbe({ type: 'interview_probe' }), true);
    assert.equal(isInterviewProbe({ type: ' Interview_Probe ' }), true, 'a row typed by hand still reads as a probe');
    assert.equal(isInterviewProbe({ type: 'p0' }), false);
    assert.equal(isInterviewProbe(null), false);
    assert.equal(isInterviewProbe('interview_probe'), false);

    // Never weighted, never a gate, never a penalty: whatever else the row says, it does not count.
    assert.equal(ruleIsConsidered({ type: 'interview_probe', weight: null }), false);
    assert.equal(ruleIsConsidered({ type: 'interview_probe', weight: 20 }), false, 'a weight on a probe is ignored');
    assert.equal(ruleIsConsidered({ type: 'interview_probe', hard_filter: true }), false, 'a probe is never a gate');
    assert.equal(ruleIsConsidered({ type: 'interview_probe', hardFilter: true }), false);
});
