#!/usr/bin/env node
'use strict';

/**
 * Zero-cost audit of what a recruiter READS about a score: the recruiter summary, the stored breakdown, the
 * skill chips and the list number, rebuilt for every stored application in a database through the CURRENT code,
 * with the STORED model verdicts standing in for the model (evals/replayStored.js does the loading and the
 * rescore; this file only adds what is built from the result). ZERO MODEL CALLS, STRICTLY READ-ONLY.
 *
 * What it checks (a "violation" is one application failing one check; a check is only as strong as its
 * independent re-derivation, so every number is recomputed here from scoreMetricsJson.per_rule and never read back
 * from the thing being checked):
 *
 *   (i)   NO EMPTY SECTION   the pros, the concerns, the risk list, the gap lines and the notes each list findings
 *                            or carry an explicit sentence saying why there are none; and a section never says "none"
 *                            while the rules show otherwise (concerns empty with marks lost, pros empty with marks earned)
 *   (ii)  RECONCILE          earned + lost + risk penalty account for the shown number within rounding, and the card
 *                            says so in one line ("78 of 100: 22 marks lost, listed below")
 *   (iii) REVIEW REASON      every row routed to a person ("Needs review") lists at least one reason sentence
 *   (iv)  NOTHING FLAGGED    that line never stands beside an integrity finding, a risk flag, a review reason or a
 *                            dated gap note
 *   (v)   CHIPS              a skill chip never contradicts a rule verdict on the same skill: matched when every scored
 *                            rule covering it failed (and one of them is a check of skills); missing when every one
 *                            passed. A partial verdict is silent: a rule that names several skills says which it saw
 *                            only in its quote. "Covers" is jdCoverage's own definition (label, claim or predicate)
 *   (vi)  ONE NUMBER         the list number (Application.atsScore), the ring (breakdown.p0Score), the review
 *                            queue, the PDF and every "N/100" in the summary text are the computed score; and no
 *                            headline, one-liner or label gives a band word without the number
 *
 * Rows with no stored per-rule marks or no computed score (the legacy engine, a refusal) are counted as
 * `notApplicable` for the checks that need them, never as passes.
 *
 * CLI (from server/):
 *   node evals/summaryAudit.js --db <url> --job <id|id,id|all> [--files <regex>] [--override key=value ...]
 *                              [--facts stored|reparse] [--label name] [--anonymise] [--samples N]
 *                              [--dump <regex>] [--out <dir>] [--env <file>]
 *
 *   --anonymise  file names become app-<n>; no candidate text is written (use it on any database holding real people)
 *   --samples N  (not with --anonymise) up to N example details per check go into the output
 *   --dump       (not with --anonymise) the recruiter-facing text of the files matching this regex goes into the
 *                output, for before/after reading
 * Output: evals/out/summary-audit-<label>.json. Requiring this file has no side effects.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SERVER_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'out');

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const finite = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v) => String(v === null || v === undefined ? '' : v).trim();
const round1 = (n) => Math.round(n * 10) / 10;

const CHECKS = Object.freeze(['emptySection', 'reconcile', 'reviewReason', 'nothingFlagged', 'chips', 'oneNumber']);

// ── (ii) the independent arithmetic ────────────────────────────────────────────

/**
 * What the stored per-rule marks say the score is made of, on the 100-point scale: the weights are rescaled so
 * that the rubric's own total (every scored rule when graded, the decided ones for a v1 rubric) is 100. Returns
 * null when the row stored no per-rule marks.
 */
function independentMarks(metrics) {
    const m = asObject(metrics);
    const per = asArray(m.per_rule).map(asObject).filter((p) => p.rule_id);
    if (!per.length) return null;
    const graded = Boolean(asObject(m.thresholds).graded);
    const weightOf = (p) => finite(p.weight) || 0;
    const earnedOf = (p) => finite(p.earned) || 0;
    const counted = (p) => p.counted !== false;
    const denominator = per.filter((p) => graded || counted(p)).reduce((a, p) => a + weightOf(p), 0);
    if (!(denominator > 0)) return null;
    const scale = 100 / denominator;
    let earned = 0;
    let lost = 0;
    for (const p of per) {
        if (!graded && !counted(p)) continue;
        earned += earnedOf(p) * scale;
        lost += Math.max(0, weightOf(p) - earnedOf(p)) * scale;
    }
    return { graded, earned, lost, penalty: finite(m.red_flag_penalty) || 0, rules: per.length };
}

// ── (v) skills named by rules ──────────────────────────────────────────────────

/**
 * The scored rules that cover `skill` (jdCoverage's own definition: label, claim or predicate names it), as
 * { verdict, check } where `check` says the rule is a check of skills (an Essential or Hard requirement, or any rule with a
 * predicate). A core signal's prose that merely mentions a technology is covering, and is not a check of it.
 */
function coveringVerdicts(skill, dslRules, perRule, covers) {
    const verdictByRule = new Map(asArray(perRule).map((p) => [text(asObject(p).rule_id), asObject(p)]));
    const out = [];
    for (const rule of asArray(dslRules)) {
        const r = asObject(rule);
        const id = text(r.rule_id || r.ruleId);
        const per = verdictByRule.get(id);
        if (!per || per.counted === false || text(r.type || per.rule_type) === 'red_flag') continue;
        if (!covers(r, skill)) continue;
        out.push({ verdict: text(per.verdict).toLowerCase(), check: text(r.type) === 'baseline' || Boolean(r.predicate && typeof r.predicate === 'object') });
    }
    return out;
}

// ── The checks ─────────────────────────────────────────────────────────────────

const BAND_WORD = /\b(strong|partial|low)\s+match\b/i;
const NUMBER_IN_TEXT = /(\d{1,3}(?:\.\d+)?)\s*(?:\/\s*100|out of 100|of 100)\b/g;
const NOTHING_FLAGGED = /^\s*nothing flagged/i;

const nonEmptyList = (v) => asArray(v).some((x) => text(typeof x === 'string' ? x : JSON.stringify(x)));

/** Numbers a text states as "N/100", "N out of 100" or "N of 100". */
const numbersIn = (s) => [...String(s || '').matchAll(NUMBER_IN_TEXT)].map((m) => Number(m[1]));

/**
 * Every check on one application. `ctx`:
 *   score        the CandidateScore-shaped row the current code produced (summaryJson, integrityJson, ...)
 *   copy         what the application row would store: { atsScore, atsBreakdown, matched, missing, aiSummary }
 *   rules        RubricRule rows (ruleId, type, description, label?, status)
 *   jobSkills    the job's required + preferred skills
 *   reportScore  the PDF model's verdict.score, or undefined
 *   variantsOf   skill -> its everyday names
 * Returns { violations: [{ check, detail }], applicable: { check: boolean }, info }.
 */
function auditApplication(ctx) {
    const { score, copy } = ctx;
    const summary = asObject(score.summaryJson);
    const breakdown = asObject(copy.atsBreakdown);
    const technical = asObject(breakdown.technical);
    const hr = asObject(breakdown.hr);
    const metrics = asObject(score.scoreMetricsJson);
    const p0 = finite(score.p0Score);
    const marks = independentMarks(metrics);
    const covers = ctx.covers || (() => false);
    const violations = [];
    const applicable = Object.fromEntries(CHECKS.map((c) => [c, true]));
    const info = { genericReviewReason: false };
    const fail = (check, detail) => violations.push({ check, detail });

    const findings = asArray(score.integrityJson).map(asObject);
    const redFlags = asArray(summary.redFlags).concat(asArray(metrics.red_flags)).filter(Boolean);
    const reviewNeeded = asArray(breakdown.reviewNeeded).map(text).filter(Boolean);
    const keyPoints = asArray(breakdown.keyPoints).map(text);

    // (i) no empty section ---------------------------------------------------------
    const earnedAny = marks ? marks.earned > 0.05 : null;
    const lostAny = marks ? (marks.lost + marks.penalty) > 0.05 : null;
    const sectionOf = (name, list, emptyText, contradictedBy) => {
        if (nonEmptyList(list)) return;
        if (!text(emptyText)) { fail('emptySection', `${name} is empty with no sentence saying why`); return; }
        if (contradictedBy) fail('emptySection', `${name} says there is nothing, but ${contradictedBy}`);
    };
    // Rows from before this build wrote 'No concerns recorded.' into the list itself; that line is a
    // statement of "none", not a reason, so it counts as the sentence, and is held to the same contradiction test.
    const concernList = asArray(technical.concerns).filter((c) => !/^no concerns recorded\.?$/i.test(text(c)));
    sectionOf('pros', technical.pros, technical.prosEmptyText, earnedAny ? 'marks were earned' : '');
    sectionOf('concerns', concernList, technical.concernsEmptyText || (asArray(technical.concerns).length ? 'No concerns recorded.' : ''),
        lostAny ? 'marks were lost' : '');
    sectionOf('risks', hr.concerns, hr.concernsEmptyText, redFlags.length ? 'a risk flag fired' : '');
    for (const key of ['careerGap', 'educationGap', 'consistency']) {
        if (!text(hr[key])) fail('emptySection', `${key} line is empty`);
    }
    if (!keyPoints.length || !text(keyPoints[keyPoints.length - 1])) fail('emptySection', 'the notes line (last key point) is empty');
    if (marks) {
        const ex = asObject(breakdown.scoreExplanation);
        if (earnedAny) {
            if (!nonEmptyList(ex.higher)) fail('emptySection', 'why-higher is empty while marks were earned');
        } else if (!text(ex.higherEmptyText) && !nonEmptyList(ex.higher)) {
            fail('emptySection', 'why-higher is empty with no sentence saying why');
        }
        if (lostAny) {
            if (!nonEmptyList(ex.lower) && !nonEmptyList(ex.penalties)) fail('emptySection', 'why-lower is empty while marks were lost');
        } else if (!text(ex.lowerEmptyText) && !nonEmptyList(ex.lower)) {
            fail('emptySection', 'why-lower is empty with no sentence saying why');
        }
    }

    // (ii) reconcile ---------------------------------------------------------------
    if (marks && p0 !== null) {
        const ex = asObject(breakdown.scoreExplanation);
        if (!Object.keys(ex).length) {
            if (lostAny) fail('reconcile', `no marks accounting is shown (${round1(marks.lost + marks.penalty)} marks are lost)`);
        } else {
            const listed = asArray(ex.lower).reduce((a, l) => a + (finite(asObject(l).marksLost) || 0), 0)
                + asArray(ex.penalties).reduce((a, l) => a + (finite(asObject(l).marks) || 0), 0);
            const actual = marks.lost + marks.penalty;
            if (Math.abs(listed - actual) > 1) fail('reconcile', `listed lost marks ${round1(listed)} vs ${round1(actual)} from the stored per-rule marks`);
            if (finite(ex.shown) !== p0) fail('reconcile', `the accounting is for ${ex.shown}, the score is ${p0}`);
            const line = text(ex.line);
            const claimed = line.match(/^(\d+(?:\.\d+)?) of 100: (\d+(?:\.\d+)?) marks? lost/);
            const noneLost = /^(\d+(?:\.\d+)?) of 100: no marks lost/.test(line);
            if (!claimed && !noneLost) fail('reconcile', 'no one-line reconciliation ("N of 100: M marks lost, listed below")');
            else if (claimed && Math.abs(Number(claimed[1]) + Number(claimed[2]) - 100) > 1) fail('reconcile', `"${claimed[1]} + ${claimed[2]}" does not make 100`);
            else if (claimed && Number(claimed[1]) !== p0) fail('reconcile', `the line says ${claimed[1]}, the score is ${p0}`);
        }
        // Not a violation of the card: the engine's own number against the per-rule marks, so a basis the audit
        // cannot reproduce is visible instead of silently passing.
        const expected = Math.max(0, Math.min(100, Math.round(100 - marks.lost) - marks.penalty));
        if (Math.abs(expected - p0) > 1) info.engineBasisMismatch = `${expected} from the marks, ${p0} stored`;
    } else applicable.reconcile = false;

    // (iii) every review has a reason ----------------------------------------------
    if (score.needsHumanReview) {
        if (!reviewNeeded.length) fail('reviewReason', 'sent for review with no reason sentence');
        else info.genericReviewReason = reviewNeeded.every((r) => /did not record a more specific reason/i.test(r));
    } else applicable.reviewReason = false;

    // (iv) "Nothing flagged" never beside a finding ----------------------------------
    const nothingFlagged = keyPoints.some((k) => NOTHING_FLAGGED.test(k));
    if (nothingFlagged) {
        const beside = [];
        if (findings.length) beside.push(`${findings.length} integrity finding(s) [${[...new Set(findings.map((f) => f.type))].join(', ')}]`);
        if (redFlags.length) beside.push('a risk flag');
        if (reviewNeeded.length) beside.push('a review reason');
        if (score.needsHumanReview) beside.push('a row sent for review');
        if (asArray(asObject(score.parsedFacts).career_gaps_months).length) beside.push('a career gap');
        if (beside.length) fail('nothingFlagged', `"Nothing flagged" beside ${beside.join(', ')}`);
    }

    // (v) chips never contradict a verdict -----------------------------------------
    const perRule = asArray(metrics.per_rule);
    if (perRule.length) {
        // A chip is evidenced by the parsed resume or by a rule's verified quote; a pass alone vouches for no alias.
        const variants = (skill) => (ctx.variantsOf ? ctx.variantsOf(skill) : [String(skill).toLowerCase()]);
        const hay = `${JSON.stringify(ctx.facts || score.parsedFacts || {})} ${asArray(summary.contributions).map((c) => text(asObject(c).quote)).join(' ')}`.toLowerCase();
        const evidenced = (skill) => variants(skill).some((v) => v && new RegExp(`(^|[^a-z0-9+#.])${String(v).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9+#.]|$)`).test(hay));
        for (const skill of asArray(copy.matched)) {
            const v = coveringVerdicts(skill, ctx.rules, perRule, covers);
            if (v.length && v.every((x) => x.verdict === 'fail') && v.some((x) => x.check)) fail('chips', `"${skill}" is shown as matched; every rule covering it failed`);
            else if (!evidenced(skill)) fail('chips', `"${skill}" is shown as matched; it appears nowhere in the parsed resume or in any rule's quote`);
        }
        for (const skill of asArray(copy.missing)) {
            const v = coveringVerdicts(skill, ctx.rules, perRule, covers);
            if (v.length && v.every((x) => x.verdict === 'pass') && evidenced(skill)) fail('chips', `"${skill}" is shown as missing; every rule covering it passed and the resume shows it`);
        }
    } else applicable.chips = false;

    // (vi) one number --------------------------------------------------------------
    if (p0 === null) applicable.oneNumber = false;
    else {
        const numbers = {
            'application.atsScore': finite(copy.atsScore),
            'breakdown.p0Score': finite(breakdown.p0Score),
            'breakdown.technical.score': finite(technical.score),
            'summary.score': finite(summary.score),
        };
        if (ctx.reportScore !== undefined) numbers['pdf verdict.score'] = finite(ctx.reportScore);
        if (ctx.queueScore !== undefined) numbers['review queue'] = finite(ctx.queueScore);
        for (const [name, n] of Object.entries(numbers)) if (n !== p0) fail('oneNumber', `${name} is ${n}, the computed score is ${p0}`);
        const texts = {
            aiSummary: copy.aiSummary, oneLine: summary.oneLine, headline: summary.headline, reason: summary.reason,
            verdictLabel: summary.verdictLabel, mappingSummary: technical.mappingSummary, 'keyPoints[0]': keyPoints[0],
        };
        for (const [name, s] of Object.entries(texts)) {
            if (!text(s)) continue;
            for (const n of numbersIn(s)) if (n !== p0) fail('oneNumber', `${name} states ${n}/100, the computed score is ${p0}`);
            if (BAND_WORD.test(s) && !/\d/.test(s)) fail('oneNumber', `${name} gives a band word with no number`);
        }
    }

    return { violations, applicable, info };
}

// ── Running it over a database ─────────────────────────────────────────────────

const parseList = (v) => {
    if (Array.isArray(v)) return v;
    try { const p = JSON.parse(v || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
};

/** What writeScoreToApplication would store, from the code under test (the pure copy builder when it has one). */
function applicationCopyOf(score, rules, dslRules, facts, jobSkills, display) {
    if (typeof display.buildApplicationScoreCopy === 'function') {
        return display.buildApplicationScoreCopy({ score, rubricRules: rules, rubricDslRules: dslRules, parsedResumeJson: facts, jobSkills });
    }
    // The code before the one-number change: atsScore is the banded overallScore.
    const atsBreakdown = display.buildAdvancedAtsBreakdown(score, rules, facts, {});
    const { matched, missing } = display.buildAdvancedSkillLists(score, rules, jobSkills, facts);
    return { atsScore: score.overallScore, atsBreakdown, matched, missing, aiSummary: asObject(score.summaryJson).oneLine || asObject(score.summaryJson).headline || '' };
}

/** The recruiter-facing text of one application, for reading before and after. */
function dumpOf(score, copy) {
    const s = asObject(score.summaryJson);
    const b = asObject(copy.atsBreakdown);
    return {
        number: { atsScore: copy.atsScore, p0Score: score.p0Score, overallScore: score.overallScore },
        aiSummary: copy.aiSummary,
        headline: s.headline,
        verdictLabel: s.verdictLabel,
        reason: s.reason,
        mappingSummary: asObject(b.technical).mappingSummary,
        scoreExplanation: b.scoreExplanation || null,
        pros: asObject(b.technical).pros,
        prosEmptyText: asObject(b.technical).prosEmptyText,
        concerns: asObject(b.technical).concerns,
        concernsEmptyText: asObject(b.technical).concernsEmptyText,
        risks: asObject(b.hr).concerns,
        reviewNeeded: b.reviewNeeded,
        needsVerification: b.needsVerification || null,
        keyPoints: b.keyPoints,
        chips: { matched: copy.matched, missing: copy.missing },
    };
}

async function auditJob(loaded, jobSkills, { files = null, overrides = {}, facts = 'stored', anonymise = false, dump = null } = {}) {
    const rs = require('./replayStored');
    const realRescore = require('./replayAudit').rescore;
    const display = require('../utils/advancedAtsDisplay');
    const { ruleCoversItem } = require('../services/screening/jdCoverage');
    const headlineScore = require('../services/screening/headlineScore').headlineScore;
    let buildReport = null;
    try { ({ buildCandidateReportModel: buildReport } = require('../services/report/candidateReportModel')); } catch { buildReport = null; }

    const captured = new Map();
    const rescoreFn = async (appId, opts) => {
        const result = await realRescore(appId, opts);
        captured.set(appId, { result, rubric: opts.rubric });
        return result;
    };
    const rows = await rs.replayJob(loaded, { files, overrides, facts, anonymise, rescoreFn });
    const byApp = new Map(loaded.applications.map((e) => [e.application.id, e]));

    const out = [];
    for (const row of rows) {
        if (!row.scored || !row.new) { out.push({ file: row.file, audited: false, reason: row.skipped || (row.error && row.error.message) || 'not scored' }); continue; }
        const cap = captured.get(row.appId);
        const entry = byApp.get(row.appId);
        if (!cap || !entry) { out.push({ file: row.file, audited: false, reason: 'no rescore result' }); continue; }
        const resultRow = cap.result.row;
        const score = { id: `replay-${row.file}`, ...resultRow, parsedFacts: cap.result.facts };
        const rubric = asObject(loaded.rubrics[entry.score.rubricVersionId]);
        const rules = asArray(rubric.rules);
        const dsl = asObject(rubric.rubricDsl);
        const dslRules = asArray(asObject(dsl.rubric_dsl).rules).length ? asArray(asObject(dsl.rubric_dsl).rules) : asArray(dsl.rules);
        const copy = applicationCopyOf(score, rules, dslRules, cap.result.facts, jobSkills, display);
        let reportScore;
        if (buildReport) {
            try {
                reportScore = buildReport({
                    application: { candidate: { name: '' }, job: { title: '' } },
                    score: { ...score, reviewReasons: cap.result.reviewReasons },
                    rubric: { rubricDsl: loaded.rubrics[entry.score.rubricVersionId].rubricDsl, version: 1 },
                    facts: cap.result.facts,
                }).verdict.score;
            } catch { reportScore = undefined; }
        }
        const queueScore = headlineScore(score).p0Score;
    const covers = (rule, skill) => ruleCoversItem(rule, { kind: 'skill', text: skill });
        const verdict = auditApplication({ score, copy, rules: dslRules, jobSkills, reportScore, queueScore, covers, facts: cap.result.facts, variantsOf: display.skillVariants });
        const record = { file: row.file, audited: true, applicable: verdict.applicable, violations: verdict.violations, info: verdict.info };
        if (!anonymise && dump && dump.test(row.file)) record.dump = dumpOf(score, copy);
        out.push(record);
    }
    return out;
}

function summarise(records, { samples = 0, anonymise = false } = {}) {
    const audited = records.filter((r) => r.audited);
    const byCheck = Object.fromEntries(CHECKS.map((c) => [c, { applicable: 0, applicationsViolating: 0, violations: 0, files: [], examples: [] }]));
    audited.forEach((r) => {
        for (const c of CHECKS) if (r.applicable[c]) byCheck[c].applicable += 1;
        const seen = new Set();
        for (const v of r.violations) {
            const slot = byCheck[v.check];
            slot.violations += 1;
            if (!seen.has(v.check)) { seen.add(v.check); slot.applicationsViolating += 1; slot.files.push(anonymise ? `#${records.indexOf(r) + 1}` : r.file); }
            if (!anonymise && slot.examples.length < samples) slot.examples.push(`${r.file}: ${v.detail}`);
        }
    });
    const total = CHECKS.reduce((a, c) => a + byCheck[c].violations, 0);
    return {
        applications: records.length,
        audited: audited.length,
        notAudited: records.length - audited.length,
        totalViolations: total,
        applicationsWithAViolation: audited.filter((r) => r.violations.length).length,
        genericReviewReasons: audited.filter((r) => r.info.genericReviewReason).length,
        engineBasisMismatches: audited.filter((r) => r.info.engineBasisMismatch).length,
        byCheck: Object.fromEntries(CHECKS.map((c) => [c, { ...byCheck[c], files: byCheck[c].files.slice(0, 200) }])),
    };
}

// ── CLI ────────────────────────────────────────────────────────────────────────

const USAGE = 'usage: node evals/summaryAudit.js --db <url> --job <id|id,id|all> [--files <regex>] [--override key=value ...] '
    + '[--facts stored|reparse] [--label name] [--anonymise] [--samples N] [--dump <regex>] [--out <dir>] [--env <file>]';

function parseCliArgs(argv) {
    const args = { overrides: [], facts: 'stored', anonymise: false, samples: 0 };
    const valueFlags = new Set(['--db', '--job', '--files', '--label', '--facts', '--out', '--env', '--samples', '--dump']);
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
    args.samples = Number(args.samples) || 0;
    return args;
}

async function main(argv) {
    const args = parseCliArgs(argv);
    const rs = require('./replayStored');
    const overrides = rs.parseOverrides(args.overrides);
    const decrypt = rs.makeDecryptor(rs.loadEncryptionKey(args.env));
    const jobIds = args.job === 'all' ? rs.scoredJobIds(args.db) : args.job.split(',').map((s) => s.trim()).filter(Boolean);
    const filesRe = args.files ? new RegExp(args.files) : null;
    const dumpRe = args.dump ? new RegExp(args.dump) : null;

    const all = [];
    const jobs = [];
    for (const jobId of jobIds) {
        const loaded = rs.loadJob(args.db, jobId, decrypt);
        const [skills] = rs.select(args.db, `select "requiredSkills", "preferredSkills" from "Job" where id = '${jobId}'`);
        const jobSkills = [...parseList(skills && skills.requiredSkills), ...parseList(skills && skills.preferredSkills)].map(String);
        const records = await auditJob(loaded, jobSkills, { files: filesRe, overrides, facts: args.facts, anonymise: args.anonymise, dump: dumpRe });
        jobs.push({ jobId, summary: summarise(records, { samples: args.samples, anonymise: args.anonymise }), applications: args.anonymise ? undefined : records });
        all.push(...records);
        const s = jobs[jobs.length - 1].summary;
        console.log(`job ${jobId}: audited ${s.audited} of ${s.applications}, violations ${s.totalViolations} in ${s.applicationsWithAViolation} application(s)`);
    }
    const total = summarise(all, { samples: args.samples, anonymise: args.anonymise });
    let commit = null;
    try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: SERVER_DIR, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not git */ }
    const report = {
        meta: { label: args.label || null, database: rs.psqlUrl(args.db).replace(/\?.*$/, '').replace(/^.*\//, ''), jobs: jobIds, files: args.files || null, overrides, facts: args.facts, anonymised: args.anonymise, codeCommit: commit, modelCalls: 0 },
        summary: total,
        jobs,
    };
    const outDir = path.resolve(args.out || OUT_DIR);
    fs.mkdirSync(outDir, { recursive: true });
    const label = (args.label || new Date().toISOString().replace(/[:.]/g, '-')).replace(/[^A-Za-z0-9_.-]/g, '_');
    const outFile = path.join(outDir, `summary-audit-${label}.json`);
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

    console.log(`\naudited ${total.audited} of ${total.applications}; ${total.totalViolations} violation(s) in ${total.applicationsWithAViolation} application(s)`);
    for (const c of CHECKS) {
        const b = total.byCheck[c];
        console.log(`  ${c.padEnd(15)} applicable ${String(b.applicable).padStart(4)}  violating applications ${String(b.applicationsViolating).padStart(4)}  violations ${b.violations}`);
    }
    if (total.genericReviewReasons) console.log(`  (informational) review reasons that are only the generic sentence: ${total.genericReviewReasons}`);
    if (total.engineBasisMismatches) console.log(`  (informational) rows whose stored number the audit cannot reproduce from the per-rule marks: ${total.engineBasisMismatches}`);
    console.log(`wrote ${outFile}`);
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((err) => {
        console.error(err.message || err);
        process.exit(1);
    });
}

module.exports = { auditApplication, independentMarks, coveringVerdicts, summarise, parseCliArgs, numbersIn, CHECKS, dumpOf };
