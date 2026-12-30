/**
 * PII redaction for blind screening.
 *
 * Strips identifiers from a resume BEFORE its text reaches the lens or scoring
 * model, so the first-pass evaluation cannot anchor on who the person is or
 * where they studied.
 *
 * Deterministic regex — no model call, no external service, no cost. A managed
 * detector (Cloud DLP, Comprehend, Presidio) could replace the core; these
 * function signatures are the seam it would plug into.
 *
 * Levels:
 *   off          no redaction (default)
 *   contact      mask email, phone, links. Name kept.
 *   demographic  also mask name, location, address and institution, for a
 *                bias-reduced first pass. Institution matters specifically
 *                because in Indian hiring university tier is a documented proxy
 *                for caste and class, so a model that can see it can gate on it
 *                without anyone writing a rule that says so.
 *
 * A per-field caveat on "institution" at the demographic level: `redactFacts`
 * blanks the STRUCTURED `education[].institution` field, but `redactText` below
 * has no institution matcher of its own. Free-text institution redaction lives in
 * the caller (services/screening/piiMask.js, the only one `redactText` has), which
 * has better context than this module does: the parser's own already-extracted
 * institution strings, plus a generic keyword backstop for resumes the parser
 * found none for.
 */

const LEVELS = ['off', 'contact', 'demographic'];

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const HANDLE_URL = /\b(?:linkedin\.com|github\.com|gitlab\.com|behance\.net|dribbble\.com)\/[^\s)>\]]+/gi;
const URL = /\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi;

// Requires either separators, a leading +, or a bare 10-13 digit run. Deliberately
// NOT a generic digit matcher: "cut failures from 12/week to under 1/week" and
// "40M transactions" are impact signal, and eating them would strip the very
// evidence the scorer needs to quote.
const PHONE = /(?<!\w)\+\d[\d\s\-.()]{7,}\d(?!\w)|(?<!\w)\(?\d{3,5}\)?[\s\-.]\d{3,5}[\s\-.]\d{3,4}(?!\w)|(?<!\d)\d{10,13}(?!\d)/g;

const PIN = /(?<!\d)\d{6}(?!\d)/g;
const ADDRESS_HINT = /\b\d{1,4}[,/\-\s][A-Za-z0-9 .,\-/]{0,40}\b(?:street|st\.|road|rd\.|lane|ln\.|avenue|ave\.|nagar|colony|sector|block|apartment|apt\.|flat|floor|marg|society)\b/gi;

function normalizeLevel(value) {
  const v = String(value || 'off').trim().toLowerCase();
  return LEVELS.includes(v) ? v : 'off';
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redact free text. Returns { text, counts } — counts are reported so a
 * recruiter can see WHAT was hidden without seeing the values.
 *
 * Order matters: links before phone, because URLs contain digits.
 */
function redactText(text, { name, level = 'contact' } = {}) {
  const lvl = normalizeLevel(level);
  if (lvl === 'off' || !text) return { text: text || '', counts: {} };

  let out = String(text);
  const counts = {};

  const sub = (pattern, token, key) => {
    const matches = out.match(pattern);
    if (matches && matches.length) {
      out = out.replace(pattern, token);
      counts[key] = (counts[key] || 0) + matches.length;
    }
  };

  sub(HANDLE_URL, '[LINK]', 'link');
  sub(URL, '[LINK]', 'link');
  sub(EMAIL, '[EMAIL]', 'email');
  sub(PHONE, '[PHONE]', 'phone');

  if (lvl === 'demographic') {
    sub(ADDRESS_HINT, '[ADDRESS]', 'address');
    sub(PIN, '[PIN]', 'address');

    if (name && String(name).trim()) {
      const full = String(name).trim();
      const parts = full.split(/\s+/).filter((p) => p.length > 2);
      // Longest first, so "Meera Raghavan" is replaced before "Meera" leaves a
      // dangling surname behind.
      const tokens = [...new Set([full, ...parts])].sort((a, b) => b.length - a.length);
      for (const token of tokens) {
        const pattern = new RegExp(`\\b${escapeRegex(token)}\\b`, 'gi');
        const found = out.match(pattern);
        if (found && found.length) {
          out = out.replace(pattern, '[NAME]');
          counts.name = (counts.name || 0) + found.length;
        }
      }
    }
  }

  return { text: out, counts };
}

/**
 * Mask the structured facts. Never mutates the input.
 *
 * Institutions are replaced with a placeholder rather than deleted, so genuine
 * degree-level signal ("B.Tech Computer Science") survives while the tier signal
 * does not.
 */
function redactFacts(facts, { level = 'contact' } = {}) {
  const lvl = normalizeLevel(level);
  if (lvl === 'off' || !facts || typeof facts !== 'object') return { ...(facts || {}) };

  const masked = { ...facts };

  for (const field of ['email', 'phone', 'linkedin_url', 'github_url', 'links']) {
    if (masked[field]) masked[field] = `[${field.toUpperCase()}]`;
  }

  if (lvl === 'demographic') {
    if (masked.name) masked.name = '[REDACTED CANDIDATE]';
    if (masked.location) masked.location = '[LOCATION]';

    if (Array.isArray(masked.education)) {
      masked.education = masked.education.map((e) =>
        e && typeof e === 'object' && e.institution ? { ...e, institution: '[INSTITUTION]' } : e
      );
    }
  }

  return masked;
}

module.exports = { redactText, redactFacts, normalizeLevel, LEVELS };
