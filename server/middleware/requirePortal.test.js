const test = require('node:test');
const assert = require('node:assert');
const requirePortal = require('./requirePortal');

function run(mw, user) {
    const res = { code: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    let called = false;
    mw({ user }, res, () => { called = true; });
    return { res, called };
}

test('allows a token from a listed portal', () => {
    const { called } = run(requirePortal('staff', 'client'), { portal: 'client' });
    assert.strictEqual(called, true);
});

test('rejects a token from another portal with 403', () => {
    const { res, called } = run(requirePortal('staff'), { portal: 'candidate' });
    assert.strictEqual(called, false);
    assert.strictEqual(res.code, 403);
});

test('rejects a legacy token without a portal with 401', () => {
    const { res, called } = run(requirePortal('staff'), { role: 'hr_admin' });
    assert.strictEqual(called, false);
    assert.strictEqual(res.code, 401);
});

test('refuses to be configured with an unknown portal', () => {
    assert.throws(() => requirePortal('admin'));
    assert.throws(() => requirePortal());
});
