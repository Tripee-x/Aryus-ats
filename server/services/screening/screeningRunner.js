const crypto = require('crypto');
const { DomainError, notFound, invalid, conflict } = require('../job/jobErrors');
const { checkIngestionIntegrity } = require('../ingestion/integrityGate');
const { resumeSignals } = require('../ingestion/resumeSignals');
const { scanRulesForProxies, scanTextForProxies, requiresAcknowledgment, blockingFindings } = require('../compliance/proxyScanner');
const { adverseImpactFromScores } = require('../compliance/adverseImpact');
const { REVIEW_REASON, reviewReason } = require('./reviewReasons');
const { hardFilterBudget, blockingErrors, clampPenalty, MAX_RED_FLAG_PENALTY, validateRubric, isCoverageError, coverageTextOf, levelOf } = require('./rubricCompiler');
const { parseRequiredSkills } = require('./jdCoverage');
const { MAX_TOTAL_RED_FLAG_PENALTY, scoringConfigOf } = require('./scoreModel');
const { applyRuleRowsToDsl } = require('./rubricOverlay');
const { ruleIsConsidered, isInterviewProbe } = require('./ruleScope');
const { probeText, probeQuestionOf } = require('./displayVocabulary');
const { buildFinalEvaluationPrompt } = require('./finalEvaluationPrompt');
const { maskResume } = require('./piiMask');
const { resumeHashOf } = require('./scoreReuse');
const { headlineScore, bandLabelOf } = require('./headlineScore');
const { buildRecruiterSummary } = require('./recruiterSummary');
const { reviewReasonSentences } = require('./scoreExplanation');
const { withPlainWording, wordingOf } = require('./storedWording');

/**
 * The bridge between the pure engine (services/screening/*) and the product:
 * persistence, versioning, the freeze gate, and the decision log.
 *
 * The engine itself stays free of HTTP and Prisma. Everything stateful lives here.
 */
function createScreeningRunner({
  screeningRepo,
  jobRepo,
  applicationRepo,
  compileRubricForJob,
  synthesizeRubricForJob,
  scoreCandidate,
  toEngineFacts,
  parseResume,
  enrichTimeline,
  structureResume,
  scanIntegrity,
  /**
   * The model call path, injected.
   *
   * Without this the pipeline functions fall back to modelGateway's module-level
   * default, which has no usage logger, so the call would never reach the AI usage
   * screen.
   *
   * Passing it here also carries `meta` down to the usage row, which is what makes
   * spend attributable to a job and a candidate instead of landing in a null
   * column.
   */
  callModel,
}) {
  const hashJd = (text) => crypto.createHash('sha256').update(String(text || '')).digest('hex');

  /**
   * Everything a compile is built from, as one hash: the JD, the
   * recruiter's answers to the gap questions, their free-text priorities, and the
   * job's experience facts. Stored on the rubric row, so a compile request with
   * the same inputs returns that rubric instead of paying for a new 3-way build.
   * Order of answers, blank answers and surrounding whitespace do not count as a
   * change.
   */
  const compileInputHashOf = ({ jdHash, gapAnswers, recruiterEdits, jobFacts }) => {
    const answers = (Array.isArray(gapAnswers) ? gapAnswers : [])
      .map((a) => ({ q: String((a && a.question) || '').trim(), a: String((a && a.answer) || '').trim() }))
      .filter((a) => a.a)
      .sort((x, y) => (x.q < y.q ? -1 : x.q > y.q ? 1 : (x.a < y.a ? -1 : x.a > y.a ? 1 : 0)));
    return crypto.createHash('sha256').update(JSON.stringify({
      jd: jdHash,
      answers,
      edits: String(recruiterEdits || '').trim(),
      facts: { min: jobFacts.minExperience ?? null, max: jobFacts.maxExperience ?? null },
    })).digest('hex');
  };

  /**
   * Write a rubric as the job's next version. Two compiles (or a compile and a
   * synthesis) that read the same latest version collide on
   * @@unique([jobId, version]). On that clash the latest version is re-read and
   * the write retried as the one after it, so both builds are kept and no
   * already-paid model output is thrown away.
   */
  const VERSION_WRITE_ATTEMPTS = 5;
  const isVersionClash = (err) => Boolean(err && err.code === 'P2002'
    && (!err.meta || !err.meta.target || /version/.test(String(err.meta.target))));
  /**
   * Usage attribution for a compile or synthesis. JD_ANALYSIS and
   * RUBRIC_BUILD run before their RubricVersion row exists, so their usage rows
   * start with rubricVersionId NULL. Each
   * build puts one correlationId on every call it makes (failed attempts
   * included, see services/ai/dbUsageLogger.js); once the version row exists
   * those rows are back-filled with its id. The usage rows are written
   * fire-and-forget, so a row still in flight here keeps only the correlation id,
   * which is what the usage page groups by. Never fails the build.
   */
  async function attributeUsage(correlationId, rubricVersionId) {
    if (typeof screeningRepo.attributeUsageToRubric !== 'function') return;
    try {
      await screeningRepo.attributeUsageToRubric(correlationId, rubricVersionId);
    } catch (err) {
      console.warn('[screening] could not back-fill rubricVersionId on compile usage rows:', err.message);
    }
  }

  async function createNextRubricVersion(jobId, latest, create) {
    let base = latest;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await create(base ? base.version + 1 : 1);
      } catch (err) {
        if (!isVersionClash(err) || attempt >= VERSION_WRITE_ATTEMPTS) throw err;
        base = await screeningRepo.latestRubric(jobId);
      }
    }
  }

  /**
   * The JD itself can carry a discriminatory line even when the compiler
   * never turned it into a rule the rule-level scan would catch — e.g. a "Male
   * candidates only" sentence the model quietly dropped. Scanned so it surfaces
   * on the same rubric review screen, next to the rule-level findings, for the
   * same recruiter to see and acknowledge in one place.
   *
   * Every place that rebuilds `proxyWarnings` (compile, rule-edit/freeze sync,
   * synthesis) must include these, or a JD finding shown right after compile
   * disappears the moment anything else touches the rubric.
   */
  function jdProxyFindings(description) {
    return scanTextForProxies(description).map((f) => ({
      ruleId: null,
      category: f.category,
      severity: f.severity,
      matchedText: f.phrase,
      message: `JD: ${f.message}`,
      isHardFilter: false,
    }));
  }

  // ── Rubric ────────────────────────────────────────────────────────────────

  /**
   * Compile a rubric for a job. If a rubric already exists for the CURRENT JD
   * text, it is returned as-is rather than recompiled — that saves the compile
   * time and cost on every candidate, and it keeps rule IDs stable.
   *
   * A JD edit produces a NEW version rather than mutating the old one, because
   * historical scores reference the rubric that produced them.
   */
  async function compileForJob({ jobId, actorId, force = false, gapAnswers = [], recruiterEdits = '' }) {
    const job = await jobRepo.findById(jobId);
    if (!job) throw notFound('Job');
    if (!job.description || !job.description.trim()) {
      throw invalid('This job has no description, so there is nothing to compile a rubric from.');
    }

    const jdHash = hashJd(job.description);
    // requiredSkills reaches the compile as a must-cover list and as the coverage check.
    // It is NOT part of the input
    // hash below, so a skill edit alone does not force a paid recompile; Rebuild does.
    const jobFacts = {
      minExperience: job.minExperience ?? null,
      maxExperience: job.maxExperience ?? null,
      requiredSkills: parseRequiredSkills(job.requiredSkills),
    };
    const compileInputHash = compileInputHashOf({ jdHash, gapAnswers, recruiterEdits, jobFacts });
    const existing = await screeningRepo.latestRubric(jobId);

    // Reuse only a rubric built from exactly these inputs. An older row without
    // recorded inputs (compileInputHash null), or one a synthesis wrote,
    // is never taken as a match. `force` is the recruiter's explicit Rebuild.
    if (!force && existing && existing.jdHash === jdHash && existing.compileInputHash === compileInputHash) {
      return { rubric: existing, reused: true };
    }

    const correlationId = crypto.randomUUID();

    // Recruiter answers to the previous analysis's gap questions are fed back into
    // the build. Without them the model resolves its own open questions by guessing,
    // and a guessed answer becomes a requirement every candidate is judged against.
    const { jdAnalysis, config, warnings, consensus } = await compileRubricForJob({
      jdText: job.description,
      gapAnswers,
      recruiterEdits,
      jobFacts,
      // The title goes to the JD analysis beside the level; it is not part of compileInputHashOf (a title edit alone is not a recompile).
      jobTitle: job.title || '',
      ...(callModel ? { runCall: callModel } : {}),
      // What this spend was for. Without it a usage row has a null jobId and the
      // screen cannot say where the money went.
      meta: { jobId, actorId, stage: 'rubric_compile', correlationId },
    });

    const rules = ruleRowsFromConfig(config);

    const proxyWarnings = [...jdProxyFindings(job.description), ...scanRulesForProxies(rules)];

    const rubric = await createNextRubricVersion(jobId, existing, (version) => screeningRepo.createRubric(
      {
        jobId,
        version,
        jdHash,
        compileInputHash,
        status: 'draft',
        jdAnalysisJson: jdAnalysis,
        rubricDsl: config,
        finalEvaluationPrompt: config.final_evaluation_prompt || null,
        // What the extra compiles bought. Without it nothing downstream could tell a
        // rubric that three lenses agreed on from one salvaged out of a single
        // surviving build, and nobody would see the dropped requirements a recruiter
        // might want back.
        consensusJson: consensus || null,
        compilesUsed: consensus && Number.isFinite(consensus.compiles) ? consensus.compiles : null,
        agreementScore: consensus && Number.isFinite(consensus.agreementScore) ? consensus.agreementScore : null,
        warnings,
        proxyWarnings,
      },
      rules
    ));
    await attributeUsage(correlationId, rubric.id);

    await screeningRepo.log({
      jobId,
      actorId,
      action: 'rubric_compiled',
      detailJson: {
        version: rubric.version,
        ruleCount: rules.length,
        correlationId,
        // A degraded compile is worth finding in the log later, when someone is
        // asking why one job's rubric behaves unlike the rest.
        consensus: consensus
          ? {
            compiles: consensus.compiles,
            compilesRequested: consensus.compilesRequested,
            degraded: consensus.degraded,
            lenses: consensus.lenses,
            agreementScore: consensus.agreementScore,
            dropped: consensus.dropped,
          }
          : null,
        warnings,
        proxyWarnings,
        // Recorded so a rubric can be explained later by what the recruiter actually
        // resolved, not only by what the JD happened to say.
        gapAnswers: Array.isArray(gapAnswers) && gapAnswers.length ? gapAnswers : null,
      },
    });

    return { rubric, reused: false };
  }

  async function getRubric(jobId) {
    const rubric = await screeningRepo.latestRubric(jobId);
    if (!rubric) return null;
    // The description itself, not only the analysis of it. Whether a description is
    // thin is a fact about the description, and the rubric row stores only its hash.
    const job = await jobRepo.findById(jobId);
    return {
      ...rubric,
      // Which JD sentences produced no rule at all — the coverage gap a recruiter
      // needs to see before freezing.
      coverage: buildCoverage(rubric, job && job.description),
      requiresAcknowledgment: requiresAcknowledgment(rubric.proxyWarnings || []),
      // Flat, beside requiresAcknowledgment, because the screen asks one question
      // of it — was this rubric reconciled from as many independent reads as were
      // asked for — and consensusJson is a nine-field report to dig that out of.
      // The raw report stays on the row for the audit view.
      consensus: consensusSummary(rubric),
      // The review screen's penalty input and caption read these rather than
      // carrying their own copy of the numbers.
      penaltyLimits: { perFlag: MAX_RED_FLAG_PENALTY, total: MAX_TOTAL_RED_FLAG_PENALTY },
    };
  }

  /**
   * Copy the RubricRule rows onto rubricDsl and persist it. Returns the synced
   * DSL, or null when there was nothing to sync. Never throws: a sync failure
   * must not take an edit or a freeze down with it — the rows are still right,
   * and the next sync gets another chance.
   */
  async function syncDslFromRows(rubricId) {
    try {
      const fresh = await screeningRepo.rubricById(rubricId);
      if (!fresh || !fresh.rubricDsl) return null;
      const rubricDsl = applyRuleRowsToDsl(fresh.rubricDsl, fresh.rules || []);
      // The screening brief the model reads (FINAL_EVALUATION_PROMPT) is a string
      // built from the DSL at compile. Rebuilt here from the synced DSL, so a
      // rule the recruiter zeroed, disabled or reworded leaves or changes in the
      // brief exactly as it does in the arithmetic.
      rubricDsl.final_evaluation_prompt = buildFinalEvaluationPrompt({
        rubric: rubricDsl,
        jdAnalysis: fresh.jdAnalysisJson,
        calibration: rubricDsl.scoring_calibration,
      });
      // The proxy scan at compile only saw the compiler's wording. A recruiter can
      // reword a rule to "under 30 years old" and make it a hard filter, so the
      // rows are rescanned here, and only the rows that can still act: a
      // disabled rule rejects nobody, and disabling is one of the remedies the
      // block itself suggests.
      //
      // The JD-text findings are carried forward on every rescan too: a "Male
      // candidates only" JD line never turned into a rule, so the rule-only scan
      // below has no way to rediscover it.
      const job = await jobRepo.findById(fresh.jobId);
      const proxyWarnings = [
        ...jdProxyFindings(job && job.description),
        ...scanRulesForProxies((fresh.rules || []).filter((r) => r.status !== 'disabled')),
      ];
      await screeningRepo.updateRubric(rubricId, {
        rubricDsl,
        finalEvaluationPrompt: rubricDsl.final_evaluation_prompt,
        proxyWarnings,
      });
      return rubricDsl;
    } catch (err) {
      console.error('[screening] rubric rows could not be synced onto the DSL:', err.message);
      return null;
    }
  }

  /**
   * Recruiter edits: enable/disable a rule, reword it, reweight it.
   *
   * Weight integrity. If disabling a rule simply dropped its weight out of the
   * denominator, every remaining rule would silently be inflated: turn off the
   * 35-weight rule on a 100-point rubric and every surviving rule gets 1.5x more say
   * than the recruiter gave it. Scores from before and after the edit would not be
   * comparable, and nobody could see why.
   *
   * So any edit that moves weight renormalises the scored pool back to 100,
   * returns the before/after so it can be shown, and — unless the caller confirms —
   * refuses to apply and returns the preview instead. The recruiter sees what their
   * one change did to every other rule before it happens.
   */
  async function updateRubric({ jobId, actorId, ruleUpdates = [], confirmWeightChange = false }) {
    const rubric = await screeningRepo.latestRubric(jobId);
    if (!rubric) throw notFound('Rubric');
    if (rubric.status === 'frozen') {
      throw conflict('This rubric is frozen. Recompile to make changes, which creates a new version.');
    }

    const preview = previewWeightChange(rubric.rules || [], ruleUpdates);

    if (preview.changed && !confirmWeightChange) {
      return {
        applied: false,
        requiresConfirmation: true,
        weightPreview: preview,
        rubric,
      };
    }

    for (const update of ruleUpdates) {
      const rule = rubric.rules.find((r) => r.ruleId === update.ruleId);
      if (!rule) continue;
      const data = {};
      if (update.status !== undefined) data.status = update.status;
      if (update.description !== undefined) data.description = update.description;
      if (update.weight !== undefined) data.weight = update.weight;
      if (update.hardFilter !== undefined) data.hardFilter = update.hardFilter;
      // What a risk check costs when the resume shows it. Same clamp the compiler
      // applies, so a recruiter cannot set more than a compile could. Refused on
      // any other rule type: a penalty on a scored rule is a second weight with
      // a different sign, and the review screen has no such control.
      if (update.scorePenalty !== undefined) {
        if (rule.type !== 'red_flag') {
          throw invalid(`Only a risk check carries a penalty (${rule.ruleId} is ${rule.type}).`);
        }
        data.scorePenalty = clampPenalty(update.scorePenalty);
      }
      if (Object.keys(data).length > 0) await screeningRepo.updateRule(rule.id, data);
    }

    // Renormalisation is applied AFTER the edits, over whatever is active now, so a
    // disabled rule's weight is redistributed rather than deleted from the scale.
    for (const row of preview.after) {
      const rule = rubric.rules.find((r) => r.ruleId === row.ruleId);
      if (rule && row.weight !== row.weightBefore) {
        await screeningRepo.updateRule(rule.id, { weight: row.weight });
      }
    }

    // The edit reaches the scorer here. scoreCandidate reads rubricDsl, not the
    // rows; without this line every edit above is cosmetic (rubricOverlay.js).
    await syncDslFromRows(rubric.id);

    await screeningRepo.log({
      jobId,
      actorId,
      action: 'rubric_edited',
      detailJson: {
        version: rubric.version,
        edits: ruleUpdates,
        // Recorded so a score can be explained later by the weights that produced
        // it, not only by the weights the rubric happens to carry today.
        weightPreview: preview.changed ? preview : null,
      },
    });

    return { applied: true, requiresConfirmation: false, weightPreview: preview.changed ? preview : null, rubric: await screeningRepo.latestRubric(jobId) };
  }

  /**
   * The human gate. Nothing may be scored until a person freezes the rubric —
   * one bad rubric otherwise poisons every candidate judged by it.
   *
   * Unacknowledged protected-attribute proxies do not BLOCK the freeze; they are
   * recorded against the person who froze it. An informed decision with a name
   * on it beats a refusal that teaches people to route around the tool.
   */
  async function freezeRubric({
    jobId, actorId, acknowledgedProxies = false,
    /**
     * A named human deciding to freeze a rubric that is over its hard-filter budget
     * anyway. Requires a reason, and both the reason and the actor are written to
     * the decision log — the point is not to make the override hard, it is to make
     * it attributable.
     */
    overrideHardFilterCap = false,
    overrideReason = '',
    /**
     * A named human confirming they have seen that this rubric was reconciled from
     * fewer independent reads than were asked for. Refuses without it — a ticked
     * box, not a typed reason: there is nothing for the person to explain, only
     * something they have to have been told.
     */
    acknowledgedDegradedConsensus = false,
    /**
     * A named human accepting that the JD requires things no rule checks (jdCoverage.js).
     * A ticked box like the one above: the gap list is put to them by name and logged
     * against theirs. Not a way round a rule that cannot be evaluated.
     */
    acknowledgedCoverageGaps = false,
  }) {
    const rubric = await screeningRepo.latestRubric(jobId);
    if (!rubric) throw notFound('Rubric');
    if (rubric.status === 'frozen') return rubric;

    // An empty rubric cannot be frozen. Freezing is the act that authorises this
    // rubric to judge people, and a rubric with no rules judges everyone the same
    // — it would wave every applicant through at full confidence. The JD-analysis
    // step deliberately returns no signals for a job description it rates below
    // 4/10, so this is the ordinary consequence of a thin JD, not a rare fault.
    if (!Array.isArray(rubric.rules) || rubric.rules.length === 0) {
        throw invalid(
            'This rubric has no rules, so it cannot screen anyone — every candidate would pass identically. '
            + 'This usually means the job description was too thin to derive requirements from. '
            + 'Add detail to the description and recompile.'
        );
    }

    // A scored pool that adds to zero is the same failure in another form. The
    // scorer treats an empty pool as a hard-filter-only rubric — a valid design,
    // where clearing the gates IS full marks — and cannot tell that apart from a
    // recruiter who zeroed every check: two failed rules at weight
    // 0 would score 100 / P0. So the distinction is drawn here,
    // where the rows say which it is: scored checks exist, and none carries weight.
    const scoredChecks = rubric.rules.filter((r) =>
      (r.status || 'active') === 'active' && !r.hardFilter && (r.type === 'p0' || r.type === 'baseline'));
    const pool = scoredChecks.reduce((a, r) => a + (Number(r.weight) || 0), 0);
    // A v1 rubric's baseline checks are unweighted (null) and still count; only
    // explicit zeros are a recruiter opting out. Refuse when every scored check
    // was opted out — ruleScope.js is the one definition of "counts".
    const anyCounted = scoredChecks.some(ruleIsConsidered);
    if (scoredChecks.length > 0 && pool <= 0 && !anyCounted) {
        const err = new DomainError(
            'ZERO_WEIGHT_POOL',
            `Every scored check on this rubric is at weight 0 (${scoredChecks.length} of them), so no candidate can be `
              + 'told apart from another — anyone who clears the mandatory checks would score 100. Give at least one '
              + 'check a weight, make it mandatory, or drop it.',
            422
        );
        err.details = { ruleIds: scoredChecks.map((r) => r.ruleId) };
        throw err;
    }

    // ── A degraded consensus, put to the person authorising the rubric ────────
    //
    // A rubric salvaged from ONE surviving lens compile looks, on the screen, like
    // one three independent reads agreed on. Quorum is
    // max(1, ceil(survivors × minShare)) (rubricConsensus.js)
    // — deliberately, because degradation must loosen rather than tighten — which
    // means the floor of one lets a lone read mint a rule as the rubric's position
    // on the role. That is the right call for the engine and the wrong one to make
    // silently, because freezing is the act that authorises this checklist to judge
    // people.
    //
    // Checked BEFORE the hard-filter budget below on purpose: the budget asks the
    // recruiter to decide which knockouts to keep, and a knockout proposed by one
    // surviving read is a different thing to decide about than one all three voted
    // for. The diagnosis goes first.
    //
    // A ticked box, not a typed reason: there is nothing here for the person to
    // explain, only something they have to have been told.
    const consensus = consensusSummary(rubric);
    if (consensus && consensus.degraded && !acknowledgedDegradedConsensus) {
      const lensList = consensus.lenses.length > 0 ? consensus.lenses.join(', ') : 'lenses unrecorded';
      // Three openings, because "degraded" has two causes and a third case is a
      // stored report missing its counts — which must not put "1 of null" in front
      // of the person deciding how applicants get judged. Reads that
      // were asked for and failed can be got back by rebuilding; a rubric that only
      // ever asked for one read cannot, so it is not offered that remedy.
      const counted = consensus.compiles !== null && consensus.compilesRequested !== null;
      const lost = counted ? consensus.compilesRequested - consensus.compiles : null;
      const opening = !counted
        ? `This rubric was reconciled from fewer independent reads of the job description than were asked for (${lensList}).`
        : lost > 0
          ? `This rubric was reconciled from ${consensus.compiles} of ${consensus.compilesRequested} independent reads of the job description (${lensList}).`
          : `This rubric rests on ${consensus.compiles === 1 ? 'a single independent read' : `only ${consensus.compiles} independent reads`} of the job description (${lensList}).`;
      const err = new DomainError(
        'CONSENSUS_DEGRADED',
        `${opening} Quorum is a majority of the reads that SURVIVED, not of the reads that were asked for, so a `
          + 'requirement only one read proposed is in this checklist as if every read had agreed on it. Check the '
          + 'checklist against the description before it judges anyone, then tick the acknowledgement to finalise'
          + `${lost === 0 ? '.' : ' — or rebuild the rubric to get the missing reads back.'}`,
        422
      );
      err.details = {
        compiles: consensus.compiles,
        compilesRequested: consensus.compilesRequested,
        lenses: consensus.lenses,
      };
      throw err;
    }

    // ── The hard-filter budget, enforced rather than mentioned ────────────────
    //
    // Each hard filter must be independently located, quoted
    // and verified before anyone can pass cleanly, so the odds of clearing all of
    // them fall off fast — an over-filtered rubric does not screen strictly, it
    // screens randomly, and mostly produces human-review work instead of decisions.
    //
    // So it blocks. A human converts one to a scored preference, disables it, or
    // overrides deliberately — and an override is logged against their name.
    //
    // An older draft can have edited rows the DSL never saw.
    // Freeze is the last moment to correct that, and the budget below has to
    // count the hard filters the recruiter actually chose.
    const syncedDsl = await syncDslFromRows(rubric.id);
    const seniorityContext = {
      seniority_level: rubric.jdAnalysisJson?.role_context?.seniority_level || '',
    };
    const budget = hardFilterBudget(syncedDsl || rubric.rubricDsl, seniorityContext);
    if (budget.overCap && !overrideHardFilterCap) {
      throw invalid(
        `This rubric has ${budget.count} hard filters against a cap of ${budget.cap}`
        + `${budget.isEarlyCareer ? ' for an early-career role' : ''}. `
        + 'Every hard filter has to be separately evidenced before a candidate can pass, so past the cap the '
        + 'rubric mostly generates review work rather than decisions. Convert the least disqualifying ones to '
        + 'scored preferences (reject_if_missing: false), disable one, or freeze with an explicit override and '
        + `a reason. Hard filters: ${budget.ruleIds.join(', ')}.`
      );
    }
    if (budget.overCap && overrideHardFilterCap && !String(overrideReason || '').trim()) {
      throw invalid('Overriding the hard-filter cap requires a reason, which is recorded against your name.');
    }

    // Blocking validation errors are defects that make a rule un-evaluable — a rule
    // targeting a field the parser never emits, a deterministic rule whose predicate
    // this engine cannot execute. Every one of them turns into `needs_review` for
    // every candidate, which is a false negative manufactured by bookkeeping, so
    // they stop the freeze rather than decorating it.
    //
    // Re-validated here against the SYNCED dsl rather than read from the stored
    // `rubric.warnings`: those are written only at compile and synthesis, and a
    // recruiter edit (updateRubric -> syncDslFromRows) rewrites rubricDsl without
    // recomputing them, so a rubric whose broken rule the recruiter has disabled
    // would stay unfreezable. The stored warnings are used only when there is no
    // synced DSL to re-check.
    //
    // The description and the job's required skills go in too, so the same pass names
    // what the JD requires and no rule checks.
    const job = await jobRepo.findById(jobId);
    const coverageContext = {
      jdText: (job && job.description) || '',
      requiredSkills: parseRequiredSkills(job && job.requiredSkills),
    };
    const liveWarnings = syncedDsl
      ? validateRubric(syncedDsl, { ...seniorityContext, ...coverageContext })
      : (rubric.warnings || []);
    const allBlocking = blockingErrors(liveWarnings);
    const blocking = allBlocking.filter((e) => !isCoverageError(e));
    const coverageGaps = allBlocking.filter(isCoverageError).map(coverageTextOf);
    if (blocking.length > 0) {
      throw invalid(
        `This rubric has ${blocking.length} defect(s) that would make a rule impossible to evaluate for every `
        + `candidate, so it cannot be frozen until they are fixed:\n- ${blocking.join('\n- ')}`
      );
    }

    // ── What the JD requires and no rule checks ───────────────────────────────
    //
    // A different kind of stop from the defects above: nothing is broken, a
    // requirement is simply not being applied, which the score would never show. A
    // person can knowingly accept that (a soft-skill line no resume can evidence, a
    // skill they will screen for by hand), so it is a named choice, recorded.
    if (coverageGaps.length > 0 && !acknowledgedCoverageGaps) {
      const err = new DomainError(
        'JD_COVERAGE_GAPS',
        `The job description requires ${coverageGaps.length === 1 ? 'something' : `${coverageGaps.length} things`} `
          + `that no rule checks, so the ATS would not apply ${coverageGaps.length === 1 ? 'it' : 'them'}:\n- `
          + `${coverageGaps.join('\n- ')}\n`
          + 'Recompile so a rule covers each, reword a rule that already does, or freeze and accept that these are '
          + 'not checked. Whoever accepts is recorded.',
        422
      );
      err.details = { gaps: coverageGaps };
      throw err;
    }

    // Read back after the sync above: the list on `rubric` predates any edit.
    const proxyWarnings = (await screeningRepo.rubricById(rubric.id))?.proxyWarnings || rubric.proxyWarnings || [];
    const needsAck = requiresAcknowledgment(proxyWarnings);

    // A hard filter on a high-severity protected-attribute proxy cannot be
    // frozen, acknowledged or not. Relax the rule to a preference, or reword
    // it, and recompile — the error names the rules so the recruiter knows
    // which. See proxyScanner.blockingFindings for why only this shape blocks.
    const blocked = blockingFindings(proxyWarnings);
    if (blocked.length > 0) {
      const err = new DomainError(
        'PROXY_BLOCKED',
        `This rubric cannot be frozen: ${blocked.length} hard filter${blocked.length === 1 ? '' : 's'} `
          + `rest on a protected-attribute proxy (${blocked.map((f) => f.category).join(', ')}). `
          + 'A hard filter on one of these cuts the score of the candidate it misses. Make the rule a '
          + 'preference or reword it, then recompile.',
        422
      );
      err.details = { ruleIds: blocked.map((f) => f.ruleId).filter(Boolean), findings: blocked };
      await screeningRepo.log({
        jobId, actorId, action: 'rubric_freeze_blocked',
        detailJson: { version: rubric.version, blocked },
      });
      throw err;
    }

    await screeningRepo.updateRubric(rubric.id, {
      status: 'frozen',
      frozenAt: new Date(),
      frozenById: actorId,
    });
    await screeningRepo.supersedePreviousRubrics(jobId, rubric.id);

    await screeningRepo.log({
      jobId,
      actorId,
      action: 'rubric_frozen',
      detailJson: {
        version: rubric.version,
        proxyWarnings,
        acknowledgedProxies: needsAck ? Boolean(acknowledgedProxies) : null,
        // The counts travel WITH the name, because the boolean on its own does not
        // say what was accepted and the row's own consensusJson is replaced the
        // next time someone recompiles. Only written when it happened, so an
        // ordinary freeze does not carry a field that reads as a degraded one.
        acknowledgedDegradedConsensus: consensus && consensus.degraded
          ? {
            by: actorId ?? null,
            compiles: consensus.compiles,
            compilesRequested: consensus.compilesRequested,
            lenses: consensus.lenses,
          }
          : null,
        // Same shape as the degraded-consensus acknowledgement: the gaps travel with the
        // name, and an ordinary freeze carries null.
        acknowledgedCoverageGaps: coverageGaps.length > 0
          ? { by: actorId ?? null, gaps: coverageGaps }
          : null,
        hardFilters: { count: budget.count, cap: budget.cap },
        // Only recorded when it actually happened, so an ordinary freeze does not
        // carry an override field that reads as one.
        hardFilterCapOverride: budget.overCap
          ? { by: actorId ?? null, reason: String(overrideReason).trim() }
          : null,
      },
    });

    return screeningRepo.rubricById(rubric.id);
  }

  // ── Recruiter-feedback synthesis loop ───────────────────────────────────────

  /**
   * Record one recruiter parameter (include / exclude / update_baseline /
   * update_p0 / free-form instructions) as an append-only log entry. The synthesis
   * step replays the FULL history, so nothing is overwritten — every edit accumulates.
   */
  async function addRecruiterParam({ jobId, actorId, param }) {
    const job = await jobRepo.findById(jobId);
    if (!job) throw notFound('Job');
    if (!param || typeof param !== 'object') {
      throw invalid('A recruiter parameter must be an object (include / exclude / update_baseline / update_p0 / instructions).');
    }
    return screeningRepo.log({ jobId, actorId, action: 'recruiter_param', detailJson: param });
  }

  /**
   * Regenerate the rubric from the recruiter's CURRENT preferences: the full history
   * of recruiter parameters plus every reviewed-candidate decision. Produces a NEW
   * DRAFT rubric version — a human must review and freeze it before it scores anyone,
   * so the freeze gate is never bypassed. The previous rubric is the stability anchor:
   * anything the newest input does not touch is returned byte-identical by the engine.
   */
  async function synthesizeForJob({ jobId, actorId }) {
    const job = await jobRepo.findById(jobId);
    if (!job) throw notFound('Job');

    const previous = await screeningRepo.latestRubric(jobId);
    if (!previous || !previous.rubricDsl) {
      throw invalid('There is no rubric to refine yet. Compile a rubric from the JD first, then apply recruiter feedback.');
    }
    const correlationId = crypto.randomUUID();

    // Full recruiter-parameter history (accumulation rule).
    const paramLogs = await screeningRepo.logsForJob(jobId, 'recruiter_param');
    const recruiterParams = paramLogs.map((l) => l.detailJson).filter(Boolean);

    // Candidate feedback = every human review decision, joined to the rubric verdict
    // it disagreed or agreed with. Kept lean (no raw resume text) for token efficiency;
    // the classification + reasoning is what drives misfire analysis.
    const allLogs = await screeningRepo.logsForJob(jobId);
    const reviewLogs = allLogs.filter((l) => typeof l.action === 'string' && l.action.startsWith('review_'));
    const scores = await screeningRepo.scoresForJob(jobId);
    const latestScoreByApp = new Map();
    for (const s of scores) {
      // scoresForJob is newest-first, so the first seen per application is the latest.
      if (!latestScoreByApp.has(s.applicationId)) latestScoreByApp.set(s.applicationId, s);
    }
    // PII boundary (same rule as scoreCandidate's mask point in screeningPipeline.js):
    // this feedback array is JSON-embedded verbatim into the RUBRIC_SYNTHESIZE
    // prompt with no masking call anywhere else in between, and one call here
    // covers EVERY reviewed candidate on the job at once — so both the item's
    // handle and its free text must already be safe by the time they are built.
    const candidateFeedback = reviewLogs.map((l) => {
      const s = l.applicationId ? latestScoreByApp.get(l.applicationId) : null;
      const candidateName = (s && s.application && s.application.user && s.application.user.name) || '';
      return {
        // The applicationId already uniquely identifies each item for the
        // model's own internal bookkeeping — no human name is needed, or sent,
        // here: it would disclose every reviewed candidate's identity in one request.
        file_name: l.applicationId || 'candidate',
        action: l.action.replace(/^review_/, ''),
        // The recruiter's own free-text note can restate a name or other
        // identifying detail, so it goes through the same masking primitive the
        // resume itself uses before it reaches the model. Single-call, transient
        // use — only `.masked` is kept; the reversible map is discarded because
        // nothing here is ever unmasked back. With no candidateName available,
        // this still redacts email/phone/URLs.
        reason: maskResume((l.detailJson && l.detailJson.note) || '', { candidateName }).masked,
        current_result: s ? {
          // The band a recruiter reads (Strong / Partial / Low match), not the stored enum: an older row can still say
          // "Reject", and the synthesis model would write that word into rules and notes.
          classification: headlineScore(s).bandLabel || s.classification,
          baseline_pass: s.baselinePass,
          p0_score: s.p0Score,
          // Stored, human-readable reasoning — already unmasked once for the
          // recruiter-facing result — must be re-masked before a synthesis call
          // ships it back to the model.
          reasoning: maskResume(s.reasoning || '', { candidateName }).masked,
        } : null,
      };
    });

    const { config, warnings, synthesis_notes } = await synthesizeRubricForJob({
      baseCriteria: previous.rubricDsl,
      previousRubric: previous.rubricDsl,
      recruiterParams,
      candidateFeedback,
      jdAnalysis: previous.jdAnalysisJson,
      jdText: job.description,
      // The job's own facts, so the years rule and the required-skills coverage are decided exactly as on compile.
      jobFacts: {
        minExperience: job.minExperience ?? null,
        maxExperience: job.maxExperience ?? null,
        requiredSkills: parseRequiredSkills(job.requiredSkills),
      },
      ...(callModel ? { runCall: callModel } : {}),
      meta: { jobId, actorId, stage: 'rubric_synthesize', correlationId },
    });

    const rules = ruleRowsFromConfig(config);
    // Carries the JD-text findings forward too — synthesis rebuilds the rubric
    // from recruiter feedback, not from the JD, so without this a "Male
    // candidates only" finding shown on the previous version vanishes the
    // moment the recruiter asks for a refined rubric.
    const proxyWarnings = [...jdProxyFindings(job.description), ...scanRulesForProxies(rules)];

    const rubric = await createNextRubricVersion(jobId, previous, (version) => screeningRepo.createRubric(
      {
        jobId,
        version,
        jdHash: previous.jdHash,
        status: 'draft', // must be re-frozen by a human before it can score
        jdAnalysisJson: previous.jdAnalysisJson,
        rubricDsl: config,
        finalEvaluationPrompt: config.final_evaluation_prompt || null,
        warnings,
        proxyWarnings,
      },
      rules
    ));
    await attributeUsage(correlationId, rubric.id);

    await screeningRepo.log({
      jobId,
      actorId,
      action: 'rubric_synthesized',
      detailJson: {
        version: rubric.version,
        correlationId,
        recruiterParamCount: recruiterParams.length,
        feedbackCount: candidateFeedback.length,
        synthesisNotes: synthesis_notes,
        warnings,
      },
    });

    return { rubric, warnings, synthesisNotes: synthesis_notes };
  }

  // ── Scoring ───────────────────────────────────────────────────────────────

  /**
   * Score one application against the job's FROZEN rubric.
   * Any failure throws — never a fabricated default score.
   */
  async function scoreApplication({ applicationId, actorId, runId = null }) {
    const application = await applicationRepo.findById(applicationId);
    if (!application) throw notFound('Application');

    const rubric = await screeningRepo.frozenRubric(application.jobId);
    if (!rubric) {
      throw invalid('This job has no frozen rubric. A person must review and freeze it before any candidate is scored.');
    }

    if (!application.resumeText || !application.resumeText.trim()) {
      throw invalid('This application has no readable resume text to score.');
    }

    // The two upload routes refuse a resume in an unsupported language before it is
    // ever stored. This is the same refusal for text that is ALREADY stored: older
    // rows, and any path that reaches scoring
    // without going through those two routes.
    //
    // Only the language half can run here. styledRuns are not persisted — colour
    // and font size live in the original file, not in resumeText — so a stored row
    // cannot be re-checked for hidden text, and re-uploading the file is what runs
    // that half. Passing no styledRuns is therefore correct rather than lazy:
    // scanHiddenText on an empty list finds nothing, which is the honest answer to
    // "what does this row say about hidden text?".
    const languageProblem = checkIngestionIntegrity({ text: application.resumeText });
    if (languageProblem) {
      throw new DomainError(languageProblem.code, languageProblem.reason, 422);
    }

    // Protects applications that did not go through the intake-time refusal
    // (screeningBridge's extractResumeText). No model
    // call is made for a document that never made it past this check.
    const signals = resumeSignals(application.resumeText);
    if (!signals.isResume) throw new DomainError('NOT_A_RESUME', signals.reason, 422);

    let rawFacts = application.parsedResumeJson && typeof application.parsedResumeJson === 'object'
      ? application.parsedResumeJson
      : toEngineFacts(parseResume(application.resumeText));

    // Section-fill fallback: if the deterministic parse recovered no usable work
    // history from a substantial resume, one cheap masked LLM call fills the missing
    // sections. Runs only on the low-coverage minority — most resumes never hit it.
    if (structureResume) {
      try {
        rawFacts = await structureResume({
          resumeText: application.resumeText,
          deterministic: rawFacts,
          // The Candidate row's name, masked alongside the parsed one.
          knownName: application.user?.name || null,
          meta: { jobId: application.jobId, applicationId, actorId, stage: 'resume_structure' },
        });
      } catch (err) {
        console.warn('[screening] structure fallback errored, using deterministic facts:', err.message);
      }
    }

    // Deterministic timeline metrics (duration, overlap-merged total, career/education
    // gaps) are recomputed here even for pre-stored facts. enrichTimeline is idempotent
    // and local, so it costs nothing and guarantees the scorer always sees the code-
    // computed numbers instead of doing date arithmetic itself — including on older
    // rows stored without these metrics.
    const facts = enrichTimeline
      ? enrichTimeline(rawFacts)
      : rawFacts;

    // ── Persist the enrichment ─────────────────────────────────────────────────
    //
    // structureResume is a real spend (one model call) and enrichTimeline a real
    // computation. If the result stayed in memory, every re-score would pay for the
    // same structuring call again, and the candidate detail page and the applicants
    // table, which read application.parsedResumeJson rather than this in-memory
    // `facts`, would show an empty work history and a blank EXPERIENCE column.
    //
    // Only written when something actually changed, so the common case (parser
    // already had full coverage) costs no extra write. Fire-and-log: a failed
    // write here must never cost the candidate their score — the in-memory
    // `facts` below is what scoring uses either way.
    if (JSON.stringify(facts) !== JSON.stringify(application.parsedResumeJson || null)) {
      try {
        await applicationRepo.update(applicationId, { parsedResumeJson: facts });
      } catch (err) {
        console.warn('[screening] could not persist enriched resume facts:', err.message);
      }
    }

    const job = await jobRepo.findById(application.jobId);
    const integrity = scanIntegrity({
      resumeText: application.resumeText,
      jdText: job?.description,
      structured: facts,
      // styledRuns are never persisted, so hidden text cannot be recomputed here
      // (see integrityGate.js's header) — the upload controller already ran
      // hiddenTextFindingsAt while the file's runs still existed and recorded
      // the result on the application. Undefined (nothing recorded) falls back
      // to scanIntegrity's own live scan, which finds nothing without runs
      // either way — same outcome, honestly arrived at either path.
      precomputedHiddenTextFindings: application.ingestionIntegrityJson?.hiddenTextFindings,
    });

    const result = await scoreCandidate({
      rubricConfig: rubric.rubricDsl,
      jdAnalysis: rubric.jdAnalysisJson,
      // The job's own level: a non-entry role reads a skill done in a project as partial evidence (v3 scale only).
      jobLevel: levelOf({ minExperience: job?.minExperience }),
      // Already scanned above. Confidence is derived from measured inputs, and an
      // integrity finding is one of them.
      integrityFlags: Array.isArray(integrity.findings) ? integrity.findings.length : 0,
      // A HIGH-severity finding (fabricated tenure, hidden text, prompt injection —
      // integrityScanner.SEVERITY.HIGH) is what the engine itself forces review
      // on; a MEDIUM finding only tightens confidence via integrityFlags above.
      integrityHighFlags: Array.isArray(integrity.findings)
        ? integrity.findings.filter((f) => f && f.severity === 'high').length
        : 0,
      // Handed over for the recruiter card (display only): a row sent for review lists what the scanner found.
      integrityFindings: Array.isArray(integrity.findings) ? integrity.findings : [],
      candidate: {
        fileName: application.resumeFileName || 'resume.pdf',
        name: application.user?.name || facts.name || '',
        resumeText: application.resumeText,
        structured: facts,
      },
      ...(callModel ? { runCall: callModel } : {}),
      // Which candidate, for which job, on whose instruction. This is what turns
      // "₹12 spent on CANDIDATE_SCORE" into "₹12 screening this candidate for Senior
      // Backend Engineer".
      meta: {
        jobId: application.jobId,
        applicationId,
        actorId,
        rubricVersionId: rubric.id,
        stage: 'candidate_score',
      },
    });

    // ── Run-to-run drift, made visible instead of silently overwritten ────────
    //
    // The same resume against the same frozen rubric at temperature 0 can still
    // score differently: three runs in a row were measured at 32, 37 and 37, with
    // three of eleven rule verdicts flipping between fail and partial. Temperature 0
    // is requested on every provider (see modelPolicy.js's CALL_TEMPERATURES) but is
    // not a determinism guarantee. If the new score silently replaced the old one, a
    // re-run for an unrelated reason could read as "something changed about this
    // person", so the recruiter is told.
    //
    // `application.scores` is already the previous latest score — findById's
    // LATEST_SCORE include loaded it before this run touched anything — so this
    // costs no extra query. A flag lands in `reviewNeeded`, the field
    // recruiterSummary already built for exactly this ("everything a human must
    // personally resolve, in one place"), not a new column or a new client field.
    const MATERIAL_SCORE_DRIFT = 5; // points; the smallest swing actually measured above
    const previousScore = Array.isArray(application.scores) ? application.scores[0] : null;
    // "Same resume, same rubric" has to be TRUE for the note to be honest. A
    // previous score against an earlier rubric version, or from a different
    // model, changed for a reason, and comparing across that boundary would flag
    // most candidates on a job after a re-freeze with a sentence that is false.
    const previousModel = previousScore?.modelInfo?.model || null;
    const currentModel = result.model_info?.model || null;
    const sameInputs = Boolean(previousScore)
      && previousScore.rubricVersionId === rubric.id
      && (!previousModel || !currentModel || previousModel === currentModel);
    let runDrifted = false;
    let runDriftNote = '';
    if (sameInputs && Number.isFinite(previousScore.overallScore) && Number.isFinite(result.overall_score)) {
      const classificationChanged = Boolean(previousScore.classification) && previousScore.classification !== result.classification;
      const scoreDelta = result.overall_score - previousScore.overallScore;
      const scoreMoved = Math.abs(scoreDelta) >= MATERIAL_SCORE_DRIFT;
      // On the v3 scale the classification is internal and crossing the bar costs one point, so a
      // 71 -> 72 run pair is not a changed verdict; only the headline's own movement is drift, and only the
      // score sentence is shown (no band words). Rubrics frozen before scale_version 3 also compare the band.
      const { scaled } = scoringConfigOf(rubric.rubricDsl);
      const bandDrift = classificationChanged && !scaled;
      runDrifted = bandDrift || scoreMoved;
      if (runDrifted) {
        // The words and the number a recruiter reads: the band's label, never the
        // stored enum (a code: "Baseline -> P0", "-> Reject"), and the headline score the ring shows
        // rather than the banded overallScore. Whether it drifted is decided above on overallScore;
        // only the text changes. An older row without a stored headline falls back to the overall.
        const bothHeadlines = Number.isFinite(previousScore.p0Score) && Number.isFinite(result.p0_score);
        const shownBefore = bothHeadlines ? previousScore.p0Score : previousScore.overallScore;
        const shownNow = bothHeadlines ? result.p0_score : result.overall_score;
        const shownDelta = shownNow - shownBefore;
        // Score and bar go in with the code: a Baseline row far below the bar reads "Low match".
        const bandBefore = headlineScore(previousScore).bandLabel || 'an unrated result';
        const bandNow = bandLabelOf(result.classification, result.p0_score, result.score_metrics?.thresholds?.p0_threshold) || 'an unrated result';
        runDriftNote = bandDrift
          ? `This verdict differs from the previous run: ${bandBefore} → ${bandNow} `
              + `(score ${shownBefore} → ${shownNow}). Same resume, same rubric — `
              + 're-scoring is not fully deterministic; confirm which reading is correct before relying on it.'
          : `The score moved ${shownDelta > 0 ? '+' : ''}${shownDelta} points from the previous run `
              + `(${shownBefore} → ${shownNow})`
              + (scaled ? '. ' : ' without the band changing. ')
              + 'Same resume, same rubric — re-scoring is not fully deterministic.';
        // The card is rebuilt with the note, not patched: a row routed to review for this reason alone has to read as
        // "needs review" in its headline, one-liner and reason, and say why, like every other routed row.
        result.recruiter_summary = buildRecruiterSummary(result, {
          candidateName: application.user?.name || facts.name || '',
          rubricConfig: rubric.rubricDsl,
          facts,
          integrityFindings: Array.isArray(integrity.findings) ? integrity.findings : [],
          runDriftNote,
          needsReview: true,
        });
      }
    }

    // An integrity finding tightens evidence demands and routes to a human; it
    // never rejects on its own. A run that disagrees with its own previous verdict
    // joins the same list: the tool contradicting itself is exactly the kind of
    // uncertainty this system exists to surface, not silently resolve by whichever
    // sample happened to run last.
    const needsHumanReview = Boolean(result.needs_human_review) || integrity.needsReview || runDrifted;

    // The engine records `integrity_finding` as non-forcing because the engine does
    // not route on it — THIS line does. So when it is the integrity scanner that
    // actually sent the candidate to a human, the code is restated here as forcing,
    // and the reason list logged below matches what happened rather than what the
    // engine could see.
    const reviewReasons = (Array.isArray(result.review_reasons) ? result.review_reasons : [])
      .map((r) => (r && r.code === REVIEW_REASON.INTEGRITY_FINDING && integrity.needsReview
        ? { ...r, forces_review: true }
        : r));
    // Run drift is computed here, not inside the engine (which is stateless and
    // never sees a previous run), so it is appended rather than remapped.
    if (runDrifted) {
      reviewReasons.push(reviewReason(REVIEW_REASON.RUN_DRIFT, { detail: runDriftNote, forcesReview: true }));
    }
    // An experience claim the dates do not support, or two overlapping full-time roles: a question for a recruiter to
    // put to the candidate, recorded as its own reason beside the generic integrity one. Computed by the
    // scanner, so it is appended here for the same reason run drift is: the engine never sees the scan's findings.
    reviewReasons.push(...(Array.isArray(integrity.reviewReasons) ? integrity.reviewReasons : []));

    const metrics = stripQuotesFromMetrics({
      ...(result.score_metrics || {}),
      // Verified risk patterns travel with the score they qualified. Storing them
      // only in the log would mean a recruiter reopening the candidate months later
      // sees the verdict without the reason it was held for review.
      red_flags: result.red_flags || [],
      red_flag_notes: result.red_flag_notes || [],
      red_flags_dropped: result.red_flags_dropped || 0,
    });

    const evidence = (result.evidence_items || []).map((e) => ({
      ruleId: e.rule_id,
      verdict: e.verdict,
      evidenceQuote: e.evidence_quote || null,
      // Preserved as true/false/null — null means "not checked", which is a
      // different fact from false.
      quoteVerified: e.quote_verified,
      sourceField: e.source_field || null,
      reasonCode: e.reason_code || null,
      confidence: e.confidence || null,
      // How the claim was established. This is what the clear-miss ladder
      // branches on — a miss may skip human review only where its trace is
      // exact/strong/multi, or computed — so it is stored, or a stored miss
      // could not be re-checked against the rule that let it skip.
      verificationLevel: e.verification_level || null,
      // quoteVerified is null for BOTH "not checked" and "there was nothing to
      // check" (a computed verdict is arithmetic, not a claim about the resume).
      // Only this separates them after the fact.
      evaluator: e.evaluator || null,
      reviewReasons: Array.isArray(e.review_reasons) && e.review_reasons.length ? e.review_reasons : null,
    }));

    // ── The last moment a cancellation can still mean anything ────────────────
    //
    // The batch kill switch is checked before a worker takes its NEXT item, which
    // stops the queue but does nothing about the candidates already in flight.
    // With the default concurrency of 3 and a small batch, every candidate is in
    // flight immediately, so that check alone would stop nothing.
    //
    // The model calls cannot be recalled — an HTTP request already sent is spent.
    // The VERDICT can. Persisting it is what makes a cancelled run decide people:
    // reviewQueue takes the latest score per application, so those rows would become
    // the operative judgement on candidates from a run somebody deliberately
    // stopped. Checking here costs one indexed read and is the difference between
    // "we paid for work we threw away" and "a cancelled run silently rescored the
    // pipeline".
    if (runId && await screeningRepo.isCancelRequested(runId)) {
      return { discarded: true, reason: 'run_cancelled', applicationId };
    }

    const score = await screeningRepo.createScore(
      {
        applicationId,
        rubricVersionId: rubric.id,
        screeningRunId: runId,
        classification: result.classification,
        overallScore: Number.isFinite(result.overall_score) ? Math.round(result.overall_score) : null,
        p0Score: Number.isFinite(result.p0_score) ? Math.round(result.p0_score) : null,
        baselinePass: Boolean(result.baseline_pass),
        confidence: result.confidence || null,
        needsHumanReview,
        reasoning: result.reasoning || null,
        summaryJson: result.recruiter_summary || null,
        resumeQualityJson: result.resume_quality || null,
        integrityJson: integrity.findings,
        lensDegraded: Boolean(result.lens_degraded),
        lensJson: result.lens_json && typeof result.lens_json === 'object' ? result.lens_json : null,
        modelInfo: result.model_info || null,
        // How much of the rubric this verdict actually rests on. Stored alongside
        // the score rather than derived later, because the evidence it was computed
        // from is gated and transient — a month from now there is no way to
        // reconstruct that 78 came from two thirds of the rubric.
        evidenceCoverage: metrics.coverage ?? null,
        verifiedQuoteRate: metrics.verified_quote_rate ?? null,
        coverageLimited: Boolean(metrics.coverage_limited),
        scoreMetricsJson: metrics.per_rule ? metrics : null,
        modelReportedJson: result.model_reported || null,

        // ── The clear-miss ladder's own record ───────────────────────────────
        //
        // Whether a missed requirement skipped the Review Queue is a decision
        // where a bug hurts someone silently, so the inputs it turned on have to
        // survive on the row or it cannot be checked afterwards.
        //
        // All codes and numbers — no candidate text — so they stay queryable and
        // out of the encryption allowlist. That is what makes "how many misses
        // turned on must-have credit" answerable at all.
        capReason: metrics.cap_reason || null,
        // numOrNull, not `|| null`: 0 is a real credit fraction and must not be
        // rewritten as "could not be measured". null IS meaningful here — it is
        // exactly the case that must not skip review, because null < 0.60
        // is true in JavaScript and the guard is Number.isFinite.
        mustHaveCredit: numOrNull(metrics.must_have_credit),
        mustHaveWeight: numOrNull(metrics.must_have_weight),
        mustHaveEvaluatedWeight: numOrNull(metrics.must_have_evaluated_weight),
        gateJson: (result.gate_ceiling || result.hard_filter_coverage)
          ? { ceiling: result.gate_ceiling || null, coverage: result.hard_filter_coverage || null }
          : null,
        // An empty array is a real answer — "nothing vetoed the ladder" — and
        // differs from null, which means this row predates the field.
        edgeCaseFlags: Array.isArray(result.edge_case_flags) ? result.edge_case_flags : null,
        secondOpinionJson: result.second_opinion || null,
        // The prompt TEXT is not duplicated per candidate; the scorer instruction
        // lives once on RubricVersion. Without the hash there is no way to prove
        // which one was actually sent.
        promptHash: result.prompt_snapshot?.hash || null,
        promptTokens: numOrNull(result.prompt_snapshot?.estimatedTokens),
        // What makes an unchanged re-score free (services/screening/scoreReuse.js).
        resumeHash: resumeHashOf(application.resumeText),
      },
      evidence
    );

    await screeningRepo.log({
      applicationId,
      jobId: application.jobId,
      actorId,
      action: 'candidate_scored',
      detailJson: {
        rubricVersion: rubric.version,
        classification: result.classification,
        overallScore: result.overall_score,
        needsHumanReview,
        // Why this candidate was softened or flagged, as codes. Logged rather than
        // stored on the score row: the decision log is the
        // place a decision is explained months later, and a bare `needsHumanReview:
        // true` there could not say which of nine paths produced it.
        reviewReasons,
        quoteVerification: summariseVerification(evidence),
        // Logged so a decision can be re-read months later with the same context the
        // recruiter had: how much of the rubric was covered, and how far the model's
        // own claim sat from what its verdicts implied.
        coverage: metrics.coverage ?? null,
        scoreDrift: result.score_drift || null,
      },
    });

    return score;
  }

  /**
   * What the screening panel renders for one application.
   *
   * Falls back to the recorded ingestion refusal when there is no score, because
   * for a refused file there never will be one. A 404 would make the panel say "Not
   * screened yet" with a Run screening button that could only ever fail.
   *
   * The fallback is shaped like a score row on purpose: the panel reads
   * `summaryJson.keyPoints`, `overallScore`, `needsHumanReview` and
   * `classification`, and a refused candidate belongs on the screen a recruiter
   * already opens rather than on a new one. `overallScore` is null, never 0 — a
   * zero reads as "assessed, and scored nothing", which is the opposite of what
   * happened.
   */
  async function getScreening(applicationId) {
    const score = await screeningRepo.latestScoreForApplication(applicationId);
    if (score) return { ...score, quoteVerification: summariseVerification(score.evidence || []) };

    const application = await applicationRepo.findById(applicationId);
    const refusal = application && application.ingestionRefusalJson;
    if (!refusal || typeof refusal !== 'object') return null;

    return {
      id: null,
      applicationId,
      classification: 'Not assessed',
      overallScore: null,
      p0Score: null,
      baselinePass: false,
      confidence: null,
      // A refusal is exactly the case a person has to decide. The engine reached
      // this verdict without reading anything.
      needsHumanReview: true,
      reasoning: refusal.reason || null,
      summaryJson: refusal.summary || null,
      resumeQualityJson: null,
      integrityJson: null,
      lensDegraded: false,
      evidence: [],
      quoteVerification: summariseVerification([]),
      // Named so a caller can branch on "no score because the file was refused"
      // rather than inferring it from a null score.
      ingestionRefusal: {
        code: refusal.code || null,
        reason: refusal.reason || null,
        fileName: refusal.fileName || null,
        refusedAt: refusal.refusedAt || null,
      },
      createdAt: refusal.refusedAt || null,
    };
  }

  // The parts of a stored recruiter summary a queue row shows. The mark-by-mark explanation, with its
  // quotes from the resume, is most of its 35 KB and belongs on the candidate's own screen.
  const QUEUE_SUMMARY_KEYS = ['headline', 'oneLine', 'scoreBasis', 'mustHaves', 'requirementNotes', 'reviewNeeded', 'verificationNotes', 'redFlagNotes'];
  const queueSummary = (summary) => (summary && typeof summary === 'object'
    ? Object.fromEntries(QUEUE_SUMMARY_KEYS.filter((key) => summary[key] !== undefined).map((key) => [key, summary[key]]))
    : null);

  /**
   * The human review work list.
   *
   * Presented, not returned as raw Prisma `CandidateScore` rows: the screen that
   * consumes them reads `candidateName`, `jobTitle` and `recruiterSummary`, none of
   * which exist on that shape. The mapping between the two is decided here and
   * nowhere else.
   *
   * `scoreId` is named explicitly because the decision endpoint is keyed by the
   * SCORE, not the application: a candidate re-screened after a rubric change has
   * several scores and only one of them is the one being decided.
   */
  async function reviewQueue({ jobId } = {}) {
    const rows = await screeningRepo.reviewQueue({ jobId: jobId || undefined });
    const data = rows.map(withPlainWording).map((score) => {
      const application = score.application || {};
      return {
        scoreId: score.id,
        applicationId: score.applicationId,
        candidateName: application.user?.name || null,
        candidateEmail: application.user?.email || null,
        jobId: application.job?.id || application.jobId || null,
        jobTitle: application.job?.title || null,
        recruiterSummary: queueSummary(score.summaryJson),
        // Every row in this queue is here because a person has to look, so every row says why: the card's own
        // reasons, and for an older card without them the ones the row itself still holds (the integrity findings,
        // a missed stated requirement), then the one honest generic line when the engine recorded nothing more specific.
        reviewReasons: reviewReasonSentences({
          needsReview: true,
          integrityFindings: score.integrityJson,
          failedStatedPhrases: (score.scoreMetricsJson && Array.isArray(score.scoreMetricsJson.failed_stated_must_haves)
            ? score.scoreMetricsJson.failed_stated_must_haves : [])
            .map((m) => String((m && m.phrase) || '').replace(/^skills\s*:\s*/i, '')).filter(Boolean),
          existing: Array.isArray(score.summaryJson && score.summaryJson.reviewNeeded)
            ? score.summaryJson.reviewNeeded.filter((n) => typeof n === 'string' && n.trim()) : [],
        }).sentences,
        classification: score.classification,
        overallScore: score.overallScore,
        // The row's headline: the raw P0 score, its band
        // and the rubric threshold, not the banded overallScore above.
        ...headlineScore(score),
        confidence: score.confidence,
        // How long this person has been waiting on a human. The queue is sorted
        // oldest-first and this is what makes that ordering legible.
        waitingSince: score.createdAt,
      };
    });
    return { data, total: data.length };
  }

  /**
   * A human's decision on a flagged candidate. A rejection can only stand on a
   * logged human decision, and this is it.
   */
  async function recordReview({ scoreId, actorId, decision, note }) {
    // The id is checked before the write. Without this, a stale queue — or a
    // client sending the application id instead of the score id, which is an easy
    // mistake to make — would reach Prisma as an update on a row
    // that does not exist and surface to the recruiter as a 500.
    const existing = await screeningRepo.scoreById(scoreId);
    if (!existing) throw notFound('Screening result');
    if (existing.reviewedAt) {
      throw conflict('Someone has already recorded a decision on this candidate. Reload the queue to see it.');
    }

    const updated = await screeningRepo.markReviewed(scoreId, {
      reviewedById: actorId,
      reviewedAt: new Date(),
      reviewNote: note || null,
      needsHumanReview: false,
    });

    await screeningRepo.log({
      applicationId: updated.applicationId,
      actorId,
      action: `review_${decision}`,
      detailJson: { scoreId, note: note || null },
    });

    return updated;
  }

  /**
   * Record the cohort a RECRUITER assigned to an application, for adverse-impact
   * monitoring. Free text, trimmed, bounded; empty clears it. Never derived from
   * the resume — adverseImpact.js rule 1 — which is why this is a write a person
   * makes and it is logged against them.
   */
  const MAX_COHORT_CHARS = 60;
  async function setApplicationCohort({ applicationId, actorId, cohort }) {
    const application = await applicationRepo.findById(applicationId);
    if (!application) throw notFound('Application not found.');
    const value = String(cohort === null || cohort === undefined ? '' : cohort).replace(/\s+/g, ' ').trim();
    if (value.length > MAX_COHORT_CHARS) {
      throw invalid(`Cohort must be ${MAX_COHORT_CHARS} characters or fewer.`);
    }
    const updated = await applicationRepo.update(applicationId, { cohort: value || null });
    await screeningRepo.log({
      applicationId,
      jobId: application.jobId,
      actorId,
      action: 'cohort_set',
      detailJson: { from: application.cohort ?? null, to: value || null },
    });
    return { applicationId, cohort: updated.cohort ?? (value || null) };
  }

  /**
   * Four-fifths analysis for one job, over the LATEST score per application and
   * the cohorts recruiters supplied. "Selected" means the engine placed the
   * candidate at Baseline or above — the bar a person would then act on.
   * Applications without a cohort are counted and excluded, never bucketed.
   */
  async function adverseImpactForJob({ jobId }) {
    const applications = await applicationRepo.listForJob(jobId);
    const cohortByApplicationId = {};
    const latestScores = [];
    for (const app of applications) {
      if (app.cohort) cohortByApplicationId[app.id] = app.cohort;
      const latest = Array.isArray(app.scores) ? app.scores[0] : null;
      if (latest && latest.classification) {
        latestScores.push({ applicationId: app.id, classification: latest.classification });
      }
    }
    const analysis = adverseImpactFromScores(latestScores, cohortByApplicationId);
    return {
      jobId,
      scoredApplications: latestScores.length,
      cohortsAssigned: Object.keys(cohortByApplicationId).length,
      ...analysis,
    };
  }

  /**
   * The audit view of one score: the arithmetic behind the number, per rule,
   * beside what the model claimed. fieldRegistry.js lists these as TIER.AUDIT.
   */
  async function scoreAudit({ scoreId }) {
    const score = await screeningRepo.scoreWithEvidence(scoreId);
    if (!score) throw notFound('Score not found.');
    const metrics = score.scoreMetricsJson || {};
    const perRuleMetrics = Array.isArray(metrics.per_rule) ? metrics.per_rule : [];
    // Only calculated evidence is reworded: any other quote is the resume's own words.
    const plain = wordingOf(score);
    const quoteOf = (e) => (e.evaluator === 'deterministic' ? plain(e.evidenceQuote) : e.evidenceQuote) || null;
    const evidenceByRule = new Map((score.evidence || []).map((e) => [e.ruleId, e]));
    // The rule as the rubric states it — a deterministic rule's evidence row only
    // carries its predicate name ("deterministic:range"), which is not a criterion.
    const rubricRules = new Map((score.rubricVersion?.rules || []).map((r) => [r.ruleId, r]));
    const criteriaFor = (ruleId, e) => {
      const rule = rubricRules.get(ruleId);
      return (rule && (rule.label || rule.description)) || e.reasonCode || null;
    };
    const rules = perRuleMetrics.map((m) => {
      const e = evidenceByRule.get(m.rule_id) || {};
      return {
        ruleId: m.rule_id,
        type: m.rule_type,
        weight: m.weight ?? null,
        verdict: m.verdict,
        earned: m.earned ?? 0,
        counted: Boolean(m.counted),
        evaluator: e.evaluator || null,
        verificationLevel: e.verificationLevel || null,
        quoteVerified: e.quoteVerified ?? null,
        quote: quoteOf(e),
        criteria: criteriaFor(m.rule_id, e),
        reviewReasons: Array.isArray(e.reviewReasons) ? e.reviewReasons : [],
        confidence: e.confidence || null,
        // Which of the rule's own clauses the scorer said it matched (pass | partial | fails);
        // null on an older score without it (matchedClause.js).
        matchedClause: m.matched_clause || null,
      };
    });
    // Evidence rows for rules the metrics did not score (hard filters have no
    // weight and never enter per_rule) still belong in the audit.
    for (const e of score.evidence || []) {
      if (perRuleMetrics.some((m) => m.rule_id === e.ruleId)) continue;
      // An interview probe is never scored, so an answer to one is not a rule that was checked.
      if (isInterviewProbe(rubricRules.get(e.ruleId))) continue;
      // A red-flag rule keeps its own type, because the client words a risk check by it; every
      // other row outside the scored pool is a hard filter.
      const evidenceOnlyType = rubricRules.get(e.ruleId)?.type === 'red_flag' ? 'red_flag' : 'hard_filter';
      rules.push({
        ruleId: e.ruleId, type: evidenceOnlyType, weight: null, verdict: e.verdict, earned: 0, counted: false,
        evaluator: e.evaluator || null, verificationLevel: e.verificationLevel || null,
        quoteVerified: e.quoteVerified ?? null, quote: quoteOf(e), criteria: criteriaFor(e.ruleId, e),
        reviewReasons: Array.isArray(e.reviewReasons) ? e.reviewReasons : [], confidence: e.confidence || null,
      });
    }
    const modelReported = score.modelReportedJson || null;
    // The rubric's interview probes: unscored questions for the interviewer, listed apart from the
    // rules so the audit never reads one as a criterion that was checked.
    const probes = [...rubricRules.values()]
      .filter((r) => isInterviewProbe(r) && String(r.status || 'active') === 'active')
      .map((r) => ({ ruleId: r.ruleId, question: probeQuestionOf(r), text: probeText(probeQuestionOf(r)) }))
      .filter((p) => p.question);
    return {
      scoreId: score.id,
      applicationId: score.applicationId,
      rubricVersionId: score.rubricVersionId,
      createdAt: score.createdAt,
      model: score.modelInfo || null,
      promptHash: score.promptHash || null,
      promptTokens: score.promptTokens ?? null,
      computed: {
        classification: score.classification,
        overallScore: score.overallScore,
        p0Score: score.p0Score,
        realizedScore: metrics.realized_score ?? null,
        evaluatedScore: metrics.evaluated_score ?? null,
        coverage: score.evidenceCoverage ?? metrics.coverage ?? null,
        verifiedQuoteRate: score.verifiedQuoteRate ?? metrics.verified_quote_rate ?? null,
        quotesChecked: metrics.quotes_checked ?? null,
        quotesVerified: metrics.quotes_verified ?? null,
        capReason: score.capReason || metrics.cap_reason || null,
        confidence: score.confidence,
        mustHaveCredit: score.mustHaveCredit ?? metrics.must_have_credit ?? null,
        redFlagPenalty: metrics.red_flag_penalty ?? 0,
        thresholds: metrics.thresholds || null,
      },
      modelReported,
      drift: modelReported ? {
        classificationDiffers: Boolean(modelReported.classification) && modelReported.classification !== score.classification,
        overallDelta: Number.isFinite(Number(modelReported.overallScore)) && Number.isFinite(Number(score.overallScore))
          ? Number(score.overallScore) - Number(modelReported.overallScore) : null,
        p0Delta: Number.isFinite(Number(modelReported.p0Score)) && Number.isFinite(Number(score.p0Score))
          ? Number(score.p0Score) - Number(modelReported.p0Score) : null,
      } : null,
      rules,
      probes,
      secondOpinion: score.secondOpinionJson || null,
      gate: score.gateJson || null,
      edgeCaseFlags: Array.isArray(score.edgeCaseFlags) ? score.edgeCaseFlags : [],
      needsHumanReview: Boolean(score.needsHumanReview),
      lensDegraded: Boolean(score.lensDegraded),
    };
  }

  return {
    compileForJob, getRubric, updateRubric, freezeRubric,
    addRecruiterParam, synthesizeForJob,
    scoreApplication, getScreening, reviewQueue, recordReview,
    setApplicationCohort, adverseImpactForJob, scoreAudit,
    hashJd,
  };
}

/**
 * Keep scoreMetricsJson's promise: rule IDs and verdicts, no candidate text.
 *
 * schema.prisma states the column holds "Rule IDs and verdicts only — no candidate
 * text — so it is deliberately NOT in the encrypted-field list", and that promise is
 * what lets it stay queryable. A verified red flag carries `evidence_quote`, which is
 * verbatim text lifted from the candidate's resume, so it must be stripped before the
 * flag is stored here.
 *
 * The reason a candidate was held is what a recruiter reopening the row needs, and
 * that is the `note`. The quote behind it already lives in two encrypted places —
 * summaryJson.redFlags and EvidenceItem.evidenceQuote — so dropping it here loses
 * nothing.
 */
// `x || null` turns a real 0 into null. These columns carry credit fractions and
// weights where 0 and "could not be measured" are different facts about a person.
const numOrNull = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

function stripQuotesFromMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return metrics;
  const withoutQuote = (flag) => {
    if (!flag || typeof flag !== 'object') return flag;
    const { evidence_quote: _dropped, ...rest } = flag;
    return rest;
  };
  if (!Array.isArray(metrics.red_flags)) return metrics;
  return {
    ...metrics,
    red_flags: metrics.red_flags.map(withoutQuote),
    // The free notes (red_flag_notes) carry a quote too.
    ...(Array.isArray(metrics.red_flag_notes) ? { red_flag_notes: metrics.red_flag_notes.map(withoutQuote) } : {}),
  };
}

/**
 * What one recruiter edit does to every OTHER rule's weight.
 *
 * Pure, so it can be shown before it is applied and asserted against in a test
 * without a database. The scored pool is P0 signals plus non-knockout baseline
 * rules; knockouts are gates and never carry weight.
 */
/**
 * The RubricRule rows for a compiled config — what the review screen reads and
 * edits. One builder for both the compile and synthesize paths, so a column
 * added here (scorePenalty) reaches both. rubricOverlay.js is the inverse:
 * rows back onto the DSL.
 */
function ruleRowsFromConfig(config) {
  return (config?.rubric_dsl?.rules || []).map((r) => ({
    ruleId: r.rule_id,
    type: r.type,
    description: String(r.description || ''),
    fieldTarget: r.field_target || null,
    weight: Number.isFinite(r.weight) ? Math.round(r.weight) : null,
    hardFilter: Boolean(r.hard_filter),
    status: r.status || 'active',
    // Only a risk check carries a penalty; every other type stays null so the
    // review screen has nothing to show and the overlay nothing to copy.
    scorePenalty: r.type === 'red_flag' && Number.isFinite(r.score_penalty) ? Math.round(r.score_penalty) : null,
    source: r.source || null,
    provenance: r.provenance || null,
  }));
}

// The weighted years floor as a stored ROW: a hard
// requirement on total_experience_years that carries a real weight, so it holds marks in the same 100-point pool as
// the ordinary rules (ruleScope.isScoredRule; the compile normalises the pool with it). Rows carry no predicate, so
// it is recognised by what knockouts.ensureOneYearsRule writes on it: the years field as its target and a weight.
// An older years gate has a null weight and stays a plain gate, outside the pool.
const YEARS_FIELD_TARGET = 'total_experience_years';
const isWeightedYearsFloorRow = (r) => Boolean(r) && r.hardFilter === true
  && (r.type === 'p0' || r.type === 'baseline')
  && r.fieldTarget === YEARS_FIELD_TARGET
  && Number.isFinite(Number(r.weight)) && Number(r.weight) > 0;

function previewWeightChange(rules, ruleUpdates = []) {
  const updates = new Map(
    (Array.isArray(ruleUpdates) ? ruleUpdates : [])
      .filter((u) => u && u.ruleId)
      .map((u) => [u.ruleId, u])
  );

  // An edit that cannot move the scored pool — a penalty on a risk check, a
  // reworded description — is not a weight change, and must not be reported as
  // one. Without this, renormalising a pool whose stored integers happen to sum
  // to 99 "changes" every weight, and the recruiter is asked to confirm a
  // weight preview for typing a penalty. The pool is left exactly as stored.
  const touchesPool = [...updates.values()].some((u) =>
    u.weight !== undefined || u.status !== undefined || u.hardFilter !== undefined);
  if (!touchesPool) {
    const after = (Array.isArray(rules) ? rules : [])
      .filter((r) => (r.status || 'active') === 'active'
        && (isWeightedYearsFloorRow({ ...r, hardFilter: Boolean(r.hardFilter) }) || (!r.hardFilter && (r.type === 'p0' || r.type === 'baseline'))))
      .map((r) => ({ ruleId: r.ruleId, type: r.type, weightBefore: Number(r.weight) || 0, weight: Number(r.weight) || 0 }));
    const total = after.reduce((a, r) => a + r.weight, 0);
    return { changed: false, totalBefore: total, totalAfter: total, after, droppedOut: [] };
  }

  const projected = (Array.isArray(rules) ? rules : []).map((rule) => {
    const update = updates.get(rule.ruleId) || {};
    return {
      ruleId: rule.ruleId,
      type: rule.type,
      status: update.status !== undefined ? update.status : (rule.status || 'active'),
      hardFilter: update.hardFilter !== undefined ? Boolean(update.hardFilter) : Boolean(rule.hardFilter),
      weightBefore: Number.isFinite(Number(rule.weight)) ? Number(rule.weight) : 0,
      requested: update.weight !== undefined ? Number(update.weight) : null,
      fieldTarget: rule.fieldTarget || null,
      weightRaw: rule.weight,
    };
  });

  // The floor keeps the compile's weight (rubricOverlay.js never lets a row edit move it, so a preview that
  // showed another figure would promise something the overlay then ignores); the other rules share what is left
  // of the 100, so the pool the scorer reads is never larger than the scale the recruiter is shown.
  const isFloor = (r) => r.status === 'active' && isWeightedYearsFloorRow({
    hardFilter: r.hardFilter, type: r.type, fieldTarget: r.fieldTarget, weight: r.weightRaw,
  });
  const floors = projected.filter(isFloor);
  const floorPoints = floors.reduce((a, r) => a + r.weightBefore, 0);
  const scored = projected.filter((r) => r.status === 'active' && !r.hardFilter
    && (r.type === 'p0' || r.type === 'baseline'));

  const raw = scored.map((r) => ({
    ...r,
    base: r.requested !== null && Number.isFinite(r.requested) ? r.requested : r.weightBefore,
  }));
  const total = raw.reduce((a, r) => a + Math.max(0, r.base), 0);

  // Whole points, summing to exactly 100.
  //
  // RubricRule.weight is an Int column, so decimals in the preview would promise
  // the recruiter a scale that adds to 100 and then be truncated on the way in,
  // silently losing points of the scale.
  //
  // Largest-remainder: floor everything, then hand the leftover points to the
  // rules with the largest fractional parts. The exact shares are preserved as
  // well as integers allow, and what the recruiter is shown is what is stored.
  const exact = raw.map((r) => ({
    ruleId: r.ruleId,
    type: r.type,
    weightBefore: r.weightBefore,
    share: total > 0 ? (Math.max(0, r.base) / total) * 100 : 0,
  }));
  const room = Math.max(0, 100 - floorPoints);
  const scaled = exact.map((r) => ({ ...r, share: (r.share / 100) * room }));
  const shares = scaled.map((r) => ({ ...r, weight: Math.floor(r.share) }));
  const remainder = (total > 0 ? room : 0) - shares.reduce((a, r) => a + r.weight, 0);
  [...shares]
    .sort((a, b) => (b.share - Math.floor(b.share)) - (a.share - Math.floor(a.share)))
    .slice(0, Math.max(0, remainder))
    .forEach((r) => { r.weight += 1; });
  shares.forEach((r) => { delete r.share; });
  const after = [
    ...floors.map((r) => ({ ruleId: r.ruleId, type: r.type, weightBefore: r.weightBefore, weight: r.weightBefore })),
    ...shares,
  ];

  // Rules that dropped out of the scored pool entirely (disabled, or turned into a
  // knockout) are reported explicitly — their weight did not vanish, it was
  // redistributed, and the recruiter has to see that.
  const droppedOut = projected
    .filter((r) => !scored.includes(r) && !floors.includes(r) && r.weightBefore > 0)
    .map((r) => ({ ruleId: r.ruleId, weightBefore: r.weightBefore, weight: 0, reason: r.status !== 'active' ? 'disabled' : 'became a knockout' }));

  const changed = after.some((r) => r.weight !== r.weightBefore) || droppedOut.length > 0;

  return {
    changed,
    totalBefore: Number(projected.filter((r) => (r.status === 'active' && !r.hardFilter) || floors.includes(r))
      .reduce((a, r) => a + r.weightBefore, 0).toFixed(2)),
    totalAfter: Number(after.reduce((a, r) => a + r.weight, 0).toFixed(2)),
    after,
    droppedOut,
  };
}

function summariseVerification(evidence) {
  const checked = evidence.filter((e) => e.quoteVerified !== null && e.quoteVerified !== undefined);
  const verified = checked.filter((e) => e.quoteVerified === true);
  return {
    checked: checked.length,
    verified: verified.length,
    rate: checked.length ? Math.round((verified.length / checked.length) * 100) : null,
  };
}

/**
 * The sections of a resume a candidate's evidence actually lives in.
 *
 * The other allowlisted rule targets — `name`, and the derived timeline metrics
 * career_gaps_months, education_gap_months, education_to_career_gap_months — are
 * computed numbers rather than places a person writes something, so "no rule reads
 * this" is not a finding about them.
 */
const RESUME_SECTIONS = ['work_experience', 'education', 'skills', 'projects', 'certifications'];

const activeRules = (rubric) =>
    ((rubric.rubricDsl && rubric.rubricDsl.rubric_dsl && rubric.rubricDsl.rubric_dsl.rules) || [])
        .filter((r) => r && (r.status || 'active') === 'active');

const targetsOf = (rule) => {
    if (Array.isArray(rule.field_targets) && rule.field_targets.length > 0) return rule.field_targets;
    return rule.field_target ? [rule.field_target] : [];
};

/**
 * Which parts of a resume this checklist actually reads.
 *
 * The counts above compare how many signals the JD produced against how many rules
 * exist, and agreeing counts say nothing about what is being read: a rubric can
 * match signal for signal while every rule is judged against work_experience and
 * education and certifications are never opened.
 *
 * Read from the frozen DSL, not from the stored rule rows. Each row keeps
 * `field_target: targets[0]` by design, a deliberate scalar for older consumers, so
 * a rule that reads work_experience OR projects is recorded against only the first
 * of them, and counting from the rows would understate every other section.
 *
 * Weight is attributed to EVERY section a rule reads, so the shares deliberately
 * sum past 100: a rule worth 7 that can be evidenced from work_experience or from
 * projects puts 7 beside both, because either one earns it. `everyRuleReads` is the
 * threshold-free form of the concentration question — a section that every scored
 * rule reads is a section a candidate must have in order to score at all, and no
 * arbitrary cut-off had to be picked to say so.
 */
function buildFieldCoverage(rubric) {
    const rules = activeRules(rubric);
    const scored = rules.filter((r) => Number(r.weight) > 0);
    const totalWeight = scored.reduce((a, r) => a + Number(r.weight), 0);

    const read = new Map();
    for (const rule of scored) {
        for (const field of targetsOf(rule)) {
            const row = read.get(field) || { field, ruleCount: 0, weight: 0 };
            row.ruleCount += 1;
            row.weight += Number(rule.weight);
            read.set(field, row);
        }
    }

    // A hard filter carries no weight and still reads a section, so "unread" is
    // computed over every active rule rather than only the scored ones.
    const readByAnyRule = new Set(rules.flatMap(targetsOf));

    return {
        sections: [...read.values()]
            .map((row) => ({
                field: row.field,
                ruleCount: row.ruleCount,
                weight: Number(row.weight.toFixed(2)),
                weightShare: totalWeight > 0 ? Math.round((row.weight / totalWeight) * 100) : null,
            }))
            .sort((a, b) => b.weight - a.weight),
        unread: RESUME_SECTIONS.filter((f) => !readByAnyRule.has(f)),
        everyRuleReads: scored.length > 0
            ? RESUME_SECTIONS.filter((f) => (read.get(f) || {}).ruleCount === scored.length)
            : [],
        scoredRuleCount: scored.length,
    };
}

/**
 * A line the description states as a requirement, rather than as prose.
 *
 * Counted because it is the raw material a baseline signal is derived from: a
 * description that lists fewer requirements than the analysis needs signals had to
 * get them from somewhere other than the page.
 */
const LISTED_REQUIREMENT = /^\s*(?:[-*\u2022\u00b7\u25aa\u25cf\u2013\u2014]|\d+[.)])\s+\S/;

// jdAnalysis asks for 3 to 6 baseline signals. Below three stated requirements
// there is not enough on the page to derive them from.
const MIN_LISTED_REQUIREMENTS = 3;

/**
 * How much the description actually says — measured, not rated.
 *
 * jd_quality_score is the model's own 1-to-10 read of a description, against
 * criteria stated only in prose ("specificity of outcomes expected", "ability to
 * derive real signals without fabricating"). It is an opinion, so it cannot support
 * a factual claim such as "This job description is thin": a 2,696-character
 * description with 17 listed requirement lines and explicit must-have and
 * nice-to-have lists was measured scoring exactly 7, one point above where such a
 * claim would start.
 *
 * So thinness is decided here, from the description. The model's score is still
 * reported beside it.
 */
function measureJdSubstance(jdText, analysis) {
    const text = String(jdText || '');
    const listedRequirements = text.split(/\r?\n/).filter((l) => LISTED_REQUIREMENT.test(l)).length;

    // vague_requirements is specified as EXACT phrases copied out of the
    // description, which makes every entry checkable. A phrase the description does
    // not contain is the model paraphrasing, and showing a paraphrase to a recruiter
    // in quotation marks would be putting words in the employer's mouth.
    const unscreenable = (analysis.vague_requirements || [])
        .map((v) => String(v || '').trim())
        .filter((v) => v && text.toLowerCase().includes(v.toLowerCase()));

    return {
        modelScore: analysis.jd_quality_score ?? null,
        listedRequirements,
        unscreenable,
        conflicts: (analysis.conflicting_requirements || []).filter(Boolean),
        // The analysis's own report that it read the requirements out of context
        // rather than off the page.
        inferred: analysis.inferred_not_explicit === true,
        // Both conditions, because a description can state its requirements in prose
        // with no bullet in sight, and that is not thin — it is just not a list.
        isThin: Boolean(text) && listedRequirements < MIN_LISTED_REQUIREMENTS && analysis.inferred_not_explicit === true,
    };
}

/**
 * The reconciliation report, reduced to what the freeze gate and the rubric
 * screen both need — and reduced ONCE, here, so the refusal and the banner cannot
 * disagree about whether a rubric is degraded.
 *
 * Null when the row carries no report at all (older rubrics have none): an absent
 * report is not the same claim as "every requested read agreed". Same reason
 * compilesUsed stores null rather than zero.
 *
 * `droppedClaims` is the requirements a read proposed that failed quorum. On a
 * degraded rubric it is the other half of the story the counts tell: quorum is
 * max(1, ceil(survivors × minShare)) (rubricConsensus.js), so at one surviving
 * read nothing is dropped for want of agreement and a lone proposal is minted as
 * the rubric's position on the role.
 */
function consensusSummary(rubric) {
  const report = rubric && rubric.consensusJson;
  if (!report || typeof report !== 'object') return null;
  return {
    degraded: report.degraded === true,
    // numOrNull, not `|| null`: these are counts where 0 and "not recorded" are
    // different facts about how the rubric was built.
    compiles: numOrNull(report.compiles),
    compilesRequested: numOrNull(report.compilesRequested),
    lenses: Array.isArray(report.lenses) ? report.lenses : [],
    agreementScore: numOrNull(report.agreementScore),
    droppedClaims: Array.isArray(report.droppedClaims) ? report.droppedClaims : [],
  };
}

/**
 * What the recruiter needs to see before freezing: what the JD said, what became
 * a rule, and where the JD itself was too thin to build on.
 *
 * Note on rule-to-signal traceability: the compiler stamps `provenance` with a
 * structured origin (e.g. { created_from: "baseline_check" }), NOT the JD
 * sentence, so a rule cannot currently be traced back to the specific signal that
 * produced it. Rather than fake that link, this reports the counts per category
 * and flags when rules are outnumbered by signals — which means something the JD
 * asked for did not survive into the rubric and is worth a human's eye.
 */
function buildCoverage(rubric, jdText) {
  const analysis = rubric.jdAnalysisJson || {};
  const baselineSignals = analysis.baseline_signals || [];
  const p0Signals = analysis.p0_signals || [];
  const rules = rubric.rules || [];

  const byType = (type) => rules.filter((r) => r.type === type).length;
  const baselineRules = byType('baseline');
  const p0Rules = byType('p0');

  return {
    baselineSignals,
    p0Signals,
    baselineSignalCount: baselineSignals.length,
    p0SignalCount: p0Signals.length,
    baselineRuleCount: baselineRules,
    p0RuleCount: p0Rules,
    redFlagRuleCount: byType('red_flag'),
    // True when the rubric has fewer rules than the JD produced signals.
    signalsWithoutRules:
      Math.max(0, baselineSignals.length - baselineRules) + Math.max(0, p0Signals.length - p0Rules),
    // The JD's own weaknesses. A bad JD makes a bad rubric, which then poisons
    // every candidate scored against it — so this is shown before the freeze.
    jdQualityScore: analysis.jd_quality_score ?? null,
    vagueRequirements: analysis.vague_requirements || [],
    conflictingRequirements: analysis.conflicting_requirements || [],
    gapQuestions: analysis.gap_questions || [],
    // What the description itself says, measured — so a claim about it is not
    // resting on the model's opinion of it.
    jdSubstance: measureJdSubstance(jdText, analysis),
    // Which sections of a resume the checklist reads, and which it never opens.
    fieldCoverage: buildFieldCoverage(rubric),
  };
}

module.exports = { createScreeningRunner, previewWeightChange, ruleRowsFromConfig, buildFieldCoverage, measureJdSubstance, stripQuotesFromMetrics };
