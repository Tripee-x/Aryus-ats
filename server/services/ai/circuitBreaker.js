/**
 * Per-provider circuit breaker.
 *
 * Counts CONSECUTIVE failures per provider. At `failuresToOpen` the circuit
 * opens for `openMs`; while open, gateway.js tries that provider LAST in a
 * failover chain rather than first. It is never skipped outright: with no
 * fallback configured, refusing every call for a minute on the strength of a
 * few failures would be worse than trying. A success closes the circuit and
 * resets the count; the open window expiring makes it half-open — the next
 * call may try, and its outcome decides.
 *
 * FAILURES_TO_OPEN and OPEN_MS live here and nowhere else.
 *
 * isOpen() is a PURE read — asking it must never change what the next caller
 * gets. If reading past the window also closed the circuit, a health check, or
 * a fallback hop that gateway.js sorts into the chain but never invokes because
 * an earlier hop already succeeded, would spend the single retry a recovering
 * provider gets. tryAcquireTrial() is the only thing that consumes it, and it
 * does so only for the caller that actually calls it.
 */

'use strict';

const FAILURES_TO_OPEN = 3;
const OPEN_MS = 60000;

function createCircuitBreaker({ now = () => Date.now(), failuresToOpen = FAILURES_TO_OPEN, openMs = OPEN_MS } = {}) {
  const state = new Map(); // provider -> { failures, openedAt, trialClaimed }

  const entry = (provider) => {
    if (!state.has(provider)) state.set(provider, { failures: 0, openedAt: null, trialClaimed: false });
    return state.get(provider);
  };

  // Shared by isOpen and recordFailure so both agree on what "still fully
  // open" means without isOpen ever having to mutate anything to make it so.
  function withinOpenWindow(e) {
    return !!e && e.openedAt !== null && now() - e.openedAt < openMs;
  }

  function isOpen(provider) {
    return withinOpenWindow(state.get(provider));
  }

  // The explicit, single-use handoff for the half-open trial. Returns true at
  // most once per open window — for whichever caller asks first once the
  // window has elapsed — and false for every other caller until that trial's
  // outcome (recordFailure or recordSuccess) settles the window one way or
  // the other. A provider that was never opened has no trial to gate: there
  // is nothing rationing it, so it is simply available.
  function tryAcquireTrial(provider) {
    const e = state.get(provider);
    if (!e || e.openedAt === null) return true;
    if (withinOpenWindow(e)) return false; // still fully open — no trial yet
    if (e.trialClaimed) return false; // another caller already holds it
    e.trialClaimed = true;
    return true;
  }

  function recordFailure(provider) {
    const e = entry(provider);
    e.failures += 1;
    if (e.failures < failuresToOpen) return;
    // Two cases (re)arm the window from THIS failure: crossing the threshold
    // from closed (openedAt is still null), or the outcome of a claimed
    // half-open trial — it just proved the provider is still down, so it
    // re-opens for a FULL window rather than demanding a fresh run of
    // failuresToOpen. Any other failure lands on an already-open circuit
    // whose trial nobody claimed (continuous failing traffic with no
    // tryAcquireTrial in between) — recording it must not push the
    // open-since timestamp forward, or the reset window measured against
    // "now" would never elapse and half-open would be unreachable.
    if (e.openedAt === null || e.trialClaimed) {
      e.openedAt = now();
      e.trialClaimed = false;
    }
  }

  function recordSuccess(provider) {
    state.set(provider, { failures: 0, openedAt: null, trialClaimed: false });
  }

  return { isOpen, tryAcquireTrial, recordFailure, recordSuccess, FAILURES_TO_OPEN: failuresToOpen, OPEN_MS: openMs };
}

module.exports = { createCircuitBreaker, FAILURES_TO_OPEN, OPEN_MS };
