const test = require('node:test');
const assert = require('node:assert/strict');

const { maskResume, maskFacts, maskForInterview, firstNameOf, unmask, NAME_TOKEN } = require('./piiMask');

const RESUME = [
    'Priya Sharma',
    'priya.sharma@example.com | +91 98765 43210 | linkedin.com/in/priyasharma',
    'EXPERIENCE',
    'Zenith Payments — Senior Backend Engineer (Jan 2020 - Present)',
    'Priya owned the payments settlement service handling production traffic in 2020-2023.',
].join('\n');

test('masks name, email, phone and profile URL; keeps work content', () => {
    const { masked, map } = maskResume(RESUME, { candidateName: 'Priya Sharma' });
    assert.equal(masked.includes('Priya'), false);
    assert.equal(masked.includes('Sharma'), false);
    assert.equal(masked.includes('priya.sharma@example.com'), false);
    assert.equal(masked.includes('98765'), false);
    assert.equal(masked.includes('linkedin.com/in/priyasharma'), false);
    assert.ok(masked.includes(NAME_TOKEN));
    assert.ok(masked.includes('[email]') && masked.includes('[phone]') && masked.includes('[link]'));
    // Work content survives.
    assert.ok(masked.includes('payments settlement service'));
    assert.ok(masked.includes('Zenith Payments'));
    // Date range is NOT mistaken for a phone number.
    assert.ok(masked.includes('2020-2023'));
    assert.equal(map[NAME_TOKEN], 'Priya Sharma');
});

test('unmask restores only the reversible name token, not redactions', () => {
    const { masked, map } = maskResume(RESUME, { candidateName: 'Priya Sharma' });
    const restored = unmask({ quote: masked, note: `${NAME_TOKEN} owned the service` }, map);
    assert.ok(restored.note.includes('Priya Sharma'));
    // Email/phone stay redacted after unmask (one-way).
    assert.equal(restored.quote.includes('priya.sharma@example.com'), false);
});

test('unmask walks nested arrays and objects', () => {
    const map = { [NAME_TOKEN]: 'Jordan Rivera' };
    const out = unmask({ results: [{ candidate_name: NAME_TOKEN, matches: [{ q: `${NAME_TOKEN} shipped X` }] }] }, map);
    assert.equal(out.results[0].candidate_name, 'Jordan Rivera');
    assert.equal(out.results[0].matches[0].q, 'Jordan Rivera shipped X');
});

test('maskFacts masks name and strips contact fields', () => {
    const map = {};
    const out = maskFacts({ name: 'Priya Sharma', email: 'p@example.com', phone: '999', work_experience: [{ company: 'Zenith' }] }, map);
    assert.equal(out.name, NAME_TOKEN);
    assert.equal('email' in out, false);
    assert.equal('phone' in out, false);
    assert.deepEqual(out.work_experience, [{ company: 'Zenith' }]);
    assert.equal(map[NAME_TOKEN], 'Priya Sharma');
});

test('no candidate name provided: still redacts contact details, empty map', () => {
    const { masked, map } = maskResume('Call me at +1 555 123 4567 or a@b.com', {});
    assert.ok(masked.includes('[phone]') && masked.includes('[email]'));
    assert.deepEqual(map, {});
});

test('never throws on malformed input', () => {
    for (const bad of [null, undefined, 42, {}]) {
        assert.doesNotThrow(() => maskResume(bad, {}));
        assert.doesNotThrow(() => unmask(bad, { [NAME_TOKEN]: 'X' }));
    }
});

// ── Institution + address, wired in from compliance/pii.js's demographic level ──
//
// `education[].institution` must be redacted in both the raw resume text and the
// facts payload. It is the proxy risk proxyScanner.js flags for a RECRUITER writing a
// rule on institution tier, just one layer earlier: a model that can still read "IIT
// Bombay" in the text can gate on it silently, with no rule anywhere to catch it.

const RESUME_WITH_INSTITUTION = [
    'Meera Raghavan',
    'meera.raghavan@example.com | +91 90000 00014',
    'Address: 12, MG Road, Bengaluru 560001',
    'EDUCATION',
    'B.Tech, IIT Bombay, 2020',
    'EXPERIENCE',
    'Zenith Payments — Senior Backend Engineer (Jan 2021 - Present)',
    'Owned the settlement service, processing 40M transactions a month.',
].join('\n');

test('institution name is redacted from the resume text, one-way', () => {
    const { masked, map } = maskResume(RESUME_WITH_INSTITUTION, {
        candidateName: 'Meera Raghavan',
        institutions: ['IIT Bombay'],
    });
    assert.equal(masked.includes('IIT Bombay'), false);
    assert.match(masked, /\[institution\]/i);
    assert.equal(Object.values(map).includes('IIT Bombay'), false,
        'one-way like phone/email -- never in the reversible map');
    // The work content must survive.
    assert.match(masked, /40M transactions/);
});

test('an institution string absent from the text does not error, and the backstop still catches what IS present', () => {
    const { masked } = maskResume(RESUME_WITH_INSTITUTION, {
        candidateName: 'Meera Raghavan',
        institutions: ['Some Other College'],
    });
    // The passed-in string was never in the text, so it changes nothing by itself.
    assert.equal(masked.includes('Some Other College'), false);
    // IIT Bombay IS still redacted here -- not because it was in the `institutions`
    // list (it wasn't), but because the generic backstop (redactInstitutionBackstop)
    // recognizes institution-shaped text on its own, so a parser miss does not leave
    // an institution in plain sight.
    assert.equal(masked.includes('IIT Bombay'), false);
    assert.match(masked, /\[institution\]/i);
});

test('address and PIN code are redacted from the resume text', () => {
    const { masked } = maskResume(RESUME_WITH_INSTITUTION, { candidateName: 'Meera Raghavan' });
    assert.equal(masked.includes('MG Road'), false);
    assert.equal(masked.includes('560001'), false);
});

test('maskFacts blanks the institution but keeps degree and year', () => {
    const facts = {
        name: 'Meera Raghavan',
        education: [{ institution: 'IIT Bombay', degree: 'B.Tech', year: 2020 }],
    };
    const masked = maskFacts(facts, { [NAME_TOKEN]: 'Meera Raghavan' });
    assert.equal(masked.education[0].institution, '[INSTITUTION]');
    assert.equal(masked.education[0].degree, 'B.Tech');
    assert.equal(masked.education[0].year, 2020);
});

test('maskFacts keeps the reversible NAME_TOKEN after delegating to redactFacts', () => {
    // redactFacts independently sets `.name` to '[REDACTED CANDIDATE]' at the
    // demographic level -- but on a COPY of its input, never the original, so it
    // cannot touch the NAME_TOKEN maskFacts already set. Pinned directly rather
    // than trusted by inspection, since the two functions' contracts are easy to
    // misread as conflicting.
    const facts = { name: 'Meera Raghavan', education: [{ institution: 'IIT Bombay' }] };
    const map = {};
    const masked = maskFacts(facts, map);
    assert.equal(masked.name, NAME_TOKEN);
    assert.equal(map[NAME_TOKEN], 'Meera Raghavan');
    assert.equal(unmask(masked.name, map), 'Meera Raghavan');
});

test('maskFacts is unaffected when there is no education array', () => {
    const masked = maskFacts({ name: 'Jane Doe' }, {});
    assert.equal(masked.name, NAME_TOKEN);
    assert.equal(masked.education, undefined);
});

// ── A trailing \b cannot match after a `)` or `.` ───────────────────────────
//
// The closing `\b` in `new RegExp('\\b' + name + '\\b')` requires a transition
// between a word char and a non-word char. When the institution string itself
// ENDS in a non-word char (a trailing parenthesised year, or a trailing period
// from a parser that glued the next sentence onto the institution field), the
// character right before the boundary position is already non-word, so if the
// text that follows is also non-word (a space, a newline, end of string) there
// is no transition and `\b` never matches -- the institution ships verbatim.
// The examples below are synthetic, in the shapes the parser produces.

test('institution ending in a trailing parenthesised year is redacted (real parsed shape)', () => {
    const text = [
        'EDUCATION',
        'B.Com, Northfield University (Full-time), 2015',
        'EXPERIENCE',
        'Handled correspondence MBA coursework alongside a full-time role.',
    ].join('\n');
    const { masked } = maskResume(text, {
        candidateName: '',
        institutions: ['Northfield University (Full-time)'],
    });
    assert.equal(masked.includes('Northfield University (Full-time)'), false);
    assert.match(masked, /\[institution\]/i);
});

test('institution string with a trailing period (parser glued the next clause on) is redacted', () => {
    const text = [
        'EDUCATION',
        'M.S. — Example Institute of Technology. Concentration in communications and networking.',
    ].join('\n');
    const { masked } = maskResume(text, {
        candidateName: '',
        institutions: ['Example Institute of Technology. Concentration in communications and networking.'],
    });
    assert.equal(masked.includes('Example Institute of Technology'), false);
});

// ── Generic institution backstop when the parser found nothing ─────────────
//
// The parser's own section/line heuristics can find NO institution string at all
// (a nonstandard heading, an em-dash-joined line the education splitter does not
// expect) even though an institution is plainly present in the text --
// `institutions` arrives empty, so the specific-string loop above has nothing to
// redact against. The backstop must catch this without being told the
// institution's name in advance.

test('institution-shaped text is redacted even when the parser found no institution at all', () => {
    const text = [
        'EDUCATION',
        'Savitribai Phule Pune University',
        'B.Tech, Computer Engineering, 2021',
    ].join('\n');
    // institutions: [] -- exactly what the pipeline passes when the parser struck out.
    const { masked } = maskResume(text, { candidateName: '', institutions: [] });
    assert.equal(masked.includes('Savitribai Phule Pune University'), false);
    assert.match(masked, /\[institution\]/i);
    // Degree/subject/year are not education-institution identifiers -- they survive.
    assert.match(masked, /B\.Tech/);
    assert.match(masked, /2021/);
});

test('backstop also catches a second institution the parser missed on a resume where it found one', () => {
    // Two education lines for which the parser returns institutions: [], so both
    // must be caught by the backstop alone.
    const text = [
        'EDUCATION',
        'B.Sc. Statistics — Northfield University, Hyderabad (2016 - 2019)',
        'Scaler Academy, Backend Engineering & System Design (2022 - 2023)',
    ].join('\n');
    const { masked } = maskResume(text, { candidateName: '', institutions: [] });
    assert.equal(masked.includes('Northfield University'), false);
    assert.equal(masked.includes('Scaler Academy'), false);
});

test('backstop is a no-op on text with no institution-shaped line', () => {
    const text = 'EXPERIENCE\nOwned the settlement service, processing 40M transactions a month.';
    const { masked } = maskResume(text, { candidateName: '', institutions: [] });
    assert.equal(masked, text);
});

test('backstop does not fire on the bare generic word "institution" with no proper-name keyword', () => {
    // The resume text literally says "No institution, field, or dates given". The
    // bare word "institution" is a common noun here, not part of a name. A keyword
    // list that treats the bare word as institution-shaped would redact "No" as if it
    // were a college name and leave the sentence reading as though something WAS found
    // and hidden, when the resume says the opposite.
    const text = 'EDUCATION\nB.A. (unspecified) — No institution, field, or dates given.';
    const { masked } = maskResume(text, { candidateName: '', institutions: [] });
    assert.equal(masked, text);
});

// ── maskFacts must scrub free text INSIDE structured facts ─────────────────
//
// Blanking the top-level identity fields (name/email/phone/...) is not enough:
// work_experience[].description and projects[].description are free text a
// candidate writes themselves, which commonly carries a personal profile URL,
// email or phone.

test('maskFacts scrubs a profile URL out of a project description', () => {
    const facts = {
        name: 'Karan Sample',
        projects: [{ name: 'Portfolio site', description: 'See my full case study at behance.net/karansample for details.' }],
    };
    const out = maskFacts(facts, {});
    assert.equal(out.projects[0].description.includes('behance.net/karansample'), false);
    assert.match(out.projects[0].description, /\[link\]/);
    // Non-identifying content survives.
    assert.match(out.projects[0].description, /case study/);
});

test('maskFacts scrubs an email and phone out of a work_experience description', () => {
    const facts = {
        name: 'Priya Sharma',
        work_experience: [{
            company: 'Zenith Payments',
            description: 'Reach references at priya.sharma@example.com or +91 98765 43210 for verification.',
        }],
    };
    const out = maskFacts(facts, {});
    assert.equal(out.work_experience[0].description.includes('priya.sharma@example.com'), false);
    assert.equal(out.work_experience[0].description.includes('98765'), false);
    assert.match(out.work_experience[0].description, /\[email\]/);
    assert.match(out.work_experience[0].description, /\[phone\]/);
});

test('maskFacts never mutates the caller\'s original facts object', () => {
    const original = {
        name: 'Priya Sharma',
        work_experience: [{ company: 'Zenith', description: 'Contact me at p@example.com anytime.' }],
    };
    const snapshotDescription = original.work_experience[0].description;
    maskFacts(original, {});
    assert.equal(original.work_experience[0].description, snapshotDescription);
});

test('maskFacts leaves work_experience/projects descriptions with no PII untouched', () => {
    const facts = {
        name: 'Priya Sharma',
        work_experience: [{ company: 'Zenith', description: 'Owned the settlement service handling 40M transactions.' }],
        projects: [{ name: 'X', description: 'Built a rate limiter used across three teams.' }],
    };
    const out = maskFacts(facts, {});
    assert.equal(out.work_experience[0].description, 'Owned the settlement service handling 40M transactions.');
    assert.equal(out.projects[0].description, 'Built a rate limiter used across three teams.');
});

// ── Mask institution NAMES, not whole lines ─────────────────────────────────
//
// A proper-noun institution name is capitalised; ordinary lowercase prose that
// mentions a college or institute in passing ("my college hostel") is not, and
// must survive.

test('achievement prose that mentions a college is not masked', () => {
    const { maskResume } = require('./piiMask');
    for (const s of ['Built an app used by 300 students at my college hostel.', 'Won the best project award at our college fest.']) {
        assert.equal(maskResume(s, { candidateName: 'A B', institutions: [] }).masked, s);
    }
});
test('capitalised institution names are still masked by the backstop', () => {
    const { maskResume } = require('./piiMask');
    assert.equal(maskResume('B.E. Computer Science, R.V. College of Engineering, 2018', { candidateName: 'A B' }).masked, 'B.E. Computer Science, [institution], 2018');
    assert.equal(maskResume('M.Tech, IIT Bombay, 2009', { candidateName: 'A B' }).masked, 'M.Tech, [institution], 2009');
});

test('the institution backstop never crosses a blank line into the degree line above or the year line below', () => {
    const { maskResume } = require('./piiMask');
    // A layout where the parser finds no institution string, so the backstop is the
    // only thing that runs on this text. Values are synthetic.
    const text = 'EDUCATION\n\nB.E. Mechanical Engineering\n\nRiverside State University\n\n2014 – 2018';
    assert.equal(
        maskResume(text, { candidateName: 'A B' }).masked,
        'EDUCATION\n\nB.E. Mechanical Engineering\n\n[institution]\n\n2014 – 2018',
    );
});

test('a name that wraps across a single line break is still masked as one institution', () => {
    const { maskResume } = require('./piiMask');
    assert.equal(
        maskResume('B.Tech, Riverside\nInstitute of Technology, 2017', { candidateName: 'A B' }).masked,
        'B.Tech, [institution], 2017',
    );
    assert.equal(
        maskResume('B.Tech, Lakeview Institute of\nTechnology, 2017', { candidateName: 'A B' }).masked,
        'B.Tech, [institution], 2017',
    );
});

// ── The backstop must not cross a SINGLE `\n` either, not just
// a blank line. DOCX text (docx.js htmlToText) ends every paragraph with one
// `\n`, never a blank line, and a TXT resume can lay an institution
// line and the degree line below it exactly one `\n` apart. ───────────────────

test('the institution backstop does not cross a single line break either (DOCX-shaped layout)', () => {
    const { maskResume } = require('./piiMask');
    // Same layout as the blank-line test above, but as DOCX paragraphs arrive
    // (docx.js's htmlToText separates every paragraph with exactly one `\n`,
    // never a blank line). Values are synthetic.
    const text = 'EDUCATION\nB.E. Mechanical Engineering\nRiverside State University\n2014 – 2018';
    assert.equal(
        maskResume(text, { candidateName: 'A B' }).masked,
        'EDUCATION\nB.E. Mechanical Engineering\n[institution]\n2014 – 2018',
    );
});

test('an institution-then-degree line one `\\n` apart keeps the degree line', () => {
    const { maskResume } = require('./piiMask');
    // The institution name is followed, one `\n`
    // later, by a "B.Tech ..." degree line. The backstop must redact only the
    // institution name, never reach into the line below it.
    const text = 'Indian Institute of Technology Bombay\nB.Tech Electrical Engineering, 2019';
    assert.equal(
        maskResume(text, { candidateName: 'A B' }).masked,
        '[institution]\nB.Tech Electrical Engineering, 2019',
    );
});

test('an acronym institution followed by a blank line and a capitalised heading is not swallowed', () => {
    const { maskResume } = require('./piiMask');
    const text = 'BITS Pilani\n\nB.E. (Hons.) Computer Science';
    assert.equal(
        maskResume(text, { candidateName: 'A B' }).masked,
        '[institution]\n\nB.E. (Hons.) Computer Science',
    );
});

test('interview prompts keep the first name and the work, and lose contact details and ID numbers', () => {
    const text = [RESUME, 'Address: 14 Lake View Road, Pune 411001', 'PAN: ABCDE1234F  Passport: K1234567  Aadhaar: 2345 6789 0123'].join('\n');
    const masked = maskForInterview(text, { candidateName: 'Priya Sharma' });
    for (const secret of ['Sharma', 'priya.sharma@example.com', '98765', 'linkedin.com/in', 'Lake View', 'ABCDE1234F', 'K1234567', '6789', NAME_TOKEN]) {
        assert.equal(masked.includes(secret), false, secret);
    }
    assert.ok(masked.startsWith('Priya\n'));
    assert.ok(masked.includes('payments settlement service') && masked.includes('Jan 2020 - Present'));
    assert.equal(maskForInterview(masked, { candidateName: 'Priya Sharma' }), masked, 'masking twice changes nothing');
    assert.equal(maskForInterview(null), '');
    assert.equal(firstNameOf('  Meera  Raghavan '), 'Meera');
});
