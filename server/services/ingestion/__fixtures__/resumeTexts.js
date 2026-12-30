'use strict';
// Synthetic RESUMES that use the vocabulary of the non-resume documents in
// nonResumeTexts.js: a fresher's "under the guidance of" and closing
// DECLARATION, personal details listing passport, Aadhaar and licence, a
// payroll executive's payslips, a recruiter's job descriptions. Each one must
// stay a resume with no negative family matched. Every name, number and
// organisation is fictional (emails use example.test, ids are all zeros).

const HEAD = 'Asha Rao\nasha.rao@example.test | +91 98765 43210\n';

const FRESHER_DECLARATION_GUIDANCE = `${HEAD}OBJECTIVE
To work in a challenging environment.
EDUCATION
B.Tech CSE, Example Institute of Technology, 2019 - 2023, CGPA 8.1
PROJECTS
Smart Attendance System - developed under the guidance of Dr. K. Menon
SKILLS
Python, OpenCV
DECLARATION
I hereby declare that the above information is true.`;

const FRESHER_DECLARATION_ONLY = `${HEAD}OBJECTIVE
To work in a challenging environment.
EDUCATION
B.Tech CSE, Example Institute of Technology, 2019 - 2023, CGPA 8.1
PROJECTS
Smart Attendance System
SKILLS
Python, OpenCV
DECLARATION
I hereby declare that the above information is true.`;

const FRESHER_GUIDANCE_ONLY = `${HEAD}OBJECTIVE
To work in a challenging environment.
EDUCATION
B.Tech CSE, Example Institute of Technology, 2019 - 2023, CGPA 8.1
PROJECTS
Smart Attendance System under the guidance of Dr. K. Menon
SKILLS
Python, OpenCV`;

const FRESHER_PERSONAL_DETAILS = `${HEAD}CAREER OBJECTIVE
Seeking an entry-level role.
EDUCATION
B.Com, Example College, 2020 - 2023
SKILLS
Tally, Excel
PERSONAL DETAILS
Date of Birth: 01/01/2002
Passport No: A0000000
Aadhaar No: 0000 0000 0000
Driving Licence: Yes
Languages Known: English, Hindi
DECLARATION
I hereby declare that the above details are correct.`;

// No date ranges at all, only single years: the skeleton still holds because
// the contact line is at the top and the resume has its headings.
const FRESHER_PERSONAL_DETAILS_YEARS_ONLY = `${HEAD}OBJECTIVE
Seeking an entry-level role in accounts.
EDUCATION
B.Com, Example College, 2023
HSC, Example Junior College, 2020
SKILLS
Tally, Excel
PERSONAL DETAILS
Passport No: A0000000
Aadhaar No: 0000 0000 0000
Driving Licence: MH00 00000000000
DECLARATION
I hereby declare that the above details are correct.`;

const FRESHER_BOTH_FAMILIES = `${HEAD}OBJECTIVE
Seeking a role.
EDUCATION
B.Tech, Example Institute of Technology, 2019 - 2023
PROJECTS
Mini project in partial fulfilment of B.Tech, under the guidance of Prof. Rao
SKILLS
C, Java
PERSONAL DETAILS
Passport Number: A0000000
Aadhaar: 0000 0000 0000
DECLARATION
I hereby declare the above is true.`;

const EXPERIENCED_PERSONAL_DETAILS = `${HEAD}SUMMARY
Accountant with 6 years.
EXPERIENCE
Senior Accountant, Example Retail Pvt Ltd, Apr 2019 - Present
Accountant, Northwind Traders, Jun 2016 - Mar 2019
EDUCATION
B.Com, Example College, 2016
PERSONAL DETAILS
Passport No: A0000000
Driving Licence: MH00 0000
DECLARATION
I hereby declare the above is true.`;

const NURSE_PERSONAL_DETAILS = `Meena Iyer
meena.iyer@example.test | +91 90000 11111
PROFILE
Staff nurse with five years of ICU care.
EXPERIENCE
Staff Nurse, Example Hospital, Pune, 2019 - Present
EDUCATION
B.Sc Nursing, Example College of Nursing, 2019
PERSONAL DETAILS
Date of Birth: 01/01/1996
Passport No: A0000000
Aadhaar No: 0000 0000 0000
Driving Licence: Yes
DECLARATION
I hereby declare that the information above is true.`;

const SEAFARER_CV = `CURRICULUM VITAE
Ravi Kumar
Passport No: A0000000 | CDC No: MUM000000
ravi.kumar@example.test | +91 90000 22222
Rank: Second Officer
SEA SERVICE
MV Example Star, Second Officer, Jan 2021 - Aug 2021
MV Example Moon, Third Officer, Mar 2019 - Oct 2019
CERTIFICATES
COC Class II, STCW Basic Safety
EDUCATION
B.Sc Nautical Science, 2017`;

const PAYROLL_EXECUTIVE = `Rohan Mehta
rohan.mehta@example.test
EXPERIENCE
Payroll Executive, Example Retail
Mar 2020 - Present
Prepared salary slips and payslips; reconciled gross earnings, total deductions and net pay each pay period.
EDUCATION
B.Com, Example College, 2019
SKILLS
Tally, Excel`;

const PAYROLL_EXECUTIVE_SPARSE = `Rohan Mehta
rohan.mehta@example.test
EXPERIENCE
Payroll Executive, Example Retail, 2020 - Present
Prepared payslips and computed net pay.
SKILLS
Tally`;

const RECRUITER = `Priya Nair
priya.nair@example.test
SUMMARY
Technical recruiter.
EXPERIENCE
Talent Acquisition Specialist, Northwind, Jan 2021 - Present
Wrote job descriptions with hiring managers; ran "Apply now" campaigns on LinkedIn.
EDUCATION
MBA HR, Example Institute of Management, 2020
SKILLS
Sourcing, ATS`;

const RECRUITER_JOB_DESCRIPTION_LABEL = `Priya Nair
priya.nair@example.test
EXPERIENCE
Recruiter, Northwind, 2021 - Present
Job Description: Sourced candidates; wrote the "About the Role" and "How to Apply" sections of postings.
EDUCATION
MBA, 2020`;

const JOB_DESCRIPTION_LABELS_UNDER_ROLES = `Asha Rao
asha.rao@example.test
EXPERIENCE
Software Engineer, Northwind Labs, 2021 - Present
Job Description: Built APIs.
Junior Developer, Acme, 2019 - 2021
Job Summary: Maintained the billing module.
EDUCATION
B.Tech, 2019`;

const RESPONSIBILITIES_DECLARATION = `${HEAD}EXPERIENCE
Software Engineer, Northwind Labs
Jan 2021 - Present
Responsibilities
Built payment APIs in Java.
EDUCATION
B.Tech, Example Institute of Technology, 2020
SKILLS
Java, SQL
DECLARATION
I hereby declare that the above information is true to the best of my knowledge.`;

const RESEARCHER_ACKNOWLEDGEMENTS = `${HEAD}EDUCATION
M.Tech, Example Institute of Technology, 2021 - 2023
PUBLICATIONS
A. Rao, "Smart grids", Acknowledgements: DST grant
Thesis submitted by the candidate in partial fulfilment of M.Tech
SKILLS
MATLAB`;

const KYC_EXECUTIVE = `Asha Rao
asha.rao@example.test
EXPERIENCE
KYC Executive, Example Bank, 2020 - Present
Verified Aadhaar and PAN details and passport numbers for new accounts.
EDUCATION
B.Com, 2019`;

const NO_HEADINGS_PASSPORT = `Asha Rao
asha.rao@example.test | +91 98765 43210
Software Engineer at Northwind Labs, 2021 - Present
B.Tech, Example Institute, 2017 - 2021
Passport No: A0000000`;

// A non-resume family's title in lines 2-5 must not refuse a document that has
// a full resume skeleton. Nor must a sidebar-first reading order, which pushes
// the fresher's contact below line 12, where the skeleton check does not see it
// and the personal-detail phrases count. The first six are plausible; the last
// four are contrived but must not be refused either.
const JOB_SUMMARY_HEADING = `Asha Rao
Senior Accountant
asha.rao@example.test | +91 98765 43210
Job Summary
Chartered accountant with 8 years in audit and taxation.
WORK EXPERIENCE
Senior Accountant, Example Retail, Apr 2019 - Present
EDUCATION
B.Com, Example College, 2016`;

const JOB_SUMMARY_LABEL = `Asha Rao
asha.rao@example.test | +91 98765 43210
Job Summary: Store manager with 10 years in retail operations.
EXPERIENCE
Store Manager, Example Retail, 2016 - Present
EDUCATION
BBA, 2015`;

const GOVERNMENT_OFFICER = `Asha Rao
Government of India, Ministry of Example Affairs
asha.rao@example.test
EXPERIENCE
Section Officer, Ministry of Example Affairs, 2015 - Present
EDUCATION
M.A., Example University, 2014`;

const PHD_THESIS_HEADER = `Dr. Asha Rao
PhD, Example Institute of Science
Thesis on graph neural networks for power grids
asha.rao@example.test
EDUCATION
PhD, Example Institute of Science, 2019 - 2024
PUBLICATIONS
Rao A., "Grids", 2023
EXPERIENCE
Research Associate, Example Lab, 2024 - Present`;

const SIDEBAR_FIRST_FRESHER = `SKILLS
Python
SQL
Excel
LANGUAGES
English
Hindi
HOBBIES
Chess
Reading
PERSONAL DETAILS
Passport No: A0000000
Aadhaar No: 0000 0000 0000
Asha Rao
asha.rao@example.test | +91 98765 43210
EDUCATION
B.Com, Example College, 2023
DECLARATION
I hereby declare the above is true.`;

// The same fresher as a Word layout table, in the order extractDocument
// reads it (sidebar cell first).
const SIDEBAR_FIRST_FRESHER_DOCX = `SKILLS
Python
SQL
Excel
LANGUAGES
English
Hindi
HOBBIES
Chess
PERSONAL DETAILS
Date of Birth: 01/01/2002
Passport No: A0000000
Driving Licence: Yes
Asha Rao
asha.rao@example.test | +91 98765 43210
OBJECTIVE
Seeking an entry-level accounts role.
EDUCATION
B.Com, Example College, 2023
HSC, Example Junior College, 2020
DECLARATION
I hereby declare that the above details are correct.`;

const JOB_DESCRIPTION_WRITER = `Asha Rao
asha.rao@example.test
Job Description Writer | HR Content Specialist
EXPERIENCE
HR Content Specialist, Northwind, 2021 - Present
EDUCATION
MBA HR, 2020`;

const INTERNSHIP_REPORT_REVIEWER = `Asha Rao
asha.rao@example.test
Internship Report reviewer for the placement cell
EDUCATION
B.Tech, Example Institute, 2019 - 2023
SKILLS
Python`;

const EXPERIENCE_LETTER_ON_REQUEST = `Asha Rao
asha.rao@example.test | +91 98765 43210
Experience Letter available on request
EXPERIENCE
Analyst, Northwind, 2020 - 2023
EDUCATION
B.Com, 2019`;

const PASSPORT_LINE = `Asha Rao
asha.rao@example.test
Passport
EXPERIENCE
Marine Engineer, Example Shipping, 2018 - Present
EDUCATION
B.E. Marine, 2017`;

module.exports = {
    FRESHER_DECLARATION_GUIDANCE,
    FRESHER_DECLARATION_ONLY,
    FRESHER_GUIDANCE_ONLY,
    FRESHER_PERSONAL_DETAILS,
    FRESHER_PERSONAL_DETAILS_YEARS_ONLY,
    FRESHER_BOTH_FAMILIES,
    EXPERIENCED_PERSONAL_DETAILS,
    NURSE_PERSONAL_DETAILS,
    SEAFARER_CV,
    PAYROLL_EXECUTIVE,
    PAYROLL_EXECUTIVE_SPARSE,
    RECRUITER,
    RECRUITER_JOB_DESCRIPTION_LABEL,
    JOB_DESCRIPTION_LABELS_UNDER_ROLES,
    RESPONSIBILITIES_DECLARATION,
    RESEARCHER_ACKNOWLEDGEMENTS,
    KYC_EXECUTIVE,
    NO_HEADINGS_PASSPORT,
    JOB_SUMMARY_HEADING,
    JOB_SUMMARY_LABEL,
    GOVERNMENT_OFFICER,
    PHD_THESIS_HEADER,
    SIDEBAR_FIRST_FRESHER,
    SIDEBAR_FIRST_FRESHER_DOCX,
    JOB_DESCRIPTION_WRITER,
    INTERNSHIP_REPORT_REVIEWER,
    EXPERIENCE_LETTER_ON_REQUEST,
    PASSPORT_LINE,
};
