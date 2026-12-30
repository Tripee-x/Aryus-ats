const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseContact, parseContactLines, findPhone, isReferencesHeading, referenceBlock, emailMatchesName,
} = require('./resumeContact');

// A common layout: every contact detail on one pipe-delimited line under the
// name and job title.
const PIPE_HEADER = `Ananya Rao

AI Engineer — LLM Systems & Applied ML

Bengaluru, Karnataka | +91 90000 00012 | ananya.rao@example.com | linkedin.com/in/ananyarao-ai | github.com/ananyarao

SUMMARY
AI Engineer with 4 years of experience shipping large language model features.
`;

test('pulls every contact field out of a pipe-delimited header', () => {
  const contact = parseContact(PIPE_HEADER);

  assert.equal(contact.email, 'ananya.rao@example.com');
  assert.equal(contact.phone, '+91 90000 00012');
  assert.equal(contact.location, 'Bengaluru, Karnataka');
  assert.equal(contact.linkedIn, 'https://linkedin.com/in/ananyarao-ai');
  assert.equal(contact.github, 'https://github.com/ananyarao');
});

test('handles a bullet-separated header spread over several lines', () => {
  const contact = parseContact(`MEERA RAGHAVAN
Senior Backend Engineer · Bengaluru
meera.raghavan@example.com · +91 98765 43210
https://linkedin.com/in/meeraraghavan · https://github.com/meeraraghavan
`);

  assert.equal(contact.email, 'meera.raghavan@example.com');
  assert.equal(contact.phone, '+91 98765 43210');
  assert.equal(contact.location, 'Bengaluru');
  assert.equal(contact.github, 'https://github.com/meeraraghavan');
});

test('reads labelled contact fields', () => {
  const contact = parseContact(`Rohit Verma
Email: rohit.verma@example.com
Phone: +91-90000-00015
Location: Navi Mumbai
`);

  assert.equal(contact.email, 'rohit.verma@example.com');
  assert.equal(contact.phone, '+91-90000-00015');
  assert.equal(contact.location, 'Navi Mumbai');
});

test('a job title is never filed as a location', () => {
  const contact = parseContactLines(['Priya Nair', 'Staff Backend Engineer', 'priya@example.com']);
  assert.equal(contact.location, undefined);
});

test('a degree line is never filed as a location', () => {
  const contact = parseContactLines(['Anjali Sharma', 'National Institute of Technology']);
  assert.equal(contact.location, undefined);
});

test('the candidate name is never filed as a location', () => {
  const contact = parseContactLines(['Bengaluru Kumar', 'x@example.com'], { name: 'Bengaluru Kumar' });
  assert.equal(contact.location, undefined);
});

test('a portfolio domain fills the GitHub / Portfolio field when there is no code host', () => {
  const contact = parseContactLines(['Sneha Patil', 'sneha@example.com | sneha.dev/work']);
  assert.equal(contact.github, 'https://sneha.dev/work');
});

test('gitlab and bitbucket count as code hosts', () => {
  assert.equal(
    parseContactLines(['x@example.com | gitlab.com/someone']).github,
    'https://gitlab.com/someone'
  );
  assert.equal(
    parseContactLines(['x@example.com | bitbucket.org/someone']).github,
    'https://bitbucket.org/someone'
  );
});

test('missing fields are absent rather than empty strings', () => {
  const contact = parseContact('ANJALI SHARMA\n\nEDUCATION\nB.Tech, VIT Vellore University, 2025\n');
  assert.equal(contact.email, undefined);
  assert.equal(contact.phone, undefined);
});

test('never throws on junk input', () => {
  assert.deepEqual(parseContact(null), {});
  assert.deepEqual(parseContact(''), {});
  assert.deepEqual(parseContactLines(null), {});
  assert.deepEqual(parseContactLines(['', '   ']), {});
});

test('findPhone accepts real formats and rejects year ranges and ids', () => {
  assert.equal(findPhone('+91 90000 00012'), '+91 90000 00012');
  assert.equal(findPhone('(415) 555-0132'), '(415) 555-0132');
  assert.equal(findPhone('98765-43210'), '98765-43210');
  // A date range and a short id are not phone numbers.
  assert.equal(findPhone('2020 - 2023'), null);
  assert.equal(findPhone('8.7/10'), null);
  assert.equal(findPhone('Bengaluru'), null);
});

// A header line "[phone icon] 98765 43210 [envelope icon] email" and contact
// lines that sit below line 12 must both be found, or bulk upload shows
// "1 row(s) need an email" for a resume that plainly has one.
const filler = (n) => Array.from({ length: n }, (_, i) => `Built service number ${i + 1} in Node.js`).join('\n');

test('an email below line 12 is used when it is the only email in the document', () => {
  const contact = parseContact(`Asha Rao\nSKILLS\n${filler(14)}\nasha.rao@example.test\n`, { name: 'Asha Rao' });
  assert.equal(contact.email, 'asha.rao@example.test');
});

test('an email below line 12 is NOT used when the document holds more than one', () => {
  // The first-12-lines rule exists so a client's address in a project write-up
  // never becomes the candidate's; with two to choose from there is no safe pick.
  const contact = parseContact(`Asha Rao\n${filler(14)}\nsupport@client.example.test\nasha.rao@example.test\n`, { name: 'Asha Rao' });
  assert.equal(contact.email, undefined);
});

test('the same email repeated lower down still counts as one', () => {
  const contact = parseContact(`Asha Rao\n${filler(14)}\nasha.rao@example.test\nContact: ASHA.RAO@example.test\n`, { name: 'Asha Rao' });
  assert.equal(contact.email, 'asha.rao@example.test');
});

test('a phone below line 12 is used when it is the only phone and sits on the candidate\'s email line', () => {
  const contact = parseContact(`Asha Rao\n${filler(14)}\nasha.rao@example.test | +91 98765 43210 | Pune, Maharashtra\n`, { name: 'Asha Rao' });
  assert.equal(contact.phone, '+91 98765 43210');
});

test('the whole-document phone fallback never takes a date range, an id or a number run', () => {
  for (const line of [
    '2015 - 2019 2019 - 2023',
    'Employee ID: 4471 2290 1183',
    'Aadhaar: 1234 5678 9012',
    '1 2 3 4 5 6 7 8 9 10',
    'Roll No. 20211045678',
  ]) {
    const contact = parseContact(`Asha Rao\n${filler(14)}\n${line}\n`);
    assert.equal(contact.phone, undefined, line);
  }
});

test('a phone below line 12 is NOT used when two different phones appear', () => {
  const contact = parseContact(`Asha Rao\n${filler(14)}\n+91 98765 43210\nReference: +91 91234 56780\n`);
  assert.equal(contact.phone, undefined);
});

test('three or more spaces separate contact tokens', () => {
  const contact = parseContact('Asha Rao\n+91 98765 43210    asha.rao@example.test\n');
  assert.equal(contact.phone, '+91 98765 43210');
  assert.equal(contact.email, 'asha.rao@example.test');
});

test('icon-font glyphs and contact symbols act as delimiters', () => {
  const pua = parseContact('Asha Rao\n 98765 43210  asha.rao@example.test\n');
  assert.equal(pua.phone, '98765 43210');
  assert.equal(pua.email, 'asha.rao@example.test');

  const symbols = parseContact('Asha Rao\n☎ 98765 43210 ✉ asha.rao@example.test 📍 Pune, Maharashtra\n');
  assert.equal(symbols.phone, '98765 43210');
  assert.equal(symbols.email, 'asha.rao@example.test');
  assert.equal(symbols.location, 'Pune, Maharashtra');

  const emoji = parseContact('Asha Rao\n📞 +91 98765 43210 📧 asha.rao@example.test\n');
  assert.equal(emoji.phone, '+91 98765 43210');
  assert.equal(emoji.email, 'asha.rao@example.test');
});

// "Exactly one distinct" cannot tell the candidate from anyone else. When the
// candidate's own email or phone is missing from the text layer (a hyperlinked
// icon, a hyperlinked word "Email"), the only one left may be a client's, a
// referee's or an employer's. So a fallback email needs positive evidence: a
// contact-only line and a local part that spells the candidate's name. A name
// token merely CONTAINED in the local part ("dev" in devops@, "ram" in
// programs@) or a lone "Email: x" line is not enough.
test('the fallback email needs a local part that spells the candidate\'s name', () => {
  const low = (line, name = 'Asha Rao') => parseContact(`${name}\n${filler(14)}\n${line}\n`, { name }).email;
  assert.equal(low('asha.rao@example.test'), 'asha.rao@example.test');
  assert.equal(low('rao_asha91@example.test'), 'rao_asha91@example.test');
  assert.equal(low('asharao@example.test'), 'asharao@example.test');
  assert.equal(low('Email: asha.rao@example.test'), 'asha.rao@example.test');
  // Nothing ties these to the candidate, however contact-like the line is.
  assert.equal(low('a.r.1995@example.test'), undefined);
  assert.equal(low('Email: a.r.1995@example.test'), undefined);
  assert.equal(low('a.r.1995@example.test | +91 98765 43210'), undefined);
  assert.equal(parseContact(`Asha Rao\n${filler(14)}\nasha.rao@example.test\n`).email, undefined, 'no name, no evidence');
  // A name token inside a longer word is not the name.
  for (const [name, line] of [
    ['Dev Patel', 'Incident alerting: routed PagerDuty pages to devops@acme.example.test'],
    ['Ram Iyer', 'NGO portal; volunteers mail programs@helpinghands.example.test'],
    ['Ali Khan', 'Defects were triaged via quality@acme.example.test'],
    ['Sam Joseph', 'Worked on the Samsung partner API (samsung.partners@acme.example.test)'],
  ]) {
    assert.equal(low(line, name), undefined, name);
  }
});

test('the fallback never takes a client, referee or employer email', () => {
  const cases = {
    client: `Asha Rao\n+91 98765 43210 | Pune, Maharashtra\nSUMMARY\nBackend engineer.\nEXPERIENCE\n${filler(10)}\n`
      + 'PROJECTS\nPayments portal for Acme Retail\nClient contact: support@acme-retail.example.test\n',
    clientLabelledLine: `Asha Rao\n${filler(14)}\nClient: Acme Retail\nEmail: ops@acme.example.test\n`,
    clientOnContactLine: `Asha Rao\n${filler(14)}\nops@acme.example.test | +91 20 2567 8901 | Client helpdesk\n`,
    referee: `Asha Rao\n+91 98765 43210\nEXPERIENCE\n${filler(12)}\nREFERENCES\nDr. K. Menon, Professor\n`
      + 'k.menon@college.example.test | +91 91234 56780\n',
    refereeCapsName: `Asha Rao\n${filler(14)}\nREFERENCES\nROHAN MEHTA\nrohan.mehta@northwind.example.test | +91 91234 56780\n`,
    manager: `Asha Rao\n${filler(14)}\nReporting Manager: Rohan Mehta, rohan.mehta@northwind.example.test\n`,
  };
  for (const [kind, text] of Object.entries(cases)) {
    assert.equal(parseContact(text, { name: 'Asha Rao' }).email, undefined, kind);
  }
});

// A phone label anywhere, or a contact-only line anywhere, can carry a
// referee's, mentor's or father's number. The fallback phone must sit on the
// candidate's corroborated email line, or on a contact-only line directly above
// or below it.
test('the fallback phone must sit on or beside the candidate\'s email line', () => {
  const low = (line) => parseContact(`Asha Rao\n${filler(14)}\n${line}\n`, { name: 'Asha Rao' }).phone;
  assert.equal(low('Asha Rao | asha.rao@example.test | 98765 43210'), '98765 43210');
  assert.equal(low('Email: asha.rao@example.test\nMobile: +91 98765 43210'), '+91 98765 43210');
  assert.equal(low('+91 98765 43210\nasha.rao@example.test'), '+91 98765 43210');
  const top = (line) => parseContact(`Asha Rao\nasha.rao@example.test\n${filler(14)}\n${line}\n`, { name: 'Asha Rao' }).phone;
  for (const line of [
    'Mobile: 98765-43210', 'Contact No: +91 98765 43210', 'WhatsApp | +91 98765 43210',
    '+91 98765 43210 | a.r.1995@example.test', '+91 98765 43210 | Pune, Maharashtra',
  ]) {
    assert.equal(low(line), undefined, line);
    assert.equal(top(line), undefined, `${line} (email in the header)`);
  }
  // Two lines away from the email line is not beside it.
  assert.equal(low('asha.rao@example.test\nPune, Maharashtra\n+91 98765 43210'), undefined);
});

// Other people's details: referees under any refer(ence|ee) heading, a project
// guide, a mentor, a father and a team lead. Nothing may be returned for them.
test('the fallback never takes a referee\'s, guide\'s, mentor\'s or relative\'s details', () => {
  const cases = {
    referenceDetails: `Asha Rao\nSUMMARY\nAnalyst.\nEXPERIENCE\n${filler(12)}\nREFERENCE DETAILS\nName: Dr. K. Menon\n`
      + 'Designation: Professor, Example Institute\nEmail: k.menon@example-inst.example.test\nMobile: +91 91234 56780\n',
    refereesDetails: `Asha Rao\nEXPERIENCE\n${filler(12)}\nREFEREES DETAILS\nDr. K. Menon\nProfessor\nPhone: +91 91234 56780\n`,
    academicReferences: `Asha Rao\nEXPERIENCE\n${filler(12)}\nACADEMIC REFERENCES\nDr. K. Menon\nProfessor, Example Institute\n`
      + 'Email: k.menon@example-inst.example.test\nPhone: +91 91234 56780\n',
    referencesOnRequest: `Asha Rao\nEXPERIENCE\n${filler(12)}\nREFERENCES (on request)\nDr. K. Menon\nMobile: +91 91234 56780\n`,
    referencesDash: `Asha Rao\nEXPERIENCE\n${filler(12)}\nREFERENCES -\nDr. K. Menon, Professor\nMobile: +91 91234 56780\n`,
    projectGuide: `Asha Rao\nEDUCATION\nB.Tech, Example Institute, 2019 - 2023\n${filler(10)}\nPROJECTS\nSmart Attendance System\n`
      + 'Project Guide: Dr. K. Menon\nEmail: k.menon@example-inst.example.test\n',
    mentor: `Asha Rao\nEXPERIENCE\n${filler(12)}\nMentor: Rohan Mehta | Mobile: +91 91234 56780\n`,
    father: `Asha Rao\nEDUCATION\nB.Com, 2023\n${filler(11)}\nPERSONAL DETAILS\nFather's Name: Ramesh Rao | Contact No: +91 91234 56780\n`,
    teamLead: `Asha Rao\nEXPERIENCE\n${filler(12)}\nReported to: Rohan Mehta (Team Lead)\nEmail: rohan.mehta@northwind.example.test\n`,
    refereeWithOwnEmailInHeader: 'Asha Rao\nasha.rao@example.test\nSUMMARY\nAccounts executive.\nEXPERIENCE\n'
      + 'Accounts Executive, Example Retail, Apr 2019 - Present\nEDUCATION\nB.Com, Example College, 2019\nSKILLS\n'
      + 'Tally, Excel, GST\nPayroll\nReconciliation\nREFERENCE DETAILS\nMr. Rohan Mehta\nFinance Manager, Example Retail\n'
      + 'Mobile: +91 91234 56780\n',
  };
  for (const [kind, text] of Object.entries(cases)) {
    const contact = parseContact(text, { name: 'Asha Rao' });
    assert.ok(!contact.email || contact.email === 'asha.rao@example.test', `${kind}: email ${contact.email}`);
    assert.equal(contact.phone, undefined, `${kind}: phone`);
  }
});

// A referee block in the first 12 lines (a sidebar that reads first) is not
// the candidate's header either.
test('a references block inside the first 12 lines is not read as the header', () => {
  const sidebar = 'SKILLS\nTally\nExcel\nREFERENCES AVAILABLE\nRohan Mehta\nSenior Accountant\nrohan.mehta@northwind.example.test\n'
    + 'Asha Rao\nAccounts Executive\nEXPERIENCE\nAccounts Executive, Example Retail, Apr 2019 - Present\n';
  assert.equal(parseContact(sidebar, { name: 'Asha Rao' }).email, undefined);
  const phone = 'SKILLS\nTally\nREFERENCE DETAILS\nRohan Mehta\nFinance Manager\n+91 91234 56780\nEXPERIENCE\nAccounts Executive\n';
  assert.equal(parseContact(phone).phone, undefined);
});

test('the fallback phone is never an id, a score or someone else\'s number', () => {
  const ids = [
    'Employee Code: 1234567890', 'Employee Code | 1234567890', 'Enrollment No: 1234567890', 'PRN: 1234567890',
    'USN: 1234567890', 'Hall Ticket No: 1234567890', 'Seat No. 1234567890', 'Ticket 1234567890',
    'Patent: 1234567890', 'Score: 9876543210', 'Certificate No. UC-1234567890', '1234567890',
  ];
  const others = [
    'Fax: +91 20 2567 8901', 'Office: +91 20 2567 8901', 'HR: +91 98765 11111', 'HR | +91 98765 11111',
    'Manager: Rohan, +91 98765 11111', 'Client helpline: 1800 123 4567', 'Phone (office): 020 2567 8901',
  ];
  for (const line of [...ids, ...others]) {
    const contact = parseContact(`Asha Rao\nasha.rao@example.test\n${filler(14)}\n${line}\n`, { name: 'Asha Rao' });
    assert.equal(contact.phone, undefined, line);
  }
  const employer = `Asha Rao\nasha.rao@example.test\nEXPERIENCE\n${filler(12)}\nNorthwind Labs, Pune (Tel: 020 2567 8901)\n`;
  assert.equal(parseContact(employer, { name: 'Asha Rao' }).phone, undefined, 'employer landline');
  const referee = `Asha Rao\nasha.rao@example.test\nEXPERIENCE\n${filler(12)}\nREFERENCES\nDr. K. Menon\nMobile: +91 91234 56780\n`;
  assert.equal(parseContact(referee, { name: 'Asha Rao' }).phone, undefined, 'referee phone');
  const clientBlock = `Asha Rao\nasha.rao@example.test\n${filler(14)}\nClient: Acme Retail\nPhone: 020 2567 8901\n`;
  assert.equal(parseContact(clientBlock, { name: 'Asha Rao' }).phone, undefined, 'client block');
});

test('the fallback reads a stacked contact block and a phone joined to the email by one space', () => {
  // A sidebar's contact block below the 12-line window: phone, email, city on
  // their own lines. And PDF text that joins "phone email" with one space.
  const stacked = parseContact(`ASHA RAO\n${filler(14)}\n+91 98765 43210\nasha.rao@example.test\nPune, Maharashtra\n`, { name: 'ASHA RAO' });
  assert.equal(stacked.email, 'asha.rao@example.test');
  assert.equal(stacked.phone, '+91 98765 43210');
  const joined = parseContact('Asha Rao\n+91 98765 43210 asha.rao@example.test\nSKILLS\n');
  assert.equal(joined.email, 'asha.rao@example.test');
  assert.equal(joined.phone, '+91 98765 43210');
  // Beside an email that is not the candidate's, a bare number stays unread.
  const client = parseContact(`Asha Rao\n${filler(14)}\nops@acme.example.test\n020 2567 8901\n`, { name: 'Asha Rao' });
  assert.equal(client.email, undefined);
  assert.equal(client.phone, undefined);
});

// In a sidebar-first reading order (a DOCX layout table, a two-column PDF) the
// sidebar often ends "REFERENCES / Available on request", and the main column's
// name, email and phone follow. The references block must not swallow them, and
// a skill line ("Reference Checks") must not open one.
test('a references block ends at "available on request" and at any real section heading', () => {
  const cases = {
    refsEndSidebarThenNameProfile: 'SKILLS\nTally\nExcel\nREFERENCES\nAvailable on request\nASHA RAO\nAccounts Executive\n'
      + 'asha.rao@example.test | +91 98765 43210\nPROFILE\nAccounts executive with five years in retail.\nEXPERIENCE\n'
      + 'Accounts Executive, Example Retail, Apr 2019 - Present\n',
    refsEndSidebarThenNameProfSummary: 'SKILLS\nTally\nExcel\nREFERENCES\nAvailable upon request\nASHA RAO\nasha.rao@example.test\n'
      + '+91 98765 43210\nPROFESSIONAL SUMMARY\nAccounts executive with five years in retail.\nWORK EXPERIENCE\n'
      + 'Accounts Executive, Example Retail, Apr 2019 - Present\n',
    refsEndSidebarNoEmailBelow: 'SKILLS\nTally\nExcel\nGST\nLANGUAGES\nEnglish\nHindi\nREFERENCE\nAvailable on request\nASHA RAO\n'
      + 'Accounts Executive\nasha.rao@example.test | +91 98765 43210\nCAREER OBJECTIVE\nTo grow.\nEXPERIENCE\n'
      + 'Accounts Executive, Example Retail, Apr 2019 - Present\n',
    referencesAvailableOnRequestHeading: 'SKILLS\nTally\nREFERENCES AVAILABLE ON REQUEST\nASHA RAO\n'
      + 'asha.rao@example.test | +91 98765 43210\nEXPERIENCE\nAccounts Executive, Example Retail, Apr 2019 - Present\n',
    referenceSkillThenContact: 'SKILLS\nSourcing\nReference Checks\nOnboarding\nasha.rao@example.test\n+91 98765 43210\nASHA RAO\n'
      + 'HR Recruiter\nEXPERIENCE\nRecruiter, Northwind, 2020 - 2023\n',
    referenceChecksSkill: 'Asha Rao\nHR Recruiter\nSKILLS\nSourcing\nBackground & Reference Checks\n'
      + 'asha.rao@example.test | +91 98765 43210\nEXPERIENCE\nRecruiter, Northwind, 2020 - 2023\n',
  };
  for (const [kind, text] of Object.entries(cases)) {
    const contact = parseContact(text, { name: 'Asha Rao' });
    assert.equal(contact.email, 'asha.rao@example.test', `${kind}: email`);
    assert.equal(contact.phone, '+91 98765 43210', `${kind}: phone`);
  }
});

test('a references heading leads with the reference word', () => {
  for (const line of [
    'REFERENCES', 'References:', 'REFERENCE', 'REFERENCE DETAILS', 'REFEREES DETAILS', 'ACADEMIC REFERENCES',
    'PROFESSIONAL REFERENCES', 'REFERENCES (on request)', 'REFERENCES -', 'REFERENCES AVAILABLE',
    'References Available On Request', 'REFERENCE LIST', 'REFERENCE CONTACTS', 'Reference Information',
  ]) {
    assert.equal(isReferencesHeading(line), true, line);
  }
  for (const line of ['Reference Checks', 'Background & Reference Checks', 'Reference Letters Drafted', 'Cross Reference Tools']) {
    assert.equal(isReferencesHeading(line), false, line);
  }
});

test('a references block closes at the parser\'s section headings too', () => {
  for (const heading of [
    'PROFESSIONAL SUMMARY', 'CAREER OBJECTIVE', 'CORE COMPETENCIES', 'EDUCATIONAL QUALIFICATIONS', 'ACADEMIC PROJECTS',
    'TECHNICAL SKILLS', 'WORK EXPERIENCE', 'CERTIFICATIONS', 'AWARDS', 'LICENSES', 'TECHNOLOGIES', 'TOOLS', 'ABOUT ME',
    'CAREER HISTORY', 'MY JOURNEY', 'PERSONAL DETAILS', 'Professional Experience:',
  ]) {
    const lines = ['REFERENCES', 'Rohan Mehta', 'Finance Manager', heading, 'Something after'];
    assert.deepEqual([...referenceBlock(lines)], [0, 1, 2], heading);
  }
  // A referee's own name and designation keep the block open.
  assert.deepEqual([...referenceBlock(['REFERENCES', 'ROHAN MEHTA', 'Senior Accountant', 'Example Retail'])], [0, 1, 2, 3]);
});

// A shared surname, or the first name alone on a prose line, does not vouch for
// someone else's address.
test('the fallback email is anchored on the first name and sits on a contact-only line', () => {
  const cases = {
    guideSharedSurname: ['Ravi Kumar', 'EDUCATION\nB.Tech, Example Institute, 2019 - 2023\n' + `${filler(10)}\n`
      + 'PROJECTS\nSmart Attendance System\nProject Guide: Dr. Anil Kumar (anil.kumar@college.example.test)'],
    mentorSharedSurname: ['Priya Sharma', `EXPERIENCE\n${filler(12)}\nMentored by Rahul Sharma, rahul.sharma@northwind.example.test`],
    fatherEmailSharedSurname: ['Asha Rao', `EDUCATION\nB.Com, Example College, 2023\n${filler(11)}\nPERSONAL DETAILS\n`
      + "Father's Name: Suresh Rao\nFather's Email: suresh.rao@example.test"],
    familyBusinessEmail: ['Asha Rao', `EXPERIENCE\n${filler(12)}\nAccounts Assistant, Rao Textiles (rao.textiles@example.test), 2019 - 2021`],
    devMailingList: ['Dev Patel', `EXPERIENCE\n${filler(12)}\nOPEN SOURCE\nPatches reviewed on dev@kafka.example.test`],
    clientFirstNameRun: ['Karan Mehta', `EXPERIENCE\n${filler(12)}\n`
      + 'Delivered the CRM for Karan Motors; escalations to karan@karanmotors.example.test'],
  };
  for (const [kind, [name, body]] of Object.entries(cases)) {
    const contact = parseContact(`${name}\n+91 98765 43210\n${body}\n`, { name });
    assert.equal(contact.email, undefined, kind);
    assert.equal(contact.phone, '+91 98765 43210', `${kind}: header phone`);
  }
  // The candidate's own address, in the shapes people write it.
  const low = (email, name = 'Asha Rao') => parseContact(`${name}\n${filler(14)}\n${email}\n`, { name }).email;
  for (const email of ['asha.rao@example.test', 'asha1995@example.test', 'asharao@example.test', 'rao.asha@example.test',
    'a.rao@example.test', 'arao91@example.test']) {
    assert.equal(low(email), email, email);
  }
  assert.equal(low('ks.ramesh@example.test', 'K S Ramesh'), 'ks.ramesh@example.test');
  assert.equal(low('Asha Rao | asha.rao@example.test | Pune, Maharashtra'), 'asha.rao@example.test');
  // A surname alone, or another person's first name, does not vouch.
  for (const email of ['rao@example.test', 'suresh.rao@example.test', 'rao.textiles@example.test', 'r.asha@example.test']) {
    assert.equal(low(email), undefined, email);
  }
  assert.equal(emailMatchesName('anil.kumar@college.example.test', 'Ravi Kumar'), false);
  assert.equal(emailMatchesName('ravi.kumar@example.test', 'Ravi Kumar'), true);
});

// A month-year range beside the candidate's email, low on the page, is not
// their phone.
test('the fallback phone is never a month-year date range', () => {
  for (const range of ['01.2019 - 12.2023', '2019.01 - 2023.12', '01/2019 - 12/2023', 'Jan 2019 - Dec 2023', '1.2019 – 12.2023']) {
    for (const text of [
      `Asha Rao\n${filler(14)}\nasha.rao@example.test\n${range}\n`,
      `Asha Rao\n${filler(14)}\nasha.rao@example.test | ${range}\n`,
    ]) {
      assert.equal(parseContact(text, { name: 'Asha Rao' }).phone, undefined, range);
    }
  }
  // The candidate's own number beside the email still comes through.
  assert.equal(parseContact(`Asha Rao\n${filler(14)}\nasha.rao@example.test\n+91 98765 43210\n`, { name: 'Asha Rao' }).phone,
    '+91 98765 43210');
});

test('a references block closes on a furnished-on-request line but not on its "(on request)" heading', () => {
  assert.deepEqual([...referenceBlock(['REFERENCES', 'Furnished upon request', 'ASHA RAO', 'asha.rao@example.test'])], [0, 1]);
  assert.deepEqual([...referenceBlock(['REFERENCES', '(On request)', 'ASHA RAO'])], [0, 1]);
  assert.deepEqual([...referenceBlock(['REFERENCES (on request)', 'Rohan Mehta', 'rohan.mehta@example.test'])], [0, 1, 2]);
  // A referee's own line mentioning a request keeps the block open.
  assert.deepEqual([...referenceBlock(['REFERENCES', 'Rohan Mehta', 'Phone shared on request', 'Finance Manager'])],
    [0, 1, 2, 3]);
});

test('a first initial is taken from the name, not from its Dr./Mr. prefix', () => {
  assert.equal(emailMatchesName('a.rao@example.test', 'Dr. Asha Rao'), true);
  assert.equal(emailMatchesName('d.rao@example.test', 'Dr. Asha Rao'), false);
  assert.equal(emailMatchesName('asha.rao@example.test', 'Dr. Asha Rao'), true);
});

// The same for the header read: a Europass-style dates column
// ("01.2019 - 12.2023") in the first 12 lines is not a phone.
test('a numeric month-year range is never the header phone', () => {
  for (const range of ['01.2019 - 12.2023', '2019.01 - 2023.12', '1.2019-12.2023']) {
    assert.equal(findPhone(range), null, range);
  }
  const header = parseContact('Asha Rao\nasha.rao@example.test\nWORK EXPERIENCE\n01.2019 - 12.2023\nAccounts Executive\n',
    { name: 'Asha Rao' });
  assert.equal(header.phone, undefined);
  assert.equal(findPhone('+91 98765 43210'), '+91 98765 43210');
  assert.equal(findPhone('011-2019-2034'), '011-2019-2034', 'a landline with year-like groups is still a phone');
});

// An email line that also carries a date range is still contact-only: a range
// is not prose, and never the phone.
test('a date range on the low email line neither blocks the email nor becomes the phone', () => {
  const low = (line) => parseContact(`Asha Rao\n${filler(14)}\n${line}\n`, { name: 'Asha Rao' });
  const dotted = low('asha.rao@example.test | 01.2019 - 12.2023');
  assert.equal(dotted.email, 'asha.rao@example.test');
  assert.equal(dotted.phone, undefined);
  const withPhone = low('asha.rao@example.test | 2019 - 2023 | +91 98765 43210');
  assert.equal(withPhone.email, 'asha.rao@example.test');
  assert.equal(withPhone.phone, '+91 98765 43210');
});
