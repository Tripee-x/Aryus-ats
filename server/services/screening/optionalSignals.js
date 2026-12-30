/**
 * Requirements the job description itself marks OPTIONAL.
 *
 * WHY THIS IS NOT LEFT TO THE MODEL. Weight is assigned by how strongly a signal
 * separates a strong hire from a mediocre one, and an optional capability scores
 * extremely well on that test for the wrong reason: it is rare, so hardly anyone
 * has it. Rarity is exactly why an employer marked it optional, and the compiler
 * reads it as importance. In one measured compile a "Nice to have" item got the
 * third-heaviest weight in the role, and ten of eleven candidates lost the full
 * amount for lacking it.
 *
 * Asking the model to preserve the qualifier does not hold: in a very long system
 * prompt the instruction is crowded out. Reading a qualifier out of a sentence needs
 * a vocabulary, not a model. In code it cannot be crowded out, cannot fail on a
 * timeout, and cannot come back different next time.
 */

'use strict';

const { looseFold, ELLIPSIS, TRAILING_ELLIPSIS, LEADING_ELLIPSIS } = require('./jdQuote');

/** The phrases employers actually use to mark something optional. */
const OPTIONAL_MARKERS = [
  'nice to have', 'nice-to-have', 'good to have', 'good-to-have',
  'preferred', 'preferable', 'preferably', 'desirable', 'desired',
  'a plus', 'plus point', 'bonus', 'advantageous', 'would be great',
  'not mandatory', 'not required', 'optional',
];

/**
 * The phrases employers use to mark something MANDATORY — the same reading in the
 * other direction.
 *
 * "Requirements" as a section heading does not match: `required` is not a substring
 * of `requirements`. "Required skills:" as a heading DOES match and contributes
 * nothing, because the only word after the marker is a stopword and a fragment with
 * no significant tokens is discarded.
 *
 * 'must' alone is deliberately absent. It appears inside ordinary requirement prose
 * ("must be able to work with engineering") where it labels nothing, and
 * over-matching in THIS direction is the dangerous one — it would let an incidental
 * sentence gate every candidate.
 */
const REQUIRED_MARKERS = [
  'must have', 'must-have', 'must haves',
  'required skills', 'required:', 'requirements:',
  'mandatory', 'non-negotiable', 'non negotiable', 'essential:', 'essential skills',
  'minimum requirements', 'hard requirement',
  // Heading forms. These only ever match a line that is JUST the heading (see
  // markedFragments), so "required" here cannot mark an ordinary sentence that
  // happens to contain the word.
  'required', 'requirements', 'essential', 'must haves', 'minimum qualifications',
  // Softer, and by far the most common heading real descriptions use; many state
  // every requirement under it and have no "Required" section at all. Included
  // because the consequence of being marked is proportionate: at most scoreModel caps a
  // candidate who misses a stated requirement at Baseline, it does not reject
  // them. A "Nice to have" bullet sitting inside this section is still demoted
  // separately by demoteOptionalSignals, so the softer heading does not drag
  // optional items in with it.
  'what we\'re looking for', 'what we are looking for', 'what you\'ll need',
  'what you will need', 'who you are', 'qualifications',
];

// Headings that CLOSE a marked section. A "Required" heading marks the bullets
// beneath it; it stops marking as soon as the description moves on to something
// else. Every entry here is a heading, not a phrase — matched against a whole
// line, so an ordinary sentence containing one of these words is unaffected.
//
// The optional headings close a Required section when they stand alone as a
// heading line. Written as an inline label ("Nice to have: Kafka", "Bonus: OSS")
// they are one line of the list they sit in and close nothing: see closingLabelOf.
const OPTIONAL_HEADINGS = [
  'nice to have', 'nice to haves', 'nice-to-have', 'good to have', 'preferred',
  'preferred qualifications', 'bonus', 'bonus points', 'optional', 'desirable',
];
// Headings that END a section: the description has moved on to something that is
// neither a requirement nor an optional item.
const CLOSING_HEADINGS = [
  'what you\'ll do', 'what you will do', 'responsibilities', 'key responsibilities',
  'about the role', 'about us', 'about the team', 'the role', 'role overview',
  'what we offer', 'benefits', 'perks', 'compensation', 'salary', 'how to apply',
  'what we don\'t need', 'what we do not need', 'our stack', 'interview process',
  // Without these the section above is left open and everything after it (a "not a
  // fit" list, a team paragraph, a perks list) is read as optional or as required.
  'not a fit', 'not a good fit', 'who this is not for', 'what we are not looking for',
  'what we\'re not looking for', 'what you\'ll get', 'what you will get', 'why join us',
  'team and reporting', 'about the company', 'who we are', 'location', 'perks and benefits',
];
const SECTION_HEADINGS = [...OPTIONAL_HEADINGS, ...CLOSING_HEADINGS];

// Headings that SAY "required" in a longer form than the exact list above:
// "Required Skills And Experience", "WHAT WE ARE LOOKING FOR (REQUIRED)", "Required
// Skills & Qualifications". A description that states its requirements under one of
// these would otherwise have no required lines at all. Only a heading that opens on
// the word or closes on "(required)": "Nice to have" has no such long form to chase.
const REQUIRED_HEADING_FORMS = [
  /^(?:required|must[- ]have|mandatory|essential|minimum)\s+(?:skills?|qualifications?|experience|requirements?)(?:\s*(?:and|&|\/)\s*(?:skills?|qualifications?|experience|requirements?))*$/,
  /\(required\)$/,
];
// The same long forms in the OPTIONAL direction. Recognising "Required Skills And
// Experience" without "Preferred Skills And Experience" would make the second
// one's bullets part of the first one's section: an optional item read as required,
// the strict error. Nothing else is added here.
const OPTIONAL_HEADING_FORMS = [
  /^(?:preferred|nice[- ]to[- ]haves?|good[- ]to[- ]haves?|bonus|desirable|optional)\s+(?:skills?|qualifications?|experience|requirements?|points?)(?:\s*(?:and|&|\/)\s*(?:skills?|qualifications?|experience|requirements?))*$/,
  /\((?:preferred|optional|nice[- ]to[- ]have)\)$/,
];
// Curly apostrophes fold to a straight one, so "What Weʼre Looking For" is the
// heading "what we're looking for" and not an unknown line.
const foldApostrophes = (s) => String(s).replace(/[\u2018\u2019\u02bc]/g, "'");

// "X is a plus.", "X would be a bonus", "Kubernetes experience preferred." — the
// qualifier sits at the END of the clause and is said of all of it. The label
// reader below only looks at the start of a clause (for a good reason: a
// mid-sentence "preferably" qualifies a sub-clause, not the requirement), so this
// shape needs its own reader, or an "is a plus" item inside a Requirements list is
// read as a requirement. `not` directly before the qualifier ("mandatory, not
// optional") negates it and does not match.
const QUALIFIER = '(?:plus|bonus|added advantage|advantage|nice[- ]to[- ]have|good[- ]to[- ]have|preferred|desirable|advantageous|optional)';
// "X is a plus", "X would be an added advantage", "X is considered a bonus": the
// verb makes the whole clause its subject, list commas and all ("Lending,
// payments or fintech domain exposure is a plus.").
const TRAILING_WITH_VERB = new RegExp(
  `(?:^|[\\s,;(])(?:is|are|would be|will be|is considered|considered)\\s+(?:a\\s+|an\\s+)?(?:big\\s+|huge\\s+|strong\\s+|definite\\s+)?${QUALIFIER}\\s*[.!)]*\\s*$`, 'i');
// "Kubernetes experience preferred.", "Docker a plus." — no verb, so after a
// comma it is said of the last item only: "3+ years backend, Kubernetes
// preferred." keeps the requirement and makes Kubernetes optional.
const TRAILING_BARE = /(?:^|[\s,;(])(?:a plus|a bonus|preferred|desirable|optional|nice[- ]to[- ]have|good[- ]to[- ]have)\s*[.!)]*\s*$/i;

// A word that makes the text in front of it a statement of its own: "Java is
// required", "Strong SQL is mandatory", "You must know Go". A list of items
// ("Lending, payments or fintech domain exposure") has none.
const STATES = /\b(?:is|are|must|should|will|need|needs|required|mandatory|essential|non-negotiable)\b/gi;

// "Working knowledge of Go OR the willingness to learn and build services with it." The employer offers the learning as
// an alternative to the skill, so the skill is not asked for: the whole line is optional, exactly as "Go is a plus" would make
// it. NARROW on purpose, because a wider reader turns stated requirements into optional ones. All three must hold: the line has a
// real statement in front of an " or "; what follows the "or" is willingness / eagerness / readiness to learn (or "be willing /
// eager / ready to learn"); and nothing after that says anything else (no second statement, no "must", no semicolon).
// Not matched, by design: "willingness to learn" with no "or" in front of it (a soft skill the line asks for on top of what it
// requires: "Must know Go; willingness to learn Rust is a plus" states Go), "eager learner", "quick to learn".
const LEARN_ALTERNATIVE = /\bor\s+(?:(?:the|a|an)\s+)?(?:(?:willingness|eagerness|readiness)\s+to\s+learn|(?:be\s+|being\s+)?(?:willing|eager|ready)\s+to\s+learn)\b/i;
const learnAlternative = (text) => {
  const hit = LEARN_ALTERNATIVE.exec(text);
  if (!hit) return null;
  const after = text.slice(hit.index + hit[0].length);
  if (/;|[.!?]\s+\S|\b(?:must|required|mandatory|essential)\b/i.test(after)) return null;
  const head = text.slice(0, hit.index).replace(/[\s,;:(–—-]+$/, '').trim();
  // A statement in front, not a bare "or ...": and no earlier sentence in the same line, which the "or" would not be about.
  if (!/[a-z]/i.test(head) || /\bnot$/i.test(head) || /[.!?]\s+\S/.test(head)) return null;
  // Said of the LAST item of a list ("Python, SQL, Go or willingness to learn Go" frees Go, not Python), of the whole line otherwise.
  const separators = [',', ';', ' — ', ' – '];
  const cut = Math.max(...separators.map((sep) => head.lastIndexOf(sep)));
  if (cut === -1) return { clause: head, whole: true, source: text };
  const clause = head.slice(cut + 1).replace(/^[\s—–-]+/, '').trim();
  if (!clause) return { clause: head, whole: true, source: text };
  return { clause, whole: false, source: text.slice(text.indexOf(clause, cut + 1)) };
};

/**
 * The clause a trailing optional qualifier is said of, or null.
 * `whole` is false when it covers only the tail of the line, so the line as a
 * whole still states a requirement. `source` is the optional part of the line,
 * qualifier included, so a rule quoted from the stated part does not lie in it.
 */
const trailingOptional = (chunk) => {
  const text = String(chunk || '').replace(/^[\s•*\-–—•]+/, '').trim();
  const withVerb = text.match(TRAILING_WITH_VERB);
  const hit = withVerb || text.match(TRAILING_BARE);
  if (!hit) return learnAlternative(text);
  const head = text.slice(0, hit.index).replace(/[\s,;:(–—-]+$/, '').trim();
  if (!head || /\bnot$/i.test(head)) return null;
  const separators = [',', ';', ' — ', ' – '];
  let cut = -1;
  if (!withVerb) {
    // No verb: said of the last item only.
    cut = Math.max(...separators.map((sep) => head.lastIndexOf(sep)));
  } else {
    // With a verb the whole clause is its subject, list commas and all, unless
    // the text in front of a separator is a statement of its own: "Java is
    // required, Kotlin is a plus." states Java and makes only Kotlin optional.
    // Reading that as a whole would demote the stated Java requirement, the worse error.
    const statements = [...head.matchAll(STATES)];
    const last = statements[statements.length - 1];
    if (last) {
      const after = last.index + last[0].length;
      const next = separators.map((sep) => head.indexOf(sep, after)).filter((i) => i !== -1);
      if (next.length > 0) cut = Math.min(...next);
    }
  }
  if (cut === -1) return { clause: head, whole: true, source: text };
  const start = cut + 1;
  const clause = head.slice(start).replace(/^[\s—–-]+/, '').trim();
  if (!clause) return { clause: head, whole: true, source: text };
  return { clause, whole: false, source: text.slice(text.indexOf(clause, start)) };
};

/**
 * Is this whole phrase an "X or the willingness to learn X" line? A rule in an older frozen rubric may carry such a line as its
 * `required_by_description.phrase`: scoreModel asks this on scale_version 3 so the learning alternative is not read
 * back as a stated requirement. Whole lines only: a list whose last item is the alternative says nothing about the others.
 */
const isLearnAlternativeLine = (phrase) => {
  const hit = learnAlternative(String(phrase || '').replace(/^[\s•*\-–—•]+/, '').trim());
  return Boolean(hit && hit.whole);
};

/** A line (bullet stripped) is optional when it opens or ends on an optional marker. */
const isOptionalLine = (line) => {
  const lower = String(line || '').toLowerCase().replace(/^[\s•*\-–—•]+/, '').trim();
  if (!lower) return false;
  if (OPTIONAL_MARKERS.some((m) => lower.startsWith(m))) return true;
  const trailing = trailingOptional(line);
  return Boolean(trailing && trailing.whole);
};

// A line that is WRITTEN as a heading closes the section above it even when this
// file has never seen its words: all capitals ("TEAM AND REPORTING"), no bullet.
// Deliberately not "any short line": pasted descriptions lose their bullets, and a
// short requirement ("Advanced SQL") must stay inside its section.
const looksLikeHeading = (rawLine) => {
  if (/^\s*[•*\-–—•]/.test(rawLine)) return false;
  const t = String(rawLine || '').trim().replace(/[\s:]+$/, '');
  if (t.length < 3 || t.length > 60) return false;
  const letters = t.replace(/[^A-Za-z]/g, '');
  // Two words at least: a lone "SQL" or "AWS" line is a requirement, not a heading.
  return letters.length >= 6 && t.split(/\s+/).length >= 2 && letters === letters.toUpperCase();
};

// "Not a fit: pure data engineering…", "Compensation: 18 to 30 LPA" — a closing
// heading used as an inline label. The line belongs to that heading, not to the
// section it happens to sit in. Closing headings only: "Nice to have: Kafka"
// inside Requirements is one optional line of that list (isOptionalLine keeps it
// out of the requirements), and "Bonus: OSS" inside a Nice to have list is one
// more optional item. Closing on them would drop every line after them from the
// section, a stated requirement or an optional one.
const closingLabelOf = (headingText) => {
  const colon = headingText.indexOf(':');
  if (colon <= 0 || colon > 40) return null;
  const label = headingText.slice(0, colon).trim();
  return CLOSING_HEADINGS.includes(label) ? label : null;
};

/** Words that carry no identifying power when matching a rule to a phrase. */
const STOPWORDS = new Set([
  'the', 'and', 'or', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'with', 'be',
  'is', 'are', 'have', 'has', 'had', 'built', 'build', 'building', 'ability',
  'skills', 'skill', 'experience', 'work', 'working', 'based', 'using', 'use',
  'able', 'good', 'nice', 'plus', 'bonus', 'preferred', 'optional', 'desirable',
]);

/** Tokens worth matching on: distinctive, not noise. Acronyms are kept whole. */
function significantTokens(text) {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      // Keep AI/ML/NLP/LLM together as one token as well as separately.
      .split(/[^a-z0-9/+#.-]+/)
      .flatMap((word) => (word.includes('/') ? [word, ...word.split('/')] : [word]))
      .map((word) => word.replace(/^[.-]+|[.-]+$/g, ''))
      .filter((word) => word.length >= 2 && !STOPWORDS.has(word))
  )];
}

/**
 * The optional-marked fragments of a description.
 *
 * A fragment runs from the marker to the end of its sentence or line, which is
 * where "Nice to have skills: Ability built Agents based on AI/ML/NLP/LLM." puts
 * the capability being qualified.
 *
 * @param {string} jdText
 * @returns {{phrase: string, tokens: string[]}[]}
 */
function markedFragments(jdText, markers, { skipLine = null, headingForms = [] } = {}) {
  const text = String(jdText || '');
  if (!text.trim()) return [];

  const fragments = [];
  // A marker on a line of its own is a HEADING, and everything under it carries
  // the marker's meaning until the next heading. This is the most common shape a
  // real description takes:
  //
  //     Required
  //     * 5+ years backend engineering, with at least 2 years on payments...
  //     * Strong production experience with a relational database
  //
  // The inline reader below looks for text AFTER the marker on the SAME line, and
  // here there is none, so without this every requirement beneath the heading would
  // read as unmarked prose.
  let sectionMarked = false;
  for (const rawLine of text.split(/[\n\r]+/)) {
    const headingText = foldApostrophes(rawLine.toLowerCase()).replace(/^[\s•*\-–—•]+/, '').replace(/[\s:.]+$/, '').trim();
    if (headingText && headingText.length <= 40) {
      if (markers.some((m) => headingText === m.replace(/[:\s]+$/, '')) || headingForms.some((re) => re.test(headingText))) { sectionMarked = true; continue; }
      // Any OTHER recognised section heading closes the current one. Bounded
      // deliberately: a section that never ends would mark the whole description.
      if (SECTION_HEADINGS.some((h) => headingText === h) || OPTIONAL_HEADING_FORMS.some((re) => re.test(headingText))) { sectionMarked = false; continue; }
    }
    // A heading this file does not know, written as one, closes the section too;
    // so does a closing heading used as an inline label ("Not a fit: ...").
    if (looksLikeHeading(rawLine) || closingLabelOf(headingText)) { sectionMarked = false; continue; }
    if (!sectionMarked) continue;
    const phrase = rawLine.replace(/^[\s•*\-–—•]+/, '').trim();
    if (!phrase) continue;
    if (skipLine && skipLine(phrase)) continue;
    const tokens = significantTokens(phrase);
    if (tokens.length > 0) fragments.push({ phrase, tokens, source: phrase });
  }

  // Sentence- and line-bounded, because a JD is as often bullets as prose.
  for (const chunk of text.split(/[\n\r]+|(?<=[.!?])\s+/)) {
    const lower = chunk.toLowerCase();
    const hit = markers.find((marker) => lower.includes(marker));
    if (!hit) continue;
    // A heading written in a long form ("Required Skills & Qualifications") is a
    // heading, not a line that says something after the word "required".
    if (headingForms.some((re) => re.test(foldApostrophes(lower).replace(/^[\s\u2022*\-–—•]+/, '').replace(/[\s:.]+$/, '').trim()))) continue;

    // THE MARKER MUST LABEL THE CLAUSE, NOT MODIFY IT MID-SENTENCE.
    //
    // "Nice to have skills: X" declares X optional. "Should have worked on B2B
    // products, preferably in the finance domain" does not declare finance
    // optional: it qualifies one sub-clause of a requirement that stands. Read
    // loosely, that second sentence would demote a central rule of the rubric, and
    // silently downgrading a real requirement is invisible, where an un-demoted
    // optional is at least only a weighting complaint.
    //
    // A label sits at the start of its clause, optionally behind a bullet.
    const position = lower.indexOf(hit);
    const before = lower.slice(0, position).replace(/^[\s\u2022*\-–—•]+/, '').trim();
    if (before.length > 0) continue;

    // Everything AFTER the marker is the thing being called optional. "Nice to
    // have skills: X" — X is the capability, "nice to have" is the verdict on it.
    const tail = chunk.slice(lower.indexOf(hit) + hit.length);
    // Nothing after it means the line IS the heading, which the section reader
    // above has already handled. Falling back to the whole chunk here would emit
    // the bare word "Required" as a fragment, and any rule mentioning the word
    // would then match it.
    if (!tail.replace(/^[\s:,–—-]+/, '').trim()) continue;
    const phrase = (tail.replace(/^[\s:,–—-]+/, '') || chunk).trim();
    if (skipLine && skipLine(phrase)) continue;
    const tokens = significantTokens(phrase);
    // `source` is the whole clause, marker included, so a jd_quote that copies
    // "Must have skills: O2C, ERP" still lies inside it (see quoteLiesIn below).
    if (tokens.length > 0) fragments.push({ phrase, tokens, source: chunk });
  }
  return fragments;
}

/**
 * Clauses that END on an optional qualifier ("X is a plus."), wherever they sit,
 * including inside a Requirements list.
 */
function trailingOptionalFragments(jdText) {
  const fragments = [];
  for (const chunk of String(jdText || '').split(/[\n\r]+|(?<=[.!?])\s+/)) {
    const trailing = trailingOptional(chunk);
    if (!trailing) continue;
    const tokens = significantTokens(trailing.clause);
    if (tokens.length > 0) fragments.push({ phrase: trailing.clause, tokens, source: trailing.source });
  }
  return fragments;
}

const optionalFragments = (jdText) => {
  const leading = markedFragments(jdText, OPTIONAL_MARKERS, { headingForms: OPTIONAL_HEADING_FORMS });
  const seen = new Set(leading.map((f) => f.phrase));
  return [...leading, ...trailingOptionalFragments(jdText).filter((f) => !seen.has(f.phrase))];
};

/**
 * The mandatory-marked fragments of a description.
 *
 * Same reading, same clause-position rule, opposite consequence. "Must have skills:
 * O2C, ERP, Fintech, Account receivable experience." names four things the employer
 * called mandatory.
 */
// A line that is itself marked optional ("Python or R for analysis is a plus.") is
// never a requirement, whatever heading it sits under.
const requiredFragments = (jdText) => markedFragments(jdText, REQUIRED_MARKERS, { skipLine: isOptionalLine, headingForms: REQUIRED_HEADING_FORMS });

/**
 * Does this rule describe something the description called optional?
 *
 * Two distinctive tokens in common, not one: "product" alone would match half a
 * product-manager rubric, and over-matching here silently demotes real
 * requirements — the opposite failure and a worse one.
 */
function matchesMarkedFragment(ruleText, fragments, { minOverlap = 2 } = {}) {
  const ruleTokens = new Set(significantTokens(ruleText));
  if (ruleTokens.size === 0) return null;

  for (const fragment of fragments) {
    const shared = fragment.tokens.filter((t) => ruleTokens.has(t));
    if (shared.length >= minOverlap) return { phrase: fragment.phrase, shared };
  }
  return null;
}

// Every [start, end) at which `text` occurs in `source`, on whole folded tokens.
const spansOf = (source, text) => {
  const folded = looseFold(text);
  if (!folded) return [];
  const spans = [];
  for (let at = source.indexOf(` ${folded} `); at !== -1; at = source.indexOf(` ${folded} `, at + 1)) {
    spans.push([at + 1, at + 1 + folded.length]);
  }
  return spans;
};

/**
 * Does the rule's jd_quote lie inside the marked fragments?
 *
 *   {phrase, shared}  every part of the quote lies inside marked text
 *   false             the quote traces to the description, outside marked text
 *   null              no quote, or it does not trace: nothing to decide on
 *
 * WHY THE QUOTE AND NOT THE WORDS. Every compiled rule carries a jd_quote that
 * knockouts.js has already traced to the description word for word, so where a
 * rule came from is known exactly. Two shared words against the first marked
 * line is a guess, and a bad one: it marks a Kafka rule quoted from "About the
 * role" as a stated must-have on "backend" + "services", and demotes signals
 * quoted from the role's responsibilities on "rather" + "than".
 *
 * All parts, not any: a quote that is only partly inside a marked list is not a
 * statement that the employer marked this rule, in either direction.
 */
function quoteLiesIn(quote, fragments, jdText) {
  const parts = String(quote || '')
    .replace(TRAILING_ELLIPSIS, '')
    .replace(LEADING_ELLIPSIS, '')
    .split(ELLIPSIS)
    .filter((part) => looseFold(part));
  if (parts.length === 0) return null;
  const source = ` ${looseFold(jdText)} `;

  // Each part at its first occurrence after the one before it — jdQuote's order.
  const partSpans = [];
  let from = 0;
  for (const part of parts) {
    const folded = looseFold(part);
    const at = source.indexOf(` ${folded} `, from);
    if (at === -1) return null;
    partSpans.push([at + 1, at + 1 + folded.length]);
    from = at + folded.length + 1;
  }

  // Marked text as merged intervals, so a quote across a wrapped bullet
  // ("…in a transactional / context rather than analytics.") still lies inside.
  const marked = fragments
    .flatMap((f) => spansOf(source, f.source || f.phrase).map(([s, e]) => ({ s, e, f })))
    .sort((a, b) => a.s - b.s);
  const merged = [];
  for (const m of marked) {
    const last = merged[merged.length - 1];
    if (last && m.s <= last.e + 1) { last.e = Math.max(last.e, m.e); last.parts.push(m); }
    else merged.push({ s: m.s, e: m.e, parts: [m] });
  }

  let phrase = null;
  for (const [s, e] of partSpans) {
    const interval = merged.find((m) => m.s <= s && e <= m.e);
    if (!interval) return false;
    if (phrase === null) {
      const f = interval.parts.find((p) => p.s <= s && s < p.e) || interval.parts[0];
      phrase = f.f.phrase;
    }
  }
  return { phrase, shared: [] };
}

/**
 * The marked fragment a rule belongs to: by its jd_quote when that traces to the
 * description, by shared words only when it does not (a recruiter-written rule, a
 * synthesised one, or a rubric compiled before jd_quote existed).
 *
 * @param {{text: string, quote?: string}} rule
 */
function matchRuleToFragments({ text, quote }, fragments, jdText, { restated = false, unlessIn = [] } = {}) {
  const byQuote = quoteLiesIn(quote, fragments, jdText);
  // A line can be both: "Java is required, Kotlin is a plus." is a required line
  // with an optional tail. A quote inside that tail is the tail's rule.
  if (byQuote && unlessIn.length > 0 && quoteLiesIn(quote, unlessIn, jdText)) return null;
  if (byQuote) return byQuote;
  if (byQuote === null) return matchesMarkedFragment(text, fragments);
  // A rule whose own quote lies in the OPPOSITE marked text belongs there.
  if (unlessIn.length > 0 && quoteLiesIn(quote, unlessIn, jdText)) return null;
  // Quoted from outside the marked text. With `restated` (the required direction
  // only), still that line's rule when it restates most of it: an SQL rule may
  // quote a responsibility but spell out the mandatory "Advanced SQL (window
  // functions, CTEs)" line. Never for demotion: a Postgres must-have quoted from
  // the requirements may mention "migrating a datastore without downtime" in its
  // FAILS clause, and demoting it for that would silently downgrade a stated
  // requirement, the worse error.
  return restated ? restatedFragment(text, fragments) : null;
}

// At least three distinctive words, covering at least 60% of the line's own.
function restatedFragment(ruleText, fragments) {
  const ruleTokens = new Set(significantTokens(ruleText));
  let best = null;
  for (const fragment of fragments) {
    const shared = fragment.tokens.filter((t) => ruleTokens.has(t));
    if (shared.length < 3 || shared.length / fragment.tokens.length < 0.6) continue;
    if (!best || shared.length > best.shared.length) best = { phrase: fragment.phrase, shared };
  }
  return best;
}

module.exports = {
  matchRuleToFragments,
  quoteLiesIn,
  optionalFragments,
  requiredFragments,
  markedFragments,
  matchesMarkedFragment,
  significantTokens,
  OPTIONAL_MARKERS,
  REQUIRED_MARKERS,
  REQUIRED_HEADING_FORMS,
  OPTIONAL_HEADING_FORMS,
  isOptionalLine,
  isLearnAlternativeLine,
  SECTION_HEADINGS,
};
