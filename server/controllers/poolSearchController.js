const { checkQuery, normaliseSpec, isEmptySpec } = require('../services/poolQueryParser');
const { searchPool, buildVocabulary } = require('../services/poolSearch');

const NOTHING_TO_SEARCH = "That search didn't name a role, skill, location, employer or years of experience. "
    + 'Try something like "Java developers in Pune with Kafka, 5+ years".';

/**
 * POST /api/ats/client-pool/search
 *   { query: "Java devs in Pune with Kafka, 5+ yrs" }  — read by the model (rules if it is down)
 *   { spec: { role, skills, ... } }                     — a reading the recruiter edited; no model call
 *
 * @param {Function} deps.loadRows   () => Promise<directory rows>
 * @param {Function} deps.getParser  () => { parse(query, vocabularyPromise) }
 */
function createPoolSearchHandler({ loadRows, getParser, logger = console }) {
    return async (req, res) => {
        res.setHeader('Cache-Control', 'private, no-store');
        const body = req.body || {};
        try {
            const edited = body.spec && typeof body.spec === 'object';
            // Validated before anything starts, so a bad request costs no query and no model call.
            const query = edited ? null : checkQuery(body.query);

            const rowsPromise = loadRows();
            const vocabularyPromise = rowsPromise.then(buildVocabulary);
            const [parsed, rows, vocabulary] = await Promise.all([
                edited ? { spec: normaliseSpec(body.spec), parsedBy: 'edited' } : getParser().parse(query, vocabularyPromise),
                rowsPromise,
                vocabularyPromise,
            ]);
            if (isEmptySpec(parsed.spec)) {
                return res.status(422).json({ error: NOTHING_TO_SEARCH, parsedBy: parsed.parsedBy, spec: parsed.spec });
            }
            const result = searchPool(parsed.spec, rows, vocabulary);
            return res.json({ query, parsedBy: parsed.parsedBy, spec: parsed.spec, ...result, generatedAt: new Date().toISOString() });
        } catch (error) {
            if (error.status === 400) return res.status(400).json({ error: error.message });
            logger.error('[poolSearch]', error.code || error.name, error.meta?.message || error.message);
            return res.status(500).json({ error: 'Search could not be completed. Please retry.' });
        }
    };
}

module.exports = { createPoolSearchHandler, NOTHING_TO_SEARCH };
