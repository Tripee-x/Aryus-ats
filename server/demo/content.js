/**
 * The demo's fictional people, companies and jobs. Nobody here is real.
 *
 * Everything the screening engine produced (rubric, scores, evidence, interview
 * reports) is NOT in this file: it is in snapshot.json and snapshot-node.json, one per
 * scored job, exported from real runs by scripts/buildDemoSnapshot.js. `day` is days before the reset.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const NODE_APPLICANTS = require('./nodeApplicants');

const RESUMES = path.join(__dirname, 'resumes');
const readJd = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8').trim();

const COMPANIES = [
    {
        key: 'kaveri', name: 'Kaveri Payments', industry: 'Finance & Banking', website: 'https://kaveri-payments.example.com', address: 'Indiranagar, Bengaluru', portalAccessCode: 'kaveri',
        group: 'Kaveri Engineering', spoc: { name: 'Lakshmi Narayan', email: 'lakshmi.narayan@example.com', phone: '+91 00000 00211', designation: 'Head of Talent' },
    },
    {
        key: 'nimbus', name: 'Nimbus Retail Labs', industry: 'E-Commerce', website: 'https://nimbus-retail.example.com', address: 'Baner, Pune', portalAccessCode: 'nimbus',
        group: 'Nimbus Storefront', spoc: { name: 'Zubin Contractor', email: 'zubin.contractor@example.com', phone: '+91 00000 00212', designation: 'Engineering Manager' },
    },
    {
        key: 'orchard', name: 'Orchard Health Analytics', industry: 'Healthcare & Life Sciences', website: 'https://orchard-health.example.com', address: 'HITEC City, Hyderabad', portalAccessCode: 'orchard',
        group: 'Orchard Data', spoc: { name: 'Tara Fernandes', email: 'tara.fernandes@example.com', phone: '+91 00000 00213', designation: 'Data Lead' },
    },
];

// `account` staff are the public logins (services/demo/config.js). The other two
// exist so reviews and notes have an author; their password is random.
const STAFF = [
    { key: 'manager', account: true, name: 'Nisha Kapoor', phone: '+91 00000 00221', location: 'Bengaluru' },
    { key: 'recruiter', account: true, name: 'Karthik Subramanian', phone: '+91 00000 00222', location: 'Bengaluru' },
    { key: 'reviewer', role: 'employee', email: 'devika.pillai@example.com', name: 'Devika Pillai', phone: '+91 00000 00223', location: 'Hyderabad' },
    { key: 'bdm', role: 'bdm', email: 'rohan.bhatia@example.com', name: 'Rohan Bhatia', phone: '+91 00000 00224', location: 'Mumbai' },
];

const STAGES = ['shortlist', 'recruiter_screen', 'manager_approval', 'ai_round', 'ai_review', 'tech_team_review', 'client_submission', 'real_interview', 'document_check', 'closing'];

const JOBS = [
    {
        key: 'backend', company: 'kaveri', day: 24, status: 'published', title: 'Senior Backend Engineer, Payments Reconciliation', department: 'Engineering',
        location: 'Bengaluru', workMode: 'hybrid', description: readJd('jd-backend.txt'), requiredSkills: ['PostgreSQL', 'Java', 'Go', 'Payments', 'Distributed Systems'], preferredSkills: ['Kafka', 'PCI-DSS'],
        minExperience: 4, maxExperience: 8, salaryMin: 35, salaryMax: 55, industryType: 'Finance & Banking', numberOfOpenings: 2, stages: STAGES,
        interviewSettings: { mcqQuestions: 0, chatQuestions: 4, videoQuestions: 0, difficulty: 'intermediate' },
        interviewQuestions: [
            { question: 'Tell me about a production system you owned end to end. What did owning it involve?', category: 'technical' },
            { question: 'Describe a reconciliation break you diagnosed. How did you find the root cause?', category: 'technical' },
            { question: 'How do you make a retry safe when the first attempt may already have moved money?', category: 'technical' },
            { question: 'How do you work with finance or operations teams who depend on your system?', category: 'personal' },
        ],
    },
    {
        key: 'frontend', company: 'nimbus', day: 17, status: 'published', title: 'Frontend Engineer, Checkout', department: 'Engineering',
        location: 'Pune', workMode: 'hybrid', requiredSkills: ['React', 'TypeScript', 'CSS'], preferredSkills: ['Next.js', 'Accessibility'],
        minExperience: 3, maxExperience: 7, salaryMin: 22, salaryMax: 36, industryType: 'E-Commerce', numberOfOpenings: 1, stages: ['shortlist', 'recruiter_screen', 'client_submission', 'real_interview', 'closing'],
        description: `Nimbus Retail Labs is hiring a frontend engineer for its checkout team in Pune (hybrid, 2 days in office).

You will own the pages between the cart and the order confirmation: address, delivery slot, payment and review. Around 600,000 orders a month pass through them, so speed and correctness both matter.

What you will do
- Build and maintain checkout screens in React and TypeScript.
- Keep the flow fast on mid-range Android phones, and measure it.
- Work with designers on accessible forms and error states.
- Join the on-call rotation for the storefront.

What we are looking for
- 3 or more years building production React applications.
- Solid TypeScript and CSS, including responsive layouts.
- Experience measuring and improving page performance.
- Practical knowledge of accessibility (WCAG 2.1 AA).

Nice to have
- Next.js, or another server-rendered React framework.
- Payment page or checkout experience.`,
    },
    {
        key: 'analyst', company: 'orchard', day: 12, status: 'published', title: 'Data Analyst, Clinical Operations', department: 'Data',
        location: 'Hyderabad', workMode: 'onsite', requiredSkills: ['SQL', 'Python', 'Power BI'], preferredSkills: ['Healthcare'],
        minExperience: 2, maxExperience: 5, salaryMin: 12, salaryMax: 20, industryType: 'Healthcare & Life Sciences', numberOfOpenings: 3, stages: ['shortlist', 'recruiter_screen', 'client_submission', 'real_interview', 'closing'],
        description: `Orchard Health Analytics helps hospital groups plan beds, staff and theatre time. We are hiring data analysts for our clinical operations team in Hyderabad.

What you will do
- Write and maintain the SQL behind our daily operations reports.
- Build Power BI dashboards that ward managers actually use.
- Investigate data quality problems with hospital IT teams.
- Present findings to non-technical colleagues.

What we are looking for
- 2 or more years as a data or business analyst.
- Strong SQL, including window functions.
- Python for analysis (pandas).
- Clear written English.

Nice to have
- Experience with hospital or insurance data.`,
    },
    {
        key: 'qa', company: 'nimbus', day: 3, status: 'draft', title: 'QA Automation Engineer', department: 'Quality',
        location: 'Remote', workMode: 'remote', requiredSkills: ['Playwright', 'JavaScript', 'API Testing'], preferredSkills: ['Performance Testing'],
        minExperience: 3, maxExperience: 6, salaryMin: 15, salaryMax: 26, industryType: 'E-Commerce', numberOfOpenings: 1, stages: ['shortlist', 'recruiter_screen', 'closing'],
        description: `Draft. Nimbus Retail Labs needs a QA automation engineer to look after the regression suite for its storefront and order APIs.

What you will do
- Extend the Playwright suite and keep it reliable.
- Add contract tests for the order and refund APIs.
- Report release readiness to the engineering manager.

What we are looking for
- 3 or more years of test automation in JavaScript or TypeScript.
- Experience testing REST APIs.
- Comfort reading application code to find the cause of a failure.`,
    },
    {
        key: 'node', company: 'nimbus', day: 20, status: 'published', title: 'Senior Backend Engineer, Node.js', department: 'Engineering',
        location: 'Pune', workMode: 'hybrid', description: readJd('jd-node.txt'), requiredSkills: ['Node.js', 'TypeScript', 'PostgreSQL', 'Kafka', 'Microservices'], preferredSkills: ['NestJS', 'Go', 'React', 'AWS', 'MongoDB', 'Redis'],
        minExperience: 3, maxExperience: 12, salaryMin: 28, salaryMax: 48, industryType: 'E-Commerce', numberOfOpenings: 3, stages: ['shortlist', 'recruiter_screen', 'manager_approval', 'tech_team_review', 'client_submission', 'real_interview', 'document_check', 'closing'],
    },
];

const CHAT_DONE = 'Thanks for your responses. Your AI assessment has been submitted for review.';
const chat = (...answers) => {
    const questions = ['Welcome. Please briefly introduce yourself and your current role.', ...JOBS[0].interviewQuestions.map((q) => q.question)];
    return [...answers.flatMap((text, i) => [{ sender: 'ai', text: questions[i] }, { sender: 'user', text }]), { sender: 'ai', text: CHAT_DONE }];
};

// Applications to the two scored jobs. `file` is the resume; `who` says how it arrived
// (self: applied on the site, staff: uploaded one by one, bulk: the bulk upload).
const BACKEND_APPLICANTS = [
    {
        key: 'A', file: 'A-strong-meera-raghavan.pdf', name: 'Meera Raghavan', day: 18, who: 'self', stage: 'closing', status: 'hired', currentCTC: '38', expectedCTC: '48', noticePeriod: '60 days',
        interview: chat(
            'I am a senior backend engineer at Zenith Payments in Bengaluru. I own the settlement reconciliation service there.',
            'The reconciliation service at Zenith. I designed the matching engine, I run the deployments, I am on the on-call rotation and I set the roadmap with the finance team.',
            'We had matches failing every month end. I compared the raw gateway file with what we had parsed and found that partial settlements were arriving as two lines with one reference. The matcher took the first and left the second as a break. I changed it to group by reference before matching and backfilled three months.',
            'Every payout carries an idempotency key that is written in the same transaction as the ledger entry. A retry with the same key returns the first result. For partner banks that do not support keys we query status before resending.',
            'I sit with them during close every month. They keep a list of the breaks that cost them the most time, and that list decides what I fix first.',
        ),
    },
    { key: 'F', file: 'F-career-gap-strong-anita-desouza.pdf', name: 'Anita D Souza', day: 15, who: 'self', stage: 'real_interview', status: 'interview_in_progress', currentCTC: '34', expectedCTC: '42', noticePeriod: '45 days', followUp: { inDays: 0, note: 'Confirm the panel for the live interview.' } },
    {
        key: 'C', file: 'C-hidden-gem-fatima-sheikh.pdf', name: 'Fatima Sheikh', day: 13, who: 'self', stage: 'tech_team_review', status: 'under_review', currentCTC: '26', expectedCTC: '38', noticePeriod: '90 days',
        interview: chat(
            'I am an assistant manager in technology at Deccan Mercantile Bank. My title sounds administrative, but I run the platform that reconciles the core ledger with clearing files.',
            'The reconciliation and exception platform. I have owned it since 2020: the design, the production support and the evidence we give the auditors each year.',
            'One correspondent bank changed its file cut-off without telling us, so entries after 6 pm fell into the next day and showed as breaks on both days. I found it by plotting break times. I added a value-date rule for that bank and an alert when a file arrives outside its usual window.',
            'We never resend blindly. Each instruction has a unique reference and a state. A retry is allowed only from the state that proves the first one did not post, and the posting itself checks the reference again.',
            'The operations division uses the system all day. I hold a weekly review with them and publish the open exceptions, so nobody has to ask me for a number.',
        ),
    },
    {
        key: 'J', file: 'J-nontraditional-strong-priya-menon.pdf', name: 'Priya Menon', day: 11, who: 'self', stage: 'ai_review', status: 'interview_completed', currentCTC: '24', expectedCTC: '36', noticePeriod: '30 days',
        interview: chat(
            'I am a backend engineer at Harbour Payments in Kochi. I studied commerce and moved to engineering through a bootcamp.',
            'The settlement reconciliation service. I look after the Go matching engine, its deployments, the dashboards and the pager.',
            'Netting was finishing after the cut-off on busy days. The breaks queue table had grown and the planner was scanning all of it. I partitioned it by value date, and the run now ends well before cut-off.',
            'Keys on every request, stored with the result. I would also want a daily job that compares what we think we sent with what the bank says, because a key does not protect you from a bug in your own code.',
            'My commerce background helps. I can read their ledgers, so we argue about the same numbers.',
        ),
    },
    { key: 'G', file: 'G-adjacent-domain-vikram-nair.pdf', name: 'Vikram Nair', day: 10, who: 'staff', stage: 'client_submission', status: 'under_review', currentCTC: '32', expectedCTC: '44', noticePeriod: '60 days', followUp: { inDays: -1, note: 'Client asked whether he would move to Bengaluru. Call back with his answer.' } },
    { key: 'H', file: 'H-job-hopper-qualified-farhan-ali.pdf', name: 'Farhan Ali', day: 9, who: 'staff', stage: 'manager_approval', status: 'under_review', currentCTC: '28', expectedCTC: '40', noticePeriod: '30 days', followUp: { inDays: 3, note: 'Ask about the short tenures before the manager decides.' } },
    { key: 'B', file: 'B-borderline-arjun-desai.pdf', name: 'Arjun Desai', day: 8, who: 'staff', stage: 'recruiter_screen', status: 'under_review', currentCTC: '20', expectedCTC: '32', noticePeriod: '60 days' },
    { key: 'K', file: 'K-overqualified-sanjay-iyer.pdf', name: 'Sanjay Iyer', day: 7, who: 'staff', stage: 'shortlist', status: 'on_hold', currentCTC: '72', expectedCTC: '80', noticePeriod: '90 days', followUp: { inDays: 5, note: 'Above the band. Check whether the client has a principal opening.' } },
    { key: 'L', file: 'L-concurrent-arun-menon.pdf', name: 'Arun Menon', day: 5, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'M', file: 'M-undated-priya-nair.pdf', name: 'Priya Nair', day: 5, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'D', file: 'D-domain-mismatch-rohit-verma.pdf', name: 'Rohit Verma', day: 5, who: 'bulk', stage: 'shortlist', status: 'rejected' },
    { key: 'E', file: 'E-junior-overreach-sneha-patil.pdf', name: 'Sneha Patil', day: 5, who: 'bulk', stage: 'shortlist', status: 'rejected' },
    { key: 'I', file: 'I-keyword-stuffer-manoj-kumar.pdf', name: 'Manoj Kumar', day: 5, who: 'bulk', stage: 'shortlist', status: 'rejected' },
    { key: 'N', file: 'N-thin-ravi-kumar.pdf', name: 'Ravi Kumar', email: 'ravi.kumar@example.com', phone: '+91 00000 00231', day: 4, who: 'staff', stage: 'applied', status: 'applied' },
    { key: 'candidate', account: true, file: '../candidate-aditi-kulkarni.pdf', name: 'Aditi Kulkarni', day: 2, who: 'self', stage: 'ai_round', status: 'interview_assigned', currentCTC: '22', expectedCTC: '34', noticePeriod: '30 days' },
];

const APPLICANTS = [
    ...BACKEND_APPLICANTS.map((a) => ({ ...a, job: 'backend' })),
    ...NODE_APPLICANTS.map((a) => ({ ...a, job: 'node' })),
].map((a) => ({ ...a, path: path.join(RESUMES, a.file), fileName: path.basename(a.file) }));

// Second applications, to a job whose rubric nobody has built yet.
const CROSS_APPLICATIONS = [
    { of: 'D', job: 'frontend', day: 4, stage: 'recruiter_screen', status: 'under_review' },
    { of: 'E', job: 'frontend', day: 3, stage: 'applied', status: 'applied' },
];

// Rows as they would arrive in a client's Excel sheet: no resume, no score.
const VOLUME = [
    { key: 'v1', name: 'Harini Venkat', email: 'harini.venkat@example.com', phone: '+91 00000 00241', skill: 'SQL, Power BI', totalExperience: 3.5, relevantExperience: 3, currentCompany: 'Lotus Diagnostics', currentCTC: '9', expectedCTC: '14', noticePeriod: '30 days', location: 'Hyderabad', interviewStatus: 'selected', finalStatus: 'joined', remarks: 'Joined the reporting team.' },
    { key: 'v2', name: 'Imran Qureshi', email: 'imran.qureshi@example.com', phone: '+91 00000 00242', skill: 'Python, SQL', totalExperience: 4, relevantExperience: 2.5, currentCompany: 'Medline Services', currentCTC: '11', expectedCTC: '16', noticePeriod: '60 days', location: 'Hyderabad', interviewStatus: 'scheduled', finalStatus: 'pending', remarks: 'First round on the client side.' },
    { key: 'v3', name: 'Sowmya Reddy', email: 'sowmya.reddy@example.com', phone: '+91 00000 00243', skill: 'Power BI', totalExperience: 2, relevantExperience: 2, currentCompany: 'Clearview Insurance', currentCTC: '7', expectedCTC: '12', noticePeriod: '45 days', location: 'Vijayawada', interviewStatus: 'on_hold', finalStatus: 'on_hold', remarks: 'Client paused hiring for this team until next month.' },
    { key: 'v4', name: 'Dev Malhotra', email: 'dev.malhotra@example.com', phone: '+91 00000 00244', skill: 'Excel, SQL', totalExperience: 1.5, relevantExperience: 1, currentCompany: 'Northgate BPO', currentCTC: '5', expectedCTC: '9', noticePeriod: '15 days', location: 'Hyderabad', interviewStatus: 'rejected', finalStatus: 'rejected', remarks: 'Below the experience the client asked for.' },
];

module.exports = { COMPANIES, STAFF, JOBS, APPLICANTS, CROSS_APPLICATIONS, VOLUME };
