'use strict';
// Is this document a resume at all? Deterministic, no model call. Calibrated on
// 223 resumes on the production extraction+OCR path (min score 4, none refused)
// and on an invoice (score 0). Re-run scripts/calibrateResumeSignals.js after any
// change here and report "refused N of M".
//
// Headings alone must never clear the threshold: a blank template ("[Your Name]
// / SUMMARY / EXPERIENCE / EDUCATION / SKILLS") reaches 3 distinct headings with
// no other signal, and OCR recovers exactly that much from a scanned blank
// template. isResume therefore also requires at least one NON-heading point;
// every resume in the calibrated set clears this (min non-heading score there
// is 1).
//
// Some other documents clear the positive signals, so there are negative ones:
//   - an experience certificate names a company, a role word and a date range in
//     one sentence with no resume sections at all: CERTIFICATE_PHRASE;
//   - in offer, cover and experience letters the sender's own email and role words
//     satisfy CONTACT and ROLE_WORD: LETTER_PHRASE;
//   - an unfilled placeholder template has real headings: PLACEHOLDER_PHRASE.
// None of the three matches any resume in the calibrated set.
const HEADING = /^\s*(?:professional\s+)?(summary|profile|objective|experience|work experience|employment|work history|professional experience|education|academic|qualifications?|skills|technical skills|key skills|projects|certifications?|internships?|achievements|career)\b/gim;
const DATE_RANGE = /\b(?:19|20)\d{2}\s*(?:–|-|to|—)\s*(?:(?:19|20)\d{2}|present|current|now|till date)\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:19|20)\d{2}\b/gi;
const CONTACT = /[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d\s-]{8,}\d/;
const ROLE_WORD = /\b(engineer|developer|analyst|manager|intern|consultant|designer|lead|architect|executive|associate|officer|specialist|scientist|administrator|teacher|accountant)\b/gi;
// The dot after "b"/"m" is mandatory: with an optional dot this alternative
// matches the bare English word "be" ("will be", "to be"), which gives an offer
// letter a spurious degree point. "B.E"/"B.E."/"B. E." match; a resume that
// writes the degree as bare "BE" with no punctuation falls back to the
// b\.?\s?tech-style abbreviations or cgpa/gpa/bachelor.
const DEGREE = /\b(b\.?\s?tech|b\.\s?e\.?|m\.?\s?tech|mca|bca|b\.?\s?sc|m\.?\s?sc|mba|bachelor|master|ph\.?d|diploma|b\.?com|12th|10th|hsc|ssc|cgpa|gpa)\b/i;
// A negative signal for document types the headings+role+date heuristics alone
// mistake for a resume — an experience certificate names a company, a role and
// a date range in one sentence with no resume sections at all. 0 matches in the
// calibrated resumes (calibrateResumeSignals.js).
const CERTIFICATE_PHRASE = /\b(marks obtained|roll no\.?|this is to certify|statement of marks)\b/i;
const CERTIFICATE_PENALTY = 2;
// Correspondence markers: an offer letter, cover letter or experience letter
// addresses someone, closes with a valediction, or opens with its own stock
// phrasing, none of which a resume does. 0 matches in the calibrated resumes.
const LETTER_PHRASE = /\b(dear\s+(sir|madam|hiring|mr|ms|mrs|team|recruit)|to whom it may concern|yours\s+(sincerely|faithfully|truly)|sincerely,|we are pleased to offer|we confirm that|i am writing to)\b/i;
const LETTER_PENALTY = 2;
// An unfilled template's placeholder text ("[Your Name]", "Job Title, Company
// Name") — real resumes do not contain the literal words "job title" or
// "company name". 0 matches in the calibrated resumes; a penalty of 2 leaves a
// realistic placeholder template at score 3, so this one is 3.
const PLACEHOLDER_PHRASE = /\b(your\s?name|job title|company name|degree name|university name|month year|lorem ipsum)\b|\[[a-z ]{3,20}\]/i;
const PLACEHOLDER_PENALTY = 3;
const RESUME_MIN_SCORE = 3;
// More document types whose own vocabulary can pass as a resume: a payslip, a
// job description saved as a PDF, a college project report, an ID document
// (Aadhaar, PAN, voter ID, licence, passport) and a letter of appointment.
//
// Where a family may look. Two body phrases alone are not enough to refuse on,
// because resumes say all of these: a fresher's project "under the guidance of"
// plus a closing DECLARATION, personal details listing passport, Aadhaar and
// licence, a payroll executive's "payslips ... net pay", a recruiter's "job
// descriptions". What they do not carry is the other document's TITLE, so a
// family fires on:
//
// 1. Title-position evidence: one of the family's titles starts one of the
//    first TITLE_LINES non-empty lines, above the first resume heading. A
//    payslip, job post, project report, ID card or appointment letter names
//    itself there. A title refuses outright (TITLE_PENALTY is the whole
//    score): a document that says it is a payslip is not a resume, however
//    many resume headings its template has.
// 2. Body phrases, only when the document has no resume skeleton: two
//    distinct phrases of one family, and fewer than two of (a contact line in
//    the first 12 non-empty lines, 2+ resume headings, a dated entry). A
//    resume has at least two of the three; a job post has its contact at the
//    bottom and no dated entries.
//
// The calibrated resumes cannot vouch for any of this: they hold none of these
// phrases. resumeSignals.test.js holds a positive set
// (__fixtures__/resumeTexts.js) as well as the negative one.
//
// A resume can still have a title-like line near the top (a "Job Summary"
// heading, a government officer's "Government of India, Ministry of ..." line,
// a PhD header "Thesis on ..."), and a sidebar-first reading order can push its
// contact below line 12. So:
// - a FULL skeleton (all three parts) outweighs a title, when line 1 is a
//   name-shaped line that is not itself a title (otherwise a letterhead or a
//   report's title page would supply the contact part);
// - the skeleton's contact is a contact in the first 12 lines OR a contact
//   line directly below a name-shaped line anywhere (the candidate's own
//   name / contact block, wherever the reading order put it). A contact is
//   an email or a phone-length number, never a year range (hasContact).
//
// Known limit: a job post that never names itself ("Senior Backend Engineer /
// Northwind | careers@..."; "Posted: 12 Sep 2026"; "Position: ..."; "VACANCY -
// Accountant") still passes. Its company email near the top reads as the
// candidate's contact and any month-year as a dated entry, and it says nothing a
// resume does not. More body phrases are deliberately not added, because each one
// trades a missed job post for a refused resume. A structural signal (a candidate
// name above the contact block) is the direction if this needs closing.
const TITLE_LINES = 5;
const CONTACT_LINES = 12;
const TITLE_PENALTY = 7; // headingScore (3) + nonHeadingScore (4): the maximum.
// A name-shaped line: two to four capitalised words, optionally behind a
// "Dr."/"Mr."/"Mrs."/"Ms." prefix in any case, and not a company or a job
// title. The prefix spells out both cases because an i flag would also loosen
// [A-Z].
const NAME_LINE = /^(?:(?:[Dd][Rr]|[Mm][Rr][Ss]?|[Mm][Ss])\.?\s+)?[A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z.'-]*){1,3}$/;
const COMPANY_WORD = /\b(?:pvt|private|ltd|limited|inc|llp|llc|corp|corporation|company|labs?|technologies|solutions|logistics|retail|services|systems|bank|university|college|institute|school|department|ministry|government|govt)\b/i;
const NEGATIVE_FAMILIES = [
    {
        name: 'payslip',
        penalty: 3,
        titles: /^(?:pay\s?slip|salary\s+slip|pay\s+statement|salary\s+statement)\b/i,
        phrases: [/\bpay\s?slips?\b/i, /\bsalary\s+slips?\b/i, /\bnet\s+pay\b/i, /\bgross\s+earnings\b/i,
            /\btotal\s+deductions\b/i, /\bpay\s+period\b/i],
    },
    {
        name: 'jobPosting',
        penalty: 4,
        titles: /^(?:job\s+(?:description|summary|posting|opening|advertisement)|we(?:'|\u2019)?re\s+hiring|we\s+are\s+hiring|now\s+hiring)\b/i,
        phrases: [/\bjob\s+description\b/i, /\bwe\s+are\s+looking\s+for\b/i, /\babout\s+the\s+role\b/i,
            /\bwhat\s+you(?:'ll|\s+will)\s+do\b/i, /\bhow\s+to\s+apply\b/i, /\bapply\s+now\b/i, /\bjob\s+summary\b/i,
            /\bkey\s+responsibilities\b/i, /\binterested\s+candidates\b/i, /\bsend\s+(?:your|their)\s+(?:cv|resume)\b/i,
            /\brole\s+overview\b/i],
    },
    {
        name: 'projectReport',
        penalty: 3,
        titles: /^(?:an?\s+)?(?:(?:mini|major|minor|final\s+year|summer|industrial)\s+)?(?:project|internship|training|seminar)\s+report\b|^(?:an?\s+)?(?:thesis|dissertation)\s+(?:on|submitted)\b|^bona\s?fide\s+certificate\b/i,
        phrases: [/\bsubmitted\s+by\b/i, /\bbona\s?fide\b/i, /\bunder\s+the\s+(?:esteemed\s+)?guidance\s+of\b/i,
            /\bin\s+partial\s+fulfil+ment\b/i, /\bdeclaration\b/i, /\backnowledge?ments?\b/i],
    },
    {
        name: 'idDocument',
        penalty: 3,
        // Whole-line forms only for the bare words: "Passport No: ..." under a
        // seafarer's name is a resume field, "PASSPORT" alone is a document.
        titles: /^(?:government\s+of\s+india|govt\.?\s+of\s+india|income\s+tax\s+department|election\s+commission|unique\s+identification\s+authority|republic\s+of\s+india)\b|^(?:passport|driving\s+licen[cs]e|aadhaa?r(?:\s+card)?|identity\s+card)$/i,
        phrases: [/\baadhaa?r\b/i, /\buidai\b/i, /\bunique\s+identification\s+authority\b/i,
            /\bincome\s+tax\s+department\b/i, /\bpermanent\s+account\s+number\b/i, /\belection\s+commission\b/i,
            /\bdriving\s+licen[cs]e\b/i, /\bpassport\s+(?:no|number)\b/i],
    },
    {
        // Appointment/offer/experience letters. LETTER_PHRASE above catches the
        // ones that say "Dear ..." or "Sincerely"; this catches the title.
        name: 'letter',
        penalty: 2,
        titles: /^(?:(?:offer|appointment|experience|relieving|joining|confirmation)(?:\s+(?:and|&|cum)\s+\w+)?\s+letter|offer\s+of\s+(?:employment|appointment)|letter\s+of\s+(?:offer|appointment|intent))\b/i,
        phrases: [],
    },
];

const RESUME_HEADING_LINE = new RegExp(HEADING.source, 'i');

// The lines a title can sit on: the first TITLE_LINES non-empty lines, cut at
// the first resume heading so "Job Description:" under EXPERIENCE is a label.
// A line that is a family title is read as one even when it also starts like
// a resume heading ("INTERNSHIP REPORT" begins with "internship").
function titledFamilies(lines) {
    const titled = new Set();
    for (const raw of lines.slice(0, TITLE_LINES)) {
        const line = raw.replace(/^[^A-Za-z]+/, '');
        const families = NEGATIVE_FAMILIES.filter((family) => family.titles.test(line));
        if (families.length === 0 && RESUME_HEADING_LINE.test(line)) break;
        for (const family of families) titled.add(family.name);
    }
    return titled;
}

// The skeleton's contact is a real one: an email, or a 10-15 digit phone run
// that is not a year range. CONTACT above also matches "2019 - 2023", which
// would let a report's education line stand in for a contact.
const EMAIL_ANYWHERE = /[\w.+-]+@[\w-]+\.[\w.]+/;
const PHONE_RUN = /\+?\(?\d[\d\s().-]{8,}\d/g;
const YEAR_RANGE = /(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}/;
function hasContact(line) {
    if (EMAIL_ANYWHERE.test(line)) return true;
    return (line.match(PHONE_RUN) || []).some((run) => {
        const digits = run.replace(/\D/g, '').length;
        return digits >= 10 && digits <= 15 && !YEAR_RANGE.test(run);
    });
}

function isNameLine(line) {
    return NAME_LINE.test(line) && !COMPANY_WORD.test(line) && !new RegExp(ROLE_WORD.source, 'i').test(line)
        && !RESUME_HEADING_LINE.test(line);
}

// A job post's letterhead email, a report's student email and an offer letter's
// HR email are each "a contact in the first 12 lines", so a skeleton outweighs a
// title only when the document opens with a name-shaped line that is not itself a
// family title: the candidate's own header.
function negativeFamilies(text, { lines, skeleton, fullSkeleton }) {
    const opensWithName = lines.length > 0 && isNameLine(lines[0].replace(/^[^A-Za-z]+/, ''))
        && titledFamilies(lines.slice(0, 1)).size === 0;
    const titled = fullSkeleton && opensWithName ? new Set() : titledFamilies(lines);
    const matched = [];
    let penalty = 0;
    for (const family of NEGATIVE_FAMILIES) {
        if (titled.has(family.name)) {
            matched.push(family.name);
            penalty += TITLE_PENALTY;
            continue;
        }
        if (skeleton) continue;
        const hits = family.phrases.filter((phrase) => phrase.test(text)).length;
        if (hits >= 2) {
            matched.push(family.name);
            penalty += family.penalty;
        }
    }
    return { matched, penalty };
}

// extract.js keeps a leading "| " on a line that opened with an icon glyph; a
// heading behind an icon is still a heading.
const LEAD_DELIMITER = /^[ \t]*\|[ \t]*/gm;

function resumeSignals(text) {
    const t = String(text || '').replace(LEAD_DELIMITER, '');
    const headings = new Set([...t.matchAll(HEADING)].map((m) => m[1].toLowerCase())).size;
    const dates = (t.match(DATE_RANGE) || []).length;
    const contact = CONTACT.test(t);
    const roles = (t.match(ROLE_WORD) || []).length;
    const degree = DEGREE.test(t);
    const certificateLike = CERTIFICATE_PHRASE.test(t);
    const letterLike = LETTER_PHRASE.test(t);
    const placeholderLike = PLACEHOLDER_PHRASE.test(t);
    const headingScore = Math.min(headings, 3);
    const nonHeadingScore = (dates >= 2 ? 1 : 0) + (contact ? 1 : 0) + (roles >= 1 ? 1 : 0) + (degree ? 1 : 0);
    const lines = t.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const contactTop = lines.slice(0, CONTACT_LINES).some(hasContact);
    const nameThenContact = lines.some((line, i) => i > 0 && hasContact(line) && isNameLine(lines[i - 1]));
    const parts = [contactTop || nameThenContact, headings >= 2, dates >= 1].filter(Boolean).length;
    const negatives = negativeFamilies(t, { lines, skeleton: parts >= 2, fullSkeleton: parts === 3 });
    const score = Math.max(0, headingScore + nonHeadingScore
        - (certificateLike ? CERTIFICATE_PENALTY : 0)
        - (letterLike ? LETTER_PENALTY : 0)
        - (placeholderLike ? PLACEHOLDER_PENALTY : 0)
        - negatives.penalty);
    // Headings alone (an unfilled template) must not pass: require at least one
    // signal beyond section headings, on top of the overall RESUME_MIN_SCORE gate.
    const isResume = score >= RESUME_MIN_SCORE && nonHeadingScore >= 1;
    return { score, headings, dates, contact, roles, degree, negatives: negatives.matched, isResume,
        reason: isResume ? '' : 'This file does not look like a resume: no experience, education or skills sections were found.' };
}
module.exports = { resumeSignals, RESUME_MIN_SCORE };
