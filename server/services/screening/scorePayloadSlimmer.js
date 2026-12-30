/**
 * Rehydrate a slimmed scoring response back into the shape the gates expect.
 *
 * The scoring call's output length is its latency: one measured call emitted 10,743
 * tokens at 160 tok/s, which is 67 seconds of generation to judge a 546-token
 * resume. Anything the model types that the server already knows is latency
 * bought for nothing.
 *
 * `criteria_checked` is exactly that. It restates the rule text, and the server
 * holds every rule keyed by rule_id. So the model is not asked for it and this
 * fills it in for the downstream consumers (recruiterSummary, evidenceGate).
 *
 * `criteria_checked` is display-only: it is read only to build human-facing text
 * in evidenceGate.js and recruiterSummary.js, never in verdict or verification
 * logic. That is what makes the fill policy below safe: a non-empty
 * model-supplied value always wins untouched; an empty string and a nullish value
 * are both treated as absent and filled from the rubric, because rubric text is
 * more useful to a recruiter than a blank field. A compliant response never sends
 * the field, but a noncompliant, legacy, or third-party one can, and it can send
 * an empty string rather than omitting the key.
 *
 * `field` is filled the same way: the scoring prompt does not ask the model to type the rule's resume_field
 * back, because the server holds it against the rule_id.
 * evidenceGate copies it to `source_field` and the sourceField column; a `field` the model still sends
 * (a legacy or third-party answer) wins untouched.
 *
 * Pure, non-mutating, never throws.
 */

'use strict';

const { buildRuleLookup } = require('./rubricCompiler');

const asArray = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// Nullish OR empty/whitespace-only — the two shapes that mean "the model sent
// nothing usable" for a display-only string field. A non-empty string of any
// other content is a real model-supplied value and must win untouched.
const isAbsentCriteria = (value) => value === null || value === undefined || String(value).trim() === '';

/**
 * @param {object} result        the raw scoring result for one candidate
 * @param {object} rubricConfig  the compiled rubric — source of the rule text
 * @returns {object} a new result with criteria_checked populated
 */
const rehydrateFieldMatches = (result, rubricConfig) => {
    const r = asObject(result);
    if (!Array.isArray(r.field_matches)) return r;

    let lookup = {};
    try {
        lookup = buildRuleLookup(rubricConfig) || {};
    } catch {
        // A malformed rubric must not take the scoring path down: an empty
        // criteria string is a cosmetic loss, an exception here is a lost result.
        lookup = {};
    }

    return {
        ...r,
        field_matches: asArray(r.field_matches).map((match) => {
            const m = asObject(match);
            // A model that still sends a non-empty value wins — this is additive, so
            // an older or third-party response keeps working untouched. Empty string
            // and null/undefined are treated as absent (see file header) and filled
            // from the rubric below.
            const rule = asObject(lookup[String(m.rule_id || '').trim()]);
            const filled = { ...m };
            if (isAbsentCriteria(m.criteria_checked)) filled.criteria_checked = String(rule.description || '');
            if (isAbsentCriteria(m.field)) {
                const target = asArray(rule.field_targets).find((f) => String(f || '').trim())
                    || rule.field_target || rule.resume_field || null;
                if (target) filled.field = String(target);
            }
            return filled;
        }),
    };
};

module.exports = { rehydrateFieldMatches };
