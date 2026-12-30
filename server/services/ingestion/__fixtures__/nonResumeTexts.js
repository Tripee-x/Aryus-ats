'use strict';
// Synthetic documents that are NOT resumes, written the way the real thing is
// laid out so resumeSignals is tested against their actual vocabulary. Every
// name, number, address and organisation here is fictional (specimen ids use
// all-zero or sequential digits, emails use example.test).

const PAYSLIP = `Northwind Logistics Private Limited
12 Example Road, Pune 411001
PAYSLIP FOR THE MONTH OF AUGUST 2026
Employee Name: Asha Rao    Employee ID: NW-10442
Designation: Senior Software Engineer    Department: Engineering
Date of Joining: 12 Jan 2021    Pay Period: 01 Aug 2026 - 31 Aug 2026
Bank A/c: XXXXXXXX0000    UAN: 000000000000
Earnings    Amount    Deductions    Amount
Basic Salary    45,000.00    Provident Fund    5,400.00
House Rent Allowance    18,000.00    Professional Tax    200.00
Special Allowance    22,000.00    Income Tax    6,500.00
Gross Earnings    85,000.00    Total Deductions    12,100.00
Net Pay: 72,900.00 (Rupees Seventy Two Thousand Nine Hundred Only)
For queries write to payroll@northwind.example.test
This is a computer generated document and does not require a signature.`;

const SALARY_SLIP = `SALARY SLIP - JULY 2026
Example Retail Pvt Ltd
Name: Rohan Mehta    Designation: Store Manager    Location: Mumbai
Earnings: Basic 30,000 | HRA 12,000 | Conveyance 1,600
Deductions: PF 3,600 | ESI 0 | TDS 1,200
Gross Earnings: 43,600    Total Deductions: 4,800    Net Pay: 38,800
Paid by bank transfer on 31 Jul 2026.`;

const JOB_DESCRIPTION = `Job Description: Senior Backend Engineer
Northwind Logistics | Pune, India | Full-time
About the Role
We are looking for a Senior Backend Engineer to join our platform team and own the
services that move two million parcels a day.
What You Will Do
- Design and build REST APIs in Node.js and PostgreSQL
- Lead code reviews and mentor two junior developers
- Work with the product manager on quarterly planning
Requirements
- 5+ years of experience as a software engineer
- B.Tech or equivalent degree in Computer Science
Skills
Node.js, PostgreSQL, Kafka, AWS, Docker
Experience
5 - 8 years
Education
B.Tech / M.Tech in Computer Science or a related field
How to Apply
Send your resume to careers@northwind.example.test or call +91 90000 00000 before 30 Oct 2026.
Apply now.`;

const JOB_SUMMARY = `Job Summary
Role: Data Analyst (Contract, 6 months)
Location: Bengaluru / Hybrid
Responsibilities
Build weekly dashboards in Power BI; clean sales data in SQL; present findings to the
regional managers. Work closely with the finance analyst team from Jan 2027.
Qualifications
Bachelor's degree in statistics, economics or engineering. 2+ years as an analyst.
Skills
SQL, Excel, Power BI
Apply now at jobs.example.test`;

const PROJECT_REPORT = `A PROJECT REPORT ON
SMART ATTENDANCE SYSTEM USING FACE RECOGNITION
Submitted in partial fulfilment of the requirements for the award of the degree of
BACHELOR OF TECHNOLOGY
in
COMPUTER SCIENCE AND ENGINEERING
Submitted by
Asha Rao (Reg. No. 00000001)
Karan Shah (Reg. No. 00000002)
Under the guidance of
Dr. K. Menon, Assistant Professor
DEPARTMENT OF COMPUTER SCIENCE AND ENGINEERING
EXAMPLE INSTITUTE OF TECHNOLOGY, PUNE
2022 - 2023
BONAFIDE CERTIFICATE
Certified that this project report is the bonafide work of the students named above,
who carried out the project work under my supervision.
DECLARATION
We hereby declare that the project work entitled above is our original work.
ACKNOWLEDGEMENT
We express our sincere gratitude to our guide and to the head of the department.
ABSTRACT
This project builds an attendance system that recognises students from a classroom camera.
Chapter 1 Introduction
Education institutions still record attendance by hand. Skills required: Python, OpenCV.
Chapter 2 Literature Survey
Jan 2023 - Apr 2023 implementation; the lead developer role rotated weekly.`;

const AADHAAR_FRONT = `GOVERNMENT OF INDIA
Asha Rao
DOB: 01/01/1995
Female
0000 0000 0000
Aadhaar - Aam Aadmi ka Adhikar
Unique Identification Authority of India`;

const AADHAAR_BACK = `UNIQUE IDENTIFICATION AUTHORITY OF INDIA
Address: C/O Example Rao, 12 Example Lane, Kothrud, Pune, Maharashtra - 411038
0000 0000 0000
1947    help@uidai.gov.in    www.uidai.gov.in
Aadhaar is a proof of identity, not of citizenship.`;

const PAN_CARD = `INCOME TAX DEPARTMENT    GOVT. OF INDIA
Permanent Account Number Card
AAAAA0000A
Name
ASHA RAO
Father's Name
EXAMPLE RAO
Date of Birth
01/01/1995
Signature`;

const VOTER_ID = `ELECTION COMMISSION OF INDIA
IDENTITY CARD
AAA0000000
Elector's Name : Asha Rao
Father's Name : Example Rao
Sex : Female
Date of Birth : 01-01-1995
Address : 12 Example Lane, Pune 411038
Electoral Registration Officer`;

const DRIVING_LICENCE = `DRIVING LICENCE
Union of India - Maharashtra State Motor Driving Licence
DL No: MH00 00000000000
Name: Asha Rao    S/D/W of: Example Rao
Date of Issue: 01-01-2020    Valid Till: 31-12-2039
Class of Vehicle: LMV, MCWG
Licensing Authority: RTO Pune`;

const PASSPORT = `REPUBLIC OF INDIA
PASSPORT
Type P    Country Code IND    Passport No. A0000000
Surname RAO    Given Name(s) ASHA
Nationality INDIAN    Sex F    Date of Birth 01/01/1995
Place of Birth PUNE    Date of Issue 01/01/2020    Date of Expiry 31/12/2029`;

const MARKSHEET = `STATEMENT OF MARKS
Board of Secondary Education
Candidate: Rohan Deshmukh   Roll No: 220145
Subject          Marks Obtained   Maximum Marks
English                78                100
Mathematics            81                100
Science                74                100
Result: PASS`;

const BANK_STATEMENT = `ACCOUNT STATEMENT (sample, fictional)
Account Holder: Vikram Singh    Account No: 0000000000
Date        Description              Debit      Credit     Balance
01-Feb-26   Opening Balance                                12,500.00
03-Feb-26   Salary Credit                       45,000.00  57,500.00
10-Feb-26   Electricity Bill        2,100.00               55,400.00`;

const OFFER_LETTER = `Nimbus Labs Pvt Ltd
12 MG Road, Bengaluru

Offer of Employment

Dear Rahul Verma,

We are pleased to offer you the position of Software Engineer at Nimbus Labs Pvt Ltd,
effective 1 July 2026. Your annual cost to company will be INR 12,00,000, payable monthly.
You will report to the Engineering Manager, Platform team.

Please sign and return a copy of this letter by 20 June 2026. For any questions contact
hr@nimbuslabs.example.test or +91 80000 12345.

Sincerely,
Anita Rao
HR Manager`;

// Worded differently from JOB_DESCRIPTION above and from each other: none uses
// "about the role" or "how to apply", and each scores 6 on the resume signals
// alone, enough to pass as a resume.
const JD_KEY_RESPONSIBILITIES = `Senior Backend Engineer
Northwind Logistics - Pune
Key Responsibilities
- Design REST APIs
- Mentor developers
Requirements
- 5+ years experience as an engineer
- B.Tech in CS
Skills
Node.js, PostgreSQL
Experience
5 - 8 years
Education
B.Tech / M.Tech
Interested candidates may send their CV to careers@northwind.example.test`;

const JD_WE_ARE_HIRING = `We're hiring: Data Analyst
Role Overview
You will build dashboards.
Qualifications
Bachelor's degree; 2+ years as analyst
Skills
SQL, Power BI
Experience
2 - 4 years
Email resumes to jobs@example.test`;

const JD_TITLE_ONLY = `Job Description
Position: Java Developer
Experience: 3 - 5 years
Skills
Java, Spring
Education
B.Tech
Responsibilities
Develop services as a developer.
Contact: hr@example.test`;

const APPOINTMENT_LETTER = `Northwind Labs Pvt Ltd
Appointment Letter
Date: 01 Jun 2026
To, Asha Rao
Subject: Appointment as Software Engineer
We are delighted to appoint you as Software Engineer effective 1 July 2026. Your CTC will be INR 12,00,000.
Please report to the Engineering Manager. Contact hr@northwind.example.test.
Regards,
HR Manager`;

// Has EXPERIENCE and SKILLS headings, a date range and a role word, so it
// scores 7 on those signals; only its title says what it is.
const INTERNSHIP_REPORT = `INTERNSHIP REPORT
Submitted by
Asha Rao
B.Tech CSE, 2019 - 2023
DECLARATION
I declare this report is my own work.
ACKNOWLEDGEMENT
I thank my mentor at Northwind Labs.
EXPERIENCE
Intern, Northwind Labs, Jan 2023 - Jun 2023
SKILLS
Python`;

module.exports = {
    PAYSLIP,
    SALARY_SLIP,
    JOB_DESCRIPTION,
    JOB_SUMMARY,
    PROJECT_REPORT,
    AADHAAR_FRONT,
    AADHAAR_BACK,
    PAN_CARD,
    VOTER_ID,
    DRIVING_LICENCE,
    PASSPORT,
    MARKSHEET,
    BANK_STATEMENT,
    OFFER_LETTER,
    JD_KEY_RESPONSIBILITIES,
    JD_WE_ARE_HIRING,
    JD_TITLE_ONLY,
    APPOINTMENT_LETTER,
    INTERNSHIP_REPORT,
};
