/**
 * Translates between the screening pipeline's Job vocabulary and the actual Job
 * columns, which use different names and store a few things as JSON-encoded strings
 * instead of native Json.
 *
 *   pipeline field     Job column        storage difference
 *   employmentType  -> jobType           same shape (string)
 *   minSalary       -> salaryMin         same shape (int)
 *   maxSalary       -> salaryMax         same shape (int)
 *   skills (array)  -> requiredSkills    JSON string, needs parse/stringify; read back under both names
 *   screeningQuestions -> (same name)    JSON string, needs parse/stringify
 *   interviewSettings  -> (same name)    JSON string, needs parse/stringify
 *   pipelineConfig     -> (same name)    JSON string, needs parse/stringify
 *
 * Everything else (title, description, department, location, minExperience,
 * maxExperience, status, publishedAt, createdById, createdAt, updatedAt, id,
 * companyId, vendorId, spocId) passes through unchanged in both directions.
 */

function parseJsonString(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value; // already an object — tolerate double-mapping
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function stringifyIfNeeded(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value; // already encoded
  return JSON.stringify(value);
}

/** DB row -> job object in the pipeline's vocabulary. */
function jobToDomain(row) {
  if (!row) return row;
  const { jobType, salaryMin, salaryMax, requiredSkills, screeningQuestions, interviewSettings, pipelineConfig, ...rest } = row;
  const skills = parseJsonString(requiredSkills, []);
  return {
    ...rest,
    employmentType: jobType,
    minSalary: salaryMin,
    maxSalary: salaryMax,
    skills,
    // Under its own name too: screeningRunner reads job.requiredSkills, and with only
    // `skills` set a rubric would be built, checked and frozen as if the job had none.
    requiredSkills: skills,
    screeningQuestions: parseJsonString(screeningQuestions, null),
    interviewSettings: parseJsonString(interviewSettings, null),
    pipelineConfig: parseJsonString(pipelineConfig, null),
  };
}

/** Job input in the pipeline's vocabulary -> DB column data, partial-update safe. */
function jobToRow(data) {
  if (!data) return data;
  const { employmentType, minSalary, maxSalary, skills, requiredSkills, screeningQuestions, interviewSettings, pipelineConfig, ...rest } = data;
  const row = { ...rest };
  if (employmentType !== undefined) row.jobType = employmentType;
  if (minSalary !== undefined) row.salaryMin = minSalary;
  if (maxSalary !== undefined) row.salaryMax = maxSalary;
  if ((skills ?? requiredSkills) !== undefined) row.requiredSkills = stringifyIfNeeded(skills ?? requiredSkills);
  if (screeningQuestions !== undefined) row.screeningQuestions = stringifyIfNeeded(screeningQuestions);
  if (interviewSettings !== undefined) row.interviewSettings = stringifyIfNeeded(interviewSettings);
  if (pipelineConfig !== undefined) row.pipelineConfig = stringifyIfNeeded(pipelineConfig);
  return row;
}

// select/where clauses in the repository ask for the pipeline's field names; this
// maps just the keys that differ, for building a Prisma `select`.
const SELECT_RENAME = {
  employmentType: 'jobType',
  minSalary: 'salaryMin',
  maxSalary: 'salaryMax',
  skills: 'requiredSkills',
};

function toSelectClause(fields) {
  return fields.reduce((acc, field) => {
    acc[SELECT_RENAME[field] || field] = true;
    return acc;
  }, {});
}

module.exports = { jobToDomain, jobToRow, toSelectClause };
