/**
 * Reading stances for the independent rubric compiles.
 *
 * WHY THREE PROMPTS AND NOT THREE COPIES
 *
 * Three calls with a byte-identical prompt reduce sampling variance, which is real
 * (see rubricConsensus's header: 14/15/16 rules, hard filters swinging between 2 and 5,
 * 41% rule-text overlap), but they cannot reduce prompt-induced bias. A requirement the
 * phrasing systematically hides is hidden in all three draws, and consensus then
 * certifies the shared blind spot as agreement.
 *
 * With a different stance per call, at the same cost and latency, quorum means "two
 * different readers agreed" rather than "the same reader answered twice".
 *
 * WHAT A LENS MAY AND MAY NOT DO
 *
 * A lens changes how the description is read. It never changes the output contract,
 * the JSON shape, or the rules governing reject_if_missing: those live in
 * prompts/rubricBuild.js and are what make the three outputs reconcilable at all. A
 * lens that relaxed the hard-filter default would produce a rubric that cannot be
 * compared with the other two.
 *
 * The three are chosen to fail in different directions, because that is the only
 * arrangement in which disagreement carries information:
 *
 *   LITERALIST     under-reads. Misses a real requirement stated obliquely.
 *   EQUIVALENCE    over-reads. Admits a near-miss as a match.
 *   RISK           reads past the text. Invents a requirement the role implies but
 *                  the description never asked for.
 *
 * A rule all three produce is one that survives being under-read, over-read and
 * second-guessed. A rule only the risk lens produced is exactly the kind of
 * plausible invention quorum exists to drop.
 */

'use strict';

const LENSES = Object.freeze([
    Object.freeze({
        key: 'literalist',
        label: 'Strict literalist',
        text: [
            'READING STANCE FOR THIS COMPILE — STRICT LITERALIST.',
            'Compile a rule only where the description states the requirement, in its title or its text. Do not add a requirement from',
            'the seniority band, the industry or what roles like this usually need. Where the description is vague, write the narrower rule.',
        ].join('\n'),
    }),
    Object.freeze({
        key: 'equivalence',
        label: 'Equivalence-aware',
        text: [
            'READING STANCE FOR THIS COMPILE — EQUIVALENCE-AWARE.',
            'Resumes name the same capability in different words. Write each check so it recognises the capability, not one vendor\'s',
            'phrase: name the common equivalents in the check itself (in any_of where the description accepts alternatives).',
            'Do not weaken a requirement: widen only the words a candidate might have used to show it.',
        ].join('\n'),
    }),
    Object.freeze({
        key: 'risk',
        label: 'Risk-first',
        text: [
            'READING STANCE FOR THIS COMPILE — RISK-FIRST.',
            'Read the description for what would make this hire fail at six months. Compile the rules that separate someone who succeeds',
            'in this role from someone who only looks qualified, and weight those above rules that merely describe a background.',
            'Every rule still comes from a line of THIS description; a risk you cannot point at a line for is not a rule.',
        ].join('\n'),
    }),
]);

/**
 * The lens for compile `index`, cycling when more compiles are requested than there
 * are lenses. Cycling rather than repeating the last one keeps the stances evenly
 * represented at any count: at five compiles that is 2 literalist, 2 equivalence,
 * 1 risk, not 1/1/3.
 */
const lensFor = (index) => LENSES[((Number(index) || 0) % LENSES.length + LENSES.length) % LENSES.length];

// The one line that follows a stance. It keeps the model on the contract after reading text about HOW to read, and it is the
// only per-build difference besides the stance itself.
const LENS_CLOSING = 'Return the JSON object only, in the OUTPUT format above.';

/**
 * Append a reading stance to a built prompt: prompt, blank line, stance, blank line, closing line.
 *
 * Appended rather than woven in, for the same reason promptAdapters appends its output discipline: the tuned prompt
 * survives byte-identical as a prefix, so a change to the lenses can never silently alter the instruction they qualify,
 * and the three builds of one job share every byte up to the stance (DeepSeek's prefix cache serves them).
 *
 * The must-cover skills and the interview-probe ask are the same for every lens, so they live in the build prompt itself
 * (REQUIRED SKILLS in the job block, the probe rules in the static head; prompts/rubricBuild.js), not here. The options
 * below are accepted and ignored so an older caller does not break.
 */
const applyLens = (prompt, lens, _ignored = {}) => (lens && lens.text ? `${prompt}\n\n${lens.text}\n\n${LENS_CLOSING}` : prompt);

module.exports = { LENSES, lensFor, applyLens, LENS_CLOSING };
