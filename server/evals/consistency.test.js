// Pinned: this file checks conversion arithmetic written at 83 and 11.5, not the
// default rate, which utils/money.test.js owns.
process.env.USD_INR_RATE = '83';
process.env.CNY_INR_RATE = '11.5';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    main, planConsistency, liveRefusals, computeMetrics, metricsForApplication, runLive, istHour, isPeakIst,
    LIVE_MIN_BALANCE_INR,
} = require('./consistency');
const { FORCED_RESCORE_WINDOW_MS } = require('../services/screening/scoreReuse');

const flash = () => ({ provider: 'deepseek', model: 'deepseek-flash' });
const OFF_PEAK_IST = new Date('2026-09-29T20:00:00Z'); // 01:30 IST
const PEAK_IST = new Date('2026-09-29T06:00:00Z');     // 11:30 IST

const capture = () => {
    const out = []; const err = [];
    return { out, err, io: { log: (s) => out.push(String(s)), err: (s) => err.push(String(s)) } };
};

// A fetch that fails the test if anything calls it, plus deps that do the same.
function trapNetwork(t) {
    const calls = [];
    const realFetch = global.fetch;
    global.fetch = (...a) => { calls.push(a); throw new Error('network call in a dry run'); };
    t.after(() => { global.fetch = realFetch; });
    return calls;
}
const trapDeps = (extra = {}) => {
    const hit = [];
    const trap = (name) => async () => { hit.push(name); throw new Error(`${name} must not be called`); };
    return {
        hit,
        deps: {
            now: () => OFF_PEAK_IST, policyFor: flash, windowMs: FORCED_RESCORE_WINDOW_MS,
            fetchBalance: trap('fetchBalance'), listApplications: async () => ['a1', 'a2', 'a3'],
            get db() { hit.push('db'); throw new Error('db must not be read'); },
            get processATSScore() { hit.push('processATSScore'); throw new Error('scoring must not be called'); },
            loadEnv: () => { hit.push('loadEnv'); },
            ...extra,
        },
    };
};

// ─── dry run ─────────────────────────────────────────────────────────────────

test('the default is a dry run: it prints the plan and cost, exits 0 and makes no call of any kind', async (t) => {
    const calls = trapNetwork(t);
    const { hit, deps } = trapDeps();
    const c = capture();
    const code = await main(['--job', 'j1', '--n', '5'], deps, c.io);
    assert.equal(code, 0);
    assert.deepEqual(calls, [], 'global fetch was called');
    assert.deepEqual(hit, [], 'a balance, db, scoring or env-loading dependency was touched');
    const text = c.out.join('\n');
    assert.match(text, /DRY RUN/);
    assert.match(text, /3 application\(s\) x 5 forced re-scores = 15 scoring runs/);
    assert.match(text, /cost estimate: 15 applications/);
    assert.match(text, /no model call/);
});

test('a dry run with --apps needs no listing and no database at all', async (t) => {
    trapNetwork(t);
    const { hit, deps } = trapDeps({ listApplications: async () => { throw new Error('should not list'); } });
    const c = capture();
    assert.equal(await main(['--apps', 'x1,x2', '--n', '3', '--limit', '1'], deps, c.io), 0);
    assert.match(c.out.join('\n'), /1 application\(s\) x 3 forced re-scores = 3 scoring runs/);
    assert.deepEqual(hit, []);
});

test('--live is not implied by --max-inr: a dry run ignores the cap and still spends nothing', async (t) => {
    trapNetwork(t);
    const { hit, deps } = trapDeps();
    assert.equal(await main(['--job', 'j', '--max-inr', '500'], deps, capture().io), 0);
    assert.deepEqual(hit, []);
});

test('the plan says the runs of one application are a forced re-score window apart', () => {
    const plan = planConsistency({ applicationIds: ['a', 'b'], n: 5, at: OFF_PEAK_IST, policyFor: flash, windowMs: FORCED_RESCORE_WINDOW_MS });
    assert.equal(plan.scoringRuns, 10);
    assert.equal(plan.minWallMs, 4 * FORCED_RESCORE_WINDOW_MS);
    assert.equal(plan.estimate.calls, 10 * 4); // lens + score + two second-opinion passes per run
});

test('no arguments prints usage and exits 2', async () => {
    const c = capture();
    assert.equal(await main([], trapDeps().deps, c.io), 2);
    assert.match(c.err.join(''), /usage/);
});

// ─── live guards ─────────────────────────────────────────────────────────────

const planOf = (apps = 2, n = 5, at = OFF_PEAK_IST) => planConsistency({
    applicationIds: Array.from({ length: apps }, (_, i) => `a${i}`), n, at, policyFor: flash, windowMs: FORCED_RESCORE_WINDOW_MS,
});
const balance = (inr) => { const f = async () => { f.calls += 1; return inr; }; f.calls = 0; return f; };

test('the IST window: 09:00 up to 23:00 is peak, the rest is not', () => {
    assert.equal(istHour(new Date('2026-09-29T03:30:00Z')), 9);
    assert.equal(isPeakIst(new Date('2026-09-29T03:29:00Z')), false); // 08:59 IST
    assert.equal(isPeakIst(new Date('2026-09-29T03:30:00Z')), true);  // 09:00 IST
    assert.equal(isPeakIst(new Date('2026-09-29T17:29:00Z')), true);  // 22:59 IST
    assert.equal(isPeakIst(new Date('2026-09-29T17:30:00Z')), false); // 23:00 IST
});

test('live without --max-inr is refused, and the balance is not even read', async () => {
    const f = balance(5000);
    const r = await liveRefusals({ args: { live: true }, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: f });
    assert.ok(r.some((m) => /--max-inr/.test(m)));
    assert.equal(f.calls, 0);
});

test('live during the IST day is refused unless --allow-peak', async () => {
    const f = balance(5000);
    const refused = await liveRefusals({ args: { live: true, 'max-inr': '500' }, plan: planOf(2, 5, PEAK_IST), at: PEAK_IST, fetchBalance: f });
    assert.ok(refused.some((m) => /IST/.test(m)));
    assert.equal(f.calls, 0);
    const allowed = await liveRefusals({ args: { live: true, 'max-inr': '500', 'allow-peak': true }, plan: planOf(2, 5, PEAK_IST), at: PEAK_IST, fetchBalance: f });
    assert.deepEqual(allowed, []);
});

test('an estimate above the cap is refused', async () => {
    const f = balance(5000);
    const r = await liveRefusals({ args: { live: true, 'max-inr': '0.01' }, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: f });
    assert.ok(r.some((m) => /above --max-inr/.test(m)));
    assert.equal(f.calls, 0);
});

test('a balance below Rs 250 is refused; exactly Rs 250 is allowed', async () => {
    const args = { live: true, 'max-inr': '500' };
    const low = await liveRefusals({ args, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: balance(LIVE_MIN_BALANCE_INR - 0.01) });
    assert.ok(low.some((m) => /below the ₹250\.00 minimum/.test(m)));
    const ok = await liveRefusals({ args, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: balance(LIVE_MIN_BALANCE_INR) });
    assert.deepEqual(ok, []);
});

// Rupees everywhere; the old dollar flag still works, converted, with a deprecation warning.
test('the old --max-usd flag is still read, converted to rupees, and refusal messages are in rupees', async () => {
    require('../utils/money')._resetDeprecationWarnings();
    const realWarn = console.warn; const warnings = [];
    console.warn = (m) => warnings.push(m);
    try {
        const r = await liveRefusals({ args: { live: true, 'max-usd': '0.0001' }, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: balance(5000) });
        assert.ok(r.some((m) => /above --max-inr ₹0\.0083/.test(m)), r.join(' | '));
        assert.ok(r.every((m) => !m.includes('$')), 'no dollar sign in a refusal');
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /--max-usd is deprecated/);
        const ok = await liveRefusals({ args: { live: true, 'max-usd': '10' }, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: balance(5000) });
        assert.deepEqual(ok, [], 'Rs 830 is a workable cap');
    } finally { console.warn = realWarn; }
});

test('a low balance is refused in rupees', async () => {
    const r = await liveRefusals({ args: { live: true, 'max-inr': '500' }, plan: planOf(), at: OFF_PEAK_IST, fetchBalance: balance(100) });
    assert.match(r[0], /balance ₹100\.00 is below the ₹250\.00 minimum/);
});

test('an unreadable balance refuses rather than guessing', async () => {
    const r = await liveRefusals({
        args: { live: true, 'max-inr': '500' }, plan: planOf(), at: OFF_PEAK_IST,
        fetchBalance: async () => { throw new Error('timeout'); },
    });
    assert.match(r[0], /could not read the DeepSeek balance/);
});

test('--n outside 2..10 is refused', async () => {
    for (const n of [1, 11, 2.5]) {
        const r = await liveRefusals({ args: { live: true, 'max-inr': '5000' }, plan: planOf(1, n), at: OFF_PEAK_IST, fetchBalance: balance(5000) });
        assert.ok(r.some((m) => /--n must be/.test(m)), `n=${n}`);
    }
});

test('a refused live run through main scores nothing and exits 2', async () => {
    const { hit, deps } = trapDeps({ now: () => PEAK_IST, loadEnv: () => {} });
    const c = capture();
    const code = await main(['--job', 'j', '--live', '--max-inr', '500'], deps, c.io);
    assert.equal(code, 2);
    assert.match(c.err.join('\n'), /refused: .*IST/);
    assert.deepEqual(hit, []);
});

// ─── live loop (stubbed: no model) ───────────────────────────────────────────

test('the live loop forces every run and waits out the forced re-score window between them', async () => {
    let clock = new Date('2026-09-29T20:00:00Z').getTime();
    const sleeps = [];
    const logRows = [];
    const forcedCalls = [];
    const verdictsByScore = { s1: { r1: 'PASS' }, s2: { r1: 'PASS' }, s3: { r1: 'FAIL' } };
    const scores = { s1: 80, s2: 82, s3: 40 };
    const bands = { s1: 'Strong', s2: 'Strong', s3: 'Reject' };
    let k = 0;
    const deps = {
        now: () => new Date(clock),
        sleep: async (ms) => { sleeps.push(ms); clock += ms; },
        windowMs: FORCED_RESCORE_WINDOW_MS,
        db: {
            activityLog: {
                findFirst: async () => logRows[logRows.length - 1] || null,
                create: async ({ data }) => { logRows.push({ ...data, createdAt: new Date(clock) }); },
            },
            candidateScore: {
                findUnique: async ({ where }) => ({
                    id: where.id, overallScore: scores[where.id], classification: bands[where.id],
                    evidence: Object.entries(verdictsByScore[where.id]).map(([ruleId, verdict]) => ({ ruleId, verdict })),
                }),
            },
        },
        processATSScore: async (id, opts) => { forcedCalls.push(opts); k += 1; return { status: 'scored', scoreId: `s${k}` }; },
    };
    const lines = [];
    const { runsByApp, errors } = await runLive({ plan: { applicationIds: ['app-1'], n: 3 }, deps, log: (l) => lines.push(l) });
    assert.deepEqual(errors, {});
    assert.deepEqual(forcedCalls, [{ force: true }, { force: true }, { force: true }]);
    assert.equal(sleeps.length, 2, 'no wait before the first run, one before each later run');
    assert.ok(sleeps.every((ms) => ms >= FORCED_RESCORE_WINDOW_MS), 'each wait covers the whole window');
    assert.deepEqual(runsByApp['app-1'].map((r) => r.score), [80, 82, 40]);
    assert.equal(logRows.length, 3);
});

test('a replayed (reused) score is not counted as a run and stops that application', async () => {
    const deps = {
        now: () => new Date(0), sleep: async () => {}, windowMs: FORCED_RESCORE_WINDOW_MS,
        db: { activityLog: { findFirst: async () => null, create: async () => {} }, candidateScore: { findUnique: async () => null } },
        processATSScore: async () => ({ status: 'scored', reused: true, scoreId: 'old' }),
    };
    const { runsByApp, errors } = await runLive({ plan: { applicationIds: ['x'], n: 3 }, deps, log: () => {} });
    assert.deepEqual(runsByApp, {});
    assert.match(errors.x, /replayed/);
});

// ─── metric maths on a synthetic set of runs ────────────────────────────────

const run = (score, band, verdicts) => ({ score, band, verdicts });

test('score min, max, mean and sample stdev', () => {
    // scores 70, 72, 74, 76, 78: mean 74, squared deviations 16+4+0+4+16 = 40, sample variance 10.
    const m = metricsForApplication([70, 72, 74, 76, 78].map((s) => run(s, 'Partial', {})));
    assert.equal(m.scoreMin, 70);
    assert.equal(m.scoreMax, 78);
    assert.equal(m.scoreRange, 8);
    assert.equal(m.scoreMean, 74);
    assert.equal(m.scoreStdev, 3.16); // sqrt(10)
});

test('band flips count changes between consecutive runs; bandFlipped says whether more than one band appeared', () => {
    const m = metricsForApplication([
        run(80, 'Strong', {}), run(60, 'Partial', {}), run(82, 'Strong', {}), run(81, 'Strong', {}),
    ]);
    assert.equal(m.bandFlips, 2);
    assert.equal(m.bandFlipped, true);
    assert.deepEqual(m.bands.sort(), ['Partial', 'Strong']);
    const stable = metricsForApplication([run(80, 'Strong', {}), run(81, 'Strong', {})]);
    assert.equal(stable.bandFlips, 0);
    assert.equal(stable.bandFlipped, false);
});

test('rule agreement is the share of runs giving the most common verdict', () => {
    const m = metricsForApplication([
        run(1, 'x', { r1: 'PASS', r2: 'PASS' }),
        run(1, 'x', { r1: 'PASS', r2: 'FAIL' }),
        run(1, 'x', { r1: 'PASS', r2: 'PASS' }),
        run(1, 'x', { r1: 'PASS', r2: 'PARTIAL' }),
    ]);
    assert.equal(m.rules.r1.agreement, 1);
    assert.equal(m.rules.r2.agreement, 0.5); // PASS x2 of 4
    assert.equal(m.ruleAgreementMean, 0.75);
});

test('a rule seen in only one run has no agreement to report', () => {
    const m = metricsForApplication([run(1, 'x', { only: 'PASS' }), run(1, 'x', {})]);
    assert.deepEqual(m.rules, {});
    assert.equal(m.ruleAgreementMean, null);
});

test('summary pools across applications', () => {
    const m = computeMetrics({
        // stdev 0, rules stable
        A: [run(50, 'Partial', { r1: 'PASS' }), run(50, 'Partial', { r1: 'PASS' }), run(50, 'Partial', { r1: 'PASS' })],
        // scores 10, 20, 30: stdev 10, band flips once, r1 agrees 2/3
        B: [run(10, 'Reject', { r1: 'FAIL' }), run(20, 'Reject', { r1: 'FAIL' }), run(30, 'Partial', { r1: 'PASS' })],
    });
    const s = m.summary;
    assert.equal(s.applications, 2);
    assert.equal(s.pooledScoreStdev, 7.07);  // sqrt((0 + 100) / 2)
    assert.equal(s.maxScoreRange, 20);
    assert.equal(s.applicationsWithBandFlip, 1);
    assert.equal(s.bandFlipRate, 0.5);
    assert.equal(s.totalBandFlips, 1);
    assert.equal(s.ruleVerdictAgreementMean, 0.833); // (1 + 2/3) / 2
    assert.equal(s.fullyStableRuleShare, 0.5);
    assert.deepEqual(m.perRule.r1, { applications: 2, agreementMean: 0.833 });
});
