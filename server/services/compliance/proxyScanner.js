/**
 * Protected-attribute proxy scanning.
 *
 * Scans compiled rubric text for criteria that act as proxies for protected
 * characteristics. It WARNS and asks for acknowledgment; the one shape that is
 * blocked is a hard filter on a high-severity proxy (see the end of this file).
 * Blocking more would be the wrong call: some of these are lawful and job-related
 * in context, and a tool that silently refuses teaches recruiters to route around it.
 *
 * Institution tier deserves special mention. In Indian hiring, university tier is
 * a documented proxy for caste and class, so a hard filter on it is textbook
 * adverse impact — which is exactly why it is flagged loudest here even though it
 * feels like an ordinary quality bar to whoever wrote it.
 *
 * Engineering guidance, not legal advice.
 */

const PROXY_PATTERNS = [
  {
    category: 'institution_tier',
    severity: 'high',
    // The bare tier number is the gate; an institution noun is not required.
    // Requiring one would miss the canonical hard filters that name no institution
    // at all ("Tier-1 graduates only", "Tier 1 campus hires only"), as well as
    // variants such as "tier 1 or tier 2 colleges" and "Tier-1/Tier-2 engineering
    // college". Instead, only the non-institution nouns that legitimately follow a
    // tier number in ordinary business text are excluded (cities, towns, markets,
    // locations, support, customers, clients, accounts), including a compound tier
    // range before that noun ("tier 2 and tier 3 cities").
    pattern:
      /\b(tier[\s-]?[123]\b(?!(?:\s*(?:\/|,|or|and|-)\s*tier[\s-]?[123])*\s+(?:cit(?:y|ies)|towns?|markets?|locations?|support|customers?|clients?|accounts?)\b)|iit|nit|iiit|bits\b|ivy league|top[\s-]?\d+\s+(?:college|university|institute)|premier institute|reputed (?:college|university|institute))\b/i,
    message:
      'This rule gates on institution tier. In Indian hiring that is a documented proxy for caste and class, and using it as a hard filter is a classic adverse-impact risk. Prefer evidence of the work itself.',
  },
  {
    category: 'age',
    severity: 'high',
    pattern: /\b(age\s*(?:under|below|over|above|between)|younger than|older than|under \d{2} years old|born (?:after|before)|fresh graduate only|max(?:imum)? age)\b/i,
    message: 'This rule gates on age. Use years of relevant experience instead — that is what the role actually needs.',
  },
  {
    category: 'gender',
    severity: 'high',
    pattern: /\b(male|female|men only|women only|he\/him only|she\/her only|gender)\b/i,
    message: 'This rule references gender. Unless this is a lawful, documented diversity programme, remove it.',
  },
  {
    category: 'caste_religion',
    severity: 'high',
    pattern: /\b(caste|religion|hindu|muslim|christian|sikh|brahmin|community background|scheduled (?:caste|tribe))\b/i,
    message: 'This rule references caste or religion. That is a protected characteristic and must not gate a hiring decision.',
  },
  {
    category: 'marital_family',
    severity: 'high',
    pattern: /\b(married|unmarried|marital status|pregnan|children|family plans|maternity)\b/i,
    message: 'This rule references marital or family status, which must not affect a hiring decision.',
  },
  {
    category: 'disability',
    severity: 'high',
    pattern: /\b(disability|disabled|able[\s-]?bodied|physically fit|no health (?:issues|conditions)|medical condition)\b/i,
    message: 'This rule references disability or health. Gate on the essential functions of the job instead.',
  },
  {
    category: 'nationality',
    severity: 'medium',
    pattern: /\b(nationality|citizen(?:ship)? of|native (?:speaker|born)|mother tongue|\bindian (?:only|nationals)|passport holder)\b/i,
    message:
      'This rule references nationality or native-speaker status. Where work authorisation genuinely matters, state that specifically; "native speaker" is a proxy for national origin.',
  },
  {
    category: 'career_gap',
    severity: 'medium',
    pattern: /\b(no (?:career |employment )?gaps?|continuous employment|unexplained gap|gap in (?:career|employment)|without (?:any )?breaks?)\b/i,
    message:
      'This rule penalises career gaps. Gaps correlate strongly with caregiving, illness and parental leave, so this disproportionately affects women and disabled candidates. Probe the gap in interview rather than filtering on it.',
  },
  {
    category: 'appearance',
    severity: 'medium',
    pattern: /\b(presentable|well[\s-]?groomed|good looking|attractive|physical appearance)\b/i,
    message: 'This rule references appearance, which is not job-related and carries obvious bias risk.',
  },
  {
    category: 'employer_prestige',
    severity: 'high',
    // Consultancy, staff augmentation, outsourcing and body-shop wording is the same gate in other words ("all backend work at
    // consultancies"). Where someone worked, not what they did.
    pattern: /\b(product (?:company|companies|based)|not (?:from )?(?:a )?(?:it )?services? (?:company|companies|firm)|consulting\/services firms|faang|maang|big[\s-]?tech|top[\s-]?tier (?:company|companies|firm)|tier[\s-]?1 compan|reputed compan|consultanc(?:y|ies)|staff[\s-]augmentation|outsourcing (?:firm|compan)|body[\s-]?shop)/i,
    message: 'This rule gates on where someone worked rather than what they did. In India it excludes most of the services-company talent pool. Judge the work described instead.',
  },
];

// The employer_prestige pattern is deliberately loose because a rule author
// phrases the same gate many ways. Run against a JD (not a compiled rule), that
// looseness catches the employer describing ITSELF ("we are a 60-person product
// company building ..."), not a gate on the candidate's past employer, and
// publishing the JD would fail with a 409. This exemption is scoped to
// scanTextForProxies (JD text) only — scanRulesForProxies (a compiled rule,
// which never describes the employer) is unaffected.
const EMPLOYER_PRESTIGE_SELF_DESCRIPTION = /\b(?:we are|we're|our|is)\s+(?:a|an)\b[^.]{0,40}\b(?:product compan|consultanc|outsourcing (?:firm|compan)|staff[\s-]augmentation|body[\s-]?shop)/i;

// An equal-opportunity or non-discrimination line names the very words the
// scanner watches for ("gender", "caste", "disability", "marital status") in
// order to disclaim them, not gate on them. A benefits line ("maternity
// leave", "health cover for your children") describes what the employer
// offers, not who may apply. Flagging either would block a recruiter for their
// own EEO statement. Sentence-level exemption keeps a real violation elsewhere
// in the same JD catchable.
//
// These cues are unambiguous on their own — nothing that gates on a protected
// characteristic is ever phrased this way — so any sentence carrying one is
// exempt outright, unless it also carries a gate marker (see below).
const SAFE_EEO_CUE =
  /\b(equal[\s-]opportunity|does not discriminate|do not discriminate|non-?discriminat\w*|all qualified applicants|do(?:es)? not consider|welcomes? applicants|diversity|inclusion|reasonable accommodat\w*)\b/i;
// These cues are ambiguous: "regardless of experience" or "selection on the
// basis of merit" gate on something unprotected using the very same phrasing
// an EEO disclaimer uses ("regardless of gender"). Exempting the sentence on
// the phrase alone would let real gates through ("Male candidates only,
// regardless of experience."). So these only exempt when a protected-attribute
// word actually follows the cue — i.e. the cue is doing EEO-disclaimer work,
// not gating work.
// "on the basis of" is not in this list: "Selection will be on the basis of age
// and gender." is itself an explicit protected-attribute requirement. It only
// disclaims when negated; see NEGATED_ON_BASIS_OF below.
const AMBIGUOUS_EEO_CUE = /\b(regardless of|irrespective of|without regard to)\b/gi;
const PROTECTED_TERM_NEAR_CUE =
  /\b(gender|sex|caste|religion|race|colou?r|ethnicity|disab\w*|marital|pregnan\w*|nationality|age|orientation|creed)\b/i;
// Words such as "bonus" and "CTC" are deliberately not benefit cues: in Indian
// JDs they describe a preference ("a product-company background is a bonus") as
// often as an actual benefit, so they must not exempt a sentence that contains
// a real gate.
const BENEFITS_CUE =
  /\b(compensation|stipend|benefits?|paid time off|\bpto\b|leave policy|(?:maternity|paternity|parental) leave|health (?:cover|insurance)|medical insurance|insurance cover|gratuity|provident fund|\bpf\b|stock options?|esops?|joining incentive)\b/i;
// "on the basis of X" only disclaims X when it is negated ("we do not
// discriminate on the basis of gender", "no consideration on the basis of
// caste"). Un-negated, it is the gate itself.
const NEGATED_ON_BASIS_OF =
  /\b(?:not|no|never|doesn't|don't|does not|do not)\b(?:\s+\S+){0,6}?\s+on the basis of\b/i;
// A gate marker means the sentence is imposing a requirement, not merely
// disclaiming one, so the sentence-wide exemption is skipped entirely.
// Otherwise any cue word in the same sentence would hide an unrelated real gate
// ("Male candidates only, regardless of age.", "Requirements: IIT graduates
// only, age below 30, compensation up to 20 LPA"), and listing every
// coincidental cue word is not possible.
const GATE_MARKER = /\b(only|preferred|must|required|should be|below|above|under \d)\b/i;

function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// A section heading ("EQUAL OPPORTUNITY", "MUST HAVE") in a JD is a line with
// no lowercase letters at all — real prose never is. Grouping lines under
// their heading, split at the next heading or blank line, lets an EEO
// heading exempt every line under it even when the disclaiming sentence sits
// on its own line below the heading.
function isHeadingLine(line) {
  return /[A-Za-z]/.test(line) && line.length <= 80 && !/[a-z]/.test(line);
}

const EEO_HEADING =
  /^(equal (?:employment )?opportunity|eeo\b|non-?discrimination|diversity(?:,?\s*equity)?(?:\s*(?:and|&)\s*inclusion)?|inclusion\s*(?:and|&)\s*diversity)\b/i;

function splitBlocks(text) {
  const blocks = [];
  let current = [];
  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    if (isHeadingLine(trimmed) && current.length) flush();
    current.push(rawLine);
  }
  flush();
  return blocks;
}

function blockHasEeoHeading(block) {
  return block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((line) => isHeadingLine(line) && EEO_HEADING.test(line));
}

function isExemptSentence(sentence) {
  // A gate marker means this sentence is imposing a requirement, not
  // disclaiming one — never exempt it, no matter which cue word also
  // appears.
  if (GATE_MARKER.test(sentence)) return false;
  if (NEGATED_ON_BASIS_OF.test(sentence)) return true;
  if (SAFE_EEO_CUE.test(sentence)) return true;
  if (BENEFITS_CUE.test(sentence)) return true;
  AMBIGUOUS_EEO_CUE.lastIndex = 0;
  let match;
  while ((match = AMBIGUOUS_EEO_CUE.exec(sentence))) {
    const tail = sentence.slice(match.index + match[0].length, match.index + match[0].length + 80);
    if (PROTECTED_TERM_NEAR_CUE.test(tail)) return true;
  }
  return false;
}

function textOfRule(rule) {
  if (!rule) return '';
  return [rule.description, rule.check, rule.signal, rule.fieldTarget, rule.field_target]
    .filter((v) => typeof v === 'string')
    .join(' ');
}

/**
 * Scans free text (a job description, not compiled rules) for the same proxy
 * patterns. Used to flag a JD itself before a rubric is ever compiled from it —
 * a discriminatory line in the JD is a problem whether or not the compiler
 * turned it into a rule.
 *
 * @param {string} text
 * @returns {Array} findings — {category, severity, phrase, message}
 */
function scanTextForProxies(text) {
  const sentences = splitBlocks(text)
    .filter((block) => !blockHasEeoHeading(block))
    .flatMap((block) => splitSentences(block))
    .filter((sentence) => !isExemptSentence(sentence));

  const out = [];
  for (const p of PROXY_PATTERNS) {
    for (const sentence of sentences) {
      // employer_prestige, scanned from JD text only, must not fire on the
      // employer describing itself. scanRulesForProxies uses this same
      // PROXY_PATTERNS entry unchanged — a compiled rule never describes the
      // employer, only what it wants from the candidate.
      if (p.category === 'employer_prestige' && EMPLOYER_PRESTIGE_SELF_DESCRIPTION.test(sentence)) {
        continue;
      }
      const m = sentence.match(p.pattern);
      if (m) {
        out.push({ category: p.category, severity: p.severity, phrase: m[0], message: p.message });
        break;
      }
    }
  }
  return out;
}

/**
 * @param {Array} rules  compiled rules (or raw rubric checks)
 * @returns {Array} findings — advisory only, each naming the rule it came from
 */
function scanRulesForProxies(rules) {
  const findings = [];
  if (!Array.isArray(rules)) return findings;

  for (const rule of rules) {
    const text = textOfRule(rule);
    if (!text.trim()) continue;

    for (const probe of PROXY_PATTERNS) {
      const match = text.match(probe.pattern);
      if (!match) continue;

      findings.push({
        ruleId: rule.ruleId || rule.rule_id || null,
        category: probe.category,
        severity: probe.severity,
        matchedText: match[0],
        message: probe.message,
        // A hard filter on a proxy is materially worse than a soft preference:
        // it rejects outright rather than merely deprioritising.
        isHardFilter: Boolean(rule.hardFilter ?? rule.hard_filter),
      });
    }
  }

  return findings;
}

/**
 * Freezing with unacknowledged high-severity proxies is allowed but recorded.
 * The point is an informed human decision with a name attached, not a block.
 */
function requiresAcknowledgment(findings) {
  return findings.some((f) => f.severity === 'high');
}

/**
 * The one shape that IS blocked: a HARD FILTER on a high-severity proxy. A soft
 * preference on institution tier deprioritises and can be lawful in context; a
 * hard filter on it rejects outright, which is the textbook adverse-impact case
 * the header describes.
 * Everything else stays warn-and-acknowledge, for the reason given at the top.
 *
 * PROXY_BLOCK_HARD_FILTERS=false turns this back into an acknowledgment — a
 * deployment decision visible in the environment, not a code change.
 */
const blocksFreeze = () => process.env.PROXY_BLOCK_HARD_FILTERS !== 'false';

function blockingFindings(findings) {
  if (!blocksFreeze()) return [];
  return (Array.isArray(findings) ? findings : [])
    .filter((f) => f && f.severity === 'high' && f.isHardFilter);
}

module.exports = { scanRulesForProxies, scanTextForProxies, requiresAcknowledgment, blockingFindings, PROXY_PATTERNS };
