const test = require('node:test');
const assert = require('node:assert/strict');
const { createCircuitBreaker, FAILURES_TO_OPEN, OPEN_MS } = require('./circuitBreaker');

// A breaker whose clock the test moves by hand. Wall-clock sleeps would make the
// reset window either untestable or a 60-second test.
const atClock = (opts = {}) => {
    const clock = { now: 0 };
    const breaker = createCircuitBreaker({ now: () => clock.now, failuresToOpen: 3, openMs: 60000, ...opts });
    return { clock, breaker };
};

const openIt = (breaker, provider, times = 3) => {
    for (let i = 0; i < times; i += 1) breaker.recordFailure(provider);
};

// gateway.test.js already covers "opens after N failures" and "the window expires"
// through the gateway. These tests pin what happens to the HALF-OPEN trial call,
// which is the state that decides whether a recovering provider is promoted back to
// first place or held at the back of the chain for another minute.

test('the failure count that opens the circuit, and the window it stays open for, are the module defaults', () => {
    assert.equal(FAILURES_TO_OPEN, 3);
    assert.equal(OPEN_MS, 60000);
    const { breaker } = atClock({ failuresToOpen: undefined, openMs: undefined });
    assert.equal(breaker.FAILURES_TO_OPEN, 3);
    assert.equal(breaker.OPEN_MS, 60000);
});

test('one failure by the half-open trial call re-opens the circuit for a FULL window', () => {
    const { clock, breaker } = atClock();
    openIt(breaker, 'deepseek');
    assert.equal(breaker.isOpen('deepseek'), true);

    clock.now = 60000;
    assert.equal(breaker.isOpen('deepseek'), false, 'the window expired: this call is eligible for the trial');
    assert.equal(breaker.tryAcquireTrial('deepseek'), true, 'and it is the one that acquires it');

    // The trial call failed. A fresh run of three failures must NOT be required —
    // the provider has just demonstrated it is still down.
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), true, 'one failure in half-open re-opens it');

    clock.now = 119999;
    assert.equal(breaker.isOpen('deepseek'), true, 'and it holds for a full openMs from the re-open');
    clock.now = 120000;
    assert.equal(breaker.isOpen('deepseek'), false);
});

test('a success by the half-open trial call closes the circuit and clears the failure count', () => {
    const { clock, breaker } = atClock();
    openIt(breaker, 'deepseek');
    clock.now = 60000;
    assert.equal(breaker.tryAcquireTrial('deepseek'), true);
    breaker.recordSuccess('deepseek');

    assert.equal(breaker.isOpen('deepseek'), false);
    // The count is cleared, not merely the window: two more failures are two, not five.
    breaker.recordFailure('deepseek');
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), false, 'two failures after a success do not reach the threshold');
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), true);
});

// Reading isOpen past the window must not consume the half-open trial. Otherwise a
// health check — or a fallback hop that gets sorted into the chain but is never
// actually invoked because an earlier hop already succeeded — would spend the one
// retry a recovering provider gets. isOpen must stay a pure read; tryAcquireTrial is
// the only thing allowed to consume the trial.

test('asking whether the circuit is open does not spend the half-open trial', () => {
    const { clock, breaker } = atClock({ failuresToOpen: 3, openMs: 1000 });
    openIt(breaker, 'deepseek');
    clock.now = 1001;

    // Two readers ask. Neither of them makes a call.
    breaker.isOpen('deepseek');
    breaker.isOpen('deepseek');

    // The trial must still be available to whoever actually calls.
    assert.equal(breaker.tryAcquireTrial('deepseek'), true,
        'a reader consumed the trial credit without making a call');
    assert.equal(breaker.tryAcquireTrial('deepseek'), false,
        'only one caller may hold the trial at a time');
});

test('a caller that acquires the trial and fails re-opens for a full window', () => {
    const { clock, breaker } = atClock({ failuresToOpen: 3, openMs: 1000 });
    openIt(breaker, 'deepseek');
    clock.now = 1001;
    assert.equal(breaker.tryAcquireTrial('deepseek'), true);
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), true);
    clock.now = 1501;
    assert.equal(breaker.isOpen('deepseek'), true, 'half the window is not enough');
});

test('continuous failing traffic still reaches half-open once the window elapses from the OPENING failure', () => {
    // recordFailure must re-arm openedAt only on the closed->open transition, not on
    // every failure at/above the threshold. Under an unbroken stream of failures (e.g. a
    // provider that is down and keeps getting retried), openedAt would otherwise keep
    // sliding forward with "now", the reset window would never elapse, and half-open
    // would be unreachable.
    const { clock, breaker } = atClock();
    openIt(breaker, 'deepseek'); // 3 failures at t=0: opens here, once.

    // Keep failing every 5ms, well past when the window should have expired
    // relative to the OPENING failure (t=0), and well past it many times over.
    for (clock.now = 5; clock.now <= 300000; clock.now += 5) {
        breaker.recordFailure('deepseek');
    }

    // The window (60000ms) elapsed relative to the failure that opened the
    // circuit long ago. isOpen must report false (half-open trial allowed)
    // instead of staying open forever because every failure kept pushing
    // openedAt out to "now".
    assert.equal(breaker.isOpen('deepseek'), false, 'half-open must be reachable under continuous failing traffic');
});

test('a failure that arrives while already open does not change WHEN the circuit first opened', () => {
    const { clock, breaker } = atClock();
    clock.now = 1000;
    openIt(breaker, 'deepseek'); // opens at t=1000
    assert.equal(breaker.isOpen('deepseek'), true);

    clock.now = 1000 + 60000 - 1;
    // A failure while already open must not push the open-since time forward.
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), true, 'still inside the window measured from t=1000');

    clock.now = 1000 + 60000;
    assert.equal(breaker.isOpen('deepseek'), false, 'window elapsed from the OPENING failure at t=1000, not the later one');
});

test('the opening threshold is unchanged: it still takes exactly failuresToOpen consecutive failures', () => {
    const { breaker } = atClock();
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), false, 'one failure does not open it');
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), false, 'two failures do not open it');
    breaker.recordFailure('deepseek');
    assert.equal(breaker.isOpen('deepseek'), true, 'the third consecutive failure opens it');
});

test('one provider failing does not open another — the state is per provider', () => {
    const { breaker } = atClock();
    openIt(breaker, 'deepseek');
    assert.equal(breaker.isOpen('deepseek'), true);
    assert.equal(breaker.isOpen('groq'), false);
    assert.equal(breaker.isOpen('kimi'), false);
});

test('a success between failures resets the run — the threshold counts CONSECUTIVE failures', () => {
    const { breaker } = atClock();
    breaker.recordFailure('groq');
    breaker.recordFailure('groq');
    breaker.recordSuccess('groq');
    breaker.recordFailure('groq');
    breaker.recordFailure('groq');
    assert.equal(breaker.isOpen('groq'), false, 'four failures, but never three in a row');
});
