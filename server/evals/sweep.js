#!/usr/bin/env node
/**
 * Live sweep of the screening review surface.
 *
 *   node evals/sweep.js --job <sourceJobId> [--resume <pdf path>] [--bulk-resumes <pdf>,<pdf>,...] [--base http://localhost:4000/api]
 *
 * The resumes come from --resume / --bulk-resumes (or SWEEP_RESUME /
 * SWEEP_BULK_RESUMES, comma-separated), else from the PDFs in uploads/resumes
 * at run time: the first for the manual upload, the next five for the bulk
 * upload. No upload file name is written in this file, because the files in
 * uploads/resumes can be real people's and their names usually carry the
 * candidate's name.
 *
 * Every action the rubric and candidate screens can take, run through the real
 * HTTP API against the RUNNING dev server, then checked in Postgres. Reports
 * every failure and does not stop at the first. Needs a super_admin staff row
 * (a token is minted from JWT_SECRET) and a working model key — compile and
 * scoring are real calls.
 *
 * Works on a scratch copy of --job (duplicated, published, then deleted with
 * everything it created), so nothing a recruiter can see is touched.
 *
 * Why this exists: the unit suite passes with a fake Prisma that accepts any
 * write and a fake repo that persists nothing. Admin erasure 500'd on every
 * candidate (a NOT NULL column handed null) and a proxy introduced by editing a
 * rule froze without a word (freeze read the compile-time scan) — both green in
 * the suite, both found on the first run of this.
 */

'use strict';

require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const args = parseArgs(process.argv.slice(2));
const SOURCE_JOB = args.job;
if (!SOURCE_JOB || SOURCE_JOB === true) {
    console.error('usage: node evals/sweep.js --job <sourceJobId> [--resume pdf] [--bulk-resumes pdf,pdf,...] [--base url]');
    process.exit(2);
}
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
// Round 2 routed JD parsing, mock-interview MCQs and voice-screening call prep
// through createModelRouter (the admin AI Usage screen's pick), proven only
// against fakes/injected clients in the unit suite. Requiring the three real
// modules here — not a copy, not a re-implementation — is what lets this file
// put a real call through the exact code path an admin's pick reaches.
const { parseModelSelection } = require('../services/groq');
const { resolveProviderConfig } = require('../services/ai/providers');
const { parseJDText } = require('../services/jdParserService');
const { generateMCQs } = require('../controllers/mockInterviewController');
const { evaluateAnswer } = require('../services/voiceScreeningAIService');
const { pollCompileJob } = require('./compilePoll');
const { formatInr, rowInr } = require('../utils/money');
const { estimateSpend, formatEstimate } = require('./costEstimate');
const { policyFor } = require('../services/screening/modelPolicy');

const BASE = args.base || 'http://localhost:4000/api';
const UPLOADS_DIR = path.join(__dirname, '..', 'uploads', 'resumes');
const uploadedPdfs = () => (fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR) : [])
    .filter((f) => f.toLowerCase().endsWith('.pdf')).sort().map((f) => path.join(UPLOADS_DIR, f));
const listArg = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);
const RESUME = args.resume || process.env.SWEEP_RESUME || uploadedPdfs()[0];
const BULK_RESUME_ARG = args['bulk-resumes'] || process.env.SWEEP_BULK_RESUMES;
const BULK_RESUMES = BULK_RESUME_ARG ? listArg(BULK_RESUME_ARG) : uploadedPdfs().slice(1, 6);
let TOKEN = null;

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith('--')) continue;
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) out[key] = true;
        else { out[key] = next; i += 1; }
    }
    return out;
}

// The same claims authController signs, for any super_admin staff row.
async function mintToken() {
    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
    const admin = await prisma.staff.findFirst({ where: { role: 'super_admin' }, select: { id: true, name: true, email: true, role: true } });
    if (!admin) throw new Error('no super_admin staff row to act as');
    return jwt.sign({
        userId: admin.id, name: admin.name, email: admin.email, role: admin.role, roles: [admin.role],
        companyId: null, companyIds: [], groupId: null,
    }, process.env.JWT_SECRET, { expiresIn: '2h' });
}

const failures = [];
const passes = [];
function check(name, cond, detail) {
  if (cond) { passes.push(name); console.log(`  ok   ${name}`); }
  else { failures.push({ name, detail }); console.log(`  FAIL ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`); }
}
function section(t) { console.log(`\n== ${t}`); }

async function api(method, p, body, { form } = {}) {
  const headers = { Authorization: `Bearer ${TOKEN}` };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + p, { method, headers, body: payload });
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Compile is async since Task 12: POST returns 202 { compileJobId }, not the
// rubric itself. Poll the compile-job row until it leaves queued/running,
// then fetch the rubric the same way ScreeningRubricPage.jsx's poll loop
// does. Returns the raw POST response (for status-code checks), the settled
// compile-job row, the fetched rubric (or null if the job never reached
// 'done') and how long the whole round trip took.
async function compileAndWait(jobId, body) {
  const t0 = Date.now();
  const started = await api('POST', `/screening/jobs/${jobId}/rubric/compile`, body);
  let job = null;
  let rubric = null;
  if (started.status === 202 && started.data && started.data.compileJobId) {
    const compileJobId = started.data.compileJobId;
    // 10-minute wall clock (evals/compilePoll.js): a job that never settles
    // comes back as { status: 'timeout', error } and fails the caller's check.
    job = await pollCompileJob({
      poll: async () => (await api('GET', `/screening/compile-jobs/${compileJobId}`)).data,
    });
    if (job.status === 'done') {
      const got = await api('GET', `/screening/jobs/${jobId}/rubric`);
      rubric = got.data && got.data.rubric;
    }
  }
  return { started, job, rubric, elapsedS: (Date.now() - t0) / 1000 };
}

const created = { jobId: null, applicationId: null, candidateId: null, bulkBatchId: null, bulkCandidateIds: [] };

// What the sweep pays for, printed before it starts: three rubric compiles (the
// first build and two forced rebuilds) and seven scoring runs (the manual upload,
// one forced re-score, five bulk-upload rows), plus three short routing probes.
const SWEEP_COMPILES = 3;
const SWEEP_SCORING_RUNS = 7;

async function main() {
  TOKEN = await mintToken();
  if (!RESUME || !fs.existsSync(RESUME)) throw new Error(`resume not found (pass --resume <pdf>): ${RESUME || 'none in uploads/resumes'}`);
  console.log(formatEstimate(estimateSpend({ apps: SWEEP_SCORING_RUNS, compiles: SWEEP_COMPILES, policyFor })));

  // ---------------------------------------------------------------- AI routing
  section("AI routing: JD parsing, mock-interview MCQs and voice screening follow the admin's model pick, live");
  // The unit suite proves createModelRouter wiring only against a fake router
  // and a fake DB. Two things a fake cannot show: (1) whether the real fetch
  // call actually lands on the provider the stored selection names, and (2)
  // whether that provider's key on THIS account actually works. Confirmed live
  // before writing this check: GROQ_API_KEY here 401s ("Invalid API Key") while
  // DEEPSEEK_API_KEY works — the same fact services/groq.js's own comments
  // record ("DeepSeek is the provider that actually works on this account").
  // So the stored selection is pointed at DeepSeek for exactly the span of this
  // section — proving the fix against a call that can actually succeed, not
  // whatever happened to be left in the admin's pick — and put back in a
  // finally, pass or fail, so nothing an admin sees on the AI Usage screen is
  // left touched. This never runs against the scratch job below, so a failure
  // here does not stop it or leave anything for cleanup() to find.
  const AI_CFG_KEY = 'primary_model';
  const originalAiCfg = await prisma.aIConfig.findUnique({ where: { key: AI_CFG_KEY } });
  const SWEEP_MODEL_SELECTION = 'deepseek:deepseek-flash';
  await prisma.aIConfig.upsert({
    where: { key: AI_CFG_KEY },
    update: { value: SWEEP_MODEL_SELECTION },
    create: { key: AI_CFG_KEY, value: SWEEP_MODEL_SELECTION },
  });
  try {
    const cfgRow = await prisma.aIConfig.findUnique({ where: { key: AI_CFG_KEY } });
    const activeSelection = parseModelSelection(cfgRow?.value);
    const expectedHost = new URL(resolveProviderConfig(activeSelection.provider).baseUrl).host;
    console.log(`  active selection: ${activeSelection.provider}:${activeSelection.model} -> ${expectedHost}`);

    // The host is read off the real outbound fetch, not recomputed from the
    // same selection logic a second time — a client built with the wrong
    // baseURL, or a stale cached one, shows up here as a host mismatch.
    const capturedHosts = [];
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      try { capturedHosts.push(new URL(typeof input === 'string' ? input : input.url).host); } catch { /* leave uncaptured, the check below will surface it as a miss */ }
      return realFetch(input, init);
    };
    const sectionStart = new Date();

    let t0 = Date.now();
    const jd = await parseJDText('Senior Backend Engineer, Bangalore. 3-6 years Node.js and Postgres. On-site.');
    console.log(`  (JD parse took ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    check('JD parse call reached the active provider', capturedHosts.at(-1) === expectedHost, { hit: capturedHosts.at(-1), expected: expectedHost });
    check('JD parse -> real jobTitle extracted, not the error fallback', typeof jd?.jobTitle === 'string' && jd.jobTitle.length > 0, jd && jd.jobTitle);

    t0 = Date.now();
    const mcqs = await generateMCQs('Senior Backend Engineer needing Node.js, Postgres and REST API design.', 'Senior Backend Engineer', 1);
    console.log(`  (MCQ gen took ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    check('MCQ gen call reached the active provider', capturedHosts.at(-1) === expectedHost, { hit: capturedHosts.at(-1), expected: expectedHost });
    check('MCQ gen -> a well-shaped question, not the error fallback []', Array.isArray(mcqs) && mcqs.length > 0 && typeof mcqs[0].question === 'string' && Array.isArray(mcqs[0].options) && Number.isInteger(mcqs[0].correctOption), mcqs);

    t0 = Date.now();
    const turn = await evaluateAnswer({
      question: { id: 'sweep_q1', question: 'Are you open to relocating to Bangalore?' },
      answer: 'Yes, I can relocate.',
      candidateName: 'Sweep Candidate',
      jobTitle: 'Senior Backend Engineer',
    });
    console.log(`  (voice screening turn took ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    check('voice screening call reached the active provider', capturedHosts.at(-1) === expectedHost, { hit: capturedHosts.at(-1), expected: expectedHost });
    check('voice screening turn -> real evaluated shape', turn && typeof turn.usefulAnswer === 'string' && typeof turn.acknowledgement === 'string' && typeof turn.shouldFollowUp === 'boolean', turn);

    global.fetch = realFetch;

    // logUsage() (services/groq.js) fires without being awaited by any of the
    // three callers, so the AILog row can land a beat after the call returns —
    // poll briefly rather than reading a false "no row" on a local write that's
    // simply still in flight. A row here is proof of a genuine round trip: it
    // is only written after a real completion comes back, never on the
    // in-code error fallback.
    let logs = [];
    for (let i = 0; i < 15; i++) {
      logs = await prisma.aILog.findMany({ where: { feature: { in: ['jd_parse', 'mcq_gen', 'voice_screen_answer'] }, createdAt: { gte: sectionStart } }, orderBy: { createdAt: 'asc' } });
      if (logs.length >= 3) break;
      await sleep(200);
    }
    for (const l of logs) console.log(`  ${l.feature}: ${l.totalTokens} tokens, ${formatInr(rowInr(l, { inr: 'estimatedCostInr', usd: 'estimatedCostUsd' }))}, ${l.durationMs}ms`);
    check('all three logged a real AILog row on the active provider', logs.length === 3 && logs.every((l) => { try { return JSON.parse(l.metadata || '{}').provider === activeSelection.provider; } catch { return false; } }), logs.map((l) => [l.feature, l.metadata]));
  } finally {
    if (originalAiCfg) await prisma.aIConfig.update({ where: { key: AI_CFG_KEY }, data: { value: originalAiCfg.value } });
    else await prisma.aIConfig.delete({ where: { key: AI_CFG_KEY } }).catch(() => {});
  }

  // ---------------------------------------------------------------- setup
  section('Setup: duplicate + publish a copy of the source job');
  let r = await api('POST', `/jobs/${SOURCE_JOB}/duplicate`);
  check('duplicate → 201', r.status === 201, r);
  created.jobId = r.data.id;
  const J = created.jobId;
  check('duplicate is draft with (Copy) title', r.data.status === 'draft' && /\(Copy\)$/.test(r.data.title), r.data.title);
  // The copy carries the source's screening questions; a manual upload would then
  // demand answers. Clear them so the upload path scores immediately.
  r = await api('PUT', `/jobs/${J}`, { screeningQuestions: [] });
  check('clear screening questions → 200', r.status === 200, r);
  r = await api('PATCH', `/jobs/${J}/status`, { status: 'published' });
  check('publish → 200', r.status === 200 && r.data.status === 'published', r);

  // ---------------------------------------------------------------- rubric: empty
  section('Rubric: nothing yet');
  r = await api('GET', `/screening/jobs/${J}/rubric`);
  check('GET rubric on fresh job → {rubric:null}', r.status === 200 && r.data.rubric === null, r);
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`);
  check('freeze with no rubric → 4xx', r.status >= 400 && r.status < 500, r);
  r = await api('POST', `/screening/jobs/${J}/rubric/synthesize`);
  check('synthesize with no rubric → 4xx with message', r.status >= 400 && r.status < 500 && /compile/i.test(r.data.error || ''), r);

  // ---------------------------------------------------------------- compile
  section('Rubric: compile (3-way consensus, real model calls)');
  const compile1 = await compileAndWait(J, {});
  console.log(`  (compile took ${compile1.elapsedS.toFixed(1)}s)`);
  check('compile → 202, settles done', compile1.started.status === 202 && compile1.job && compile1.job.status === 'done', { started: compile1.started.status, job: compile1.job });
  let rubric = compile1.rubric;
  check('compile returns draft rubric', rubric && rubric.status === 'draft', rubric && rubric.status);
  const rules = rubric?.rules || [];
  check('compile produced rules', rules.length > 0, rules.length);
  const p0s = rules.filter((x) => x.type === 'p0' && (x.status || 'active') === 'active' && !x.hardFilter);
  const baselines = rules.filter((x) => x.type === 'baseline' && (x.status || 'active') === 'active' && !x.hardFilter);
  const redFlags = rules.filter((x) => x.type === 'red_flag');
  const hardFilters = rules.filter((x) => x.hardFilter);
  console.log(`  rules: ${rules.length} (p0 ${p0s.length}, baseline ${baselines.length}, red_flag ${redFlags.length}, hard ${hardFilters.length})`);
  check('every rule has ruleId/type/description', rules.every((x) => x.ruleId && x.type && x.description), null);
  check('red-flag rules carry a numeric scorePenalty', redFlags.length === 0 || redFlags.every((x) => Number.isFinite(x.scorePenalty)), redFlags.map((x) => x.scorePenalty));
  check('penaltyLimits present', rubric && rubric.penaltyLimits && Number.isFinite(rubric.penaltyLimits.perFlag), rubric && rubric.penaltyLimits);
  const poolSum = [...p0s, ...baselines].reduce((a, x) => a + (Number(x.weight) || 0), 0);
  console.log(`  scored pool sums to ${poolSum}`);
  check('coverage block present', rubric && rubric.coverage !== undefined, Object.keys(rubric || {}));

  r = await api('GET', `/screening/jobs/${J}/rubric`);
  check('GET rubric after compile → same version', r.status === 200 && r.data.rubric && r.data.rubric.id === rubric.id, r.data.rubric && r.data.rubric.id);
  const versionId = rubric.id;

  // ---------------------------------------------------------------- edits
  section('Rubric: edits');
  const editable = p0s[0] || baselines[0];
  const other = baselines.find((x) => x.ruleId !== editable.ruleId) || p0s.find((x) => x.ruleId !== editable.ruleId);
  const zeroTarget = [...p0s, ...baselines].find((x) => x.ruleId !== editable.ruleId && x.ruleId !== other?.ruleId);
  check('enough scored rules to test edits', Boolean(editable && other && zeroTarget), { editable: !!editable, other: !!other, zeroTarget: !!zeroTarget });

  // weight change: preview first
  const newWeight = (Number(editable.weight) || 10) + 7;
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: editable.ruleId, weight: newWeight }] });
  check('weight edit without confirm → requiresConfirmation, not applied', r.status === 200 && r.data.requiresConfirmation === true && r.data.applied === false, r.data);
  check('weight preview .changed = true', r.data.weightPreview && r.data.weightPreview.changed === true, r.data.weightPreview);
  check('weight preview sums to 100', r.data.weightPreview && r.data.weightPreview.totalAfter === 100, r.data.weightPreview && r.data.weightPreview.totalAfter);
  let row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: editable.ruleId } });
  check('DB unchanged after preview', row && row.weight === editable.weight, row && row.weight);
  const previewed = r.data.weightPreview?.after?.find((x) => x.ruleId === editable.ruleId)?.weight;

  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: editable.ruleId, weight: newWeight }], confirmWeightChange: true });
  check('weight edit with confirm → applied', r.status === 200 && r.data.applied === true, r.data);
  row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: editable.ruleId } });
  check('DB weight equals what preview promised', row && row.weight === previewed, { db: row && row.weight, previewed });
  let allRows = await prisma.rubricRule.findMany({ where: { rubricVersionId: versionId } });
  const dbPool = allRows.filter((x) => x.status === 'active' && !x.hardFilter && (x.type === 'p0' || x.type === 'baseline')).reduce((a, x) => a + x.weight, 0);
  check('DB scored pool sums to 100 after confirm', dbPool === 100, dbPool);

  // description edit
  const marker = `SWEEP-EDIT-${Date.now()}`;
  const newDesc = `${editable.description} (${marker})`;
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: editable.ruleId, description: newDesc }] });
  check('description edit → applied without weight confirm', r.status === 200 && r.data.applied === true && !r.data.requiresConfirmation, r.data);
  row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: editable.ruleId } });
  check('DB description updated', row && row.description === newDesc, row && row.description);

  // penalty on a red flag
  if (redFlags.length) {
    const rf = redFlags[0];
    r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: rf.ruleId, scorePenalty: 9 }] });
    check('penalty edit on red_flag → applied, no weight confirm', r.status === 200 && r.data.applied === true && !r.data.requiresConfirmation, r.data);
    row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: rf.ruleId } });
    check('DB scorePenalty = 9', row && row.scorePenalty === 9, row && row.scorePenalty);
    r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: rf.ruleId, scorePenalty: 99 }] });
    row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: rf.ruleId } });
    check('penalty 99 clamped to perFlag limit', row && row.scorePenalty === rubric.penaltyLimits.perFlag, { db: row && row.scorePenalty, limit: rubric.penaltyLimits.perFlag, status: r.status });
    r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: rf.ruleId, scorePenalty: 9 }] });
  }
  // penalty on a non red flag
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: other.ruleId, scorePenalty: 5 }] });
  check('penalty on non-red-flag → 4xx', r.status >= 400 && r.status < 500, r);

  // disable a rule
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: other.ruleId, status: 'disabled' }] });
  check('disable → requires confirm (pool moves)', r.status === 200 && r.data.requiresConfirmation === true, r.data);
  check('disable preview lists it in droppedOut', r.data.weightPreview && r.data.weightPreview.droppedOut.some((x) => x.ruleId === other.ruleId), r.data.weightPreview && r.data.weightPreview.droppedOut);
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: other.ruleId, status: 'disabled' }], confirmWeightChange: true });
  check('disable with confirm → applied', r.status === 200 && r.data.applied === true, r.data);
  row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: other.ruleId } });
  check('DB status disabled', row && row.status === 'disabled', row && row.status);

  // weight 0
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: zeroTarget.ruleId, weight: 0 }], confirmWeightChange: true });
  check('weight 0 with confirm → applied', r.status === 200 && r.data.applied === true, r.data);
  row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: zeroTarget.ruleId } });
  check('DB weight = 0 (not renormalised away)', row && row.weight === 0, row && row.weight);
  allRows = await prisma.rubricRule.findMany({ where: { rubricVersionId: versionId } });
  const pool2 = allRows.filter((x) => x.status === 'active' && !x.hardFilter && (x.type === 'p0' || x.type === 'baseline')).reduce((a, x) => a + x.weight, 0);
  check('pool still 100 with a zero rule', pool2 === 100, pool2);
  const zeroDesc = zeroTarget.description;

  // recruiter param
  r = await api('POST', `/screening/jobs/${J}/rubric/params`, { param: { type: 'instructions', text: 'Sweep: prefer candidates with fintech exposure.' } });
  check('add recruiter param → recorded', r.status === 200 && r.data.recorded === true, r);
  const paramLogs = await prisma.screeningDecisionLog.count({ where: { jobId: J, action: 'recruiter_param' } });
  check('param logged in DB', paramLogs === 1, paramLogs);
  r = await api('POST', `/screening/jobs/${J}/rubric/params`, { param: 'not an object' });
  check('bad param → 4xx', r.status >= 400 && r.status < 500, r);

  // ---------------------------------------------------------------- freeze
  section('Rubric: freeze');
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`, {});
  check('freeze → 200', r.status === 200, r);
  check('frozen version 1', r.data.frozen && r.data.frozen.version === 1, r.data.frozen);
  check('scoringStarted = 0 (no applicants yet)', r.data.scoringStarted === 0, r.data.scoringStarted);
  const frozenV = await prisma.rubricVersion.findUnique({ where: { id: versionId } });
  check('DB status frozen', frozenV && frozenV.status === 'frozen', frozenV && frozenV.status);
  const prompt = frozenV?.finalEvaluationPrompt || '';
  check('finalEvaluationPrompt written at freeze', prompt.length > 200, prompt.length);
  check('prompt carries the edited description', prompt.includes(marker), null);
  check('prompt omits the weight-0 rule', !prompt.includes(zeroDesc), zeroDesc);
  check('prompt omits the disabled rule', !prompt.includes(other.description), other.description);
  const dsl = frozenV?.rubricDsl || {};
  const dslRules = Array.isArray(dsl.rubric_dsl?.rules) ? dsl.rubric_dsl.rules : [];
  const dslZero = dslRules.find((x) => x.rule_id === zeroTarget.ruleId);
  const dslEdited = dslRules.find((x) => x.rule_id === editable.ruleId);
  const dslDisabled = dslRules.find((x) => x.rule_id === other.ruleId);
  check('DSL overlay: weight-0 rule weight 0', dslZero && dslZero.weight === 0, dslZero && dslZero.weight);
  check('DSL overlay: edited description landed', dslEdited && dslEdited.description === newDesc, dslEdited && dslEdited.description);
  check('DSL overlay: disabled rule status disabled', dslDisabled && dslDisabled.status === 'disabled', dslDisabled && dslDisabled.status);
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: editable.ruleId, description: 'should not land' }] });
  check('edit after freeze → 409', r.status === 409, r);
  row = await prisma.rubricRule.findFirst({ where: { rubricVersionId: versionId, ruleId: editable.ruleId } });
  check('frozen row untouched', row && row.description === newDesc, row && row.description);

  // ---------------------------------------------------------------- upload + score
  section('Candidate: manual upload → scored against the frozen rubric');
  const email = `sweep-${Date.now()}@example.test`;
  const form = new FormData();
  form.append('jobId', J);
  form.append('candidateName', 'Sweep Candidate');
  form.append('candidateEmail', email);
  form.append('phone', '9999999999');
  form.append('resume', new Blob([fs.readFileSync(RESUME)], { type: 'application/pdf' }), 'sweep_resume.pdf');
  r = await api('POST', '/ats/manual-upload', undefined, { form });
  check('manual-upload → 201 SCORING', r.status === 201 && r.data.atsStatus === 'SCORING', r);
  created.applicationId = r.data.applicationId;
  created.candidateId = r.data.candidateId;
  const A = created.applicationId;
  let app = null;
  const t1 = Date.now();
  for (let i = 0; i < 60; i++) {
    await sleep(3000);
    const g = await api('GET', `/applications/${A}`);
    app = g.data;
    if (app && app.atsScore != null) break;
  }
  console.log(`  (scoring took ${((Date.now() - t1) / 1000).toFixed(0)}s)`);
  check('application scored within 3 min', app && app.atsScore != null, app && { atsScore: app.atsScore });
  let scores = await prisma.candidateScore.findMany({ where: { applicationId: A }, orderBy: { createdAt: 'asc' } });
  check('one CandidateScore row', scores.length === 1, scores.length);
  const s1 = scores[0];
  check('score row bound to the frozen version', s1 && s1.rubricVersionId === versionId, s1 && s1.rubricVersionId);
  // application.atsScore is the computed score (p0Score), the number the ring shows; overallScore is the banded internal one.
  check('p0Score matches application.atsScore', s1 && (s1.p0Score ?? s1.overallScore) === app.atsScore, { row: s1 && (s1.p0Score ?? s1.overallScore), app: app && app.atsScore });
  check('classification present', s1 && typeof s1.classification === 'string' && s1.classification.length > 0, s1 && s1.classification);
  const evid = await prisma.evidenceItem.count({ where: { candidateScoreId: s1?.id } });
  check('evidence items stored', evid > 0, evid);
  console.log(`  score ${s1?.overallScore} · ${s1?.classification} · ${evid} evidence items`);

  // what the detail screen reads
  check('detail carries advanced breakdown', app && app.atsBreakdown != null, app && Object.keys(app).filter((k) => /ats|screen|score/i.test(k)));

  // audit
  r = await api('GET', `/screening/scores/${s1.id}/audit`);
  check('score audit → 200', r.status === 200, r);
  const audit = r.data;
  check('audit computed.overallScore equals stored score', audit?.computed?.overallScore === s1.overallScore, { audit: audit && audit.computed, stored: s1.overallScore });
  check('audit lists per-rule arithmetic', Array.isArray(audit?.rules) && audit.rules.length > 0, audit && audit.rules && audit.rules.length);
  check('audit exposes the red-flag penalty applied', Number.isFinite(audit?.computed?.redFlagPenalty), audit && audit.computed && audit.computed.redFlagPenalty);

  // rescore
  section('Candidate: re-score button');
  // Task 40: same resume, same frozen rubric -> the stored score, no model call.
  r = await api('POST', `/ats/score/${A}`);
  check('rescore of an unchanged candidate → 200, reused, no new row', r.status === 200 && r.data.scored && r.data.scored.reused === true, r);
  scores = await prisma.candidateScore.findMany({ where: { applicationId: A }, orderBy: { createdAt: 'asc' } });
  check('unforced rescore wrote no CandidateScore row', scores.length === 1, scores.length);
  r = await api('POST', `/ats/score/${A}`, { force: true });
  check('forced rescore → 200 scored', r.status === 200 && r.data.scored && r.data.scored.status === 'scored' && !r.data.scored.reused, r);
  scores = await prisma.candidateScore.findMany({ where: { applicationId: A }, orderBy: { createdAt: 'asc' } });
  check('forced rescore added a second CandidateScore row', scores.length === 2, scores.length);
  r = await api('POST', `/ats/score/${A}`, { force: true });
  check('second forced rescore inside 10 minutes → 429', r.status === 429 && r.data.code === 'FORCED_RESCORE_TOO_SOON', r);
  const g2 = await api('GET', `/applications/${A}`);
  check('application.atsScore follows the latest row', g2.data.atsScore === (scores[1].p0Score ?? scores[1].overallScore), { app: g2.data.atsScore, latest: scores[1].p0Score ?? scores[1].overallScore });
  console.log(`  first ${scores[0].overallScore} → rescore ${scores[1].overallScore} (${scores[1].classification})`);

  // cohort + adverse impact
  section('Candidate: cohort + adverse impact');
  r = await api('PATCH', `/screening/applications/${A}/cohort`, { cohort: 'sweep-A' });
  check('set cohort → 200 echoes cohort', r.status === 200 && r.data.cohort === 'sweep-A', r);
  const appRow = await prisma.application.findUnique({ where: { id: A }, select: { cohort: true } });
  check('DB cohort persisted', appRow && appRow.cohort === 'sweep-A', appRow);
  r = await api('GET', `/screening/jobs/${J}/adverse-impact`);
  check('adverse-impact → 200', r.status === 200, r);
  check('adverse-impact: one cohort → not applicable, says why', r.data.applicable === false && r.data.cohortsAssigned === 1 && /two cohorts/i.test(r.data.reason || ''), r.data);

  // review queue + record review
  section('Candidate: review queue');
  r = await api('GET', `/screening/review-queue?jobId=${J}`);
  check('review-queue → 200 {data,total}', r.status === 200 && Array.isArray(r.data.data) && Number.isFinite(r.data.total), r.data && Object.keys(r.data));
  r = await api('POST', `/screening/scores/${scores[1].id}/review`, { decision: 'approve', note: 'sweep' });
  check('record review → reviewed', r.status === 200 && r.data.reviewed === true, r);
  const reviewed = await prisma.candidateScore.findUnique({ where: { id: scores[1].id } });
  check('DB review recorded', reviewed && (reviewed.reviewDecision === 'approve' || reviewed.humanDecision === 'approve' || reviewed.reviewedAt), reviewed && Object.keys(reviewed).filter((k) => /review|decision/i.test(k)).map((k) => [k, reviewed[k]]));
  r = await api('POST', `/screening/scores/${scores[1].id}/review`, { decision: 'maybe' });
  check('bad decision → 400', r.status === 400, r);

  // list endpoints the applicants screen reads
  section('Applicants list');
  r = await api('GET', `/applications/job/${J}`);
  const list = Array.isArray(r.data) ? r.data : (r.data.applications || r.data.data || []);
  check('GET /applications/job/:jobId lists the app with its score', r.status === 200 && list.some((x) => x.id === A && x.atsScore === g2.data.atsScore), { status: r.status, n: list.length });
  r = await api('GET', `/applications/all?jobId=${J}`);
  const all = Array.isArray(r.data) ? r.data : (r.data.applications || r.data.data || []);
  check('GET /applications/all includes it', r.status === 200 && all.some((x) => x.id === A), { status: r.status, n: all.length });

  // ---------------------------------------------------------------- proxy block
  section('Rubric v2: proxy hard filter must be blocked at freeze');
  const compile2 = await compileAndWait(J, { force: true });
  check('compile force → new draft', compile2.started.status === 202 && compile2.job && compile2.job.status === 'done' && compile2.rubric && compile2.rubric.status === 'draft' && compile2.rubric.id !== versionId, compile2.rubric && compile2.rubric.status);
  const v2 = compile2.rubric;
  const v2rules = v2?.rules || [];
  const target = v2rules.find((x) => (x.type === 'p0' || x.type === 'baseline') && !x.hardFilter);
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: target.ruleId, description: 'Must be under 30 years old and unmarried', hardFilter: true }], confirmWeightChange: true });
  check('proxy wording + hardFilter → applied to draft', r.status === 200 && r.data.applied === true, r.data);
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`, {});
  check('freeze with proxy hard filter → 422 PROXY_BLOCKED', r.status === 422 && (r.data.code === 'PROXY_BLOCKED' || /proxy/i.test(JSON.stringify(r.data))), r);
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`, { acknowledgedProxies: true });
  check('acknowledging does not unblock a blocking proxy', r.status === 422, r.status);
  const v2row = await prisma.rubricVersion.findUnique({ where: { id: v2.id } });
  check('v2 still draft after refused freeze', v2row && v2row.status === 'draft', v2row && v2row.status);
  const v1row = await prisma.rubricVersion.findUnique({ where: { id: versionId } });
  check('v1 still frozen after refused freeze', v1row && v1row.status === 'frozen', v1row && v1row.status);
  // fix the wording, unmark, freeze for real
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: [{ ruleId: target.ruleId, description: target.description, hardFilter: false }], confirmWeightChange: true });
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`, {});
  check('freeze after fixing wording → 200 v2', r.status === 200 && r.data.frozen && r.data.frozen.version === 2, r);
  const v1after = await prisma.rubricVersion.findUnique({ where: { id: versionId } });
  check('v1 superseded once v2 froze', v1after && v1after.status === 'superseded', v1after && v1after.status);
  r = await api('GET', `/applications/${A}`);
  check('existing score untouched by v2 freeze (no pending apps)', r.data.atsScore === g2.data.atsScore, { before: g2.data.atsScore, after: r.data.atsScore });

  // ---------------------------------------------------------------- zero pool
  section('Rubric v3: all scored weights 0 must be refused');
  const compile3 = await compileAndWait(J, { force: true });
  check('compile force → new draft (v3)', compile3.started.status === 202 && compile3.job && compile3.job.status === 'done', compile3.job);
  const v3 = compile3.rubric;
  const scoredV3 = (v3?.rules || []).filter((x) => (x.type === 'p0' || x.type === 'baseline') && !x.hardFilter && (x.status || 'active') === 'active');
  r = await api('PATCH', `/screening/jobs/${J}/rubric/rules`, { ruleUpdates: scoredV3.map((x) => ({ ruleId: x.ruleId, weight: 0 })), confirmWeightChange: true });
  check('zeroing every scored rule → applied', r.status === 200 && r.data.applied === true, r.data);
  r = await api('POST', `/screening/jobs/${J}/rubric/freeze`, {});
  check('freeze with zero pool → 422 ZERO_WEIGHT_POOL', r.status === 422 && r.data.code === 'ZERO_WEIGHT_POOL', r);

  // ---------------------------------------------------------------- erasure
  section('Erasure: admin deletes the sweep candidate');
  r = await api('DELETE', `/screening/candidates/${created.candidateId}/data`);
  check('erase → 200 erased', r.status === 200 && r.data.erased === true && r.data.mode === 'identity', r);
  const log = await prisma.erasureLog.findFirst({ where: { candidateId: created.candidateId } });
  check('ErasureLog row written', Boolean(log), log);
  const erasedApp = await prisma.application.findUnique({ where: { id: A }, select: { resumeText: true, resumeUrl: true } });
  check('application content cleared', erasedApp && !erasedApp.resumeText, erasedApp);
  const erasedCand = await prisma.candidate.findUnique({ where: { id: created.candidateId }, select: { email: true, name: true } });
  check('candidate identity anonymised', erasedCand && erasedCand.email !== email, erasedCand);
  const erasedScore = await prisma.candidateScore.findFirst({ where: { applicationId: A }, orderBy: { createdAt: 'desc' } });
  const erasedEvid = await prisma.evidenceItem.findFirst({ where: { candidateScoreId: erasedScore?.id } });
  check('evidence quotes cleared', !erasedEvid || erasedEvid.evidenceQuote == null, erasedEvid && erasedEvid.evidenceQuote);
  r = await api('GET', `/applications/${A}`);
  check('detail still loads after erasure (no 500)', r.status === 200, r.status);
  r = await api('DELETE', `/screening/candidates/00000000-0000-0000-0000-000000000000/data`);
  check('erase unknown candidate → 404', r.status === 404, r.status);

  // ---------------------------------------------------------------- bulk upload
  section('Bulk upload: 5 resume files parsed, committed and scored on job J');
  // The unit suite injects a fake extractor and a fake scorer for every bulk-
  // upload test, so none of it proves a real PDF survives parse -> review ->
  // commit -> real DeepSeek scoring. Job J is already published and already
  // carries a frozen rubric (v2, from the proxy-block section above) — bulkParse
  // requires job.status === 'published' and nothing else, so reusing J here
  // means this section rides the SAME frozen rubric the manual-upload section
  // above already proved scores correctly, instead of paying for a second real
  // 3-way-consensus compile for zero additional proof.
  // BULK_RESUMES is chosen at the top of the file (--bulk-resumes, or the PDFs
  // in uploads/resumes after the manual-upload one).
  check('all 5 bulk resumes present on disk', BULK_RESUMES.length === 5 && BULK_RESUMES.every((f) => fs.existsSync(f)), BULK_RESUMES.length === 5 ? BULK_RESUMES.filter((f) => !fs.existsSync(f)).length : `${BULK_RESUMES.length} given, 5 needed`);

  const bulkForm = new FormData();
  bulkForm.append('jobId', J);
  for (const f of BULK_RESUMES) bulkForm.append('resumes', new Blob([fs.readFileSync(f)], { type: 'application/pdf' }), path.basename(f));
  const t2 = Date.now();
  r = await api('POST', '/ats/bulk-upload/parse', undefined, { form: bulkForm });
  console.log(`  (bulk parse took ${((Date.now() - t2) / 1000).toFixed(1)}s)`);
  check('bulk parse → 200 with a batchId', r.status === 200 && typeof r.data.batchId === 'string', r);
  const batchId = r.data.batchId;
  created.bulkBatchId = batchId;
  const parseItems = Array.isArray(r.data.items) ? r.data.items : [];
  check('bulk parse returned 5 items', parseItems.length === 5, parseItems.length);
  check('every item parsed, none failed extraction', parseItems.every((it) => it.status === 'parsed'), parseItems.map((it) => [it.fileName, it.status, it.failureReason]));
  check('every item extracted a candidateName', parseItems.every((it) => typeof it.candidateName === 'string' && it.candidateName.length > 0), parseItems.map((it) => [it.fileName, it.candidateName]));
  check('every item extracted a candidateEmail', parseItems.every((it) => typeof it.candidateEmail === 'string' && it.candidateEmail.includes('@')), parseItems.map((it) => [it.fileName, it.candidateEmail]));

  // The 5 resumes may already belong to candidates from
  // earlier applications on other jobs (their email is what de-dupes them,
  // not the file) — cleanup below must only ever delete a candidate this run
  // itself created, never one that pre-dates the sweep. Checked here, before
  // commit, since after commit every one of them will look "used".
  const preexistingEmails = new Set();
  for (const it of parseItems) {
    if (!it.candidateEmail) continue;
    const existing = await prisma.candidate.findUnique({ where: { email: it.candidateEmail }, select: { id: true } });
    if (existing) preexistingEmails.add(it.candidateEmail);
  }

  // bulkCommit (atsController.js) now answers as soon as the applications
  // exist, and scores them in the background — the same fire-and-forget shape
  // manual-upload and batchScoreJob use. It used to await every row's real
  // DeepSeek call at DEFAULT_SCORE_CONCURRENCY=5 before answering, which put
  // minutes of model calls inside one HTTP request.
  //
  // So the timing below is now a near-zero number and the POLL is where the
  // real work is observed. Both are worth keeping: a commit that suddenly
  // takes tens of seconds again means the scoring phase has been pulled back
  // into the request, and the poll is what proves the backgrounded half
  // actually ran rather than being dropped on the floor.
  const t3 = Date.now();
  r = await api('POST', `/ats/bulk-upload/${batchId}/commit`, {
    rows: parseItems.map((it) => ({ itemId: it.id, candidateName: it.candidateName, candidateEmail: it.candidateEmail, phone: it.phone })),
  });
  console.log(`  (bulk commit — parse, create, and score all 5 — took ${((Date.now() - t3) / 1000).toFixed(1)}s)`);
  check('bulk commit → 200', r.status === 200, r);
  check('bulk commit tallies committed+skipped+failed = 5', ((r.data.committed || 0) + (r.data.skipped || 0) + (r.data.failed || 0)) === 5, r.data);
  check('bulk commit: all 5 committed, none skipped or failed', r.data.committed === 5 && r.data.skipped === 0 && r.data.failed === 0, r.data);

  let bulkStatusData = null;
  for (let i = 0; i < 60; i++) {
    const g = await api('GET', `/ats/bulk-upload/${batchId}/status`);
    bulkStatusData = g.data;
    if (bulkStatusData && bulkStatusData.status === 'done') break;
    await sleep(3000);
  }
  check('batch reached status done within 3 min', bulkStatusData && bulkStatusData.status === 'done', bulkStatusData && bulkStatusData.status);
  const finalItems = (bulkStatusData && bulkStatusData.items) || [];
  check('status reports all 5 items', finalItems.length === 5, finalItems.length);
  check('every item reached scored', finalItems.every((it) => it.status === 'scored'), finalItems.map((it) => [it.fileName, it.status, it.failureReason]));
  check('every item has a numeric atsScore', finalItems.every((it) => Number.isFinite(it.atsScore)), finalItems.map((it) => [it.fileName, it.atsScore]));
  check('every item has an applicationId', finalItems.every((it) => typeof it.applicationId === 'string'), finalItems.map((it) => it.applicationId));
  console.log('  scores: ' + finalItems.map((it) => `${it.fileName.slice(0, 34)}=${it.atsScore}`).join(', '));

  // Cross-check straight against Postgres, not just the status endpoint's own
  // read of it — the same discipline the manual-upload section above applies.
  const bulkAppIds = finalItems.map((it) => it.applicationId).filter(Boolean);
  const bulkApps = await prisma.application.findMany({ where: { id: { in: bulkAppIds } }, select: { id: true, atsScore: true, jobId: true, candidateId: true } });
  check('DB: 5 application rows exist, all on job J', bulkApps.length === 5 && bulkApps.every((a) => a.jobId === J), bulkApps.length);
  check('DB: application.atsScore matches the batch item score', bulkApps.every((a) => finalItems.find((it) => it.applicationId === a.id)?.atsScore === a.atsScore), bulkApps.map((a) => a.atsScore));
  const bulkScoreRows = await prisma.candidateScore.findMany({ where: { applicationId: { in: bulkAppIds } } });
  check('DB: one CandidateScore row per application', bulkScoreRows.length === 5, bulkScoreRows.length);
  check('DB: every bulk score is bound to the frozen v2 rubric', bulkScoreRows.every((s) => s.rubricVersionId === v2.id), bulkScoreRows.map((s) => s.rubricVersionId));

  for (const it of finalItems) {
    if (!it.applicationId || preexistingEmails.has(it.candidateEmail)) continue;
    const app = bulkApps.find((a) => a.id === it.applicationId);
    if (app) created.bulkCandidateIds.push(app.candidateId);
  }
}

async function cleanup() {
  section('Cleanup');
  const J = created.jobId;
  if (!J) return;
  try {
    // Dependency order. Everything here belongs to the sweep job only.
    const appIds = (await prisma.application.findMany({ where: { jobId: J }, select: { id: true } })).map((a) => a.id);
    const scoreIds = (await prisma.candidateScore.findMany({ where: { applicationId: { in: appIds } }, select: { id: true } })).map((s) => s.id);
    await prisma.evidenceItem.deleteMany({ where: { candidateScoreId: { in: scoreIds } } });
    await prisma.screeningDecisionLog.deleteMany({ where: { OR: [{ jobId: J }, { applicationId: { in: appIds } }] } });
    await prisma.candidateScore.deleteMany({ where: { id: { in: scoreIds } } });
    await prisma.screeningRun.deleteMany({ where: { jobId: J } }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: { applicationId: { in: appIds } } }).catch(() => {});
    await prisma.note.deleteMany({ where: { applicationId: { in: appIds } } }).catch(() => {});
    await prisma.application.deleteMany({ where: { id: { in: appIds } } });
    // BulkUploadItem cascades off BulkUploadBatch (onDelete: Cascade,
    // schema.prisma), so deleting the batch row alone clears its items.
    // BulkUploadItem.applicationId is a plain string column, not an FK, so
    // this has no ordering dependency on the application delete above — it
    // just needs to land before the job delete below, since BulkUploadBatch
    // holds an un-cascaded FK to Job.
    await prisma.bulkUploadBatch.deleteMany({ where: { jobId: J } });
    const versions = (await prisma.rubricVersion.findMany({ where: { jobId: J }, select: { id: true } })).map((v) => v.id);
    await prisma.rubricRule.deleteMany({ where: { rubricVersionId: { in: versions } } });
    await prisma.rubricVersion.deleteMany({ where: { jobId: J } });
    if (created.candidateId) {
      await prisma.erasureLog.deleteMany({ where: { candidateId: created.candidateId } });
      await prisma.candidate.delete({ where: { id: created.candidateId } }).catch((e) => console.log('  candidate delete:', e.message.split('\n')[0]));
    }
    // Only candidates the bulk-upload section itself created (tracked there,
    // before commit, by checking which extracted emails pre-existed) — the 5
    // resumes may resolve to candidates from earlier applications, and those
    // are left untouched.
    for (const cid of created.bulkCandidateIds) {
      await prisma.candidate.delete({ where: { id: cid } }).catch((e) => console.log('  bulk candidate delete:', e.message.split('\n')[0]));
    }
    await prisma.job.delete({ where: { id: J } });
    console.log('  removed sweep job, rubric versions, applications, scores, candidate, bulk batch');
  } catch (e) {
    console.log('  cleanup incomplete:', e.message.split('\n')[0], '— job', J);
  }
}

main()
  .catch((e) => { console.error('\nSWEEP CRASHED:', e); failures.push({ name: 'crash', detail: e.message }); })
  .then(cleanup)
  .then(async () => {
    await prisma.$disconnect();
    console.log(`\n${passes.length} passed, ${failures.length} failed`);
    for (const f of failures) console.log(`  - ${f.name}${f.detail !== undefined ? ': ' + JSON.stringify(f.detail).slice(0, 300) : ''}`);
    process.exit(failures.length ? 1 : 0);
  });
