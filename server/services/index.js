const { createDbClient } = require('../db/client');
const { withPoolLimits } = require('../utils/buildDatabaseUrl');
const { createJobRepository } = require('../db/repositories/jobRepository');
const { createApplicationRepository } = require('../db/repositories/applicationRepository');
const { createScreeningRepository } = require('../db/repositories/screeningRepository');
const { createJdParser } = require('./job/jdParser');
const { createAiGateway } = require('./ai/gateway');
const { createDbUsageLogger } = require('./ai/dbUsageLogger');
const { createAiUsageRepository } = require('../db/repositories/aiUsageRepository');
const { createAiUsageService } = require('./ai/usageService');
const { createScreeningModelGateway } = require('./screening/modelGateway');
const { createScreeningRunner } = require('./screening/screeningRunner');
const { createStorage } = require('./storage');
const { compileRubricForJob, synthesizeRubricForJob, scoreCandidate } = require('./screening/screeningPipeline');
const { scanIntegrity } = require('./screening/integrityScanner');
const { parseResume } = require('./ingestion/resumeParser');
const { enrichTimeline } = require('./ingestion/timeline');
const { toEngineFacts } = require('./screening/factsAdapter');
const { createResumeStructurer } = require('./ingestion/resumeStructurer');
const resumeStructurePrompt = require('./screening/prompts/resumeStructure');
const { createRetentionService } = require('./compliance/retention');

// Wires real implementations once at boot. Controllers import this, never db/client.js
// directly, so every business rule stays behind the service layer.
function createServices(cfg) {
  const db = createDbClient({ databaseUrl: withPoolLimits(cfg.databaseUrl), encryptionKey: cfg.encryptionKey });
  const jobRepo = createJobRepository(db);
  const applicationRepo = createApplicationRepository(db);
  const screeningRepo = createScreeningRepository(db);

  const aiUsageRepo = createAiUsageRepository(db);

  // Every model call writes a usage row, carrying the prompt-cache split so the
  // cost column is reproducible from the data. A failed insert never breaks the call
  // it is reporting on.
  const aiGateway = createAiGateway({
    usageLogger: createDbUsageLogger({ aiUsageRepo }),
  });
  // Driver chosen by environment: local disk on a laptop, Supabase Storage on any
  // host where a redeploy would otherwise destroy every uploaded resume.
  const storage = createStorage();
  const screeningModelGateway = createScreeningModelGateway(aiGateway);

  const screeningRunner = createScreeningRunner({
    screeningRepo,
    jobRepo,
    applicationRepo,
    compileRubricForJob,
    synthesizeRubricForJob,
    scoreCandidate,
    toEngineFacts,
    parseResume,
    enrichTimeline,
    structureResume: createResumeStructurer({
      // The wired gateway, not the module default. The default is constructed with
      // no usage logger, so calls made through it are not recorded.
      runCall: screeningModelGateway.callModel,
      structurePrompt: resumeStructurePrompt,
    }).structure,
    scanIntegrity,
    // Injected so compileRubricForJob / synthesizeRubricForJob / scoreCandidate do not
    // fall back to the unlogged module-level default inside screeningPipeline.
    callModel: screeningModelGateway.callModel,
  });

  return {
    db,
    aiGateway,
    storage,
    screeningModelGateway,
    jdParser: createJdParser({ callModel: screeningModelGateway.callModel }),
    screeningRunner,
    aiUsageService: createAiUsageService({ aiUsageRepo }),
    // Retention sweep and erasure share one definition of "erased" — the
    // encrypting client, so file keys read back decrypted, and the same storage
    // driver the upload path used, so the files it wrote are the ones removed.
    retention: createRetentionService({ db, storage }),
  };
}

module.exports = { createServices };
