const test = require('node:test');
const assert = require('node:assert/strict');

const { checkIngestionIntegrity, detectUnsupportedLanguage, hiddenTextFindingsAt } = require('./integrityGate');

const ENGLISH_RESUME_TEXT = 'Experienced software engineer named Muller working at a mid-size company '
    + 'in Zurich, building scalable backend systems with Node.js and PostgreSQL for five years, '
    + 'leading a small team and shipping production services end to end.';

const HINDI_RESUME_TEXT = 'मैंने पांच वर्षों तक सॉफ्टवेयर इंजीनियर के रूप में काम किया है और मैंने बैकएंड '
    + 'सिस्टम विकसित किए हैं जो स्केलेबल और विश्वसनीय हैं। मैंने एक छोटी टीम का नेतृत्व किया।';

const ENGLISH_RESUME_WITH_DEVANAGARI_NAME = 'Experienced Software Engineer. Name: प्रिया शर्मा. '
    + 'Worked at a technology company for five years building backend systems and REST APIs '
    + 'for enterprise clients across India and the United States, leading code reviews.';

test('detectUnsupportedLanguage does not flag an English resume', () => {
    assert.equal(detectUnsupportedLanguage(ENGLISH_RESUME_TEXT), null);
});

test('detectUnsupportedLanguage flags a resume written mostly in Hindi', () => {
    const finding = detectUnsupportedLanguage(HINDI_RESUME_TEXT);
    assert.ok(finding);
    assert.equal(finding.code, 'LANGUAGE_UNSUPPORTED');
    assert.match(finding.reason, /English/);
});

test('detectUnsupportedLanguage does not flag an English resume with a name in Devanagari', () => {
    // A bias risk: a candidate's own name should never be what trips a language
    // gate on an otherwise-English document.
    assert.equal(detectUnsupportedLanguage(ENGLISH_RESUME_WITH_DEVANAGARI_NAME), null);
});

test('detectUnsupportedLanguage stays silent on too little text to judge a dominant script', () => {
    assert.equal(detectUnsupportedLanguage('नमस्ते'), null);
});

test('checkIngestionIntegrity does NOT refuse hidden text (it is routed to review instead)', () => {
    // Measured on 236 resumes, 14 (~6%) carry a HIGH-severity finding under this
    // heuristic, overwhelmingly ordinary template artefacts, not adversarial
    // stuffing. Refusing at ingestion on this signal would turn away legitimate
    // candidates, so callers record the finding (see hiddenTextFindingsAt below)
    // and it becomes a scoring-time review flag instead (screeningRunner.js's
    // scanIntegrity).
    const result = checkIngestionIntegrity({
        text: ENGLISH_RESUME_TEXT,
        styledRuns: [
            { text: 'Visible text.', fontSize: 12, page: 1, color: '#000000' },
            { text: 'invisible stuffed keyword', fontSize: 12, page: 1, color: '#ffffff' },
        ],
    });
    assert.equal(result, null);
});

test('checkIngestionIntegrity refuses an unsupported-language resume with no hidden text', () => {
    const result = checkIngestionIntegrity({ text: HINDI_RESUME_TEXT, styledRuns: [] });
    assert.equal(result.code, 'LANGUAGE_UNSUPPORTED');
});

test('checkIngestionIntegrity returns null for a clean English resume', () => {
    const result = checkIngestionIntegrity({
        text: ENGLISH_RESUME_TEXT,
        styledRuns: [{ text: ENGLISH_RESUME_TEXT, fontSize: 12, page: 1, color: '#000000' }],
    });
    assert.equal(result, null);
});

test('checkIngestionIntegrity tolerates missing styledRuns', () => {
    assert.equal(checkIngestionIntegrity({ text: ENGLISH_RESUME_TEXT }), null);
});

test('a resume whose colour could not be read is not refused for that alone', () => {
    // "We could not check" is a real and different answer from "we checked and
    // found nothing", and the extractor says which it is -- but it is deliberately
    // NOT a refusal: it depends on the tool that produced the PDF, so refusing
    // would turn away many ordinary CVs. The signal travels as a warning and
    // routes to a human at screening instead.
    const result = checkIngestionIntegrity({
        text: ENGLISH_RESUME_TEXT,
        styledRuns: [{ text: 'Something.', fontSize: 10, page: 1, color: null }],
    });
    assert.equal(result, null);
});

test('a tiny-font keyword dump on a colour-indeterminate page does not refuse (still flagged, see hiddenTextFindingsAt)', () => {
    // The half of hidden-text detection that needs no colour keeps working on
    // exactly the pages where colour failed -- "colour is unknown" must not
    // quietly become "nothing is checked". It still finds it (checked via
    // hiddenTextFindingsAt below); it just does not refuse for it.
    const result = checkIngestionIntegrity({
        text: ENGLISH_RESUME_TEXT,
        styledRuns: [
            { text: 'Ordinary visible line.', fontSize: 11, page: 1, color: null },
            { text: 'kubernetes kafka terraform spark', fontSize: 1.5, page: 1, color: null },
        ],
    });
    assert.equal(result, null);
});

test('checkIngestionIntegrity is unaffected when colour correlated normally', () => {
    const result = checkIngestionIntegrity({
        text: ENGLISH_RESUME_TEXT,
        styledRuns: [{ text: ENGLISH_RESUME_TEXT, fontSize: 12, page: 1, color: '#000000' }],
    });
    assert.equal(result, null);
});

// ── hiddenTextFindingsAt ─────────────────────────────────────────────────────

test('hiddenTextFindingsAt finds a tiny-font keyword dump for the caller to persist', () => {
    const findings = hiddenTextFindingsAt({
        styledRuns: [
            { text: 'Visible text.', fontSize: 12, page: 1, color: '#000000' },
            { text: 'invisible stuffed keyword', fontSize: 1, page: 1 },
        ],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].type, 'hidden_text_tiny');
});

test('hiddenTextFindingsAt returns an empty array for a clean resume, not a refusal', () => {
    assert.deepEqual(
        hiddenTextFindingsAt({ styledRuns: [{ text: 'Ordinary line', fontSize: 12, color: '#000000' }] }),
        []
    );
});

test('hiddenTextFindingsAt tolerates missing styledRuns', () => {
    assert.deepEqual(hiddenTextFindingsAt({}), []);
    assert.deepEqual(hiddenTextFindingsAt(), []);
});
