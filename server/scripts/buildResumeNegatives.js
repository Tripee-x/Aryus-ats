// Usage: node scripts/buildResumeNegatives.js [outDir]
//
// Renders a set of documents that are not resumes to PDF with pdfkit, including a second
// wording of the experience letter and of the blank template. Every document is
// fictional: invented names, account numbers and an invented ID number. Writes to outDir
// (default: a fresh temp directory under os.tmpdir()) so calibrateResumeSignals.js can be
// re-run against a set that can be rebuilt at any time.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const PDFDocument = require('pdfkit');

function renderPdf(text) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 54 });
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        doc.font('Helvetica').fontSize(11).text(text);
        doc.end();
    });
}

const DOCS = {
    'N1-experience-certificate.pdf': 'EXPERIENCE CERTIFICATE\nThis is to certify that Priya Kulkarni worked '
        + 'with Bluewave Retail Pvt Ltd from June 2021 to March 2024 as a Sales Associate. During this '
        + 'period her conduct and performance were found satisfactory. This certificate is issued upon '
        + 'her request for whatever purpose it may serve.',
    'N1b-experience-letter-no-certify-phrase.pdf': 'Bluewave Retail Pvt Ltd\n\nEXPERIENCE LETTER\n\n'
        + 'To whom it may concern\n\nWe confirm that Priya Kulkarni was employed with Bluewave Retail '
        + 'Pvt Ltd from June 2021 to March 2024 as a Sales Associate in our Pune store. During her '
        + 'tenure her conduct and performance were found satisfactory. We wish her success in her '
        + 'future endeavours.\n\nFor verification write to hr@bluewave.example\n\nAuthorised Signatory',
    'N2-marksheet.pdf': 'STATEMENT OF MARKS\nBoard of Secondary Education\nCandidate: Rohan Deshmukh   '
        + 'Roll No: 220145\nSubject          Marks Obtained   Maximum Marks\nEnglish                78'
        + '                100\nMathematics            81                100\nScience                74'
        + '                100\nResult: PASS',
    'N3-id-card.pdf': 'IDENTITY CARD (sample, fictional)\nName: Anita Rao\nID Number: 0000-0000-0000\n'
        + 'Date of Birth: 01/01/1990\nAddress: 12 Example Lane, Pune\nThis is a specimen card for '
        + 'testing and carries no real identity data.',
    'N4-offer-letter.pdf': 'Nimbus Labs Pvt Ltd\n12 MG Road, Bengaluru\n\nOffer of Employment\n\n'
        + 'Dear Rahul Verma,\n\nWe are pleased to offer you the position of Software Engineer at '
        + 'Nimbus Labs Pvt Ltd, effective 1 July 2026. Your annual cost to company will be INR '
        + '12,00,000, payable monthly. You will report to the Engineering Manager, Platform team. '
        + 'This offer is subject to verification of your documents and a satisfactory background '
        + 'check.\n\nPlease sign and return a copy of this letter by 20 June 2026. For any questions '
        + 'contact hr@nimbuslabs.example or +91 80000 12345.\n\nSincerely,\nAnita Rao\nHR Manager',
    'N5-cover-letter.pdf': 'Meera Iyer\nmeera.iyer@example.com | +91 98765 43210\n\nDear Hiring Manager,\n\n'
        + 'I am writing to apply for the Data Analyst role advertised on your careers page. I hold a '
        + 'B.Tech in Computer Science and have spent the last three years building reporting pipelines '
        + 'in SQL and Python for a retail chain. I would be glad to bring the same care for data '
        + 'quality to your analytics team.\n\nThank you for your time and consideration. I look '
        + 'forward to hearing from you.\n\nRegards,\nMeera Iyer',
    'N6-job-description.pdf': 'JOB DESCRIPTION: Backend Engineer\nCompany: Northwind Logistics\nWe are '
        + 'looking for a Backend Engineer to design and maintain our order processing services. '
        + 'Responsibilities include building REST APIs, optimising database queries, and '
        + 'collaborating with the product team.\nRequirements: 3+ years with Node.js, Postgres, and '
        + 'distributed systems.',
    'N7-bank-statement.pdf': 'ACCOUNT STATEMENT (sample, fictional)\nAccount Holder: Vikram Singh    '
        + 'Account No: 0000000000\nDate        Description              Debit      Credit     '
        + 'Balance\n01-Feb-26   Opening Balance                                12,500.00\n'
        + '03-Feb-26   Salary Credit                       45,000.00  57,500.00\n10-Feb-26   '
        + 'Electricity Bill        2,100.00               55,400.00',
    'N8-blank-template.pdf': '[Your Name]\n[Email] | [Phone]\nSUMMARY\nEXPERIENCE\n[Job Title], '
        + '[Company]\nEDUCATION\nSKILLS',
    'N8b-placeholder-template-unbracketed.pdf': 'YOUR NAME\nyourname@email.com | City, State\n\n'
        + 'SUMMARY\nWrite two or three lines about yourself here.\n\nEXPERIENCE\nJob Title, Company '
        + 'Name\nMonth Year - Present\n- Describe what you did here.\n\nEDUCATION\nDegree Name, '
        + 'University Name\nGPA: 0.0\n\nSKILLS\nSkill one, skill two, skill three',
};

(async () => {
    const outDir = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'resume-negatives-'));
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, text] of Object.entries(DOCS)) {
        fs.writeFileSync(path.join(outDir, name), await renderPdf(text));
    }
    console.log(JSON.stringify({ outDir, files: Object.keys(DOCS).length }));
})();
