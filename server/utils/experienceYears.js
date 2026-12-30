/**
 * A job's minimum or maximum years of experience as stored: an integer, or null
 * when the field was left empty.
 *
 * A numeric 0 must survive: `value ? parseInt(value) : null` would drop it, so an
 * entry-level job with minExperience: 0 would look like a job with no minimum at all
 * and rubricCompiler.levelOf would grade it on the mid-level bar.
 */
const experienceYears = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
};

module.exports = { experienceYears };
