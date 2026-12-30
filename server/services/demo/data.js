/**
 * Every row of a fresh demo, as plain data. No database and no clock of its own, so
 * a test can build one; services/demo/seed.js writes it.
 *
 * Ids are derived from names, so links and signed-in sessions survive a reset.
 */
'use strict';

const crypto = require('crypto');
const { DEMO_ACCOUNTS, DEMO_ACCOUNT_IDS, DEMO_JOB_IDS } = require('./config');
const { COMPANIES, STAFF, JOBS, APPLICANTS, CROSS_APPLICATIONS, VOLUME } = require('../../demo/content');

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

function demoId(name) {
    const h = crypto.createHash('sha1').update(`ats-demo:${name}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const accountOf = (key) => DEMO_ACCOUNTS.find((a) => a.key === key);
const staffId = (key) => DEMO_ACCOUNT_IDS[key] || demoId(`staff:${key}`);
const candidateId = (key) => (key === 'candidate' ? DEMO_ACCOUNT_IDS.candidate : demoId(`candidate:${key}`));
const applicationId = (key, job = 'backend') => demoId(`application:${job}:${key}`);
const json = JSON.stringify;
const isoDay = (date) => date.toISOString().slice(0, 10);

// A job's rubric is frozen the day after the job was opened.
const rubricDay = (job) => job.day - 1;
const JOB = Object.fromEntries(JOBS.map((j) => [j.key, j]));

/**
 * @param {object} args
 * @param {Date}   args.now
 * @param {object} args.snapshots  job key -> its snapshot (demo/snapshots.js). While one has no
 *                                 `rubric` the demo is honest about it: that job's candidates
 *                                 are shown as not scored yet
 * @param {boolean} args.base      only what the real pipeline is then run on: the applicants of
 *                                 the jobs in `snapshots`, all at "applied" (scripts/buildDemoSnapshot.js)
 * @param {object} args.hashes     { demo, unusable } bcrypt hashes
 * @param {object} args.resumeUrls applicant key -> stored file URL
 * @returns {Array<[string, object[]]>} [prisma delegate, rows], in insert order
 */
function buildDemoRows({ now, snapshots, hashes, resumeUrls = {}, base = false }) {
    const ago = (days, hours = 0) => new Date(now.getTime() - days * DAY + hours * HOUR);
    const applicants = base ? APPLICANTS.filter((a) => snapshots[a.job]) : APPLICANTS;
    const rows = {};
    const add = (delegate, row) => { (rows[delegate] = rows[delegate] || []).push(row); };

    const activity = (applicationIdValue, at, action, details, actor = null) => add('activityLog', {
        id: crypto.randomUUID(), applicationId: applicationIdValue, action, details: json(details), actorId: actor, createdAt: at,
    });

    for (const c of COMPANIES) {
        const id = demoId(`company:${c.key}`);
        add('company', { id, name: c.name, industry: c.industry, website: c.website, address: c.address, portalAccessCode: c.portalAccessCode, status: 'active', nextGroupCounter: 2, createdAt: ago(60) });
        add('companyGroup', { id: demoId(`group:${c.key}`), companyId: id, groupName: c.group, groupId: `ats_${c.key}_00001`, counter: 1, createdAt: ago(60) });
        add('companySpoc', { id: demoId(`spoc:${c.key}`), companyId: id, groupId: demoId(`group:${c.key}`), ...c.spoc, role: 'spoc', roles: json(['spoc']), password: hashes.unusable, createdAt: ago(59) });
    }
    const companyIds = json(COMPANIES.map((c) => demoId(`company:${c.key}`)));

    for (const s of STAFF) {
        const account = s.account ? accountOf(s.key) : null;
        add('staff', {
            id: staffId(s.key), email: account ? account.email : s.email, role: account ? account.role : s.role,
            password: account ? hashes.demo : hashes.unusable, name: s.name, phone: s.phone, location: s.location, companyName: null,
            companyId: demoId(`company:${COMPANIES[0].key}`), companyIds, createdAt: ago(60),
        });
    }

    for (const j of JOBS) {
        const { key, company, day, stages, requiredSkills, preferredSkills, interviewSettings, interviewQuestions, ...columns } = j;
        add('job', {
            id: DEMO_JOB_IDS[key], ...columns, requiredSkills: json(requiredSkills), preferredSkills: json(preferredSkills),
            pipelineConfig: json({ stages }), interviewSettings: json(interviewSettings || { mcqQuestions: 5, chatQuestions: 5, videoQuestions: 0, difficulty: 'intermediate' }),
            interviewQuestions: json(interviewQuestions || []), companyId: demoId(`company:${company}`), groupId: demoId(`group:${company}`), spocId: demoId(`spoc:${company}`),
            createdById: staffId('manager'), createdAt: ago(day), publishedAt: j.status === 'published' ? ago(day, 3) : null,
        });
    }

    const recruiter = { submittedById: staffId('recruiter'), submittedByName: STAFF[1].name, submittedByRole: 'recruiter' };

    for (const a of applicants) {
        const job = JOB[a.job];
        const jobId = DEMO_JOB_IDS[a.job];
        const snapshot = snapshots[a.job];
        const scored = Boolean(snapshot.rubric);
        const read = snapshot.applicants[a.key] || {};
        const contact = { ...read.contact, ...(a.location ? { location: a.location } : {}) };
        const profile = read.profile || {};
        const resume = { resumeText: read.resumeText || null, resumeFileName: a.fileName, resumeUrl: resumeUrls[a.key] || null, resumeHash: read.resumeHash || null };
        const id = candidateId(a.key);
        const appId = applicationId(a.key, a.job);
        const createdAt = ago(a.day);
        const scoredAt = new Date(createdAt.getTime() + 4 * 60 * 1000);

        add('candidate', {
            id, name: a.name, email: a.account ? accountOf(a.key).email : (a.email || contact.email), password: a.account ? hashes.demo : hashes.unusable,
            phone: a.phone || contact.phone || null, location: contact.location || null, linkedIn: contact.linkedIn || null, github: contact.github || null,
            skills: profile.skills ? json(profile.skills) : null, ...resume, createdAt,
        });
        for (const e of profile.experience || []) add('candidateExperience', { candidateId: id, company: e.company, role: e.role, duration: e.duration, location: e.location, description: e.description, isCurrent: /present/i.test(e.duration || '') });
        for (const e of profile.education || []) add('candidateEducation', { candidateId: id, institution: e.institution, degree: e.degree, fieldOfStudy: e.fieldOfStudy, year: String(e.year || ''), grade: e.grade });
        for (const p of profile.projects || []) add('candidateProject', { candidateId: id, name: p.name, technologies: json(p.technologies || []), description: p.description });

        const interview = a.interview || a.stage === 'ai_round';
        const submission = a.submission || SUBMISSIONS[a.key];
        add('application', {
            id: appId, jobId, candidateId: id, ...resume, createdAt,
            status: base || (!scored && a.status === 'ats_reviewed') ? 'applied' : a.status, pipelineStage: base ? 'applied' : a.stage,
            totalExperience: profile.totalYearsExperience ?? null, currentCompany: profile.experience?.[0]?.company || null,
            currentCTC: a.currentCTC || null, expectedCTC: a.expectedCTC || null, noticePeriod: a.noticePeriod || null, workAuthorization: a.noticePeriod ? 'Citizen' : null,
            currentLocation: contact.location || null, preferredLocation: job.location,
            experienceDetails: json(profile.experience || []), educationDetails: json(profile.education || []), projectDetails: json(profile.projects || []),
            ingestionIntegrityJson: read.ingestionIntegrityJson || undefined,
            ...(a.who === 'self'
                ? { submissionSource: 'candidate_self', submittedById: id, submittedByName: a.name, submittedByRole: 'candidate' }
                : { submissionSource: 'staff_submission', screeningMode: a.who === 'bulk' ? 'deferred' : 'not_required', ...recruiter }),
            ...(read.application || {}),
            ...(!base && interview ? { interviewAssignmentId: demoId(`assignment:${a.key}`) } : {}),
            ...(!base ? { reviewerAssignments: json(reviewsOf(a, ago)) } : {}),
            ...(!base && a.followUp ? {
                nextFollowUpDate: new Date(now.getTime() + a.followUp.inDays * DAY),
                followUpNotes: json([{ id: demoId(`followup:${a.key}`).slice(0, 16), note: a.followUp.note, nextFollowUpDate: ago(-a.followUp.inDays).toISOString(), addedBy: staffId('recruiter'), addedByName: STAFF[1].name, createdAt: ago(1).toISOString() }]),
            } : {}),
            ...(!base && a.key === 'A' ? { billRate: '4200', billRateStatus: 'accepted', offerStatus: 'accepted', purchaseOrderNo: 'PO-DEMO-1042', dateOfJoining: ago(-21), companySelectionStatus: 'admin_confirmed', selectionEmailSentAt: ago(2) } : {}),
        });
        activity(appId, createdAt, 'application_submitted', { candidateId: id, jobId, submissionSource: a.who === 'self' ? 'candidate_self' : 'staff_submission' }, a.who === 'self' ? null : staffId('recruiter'));
        if (base) continue;

        if (read.score) {
            const { evidence, decisions, ...score } = read.score;
            add('candidateScore', { ...score, applicationId: appId, rubricVersionId: snapshot.rubric.id, createdAt: scoredAt, updatedAt: scoredAt });
            for (const e of evidence) add('evidenceItem', { ...e, candidateScoreId: score.id });
            for (const d of decisions) add('screeningDecisionLog', { ...d, applicationId: appId, jobId, createdAt: scoredAt });
            activity(appId, scoredAt, 'ats_scored', { engine: 'advanced', overallScore: score.overallScore, classification: score.classification, needsHumanReview: score.needsHumanReview });
        }
        if (!['applied', 'shortlist'].includes(a.stage)) activity(appId, ago(a.day - 1), 'pipeline_advanced', { from: 'shortlist', to: a.stage, by: staffId('manager') }, staffId('manager'));
        else if (['rejected', 'on_hold'].includes(a.status)) activity(appId, ago(a.day - 1), 'status_updated', { status: a.status, by: staffId('manager') }, staffId('manager'));

        if (interview) {
            const assignedAt = ago(a.day - 1);
            const deadline = a.interview ? ago(a.day - 6) : ago(-5);
            if (a.interview) {
                add('interview', {
                    id: demoId(`interview:${a.key}`), candidateId: id, jobRole: job.title, resumeText: read.resumeText || '', techStack: json(job.requiredSkills),
                    chatTranscript: json(a.interview), aiReport: read.interviewReport ? json(read.interviewReport) : null,
                    questionCount: job.interviewSettings.chatQuestions, videoQuestionCount: 0, createdAt: ago(a.day - 2),
                });
                activity(appId, ago(a.day - 2, 1), 'interview_completed', { assignmentId: demoId(`assignment:${a.key}`), interviewId: demoId(`interview:${a.key}`), workflow: 'ai_round' });
            }
            add('interviewAssignment', {
                id: demoId(`assignment:${a.key}`), applicationId: appId, recruiterId: staffId('manager'), candidateEmail: a.account ? accountOf(a.key).email : contact.email,
                jobRole: job.title, techStack: json(job.requiredSkills), sampleQuestions: json(job.interviewQuestions), accessKey: crypto.randomBytes(16).toString('hex'),
                status: a.interview ? 'COMPLETED' : 'PENDING', interviewId: a.interview ? demoId(`interview:${a.key}`) : null,
                questionCount: job.interviewSettings.chatQuestions, videoQuestionCount: 0, createdAt: assignedAt,
                settings: json({ requireCamera: false, workflow: 'ai_round', videoRoundEnabled: true, ...job.interviewSettings, completeBy: deadline.toISOString(), ...(a.interview ? { aiRoundCompletedAt: ago(a.day - 2, 1).toISOString() } : {}) }),
            });
            activity(appId, assignedAt, 'forwarded_to_ai_round', { assignmentId: demoId(`assignment:${a.key}`), completeBy: deadline.toISOString(), by: staffId('manager') }, staffId('manager'));
        }
        if (submission) add('clientSubmission', submissionRow(appId, submission, now, ago));
    }

    if (base) return ordered(rows);

    for (const [key, { rubric: frozen, rubricDecisions }] of Object.entries(snapshots)) {
        if (!frozen) continue;
        const { rules, ...rubric } = frozen;
        const jobId = DEMO_JOB_IDS[key];
        const day = rubricDay(JOB[key]);
        add('rubricVersion', { ...rubric, jobId, frozenById: staffId('manager'), frozenAt: ago(day, 2), createdAt: ago(day), updatedAt: ago(day, 2) });
        for (const r of rules) add('rubricRule', { ...r, rubricVersionId: rubric.id });
        for (const d of rubricDecisions) add('screeningDecisionLog', { ...d, jobId, actorId: staffId('manager'), createdAt: ago(day, 2) });
    }

    for (const c of CROSS_APPLICATIONS) {
        const first = rows.application.find((r) => r.id === applicationId(c.of));
        const id = applicationId(c.of, c.job);
        const { id: _id, atsScore: _s, atsBreakdown: _b, matchedSkills: _m, missingSkills: _x, aiSummary: _a, parsedResumeJson: _p, parsedResume: _r, reviewerAssignments: _v, atsFailureReason: _f, ...same } = first;
        add('application', { ...same, id, jobId: DEMO_JOB_IDS[c.job], status: c.status, pipelineStage: c.stage, preferredLocation: 'Pune', createdAt: ago(c.day) });
        activity(id, ago(c.day), 'application_submitted', { candidateId: first.candidateId, jobId: DEMO_JOB_IDS[c.job], submissionSource: 'staff_submission' }, staffId('recruiter'));
    }

    // Bulk upload history: the "bulk" applicants above, in one finished batch per job.
    for (const [batchKey, jobKey] of [['bulk:1', 'backend'], ['bulk:2', 'node']]) {
        const bulk = APPLICANTS.filter((a) => a.who === 'bulk' && a.job === jobKey);
        const batchId = demoId(batchKey);
        const createdAt = ago(bulk[0].day);
        add('bulkUploadBatch', { id: batchId, jobId: DEMO_JOB_IDS[jobKey], uploadedById: staffId('recruiter'), status: 'done', totalCount: bulk.length, screeningMode: 'deferred', createdAt });
        for (const a of bulk) {
            const app = rows.application.find((r) => r.id === applicationId(a.key, jobKey));
            const candidate = rows.candidate.find((r) => r.id === app.candidateId);
            add('bulkUploadItem', {
                batchId, applicationId: app.id, fileName: a.fileName, candidateName: a.name, candidateEmail: candidate.email, phone: candidate.phone, resumeText: app.resumeText,
                resumeHash: app.resumeHash, resumeUrl: app.resumeUrl, ...(app.atsScore == null ? { status: 'waiting_for_rubric' } : { status: 'scored', atsScore: Math.round(app.atsScore) }), createdAt,
            });
        }
    }

    for (const v of VOLUME) {
        const id = candidateId(v.key);
        const appId = applicationId(v.key, 'analyst');
        const createdAt = ago(9);
        add('candidate', { id, name: v.name, email: v.email, phone: v.phone, location: v.location, password: hashes.unusable, createdAt });
        add('application', {
            id: appId, jobId: DEMO_JOB_IDS.analyst, candidateId: id, status: { joined: 'hired', rejected: 'rejected' }[v.finalStatus] || 'under_review',
            pipelineStage: v.finalStatus === 'joined' ? 'closing' : 'client_submission', totalExperience: v.totalExperience, relevantExperience: v.relevantExperience, currentCompany: v.currentCompany,
            currentCTC: v.currentCTC, expectedCTC: v.expectedCTC, noticePeriod: v.noticePeriod, currentLocation: v.location, preferredLocation: 'Hyderabad', skill: v.skill, pocName: COMPANIES[2].spoc.name,
            isVolumeImport: true, importBatchId: demoId('volume:1'), submissionSource: 'staff_submission', ...recruiter, createdAt,
        });
        activity(appId, createdAt, 'application_submitted', { candidateId: id, jobId: DEMO_JOB_IDS.analyst, submissionSource: 'staff_submission' }, staffId('recruiter'));
        add('clientSubmission', submissionRow(appId, { day: 8, round: 'Client round 1', roundInDays: v.interviewStatus === 'scheduled' ? 2 : -4, interviewStatus: v.interviewStatus, finalStatus: v.finalStatus, remarks: v.remarks, joiningInDays: v.finalStatus === 'joined' ? -1 : null, offeredCTC: v.finalStatus === 'joined' ? '13' : null }, now, ago));
    }

    const workOrder = (key, app, companyKey, status, card, notes) => {
        const application = rows.application.find((r) => r.id === app);
        add('workOrder', { id: demoId(`workorder:${key}`), applicationId: app, companyId: demoId(`company:${companyKey}`), jobId: application.jobId, candidateId: application.candidateId, rateCard: json(card), status, notes, createdById: staffId('bdm'), signedAt: ['signed', 'active'].includes(status) ? ago(1) : null, createdAt: ago(3) });
    };
    workOrder('A', applicationId('A'), 'kaveri', 'signed', { role: 'Senior Backend Engineer', currency: 'INR', rate: 4200, type: 'hourly', startDate: isoDay(ago(-21)), endDate: isoDay(ago(-386)) }, 'Twelve months, renewable.');
    workOrder('v1', applicationId('v1', 'analyst'), 'orchard', 'active', { role: 'Data Analyst', currency: 'INR', rate: 1500, type: 'hourly', startDate: isoDay(ago(1)), endDate: isoDay(ago(-181)) }, 'Six months.');

    add('clientFeedback', { applicationId: applicationId('A'), conductedBy: COMPANIES[0].spoc.name, scheduledAt: ago(6), conductedAt: ago(6), techRatings: json({ PostgreSQL: 9, Java: 8, 'System design': 9 }), attitudeScore: 9, communicationScore: 8, overallRating: 9, decision: 'selected', additionalNotes: 'Clear about what went wrong in past incidents and what she changed afterwards.' });
    add('videoRoom', { roomCode: 'dem-ati-001', title: 'Live interview: Anita D Souza', createdById: staffId('manager'), applicationId: applicationId('F'), candidateName: 'Anita D Souza', guestToken: crypto.randomBytes(32).toString('hex'), scheduledAt: ago(-2), status: 'waiting', createdAt: ago(1) });

    for (const n of NOTES) {
        const author = STAFF.find((s) => s.key === n.by);
        add('note', { applicationId: applicationId(n.on, n.job), authorId: staffId(n.by), authorName: author.name, authorRole: author.role || accountOf(n.by).role, authorType: 'staff', content: n.text, createdAt: ago(n.day) });
    }
    add('aIConfig', { key: 'primary_model', value: 'deepseek:deepseek-flash' });
    return ordered(rows);
}

const NOTES = [
    { on: 'A', by: 'bdm', day: 5, text: 'Kaveri confirmed the rate. Sending the work order today.' },
    { on: 'C', by: 'reviewer', day: 2, text: 'Her title undersells her. The audit work she describes is what this role needs. I will finish my review tomorrow.' },
    { on: 'F', by: 'recruiter', day: 1, text: 'Anita is free after 3 pm on both days the panel offered.' },
    { on: 'G', by: 'bdm', day: 1, text: 'The client likes his ledger background from lending. Relocation is still open.' },
    { on: 'H', by: 'recruiter', day: 2, text: 'Below the bar and flagged for review. Before we send him to the client, I want to know why he moved three times in two years.' },
    { on: 'B', by: 'manager', day: 3, text: 'Good attitude on the phone. I could not get a clear example of something he owned himself.' },
    { on: 'K', by: 'manager', day: 4, text: 'Holding. Expected salary is well above the band.' },
    { on: 'node-karthik-subramanian', job: 'node', by: 'recruiter', day: 3, text: 'The resume contains instructions addressed to the screening software. Raised with Nisha and closed.' },
    { on: 'node-roshni-dsouza', job: 'node', by: 'recruiter', day: 2, text: 'The summary claims far more years than the dates on the jobs add up to. On hold until we have asked about the difference.' },
    { on: 'node-tanvi-bhatt', job: 'node', by: 'bdm', day: 1, text: 'The client wants to move quickly. Still waiting for the relieving letter.' },
];

const SUBMISSIONS = {
    A: { day: 9, round: 'Client panel', roundInDays: -6, interviewStatus: 'selected', finalStatus: 'selected', joiningInDays: 21, offeredCTC: '46', dailyRate: '33600', remarks: 'Offer accepted.' },
    F: { day: 4, round: 'Live interview with the client', roundInDays: 2, interviewStatus: 'scheduled', finalStatus: 'pending', remarks: 'Panel of two from the payments team.' },
    G: { day: 3, interviewStatus: 'pending_schedule', finalStatus: 'pending', remarks: 'Client is reviewing the profile.', followUpInDays: 1 },
};

const ROUND_STATUS = { selected: 'attended', rejected: 'rejected', scheduled: 'scheduled', on_hold: 'on_hold' };

function submissionRow(appId, s, now, ago) {
    const at = s.round ? ago(-s.roundInDays) : null;
    return {
        applicationId: appId, dateSentToClient: ago(s.day), interviewStatus: s.interviewStatus, finalStatus: s.finalStatus, interviewDate: at,
        interviewRounds: json(at ? [{ id: `r_${demoId(`round:${appId}`).slice(0, 8)}`, label: s.round, date: isoDay(at), time: '15:00', status: ROUND_STATUS[s.interviewStatus], notes: s.remarks }] : []),
        joiningDate: s.joiningInDays == null ? null : ago(-s.joiningInDays), offeredCTC: s.offeredCTC || null, dailyRate: s.dailyRate || null, remarks: s.remarks,
        followUpDate: s.followUpInDays == null ? null : ago(-s.followUpInDays), submittedById: staffId('recruiter'), managedById: staffId('manager'), createdAt: ago(s.day),
    };
}

function reviewsOf(a, ago) {
    const review = (stage, reviewer, day, rest = {}) => ({ stage, reviewerId: staffId(reviewer), feedback: null, recommendation: null, assignedAt: ago(day).toISOString(), assignedBy: staffId('manager'), ...rest });
    if (a.review) return [review(a.review.stage, a.review.by, a.review.day, a.review.recommendation ? { feedback: a.review.feedback, recommendation: a.review.recommendation, submittedAt: ago(a.review.day - 1).toISOString() } : {})];
    return {
        C: [review('tech_team_review', 'reviewer', 3)],
        H: [review('manager_approval', 'manager', 4)],
        B: [review('recruiter_screen', 'manager', 5, { feedback: 'Understands the domain, but most of his examples are of helping someone else. Ask for one incident he led.', recommendation: 'hold', submittedAt: ago(3).toISOString() })],
    }[a.key] || [];
}

// Parents before children.
const INSERT_ORDER = [
    'company', 'companyGroup', 'companySpoc', 'staff', 'job', 'rubricVersion', 'rubricRule', 'candidate', 'candidateExperience', 'candidateEducation', 'candidateProject',
    'application', 'candidateScore', 'evidenceItem', 'screeningDecisionLog', 'interview', 'interviewAssignment', 'activityLog', 'note', 'clientSubmission', 'clientFeedback',
    'workOrder', 'videoRoom', 'bulkUploadBatch', 'bulkUploadItem', 'aIConfig',
];

function ordered(rows) {
    const unknown = Object.keys(rows).filter((k) => !INSERT_ORDER.includes(k));
    if (unknown.length) throw new Error(`No insert order for: ${unknown.join(', ')}`);
    return INSERT_ORDER.filter((k) => rows[k]).map((k) => [k, rows[k]]);
}

module.exports = { buildDemoRows, demoId, staffId, candidateId, applicationId, INSERT_ORDER };
