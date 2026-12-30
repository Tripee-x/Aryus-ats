/**
 * Per-model prompt adaptation.
 *
 * WHY THIS FILE EXISTS RATHER THAN AN EDIT TO THE PROMPTS
 *
 * The recruiter reasoning in prompts/ is tuned against real screening failures and is
 * not to be reworded to suit whichever model is cheapest.
 *
 * But a prompt has two parts, and only one of them is tuned. There is the DOMAIN
 * instruction (what a baseline signal is, what proxy thinking means, how to weigh
 * ownership against trajectory) — that is the tuned part, and nothing here touches
 * it. And there is the OUTPUT DISCIPLINE (how long, what shape, no markdown, no
 * preamble) — that is not domain knowledge at all, it is a property of the model
 * you happen to be talking to, and it legitimately differs per provider.
 *
 * So this file appends output discipline. It never edits, reorders, or removes a
 * single word of the tuned text.
 *
 * WHAT WAS MEASURED
 *
 * Same JD_ANALYSIS prompt, same JD, structured JSON out:
 *
 *   kimi-k2.7-code-highspeed    1954-4543 output tokens
 *   deepseek-v4-pro             4555 output tokens
 *   deepseek-v4-flash           8725 output tokens
 *
 * DeepSeek is materially more verbose than Kimi on identical input, and flash is
 * the worst of the three. Two consequences:
 *
 *   COST.    Output is priced at 2x input on flash and 2x on pro. Output length is
 *            the cost driver in this pipeline, not input length.
 *   LATENCY. The flash call took ~68s because it generated ~8.7k tokens.
 *            Per-candidate calls run twice per resume (lens + score), so
 *            verbosity multiplies by the size of the batch.
 *
 * Verbosity can also cut an answer off mid-JSON when it exceeds the token budget.
 * The budget itself lives in providers.js.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 *
 * It does not ask for fewer signals, fewer rules, shorter evidence quotes, or less
 * analysis. Those are the output. Cutting them to save tokens would be buying cost
 * savings with screening quality, which is the exact trade the rest of this engine
 * refuses to make. It asks only for the packaging to be tight: no restating the
 * input, no commentary outside the schema, no keys nobody asked for.
 */

'use strict';

/**
 * Output-discipline suffix for DeepSeek V4 (both pro and flash).
 *
 * Each line targets a verbose habit observed in measured responses.
 */
const DEEPSEEK_OUTPUT_DISCIPLINE = `

OUTPUT DISCIPLINE — FORM ONLY. These never license less analysis, fewer signals, fewer rules, or weaker evidence: do the full job above, then package it tightly.
- Output the JSON object and nothing else: no markdown fences, preamble, closing remark or commentary.
- Emit exactly the schema's keys; add no explanation, reasoning, confidence, notes or metadata keys that were not asked for.
- Never restate, echo or summarise the input (a quote a schema field asks for is required, and is not echoing); never narrate your process (internal reasoning stays internal).
- Prose values are single, direct statements: no throat-clearing ("It is worth noting that", "Based on the provided"), no hedging chains, and nothing repeated from an earlier sentence or another field. Say each thing once, where it belongs.`;

/**
 * Output discipline is appended to the SYSTEM message, not the user message.
 *
 * The user message is where the tuned template and the caller's real data live,
 * and a rule appended after several thousand tokens of JD text competes with that
 * data for attention. Form rules belong with the other standing instructions.
 */
const ADAPTERS = {
    deepseek: (system) => `${system}${DEEPSEEK_OUTPUT_DISCIPLINE}`,
};

/**
 * Adapt a system prompt to the model that will actually receive it.
 *
 * Unknown provider -> returned unchanged. That is the important default: a new
 * provider gets the tuned prompt exactly as written, and adapting it is an
 * explicit, measured decision someone makes later, not something that happens by
 * accident because a lookup happened to miss.
 *
 * @param {string} system   the tuned system prompt, verbatim from prompts/
 * @param {string} provider provider key, e.g. 'deepseek' | 'kimi'
 * @returns {string}
 */
const adaptSystemPrompt = (system, provider) => {
    const base = typeof system === 'string' ? system : '';
    const adapter = ADAPTERS[String(provider || '').toLowerCase()];
    return adapter ? adapter(base) : base;
};

module.exports = { adaptSystemPrompt, DEEPSEEK_OUTPUT_DISCIPLINE };
