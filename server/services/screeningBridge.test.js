const test = require('node:test');
const assert = require('node:assert/strict');
const PDFDocument = require('pdfkit');

const { extractResumeText, extractResumeWithStyles, parseApplicantResume } = require('./screeningBridge');
const { hiddenTextFindingsAt } = require('./ingestion/integrityGate');

/**
 * Hidden-text detection must run on every upload path, and the entry point
 * every one of them calls first is screeningBridge's own extraction. Every
 * upload controller is a thin wrapper around extractResumeWithStyles +
 * hiddenTextFindingsAt, so proving the finding survives THIS seam covers the
 * part they share.
 *
 * Real PDFs via pdfkit (not text renamed to .pdf), the same pattern as
 * services/ingestion/pdf.test.js.
 */
function renderPdf(lines) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 54 });
        const chunks = [];
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        doc.font('Helvetica').fontSize(12);
        for (const [color, text, fontSize] of lines) {
            if (fontSize) doc.fontSize(fontSize);
            doc.fillColor(color).text(text);
            if (fontSize) doc.fontSize(12);
        }
        doc.end();
    });
}

const NORMAL_RESUME_LINES = [
    ['#000000', 'Priya Sample'],
    ['#000000', 'Backend Engineer'],
    ['#000000', 'EXPERIENCE'],
    ['#000000', 'Example Corp — Backend Engineer, Jan 2019 to present'],
    ['#000000', 'Owned the payments reconciliation service end to end.'],
    ['#000000', 'EDUCATION'],
    ['#000000', 'Example Institute of Technology, B.Tech Computer Science, 2018'],
    ['#000000', 'SKILLS'],
    ['#000000', 'Node.js, PostgreSQL, Docker'],
];

test('a normal synthetic resume: no hidden text, extractResumeWithStyles returns real styledRuns', async () => {
    const buffer = await renderPdf(NORMAL_RESUME_LINES);
    const result = await extractResumeWithStyles(buffer, 'normal.pdf');

    assert.match(result.text, /Priya Sample/);
    assert.ok(Array.isArray(result.styledRuns) && result.styledRuns.length > 0, 'a real PDF has styled runs');

    const findings = hiddenTextFindingsAt({ styledRuns: result.styledRuns, backgroundColor: result.backgroundColor });
    assert.deepEqual(findings, [], 'a normal resume must not be flagged');
});

test('a resume with a white-on-white keyword block: extractResumeWithStyles surfaces it via hiddenTextFindingsAt', async () => {
    const buffer = await renderPdf([
        ...NORMAL_RESUME_LINES,
        ['#ffffff', 'kubernetes kafka terraform spark distributed-systems machine-learning'],
    ]);
    const result = await extractResumeWithStyles(buffer, 'stuffed.pdf');

    const findings = hiddenTextFindingsAt({ styledRuns: result.styledRuns, backgroundColor: result.backgroundColor });
    assert.ok(findings.length > 0, 'the white-on-white block must be found');
    assert.ok(findings.some((f) => f.type === 'hidden_text_color'));
});

test('a resume with a 1pt keyword block: extractResumeWithStyles surfaces it via hiddenTextFindingsAt', async () => {
    const buffer = await renderPdf([
        ...NORMAL_RESUME_LINES,
        ['#000000', 'kubernetes kafka terraform spark distributed-systems machine-learning', 1],
    ]);
    const result = await extractResumeWithStyles(buffer, 'tiny-font.pdf');

    const findings = hiddenTextFindingsAt({ styledRuns: result.styledRuns, backgroundColor: result.backgroundColor });
    assert.ok(findings.length > 0, 'the 1pt block must be found');
    assert.ok(findings.some((f) => f.type === 'hidden_text_tiny'));
});

test('extractResumeText keeps returning plain text only, unaffected by the styles seam', async () => {
    const buffer = await renderPdf(NORMAL_RESUME_LINES);
    const text = await extractResumeText(buffer, 'normal.pdf');
    assert.equal(typeof text, 'string');
    assert.match(text, /Priya Sample/);
});

test('extractResumeWithStyles keeps the not-a-resume gate order: it runs before any hidden-text check', async () => {
    const buffer = await renderPdf([['#000000', 'lorem ipsum dolor sit amet']]);
    await assert.rejects(
        () => extractResumeWithStyles(buffer, 'not-a-resume.pdf'),
        (err) => {
            assert.equal(err.code, 'NOT_A_RESUME');
            return true;
        }
    );
});

test('the form gets the title and the company the right way round for "Title, Company" over its dates', async () => {
    const roles = async (...headers) => {
        const jobs = headers.flatMap((h, i) => [h, `Jan ${2021 - 3 * i} - Dec ${2023 - 3 * i}`, '• Built payment services used by forty teams and kept them running in production.']);
        const text = ['Asha Sample', 'asha@example.com', '', 'EXPERIENCE', ...jobs, '', 'EDUCATION', 'B.Tech Computer Science, Example University, 2014', '', 'SKILLS', 'Node.js, PostgreSQL, Docker'].join('\n');
        return (await parseApplicantResume(text)).experience.map((e) => [e.role, e.company]);
    };
    assert.deepEqual(await roles('Senior Backend Engineer, Example Retail', 'Developer, Acme'), [['Senior Backend Engineer', 'Example Retail'], ['Developer', 'Acme']]);
    assert.deepEqual(await roles('Example Retail — Backend Engineer'), [['Backend Engineer', 'Example Retail']], 'already right');
    // A specialty or a city after the comma is not an employer.
    for (const header of ['Officer, Core Banking Support', 'Software Engineer, Pune']) {
        assert.doesNotMatch((await roles(header))[0][1], /Core Banking|Pune/, header);
    }
});
