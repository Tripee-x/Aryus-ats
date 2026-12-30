/**
 * Deterministic-first resume parser.
 *
 * Emits the engine's documented shape directly — snake_case, exactly what
 * payloadCompactor/resumeQuality/screeningPipeline read:
 *
 *   { name, total_experience_years, work_experience[{company, role, start_date,
 *     end_date, type, description}], education[{degree, institution, year}],
 *     skills[], career_gaps_months[] }
 *
 * Deterministic first because structured parsing is mechanical and paying a model
 * per resume for it is waste. A model fallback belongs behind the same output
 * contract; factsAdapter.toEngineFacts is the boundary guard that lets a
 * differently-shaped parser (camelCase, a model's JSON) be swapped in without the
 * engine ever seeing a foreign field name.
 *
 * A field this cannot find is simply ABSENT. Absence is not an error and never
 * blocks scoring — a graduate with no work history is a legitimate candidate.
 */

const { enrichTimeline } = require('./timeline');
const { extractTechnologies } = require('./techLexicon');
// Used only to RECOGNISE a contact line (for the empty-header name fallback);
// this module still never emits an email or phone (see resumeContact.js).
const { hasPhone, referenceBlock, emailMatchesName } = require('./resumeContact');
// A header line that is a known city, state or country is not a name.
const { isPlaceName } = require('../../utils/placeNames');

const SECTION_PATTERNS = {
  // An experience heading this pattern misses costs the whole career: the roles
  // stay in the previous bucket, parseExperience never sees them, and the resume
  // parses to roles=0, total_experience_years=undefined. So it covers the less
  // usual "CAREER HISTORY" and the narrative "MY JOURNEY" too.
  //
  // "WHAT I BRING" is deliberately NOT here: it heads a list of tools, not a job,
  // and matching it would misfile skills as experience.
  experience: /^\s*(?:work\s+)?(?:experience|employment|professional\s+experience|work\s+history|career(?:\s+history)?|my\s+journey)\s*:?\s*$/i,
  education: /^\s*(?:education|academic|qualifications?|academics)\s*:?\s*$/i,
  // "TECHNICAL" on its own is a common heading, so no noun is required after it.
  // Missing it parses a whole stack ("Java, PostgreSQL, Oracle, PL/SQL") as ZERO
  // skills, and a rubric rule targeting `skills` then has nothing to read.
  skills: /^\s*(?:technical|core|key)?\s*(?:skills|technologies|technical|tech\s+stack|stack|competencies|tools|expertise|proficiencies)\s*:?\s*$/i,
  // "SELECTED PROJECTS & OPEN SOURCE" is a heading too, so more than the bare word
  // is accepted. Otherwise the whole project block is absorbed into SKILLS, and its
  // words ("stars", "models") are listed among the candidate's skills.
  projects: /^\s*(?:selected\s+|key\s+|personal\s+|academic\s+|notable\s+|side\s+|relevant\s+)?projects?(?:\s*(?:&|and)\s*(?:open[\s-]?source|oss|publications?|contributions?))?\s*:?\s*$/i,
  summary: /^\s*(?:summary|profile|objective|about)\s*:?\s*$/i,
  certifications: /^\s*(?:certifications?|licenses?|awards?|achievements?)\s*:?\s*$/i,
};

/**
 * A heading this parser does not have a bucket for ("OTHER", "INTERESTS",
 * "PUBLICATIONS", "REFERENCES").
 *
 * An unrecognised heading must still be a boundary, or everything beneath it is
 * appended to whichever section came before: an "OTHER" block lands inside SKILLS
 * and gives the candidate the skill "reconciliation at scale", and a
 * professional-body membership lands inside EDUCATION as a degree-less entry. Both
 * are junk facts presented to the scorer as if the candidate had claimed them.
 *
 * Kept deliberately tight so prose is never mistaken for a heading: a short line,
 * no sentence punctuation, no digits, and either all-caps or title case.
 */
// "&" is written as its own word ("PROJECTS & OPEN SOURCE"), so it has to be
// allowed as a token rather than only as a joining character — otherwise a heading
// containing one is not seen as a boundary and its content leaks into the section
// above it.
const UNKNOWN_HEADING = /^[A-Z][A-Za-z]*(?:[ /-]?(?:&|[A-Za-z]+)){0,4}\s*:?$/;
const looksLikeHeading = (line) => {
  const trimmed = line.trim().replace(/:$/, '');
  if (trimmed.length < 3 || trimmed.length > 40) return false;
  if (/[.,;•()]/.test(trimmed)) return false;
  if (/\d/.test(trimmed)) return false;
  if (!UNKNOWN_HEADING.test(trimmed)) return false;
  // All-caps, or Title Case Throughout — how headings are actually written.
  const words = trimmed.split(/\s+/);
  return trimmed === trimmed.toUpperCase()
    || words.every((w) => /^[A-Z]/.test(w));
};

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const PRESENT = /\b(present|current|now|ongoing|till\s+date|to\s+date)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{3,5}\)?[\s-]?)\d{3,4}[\s-]?\d{3,4}/;

const DEGREE_WORDS = /\b(b\.?tech|m\.?tech|b\.?e\b|m\.?e\b|b\.?sc|m\.?sc|b\.?c\.?a|m\.?c\.?a|bachelor|master|mba|phd|diploma|b\.?com|m\.?com|b\.?a\b|m\.?a\b)/i;
// Indian institution names very often carry none of the English words. "Devi Ahilya
// Vishwavidyalaya" IS a university, and without these terms the institution comes
// back empty.
// "institution" itself is deliberately NOT in this list: institution names almost
// never use that bare generic word (they say "institute"), but placeholder text on
// resumes does ("an educational institution"). Matching it would tag that filler as
// an institution name, which piiMask would then pointlessly redact.
const INSTITUTION_WORDS = /\b(university|universite|college|institute|polytechnic|iit|nit|iiit|iim|isb|bits|vit|srm|amity|manipal|school of|academy|vishwavidyalaya|vidyapeeth|vidyalaya|mahavidyalaya|sansthan|deemed to be)\b/i;

// How one education line separates degree / field / institution / year. A SPACED
// hyphen counts: plenty of resumes write "B.Tech, Computer Science - NIT Surathkal",
// and recognising only the typographic dashes filed the subject as part of the
// institution's name and left the field of study empty.
const EDUCATION_SPLIT = /\s+[—–]\s+|\s+-\s+|[,|]/;

const EMPLOYMENT_TYPES = /\b(intern(?:ship)?|full[\s-]?time|part[\s-]?time|contract|freelance|consultant)\b/i;

// A short trailing fragment on a date line is a place, not an employer. Kept
// deliberately conservative: one or two capitalised words, optionally with a
// remote/hybrid/onsite qualifier.
/**
 * What is left beside the dates when it is a PLACE rather than a job title.
 *
 * It must not match any one or two capitalised words. Two-word job titles are the
 * most common thing left on a role's header line once the dates are removed, and
 * "Frontend Developer" or "Product Manager" read as a place would be blanked. The
 * damage compounds: with the title gone, the "employer on the following line"
 * branch below never fires either, so the role, the company AND the location are
 * all lost and the employer line falls through into the description.
 *
 * So a place is recognised narrowly: a work-mode word, a single token, a
 * "City, Region" pair, or one of the handful of genuinely two-word city names.
 * Anything naming a role is never a place — see isLocationOnly.
 */
const WORK_MODE = /^(?:remote|hybrid|on-?site)$/i;
// "New Delhi", "San Francisco", "Los Angeles", "New York", "Saint Louis".
const TWO_WORD_CITY_PREFIX = /^(?:new|san|santa|los|las|fort|saint|st\.?|port|el|le|la)$/i;
const CITY_TOKEN = /^[A-Z][A-Za-z.'-]*$/;
const CITY_WITH_REGION = /^[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*)?,\s*[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*)?$/;

// "Acme Systems, Pune" has the shape of "City, Region" but is an employer and its
// city: the last part is a known place, the first is not one, and the first reads
// like a company (two or more words, or a company suffix). "Pune, Maharashtra" and
// "Alwar, Rajasthan" are places; so is any one-word head ("Khatima, Uttarakhand"),
// because a lone word is as likely a town as an employer.
function looksLikeCompanyThenCity(value) {
  const comma = value.lastIndexOf(',');
  const head = value.slice(0, comma).trim();
  const tail = value.slice(comma + 1).trim();
  if (!isPlaceName(tail) || isPlaceName(head)) return false;
  return head.split(/\s+/).length >= 2 || COMPANY_SUFFIX.test(head);
}

/**
 * Is this leftover text a place and nothing else?
 *
 * Declared as a function so it can consult ROLE_TITLE_WORDS, which is defined
 * further down beside the other employer heuristics.
 */
function isLocationOnly(text) {
  let value = String(text || '').trim().replace(/^[·|,\-–—]\s*/, '').trim();
  // "Pune (Hybrid)": a place with its work mode in brackets is still only a place.
  const withMode = value.match(/^(.*?)\s*\(\s*(?:remote|hybrid|on-?site)\s*\)$/i);
  if (withMode && withMode[1] && !ROLE_TITLE_WORDS.test(withMode[1])) value = withMode[1].trim();
  if (!value) return false;

  // Decisive: anything naming a role is a title, however place-like it reads.
  // "Data Scientist" and "Product Manager" are two capitalised words each.
  if (ROLE_TITLE_WORDS.test(value)) return false;

  const words = value.split(/\s+/).filter(Boolean);
  if (words.length === 1) return WORK_MODE.test(value) || CITY_TOKEN.test(value);
  if (CITY_WITH_REGION.test(value)) return !looksLikeCompanyThenCity(value);
  // Two words with no comma are a place only for the small set of city names that
  // genuinely have two — otherwise it is a job title.
  if (words.length === 2) return TWO_WORD_CITY_PREFIX.test(words[0]) && CITY_TOKEN.test(words[1]);
  // "Remote — Bengaluru" and friends.
  if (words.length === 3 && WORK_MODE.test(words[0])) return isLocationOnly(words.slice(1).join(' '));
  return false;
}

function splitLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, ' ').trim());
}

/** Split the document into named sections keyed by the headings above. */
// extract.js keeps a leading "| " on a line that opened with a contact icon.
// Headings, roles and dates are read without it; only the header keeps it, so
// parseName can tell "[pin] Bengaluru" from the candidate's name.
const LEAD_DELIMITER = /^\|\s*/;
const withoutLead = (line) => String(line || '').replace(LEAD_DELIMITER, '');

function splitSections(lines) {
  const sections = { header: [] };
  let current = 'header';

  for (const raw of lines) {
    const line = withoutLead(raw);
    let matched = null;
    for (const [name, pattern] of Object.entries(SECTION_PATTERNS)) {
      if (pattern.test(line)) {
        matched = name;
        break;
      }
    }
    if (matched) {
      current = matched;
      if (!sections[current]) sections[current] = [];
      continue;
    }
    // An unrecognised heading still ENDS the section above it. Parking its content
    // in a bucket nothing reads is correct: the alternative is not "we captured
    // something extra", it is "we attributed someone's hobbies to their skills".
    //
    // NEVER while still in the header block. The candidate's own name sits there,
    // and a name is all-caps and two words — exactly what a heading looks like.
    // Treating it as one would leave the resume with no name at all, a far worse
    // failure than the leakage this prevents.
    //
    // NOR while inside EXPERIENCE, for a line that names a job rather than a
    // section. "Associate Product Manager" — a role's own title on its own line,
    // with employer and dates on the line below — is exactly as short and
    // title-case as a real heading. Measured on 236 resumes, 22 give a second or
    // later role this shape; treating it as an unknown heading would close
    // EXPERIENCE there and orphan every role beneath it into `unrecognised`.
    // Scoped to EXPERIENCE only — a title word appearing in another section (an
    // institute called "... Management Institute", say) still closes that section.
    if (current !== 'header' && looksLikeHeading(line)
      && !(current === 'experience' && ROLE_TITLE_WORDS.test(line.trim()))) {
      current = 'unrecognised';
      if (!sections[current]) sections[current] = [];
      continue;
    }
    if (!sections[current]) sections[current] = [];
    sections[current].push(current === 'header' ? raw : line);
  }

  return sections;
}

// Headings that can sit ABOVE the name in the header block, most often a
// two-column CV whose sidebar ("CONTACT", "PERSONAL DETAILS") is extracted first.
// One or two capitalised words is exactly the shape of a name, so without this
// the heading itself is returned as the candidate's name. Whole line only, so a
// real name that merely contains one of these words is still a name.
const NAME_STOP_HEADINGS = /^(?:contact(?:\s+information)?|profile|summary|resume|curriculum\s+vitae|cv|objective|experience|education|skills|personal\s+details|about\s+me)\s*:?$/i;

/**
 * The candidate's name: the first substantive header line that isn't contact
 * details, isn't a section heading, and reads like a name rather than a job title.
 */
// A header line that is a place, not a name: a CONTACT block's
// "[pin] Pune, Maharashtra" starts with a capital, so it reads like one.
// isLocationOnly is not reused because it accepts any single capitalised word,
// which would reject "Karthik". So only two shapes: "City, Region" with a region
// this product sees (a state, union territory or country, never a credential like
// "MBA"), and the two-word city names ("Navi Mumbai", "New Delhi").
const PLACE_REGION = /^(?:india|andhra\s+pradesh|arunachal\s+pradesh|assam|bihar|chhattisgarh|goa|gujarat|haryana|himachal\s+pradesh|jharkhand|karnataka|kerala|madhya\s+pradesh|maharashtra|manipur|meghalaya|mizoram|nagaland|odisha|orissa|punjab|rajasthan|sikkim|tamil\s+nadu|telangana|tripura|uttar\s+pradesh|uttarakhand|west\s+bengal|delhi|new\s+delhi|delhi\s+ncr|ncr|jammu\s+(?:and|&)\s+kashmir|ladakh|puducherry|pondicherry|chandigarh|usa|united\s+states|uk|united\s+kingdom|uae|canada|australia|singapore|germany)$/i;
const NAME_CITY_PREFIX = /^(?:new|navi|san|santa|los|las|fort|saint|st\.?|port)$/i;
function isPlaceLine(line) {
  const text = String(line || '').trim();
  // A known place on its own line, whatever its shape. The two regexes below
  // only know "City, Region" and the two-word cities, but a bare "Chandigarh" or
  // "Indore" (the CONTACT block of a two-column CV) is one capitalised word, which
  // is what a name looks like. A list is the only thing that separates "Indore"
  // from "Karthik" (utils/placeNames.js).
  if (isPlaceName(text)) return true;
  const m = text.match(/^[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*)?\s*,\s*(.+)$/);
  if (m && PLACE_REGION.test(m[1].trim())) return true;
  const words = text.split(/\s+/);
  return words.length === 2 && NAME_CITY_PREFIX.test(words[0]) && CITY_TOKEN.test(words[1]);
}

function parseName(headerLines) {
  for (const line of headerLines) {
    if (!line || line.length < 3 || line.length > 60) continue;
    if (NAME_STOP_HEADINGS.test(line.trim())) continue;
    if (isPlaceLine(line)) continue;
    if (EMAIL.test(line) || PHONE.test(line)) continue;
    if (/https?:\/\/|linkedin|github/i.test(line)) continue;
    if (/\d/.test(line)) continue;

    const words = line.split(/\s+/).filter(Boolean);
    if (words.length < 1 || words.length > 5) continue;
    // A line of ordinary lowercase prose is a summary sentence, not a name.
    if (!/^[A-Z]/.test(line)) continue;
    return line.replace(/[,|].*$/, '').trim();
  }
  return null;
}

/**
 * The name when the header block gives none -- most often because line 1 is
 * already a section heading (a two-column CV whose sidebar opens with SKILLS),
 * so nothing precedes the first heading. The candidate's name then still sits
 * directly above their contact line, wherever that ended up; a job title may
 * sit between the two. Deliberately strict, because a wrong name is worse than
 * none: two to four capitalised words of letters only, and never a section
 * heading, a job title, a company, a school, a place or a referee.
 *
 * Shape alone is not enough: skills ("Spring Boot"), schools, a suffix-less
 * company ("Acme Retail"), a project ("Smart Attendance") or a referee can sit
 * directly above a contact line too, and an employer can have the same
 * name / job title / contact shape ("Acme Retail / Store Manager / Tel: ...").
 * So the pick needs positive evidence: an email in the contact block (the
 * contact line + 2) whose local part spells it (resumeContact's
 * emailMatchesName), and the contact line is the first one outside a references
 * block (resumeContact's referenceBlock, the same definition the contact
 * fallback uses). The contact line is found with resumeContact's findPhone,
 * because this module's PHONE regex misses "+91 98765 43210".
 */
const NAME_WORD = /^[A-Z][A-Za-z.'-]*$/;
// INSTITUTION_WORDS only knows "school of"; a school's own name says "School",
// "High" or "Convent".
const SCHOOL_WORDS = /\b(?:school|high|convent|public|kendriya)\b/i;
function looksLikeFallbackName(line) {
  const text = String(line || '').trim();
  if (!text || text.length > 40) return false;
  if (Object.values(SECTION_PATTERNS).some((pattern) => pattern.test(text))) return false;
  if (NAME_STOP_HEADINGS.test(text)) return false;
  if (/[,;:|•·/&()\d@]/.test(text)) return false;
  if (ROLE_TITLE_WORDS.test(text) || COMPANY_SUFFIX.test(text)) return false;
  if (DEGREE_WORDS.test(text) || INSTITUTION_WORDS.test(text) || SCHOOL_WORDS.test(text)) return false;
  if (isLocationOnly(text)) return false;
  const words = text.split(/\s+/);
  return words.length >= 2 && words.length <= 4 && words.every((word) => NAME_WORD.test(word));
}

const isContactLine = (line) => EMAIL.test(line) || hasPhone(line);

function nameAboveContact(lines) {
  const nonEmpty = lines.filter(Boolean);
  const references = referenceBlock(nonEmpty);
  const contactAt = nonEmpty.findIndex((line, i) => !references.has(i) && isContactLine(line));
  if (contactAt < 1) return null;
  const emails = nonEmpty.slice(contactAt, contactAt + 3).join(' ').match(new RegExp(EMAIL.source, 'g')) || [];
  for (let i = contactAt - 1; i >= 0 && i >= contactAt - 2; i--) {
    const line = nonEmpty[i].trim();
    if (references.has(i)) return null;
    if (looksLikeFallbackName(line)) {
      return emails.some((email) => emailMatchesName(email, line)) ? line : null;
    }
    // Only a job title may sit between the name and the contact line.
    if (!(ROLE_TITLE_WORDS.test(line) && !/[,;|•]/.test(line))) return null;
  }
  return null;
}

/**
 * The candidate's email addresses from the top of the document: the contact
 * block, wherever a two-column layout put it. Read only to CHECK a name against
 * (resumeContact's emailMatchesName); this module still emits no email.
 */
function topEmails(lines) {
  const emails = [];
  for (const line of lines.filter(Boolean).slice(0, 15)) {
    for (const m of line.matchAll(new RegExp(EMAIL.source, 'g'))) emails.push(m[0]);
  }
  return emails;
}

/**
 * A line anywhere in the document that reads as a person's name AND is spelled
 * by one of these emails. On a two-column CV the sidebar (email, phone, city) is
 * extracted first and the real name sits lower, above the headline; the email's
 * local part ("tarasingh@...") is the evidence that picks it out. Needs both
 * shapes at once, so a stray skill or employer cannot win.
 */
function nameMatchingEmail(lines, emails) {
  const nonEmpty = lines.map((line) => withoutLead(line).trim()).filter(Boolean);
  const references = referenceBlock(nonEmpty);
  for (let i = 0; i < nonEmpty.length; i++) {
    if (references.has(i)) continue;
    if (looksLikeFallbackName(nonEmpty[i]) && emails.some((email) => emailMatchesName(email, nonEmpty[i]))) {
      return nonEmpty[i];
    }
  }
  return null;
}

/**
 * The candidate's name. The header's first name-shaped line when it is spelled by
 * the candidate's email (or there is no email to check it against); otherwise a
 * line elsewhere that the email does spell, then the header's pick, then the line
 * above the contact block. The email outranks position because position is what
 * a sidebar layout scrambles.
 */
function pickName(headerLines, lines) {
  const fromHeader = parseName(headerLines);
  const emails = topEmails(lines);
  if (emails.length > 0 && !(fromHeader && emails.some((email) => emailMatchesName(email, fromHeader)))) {
    const spelled = nameMatchingEmail(lines, emails);
    if (spelled) return spelled;
  }
  return fromHeader || nameAboveContact(lines);
}

/**
 * The ASCII spelling of the typography OCR and word processors put in a date:
 * curly and prime quotes where the year's apostrophe goes ("Dec \u201822"), and
 * the dash family (hyphen, figure dash, minus, bar, non-breaking hyphen) where a
 * range dash goes. One character for one character, so an index into the result
 * is an index into the original line.
 *
 * Without it a scan that reads "Dec \u201822 \u2014 Jun '25" matches no date range,
 * and the whole role vanishes: years are lost and a phantom career gap appears.
 */
const QUOTE_LIKE = /[\u2018\u2019\u201A\u201B\u201C\u201D\u201F\u2032\u2033\u02BC\u00B4\u0060]/g;
const DASH_LIKE = /[\u2010\u2011\u2012\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const normaliseDateTypography = (text) => String(text).replace(QUOTE_LIKE, "'").replace(DASH_LIKE, '-');

function parseDateToken(raw) {
  if (!raw) return null;
  const text = normaliseDateTypography(String(raw).trim());
  if (PRESENT.test(text)) return 'present';

  let m = text.match(/^([A-Za-z]{3,9})\.?\s*'?(\d{2,4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) {
    const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
    return `${year}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, '0')}`;
  }

  // Day-inclusive, both orders — "15 June 2020" / "June 15, 2020" / "15 Jun, 2020".
  // Precision finer than a month is never asked for anywhere this is consumed
  // (timeline.js's math is monthly), so the day is read only to confirm this really
  // is a date and then discarded — never used, never guessed at when absent.
  m = text.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s*(\d{2,4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${year}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}`;
  }
  m = text.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${year}-${String(MONTHS[m[1].toLowerCase()]).padStart(2, '0')}`;
  }

  // Full ISO with a day component — truncated to the month, same reasoning as above.
  m = text.match(/^(\d{4})-(\d{1,2})-\d{1,2}$/);
  if (m) return `${m[1]}-${String(Math.min(12, Number(m[2]))).padStart(2, '0')}`;

  m = text.match(/^(\d{4})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${String(Math.min(12, Number(m[2]))).padStart(2, '0')}`;

  m = text.match(/^(\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[2]}-${String(Math.min(12, Number(m[1]))).padStart(2, '0')}`;

  // Dot-separated numeric — the other common written convention for a month/year pair.
  m = text.match(/^(\d{4})\.(\d{1,2})$/);
  if (m) return `${m[1]}-${String(Math.min(12, Number(m[2]))).padStart(2, '0')}`;
  m = text.match(/^(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[2]}-${String(Math.min(12, Number(m[1]))).padStart(2, '0')}`;

  m = text.match(/^(\d{4})$/);
  if (m) return `${m[1]}-01`;

  // Deliberately unhandled: "Q2 2020", "Summer 2020" and similar. There is no
  // month a quarter or a season can be converted to without guessing — a guess
  // here is a fabricated month landing in duration arithmetic, indistinguishable
  // downstream from a real one. null (-> needs_review, never a number) is the
  // honest answer for these, not a gap to close with an arbitrary choice.
  return null;
}

/** Find a date range anywhere in a line. Returns null when there isn't one. */
function findDateRange(line) {
  const DATE = "(?:[A-Za-z]{3,9}\\.?\\s*'?\\d{2,4}|\\d{1,2}[/-]\\d{4}|\\d{4}[-/]\\d{1,2}|\\d{4})";
  const SEP = '(?:\\s*(?:-|–|—|to|until|through)\\s*)';
  const pattern = new RegExp(`(${DATE})${SEP}(${DATE}|present|current|now|ongoing|till\\s+date)`, 'i');

  // Matched on the ASCII spelling, reported from the original line: the caller
  // removes `matchedText` from that line, so it has to be the line's own text.
  const match = normaliseDateTypography(line).match(pattern);
  if (!match) return null;

  const start = parseDateToken(match[1]);
  const end = parseDateToken(match[2]);
  if (!start && !end) return null;

  return { start_date: start, end_date: end, matchedText: String(line).slice(match.index, match.index + match[0].length) };
}

// How a resume joins an employer to a job title on one line. Deliberately excludes
// the bare comma that splitCompanyAndRole also accepts: commas are everywhere in
// prose, so treating one as a header signal would classify half the bullet list as
// employer names.
const COMPANY_ROLE_SEPARATOR = /\s+[—–|]\s+|\s+-\s+|\s+at\s+/i;

/**
 * Prose from a role's bullet list, as opposed to the short header line that names
 * an employer.
 *
 * This exists because the backward search for a company name cannot simply take the
 * nearest non-empty line. On a resume that writes the job title beside the dates and
 * the employer underneath, the line above a role's date line is the LAST BULLET of
 * the previous job, and a candidate would come out having worked at "production
 * launches." or "backlog.".
 *
 * Judged by shape rather than position: a bullet marker, a closing sentence period,
 * or the length of a sentence rather than a label.
 */
function looksLikeDescription(line) {
  const text = String(line || '').trim();
  if (!text) return false;
  if (/^[•·▪◦*]/.test(text)) return true;
  // A hyphen bullet: "- Built payment services in Go". The space after it keeps "-Acme" and a leading dash in a name out of it.
  if (/^[-–—]\s+\S/.test(text)) return true;
  // The period of "Pvt. Ltd." / "Inc." closes an abbreviation, not a sentence: an
  // employer line ending in one is a header, not a bullet.
  if (/[.;:]$/.test(text) && !/\b(?:ltd|inc|pvt|co|corp|llc|plc|pty|gmbh)\.$/i.test(text)) return true;
  // "Deccan Mercantile Bank — Assistant Manager, Technology (Payments Operations
  // Systems)" is 84 characters of pure header. A length gate alone therefore throws
  // away the employer on exactly the resumes that spell the job title out, so an
  // employer/role separator with no closing period outranks the length test.
  if (COMPANY_ROLE_SEPARATOR.test(text)) return false;
  if (text.length > 70) return true;
  return text.split(/\s+/).filter(Boolean).length > 11;
}

// A job title standing alone beside the dates ("Senior AI Engineer   Aug 2024 –
// Present"). When the leftover text is one of these, the employer is on the FOLLOWING
// line, not the preceding one.
// Seniority ABBREVIATIONS are included: "VP of Product — Orbit Financial
// Technologies" contains none of the nouns below, so without them the title would
// read as a company name and the employer as the job title. "chief" covers the
// C-suite spelled out; the initialisms cover it abbreviated.
const ROLE_TITLE_WORDS = /\b(engineer|developer|manager|analyst|scientist|designer|consultant|architect|lead|intern(?:ship)?|director|head|specialist|administrator|officer|associate|executive|technician|programmer|devops|sre|qa|founder|researcher|trainee|apprentice|vp|svp|evp|avp|chief|c[tefoip]o|principal|staff|president|partner|owner|strategist|planner|coordinator|supervisor|advisor|adviser|accountant|auditor|merchandiser|recruiter|teacher|lecturer|professor|tutor|trainer|clerk|assistant|representative|writer|editor|producer|pharmacist|nurse)\b/i;

// An employer line. Company suffixes are decisive; otherwise a short, capitalised,
// unpunctuated line directly under a dated title line is taken as the employer.
const COMPANY_SUFFIX = /\b(inc|llc|ltd|limited|pvt|private|plc|gmbh|s\.?a\.?|corp|corporation|co|company|technologies|technology|systems|solutions|software|labs|labe?oratories|consulting|services|group|partners|holdings|ventures|studios|industries|bank|university|institute)\b\.?/i;

/**
 * A line that is nothing but a technology list, written under a role's header:
 * "NestJS 9, Node 18, Kafka, Redis, ECS". Judged by what the items ARE, not by
 * the commas: at least three comma-separated items, each short, and most of them
 * technologies the lexicon knows. Returns the items as the candidate wrote them
 * (an optional "Tech:" label dropped), or null. Nothing is added or inferred.
 *
 * It matters twice. As a role's `stack` it is evidence of what that role used.
 * And it must never be read as the role's employer, which the "line under a dated
 * title is the company" branch would otherwise do ("NestJS, TypeScript, ..." in the
 * company field).
 */
const isStackItem = (item) => item.length <= 40 && item.split(/\s+/).length <= 4 && !/[.;:!?]$/.test(item);

function stackItems(line) {
  const text = String(line || '').trim().replace(TECH_LABEL, '');
  if (!text || /[.;:!?]$/.test(text) || /^[•·▪◦*\-–—]/.test(text)) return null;
  if (EMAIL.test(text) || /https?:\/\//i.test(text)) return null;
  const items = text.split(',').map((item) => item.trim()).filter(Boolean);
  if (items.length < 3) return null;
  if (!items.every(isStackItem)) return null;
  const known = items.filter((item) => extractTechnologies(item).length > 0).length;
  return known / items.length >= 0.6 ? items : null;
}

const DESCRIPTION_VERB = /^(?:built|developed|designed|led|managed|implemented|worked|created|owned|delivered|migrated|maintained|wrote|written|responsible|collaborated|improved|reduced|increased|launched|optimi[sz]ed|architected|drove|ran|supported|handled|integrated|automated|mentored|deployed|spearheaded|established|enabled|contributed|partnered|coordinated|analy[sz]ed|conducted|executed|performed|resolved|streamlined)$/i;
// A sentence shape: the verb, then a lowercase word ("Built payment services in Go"). A brand that starts with one ("Built.io",
// "Integrated Data Systems Pvt Ltd") has no lowercase word after it, and a line ending in a legal-entity suffix is a header either way.
// Legal suffixes only, on purpose: the generic COMPANY_SUFFIX words (services, solutions, software, systems, group) end work
// sentences too ("Built scalable payment services"), so using them here would let those through as the employer.
const LEGAL_SUFFIX_END = /\b(?:inc|llc|ltd|limited|pvt|private|plc|gmbh|corp|corporation|co)\.?$/i;
function startsLikeSentence(text) {
  if (LEGAL_SUFFIX_END.test(text)) return false;
  const m = /^([A-Za-z]+)\s+[a-z]/.exec(text);
  return !!m && DESCRIPTION_VERB.test(m[1]);
}

function looksLikeCompany(line) {
  const text = String(line || '').trim();
  if (!text) return false;
  if (looksLikeDescription(text)) return false;
  // A sentence about work is not an employer even when it contains a company-suffix word ("Built payment services in Go").
  if (startsLikeSentence(text)) return false;
  if (stackItems(text)) return false;
  if (findDateRange(text)) return false;
  if (text.length > 70) return false;
  if (COMPANY_SUFFIX.test(text)) return true;
  // "Quantly Analytics, Pune" — capitalised words, optionally a trailing city.
  return /^[A-Z0-9][^\s]*(?:\s+[A-Z0-9&.,'()/-][^\s]*){0,6}$/.test(text);
}

// "Finlytica Technologies Pvt. Ltd., Bengaluru" — the employer and the office city
// written as one line. Splitting them keeps a city out of the employer name, which a
// rubric rule matching on employer would otherwise never match.
const TRAILING_CITY = /^(.*?),\s*((?:Remote|Hybrid|On-?site\s*)?[A-Z][a-z]+(?:[\s-][A-Z][a-z]+)?)$/;

function splitCompanyCity(rawCompany) {
  const text = String(rawCompany || '').trim();
  if (!text) return { company: null, location: null };
  const m = text.match(TRAILING_CITY);
  if (!m) return { company: text, location: null };
  const head = m[1].trim();
  const tail = m[2].trim();
  // A one-word head is more likely "Smith, John" than "Acme, Pune".
  if (!head || head.split(/\s+/).length < 2) return { company: text, location: null };
  if (COMPANY_SUFFIX.test(tail)) return { company: text, location: null };
  return { company: head, location: tail };
}

// Split on commas that are not inside brackets: "Tech Lead, Backend, Acme (Pune, India)".
function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of String(text || '')) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(current.trim()); current = ''; } else current += ch;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

/**
 * "Senior Backend Engineer, Verdant Systems (Chennai)" -- the job title FIRST, then
 * the employer, then its city -- read beside a role's dates.
 *
 * splitCompanyAndRole treats the first side of a comma as the employer, which is
 * right for "Acme Corp, Bengaluru" and exactly backwards here: the title would come
 * out as the company and the company as the title.
 * The last comma part is the employer when the part(s) before it name a job and it
 * does not. Evidence the last part is an employer rather than the rest of a title:
 *   - a bracketed city after it, or a bare city as a further comma part;
 *   - a company suffix (Pvt Ltd, Technologies, Labs, ...);
 *   - with nothing above it to go on (`weakOk`), a short capitalised name after a
 *     title of two or more words. A one-word title ("Officer, Core Banking
 *     Support") is left alone: that comma is inside the title.
 * Returns { role, company, location } or null, leaving the default reading in force.
 */
// A team, function or specialty word. After a comma behind a job title it says which part of the work the title is for. Only the
// weak "Title, Words" reading is refused on it: a real suffix ("Payments Platform Technologies Pvt. Ltd.") or a place, bracket or
// third part keeps its strong reading.
const TEAM_WORDS = /\b(teams?|squads?|groups?|practice|tribe|chapter|guild|division|department|dept|unit|platform|infrastructure|back-?end|front-?end|full-?stack|core|operations|ops)\b/i;

function splitTitleThenEmployer(text, { weakOk = false } = {}) {
  const parts = splitTopLevelCommas(text);
  if (parts.length < 2) return null;

  let location = null;
  let employerAt = parts.length - 1;
  // "Title, Company, City"
  if (parts.length >= 3 && isPlaceName(parts[employerAt])) {
    location = parts[employerAt];
    employerAt -= 1;
  }

  let employer = parts[employerAt];
  let strong = Boolean(location);
  const bracket = employer.match(/^(.*?)\s*\(([^()]*)\)$/);
  // A bracket is a location only when it is a place or a work mode: "(Contract)" and
  // "(Payments)" are single capitalised words that isLocationOnly would accept.
  if (bracket && bracket[1] && (isPlaceName(bracket[2]) || WORK_MODE.test(bracket[2].trim()))) {
    employer = bracket[1].trim();
    location = location || bracket[2].trim();
    strong = true;
  }
  const head = parts.slice(0, employerAt).join(', ');
  if (!head || !employer) return null;
  if (!ROLE_TITLE_WORDS.test(head) || ROLE_TITLE_WORDS.test(employer)) return null;
  if (findDateRange(employer) || looksLikeDescription(employer)) return null;
  if (COMPANY_SUFFIX.test(employer)) strong = true;
  if (!strong) {
    const words = employer.replace(/\s*\([^()]*\)$/, '').split(/\s+/);
    const capitalised = words.every((w) => /^[A-Z0-9]/.test(w));
    if (!(weakOk && head.split(/\s+/).length >= 2 && words.length <= 3 && capitalised && !isPlaceName(employer))) return null;
    // "Software Engineer, Payments Team" / "Backend Platform" name where in a company the person sat, not the company.
    if (TEAM_WORDS.test(employer)) return null;
  }
  return { role: head, company: employer, location };
}

/**
 * Work experience. A role block starts at a line carrying a date range; the
 * company/role text is taken from that line and its neighbours, and the following
 * non-dated lines are its description.
 */
function parseExperience(lines) {
  const roles = [];
  let current = null;
  // Lines already claimed as a header by a forward search, so they are not
  // appended to that role's description a second time.
  const consumed = new Set();
  // The stack line just above ended in a comma, so the next line may continue it.
  let stackWraps = false;

  const nextMeaningful = (from) => {
    for (let ahead = from; ahead < lines.length; ahead++) {
      if (lines[ahead] && lines[ahead].trim()) return { index: ahead, text: lines[ahead].trim() };
    }
    return null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (consumed.has(i)) continue;

    const range = findDateRange(line);
    if (range) {
      if (current) roles.push(current);

      // What is left on the date line after removing the range is usually a
      // location ("· Bengaluru", "| Remote"), not a company. Treating it as one
      // files every candidate as having worked at a city.
      let withoutDates = line.replace(range.matchedText, '').replace(/[(),|]+\s*$/, '').trim();
      withoutDates = withoutDates.replace(/^[\s·|,–—-]+/, '').trim();
      // "Pune • Mar 2022 – Present (2 yrs 1 mo)": the tenure the resume prints
      // after the range and a bullet between the city and the dates are neither
      // part of a title nor of an employer.
      withoutDates = withoutDates
        .replace(/\(\s*\d+(?:\.\d+)?\s*\+?\s*(?:years?|yrs?|months?|mos?)\b[^)]*\)?/gi, ' ')
        .replace(/^[\s•·▪|]+|[\s•·▪|,–—-]+$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      // That trailing strip is there to clear the wrapper of "(Jan 2020 – Present)".
      // When the title itself is parenthesised — "Software Engineer (Backend)" — it
      // eats the real closing bracket, so put it back rather than filing a role with
      // a dangling one.
      const openParens = (withoutDates.match(/\(/g) || []).length;
      const closeParens = (withoutDates.match(/\)/g) || []).length;
      if (openParens > closeParens) withoutDates = `${withoutDates}${')'.repeat(openParens - closeParens)}`;
      // A place beside the dates is a location, not an employer. A JOB TITLE beside
      // the dates is neither, and blanking it here would cost the role, the company
      // and the location all at once. See isLocationOnly.
      let dateLineLocation = null;
      if (isLocationOnly(withoutDates)) {
        // Keep it rather than discarding it: it is the role's location, and the
        // form has a Location box to fill.
        dateLineLocation = withoutDates.replace(/^[·|,\-–—]\s*/, '').trim();
        withoutDates = '';
      }
      // Look back to the nearest NON-EMPTY line, not simply lines[i-1].
      // PDF text extraction routinely emits a blank line between every rendered
      // line, so the immediate predecessor of a date line is usually "" and the
      // employer name would be missed.
      let previous = '';
      for (let back = i - 1; back >= 0; back--) {
        if (lines[back] && lines[back].trim()) {
          previous = lines[back];
          break;
        }
      }
      // ...but the line above may be the previous job's last bullet rather than
      // this job's header. Prose is not an employer name.
      if (looksLikeDescription(previous)) previous = '';

      // "Title, Company (City)" beside the dates: title first. Without this the
      // comma rule below files the title as the company.
      // A real employer line underneath settles it: "Software Engineer, Backend" over
      // "Infosys Limited, Pune" is a title with a specialty, not title + employer.
      // A place underneath is not that employer line: "Data Analyst, Flipkart  dates"
      // over "Bengaluru, Karnataka" is title + employer with the office city below.
      // Asked of the place list, not isLocationOnly: that accepts any one capitalised
      // word, so a one-word employer line ("Infosys") would read as a city.
      const below = previous ? null : nextMeaningful(i + 1);
      const placeBelow = Boolean(below && isPlaceName(below.text.replace(/\s*\(\s*(?:remote|hybrid|on-?site)\s*\)$/i, '')));
      const employerBelow = Boolean(below && !placeBelow && looksLikeCompany(below.text) && !findDateRange(below.text));
      const headline = splitTitleThenEmployer(withoutDates, { weakOk: !previous && !employerBelow });
      let { company, role } = headline || splitCompanyAndRole(withoutDates, previous);
      let roleLocation = headline ? headline.location : null;
      // ...and that place is the role's location, not the first line of its description.
      if (headline && placeBelow && !roleLocation) {
        roleLocation = below.text;
        consumed.add(below.index);
      }

      // The "employer underneath the dated header" layout. Taken when the header
      // line carries a job title, and ALSO when it carried only a location — in
      // both cases the employer is the line below ("Bengaluru  Jan 2020 – Dec 2022"
      // over "Acme Corp").
      const titleBesideDates = Boolean(withoutDates) && ROLE_TITLE_WORDS.test(withoutDates);
      if (!headline && !previous && withoutDates.includes(',') && looksLikeCompanyThenCity(withoutDates)) {
        // "Zeta Payments, Bengaluru  Jun 2019 – Dec 2022": employer and city beside the
        // dates. The city is never the title; the title is the next line when that line
        // names a job, else it stays empty.
        const comma = withoutDates.lastIndexOf(',');
        company = withoutDates.slice(0, comma).trim();
        roleLocation = withoutDates.slice(comma + 1).trim();
        role = null;
        const ahead = nextMeaningful(i + 1);
        if (ahead && ROLE_TITLE_WORDS.test(ahead.text) && !findDateRange(ahead.text) && !looksLikeDescription(ahead.text) && !stackItems(ahead.text)) {
          role = ahead.text;
          consumed.add(ahead.index);
        }
      } else if (!headline && !previous && (titleBesideDates || dateLineLocation)) {
        const ahead = nextMeaningful(i + 1);
        // A place under a dated title header is the role's location, never the employer ("Senior Backend Engineer  dates" over
        // "Bengaluru"). looksLikeCompany accepts any short capitalised line, so the place list decides first.
        const aheadIsPlace = Boolean(ahead && !findDateRange(ahead.text)
          && isPlaceName(ahead.text.replace(/\s*\(\s*(?:remote|hybrid|on-?site)\s*\)$/i, '')));
        if (ahead && !aheadIsPlace && looksLikeCompany(ahead.text)) {
          const split = splitCompanyCity(ahead.text);
          company = split.company;
          roleLocation = split.location;
          // Only overwrite the role when the header actually named one; a location
          // header leaves the role to be found elsewhere rather than becoming one.
          if (titleBesideDates) role = withoutDates;
          consumed.add(ahead.index);
        } else if (titleBesideDates && (!role || ROLE_TITLE_WORDS.test(company || ''))) {
          // No employer line follows (the next line is a technology list, a bullet, a place or
          // nothing), and the split above found no title or filed the title as the
          // employer: the text beside the dates is the title and only the title. A
          // split that did separate a title from an employer ("Software Engineer, Acme
          // Technologies  Jan 2020 - ..." or "Software Engineer at Acme  Jan 2020 - ...") stands.
          role = withoutDates;
          company = null;
        }
        if (titleBesideDates && aheadIsPlace) {
          roleLocation = roleLocation || ahead.text;
          consumed.add(ahead.index);
        }
      } else if (!headline && !previous && !withoutDates) {
        // The dates stood alone with no usable header above them: the two-column
        // layout whose date column is extracted a line above the header.
        const header = readHeaderBelowDates(nextMeaningful(i + 1), nextMeaningful);
        if (header) {
          company = header.company;
          role = header.role;
          roleLocation = header.location;
          for (const index of header.consumed) consumed.add(index);
        }
      }

      if (!roleLocation) {
        const split = splitCompanyCity(company);
        company = split.company;
        roleLocation = split.location;
      }
      // A location that sat beside the dates wins nothing over one found on the
      // employer line, but it fills the field when there was no other source.
      if (!roleLocation && dateLineLocation) roleLocation = dateLineLocation;

      const typeMatch = line.match(EMPLOYMENT_TYPES) || (previous || '').match(EMPLOYMENT_TYPES);

      current = {
        company: company || null,
        role: role || null,
        start_date: range.start_date,
        end_date: range.end_date,
        type: typeMatch ? normaliseType(typeMatch[1]) : null,
        description: '',
      };
      if (roleLocation) current.location = roleLocation;
      continue;
    }

    if (current) {
      // Bulleted or indented continuation text belongs to the current role.
      const cleaned = line.replace(/^[•·▪◦*\-–—]\s*/, '').trim();
      // A technology list directly under the header is this role's stack. Kept in
      // the description too, so everything that reads the description still sees it.
      if (cleaned && !current.description && !current.stack) {
        const items = stackItems(line);
        if (items) current.stack = items;
        stackWraps = Boolean(items) && /,\s*$/.test(line);
      } else if (cleaned && stackWraps) {
        // The list wrapped onto a second line: the trailing comma said it goes on.
        const more = cleaned.split(',').map((item) => item.trim()).filter(Boolean);
        const continues = more.length > 0 && more.every(isStackItem);
        if (continues) current.stack.push(...more);
        stackWraps = continues && /,\s*$/.test(line);
      } else {
        stackWraps = false;
      }
      if (cleaned) current.description = current.description ? `${current.description} ${cleaned}` : cleaned;
    }
  }

  if (current) roles.push(current);
  return roles.map((r) => ({ ...r, description: r.description || null }));
}

// An employer line under a job title: a company-shaped line that names no job.
// "Example Corp, Pune" is also the shape of "City, Region", so a company suffix
// outranks the place test; without one, a place is a place.
function looksLikeEmployerLine(text) {
  if (!text || findDateRange(text) || ROLE_TITLE_WORDS.test(text) || !looksLikeCompany(text)) return false;
  return COMPANY_SUFFIX.test(text) || !isLocationOnly(text);
}

/**
 * The header of a role whose dates sit on a line of their own with nothing
 * usable above them. A two-column CV that sets the dates in a narrow left
 * column, top-aligned with a larger title on the right, extracts as the date
 * line followed by the header, so the header is read from BELOW:
 *
 *   "Senior Software Engineer, Example Labs"           title, employer
 *   "Software Engineer — Sample Systems Pvt Ltd, Pune"  title — employer, city
 *   "Backend Developer" over "Placeholder Tech, Mumbai" title, employer below
 *
 * Only a line that names a job is taken, so a stray first bullet or an employer
 * with no title beside it leaves the role exactly as it was. Returns null when
 * there is nothing to recover.
 */
function readHeaderBelowDates(first, nextMeaningful) {
  if (!first || findDateRange(first.text) || looksLikeDescription(first.text)) return null;
  if (!ROLE_TITLE_WORDS.test(first.text)) return null;

  const withEmployer = (role, employerText, consumed) => {
    const split = splitCompanyCity(employerText);
    return { role, company: split.company, location: split.location, consumed };
  };

  // Title and employer on one line, split at the FIRST separator. A header like
  // "Director, Example Pvt Ltd | Pune" carries a comma before its dash, and
  // splitCompanyAndRole treats a comma as employer-first, which would file the
  // title as the employer. Here the side that names a job is the title.
  const oneLine = (text) => {
    const match = text.match(/\s+[—–|]\s+|\s+-\s+|\s+at\s+|\s*,\s*/);
    if (!match) return null;
    const left = text.slice(0, match.index).trim();
    const right = text.slice(match.index + match[0].length).trim();
    if (!left || !right) return null;
    if (/\s+at\s+/i.test(match[0])) return { role: left, employer: right };
    const leftIsRole = ROLE_TITLE_WORDS.test(left);
    const rightIsRole = ROLE_TITLE_WORDS.test(right);
    if (leftIsRole && !rightIsRole) return { role: left, employer: right };
    if (rightIsRole && !leftIsRole) return { role: right, employer: left };
    return null;
  };

  if (COMPANY_ROLE_SEPARATOR.test(first.text)) {
    const split = oneLine(first.text);
    if (split) return withEmployer(split.role, split.employer, [first.index]);
    // Both sides or neither name a job: keep the order splitCompanyAndRole uses.
    const { company, role } = splitCompanyAndRole('', first.text);
    return withEmployer(role, company, [first.index]);
  }

  // The employer on the line below: the whole first line is the title, even
  // one with its own comma ("Officer, Core Banking Support").
  const second = nextMeaningful(first.index + 1);
  if (second && looksLikeEmployerLine(second.text)) return withEmployer(first.text, second.text, [first.index, second.index]);

  // "Title, Employer" on one line, or "Title, City".
  if (!first.text.includes(',')) return { role: first.text, company: null, location: null, consumed: [first.index] };
  const split = oneLine(first.text);
  if (!split) return null;
  if (isLocationOnly(split.employer) && !COMPANY_SUFFIX.test(split.employer)) {
    return { role: split.role, company: null, location: split.employer, consumed: [first.index] };
  }
  return withEmployer(split.role, split.employer, [first.index]);
}

function normaliseType(raw) {
  const t = String(raw).toLowerCase().replace(/[\s-]/g, '');
  if (t.startsWith('intern')) return 'internship';
  if (t === 'fulltime') return 'full-time';
  if (t === 'parttime') return 'part-time';
  return t;
}

// "Zenith Payments — Backend Engineer" or company on one line, title on the next.
function splitCompanyAndRole(line, previousLine) {
  const separators = /\s+[—–|]\s+|\s+-\s+|\s+at\s+|\s*,\s*/;
  // A separator inside brackets belongs to the bracket: "Generative AI Engineer
  // (Part-time, 20 hrs/week) — Hollow Creek AI" splits at the dash, not the comma.
  // Matched against a copy with the bracketed text blanked out (same length).
  const outsideBrackets = (text) => String(text).replace(/\([^()]*\)/g, (m) => '_'.repeat(m.length));
  const hasSeparator = (text) => separators.test(outsideBrackets(text));

  const splitOne = (text) => {
    // Split at the FIRST separator only. Splitting on every one would truncate
    // "Officer, Core Banking Support" to "Officer": the job title's own comma would
    // read as another field boundary and everything after it would be discarded.
    const match = outsideBrackets(text).match(separators);
    const at = match.index;
    match[0] = text.slice(at, at + match[0].length);
    const first = text.slice(0, at).trim();
    const second = text.slice(at + match[0].length).trim();
    // "Engineer at Acme" puts the role first; a dash usually puts the company first.
    if (/\s+at\s+/i.test(match[0])) return { company: second, role: first };

    // A dash carries no order of its own. Both conventions are common:
    //
    //   "Zenith Payments — Backend Engineer"        employer first
    //   "Senior Product Manager — Vantage Fintech"  title first
    //
    // Assuming employer-first misfiled 28 of 31 roles measured across ten resumes:
    // a recruiter then reads that the candidate works at a company called "Senior
    // Product Manager", and every rule that reasons about employer context is
    // reading a title.
    //
    // Decided by which side names a job, not by position. Only when exactly one
    // side does: two title-ish sides ("Business Analyst — Associate PM") or
    // neither leaves the original order alone, because there is nothing to go on
    // and that order is at least predictable.
    //
    // Restricted to dashes deliberately. A comma is the one separator whose order
    // IS conventional — "Acme Corp, Bengaluru" is employer then city — and
    // "Officer, Core Banking Support" is a single job title that happens to
    // contain one. Swapping on commas would break both.
    const isDash = /[—–-]/.test(match[0]);
    if (isDash) {
      const firstNamesARole = ROLE_TITLE_WORDS.test(first);
      const secondNamesARole = ROLE_TITLE_WORDS.test(second);
      if (firstNamesARole && !secondNamesARole) return { company: second, role: first };
    }

    return { company: first, role: second };
  };

  // A bare title line above, with the employer — and often a trailing city —
  // combined onto the dated line itself: "Associate Product Manager" over "Acme
  // Retail · Gurugram · Jul 2022 – Aug 2023". `line` here is the employer text
  // left after the date is removed; whatever separator joins it to a trailing
  // city (a middot, a comma) joins two names for the SAME employer, not a company
  // from a role. Letting `separators.test(line)` below split it would read the
  // city or company suffix as a "role" and throw away the real title on
  // `previousLine`.
  //
  // Gated on `line` itself carrying a middot or comma, not on the absence of
  // ROLE_TITLE_WORDS alone. Otherwise it would also fire when `previousLine`
  // already spells out "Role — Company" in full over a bare "<city> (Hybrid)",
  // and on a wrapped paragraph whose mid-sentence fragment ("Own the onboarding
  // and KYC flow...") happens to contain no role word. Neither has a company on
  // `line` to recover, so the default branch below (previousLine as a whole =
  // company) is the least-wrong reading there.
  //
  // Decided the same way the dash case above is: only when exactly one side names
  // a job. Checked before the general separator split so a comma inside the
  // EMPLOYER half (a legal suffix, a city) never gets to decide the split on its
  // own.
  if (line && previousLine && !findDateRange(previousLine) && /[·,]/.test(line)
    && ROLE_TITLE_WORDS.test(previousLine) && !ROLE_TITLE_WORDS.test(line)) {
    return { company: line, role: previousLine.trim() };
  }

  if (line && hasSeparator(line)) return splitOne(line);

  if (line && previousLine && !findDateRange(previousLine)) {
    return { company: previousLine.trim() || null, role: line };
  }
  if (line) return { company: line, role: null };

  // The date sat on its own line, leaving nothing beside it. The company/role pair
  // is then entirely in the line above and still needs splitting — returning it
  // whole would file "Zenith Payments — Backend Engineer" as the company name.
  const prev = previousLine ? previousLine.trim() : '';
  if (prev && hasSeparator(prev)) return splitOne(prev);
  return { company: prev || null, role: null };
}

function parseEducation(lines) {
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (!DEGREE_WORDS.test(line) && !INSTITUTION_WORDS.test(line)) continue;

    // Capture a study range ("2014 - 2018") when two years are present so the
    // timeline stage can measure gaps within study and study-to-first-job. A
    // single year is treated as the graduation year (kept as `year`).
    const years = (line.match(/\b(?:19|20)\d{2}\b/g) || []).map(Number).sort((a, b) => a - b);
    const degreeMatch = line.match(new RegExp(`${DEGREE_WORDS.source}[^,|—–]*`, 'i'));

    let institution = null;
    if (INSTITUTION_WORDS.test(line)) {
      const parts = line.split(EDUCATION_SPLIT).map((p) => p.trim());
      institution = parts.find((p) => INSTITUTION_WORDS.test(p)) || null;
    } else if (i + 1 < lines.length && INSTITUTION_WORDS.test(lines[i + 1])) {
      institution = lines[i + 1].trim();
    }

    // The subject read, kept apart from the qualification. The intake forms ask for
    // them separately, and a rubric rule about a discipline ("a quantitative
    // degree") is matching the field, not the letters before it.
    let degree = degreeMatch ? degreeMatch[0].trim() : null;
    let fieldOfStudy = null;
    if (degree) {
      const keyword = degree.match(new RegExp(DEGREE_WORDS.source, 'i'));
      const remainder = keyword ? degree.slice(keyword[0].length).replace(/^\s*(?:in|of)\s+/i, '').trim() : '';
      if (remainder && !INSTITUTION_WORDS.test(remainder)) {
        degree = keyword[0].trim();
        fieldOfStudy = remainder.replace(/[,;.]$/, '').trim() || null;
      }
    }
    // "B.C.A., Bachelor of Computer Applications — …" writes the qualification
    // twice: once as initials and once spelled out. The spelled-out form carries
    // the subject, so matching only the initials would lose it.
    if (!fieldOfStudy) {
      const spelled = line.match(/\b(?:bachelor|master|doctor)(?:'?s)?\s+(?:of|in)\s+([A-Za-z][A-Za-z\s&]{2,50}?)(?=\s*[,;—–|.]|$)/i);
      if (spelled) fieldOfStudy = spelled[1].replace(/\s+/g, ' ').trim();
    }
    if (!fieldOfStudy) {
      const parts = line.split(EDUCATION_SPLIT).map((p) => p.trim()).filter(Boolean);
      const degreeIndex = parts.findIndex((p) => DEGREE_WORDS.test(p));
      const candidate = degreeIndex >= 0 ? parts[degreeIndex + 1] : undefined;
      if (
        candidate
        && !INSTITUTION_WORDS.test(candidate)
        && !DEGREE_WORDS.test(candidate)
        && !/\d/.test(candidate)
        && /[a-z]/i.test(candidate)
        && candidate.length <= 60
      ) {
        fieldOfStudy = candidate.replace(/[.;]$/, '').trim();
      }
    }

    const gradeMatch = line.match(/\b(?:c?gpa|sgpa|percentage|marks|score|grade)\b\s*(?:of|:|-|–|=)?\s*(\d{1,3}(?:\.\d{1,2})?\s*(?:\/\s*\d{1,3}(?:\.\d{1,2})?)?\s*%?)/i)
      // A BARE result, which is how most Indian resumes write it: "…, 2023. 72%."
      // or a plain "8.4/10" ("… CGPA 8.4" is handled above). Requiring a keyword
      // would leave the grade box empty on every resume that just states the number.
      || line.match(/(\d{1,3}(?:\.\d{1,2})?\s*%)/)
      || line.match(/\b(\d{1,2}\.\d{1,2}\s*\/\s*(?:10|4))\b/)
      || line.match(/\b(first\s+class(?:\s+with\s+distinction)?|distinction|honou?rs)\b/i);

    const entry = {
      degree,
      institution,
      year: years.length > 0 ? years[years.length - 1] : null,
    };
    if (fieldOfStudy) entry.fieldOfStudy = fieldOfStudy;
    if (gradeMatch) entry.grade = gradeMatch[1].replace(/\s+/g, '').trim();
    if (years.length >= 2) {
      entry.start_year = years[0];
      entry.end_year = years[years.length - 1];
    }
    entries.push(entry);
  }
  return entries;
}

// "Tech: React, Node" / "Stack — Python, FastAPI" / "Built with Go and Postgres".
const TECH_LABEL = /^\s*(?:tech(?:nologies|\s+stack)?|stack|tools?|built\s+with|using)\s*[:—–-]\s*/i;

const NAME_SEPARATOR = /\s+[—–]\s+|\s+-\s+|\s*:\s+/;

/**
 * Projects.
 *
 * An entry starts at a line that names something and then describes it
 * ("rag-eval-kit — open-source harness for …"). Wrapped continuation lines, which
 * PDF extraction produces constantly, append to the entry above rather than
 * inventing a nameless project of their own.
 */
function parseProjects(lines) {
  const entries = [];
  let current = null;

  const push = () => {
    if (!current) return;
    const entry = { name: current.name || null, description: current.description || null };
    if (current.technologies.length > 0) entry.technologies = current.technologies;
    if (entry.name || entry.description) entries.push(entry);
    current = null;
  };

  for (const raw of lines) {
    const line = String(raw || '').replace(/^[•·▪◦*]\s*/, '').trim();
    if (!line) continue;

    if (TECH_LABEL.test(line)) {
      const list = line.replace(TECH_LABEL, '')
        .split(/[,;/]| and /i)
        .map((t) => t.trim().replace(/[.]$/, ''))
        .filter(Boolean);
      if (current) current.technologies.push(...list);
      else current = { name: null, description: null, technologies: list };
      continue;
    }

    const match = line.match(NAME_SEPARATOR);
    const head = match ? line.slice(0, line.indexOf(match[0])).trim() : '';
    // A separator deep into a sentence is punctuation, not a name boundary.
    const startsEntry = Boolean(match) && head.length > 0 && head.length <= 60;

    if (startsEntry) {
      push();
      const name = head.replace(/\s*\((?:https?:\/\/)?[\w.-]+\.[a-z]{2,}[^)]*\)\s*$/i, '').trim();
      current = {
        name: name || head,
        description: line.slice(line.indexOf(match[0]) + match[0].length).trim() || null,
        technologies: [],
      };
      continue;
    }

    if (current) {
      current.description = current.description ? `${current.description} ${line}` : line;
      continue;
    }

    // A bare title line with no description yet ("Realtime Chat App").
    if (line.length <= 60 && !/[.]$/.test(line)) {
      current = { name: line, description: null, technologies: [] };
    }
  }

  push();
  return entries;
}

function parseSkills(lines) {
  const skills = new Set();
  for (const line of lines) {
    if (!line) continue;
    const body = line.replace(/^[^:]{0,30}:\s*/, '');
    for (const token of body.split(/[,;|•·▪]/)) {
      const skill = token.replace(/^[\s\-–—*]+|[\s.]+$/g, '').trim();
      if (skill && skill.length <= 40 && /[a-z]/i.test(skill)) skills.add(skill);
    }
  }
  return [...skills];
}

// A certifications line often carries its own label ("Certifications: AWS SAA,
// PMP"), which is the candidate writing a list and is safe to split on commas.
const CERT_LABEL = /^\s*(?:certifications?|licen[cs]es?|awards?|achievements?|credentials?)\s*[:\u2014\u2013-]\s*/i;

/**
 * Certifications, licences and awards — one entry per claim.
 *
 * `certifications` is a legal rule target: rubricCompiler's ALLOWED_FIELDS accepts
 * it, the rubric-build prompt offers it, and payloadCompactor sends it. If no
 * parser produced it, a rule like "holds a relevant professional certification"
 * could only ever come back needs_review.
 *
 * Commas are only separators AFTER an explicit label. A bare line is one claim:
 * "Chartered Accountant, ICAI" is a credential and the body that issued it, and
 * splitting on that comma would hand the scorer a second certification the
 * candidate never claimed. `;` and `|` are unambiguous and split anywhere.
 */
function parseCertifications(lines) {
  const entries = new Set();

  for (const raw of lines) {
    const line = String(raw || '').replace(/^[\u2022\u00b7\u25aa\u25e6*]\s*/, '').trim();
    if (!line) continue;

    const labelled = CERT_LABEL.test(line);
    const body = labelled ? line.replace(CERT_LABEL, '').trim() : line;
    if (!body) continue;

    for (const part of body.split(labelled ? /[;|,]/ : /[;|]/)) {
      const entry = part.replace(/^[\s\-\u2013\u2014*]+|[\s.,;]+$/g, '').trim();
      // A bare year or date range is when the credential was earned, not its name.
      if (entry && /[a-z]/i.test(entry)) entries.add(entry);
    }
  }

  return [...entries];
}

const NUM = '(\\d+(?:\\.\\d+)?)';
const YEARS_UNIT = '(?:years?|yrs?)';
// "N years of experience", with the adjectives resumes put in front of the noun.
const STATED_STRICT = new RegExp(
  `${NUM}\\+?\\s*${YEARS_UNIT}(?:\\s+of)?\\s+(?:(?:relevant|total|overall|professional|hands-on|industry|working)\\s+)*experience`,
  'i'
);
// The looser phrasings a summary uses. Only read in the summary/header
// block, where a figure like this is the candidate describing their whole career; the same words in a
// role bullet ("5 years in production at Acme") are a duration, not a total.
const STATED_SUMMARY = [
  // "10 years in backend development", "Over 8 years building...", "12 yrs as a ...", "10+ years working with Java".
  new RegExp(`${NUM}\\+?\\s*${YEARS_UNIT}\\s+(?:of\\s+)?(?:in|building|working|developing|designing|delivering|leading|managing|as|across|driving|creating|architecting|engineering|hands-on|specialis(?:ing|ed)|with)\\b(?!\\s+(?:old|ago)\\b)`, 'i'),
  // "Experience: 6 years", "experience of 6+ years".
  new RegExp(`\\bexperience\\s*(?::|of)\\s*(?:over\\s+|more than\\s+|about\\s+|around\\s+|nearly\\s+)?${NUM}\\+?\\s*${YEARS_UNIT}`, 'i'),
];
// A duration that is not a career total, however it is worded.
const NOT_A_TOTAL = /\b(?:years?|yrs?)\s+(?:old|ago)\b|\bage[d:]?\s*\d/i;

/**
 * The candidate's own "N years of experience" figure, or null. A CLAIM, not a
 * measurement: it is kept as stated_experience_years and only becomes the total
 * when no role on the resume carries usable dates.
 *
 * The strict phrase ("N years of experience") counts anywhere in the resume. The looser summary
 * phrasings ("10 years in backend development", "Over 8 years building...", "10+ years working with
 * Java", "Experience: 6 years") count only inside `summaryText` (the header and summary block), so a
 * duration in a role bullet is never read as a career total.
 */
function parseStatedExperience(allText, { summaryText = '' } = {}) {
  const strict = String(allText || '').match(STATED_STRICT);
  if (strict) return Number(strict[1]);
  for (const line of String(summaryText || '').split(/\n+/)) {
    if (NOT_A_TOTAL.test(line)) continue;
    for (const pattern of STATED_SUMMARY) {
      const loose = line.match(pattern);
      if (loose) return Number(loose[1]);
    }
  }
  return null;
}

/**
 * Total experience: the overlap-merged, future-clamped span of the dated roles;
 * the stated figure only when no role has usable dates. Returns null when neither
 * is available — absence, not zero. Reporting 0 for "unknown" would read as "no
 * experience" and is the difference between a missing field and a disqualifying
 * fact.
 *
 * The dates come first because the resume's own sentence is a claim: "8 years of
 * experience" over three dated years must not clear a 7-year hard requirement. The
 * date arithmetic is timeline.js's, the one copy the rest of the engine reads.
 */
function parseTotalExperience(allText, roles, { now, summaryText = '' } = {}) {
  const stated = parseStatedExperience(allText, { summaryText });
  const { total_experience_years: total } = enrichTimeline({
    work_experience: Array.isArray(roles) ? roles : [],
    ...(stated !== null ? { stated_experience_years: stated } : {}),
  }, { now });
  return Number.isFinite(total) ? total : null;
}

/**
 * Parse resume text into the engine's facts shape.
 *
 * Never throws. Unparseable input yields an object whose fields are absent, which
 * resumeQuality then reports as missing — distinct from a parser crash.
 *
 * `now` is injectable for the same reason timeline.js takes it: "Present" has to
 * be deterministic under test. Defaults to the real clock.
 */
function parseResume(text, { now } = {}) {
  const lines = splitLines(text);
  const sections = splitSections(lines);
  const allText = String(text || '');

  const experienceLines = sections.experience || [];
  const work_experience = parseExperience(experienceLines);

  const facts = {};

  const name = pickName(sections.header || [], lines);
  if (name) facts.name = name;

  if (work_experience.length > 0) facts.work_experience = work_experience;

  // The header and summary block: the only place a loosely worded "10 years in backend development" is
  // the candidate describing their whole career (parseStatedExperience).
  const summaryText = [...(sections.header || []), ...(sections.summary || [])].join('\n');
  const totalYears = parseTotalExperience(allText, work_experience, { now, summaryText });
  if (totalYears !== null) facts.total_experience_years = totalYears;
  // Kept as the claim it is, so enrichTimeline can name it beside the dated
  // figure when the two disagree by more than a year.
  const stated = parseStatedExperience(allText, { summaryText });
  if (stated !== null) facts.stated_experience_years = stated;

  const education = parseEducation(sections.education || []);
  if (education.length > 0) facts.education = education;

  const skills = parseSkills(sections.skills || []);
  if (skills.length > 0) facts.skills = skills;

  const certifications = parseCertifications(sections.certifications || []);
  if (certifications.length > 0) facts.certifications = certifications;

  const projects = parseProjects(sections.projects || []);
  // Technologies named in the project's own sentence.
  //
  // Resumes rarely write an explicit "Tech: …" label line — they write "a
  // Next.js app … built with canvas API and deployed on Vercel". Reading only the
  // label would leave a project's Technologies box empty while its stack sits in
  // the text beside it, and a rubric asking about tools would read that as a
  // candidate who does not have them.
  //
  // The candidate's own skills list is passed as extra vocabulary, so a tool the
  // lexicon has never heard of is still recognised when they listed it themselves.
  const withTech = projects.map((project) => {
    if (Array.isArray(project.technologies) && project.technologies.length > 0) return project;
    const derived = extractTechnologies(
      [project.name, project.description].filter(Boolean).join('. '),
      { extraVocabulary: skills }
    );
    return derived.length > 0 ? { ...project, technologies: derived } : project;
  });
  if (withTech.length > 0) facts.projects = withTech;

  // Deterministic timeline metrics (per-role duration, overlap-merged total,
  // structured career/education gaps, education-to-career gap, ambiguities).
  // Computed in code — never handed to a model.
  return enrichTimeline(facts, { now });
}

module.exports = {
  parseResume,
  parseName,
  parseExperience,
  parseEducation,
  parseProjects,
  parseSkills,
  parseCertifications,
  looksLikeDescription,
  parseStatedExperience,
  parseTotalExperience,
  findDateRange,
  parseDateToken,
  splitSections,
  ROLE_TITLE_WORDS,
  COMPANY_SUFFIX,
  TEAM_WORDS,
};
