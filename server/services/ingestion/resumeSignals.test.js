const test = require('node:test');
const assert = require('node:assert/strict');
const { resumeSignals } = require('./resumeSignals');

test('an invoice is not a resume', () => {
    const r = resumeSignals('Invoice #INV-2026-0419 Bill to: Example Traders Pvt Ltd, Pune. Item Qty Rate Amount. Office chairs 12 4,500 54,000. Standing desks 4 18,000 72,000. GST 18%: 22,680. Total: 1,48,680. Payment due in 30 days.');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});
test('a sparse fresher resume is still a resume', () => {
    const r = resumeSignals('Sana Mirza\nsana@example.com\nEDUCATION\nB.E. Computer Science, 2026, CGPA 7.6\nPROJECTS\nHostel mess feedback app in Flask and SQLite\nSKILLS\nPython, SQL');
    assert.equal(r.isResume, true);
});
test('a normal resume scores high', () => {
    const r = resumeSignals('Kavya Nair · kavya@example.com · +91 90000 10001\nEXPERIENCE\nSenior Software Engineer, Cartwheel Commerce\nMar 2022 – Present\nEDUCATION\nB.Tech CSE, 2020\nSKILLS\nJava');
    assert.ok(r.score >= 6);
});
test('a blank resume template is not a resume', () => {
    // Section headings only, no name, contact, dates, role word or degree —
    // exactly what OCR recovers from a scanned, unfilled template. Headings alone
    // must not pass even though they reach the raw RESUME_MIN_SCORE of 3.
    const r = resumeSignals('[Your Name]\n[Email] | [Phone]\nSUMMARY\nEXPERIENCE\n[Job Title], [Company]\nEDUCATION\nSKILLS');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});
test('an experience certificate is not a resume', () => {
    // Names a company, a role word and a date range in one sentence with no
    // resume sections at all, so headings+role+date alone would otherwise clear
    // RESUME_MIN_SCORE.
    const r = resumeSignals('EXPERIENCE CERTIFICATE\nThis is to certify that Priya Kulkarni worked with '
        + 'Bluewave Retail Pvt Ltd from June 2021 to March 2024 as a Sales Associate. During this period '
        + 'her conduct and performance were found satisfactory.');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

// The tests from here on are a negative set of 8 documents, saved as text
// fixtures. server/scripts/buildResumeNegatives.js renders the same 8 documents
// to PDF for calibrateResumeSignals.js. Two classes (experience letter, blank
// template) have a second, differently-worded variant that a different signal has
// to catch.

test('an experience letter without "this is to certify" is not a resume', () => {
    // A second experience-letter wording without "this is to certify", so
    // CERTIFICATE_PHRASE does not match and LETTER_PHRASE has to catch it.
    const r = resumeSignals('Bluewave Retail Pvt Ltd\n\nEXPERIENCE LETTER\n\nTo whom it may concern\n\n'
        + 'We confirm that Priya Kulkarni was employed with Bluewave Retail Pvt Ltd from June 2021 to '
        + 'March 2024 as a Sales Associate in our Pune store. During her tenure her conduct and '
        + 'performance were found satisfactory. We wish her success in her future endeavours.\n\n'
        + 'For verification write to hr@bluewave.example\n\nAuthorised Signatory');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('an offer letter is not a resume', () => {
    // The sender's own HR email/role words satisfy CONTACT/ROLE_WORD, and "will
    // be" must not count as the degree "B.E".
    const r = resumeSignals('Nimbus Labs Pvt Ltd\n12 MG Road, Bengaluru\n\nOffer of Employment\n\n'
        + 'Dear Rahul Verma,\n\nWe are pleased to offer you the position of Software Engineer at Nimbus '
        + 'Labs Pvt Ltd, effective 1 July 2026. Your annual cost to company will be INR 12,00,000, '
        + 'payable monthly. You will report to the Engineering Manager, Platform team. This offer is '
        + 'subject to verification of your documents and a satisfactory background check.\n\nPlease '
        + 'sign and return a copy of this letter by 20 June 2026. For any questions contact '
        + 'hr@nimbuslabs.example or +91 80000 12345.\n\nSincerely,\nAnita Rao\nHR Manager');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('a cover letter is not a resume', () => {
    // "Hiring Manager" satisfies ROLE_WORD and "B.Tech" satisfies DEGREE with no
    // resume sections at all.
    const r = resumeSignals('Meera Iyer\nmeera.iyer@example.com | +91 98765 43210\n\nDear Hiring Manager,\n\n'
        + 'I am writing to apply for the Data Analyst role advertised on your careers page. I hold a '
        + 'B.Tech in Computer Science and have spent the last three years building reporting pipelines '
        + 'in SQL and Python for a retail chain. I would be glad to bring the same care for data quality '
        + 'to your analytics team.\n\nThank you for your time and consideration. I look forward to '
        + 'hearing from you.\n\nRegards,\nMeera Iyer');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('an unfilled placeholder resume template ("Job Title, Company Name") is not a resume', () => {
    // A second blank-template wording, without brackets: real section headings
    // plus a placeholder email and "GPA: 0.0" clear headingScore+nonHeadingScore
    // unless PLACEHOLDER_PHRASE catches it.
    const r = resumeSignals('YOUR NAME\nyourname@email.com | City, State\n\nSUMMARY\nWrite two or three '
        + 'lines about yourself here.\n\nEXPERIENCE\nJob Title, Company Name\nMonth Year - Present\n'
        + '- Describe what you did here.\n\nEDUCATION\nDegree Name, University Name\nGPA: 0.0\n\n'
        + 'SKILLS\nSkill one, skill two, skill three');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('a marksheet is not a resume', () => {
    const r = resumeSignals('STATEMENT OF MARKS\nBoard of Secondary Education\n'
        + 'Candidate: Rohan Deshmukh   Roll No: 220145\nSubject          Marks Obtained   Maximum Marks\n'
        + 'English                78                100\nMathematics            81                100\n'
        + 'Science                74                100\nResult: PASS');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('an ID card is not a resume', () => {
    // Fictional specimen data throughout — no real identity document.
    const r = resumeSignals('IDENTITY CARD (sample, fictional)\nName: Anita Rao\n'
        + 'ID Number: 0000-0000-0000\nDate of Birth: 01/01/1990\nAddress: 12 Example Lane, Pune\n'
        + 'This is a specimen card for testing and carries no real identity data.');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('a job description saved as a PDF is not a resume', () => {
    const r = resumeSignals('JOB DESCRIPTION: Backend Engineer\nCompany: Northwind Logistics\n'
        + 'We are looking for a Backend Engineer to design and maintain our order processing services. '
        + 'Responsibilities include building REST APIs, optimising database queries, and collaborating '
        + 'with the product team.\nRequirements: 3+ years with Node.js, Postgres, and distributed systems.');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

test('a bank statement is not a resume', () => {
    // Fictional account holder and account number.
    const r = resumeSignals('ACCOUNT STATEMENT (sample, fictional)\n'
        + 'Account Holder: Vikram Singh    Account No: 0000000000\n'
        + 'Date        Description              Debit      Credit     Balance\n'
        + '01-Feb-26   Opening Balance                                12,500.00\n'
        + '03-Feb-26   Salary Credit                       45,000.00  57,500.00\n'
        + '10-Feb-26   Electricity Bill        2,100.00               55,400.00');
    assert.equal(r.isResume, false);
    assert.match(r.reason, /no experience, education or skills/i);
});

// Synthetic negatives written with the real documents' own vocabulary: on the
// positive signals alone a payslip (score 3), a job description (6) and a college
// project report (5) would all pass as resumes.
const NON_RESUMES = require('./__fixtures__/nonResumeTexts');

for (const [kind, text] of Object.entries(NON_RESUMES)) {
    test(`a ${kind.toLowerCase().replace(/_/g, ' ')} is not a resume`, () => {
        const r = resumeSignals(text);
        assert.equal(r.isResume, false, `${kind} scored ${r.score}`);
        assert.match(r.reason, /does not look like a resume/i);
    });
}

test('a resume that ends with a declaration, lists its passport number and has responsibilities is still a resume', () => {
    const r = resumeSignals('Asha Rao\nasha.rao@example.test | +91 98765 43210\n'
        + 'EXPERIENCE\nSoftware Engineer, Northwind Labs\nJan 2021 - Present\nResponsibilities\n'
        + 'Built payment APIs in Java.\nEDUCATION\nB.Tech, Example Institute of Technology, 2020\n'
        + 'SKILLS\nJava, SQL\nPERSONAL DETAILS\nPassport No: A0000000\nLanguages: English, Hindi\n'
        + 'DECLARATION\nI hereby declare that the above information is true to the best of my knowledge.');
    assert.equal(r.isResume, true, `scored ${r.score}`);
    assert.ok(r.score >= 6);
});

test('a payroll executive resume that mentions payslips is still a resume', () => {
    const r = resumeSignals('Rohan Mehta\nrohan.mehta@example.test\nEXPERIENCE\nPayroll Executive, Example Retail\n'
        + 'Mar 2020 - Present\nProcessed monthly payslips for 800 employees and reconciled net pay with the bank.\n'
        + 'EDUCATION\nB.Com, Example College, 2019\nSKILLS\nTally, Excel');
    assert.equal(r.isResume, true, `scored ${r.score}`);
    // Passing on a high score is not enough: the payslip family must not fire
    // at all on a resume.
    assert.deepEqual(r.negatives, []);
});

// Realistic resumes that use the non-resume vocabulary -- a fresher's declaration
// and project guide, personal details with passport/Aadhaar/licence, payslips, job
// descriptions. None may fire a family, and each must keep the score its positive
// signals give it.
const RESUMES = require('./__fixtures__/resumeTexts');

for (const [kind, text] of Object.entries(RESUMES)) {
    test(`resume with non-resume vocabulary: ${kind.toLowerCase().replace(/_/g, ' ')} stays a resume`, () => {
        const r = resumeSignals(text);
        assert.equal(r.isResume, true, `${kind} scored ${r.score}, negatives ${JSON.stringify(r.negatives)}`);
        assert.deepEqual(r.negatives, [], kind);
    });
}

test('a family fires on a title in the first lines even when the body is resume-shaped', () => {
    const r = resumeSignals(NON_RESUMES.INTERNSHIP_REPORT);
    assert.deepEqual(r.negatives, ['projectReport']);
    assert.equal(r.isResume, false, `scored ${r.score}`);
});

test('a title below the first resume heading is not title-position evidence', () => {
    const r = resumeSignals('Asha Rao\nasha.rao@example.test\nEXPERIENCE\nJob Description: Built APIs.\n'
        + 'Software Engineer, Northwind Labs, 2021 - Present\nEDUCATION\nB.Tech, 2019');
    assert.deepEqual(r.negatives, []);
    assert.equal(r.isResume, true, `scored ${r.score}`);
});

test('body phrases fire a family only when the document has no resume skeleton', () => {
    // Same job-posting phrases in both. The first text's only contact is its
    // 15th line and it has no dated entry; the second has a contact line at the
    // top and a dated role.
    const body = 'Key Responsibilities\n- Design REST APIs\n- Mentor developers\n- Review code\nRequirements\n'
        + '- 5+ years\n- B.Tech\nSkills\nNode.js\nExperience\n3 - 5 years\nEducation\nB.Tech\n'
        + 'Interested candidates may send their CV to careers@northwind.example.test';
    assert.deepEqual(resumeSignals(`Backend Engineer\nNorthwind Logistics\n${body}`).negatives, ['jobPosting']);
    const resume = resumeSignals(`Asha Rao\nasha.rao@example.test\nEXPERIENCE\nRecruiter, Northwind, 2021 - Present\n${body}`);
    assert.deepEqual(resume.negatives, []);
});

// Extraction keeps a leading "| " on a line that opened with an icon glyph. A
// heading behind an icon is still a heading.
test('a leading icon delimiter does not hide a resume heading', () => {
    const plain = 'Asha Rao\nasha.rao@example.test\nEXPERIENCE\nSoftware Engineer, Northwind Labs, Mar 2021 - Present\n'
        + 'EDUCATION\nB.Tech, Example Institute of Technology, 2015 - 2019\nSKILLS\nJava';
    const iconed = plain.replace('EXPERIENCE', '| EXPERIENCE').replace('EDUCATION', '| EDUCATION').replace('SKILLS', '| SKILLS');
    assert.equal(resumeSignals(iconed).headings, resumeSignals(plain).headings);
    assert.equal(resumeSignals(iconed).score, resumeSignals(plain).score);
});

// A job post's letterhead email, a report's student email or an offer letter's HR
// email is a contact in the first 12 lines, so a full skeleton alone must not
// cancel a family title. It outweighs a title only when the document opens with a
// name-shaped line that is not itself a family title.
test('a titled non-resume with a contact near the top is still refused', () => {
    const jdBody = 'About the Role\nWe are looking for a Senior Backend Engineer to own our parcel services.\n'
        + 'Key Responsibilities\n- Design REST APIs in Node.js\n- Mentor two developers\nQualifications\n'
        + 'B.Tech in Computer Science\nSkills\nNode.js, PostgreSQL, Kafka\nExperience\n5 - 8 years';
    const cases = {
        jdTitledLetterheadEmail: 'Job Description: Senior Backend Engineer\n'
            + `Northwind Logistics | Pune, India | careers@northwind.example.test\nPosted: 12 Sep 2026\n${jdBody}\n`
            + 'How to Apply\nApply before 30 Oct 2026.',
        jdTitledLetterheadPhone: 'JOB DESCRIPTION\nNorthwind Logistics Pvt Ltd, Pune | +91 20 0000 0000\n'
            + `Position: Senior Backend Engineer\nDate: 12 Sep 2026\n${jdBody}`,
        jdFixtureWithTopEmail: NON_RESUMES.JOB_DESCRIPTION.replace('Northwind Logistics | Pune, India | Full-time',
            'Northwind Logistics | Pune, India | Full-time | careers@northwind.example.test'),
        jdSummaryContactPerson: 'Job Summary\nRole: Data Analyst (Contract)\nContact Person\nPriya Sharma\n'
            + 'priya.sharma@northwind.example.test\nPosted on Sep 2026\nResponsibilities\nBuild dashboards.\n'
            + "Qualifications\nBachelor's degree.\nSkills\nSQL, Power BI\nExperience\n2 - 4 years",
        internshipReportWithEmail: NON_RESUMES.INTERNSHIP_REPORT.replace('Submitted by\nAsha Rao\n',
            'Submitted by\nAsha Rao\nasha.rao@college.example.test\n'),
        internshipReportFull: 'INTERNSHIP REPORT\nSubmitted by: Asha Rao\nasha.rao@college.example.test | +91 98765 43210\n'
            + 'Northwind Labs Pvt Ltd, Pune\nJun 2023 - Aug 2023\nOBJECTIVE\nTo learn backend development.\nSUMMARY\n'
            + 'I built three services as an intern.\nPROJECTS\nParcel tracking API\nSKILLS\nPython, SQL\n'
            + 'ACKNOWLEDGEMENT\nI thank my mentor.',
        projectReportStudentEmail: 'A PROJECT REPORT ON\nSMART ATTENDANCE SYSTEM\nSubmitted by\nAsha Rao\n'
            + 'asha.rao@college.example.test\nUnder the guidance of Dr. K. Menon\nEXAMPLE INSTITUTE OF TECHNOLOGY\n'
            + '2022 - 2023\nOBJECTIVE\nAutomate attendance.\nSUMMARY\nA camera recognises students.\nPROJECTS\n'
            + 'Module list\nSKILLS\nPython, OpenCV\nDECLARATION\nWe declare this is our work.',
        offerLetterHeadings: 'OFFER LETTER\nNorthwind Labs Pvt Ltd | hr@northwind.example.test\nDate: 01 Sep 2026\n'
            + 'Asha Rao\nWe are pleased to offer you the role of Software Engineer.\nExperience\n'
            + 'Your prior experience is recognised.\nSkills\nJava\nJoining: 01 Oct 2026',
    };
    for (const [kind, text] of Object.entries(cases)) {
        const r = resumeSignals(text);
        assert.equal(r.isResume, false, `${kind} scored ${r.score}, negatives ${JSON.stringify(r.negatives)}`);
        assert.notDeepEqual(r.negatives, [], kind);
    }
});

// A "Dr."/"Mr."/"Ms." prefix keeps a line name-shaped ("Dr. Asha Rao").
test('a name behind a Dr./Mr./Mrs./Ms. prefix is name-shaped', () => {
    // The contact is below line 12 and there is no dated entry, so only the
    // name / contact pair can complete the skeleton that keeps the passport
    // and driving-licence phrases from firing idDocument.
    const sidebar = 'SKILLS\nPython\nSQL\nExcel\nLANGUAGES\nEnglish\nHindi\nHOBBIES\nChess\nReading\n'
        + 'PERSONAL DETAILS\nPassport No: A0000000\nDriving Licence: Yes\n';
    const tail = '\nasha.rao@example.test | +91 98765 43210\nEDUCATION\nPhD, Example Institute of Science\n';
    for (const name of ['Asha Rao', 'Dr. Asha Rao', 'Mr. Ravi Kumar', 'Mrs. Asha Rao', 'Ms. Asha Rao', 'DR. ASHA RAO']) {
        const r = resumeSignals(`${sidebar}${name}${tail}`);
        assert.deepEqual(r.negatives, [], name);
    }
});
