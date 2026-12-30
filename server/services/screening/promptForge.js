/**
 * PromptForge — the one place a prompt is built, and the gate it must clear.
 *
 * WHY THIS EXISTS
 *
 * Prompt builders never throw: buildFinalEvaluationPrompt, for one, answers malformed
 * input with a shorter prompt rather than failing a compile. A shorter prompt is a
 * reasonable answer to a missing rule. An EMPTY prompt is not an answer at all, and
 * the difference between them is the difference between a candidate judged loosely and
 * a candidate judged against nothing. Something has to check, at request time, what is
 * about to be sent.
 *
 * WHAT IT DOES
 *
 * A prompt is an artifact with a contract, not a string. Every call type declares
 * what its prompt must contain; assembling one that breaches the contract throws
 * PromptContractError and nothing is sent. Failure is loud, specific, and lists
 * every breach at once, so several faults do not take several runs to find.
 *
 * WHY IT IS CODE AND NOT A MODEL
 *
 * The obvious alternative is to have a model write or critique the prompt. A model
 * that authors the scorer's instruction can list every baseline check as a hard filter
 * (see finalEvaluationPrompt.js), and a model-driven forge would bring that class of
 * drift back with nothing validating the forge. Where a model does
 * earn its place in prompt construction is deriving per-JD vocabulary — additive
 * data rather than instruction — which is a separate call and not this module.
 *
 * Pure. No I/O, no model calls, no clock beyond what a caller supplies.
 */

'use strict';

const crypto = require('crypto');
const { ruleIsConsidered } = require('./ruleScope');
const { CALL_TYPES } = require('./modelPolicy');

// Same measure payloadCompactor.js already uses, so a budget stated here means the
// same thing as a budget stated there. Deliberately not a real tokenizer: this is a
// guard rail, and a guard rail that needs a dependency is one that gets skipped.
const estimateTokens = (text) => (typeof text === 'string' && text ? Math.ceil(text.length / 4) : 0);

const str = (v) => (v === null || v === undefined ? '' : String(v));
const trimmed = (v) => str(v).trim();

// Generous. This is the "a variable interpolated something enormous" tripwire, not a
// tuning knob — the point is that a prompt which will overflow the context window is
// discovered here rather than as a provider error after the tokens are billed.
const DEFAULT_TOKEN_BUDGET = Number(process.env.SCREENING_PROMPT_TOKEN_BUDGET) || 200_000;

// A system prompt is where the output contract and the behavioural rules live. One
// that has collapsed to a sentence means a module was mis-wired, not that someone
// wrote a terse instruction.
const MIN_SYSTEM_CHARS = 200;

class PromptContractError extends Error {
    constructor(callType, breaches) {
        const lines = breaches.map((b) => `  · ${b}`).join('\n');
        super(
            `PROMPT_CONTRACT_BREACH (${callType})\n${lines}\n`
            + '  → Nothing was sent to the provider.'
        );
        this.name = 'PromptContractError';
        this.code = 'PROMPT_CONTRACT_BREACH';
        this.callType = callType;
        this.breaches = breaches;
    }
}

/**
 * Per-call-type contracts.
 *
 * Each is (prompt, system, context) => { breaches, warnings }.
 *
 * A BREACH refuses the call. Reserved for states with no benign reading — an empty
 * scorer instruction, a rule the model was never shown. A WARNING travels with the
 * result and is recorded. The split matters because rubrics frozen before the
 * instruction was assembled in code carry MODEL-WRITTEN prompt text in the database,
 * and those can legitimately lack a section this module would otherwise demand.
 * Refusing to score an existing job over a missing phrase is a worse failure than
 * scoring it against a slightly weaker instruction.
 *
 * Both strings are read by whoever has to fix them, so each names the thing and says
 * what is wrong with it — never "validation failed".
 */
const CONTRACTS = {
    /**
     * The scorer's instruction is the source of truth for what a candidate is
     * judged against. Two things must hold: it has to be there, and the rubric the
     * model is shown has to contain every rule the candidate will be scored on.
     */
    [CALL_TYPES.CANDIDATE_SCORE]: (prompt, system, context) => {
        const breaches = [];
        const warnings = [];

        // The block the scoring prompt itself labels "SCREENING CRITERIA (source of
        // truth)". Empty means the model is left with the raw rubric JSON and none
        // of the calibration, the hard-filter list, or the rule against grading the
        // batch on a curve.
        const criteria = trimmed(context.finalEvaluationPrompt !== undefined
            ? context.finalEvaluationPrompt
            : extractSection(prompt, 'SCREENING CRITERIA'));
        if (!criteria) {
            breaches.push(
                'the SCREENING CRITERIA block is empty — the scorer would receive no hard-filter list, '
                + 'no calibration anchors and no rule against grading this batch on a curve'
            );
        } else if (!/ABSOLUTE EVALUATION RULE/i.test(prompt)) {
            // A warning, not a breach. buildFinalEvaluationPrompt emits this section
            // unconditionally, so a compiled rubric always has it, but an older frozen
            // rubric may carry model-written text without it, and blocking those from
            // scoring would take working jobs down.
            warnings.push(
                'the scorer instruction carries no ABSOLUTE EVALUATION RULE section — without it the model '
                + 'is likelier to grade this batch relatively and promote the least-bad candidate. '
                + 'Recompiling the rubric restores it.'
            );
        }

        // Every active rule the candidate will be scored against must be visible to
        // whoever is answering it. A rule decided in code is deliberately stripped
        // from the model payload (deterministicRules.js), so the caller names those.
        const rubric = context.rubric;
        const decidedInCode = new Set((context.decidedInCode || []).map(String));
        const rules = (rubric && rubric.rubric_dsl && Array.isArray(rubric.rubric_dsl.rules))
            ? rubric.rubric_dsl.rules
            : [];

        for (const rule of rules) {
            if (!rule || !rule.rule_id) continue;
            // Disabled, or a scored rule at weight 0: out of play, not owed a line.
            if (!ruleIsConsidered(rule)) continue;
            if (decidedInCode.has(String(rule.rule_id))) continue;
            if (!prompt.includes(rule.rule_id)) {
                breaches.push(
                    `rule ${rule.rule_id} is active in the rubric but does not appear in the prompt — `
                    + 'the candidate would be scored on a requirement the model was never shown'
                );
            }
        }

        return { breaches, warnings };
    },

    /**
     * The build is only as good as the analysis it is handed. An empty or
     * unparseable analysis would produce a rubric compiled from nothing, and the
     * quality score on this path is one the model reports about itself.
     */
    [CALL_TYPES.RUBRIC_BUILD]: (prompt, system, context) => {
        const breaches = [];
        const analysis = context.jdAnalysisJson !== undefined
            ? context.jdAnalysisJson
            : extractSection(prompt, 'ANALYSIS');

        const text = trimmed(analysis);
        if (!text) {
            breaches.push('the JD analysis (CALL_1_JSON_OUTPUT) is empty — there is nothing to compile a rubric from');
            return { breaches, warnings: [] };
        }
        try {
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object') {
                breaches.push('the JD analysis parsed to something that is not an object');
            }
        } catch {
            breaches.push('the JD analysis could not be parsed as JSON — the model would be asked to compile a rubric from a broken payload');
        }
        return { breaches, warnings: [] };
    },

    [CALL_TYPES.JD_ANALYSIS]: (prompt, system, context) => {
        const breaches = [];
        const jd = context.jdText !== undefined ? context.jdText : prompt;
        if (!trimmed(jd)) breaches.push('the job description is empty');
        return { breaches, warnings: [] };
    },
};

/**
 * Pull the body under a heading, up to the next ALL-CAPS heading or the end.
 * Best-effort: used only when a caller did not hand the value in directly, which is
 * the honest source.
 */
function extractSection(prompt, heading) {
    const at = prompt.indexOf(heading);
    if (at === -1) return '';
    const after = prompt.slice(at + heading.length).replace(/^[\s:]+/, '');
    const next = after.search(/\n[A-Z][A-Z _-]{4,}[:\n]/);
    return next === -1 ? after : after.slice(0, next);
}

/**
 * Assert a built prompt against its contract.
 *
 * @param {object}  input
 * @param {string}  input.callType
 * @param {string}  input.system
 * @param {string}  input.prompt
 * @param {object}  [input.context]      rubric, decidedInCode, jdText, …
 * @param {number}  [input.tokenBudget]
 * @returns {string[]} non-fatal warnings
 * @throws {PromptContractError} listing EVERY breach found
 */
function assertPromptContract({
    callType, system, prompt, context = {}, tokenBudget = DEFAULT_TOKEN_BUDGET, unfilled: unfilledOverride,
}) {
    const breaches = [];
    const body = str(prompt);
    const sys = str(system);

    // ── Universal invariants ────────────────────────────────────────────────
    // These hold for every call type: an
    // unfilled placeholder ships the literal text "{{JD_TEXT}}" to the model; an
    // empty body asks it to answer about nothing; a collapsed system prompt loses
    // the output contract; an oversized prompt is billed before it is rejected.

    //
    // `unfilledOverride` is what forgePrompt passes: the
    // placeholders the TEMPLATE still contains once every supplied value is blanked. Scanning the whole
    // rendered text instead would let candidate-controlled text stop scoring: a resume line
    // "Phone: {{PHONE}}" (an unfilled mail-merge resume template), or a JD saying "Join {{COMPANY}}",
    // would make the contract throw. A caller with only a rendered body (no template to ask) keeps
    // the body scan.
    const unfilled = Array.isArray(unfilledOverride)
        ? unfilledOverride
        : [...new Set((body.match(/\{\{[A-Z0-9_]+\}\}/g) || []))];
    if (unfilled.length > 0) {
        breaches.push(`unfilled placeholder(s) reached the prompt body: ${unfilled.join(', ')}`);
    }

    if (!trimmed(body)) {
        breaches.push('the prompt body is empty');
    }

    if (trimmed(sys).length < MIN_SYSTEM_CHARS) {
        breaches.push(
            `the system prompt is ${trimmed(sys).length} characters (minimum ${MIN_SYSTEM_CHARS}) — `
            + 'a system prompt this short has lost its output contract'
        );
    }

    const estimated = estimateTokens(sys) + estimateTokens(body);
    if (estimated > tokenBudget) {
        breaches.push(
            `the prompt is an estimated ${estimated.toLocaleString()} tokens against a budget of `
            + `${tokenBudget.toLocaleString()} — too large; an interpolated value is unbounded`
        );
    }

    // ── Per-call-type contract ──────────────────────────────────────────────
    // Skipped when the universal checks already found the body malformed: a contract
    // reading a body full of unfilled placeholders reports noise on top of the real
    // fault. A short SYSTEM prompt does not suppress it — that is a separate defect
    // and the body may still be worth checking.
    const warnings = [];
    const contract = CONTRACTS[callType];
    if (contract && unfilled.length === 0 && trimmed(body)) {
        const result = contract(body, sys, context) || {};
        breaches.push(...(result.breaches || []));
        warnings.push(...(result.warnings || []));
    }

    if (breaches.length > 0) throw new PromptContractError(callType, breaches);
    return warnings;
}

/**
 * Build a prompt from its module, assert its contract, and return it with a
 * snapshot of exactly what would go over the wire.
 *
 * The snapshot is the answer to "show me the prompt that produced this result".
 * It is the verbatim string plus a short content hash, so two runs can be compared
 * and a stored result can be explained months later.
 *
 * @param {object} promptModule  { callType, system, build(vars) }
 * @param {object} vars          template variables
 * @param {object} [options]     { rubric, decidedInCode, tokenBudget, … } — context
 *                               for the call type's contract
 */
function forgePrompt(promptModule, vars = {}, options = {}) {
    const { callType, system } = promptModule;
    const { tokenBudget = DEFAULT_TOKEN_BUDGET, ...context } = options;

    let prompt;
    try {
        prompt = promptModule.build(vars);
    } catch (err) {
        // render() throws on a missing placeholder. That is a contract breach like
        // any other and belongs in the same report, not as a bare Error from a
        // different layer.
        throw new PromptContractError(callType, [`could not be assembled: ${err.message}`]);
    }

    // Values the caller passed in are the honest source for a section's content —
    // more reliable than re-reading it back out of the rendered text.
    const enriched = {
        ...context,
        ...(vars.FINAL_EVALUATION_PROMPT !== undefined
            ? { finalEvaluationPrompt: vars.FINAL_EVALUATION_PROMPT } : {}),
        ...(vars.CALL_1_JSON_OUTPUT !== undefined
            ? { jdAnalysisJson: vars.CALL_1_JSON_OUTPUT } : {}),
        ...(vars.JD_TEXT !== undefined ? { jdText: vars.JD_TEXT } : {}),
    };

    // Which placeholders are genuinely unfilled: those still in the template after every value the caller
    // supplied is substituted by an empty string. Data that merely LOOKS like a placeholder is not one.
    let unfilled;
    try {
        const blanks = Object.fromEntries(Object.keys(vars).map((name) => [name, '']));
        unfilled = [...new Set((promptModule.build(blanks).match(/\{\{[A-Z0-9_]+\}\}/g) || []))];
    } catch {
        unfilled = undefined; // could not tell: fall back to the body scan
    }

    const warnings = assertPromptContract({ callType, system, prompt, context: enriched, tokenBudget, unfilled });

    return {
        callType,
        system,
        prompt,
        warnings,
        snapshot: {
            callType,
            // Non-fatal contract findings, recorded rather than discarded: a prompt
            // that scored a candidate while missing a section is exactly the kind of
            // degradation that is invisible afterwards unless it was written down.
            warnings,
            // Short, because it is for comparing two runs at a glance, not for
            // integrity. Full SHA-256 truncated to 16 hex characters.
            hash: crypto.createHash('sha256').update(`${system}\0${prompt}`).digest('hex').slice(0, 16),
            system,
            prompt,
            estimatedTokens: estimateTokens(system) + estimateTokens(prompt),
        },
    };
}

module.exports = {
    forgePrompt,
    assertPromptContract,
    PromptContractError,
    estimateTokens,
    CONTRACTS,
    DEFAULT_TOKEN_BUDGET,
};
