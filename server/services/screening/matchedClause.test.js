const test = require('node:test');
const assert = require('node:assert/strict');

const {
    MATCHED_CLAUSES, normalizeMatchedClause, clauseAgreement, clauseExcerptOf, CLAUSE_AGREEMENT,
} = require('./matchedClause');

test('the three clauses are pass, partial and fails', () => {
    assert.deepEqual([...MATCHED_CLAUSES], ['pass', 'partial', 'fails']);
});

test('normalizeMatchedClause reads the model wording, and nothing else', () => {
    for (const [raw, want] of [
        ['pass', 'pass'], ['PASS', 'pass'], [' passes ', 'pass'], ['met', 'pass'],
        ['partial', 'partial'], ['Partly', 'partial'], ['partially met', 'partial'],
        ['fails', 'fails'], ['fail', 'fails'], ['FAILS', 'fails'], ['fails if', 'fails'], ['not_met', 'fails'],
    ]) assert.equal(normalizeMatchedClause(raw), want, String(raw));
    for (const raw of [undefined, null, '', '  ', 'needs_review', 'maybe', 7, {}, []]) {
        assert.equal(normalizeMatchedClause(raw), null, JSON.stringify(raw));
    }
});

test('a verdict and its matched clause agree, differ by a notch, or contradict', () => {
    const A = CLAUSE_AGREEMENT;
    assert.equal(clauseAgreement('pass', 'pass'), A.AGREES);
    assert.equal(clauseAgreement('partial', 'partial'), A.AGREES);
    assert.equal(clauseAgreement('fail', 'fails'), A.AGREES);
    // One notch on fail < partial < pass: a shading difference, the same call the two-pass
    // reconciler makes (escalation.js), never a dispute.
    assert.equal(clauseAgreement('pass', 'partial'), A.ONE_NOTCH);
    assert.equal(clauseAgreement('partial', 'pass'), A.ONE_NOTCH);
    assert.equal(clauseAgreement('partial', 'fails'), A.ONE_NOTCH);
    assert.equal(clauseAgreement('fail', 'partial'), A.ONE_NOTCH);
    // Opposite ends: the verdict says the resume met the bar and the clause says it hit
    // the failing pattern, or the reverse.
    assert.equal(clauseAgreement('pass', 'fails'), A.CONTRADICTS);
    assert.equal(clauseAgreement('fail', 'pass'), A.CONTRADICTS);
});

test('nothing to compare when the clause is absent or the verdict is undecided', () => {
    const A = CLAUSE_AGREEMENT;
    assert.equal(clauseAgreement('pass', undefined), A.NONE, 'an old verdict has no clause');
    assert.equal(clauseAgreement('pass', 'garbage'), A.NONE);
    assert.equal(clauseAgreement('needs_review', 'fails'), A.NONE, 'an undecided verdict has nothing to contradict');
});

test('clauseExcerptOf is one short line of text, never an object', () => {
    assert.equal(clauseExcerptOf('  owned   the schema\n end to end '), 'owned the schema end to end');
    assert.equal(clauseExcerptOf(null), '');
    assert.equal(clauseExcerptOf({}), '');
    assert.equal(clauseExcerptOf(['a']), '');
    const long = clauseExcerptOf('word '.repeat(200));
    assert.ok(long.length <= 160, String(long.length));
    assert.ok(long.endsWith('...'));
});
