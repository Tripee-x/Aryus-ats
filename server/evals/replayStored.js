#!/usr/bin/env node
'use strict';

/**
 * Zero-cost proof tool for every scoring change: rescore the applications STORED in a database through the CURRENT
 * deterministic scoring path, with the STORED model outputs standing in for the model. ZERO MODEL CALLS.
 *
 * It is evals/replayAudit.js rescore() generalised from five fixture candidates to every scored application of a job
 * in a database. The path under test is the same one (services/screening/screeningRunner.js scoreApplication, built
 * around in-memory repositories); only the loading is new:
 *
 *   rubric         the RubricVersion (+ its RubricRule rows) each application's latest score was made against,
 *                  so the maths is the frozen rubric's, not whatever was frozen since
 *   model verdicts the latest CandidateScore + its EvidenceItem rows (the verdicts and verified quotes that survived
 *                  the gates), lensJson, modelInfo, modelReportedJson: see replayAudit.js, "WHAT THE RECORDED
 *                  MODEL OUTPUT IS"
 *   resume facts   Application.resumeText and parsedResumeJson (default `--facts stored`, the facts production
 *                  re-scores from; `--facts reparse` re-parses the text with the CURRENT parser, which is what
 *                  proves a parser fix)
 *   the clock      frozen at each score's createdAt, so "present" in a role's end date means what it meant then
 *
 * STRICTLY READ-ONLY. Every statement is a SELECT, psql runs with default_transaction_read_only=on so the server
 * itself would refuse a write, and no Prisma client is created. No model provider is contacted (the keys are
 * blanked for the duration of each rescore and the model call is a stub that refuses anything but a replay).
 * ENCRYPTION_KEY is read from server/.env (parsed, never put in process.env, never printed) to decrypt the
 * encrypted columns with db/encryption.js.
 *
 * CLI (from server/):
 *   node evals/replayStored.js --db <url> --job <id> [--files <regex>] [--key <ANSWER_KEY.csv>]
 *                              [--override key=value ...] [--label name] [--facts stored|reparse]
 *                              [--anonymise] [--out <dir>] [--env <file>]
 *
 *   --db        postgres URL (read-only use). A Prisma "schema=" parameter is dropped, other parameters stay.
 *               Read-only is set per session by a SET before every query (and in PGOPTIONS), so a URL with its own
 *               libpq `options=` cannot switch it off.
 *   --job       the job whose applications are replayed. Several ids: comma separated, or `all` for every job
 *               that has at least one scored application.
 *   --files     JS regex on Application.resumeFileName; only matching applications are replayed.
 *   --key       ANSWER_KEY.csv (columns blind_file, design_score): adds Spearman, MAE, signed bias, files within
 *               +/-2 of the median, top-10 overlap and twin deltas. Matched on resumeFileName; a `twin_` file is
 *               paired with the blind file of the same name and kept out of the key metrics proper.
 *   --override  `rubric_postprocess=w3` applies the compile post-step (shared JD line, 20-point cap: rubricPostprocess.js) to the stored
 *               rubric's weights before rescoring; `p0_partial_credit=0.75` makes a partial verdict on a P0 rule earn that fraction (new scale only,
 *               measurement only). Both can ride with the overrides below.
 *   --override  scoring_config what-ifs for the NEW side only, e.g. must_have_weight_share=55 p0_threshold=72.
 *               Taking several: `--override a=1 b=2`. must_have_weight_share also rescales the two weight pools
 *               (requirements / P0 signals) relative to the rubric's own share (same value = no change); the
 *               pools keep whatever total the stored rubric had. The share must be in (0, 100). `scale_version=3` switches a
 *               frozen rubric to the new score scale (headline = computed score, no cap from a missed requirement; see
 *               scoreModel.SCORE_SCALE_VERSION) and `must_have_weight_share=level` applies the level's default share
 *               (rubricCompiler.LEVEL_MUST_HAVE_SHARE, from the job's minimum experience), so
 *               `--override scale_version=3 must_have_weight_share=level` is "what a fresh compile of this job would score".
 *   --label     names the output file: evals/out/replay-<label>.json (default: the time).
 *   --anonymise replaces file names in the output with app-<n> (use on any database holding real candidates).
 *
 * OUTPUT: evals/out/replay-<label>.json (evals/out is git-ignored): per application the OLD (stored) and NEW
 * (replayed) overallScore, p0Score, classification, capReason, redFlagPenalty and per-rule verdicts, plus a
 * summary (how many replay identical, every difference) and, with --key, the metrics for old and new.
 *
 * Requiring this file has no side effects: no database, no env read, no model.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { SCORE_SCALE_VERSION } = require('../services/screening/scoreModel');
const { applyRubricPostprocess, COMPILER_VERSION: POSTPROCESS_VERSION } = require('../services/screening/rubricPostprocess');

const SERVER_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'out');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asArray = (v) => (Array.isArray(v) ? v : []);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ── Pure metric functions ───────────────────────────────────────────────────

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

const median = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Average ranks (1-based); equal values share the mean of the ranks they span. */
function ranksOf(xs) {
    const order = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const ranks = new Array(xs.length);
    let i = 0;
    while (i < order.length) {
        let j = i;
        while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
        const avg = (i + j) / 2 + 1;
        for (let k = i; k <= j; k += 1) ranks[order[k][1]] = avg;
        i = j + 1;
    }
    return ranks;
}

/** Pearson correlation of two equal-length arrays; null when undefined (fewer than 2 points, or no spread). */
function pearson(xs, ys) {
    if (xs.length !== ys.length || xs.length < 2) return null;
    const mx = mean(xs); const my = mean(ys);
    let sxy = 0; let sxx = 0; let syy = 0;
    for (let i = 0; i < xs.length; i += 1) {
        sxy += (xs[i] - mx) * (ys[i] - my);
        sxx += (xs[i] - mx) ** 2;
        syy += (ys[i] - my) ** 2;
    }
    if (sxx === 0 || syy === 0) return null;
    return sxy / Math.sqrt(sxx * syy);
}

/** Spearman rank correlation (Pearson on average ranks, so ties are handled). */
const spearman = (xs, ys) => (xs.length === ys.length && xs.length >= 2 ? pearson(ranksOf(xs), ranksOf(ys)) : null);

/** Mean absolute error of `predicted` against `truth`. */
function meanAbsoluteError(predicted, truth) {
    if (!predicted.length || predicted.length !== truth.length) return null;
    return mean(predicted.map((p, i) => Math.abs(p - truth[i])));
}

/** Signed bias: mean of (predicted - truth). Negative = the product scores below the design score. */
function signedBias(predicted, truth) {
    if (!predicted.length || predicted.length !== truth.length) return null;
    return mean(predicted.map((p, i) => p - truth[i]));
}

/** How many scores sit within +/- `tolerance` of the median of the scores (the "pile-up" measure). */
function withinOfMedian(scores, tolerance = 2) {
    const m = median(scores);
    if (m === null) return { median: null, count: 0 };
    return { median: m, count: scores.filter((s) => Math.abs(s - m) <= tolerance).length };
}

/**
 * Size of the overlap between the top `k` by predicted score and the top `k` by truth score. Items are
 * { id, predicted, truth }. Ties are broken by id, so the answer does not depend on input order.
 */
function topKOverlap(items, k = 10) {
    const top = (field) => new Set([...items]
        .sort((a, b) => (b[field] - a[field]) || String(a.id).localeCompare(String(b.id)))
        .slice(0, k)
        .map((i) => i.id));
    const truthTop = top('truth');
    const predictedTop = top('predicted');
    return { k: Math.min(k, items.length), overlap: [...predictedTop].filter((id) => truthTop.has(id)).length };
}

const roundTo = (v, d = 3) => (v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

/** The twin pairs among `scoreByFile` (file -> score): twin_X against X, delta = twin - base. */
function twinDeltas(scoreByFile) {
    const pairs = [];
    for (const file of Object.keys(scoreByFile).sort()) {
        const m = /^twin_(.+)$/.exec(file);
        if (!m || !Object.prototype.hasOwnProperty.call(scoreByFile, m[1])) continue;
        pairs.push({ base: m[1], twin: file, baseScore: scoreByFile[m[1]], twinScore: scoreByFile[file], delta: scoreByFile[file] - scoreByFile[m[1]] });
    }
    return pairs;
}

/**
 * Metrics of one side (old or new) against the answer key.
 *
 * @param {Record<string, number|null>} scoreByFile  resumeFileName -> headline score (null/undefined = not scored)
 * @param {Record<string, number>} designByFile      blind_file -> design_score
 */
function keyMetrics(scoreByFile, designByFile) {
    const items = [];
    for (const [file, truth] of Object.entries(designByFile)) {
        const predicted = scoreByFile[file];
        if (Number.isFinite(predicted) && Number.isFinite(truth)) items.push({ id: file, predicted, truth });
    }
    const predicted = items.map((i) => i.predicted);
    const truth = items.map((i) => i.truth);
    const near = withinOfMedian(predicted, 2);
    const twins = twinDeltas(scoreByFile);
    return {
        n: items.length,
        spearman: roundTo(spearman(predicted, truth)),
        mae: roundTo(meanAbsoluteError(predicted, truth), 2),
        bias: roundTo(signedBias(predicted, truth), 2),
        withinTwoOfMedian: { median: near.median, count: near.count },
        top10Overlap: topKOverlap(items, 10),
        twins: {
            pairs: twins.length,
            maxAbsDelta: twins.length ? Math.max(...twins.map((t) => Math.abs(t.delta))) : null,
            within5: twins.filter((t) => Math.abs(t.delta) <= 5).length,
            deltas: twins,
        },
    };
}

// ── Answer key ──────────────────────────────────────────────────────────────

/** Minimal RFC 4180 CSV reader (quoted fields, doubled quotes, newlines inside quotes) -> array of row objects. */
function parseCsv(text) {
    const rows = [];
    let row = []; let field = ''; let quoted = false;
    const src = String(text).replace(/^\uFEFF/, '');
    for (let i = 0; i < src.length; i += 1) {
        const ch = src[i];
        if (quoted) {
            if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 1; } else if (ch === '"') quoted = false;
            else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && src[i + 1] === '\n') i += 1;
            row.push(field); field = '';
            if (row.length > 1 || row[0] !== '') rows.push(row);
            row = [];
        } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    const [header, ...body] = rows;
    if (!header) return [];
    return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

/** ANSWER_KEY.csv -> { designByFile: blind_file -> design_score }. */
function loadAnswerKey(file) {
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    const designByFile = {};
    for (const r of rows) {
        const design = Number(r.design_score);
        if (r.blind_file && Number.isFinite(design) && r.design_score !== '') designByFile[r.blind_file] = design;
    }
    if (!Object.keys(designByFile).length) throw new Error(`${file}: no blind_file / design_score rows found`);
    return { designByFile };
}

// ── Overrides ───────────────────────────────────────────────────────────────

/**
 * ["a=1", "b=2.5"] -> { a: 1, b: 2.5 }. Values must be numbers: scoring_config holds nothing else. The one word accepted is
 * `must_have_weight_share=level`, kept as the string "level" and resolved per job by resolveOverrides (a job's level is a fact
 * about the job, so it cannot be a single number for a run over several jobs).
 */
function parseOverrides(pairs) {
    const out = {};
    for (const pair of asArray(pairs)) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(String(pair));
        if (!m) throw new Error(`--override expects key=value, got "${pair}"`);
        if (m[1] === 'must_have_weight_share' && m[2] === 'level') { out[m[1]] = 'level'; continue; }
        // The one text override: apply the compile post-step (rubricPostprocess.js) to the STORED rubric before it is rescored.
        if (m[1] === 'rubric_postprocess') {
            if (m[2] !== POSTPROCESS_VERSION) throw new Error(`--override rubric_postprocess must be ${POSTPROCESS_VERSION}, got "${m[2]}"`);
            out[m[1]] = m[2];
            continue;
        }
        const value = Number(m[2]);
        if (!Number.isFinite(value)) throw new Error(`--override ${m[1]} must be a number, got "${m[2]}"`);
        if (m[1] === 'p0_partial_credit' && !(value > 0 && value <= 1)) throw new Error(`--override p0_partial_credit must be in (0, 1], got ${value}`);
        if (m[1] === 'scale_version' && ![2, SCORE_SCALE_VERSION].includes(value)) throw new Error(`--override scale_version must be 2 (the old scale) or 3 (the new one), got ${value}`);
        out[m[1]] = value;
    }
    return out;
}

/** The overrides with `must_have_weight_share=level` replaced by this job's level default (a number). Never mutates the input. */
function resolveOverrides(overrides, job) {
    if (!overrides || overrides.must_have_weight_share !== 'level') return overrides;
    const { levelOf, LEVEL_MUST_HAVE_SHARE } = require('../services/screening/rubricCompiler');
    const level = levelOf({ minExperience: job && job.minExperience });
    return { ...overrides, must_have_weight_share: LEVEL_MUST_HAVE_SHARE[level] };
}

/**
 * A copy of `rubric` with scoring_config values replaced (what-if). Never mutates the input.
 *
 * must_have_weight_share also moves the two weight pools, as rubricCompiler.normalizeScoredWeights lays them out
 * (scored requirements sum to the share, scored P0 signals to what is left of 100), but RELATIVE to the rubric's
 * own share so that a what-if has a clean baseline: with old = the rubric's stored share, requirement (baseline)
 * weights scale by share / old and P0 weights by (100 - share) / (100 - old). Overriding with the rubric's own
 * value therefore changes nothing and the replay is identical to the run with no override. The rubric's own
 * weights are not guaranteed to sum exactly to old / 100 - old (a stored rubric can pre-date a compiler change), and
 * scaling keeps whatever it has rather than silently re-pooling it. Only when old is missing or unusable (not a
 * number strictly between 0 and 100) is the pool re-pooled absolutely, to exactly share and 100 - share.
 * Weights live in rubricDsl.rubric_dsl.rules (what the scorer reads) and, for consistency, in the RubricRule rows.
 *
 * Refuses a rubric without scoring_config: that is a v1 rubric, and adding a config would switch it to the graded
 * maths (scoreModel.scoringConfigOf is the v1/v2 seam), which is not a what-if of its numbers.
 */
function applyOverrides(rubric, overrides, { jdText = '' } = {}) {
    // rubric_postprocess is not a scoring_config key: it rewrites weights, so it runs on the copy AFTER the share override moved the pools.
    const postprocess = Boolean(overrides) && overrides.rubric_postprocess === POSTPROCESS_VERSION;
    const scoring = postprocess ? Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== 'rubric_postprocess')) : overrides;
    const copy = applyScoringOverrides(rubric, scoring);
    if (!postprocess) return copy;
    const dsl = copy.rubricDsl;
    if (!dsl || !dsl.scoring_config || !Object.keys(dsl.scoring_config).length) {
        throw new Error('this rubric has no scoring_config (a v1 rubric); the post-step is the new scale\'s');
    }
    const before = new Map(asArray(dsl.rubric_dsl && dsl.rubric_dsl.rules).map((r) => [r.rule_id, r.weight]));
    applyRubricPostprocess(dsl, { jdText });
    for (const r of asArray(dsl.rubric_dsl && dsl.rubric_dsl.rules)) {
        if (before.get(r.rule_id) === r.weight) continue;
        for (const row of asArray(copy.rules)) if (row.ruleId === r.rule_id) row.weight = r.weight;
    }
    return copy;
}

function applyScoringOverrides(rubric, overrides) {
    const keys = Object.keys(overrides || {});
    const copy = clone(rubric);
    if (!keys.length) return copy;
    const dsl = copy.rubricDsl;
    const config = dsl && dsl.scoring_config;
    if (!config || typeof config !== 'object' || !Object.keys(config).length) {
        throw new Error('this rubric has no scoring_config (a v1 rubric); an override would switch it to the graded maths');
    }
    const rawOldShare = config.must_have_weight_share;
    const oldShare = Number(rawOldShare);
    if (Object.prototype.hasOwnProperty.call(overrides, 'must_have_weight_share')) {
        const s = overrides.must_have_weight_share;
        if (!(s >= 0 && s <= 100)) throw new Error(`--override must_have_weight_share must be within 0..100, got ${s}`);
        if (Number.isFinite(oldShare) && oldShare > 0 && oldShare < 100 && !(s > 0 && s < 100)) {
            throw new Error(`--override must_have_weight_share must be strictly between 0 and 100 (it is relative to the rubric's own ${oldShare}), got ${s}`);
        }
    }
    for (const key of keys) config[key] = overrides[key];

    if (Object.prototype.hasOwnProperty.call(overrides, 'must_have_weight_share')) {
        const { isScoredRule } = require('../services/screening/ruleScope');
        const share = overrides.must_have_weight_share;
        const hasOld = Number.isFinite(oldShare) && oldShare > 0 && oldShare < 100;
        // The rubric's own share: nothing to move.
        if (hasOld && share === oldShare) {
            config.must_have_weight_share = rawOldShare; // keep the stored type (a "30" string stays a string)
            return copy;
        }
        const rules = asArray(dsl.rubric_dsl && dsl.rubric_dsl.rules);
        const scored = rules.filter(isScoredRule);
        const baseline = scored.filter((r) => r.type === 'baseline');
        const p0 = scored.filter((r) => r.type === 'p0');
        const newWeight = new Map();
        const scale = (pool, factor) => {
            for (const r of pool) newWeight.set(r.rule_id, Number((Number(r.weight) * factor).toFixed(4)));
        };
        const repool = (pool, target) => {
            const total = pool.reduce((a, r) => a + Number(r.weight), 0);
            if (!pool.length || total <= 0) return;
            scale(pool, target / total);
        };
        if (hasOld) {
            // A pool whose partner is empty already holds what the compiler gave it (P0 takes all 100 when there are no
            // requirements), so only the pool that owns a share moves.
            if (baseline.length) scale(baseline, share / oldShare);
            if (p0.length && baseline.length) scale(p0, (100 - share) / (100 - oldShare));
        } else {
            repool(baseline, share);
            // No requirements: the P0 pool takes all 100, exactly as normalizeScoredWeights does.
            repool(p0, baseline.length ? 100 - share : 100);
        }
        for (const r of rules) if (newWeight.has(r.rule_id)) r.weight = newWeight.get(r.rule_id);
        for (const row of asArray(copy.rules)) if (newWeight.has(row.ruleId)) row.weight = newWeight.get(row.ruleId);
    }
    return copy;
}

// ── Database access (psql, read-only) ───────────────────────────────────────

/** Drops Prisma's schema=... parameter (psql rejects unknown URI parameters); any other parameter (sslmode, ...) stays. */
const psqlUrl = (url) => {
    const [base, query] = String(url).split(/\?(.*)/s);
    const kept = (query || '').split('&').filter((p) => p && !/^schema=/.test(p));
    return kept.length ? `${base}?${kept.join('&')}` : base;
};

/** The database name, safe to print (no credentials). */
const dbName = (url) => psqlUrl(url).replace(/\?.*$/, '').replace(/^.*\//, '');

/**
 * The psql argv for one query. Read-only is set per session with a leading SET, not only through PGOPTIONS: a
 * libpq `options=` in the URL replaces PGOPTIONS and would drop the guard. -q keeps the SET tag off stdout.
 */
function psqlArgs(db, sql) {
    return [
        '-X', '-q', '-At', '-d', psqlUrl(db), '-v', 'ON_ERROR_STOP=1',
        '-c', 'set default_transaction_read_only = on',
        '-c', `select coalesce(json_agg(t), '[]'::json) from (${sql}) t`,
    ];
}

/** One SELECT in, parsed JSON rows out. Only ever called with SQL built in this file. */
function select(db, sql) {
    if (!/^\s*select\b/i.test(sql)) throw new Error('replayStored only runs SELECT statements');
    const out = execFileSync(
        'psql',
        psqlArgs(db, sql),
        { maxBuffer: 1 << 29, env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on' }, stdio: ['ignore', 'pipe', 'pipe'] },
    ).toString();
    return JSON.parse(out);
}

const uuid = (id) => {
    if (!UUID.test(String(id))) throw new Error(`not a uuid: "${id}"`);
    return String(id).toLowerCase();
};
const uuidList = (ids) => ids.map((id) => `'${uuid(id)}'`).join(',');

/** Where ENCRYPTION_KEY may live: --env, REPLAY_ENV_FILE, server/.env here, then the main checkout of this repo. */
function envFileCandidates(explicit) {
    const out = [];
    if (explicit) out.push(path.resolve(explicit));
    if (process.env.REPLAY_ENV_FILE) out.push(path.resolve(process.env.REPLAY_ENV_FILE));
    out.push(path.join(SERVER_DIR, '.env'));
    try {
        // A git worktree has no .env of its own: the main checkout is the parent of the common git dir.
        const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        out.push(path.join(path.dirname(path.resolve(SERVER_DIR, common)), 'server', '.env'));
    } catch { /* not a git checkout */ }
    return out;
}

/** ENCRYPTION_KEY from the first env file that has one. Parsed, not loaded: process.env is left alone. */
function loadEncryptionKey(explicit) {
    const dotenv = require('dotenv');
    for (const file of envFileCandidates(explicit)) {
        if (!fs.existsSync(file)) continue;
        const key = dotenv.parse(fs.readFileSync(file)).ENCRYPTION_KEY;
        if (key) return key;
    }
    return null;
}

/** enc: / encj: strings, at any depth, back to plaintext. Plain values pass through. */
function makeDecryptor(secret) {
    const { decryptField, isEncrypted } = require('../db/encryption');
    const deep = (value) => {
        if (isEncrypted(value)) {
            if (!secret) throw new Error('the database holds encrypted columns but no ENCRYPTION_KEY was found (server/.env, --env, REPLAY_ENV_FILE)');
            const plain = decryptField(value, secret);
            // decryptField returns the raw string when the key is wrong; refuse to score ciphertext.
            if (isEncrypted(plain)) throw new Error('a column could not be decrypted: wrong ENCRYPTION_KEY for this database');
            return deep(plain);
        }
        if (Array.isArray(value)) return value.map(deep);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)]));
        return value;
    };
    return deep;
}

// The Application columns scoreApplication reads (plus the candidate's name, joined in).
const APPLICATION_FIELDS = Object.freeze([
    'id', 'jobId', 'resumeFileName', 'resumeText', 'parsedResumeJson', 'ingestionIntegrityJson', 'candidateName',
]);

/** Jobs that have at least one scored application. */
function scoredJobIds(db) {
    return select(db, 'select distinct a."jobId" as id from "CandidateScore" s join "Application" a on a.id = s."applicationId" order by 1').map((r) => r.id);
}

/**
 * Everything a job's replay needs, decrypted: the job, and per application the row, its LATEST score and that
 * score's evidence. Rubrics are loaded per distinct rubricVersionId the latest scores point at.
 */
function loadJob(db, jobId, decrypt) {
    const id = uuid(jobId);
    const [job] = select(db, `select id, title, description, "minExperience" from "Job" where id = '${id}'`);
    if (!job) throw new Error(`job ${id} not found in ${dbName(db)}`);

    // a.* and a pick in JS: an older schema lacks some columns (ingestionIntegrityJson), and only the fields the
    // scorer reads are kept, so the rest of the row (contact details, CTC ...) is never decrypted or held.
    const applications = select(db, `select a.*, c.name as "candidateName"
        from "Application" a left join "Candidate" c on c.id = a."candidateId" where a."jobId" = '${id}' order by a."createdAt", a.id`)
        .map((a) => Object.fromEntries(APPLICATION_FIELDS.filter((f) => a[f] !== undefined).map((f) => [f, a[f]])));
    const scores = select(db, `select distinct on (s."applicationId") s.* from "CandidateScore" s
        join "Application" a on a.id = s."applicationId" where a."jobId" = '${id}' order by s."applicationId", s."createdAt" desc, s.id desc`);
    const evidence = scores.length
        ? select(db, `select * from "EvidenceItem" where "candidateScoreId" in (${uuidList(scores.map((s) => s.id))}) order by "ruleId"`)
        : [];
    const rubricIds = [...new Set(scores.map((s) => s.rubricVersionId))];
    const rubrics = {};
    for (const rubricId of rubricIds) {
        const [rubric] = select(db, `select * from "RubricVersion" where id = '${uuid(rubricId)}'`);
        const rules = select(db, `select * from "RubricRule" where "rubricVersionId" = '${uuid(rubricId)}' order by "ruleId"`);
        rubrics[rubricId] = decrypt({ ...rubric, rules });
    }

    const scoreByApp = new Map(scores.map((s) => [s.applicationId, s]));
    const evidenceByScore = new Map();
    for (const e of evidence) {
        if (!evidenceByScore.has(e.candidateScoreId)) evidenceByScore.set(e.candidateScoreId, []);
        evidenceByScore.get(e.candidateScoreId).push(e);
    }
    return {
        job: decrypt(job),
        rubrics,
        applications: applications.map((app) => {
            const score = scoreByApp.get(app.id) || null;
            return decrypt({
                application: app,
                score,
                evidence: score ? asArray(evidenceByScore.get(score.id)) : [],
            });
        }),
    };
}

// ── Old vs new ──────────────────────────────────────────────────────────────

const verdictsOf = (perRule) => Object.fromEntries(asArray(perRule).map((r) => [r.rule_id, r.verdict]));
const earnedOf = (perRule) => Object.fromEntries(asArray(perRule).map((r) => [r.rule_id, r.earned ?? null]));

/** The comparable face of a stored CandidateScore. */
function oldSideOf(score) {
    const m = (score && score.scoreMetricsJson) || {};
    return {
        overallScore: score.overallScore ?? null,
        p0Score: score.p0Score ?? null,
        classification: score.classification ?? null,
        capReason: score.capReason ?? null,
        redFlagPenalty: m.red_flag_penalty ?? 0,
        realised: m.realized_score ?? null,
        perRule: verdictsOf(m.per_rule),
        perRuleEarned: earnedOf(m.per_rule),
    };
}

/**
 * What the requirements looked like for one score, for the distribution summary (not compared by differences()): the credit
 * fraction of the role's requirement rules (1 = every one passed in full, null = the rubric has none) and how many of the
 * requirements the description itself called mandatory were missed.
 */
function requirementFactsOf(metrics) {
    const credit = metrics.must_have_credit;
    return {
        mustHaveCredit: credit === null || credit === undefined || !Number.isFinite(Number(credit)) ? null : Number(credit),
        failedStated: asArray(metrics.failed_stated_must_haves).length,
    };
}

/**
 * Which generation of the code made a stored score, from what the row carries: `graded` (the rubric had a scoring_config,
 * scoreModel's v2 maths), `hasPerRule` (scoreMetricsJson.per_rule was stored at all), `secondOpinion`, and the day it was scored. A stored
 * score from before a column or a rule existed cannot be reproduced by today's code, and the summary says so instead of
 * counting it as a defect.
 */
function eraOf(score) {
    const m = (score && score.scoreMetricsJson) || {};
    return {
        scoredOn: score && score.createdAt ? String(score.createdAt).slice(0, 10) : null,
        graded: Boolean(m.thresholds && m.thresholds.graded),
        hasPerRule: asArray(m.per_rule).length > 0,
        // The stored score reconciled extra scoring passes; a replay has one recorded answer to give for each of them.
        secondOpinion: Boolean(score && score.secondOpinionJson && typeof score.secondOpinionJson === 'object' && Object.keys(score.secondOpinionJson).length),
    };
}

/** The comparable face of a rescore() result. */
function newSideOf(result) {
    const m = (result.row && result.row.scoreMetricsJson) || {};
    return {
        overallScore: result.overallScore ?? null,
        p0Score: result.p0Score ?? null,
        classification: result.classification ?? null,
        capReason: result.capReason ?? null,
        redFlagPenalty: m.red_flag_penalty ?? 0,
        realised: result.realised ?? null,
        perRule: verdictsOf(result.perRule),
        perRuleEarned: earnedOf(result.perRule),
    };
}

// Why a stored score is not replayed at all.
const NOT_REPLAYABLE = 'evidence has no evaluator tag (scored before EvidenceItem.evaluator existed): the model output cannot be rebuilt';

const FIELDS = Object.freeze(['overallScore', 'p0Score', 'classification', 'capReason', 'redFlagPenalty']);

/** What differs between the old and new side, as { field, old, new } rows (per-rule verdict changes listed one per rule). */
function differences(oldSide, newSide) {
    const diffs = [];
    for (const f of FIELDS) {
        if ((oldSide[f] ?? null) !== (newSide[f] ?? null)) diffs.push({ field: f, old: oldSide[f] ?? null, new: newSide[f] ?? null });
    }
    const ids = new Set([...Object.keys(oldSide.perRule), ...Object.keys(newSide.perRule)]);
    for (const id of [...ids].sort()) {
        const a = oldSide.perRule[id] ?? null; const b = newSide.perRule[id] ?? null;
        if (a !== b) diffs.push({ field: `rule:${id}`, old: a, new: b });
        else {
            // Same verdict, different marks: a credit rule changed (the years-shortfall credit, a weight).
            const ea = oldSide.perRuleEarned[id] ?? null; const eb = newSide.perRuleEarned[id] ?? null;
            if (ea !== eb) diffs.push({ field: `earned:${id}`, old: ea, new: eb });
        }
    }
    return diffs;
}

/**
 * A short reason for each kind of difference, so a changed application is explained rather than just counted.
 * The tags name the deliberate code changes a stored score can pre-date; anything else is `unexplained` and is
 * the thing to look at.
 *
 * `evaluatorByRule` (rule id -> the stored evidence's evaluator) is optional. A rule whose stored verdict was decided
 * in code ('deterministic') and which now has no verdict was turned into a model-graded rule since: the replay has
 * no recorded model answer for it (see replayAudit's note on clause verdicts), so it is tagged for what it is and
 * not lumped with rules that merely lost an answer.
 */
function explain(oldSide, newSide, diffs, evaluatorByRule = null, { newScale = false } = {}) {
    const tags = new Set();
    for (const d of diffs) {
        if (d.field === 'classification' && d.old === 'Reject') tags.add('retired-reject-band');
        else if (d.field.startsWith('rule:') && d.new === 'not_evaluated') {
            const evaluators = evaluatorByRule && evaluatorByRule[d.field.slice('rule:'.length)];
            const deterministic = Array.isArray(evaluators) ? evaluators.includes('deterministic') : evaluators === 'deterministic';
            tags.add(deterministic ? 'rule-now-model-graded-no-recorded-verdict' : 'rule-no-longer-has-a-stored-verdict');
        }
        else if (d.field.startsWith('rule:') && d.new === 'needs_review') tags.add('evidence-gate-now-asks-for-review');
        else if (d.field.startsWith('earned:')) tags.add('rule-credit-changed');
        else if (d.field === 'redFlagPenalty') tags.add('red-flag-penalty-changed');
        // The new scale's own differences (scoreModel SCORE_SCALE_VERSION): the headline is no longer remapped and a missed
        // requirement caps nothing, so overallScore, classification and capReason move on a replay that switches it on.
        else if (newScale && d.field === 'overallScore') tags.add('new-scale-headline');
        else if (newScale && (d.field === 'classification' || d.field === 'capReason')) tags.add('new-scale-no-cap');
        else if (d.field.startsWith('rule:')) tags.add('rule-verdict-changed');
    }
    // The score, the P0 score and the cap follow from the rule rows above; a difference with no such row is not explained.
    if (diffs.length && !tags.size) tags.add('unexplained');
    return [...tags].sort();
}

// ── Replay ──────────────────────────────────────────────────────────────────

/**
 * Rescores one job's scored applications. Returns the per-application rows. `rescoreFn` and the loaded data are
 * injectable so the tests can drive it without a database.
 */
async function replayJob(loaded, { files = null, overrides = {}, facts = 'stored', rescoreFn = null, anonymise = false, onProgress = null } = {}) {
    const rescore = rescoreFn || require('./replayAudit').rescore;
    const { job } = loaded;
    const jobOverrides = resolveOverrides(overrides, job);
    const rubricFor = (id) => applyOverrides(loaded.rubrics[id], jobOverrides, { jdText: job.description || '' });
    // The new score scale is being tried on a frozen rubric: its headline and caps legitimately differ from the stored ones.
    const newScale = Number(jobOverrides && jobOverrides.scale_version) >= SCORE_SCALE_VERSION;
    const rows = [];
    let n = 0;
    for (const entry of loaded.applications) {
        const file = entry.application.resumeFileName || '';
        if (files && !files.test(file)) continue;
        n += 1;
        const label = anonymise ? `app-${n}` : file;
        if (!entry.score) {
            rows.push({ appId: entry.application.id, file: label, scored: false });
            continue;
        }
        const fixtures = {
            // minExperience too: without it every replayed job read as level mid, and an entry job replayed with project-partial ON.
            job: { id: job.id, title: job.title, description: job.description, minExperience: job.minExperience },
            clauseVerdicts: { candidates: {} },
            rubric: loaded.rubrics[entry.score.rubricVersionId],
            candidates: {
                [entry.application.id]: {
                    candidate: { name: entry.application.candidateName || '' },
                    application: entry.application,
                    score: entry.score,
                    evidence: entry.evidence,
                },
            },
        };
        const old = oldSideOf(entry.score);
        // Scores written before EvidenceItem.evaluator existed (27 Aug 2026) cannot say which verdicts the model gave and
        // which the code decided, so the recorded model output cannot be rebuilt. Skipped and counted, not replayed wrongly.
        if (!entry.evidence.some((e) => e.evaluator)) {
            rows.push({ appId: entry.application.id, file: label, scored: true, era: eraOf(entry.score), old, skipped: NOT_REPLAYABLE });
            continue;
        }
        const row = { appId: entry.application.id, file: label, scored: true, rubricVersionId: entry.score.rubricVersionId, era: eraOf(entry.score), old };
        try {
            const result = await rescore(entry.application.id, { fixtures, rubric: rubricFor(entry.score.rubricVersionId), facts });
            row.new = newSideOf(result);
            row.requirements = {
                old: requirementFactsOf((entry.score && entry.score.scoreMetricsJson) || {}),
                new: requirementFactsOf((result.row && result.row.scoreMetricsJson) || {}),
            };
            row.modelCalls = result.modelCalls;
            row.differences = differences(old, row.new);
            row.same = row.differences.length === 0;
            const evaluatorByRule = {};
            for (const e of entry.evidence) {
                if (e.ruleId && e.evaluator) (evaluatorByRule[e.ruleId] = evaluatorByRule[e.ruleId] || []).push(e.evaluator);
            }
            row.explained = explain(old, row.new, row.differences, evaluatorByRule, { newScale });
        } catch (err) {
            row.error = { code: err.code || err.name || 'Error', message: String(err.message || err).slice(0, 300) };
        }
        if (onProgress) onProgress(row, n);
        rows.push(row);
    }
    return rows;
}

const pct = (a, b) => (b ? roundTo((100 * a) / b, 1) : null);

// Headline buckets for the distribution summary: the open lower edge of each, in order.
const BUCKET_EDGES = Object.freeze([0, 30, 40, 50, 60, 70, 80, 90]);
const bucketLabel = (i) => (i === BUCKET_EDGES.length - 1 ? `${BUCKET_EDGES[i]}-100` : `${BUCKET_EDGES[i]}-${BUCKET_EDGES[i + 1] - 1}`);

/**
 * The headline distribution of one side: how many scores fall in each ten-point bucket, the median, and how many candidates MET
 * EVERY REQUIREMENT (every requirement rule passed in full, none the description called mandatory missed) and what they show.
 * `metEveryRequirementAtLeast70` is the number the harshness fix is judged on: a fully qualified candidate who is not
 * exceptional should no longer sit in the 50s.
 */
function distributionOf(sides) {
    const scores = sides.map((x) => x.overallScore).filter(Number.isFinite);
    const buckets = BUCKET_EDGES.map((_, i) => ({ range: bucketLabel(i), count: 0 }));
    for (const v of scores) {
        let i = BUCKET_EDGES.length - 1;
        while (i > 0 && v < BUCKET_EDGES[i]) i -= 1;
        buckets[i].count += 1;
    }
    const met = sides.filter((x) => Number.isFinite(x.overallScore) && x.mustHaveCredit === 1 && x.failedStated === 0);
    // The looser reading: none of the description's mandatory requirements missed and at least 0.9 of the requirement marks
    // earned (a years shortfall of a year or two is worth 0.9 and is not "met in full" but is not a miss either).
    const nearly = sides.filter((x) => Number.isFinite(x.overallScore) && x.mustHaveCredit >= 0.9 && x.failedStated === 0);
    return {
        n: scores.length,
        median: median(scores),
        buckets,
        metEveryRequirement: { count: met.length, atLeast70: met.filter((x) => x.overallScore >= 70).length, median: median(met.map((x) => x.overallScore)) },
        metAlmostEveryRequirement: { count: nearly.length, atLeast70: nearly.filter((x) => x.overallScore >= 70).length, median: median(nearly.map((x) => x.overallScore)) },
    };
}

/** Counts and the key metrics for a set of replayed rows. */
function summarise(rows, { designByFile = null } = {}) {
    const scored = rows.filter((r) => r.scored);
    const skipped = scored.filter((r) => r.skipped);
    const replayed = scored.filter((r) => r.new);
    const identical = replayed.filter((r) => r.same);
    const byField = {};
    for (const r of replayed) for (const d of r.differences) {
        const key = d.field.startsWith('rule:') ? 'perRuleVerdict' : d.field.startsWith('earned:') ? 'perRuleCredit' : d.field;
        byField[key] = (byField[key] || 0) + 1;
    }
    const reasons = {};
    for (const r of replayed.filter((x) => !x.same)) for (const t of r.explained) reasons[t] = (reasons[t] || 0) + 1;
    const errors = {};
    for (const r of scored.filter((x) => x.error)) errors[r.error.message] = (errors[r.error.message] || 0) + 1;
    const summary = {
        applications: rows.length,
        scored: scored.length,
        unscored: rows.length - scored.length,
        notReplayable: skipped.length,
        replayedCleanly: replayed.length,
        failedToReplay: scored.length - skipped.length - replayed.length,
        identicalToStored: identical.length,
        identicalPercent: pct(identical.length, replayed.length),
        changedApplications: replayed.length - identical.length,
        differencesByField: byField,
        changedBecause: reasons,
        errors,
    };
    const withFacts = (which) => replayed.map((r) => ({ ...r[which], ...(r.requirements ? r.requirements[which] : { mustHaveCredit: null, failedStated: 0 }) }));
    summary.distribution = { old: distributionOf(withFacts('old')), new: distributionOf(withFacts('new')) };
    if (designByFile) {
        const side = (which) => Object.fromEntries(replayed.map((r) => [r.file, r[which].overallScore]));
        summary.key = { old: keyMetrics(side('old'), designByFile), new: keyMetrics(side('new'), designByFile) };
        // Unscored/failed applications drop out of the metrics, and the metrics say how many that was.
        summary.key.keyFilesMissing = Object.keys(designByFile).filter((f) => !replayed.some((r) => r.file === f)).length;
    }
    return summary;
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const USAGE = 'usage: node evals/replayStored.js --db <url> --job <id|id,id|all> [--files <regex>] [--key <ANSWER_KEY.csv>] '
    + '[--override key=value ...] [--label name] [--facts stored|reparse] [--anonymise] [--out <dir>] [--env <file>]';

function parseCliArgs(argv) {
    const args = { overrides: [], facts: 'stored', anonymise: false };
    const valueFlags = new Set(['--db', '--job', '--files', '--key', '--label', '--facts', '--out', '--env']);
    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === '--anonymise' || flag === '--anonymize') args.anonymise = true;
        else if (flag === '--override') {
            while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { i += 1; args.overrides.push(argv[i]); }
            if (!args.overrides.length) throw new Error(`--override needs key=value. ${USAGE}`);
        } else if (valueFlags.has(flag)) {
            i += 1;
            if (i >= argv.length || argv[i].startsWith('--')) throw new Error(`${flag} needs a value. ${USAGE}`);
            args[flag.slice(2)] = argv[i];
        } else throw new Error(`unknown argument "${flag}". ${USAGE}`);
    }
    if (!args.db || !args.job) throw new Error(USAGE);
    if (args.facts !== 'stored' && args.facts !== 'reparse') throw new Error('--facts must be "stored" or "reparse"');
    return args;
}

const show = (v) => (v === null || v === undefined ? '-' : String(v));

function printKeyLine(name, m) {
    console.log(`  ${name.padEnd(5)} n ${m.n}  Spearman ${show(m.spearman)}  MAE ${show(m.mae)}  bias ${show(m.bias)}  `
        + `within +/-2 of median (${show(m.withinTwoOfMedian.median)}): ${m.withinTwoOfMedian.count}  top-10 overlap ${m.top10Overlap.overlap}/${m.top10Overlap.k}  `
        + `twins ${m.twins.pairs} pairs, max |delta| ${show(m.twins.maxAbsDelta)}, within 5: ${m.twins.within5}`);
}

async function main(argv) {
    const args = parseCliArgs(argv);
    const overrides = parseOverrides(args.overrides);
    const filesRe = args.files ? new RegExp(args.files) : null;
    const key = args.key ? loadAnswerKey(args.key) : null;
    const decrypt = makeDecryptor(loadEncryptionKey(args.env));

    const jobIds = args.job === 'all' ? scoredJobIds(args.db) : args.job.split(',').map((s) => s.trim()).filter(Boolean);
    const jobs = [];
    const allRows = [];
    for (const jobId of jobIds) {
        const loaded = loadJob(args.db, jobId, decrypt);
        const rows = await replayJob(loaded, { files: filesRe, overrides, facts: args.facts, anonymise: args.anonymise });
        const summary = summarise(rows, { designByFile: key && key.designByFile });
        // The job's level, so a per-job reading can say which share `must_have_weight_share=level` applied.
        const { levelOf } = require('../services/screening/rubricCompiler');
        jobs.push({ jobId, level: levelOf({ minExperience: loaded.job.minExperience }), rubricVersions: Object.keys(loaded.rubrics), summary, applications: rows });
        allRows.push(...rows);
        console.log(`job ${jobId}: scored ${summary.scored}, replayed ${summary.replayedCleanly}, identical ${summary.identicalToStored}`
            + `${summary.notReplayable ? `, not replayable ${summary.notReplayable}` : ''}${summary.failedToReplay ? `, failed ${summary.failedToReplay}` : ''}`);
    }

    const total = summarise(allRows, { designByFile: key && jobs.length === 1 ? key.designByFile : null });
    let commit = null;
    try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not git */ }
    const report = {
        meta: {
            label: args.label || null,
            database: dbName(args.db),
            jobs: jobIds,
            files: args.files || null,
            overrides,
            facts: args.facts,
            key: args.key ? path.basename(args.key) : null,
            anonymised: args.anonymise,
            codeCommit: commit,
            modelCalls: 0,
        },
        summary: total,
        jobs,
    };

    const outDir = path.resolve(args.out || OUT_DIR);
    fs.mkdirSync(outDir, { recursive: true });
    const label = (args.label || new Date().toISOString().replace(/[:.]/g, '-')).replace(/[^A-Za-z0-9_.-]/g, '_');
    const outFile = path.join(outDir, `replay-${label}.json`);
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

    console.log(`\nscored ${total.scored}; replayed ${total.replayedCleanly} (not replayable ${total.notReplayable}, failed ${total.failedToReplay}); `
        + `identical to stored ${total.identicalToStored} of ${total.replayedCleanly} replayed (${show(total.identicalPercent)}%)`);
    if (Object.keys(total.differencesByField).length) console.log('differences by field:', JSON.stringify(total.differencesByField));
    if (Object.keys(total.changedBecause).length) console.log('changed because (an application can have several):', JSON.stringify(total.changedBecause));
    if (Object.keys(total.errors).length) console.log('errors:', JSON.stringify(total.errors));
    if (total.distribution && total.distribution.new.n) {
        const line = (name, d) => console.log(`  ${name.padEnd(5)} n ${d.n}  median ${show(d.median)}  met every requirement ${d.metEveryRequirement.count} `
            + `(median ${show(d.metEveryRequirement.median)}, at least 70: ${d.metEveryRequirement.atLeast70}; credit >= 0.9: ${d.metAlmostEveryRequirement.count}, at least 70: ${d.metAlmostEveryRequirement.atLeast70})  buckets ${d.buckets.map((b) => `${b.range}:${b.count}`).join(' ')}`);
        console.log('headline distribution:');
        line('old', total.distribution.old);
        line('new', total.distribution.new);
    }
    if (total.key) {
        console.log('against the answer key (design_score):');
        printKeyLine('old', total.key.old);
        printKeyLine('new', total.key.new);
    }
    console.log(`wrote ${outFile}`);
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((err) => {
        console.error(err.message || err);
        process.exit(1);
    });
}

module.exports = {
    mean,
    median,
    ranksOf,
    pearson,
    spearman,
    meanAbsoluteError,
    signedBias,
    withinOfMedian,
    topKOverlap,
    twinDeltas,
    keyMetrics,
    parseCsv,
    loadAnswerKey,
    parseOverrides,
    resolveOverrides,
    applyOverrides,
    distributionOf,
    parseCliArgs,
    differences,
    explain,
    psqlUrl,
    psqlArgs,
    oldSideOf,
    newSideOf,
    replayJob,
    summarise,
    loadJob,
    loadEncryptionKey,
    makeDecryptor,
    scoredJobIds,
    select,
};
