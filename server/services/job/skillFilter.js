/**
 * Keeps a JD's extracted skill list to things that are actually skills.
 *
 * The prompt asks the model for named skills, but a prompt is only a request: models
 * still return "type hints", "unit economics", "latency optimization" or "insurance
 * domain". This filter is the guarantee that what reaches the recruiter is a list of
 * named things, whatever the model returns.
 *
 * The bias is deliberately toward dropping. A missing skill is a chip the recruiter
 * types back in five seconds; a junk skill is one they must notice in a long list and
 * delete, which nobody does, so it gets published.
 */

'use strict';

/** A skill is a short noun phrase. Four words is already generous ("AWS Elastic Kubernetes Service"). */
const MAX_WORDS = 4;

/** Anything that makes a phrase a clause rather than a name. */
const CLAUSE_MARKERS = /[,;:!?()[\]{}]|\.$|\band\b|\bor\b|\bwith\b|\bfor\b|\bthat\b|\bwhich\b|\busing\b|\bincluding\b/i;

/** A phrase built on a verb is a duty, not a skill. */
const DUTY_VERBS = new Set([
  'own', 'owning', 'owned', 'manage', 'managing', 'lead', 'leading', 'build', 'building',
  'built', 'ship', 'shipping', 'deliver', 'delivering', 'drive', 'driving', 'mentor',
  'mentoring', 'collaborate', 'collaborating', 'ensure', 'ensuring', 'maintain',
  'maintaining', 'support', 'supporting', 'work', 'working', 'develop', 'developing',
  'create', 'creating', 'improve', 'improving', 'optimize', 'optimizing', 'optimise',
  'optimising', 'partner', 'partnering', 'coordinate', 'coordinating', 'contribute',
  'contributing', 'handle', 'handling', 'perform', 'performing', 'execute', 'executing',
]);

/**
 * Head-noun suffixes that name an ACTIVITY or an ABSTRACTION rather than a thing:
 * "latency optimization", "model evaluation", "structured output validation".
 */
// -ance/-ence are deliberately absent: they catch almost no real activity nouns and
// they destroy legitimate domain names ("insurance", "finance").
const ACTIVITY_SUFFIXES = [/ization$/i, /isation$/i, /ation$/i, /ment$/i];

/**
 * Real technologies whose names happen to look like activities. Without this,
 * structural rules would throw away Spring and Boot.
 */
const NAMED_EXCEPTIONS = new Set([
  'spring', 'spring boot', 'boot', 'testing library', 'reasoning', 'segment',
  'elasticsearch', 'documentation', 'automation anywhere', 'orchestration',
  // Hyphenated single-word form (no space, so words.length is 1 either way).
  'fine-tuning',
]);

/**
 * Named business capabilities that the shape rules would throw away.
 *
 * The structural rules judge a phrase by its head word: anything ending -ing is
 * an activity, anything ending -ment is an abstraction. That is right for
 * "chunking" and for "stakeholder management", and wrong for the names of
 * enterprise software modules, which are overwhelmingly built from exactly those
 * endings: Credit Management, Order Management, Business Process Mapping. Job
 * descriptions state these as hiring requirements.
 *
 * Listed rather than allowed by suffix, and multi-word only, so "management" on
 * its own stays meaningless and the soft skills in NOT_SKILLS keep losing.
 */
const DOMAIN_CAPABILITIES = new Set([
  'workflow management', 'business process management', 'business process mapping',
  'process mapping', 'process automation', 'workflow automation',
  'credit management', 'order management', 'cash management', 'risk management',
  'revenue management', 'treasury management', 'dispute management',
  'collections management', 'deductions management', 'change management',
  'incident management', 'release management', 'vendor management',
  'inventory management', 'invoice processing', 'payment processing',
  'account reconciliation', 'financial reporting', 'demand planning',
  'requirements gathering', 'product management', 'project management',
  'data modeling', 'data modelling', 'business process reengineering',
  // Analytics capabilities ("data visualization") lose to /ization$/ and /ing$/ the same way.
  'data visualization', 'data visualisation', 'data analysis', 'data analytics',
  'business intelligence', 'financial modeling', 'financial modelling',
  'forecasting', 'reporting', 'dashboarding',
]);

/**
 * Named AI/ML disciplines and technologies that the shape rules would throw
 * away, on the same terms as DOMAIN_CAPABILITIES above. It is a separate set per
 * domain so it is obvious which kind of JD each list covers.
 *
 * Deep Learning, Natural Language Processing, Prompt Engineering and Model Serving
 * would be dropped as gerunds; Retrieval-Augmented Generation, Model Deployment,
 * Model Evaluation and Enterprise Integration as activity nouns.
 *
 * Known limit: a hand-kept allowlist only covers the domains someone has added to it.
 * Deriving the vocabulary from each JD would remove that limit.
 */
const GENAI_CAPABILITIES = new Set([
  'machine learning', 'deep learning', 'natural language processing',
  'prompt engineering', 'model serving', 'model deployment', 'model evaluation',
  'model training', 'enterprise integration', 'retrieval augmented generation',
  'retrieval-augmented generation',
]);

/** Phrases that pass every structural rule and are still not skills. */
const NOT_SKILLS = new Set([
  'type hints', 'type hinting', 'unit tests', 'unit testing', 'async', 'asynchronous',
  'unit economics', 'best practices', 'problem solving', 'communication',
  'communication skills', 'teamwork', 'leadership', 'ownership', 'attention to detail',
  'fallback behaviour', 'fallback behavior', 'code quality', 'clean code',
  'production', 'scale', 'scalability', 'reliability', 'performance', 'security',
  'agile', 'scrum', 'stakeholder management', 'time management', 'hybrid search',
  // "chunking" and "re-ranking" are not listed here: the structural gerund rule
  // already catches them, and duplicating a rule in a blocklist hides which
  // rule is doing the work. "prompt engineering" is not listed either: it is a
  // named skill people put on a resume, so it belongs to GENAI_CAPABILITIES above.
]);

/** Qualifiers a JD hangs off a real noun: "insurance domain" is the insurance domain. */
const TRAILING_NOISE = /\s+(domain|domains|experience|exposure|knowledge|skills?|expertise|ecosystem|stack)$/i;

const normaliseWhitespace = (value) => String(value || '').replace(/\s+/g, ' ').trim();

/** Comparison key: case- and punctuation-insensitive, so "Node.js" and "node js" are one skill. */
const dedupeKey = (skill) => skill.toLowerCase().replace(/[^a-z0-9+#]/g, '');

/**
 * @returns {{ok: true, value: string} | {ok: false, reason: string}}
 */
function inspectSkill(raw) {
  let text = normaliseWhitespace(raw);
  if (!text) return { ok: false, reason: 'empty' };

  // Strip list bullets and trailing qualifiers before judging the phrase.
  text = text.replace(/^[-•*•]\s*/, '').trim();
  const withoutQualifier = text.replace(TRAILING_NOISE, '').trim();
  // "insurance domain" is the JD naming a domain — the word it hangs the qualifier
  // off IS the skill, so the shape rules below (which would reject "banking" as a
  // gerund and "insurance" as an abstraction) must not be applied to it.
  const wasQualified = withoutQualifier !== text;
  text = withoutQualifier;
  if (!text) return { ok: false, reason: 'empty' };

  const lower = text.toLowerCase();
  if (NAMED_EXCEPTIONS.has(lower)) return { ok: true, value: text };
  // Checked before the blocklist so the two never disagree, and before the shape
  // rules that would reject these on their ending alone.
  if (DOMAIN_CAPABILITIES.has(lower)) return { ok: true, value: text };
  if (GENAI_CAPABILITIES.has(lower)) return { ok: true, value: text };
  if (NOT_SKILLS.has(lower)) return { ok: false, reason: 'not-a-skill' };

  if (CLAUSE_MARKERS.test(text)) return { ok: false, reason: 'clause' };

  const words = text.split(' ');
  if (words.length > MAX_WORDS) return { ok: false, reason: 'too-long' };

  // A phrase is capped in length, so any duty verb anywhere makes it a duty.
  for (const word of words) {
    if (DUTY_VERBS.has(word.toLowerCase().replace(/[^a-z]/g, ''))) {
      return { ok: false, reason: 'duty-verb' };
    }
  }

  if (wasQualified) return { ok: true, value: text };

  const head = words[words.length - 1].toLowerCase();
  // A single word ending in -ing is an activity ("chunking"); in a multi-word phrase
  // the head noun carries the meaning.
  //
  // The check below judges `head` (the phrase's last word) at any length, so it
  // rejects "latency optimization" (a duty phrase) and would equally reject "Machine
  // Learning" or "Model Deployment" (named technologies). Nothing in the shape of the
  // phrase tells them apart, and loosening the check for multi-word phrases lets
  // "latency optimization" back in. Named terms are therefore allowed earlier in this
  // function, through DOMAIN_CAPABILITIES and GENAI_CAPABILITIES.
  if (/ing$/.test(head) && !NAMED_EXCEPTIONS.has(head)) {
    return { ok: false, reason: 'gerund' };
  }
  if (ACTIVITY_SUFFIXES.some((suffix) => suffix.test(head)) && !NAMED_EXCEPTIONS.has(head)) {
    return { ok: false, reason: 'activity-noun' };
  }

  return { ok: true, value: text };
}

// A JD naming its own acronym: "Retrieval-Augmented Generation (RAG)",
// "Natural Language Processing (NLP)". CLAUSE_MARKERS would reject this outright for
// its parentheses, although it is how descriptions commonly write NLP, LLMs, RAG and
// AWS. This splits it into two independent candidates, each judged on its own merits
// by inspectSkill. Restricted to short, all-caps content (optionally a trailing
// plural s: "LLMs", "APIs") so a genuine explanatory aside such as "reporting tools
// (Tableau, Looker)" is not torn apart.
const ACRONYM_IN_PARENS = /^(.+?)\s*\(([A-Z]{2,6}s?)\)$/;

function expandParentheticalAcronym(raw) {
  const text = normaliseWhitespace(raw);
  const match = text.match(ACRONYM_IN_PARENS);
  return match ? [match[1].trim(), match[2]] : [raw];
}

/**
 * @param {unknown} list
 * @param {object} [options]
 * @param {number} [options.cap] Hard ceiling. Order is preserved and the tail is cut:
 *   extraction models emit the description's own ordering, which puts the headline
 *   technologies first, so the tail is where the padding lives.
 * @param {Set<string>} [options.exclude] Dedupe keys already claimed by another list.
 * @returns {{skills: string[], dropped: Array<{value: string, reason: string}>}}
 */
function cleanSkills(list, { cap = 20, exclude = new Set() } = {}) {
  const skills = [];
  const dropped = [];
  const seen = new Set(exclude);

  for (const entry of Array.isArray(list) ? list : []) {
    for (const candidate of expandParentheticalAcronym(entry)) {
      const verdict = inspectSkill(candidate);
      if (!verdict.ok) {
        const shown = normaliseWhitespace(candidate);
        if (shown) dropped.push({ value: shown, reason: verdict.reason });
        continue;
      }
      const key = dedupeKey(verdict.value);
      if (!key || seen.has(key)) {
        dropped.push({ value: verdict.value, reason: 'duplicate' });
        continue;
      }
      seen.add(key);
      if (skills.length >= cap) {
        dropped.push({ value: verdict.value, reason: 'over-cap' });
        continue;
      }
      skills.push(verdict.value);
    }
  }

  return { skills, dropped };
}

module.exports = { cleanSkills, inspectSkill, dedupeKey };
