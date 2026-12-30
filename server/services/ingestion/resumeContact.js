/**
 * Contact details from a resume header.
 *
 * DELIBERATELY SEPARATE from resumeParser.js. That module emits the engine's facts
 * shape and its contract is that it carries no contact PII — factsAdapter repeats
 * the guarantee. Email, phone and
 * personal URLs are exactly what must never reach a model provider.
 *
 * But the intake FORMS need them: a candidate uploading a CV expects their email
 * and phone to prefill, and a recruiter doing manual intake expects the same. So
 * they are extracted here, returned on their own key, and handed only to the browser
 * that uploaded the file — never merged into the facts the screening engine sees.
 *
 * Never throws. A field this cannot find is absent, not an error.
 */

'use strict';

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]{2,}/;
const LINKEDIN = /(?:https?:\/\/)?(?:[\w-]+\.)?linkedin\.com\/[\w\-./%]+/i;
const CODE_HOST = /(?:https?:\/\/)?(?:[\w-]+\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[\w\-./%]+/i;
const ANY_URL = /(?:https?:\/\/[^\s|·•,;]+|(?:www\.)[^\s|·•,;]+|[\w-]+\.(?:dev|io|com|net|org|me|xyz|app|tech)\/[^\s|·•,;]*)/i;

// A labelled field ("Phone: ...", "Location — ...").
const LABEL = /^\s*(?:phone|mobile|tel|telephone|contact|email|e-mail|mail|location|address|based\s+in|city|linkedin|github|portfolio|website)\s*[:—–-]\s*/i;

const JOB_TITLE_WORDS = /\b(engineer|developer|manager|analyst|scientist|designer|consultant|architect|lead|intern|director|head|specialist|administrator|officer|associate|executive|technician|programmer|devops|sre|qa|recruiter|accountant|teacher|nurse|doctor|writer|marketer|founder|cto|ceo)\b/i;
const DEGREE_OR_SCHOOL = /\b(university|college|institute|b\.?tech|m\.?tech|bachelor|master|mba|phd|diploma)\b/i;

// "Bengaluru", "Bengaluru, Karnataka", "San Francisco, CA", "Pune, India".
// Deliberately tight: no digits, no sentence punctuation, at most four words per
// comma-separated part, every part capitalised. A job title or a company name must
// not be filed as somebody's city.
const PLACE = /^[A-Z][a-z]+(?:[\s-][A-Z][a-z]+){0,3}(?:,\s*(?:[A-Z]{2}|[A-Z][a-z]+(?:[\s-][A-Z][a-z]+){0,3}))?$/;

// Icon-font glyphs (Font Awesome and friends draw the phone / envelope / pin
// icons from the Unicode private use areas) and the contact symbols resumes put
// in front of a field are separators too: "[phone icon] 98765 43210 [envelope
// icon] a@b.test" is two tokens, not one token findPhone rejects for its
// letters. U+FE0F is the emoji presentation selector that follows some of them.
const DELIMITERS = /[|·•│┃‖\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}☎☏✆✉⌂\u{1F4DE}\u{1F4F1}\u{1F4F2}\u{1F4E7}\u{1F4E8}\u{1F4E9}\u{1F517}\u{1F4CD}\u{1F4CC}\u{1F310}\u{1F3E0}\u{1F3E1}]|\uFE0F|\s{3,}/u;

const clean = (value) => String(value == null ? '' : value).trim();

/** Strip a trailing sentence period and surrounding punctuation noise. */
const tidy = (value) => clean(value).replace(/^[\s,;:|·•-]+/, '').replace(/[\s,;:|·•]+$/, '');

const digitCount = (value) => (String(value).match(/\d/g) || []).length;

/**
 * A phone number, as written on real resumes: "+91 90000 00012", "(415) 555-0132",
 * "98765-43210". Recognised by digit COUNT rather than a shape regex, because the
 * shapes are endless and a too-clever pattern silently drops the ones it never saw.
 */
// A whole token that is a year or month-year range: "2019 - 2023",
// "01.2019 - 12.2023", "2019.01 - 2023.12", "Jan 2019 - Dec 2023".
const DATE_TOKEN = /^(?:\d{1,2}[./]|[A-Za-z]{3,9}\.?\s+)?(?:19|20)\d{2}(?:[./]\d{1,2})?\s*[-–—]\s*(?:\d{1,2}[./]|[A-Za-z]{3,9}\.?\s+)?(?:19|20)\d{2}(?:[./]\d{1,2})?$/;
function findPhone(token) {
  const text = clean(token);
  if (!text || /[a-zA-Z]/.test(text.replace(/^(?:phone|mobile|tel|telephone|contact)\s*[:—–-]?\s*/i, ''))) return null;
  const candidate = text.replace(/^(?:phone|mobile|tel|telephone|contact)\s*[:—–-]?\s*/i, '').trim();
  if (!/^[+()\d\s.-]+$/.test(candidate)) return null;
  // A Europass-style dates column ("01.2019 - 12.2023") has 12 digits and must
  // not be read as the header phone.
  if (DATE_TOKEN.test(candidate)) return null;
  const digits = digitCount(candidate);
  // 10 digits is the shortest real mobile; 15 is the E.164 maximum. Anything else
  // is a year range, a postcode or an id, and guessing wrong is worse than absent.
  if (digits < 10 || digits > 15) return null;
  return candidate.replace(/\s{2,}/g, ' ');
}

const normaliseUrl = (raw) => {
  const text = tidy(raw).replace(/[).,]+$/, '');
  if (!text) return null;
  return /^https?:\/\//i.test(text) ? text : `https://${text.replace(/^\/+/, '')}`;
};

/**
 * Split a header line into its contact tokens. Resumes separate them with pipes,
 * bullets or wide gaps; a line with none of those is a single token.
 */
function tokenise(line) {
  // Split the RAW line, then tidy each token: collapsing runs of spaces first
  // would mean the wide-gap delimiter could never fire.
  return clean(line)
    .split(DELIMITERS)
    .map((token) => tidy(token.replace(/[ \t]+/g, ' ')))
    .filter(Boolean);
}

/**
 * @param {string[]} lines   the resume's header lines (before the first section),
 *                           plus any line carrying contact details.
 * @param {object}  [options]
 * @param {string}  [options.name]  the parsed candidate name, so the name line is
 *                                  never mistaken for a city.
 * @returns {{email?:string, phone?:string, location?:string, linkedIn?:string, github?:string}}
 */
function parseContactLines(lines, { name = '' } = {}) {
  const out = {};
  const nameKey = clean(name).toLowerCase();

  for (const rawLine of Array.isArray(lines) ? lines : []) {
    const line = clean(rawLine);
    if (!line) continue;

    const tokens = tokenise(line);

    for (const token of tokens) {
      if (!out.email) {
        const m = token.match(EMAIL);
        if (m) { out.email = m[0]; continue; }
      }
      if (!out.linkedIn) {
        const m = token.match(LINKEDIN);
        if (m) { out.linkedIn = normaliseUrl(m[0]); continue; }
      }
      if (!out.github) {
        const m = token.match(CODE_HOST);
        if (m) { out.github = normaliseUrl(m[0]); continue; }
      }
      if (!out.phone) {
        const phone = findPhone(token);
        if (phone) { out.phone = phone; continue; }
      }
      if (!out.location) {
        const labelled = LABEL.test(token) && /^(?:location|address|based\s+in|city)/i.test(token);
        const value = tidy(token.replace(LABEL, ''));
        if (!value) continue;
        if (value.toLowerCase() === nameKey) continue;
        if (EMAIL.test(value) || ANY_URL.test(value) || /\d/.test(value)) continue;
        if (!labelled && (JOB_TITLE_WORDS.test(value) || DEGREE_OR_SCHOOL.test(value))) continue;
        // An unlabelled place needs corroboration, because "Priya Nair" and
        // "Bengaluru" are the same shape: two capitalised words. A city is written
        // either alongside other contact details on a delimited line, or as
        // "City, Region". A name on a line of its own is neither, so the header's
        // name line stops being read as the candidate's home town.
        const corroborated = labelled || tokens.length > 1 || value.includes(',');
        if (corroborated && (labelled || PLACE.test(value))) out.location = value;
      }
    }
  }

  // A portfolio site is what the form's "GitHub / Portfolio" field is for, so fall
  // back to one rather than leaving the field empty when there is no code host.
  if (!out.github) {
    for (const rawLine of Array.isArray(lines) ? lines : []) {
      for (const token of tokenise(rawLine)) {
        if (EMAIL.test(token) || LINKEDIN.test(token)) continue;
        const m = token.match(ANY_URL);
        if (m) { out.github = normaliseUrl(m[0]); break; }
      }
      if (out.github) break;
    }
  }

  return out;
}

// A token that is only digits and phone punctuation, but reads as something
// other than a phone: a year range, three blocks of four (an Aadhaar-style id),
// a run of single digits (a numbered list). Used only by the whole-document
// fallback below, where there is no header position vouching for the token.
// The range may carry a month ("01.2019 - 12.2023", "2019.01 - 2023.12"), which
// would otherwise pass as a 12-digit phone. The month may lead or follow the
// year, as digits or a month name.
const YEAR_RANGE = /(?:(?:\d{1,2}[./]|[A-Za-z]{3,9}\.?\s+))?(?:19|20)\d{2}(?:[./]\d{1,2})?\s*[-–—]\s*(?:(?:\d{1,2}[./]|[A-Za-z]{3,9}\.?\s+))?(?:19|20)\d{2}/;
const PHONE_RUN = /\+?\(?\d[\d\s().-]{8,}\d/g;

function phoneShaped(token) {
  const phone = findPhone(token);
  if (!phone) return null;
  if (YEAR_RANGE.test(phone)) return null;
  const groups = phone.replace(/[()+]/g, ' ').split(/[\s.-]+/).filter(Boolean);
  if (groups.length > 4) return null;
  if (groups.length === 3 && groups.every((group) => group.length === 4)) return null;
  if (groups.some((group, i) => group.length === 1 && i > 0)) return null;
  return phone;
}

// "+91 98765 43210" and "98765 43210" are the same number written twice.
const phoneKey = (phone) => phone.replace(/\D/g, '').slice(-10);

// Corroboration for the whole-document fallback. "Exactly one distinct" cannot
// tell the candidate from anyone else: with the candidate's own address missing
// from the text layer, the one left may be a client's in a project, a referee's,
// an employer's landline, or an id ("Employee Code 1234567890",
// "UC-1234567890"). So the fallback accepts only what is positively a contact
// field, rather than trying to list everything that is not; see
// emailMatchesName and the phone block in parseContact.
//
// Someone else's line: a client, referee or office. A line naming one, or
// directly below a line that starts with one ("Client: Acme" / "Phone: ..."),
// is never the candidate's.
const OTHER_PERSON = /\b(?:clients?|customers?|support|help\s?desk|helpline|toll[\s-]?free|hr|human\s+resources|manager|supervisor|references?|referees?|reporting|fax|office|landline|company|employer)\b/i;
const OTHER_PERSON_LABEL = /^(?:clients?|customers?|references?|referees?|reporting|manager|supervisor|hr|company|employer)\b/i;
// A references section runs from its heading to the next named section. Not
// to any all-caps line: a referee's name ("ROHAN MEHTA") is one. The list must
// cover resumeParser.js's SECTION_PATTERNS vocabulary (PROFESSIONAL SUMMARY,
// CAREER OBJECTIVE, CORE COMPETENCIES, ...), or a block that opens in a sidebar
// runs on through the main column. A section word may follow up to two
// qualifiers. "Details" and "information" count only after "personal":
// "Contact Details:" can label a referee's own lines.
const SECTION_QUALIFIER = '(?:professional|career|executive|work|technical|key|core|personal|academic|educational|'
  + 'selected|notable|side|relevant|additional|other|extra[\\s-]?curricular|co[\\s-]?curricular|my)';
const SECTION_WORD = '(?:summary|profile|objective|about(?:\\s+me)?|experience|employment(?:\\s+history)?|'
  + '(?:work|career)\\s+history|career|journey|education|academics?|qualifications?|skills|technologies|technical|'
  + 'tech\\s+stack|stack|competencies|tools|expertise|proficiencies|'
  + 'projects?(?:\\s*(?:&|and)\\s*(?:open[\\s-]?source|oss|publications?|contributions?))?|internships?|'
  + 'certifications?|licenses?|achievements?|awards?|publications|declaration|hobbies|interests|strengths|'
  + 'languages(?:\\s+known)?|contact(?:\\s+information)?|activities|highlights)';
const SECTION_HEADING = new RegExp(`^(?:(?:${SECTION_QUALIFIER}\\s+){0,2}${SECTION_WORD}`
  + '|personal\\s+(?:details|information|profile))\\s*:?$', 'i');

/**
 * Is this line a references heading? It must accept "REFERENCE DETAILS",
 * "ACADEMIC REFERENCES", "REFERENCES (on request)" and "REFERENCES -", or a
 * referee is read as the candidate, but not a skill line ("Reference Checks",
 * "Background & Reference Checks"). So the line leads with the reference word,
 * after at most one qualifier ("ACADEMIC"), and may go on only with details /
 * list / contact(s) / information / available (on request); a bracketed aside
 * is ignored. It is still heading-shaped: no digits or "@", and all caps,
 * colon-terminated or every word capitalised. resumeParser.js uses this same
 * definition.
 */
const REFERENCES_HEADING = /^(?:[A-Za-z]+\s+)?refer(?:ence|ee)s?(?:\s+(?:details|list|contacts?|information|available(?:\s+(?:up)?on\s+request)?))?$/i;
function isReferencesHeading(line) {
  const raw = clean(line).replace(/^[|\s]+/, '');
  const text = raw.replace(/[\s:.\-–—]+$/, '');
  if (!/\brefer(?:ence|ee)s?\b/i.test(text) || /[@\d]/.test(text)) return false;
  const bare = text.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!REFERENCES_HEADING.test(bare)) return false;
  const words = bare.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 4) return false;
  return text === text.toUpperCase() || /:$/.test(raw)
    || words.every((word) => /^[A-Z&]/.test(word) || /^(?:and|of|on|upon)$/i.test(word));
}

// "Available on request" (or "REFERENCES AVAILABLE ON REQUEST") says there is
// no referee to list, so the block ends on that line: in a sidebar-first
// reading order the candidate's own name and contact come next.
const ON_REQUEST = /\b(?:available|furnished|provided)\b.*\b(?:up)?on\s+request\b|^\W*\(?(?:up)?on\s+request\W*$/i;

/**
 * The indexes of `lines` that sit in a references block: from a references
 * heading (inclusive) to the next named section heading, or through an
 * "available on request" line. Shared with resumeParser.js so both modules
 * agree on where a referee's details are.
 */
function referenceBlock(lines) {
  const inBlock = new Set();
  let open = false;
  (Array.isArray(lines) ? lines : []).forEach((line, i) => {
    const bare = clean(line).replace(/^[|\s]+/, '');
    const heading = isReferencesHeading(bare);
    if (heading) open = true;
    else if (open && SECTION_HEADING.test(bare)) open = false;
    if (open) inBlock.add(i);
    // The heading "REFERENCES (on request)" still lists referees below it.
    if (open && ON_REQUEST.test(bare) && (!heading || /\bavailable\b/i.test(bare))) open = false;
  });
  return inBlock;
}

// The contact labels a candidate writes in front of their own details.
const EMAIL_LABEL = /^(?:e-?mail(?:\s+id)?|mail)\s*[:—–-]?\s*/i;
const PHONE_LABEL = /^(?:phone|mobile|mob|cell|whats\s?app|contact)(?:\s*(?:no\.?|number|#))?\s*[:—–-]?\s*/i;

/** What one token of a line is, for the fallback: email, phone, url, place, date, label or other. */
function tokenKind(token) {
  const bare = token.replace(EMAIL_LABEL, '').replace(PHONE_LABEL, '').trim();
  if (!bare) return 'label';
  // A date range is not prose, so it leaves an email line contact-only, and
  // it is never the phone.
  if (DATE_TOKEN.test(bare)) return 'date';
  if (new RegExp(`^${EMAIL.source}$`).test(bare)) return EMAIL_LABEL.test(token) ? 'labelledEmail' : 'email';
  if (findPhone(bare)) return PHONE_LABEL.test(token) ? 'labelledPhone' : 'phone';
  if (LINKEDIN.test(bare) || CODE_HOST.test(bare) || new RegExp(`^${ANY_URL.source}$`, 'i').test(bare)) return 'url';
  if (PLACE.test(bare) && bare.includes(',')) return 'place';
  return 'other';
}

// PDF text joins a phone and an email with one space ("+91 98765 43210
// asha.rao@example.test"), so the fallback also splits a token at the spaces
// around an email address. Digits glued to letters ("UC-1234567890",
// "43210asha@...") stay one token and are never a phone.
const AROUND_EMAIL = new RegExp(`\\s+(?=${EMAIL.source})|(?<=${EMAIL.source})\\s+`);

/**
 * The lines the fallback may read, each with its tokens' kinds. A line is
 * skipped inside a references block, when it names another person or office,
 * or when the line above starts with one.
 */
function fallbackLines(lines) {
  const out = [];
  const references = referenceBlock(lines);
  lines.forEach((line, i) => {
    if (references.has(i)) return;
    if (OTHER_PERSON.test(line)) return;
    if (i > 0 && OTHER_PERSON_LABEL.test(lines[i - 1])) return;
    const tokens = tokenise(line).flatMap((token) => token.split(AROUND_EMAIL)).map(tidy).filter(Boolean);
    const kinds = tokens.map(tokenKind);
    const contactOnly = kinds.every((kind) => kind !== 'other');
    out.push({ index: i, line, tokens, kinds, contactOnly });
  });
  return out;
}

const nameTokens = (name) => clean(name).toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);

/**
 * Does this email's local part spell the candidate's name? Merely containing a
 * name token is not enough: that picks devops@ for "Dev", programs@ for "Ram"
 * and quality@ for "Ali". Nor is any name token as a whole letter run: a shared
 * surname lets a project guide's, a mentor's or a father's address through
 * (anil.kumar@ for Ravi Kumar, suresh.rao@ for Asha Rao). So the match is
 * anchored on the name's first word:
 * - the local part's first letter run is the first name (asha.rao, asha1995);
 * - it spells the first name and then another name word (asharao);
 * - both the first name and another name word are runs (rao.asha);
 * - the first initial and another name word (a.rao, arao91);
 * - a name with one word of 3+ letters ("K S Ramesh"): that word is a run
 *   (ks.ramesh).
 */
const HONORIFIC = /^(?:dr|mr|mrs|ms)$/;
function emailMatchesName(email, name) {
  const words = nameTokens(name);
  if (words.length === 0) return false;
  const local = String(email || '').toLowerCase().split('@')[0];
  const runs = local.split(/[^a-z]+/).filter(Boolean);
  const letters = runs.join('');
  const [first, ...rest] = words;
  if (rest.length === 0) return runs.includes(first);
  if (runs[0] === first) return true;
  if (letters.startsWith(first) && rest.some((word) => letters.slice(first.length).includes(word))) return true;
  if (runs.includes(first) && rest.some((word) => runs.includes(word))) return true;
  const initial = clean(name).toLowerCase().split(/[^a-z]+/).filter((run) => run && !HONORIFIC.test(run))[0][0];
  return rest.some((word) => letters === initial + word || (runs[0] === initial && runs.includes(word)));
}

/**
 * Contact details from full resume text. The first 12 non-empty lines are read
 * first: contact details live at the top, and scanning the whole document turns
 * any client's email in a project description into "the candidate's email".
 *
 * When those lines hold no email (or no phone) at all -- a two-column layout
 * whose contact block sits under the sidebar, a header pushed down by a long
 * title -- the rest of the document is used, but only when it holds exactly ONE
 * distinct email (or phone), and only when that one is positively the
 * candidate's:
 * - email: its local part spells the candidate's name (emailMatchesName),
 *   and its line is contact-only: every token is an email, phone, URL,
 *   place, label or the candidate's own name, never prose;
 * - phone: a whole token (never digits glued to letters) on the candidate's
 *   email line, or on a contact-only line directly above or below it;
 * - neither from a references block (referenceBlock) or a line naming a
 *   client, referee, HR, manager or office.
 * A references block inside the first 12 lines is skipped there too.
 * Absent beats wrong.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {string} [options.name]  the parsed candidate name, for the email check.
 */
function parseContact(text, { name = '' } = {}) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // A sidebar that reads first can put a referee's block inside the first 12
  // lines; it is not the candidate's header.
  const references = referenceBlock(lines);
  const out = parseContactLines(lines.slice(0, 12).filter((_, i) => !references.has(i)));
  if (out.email && out.phone) return out;

  const eligible = fallbackLines(lines);
  let emailLine = null;

  if (!out.email) {
    const emails = new Map();
    for (const line of lines) {
      for (const token of tokenise(line)) {
        for (const m of token.matchAll(new RegExp(EMAIL.source, 'g'))) {
          emails.set(m[0].toLowerCase(), emails.get(m[0].toLowerCase()) || m[0]);
        }
      }
    }
    if (emails.size === 1) {
      const [email] = emails.values();
      const key = email.toLowerCase();
      if (emailMatchesName(email, name)) {
        // A prose line ("Delivered the CRM for Karan Motors; escalations to
        // karan@...", "Patches reviewed on dev@...") is someone else's address in
        // the candidate's story.
        const own = clean(name).toLowerCase();
        emailLine = eligible.find((entry) => entry.line.toLowerCase().includes(key)
          && entry.kinds.every((kind, k) => kind !== 'other' || entry.tokens[k].toLowerCase() === own)) || null;
        if (emailLine) out.email = email;
      }
    }
  }

  // The candidate's own email line, wherever the email came from, anchors the
  // phone.
  if (out.email && !emailLine) {
    const key = out.email.toLowerCase();
    emailLine = eligible.find((entry) => entry.line.toLowerCase().includes(key)) || null;
  }

  if (!out.phone && emailLine) {
    // Every phone-shaped run counts towards "exactly one", including one inside
    // a longer token or on a line the fallback may not read ("Reference: +91
    // ..."), so a second number anywhere blocks the fallback rather than being
    // silently out-voted.
    const phones = new Map();
    for (const line of lines) {
      for (const token of tokenise(line)) {
        for (const m of token.matchAll(PHONE_RUN)) {
          const phone = phoneShaped(m[0]);
          if (phone && !phones.has(phoneKey(phone))) phones.set(phoneKey(phone), phone);
        }
      }
    }
    if (phones.size === 1) {
      const [key] = phones.keys();
      // A phone label anywhere, or any contact-only line, could carry a
      // referee's, mentor's or father's number. Only the email line and a
      // contact-only line directly above or below it are the candidate's.
      const block = eligible.filter((entry) => entry === emailLine
        || (entry.contactOnly && Math.abs(entry.index - emailLine.index) === 1));
      for (const entry of block) {
        const at = entry.tokens.findIndex((token, i) => {
          const kind = entry.kinds[i];
          if (kind !== 'phone' && kind !== 'labelledPhone') return false;
          const phone = phoneShaped(token.replace(PHONE_LABEL, ''));
          return phone && phoneKey(phone) === key;
        });
        if (at >= 0) { out.phone = findPhone(entry.tokens[at].replace(PHONE_LABEL, '')); break; }
      }
    }
  }

  return out;
}

/** Does this line carry a phone number as one of its contact tokens? */
const hasPhone = (line) => tokenise(line).some((token) => findPhone(token));

module.exports = {
  parseContact, parseContactLines, findPhone, hasPhone, PLACE, isReferencesHeading, referenceBlock, emailMatchesName,
};
