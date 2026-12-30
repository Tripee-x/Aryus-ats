
const prisma = require('../utils/prismaClient');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const { assertJobAccess, jobIdOfApplication } = require('../utils/jobAccess');
const { pagination } = require('../utils/pagination');

// The rows of one client, or of every company the user is allocated to.
const jobScope = async (user, clientId) => {
    const allocatedIds = await getAllocatedCompanyIds(user);
    if (!clientId) return allocatedIds === null ? null : { companyId: { in: allocatedIds } };
    return { companyId: { in: allocatedIds === null || allocatedIds.includes(clientId) ? [clientId] : [] } };
};

const mayOpen = async (user, submission) => (
    Boolean(submission) && !(await assertJobAccess(user, await jobIdOfApplication(submission.applicationId)))
);

const APPLICATION_INCLUDE = {
    candidate: { select: { id: true, name: true, email: true, phone: true, location: true } },
    job: {
        select: {
            id: true, title: true, department: true,
            company: { select: { id: true, name: true } },
            spoc: { select: { id: true, name: true, email: true, phone: true, designation: true } }
        }
    },
    clientFeedback: {
        select: {
            decision: true, rejectionReason: true, scheduledAt: true, conductedAt: true,
            overallRating: true, additionalNotes: true
        }
    }
};

const APP_SELECT = {
    id: true,
    submissionSource: true,
    totalExperience: true, relevantExperience: true,
    currentCompany: true, currentCTC: true, expectedCTC: true,
    noticePeriod: true, currentLocation: true, preferredLocation: true,
    educationDetails: true, submittedByName: true, submittedByRole: true, submittedById: true,
    ...APPLICATION_INCLUDE
};

const USER_SELECT = { id: true, name: true, email: true, role: true };

// ─── List with filters ───────────────────────────────────────────────────────
const listClientSubmissions = async (req, res) => {
    try {
        const {
            clientId, jobId, interviewStatus, finalStatus,
            dateFrom, dateTo, submittedById
        } = req.query;
        const { page, limit, skip } = pagination(req.query, { limit: 100 });

        const where = {};
        if (interviewStatus) where.interviewStatus = interviewStatus;
        if (finalStatus)     where.finalStatus     = finalStatus;

        if (dateFrom || dateTo) {
            where.dateSentToClient = {};
            if (dateFrom) where.dateSentToClient.gte = new Date(dateFrom);
            if (dateTo)   where.dateSentToClient.lte = new Date(dateTo);
        }

        const appFilter = {};
        const job = await jobScope(req.user, clientId);
        if (job) appFilter.job = job;
        if (submittedById) {
            appFilter.submittedById = submittedById;
        }
        if (jobId)    appFilter.jobId = jobId;
        if (Object.keys(appFilter).length > 0) where.application = appFilter;

        const [submissions, total] = await Promise.all([
            prisma.clientSubmission.findMany({
                where,
                include: {
                    application: { select: APP_SELECT },
                    submittedBy: { select: USER_SELECT },
                    managedBy:   { select: USER_SELECT }
                },
                orderBy: { dateSentToClient: 'desc' },
                skip,
                take: limit
            }),
            prisma.clientSubmission.count({ where })
        ]);

        res.json({ submissions, total, page, limit });
    } catch (err) {
        console.error('[listClientSubmissions] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Get one ─────────────────────────────────────────────────────────────────
const getClientSubmission = async (req, res) => {
    try {
        const submission = await prisma.clientSubmission.findUnique({
            where: { id: req.params.id },
            include: {
                application: { select: APP_SELECT },
                submittedBy: { select: USER_SELECT },
                managedBy:   { select: USER_SELECT }
            }
        });
        if (!(await mayOpen(req.user, submission))) return res.status(404).json({ error: 'Submission not found' });
        res.json(submission);
    } catch (err) {
        console.error('[getClientSubmission] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Update tracker fields (+ optional application-level fields) ─────────────
const updateClientSubmission = async (req, res) => {
    try {
        const {
            // ClientSubmission fields
            interviewRounds,
            interviewStatus, interviewDate, finalStatus, joiningDate,
            offeredCTC, dailyRate, remarks, followUpDate,
            managedById,
            // Application-level editable fields
            currentCompany, currentCTC, expectedCTC, noticePeriod,
            totalExperience, relevantExperience, currentLocation, preferredLocation
        } = req.body;

        const existing = await prisma.clientSubmission.findUnique({ where: { id: req.params.id } });
        if (!(await mayOpen(req.user, existing))) return res.status(404).json({ error: 'Submission not found' });

        // ── Build submission update ───────────────────────────────────────────
        const submissionData = {};

        if (interviewRounds !== undefined) {
            const rounds = Array.isArray(interviewRounds) ? interviewRounds : [];
            submissionData.interviewRounds = JSON.stringify(rounds);
            if (rounds.length > 0) {
                const latest = rounds[rounds.length - 1];
                submissionData.interviewStatus = latest.status || null;
                submissionData.interviewDate   = latest.date ? new Date(latest.date) : null;
            } else {
                submissionData.interviewStatus = null;
                submissionData.interviewDate   = null;
            }
        } else {
            if (interviewStatus !== undefined) submissionData.interviewStatus = interviewStatus || null;
            if (interviewDate   !== undefined) submissionData.interviewDate   = interviewDate ? new Date(interviewDate) : null;
        }

        if (finalStatus  !== undefined) submissionData.finalStatus  = finalStatus  || null;
        if (joiningDate  !== undefined) submissionData.joiningDate  = joiningDate  ? new Date(joiningDate)  : null;
        if (offeredCTC   !== undefined) submissionData.offeredCTC   = offeredCTC   || null;
        if (dailyRate    !== undefined) submissionData.dailyRate    = dailyRate    || null;
        if (remarks      !== undefined) submissionData.remarks      = remarks      || null;
        if (followUpDate !== undefined) submissionData.followUpDate = followUpDate ? new Date(followUpDate) : null;
        if (managedById  !== undefined) submissionData.managedById  = managedById  || null;

        // ── Build application update (only fields that were sent) ─────────────
        const appData = {};
        if (currentCompany     !== undefined) appData.currentCompany    = currentCompany    || null;
        if (currentCTC         !== undefined) appData.currentCTC        = currentCTC        || null;
        if (expectedCTC        !== undefined) appData.expectedCTC       = expectedCTC       || null;
        if (noticePeriod       !== undefined) appData.noticePeriod      = noticePeriod      || null;
        if (currentLocation    !== undefined) appData.currentLocation   = currentLocation   || null;
        if (preferredLocation  !== undefined) appData.preferredLocation = preferredLocation || null;
        if (totalExperience    !== undefined) appData.totalExperience   = totalExperience   !== '' ? parseFloat(totalExperience)   : null;
        if (relevantExperience !== undefined) appData.relevantExperience = relevantExperience !== '' ? parseFloat(relevantExperience) : null;

        const [updated] = await Promise.all([
            prisma.clientSubmission.update({
                where: { id: req.params.id },
                data: submissionData,
                include: {
                    application: { select: APP_SELECT },
                    submittedBy: { select: USER_SELECT },
                    managedBy:   { select: USER_SELECT }
                }
            }),
            Object.keys(appData).length > 0
                ? prisma.application.update({ where: { id: existing.applicationId }, data: appData })
                : Promise.resolve(null)
        ]);

        res.json(updated);
    } catch (err) {
        console.error('[updateClientSubmission] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

// ─── Export to Excel (.xlsx) ─────────────────────────────────────────────────
const exportClientSubmissions = async (req, res) => {
    try {
        const ExcelJS = require('exceljs');
        const {
            clientId, jobId, interviewStatus, finalStatus, dateFrom, dateTo, submittedById,
            // Labels passed from frontend for the report header
            clientName, jobTitle, staffName, reportTitle
        } = req.query;

        const where = {};
        if (interviewStatus) where.interviewStatus = interviewStatus;
        if (finalStatus)     where.finalStatus     = finalStatus;
        if (dateFrom || dateTo) {
            where.dateSentToClient = {};
            if (dateFrom) where.dateSentToClient.gte = new Date(dateFrom);
            if (dateTo)   where.dateSentToClient.lte = new Date(dateTo);
        }
        const appFilter = {};
        const job = await jobScope(req.user, clientId);
        if (job) appFilter.job = job;
        if (req.user.role === 'recruiter') {
            appFilter.submittedById = req.user.userId;
        } else if (submittedById) {
            appFilter.submittedById = submittedById;
        }
        if (jobId)    appFilter.jobId = jobId;
        if (Object.keys(appFilter).length > 0) where.application = appFilter;

        const submissions = await prisma.clientSubmission.findMany({
            where,
            include: {
                application: { select: APP_SELECT },
                submittedBy: { select: USER_SELECT },
                managedBy:   { select: USER_SELECT }
            },
            orderBy: { dateSentToClient: 'desc' }
        });

        // ── Helpers ────────────────────────────────────────────────────────────
        const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const fmtDate = (d) => {
            if (!d) return '';
            const dt = new Date(d);
            return isNaN(dt.getTime()) ? '' :
                dt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
        };
        const str   = (v) => (v == null ? '' : String(v));
        const label = (v) => str(v).replace(/_/g, ' ');
        const highestEdu = (json) => {
            try {
                const arr = JSON.parse(json || '[]');
                if (!arr.length) return '';
                const l = arr[arr.length - 1];
                return [l.degree, l.fieldOfStudy, l.institution].filter(Boolean).join(', ');
            } catch { return ''; }
        };
        const roundsSummary = (json) => {
            try {
                return JSON.parse(json || '[]')
                    .filter(r => r.date || r.status)
                    .map(r => `${r.label||'Round'}: ${r.status||''}${r.date?' ('+fmtDate(r.date)+')':''}`)
                    .join(' | ');
            } catch { return ''; }
        };
        const uploadedBy = (s) => {
            const app = s.application;
            if (app?.submissionSource === 'candidate_self') return 'Self-Applied';
            return str(app?.submittedByName);
        };
        const uploaderRole = (s) => {
            const app = s.application;
            if (app?.submissionSource === 'candidate_self') return 'Candidate';
            return label(app?.submittedByRole || '');
        };

        // ── Column definitions ──────────────────────────────────────────────────
        const COLS = [
            { h: 'Date Sent to Client',     w: 18, v: s => fmtDate(s.dateSentToClient) },
            { h: 'Client Name',             w: 22, v: s => str(s.application?.job?.company?.name) },
            { h: 'Client POC / SPOC',       w: 22, v: s => str(s.application?.job?.spoc?.name || s.application?.job?.spoc?.email) },
            { h: 'Job Role',                w: 26, v: s => str(s.application?.job?.title) },
            { h: 'Candidate Name',          w: 22, v: s => str(s.application?.candidate?.name) },
            { h: 'Email',                   w: 30, v: s => str(s.application?.candidate?.email) },
            { h: 'Mobile',                  w: 16, v: s => str(s.application?.candidate?.phone) },
            { h: 'Current Company',         w: 22, v: s => str(s.application?.currentCompany) },
            { h: 'Total Exp (yrs)',         w: 14, v: s => s.application?.totalExperience ?? '' },
            { h: 'Relevant Exp (yrs)',      w: 14, v: s => s.application?.relevantExperience ?? '' },
            { h: 'Current CTC (LPA)',       w: 16, v: s => str(s.application?.currentCTC) },
            { h: 'Expected CTC (LPA)',      w: 16, v: s => str(s.application?.expectedCTC) },
            { h: 'Current Location',        w: 20, v: s => str(s.application?.currentLocation || s.application?.candidate?.location) },
            { h: 'Preferred Location',      w: 20, v: s => str(s.application?.preferredLocation) },
            { h: 'Education',               w: 34, v: s => highestEdu(s.application?.educationDetails) },
            { h: 'Notice Period',           w: 14, v: s => str(s.application?.noticePeriod) },
            { h: 'Interview Rounds',        w: 50, v: s => roundsSummary(s.interviewRounds) },
            { h: 'Latest Interview Status', w: 22, v: s => str(s.interviewStatus) },
            { h: 'Latest Interview Date',   w: 20, v: s => fmtDate(s.interviewDate) },
            { h: 'Final Status',            w: 14, v: s => str(s.finalStatus) },
            { h: 'Joining Date',            w: 16, v: s => fmtDate(s.joiningDate) },
            { h: 'Offered CTC (LPA)',       w: 16, v: s => str(s.offeredCTC) },
            { h: 'Daily Rate',              w: 14, v: s => str(s.dailyRate) },
            { h: 'Client Decision',         w: 16, v: s => str(s.application?.clientFeedback?.decision) },
            { h: 'Rejection Reason',        w: 34, v: s => str(s.application?.clientFeedback?.rejectionReason) },
            { h: 'Follow-up Date',          w: 16, v: s => fmtDate(s.followUpDate) },
            { h: 'Remarks',                 w: 38, v: s => str(s.remarks) },
            { h: 'Uploaded By',             w: 22, v: uploadedBy },
            { h: 'Uploader Role',           w: 20, v: uploaderRole },
            { h: 'Managed By',              w: 22, v: s => str(s.managedBy?.name || s.managedBy?.email) },
            { h: 'Manager Role',            w: 20, v: s => label(s.managedBy?.role || '') },
        ];

        // ── Build filter summary rows (appear ABOVE the data header) ────────────
        const now = new Date();
        const nowStr = `${String(now.getDate()).padStart(2,'0')}-${MON[now.getMonth()]}-${now.getFullYear()}`;

        const title = reportTitle
            ? decodeURIComponent(reportTitle)
            : staffName
                ? `Client Tracker Report — ${decodeURIComponent(staffName)}`
                : 'Client Tracker Report — All Staff';

        const filterLines = [];
        if (clientName)       filterLines.push(`Client: ${decodeURIComponent(clientName)}`);
        if (jobTitle)         filterLines.push(`Job Role: ${decodeURIComponent(jobTitle)}`);
        if (staffName)        filterLines.push(`Uploaded By: ${decodeURIComponent(staffName)}`);
        if (interviewStatus)  filterLines.push(`Interview Status: ${label(interviewStatus)}`);
        if (finalStatus)      filterLines.push(`Final Status: ${label(finalStatus)}`);
        const dateRange = dateFrom || dateTo
            ? `Date Range: ${dateFrom ? fmtDate(new Date(dateFrom)) : 'beginning'} → ${dateTo ? fmtDate(new Date(dateTo)) : 'today'}`
            : null;
        if (dateRange) filterLines.push(dateRange);

        // Row layout: [title row, filter row, blank row, header row, ...data]
        const metaRows = [
            [title],
            [`Exported on: ${nowStr}   |   Total records: ${submissions.length}${filterLines.length ? '   |   ' + filterLines.join('   |   ') : ''}`],
            [] // blank separator
        ];

        const headerRow = COLS.map(c => c.h);
        const dataRows  = submissions.map(s => COLS.map(c => c.v(s)));

        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Client Tracker');

        // Column widths
        ws.columns = COLS.map(c => ({ width: c.w }));

        [...metaRows, headerRow, ...dataRows].forEach(row => ws.addRow(row));

        // Row heights: title row taller
        ws.getRow(1).height = 22;
        ws.getRow(2).height = 14;
        ws.getRow(3).height = 8;
        ws.getRow(4).height = 20;

        // Freeze at row 5 (after 3 meta rows + 1 header row)
        ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 4 }];

        // Style title cell
        const TITLE_STYLE = {
            font:      { bold: true, size: 13, name: 'Calibri', color: { argb: 'FF1E1B4B' } },
            alignment: { horizontal: 'left', vertical: 'middle' },
        };
        const META_STYLE = {
            font:      { size: 9, name: 'Calibri', color: { argb: 'FF64748B' }, italic: true },
            alignment: { horizontal: 'left', vertical: 'middle' },
        };
        const HDR_STYLE = {
            font:      { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' },
            fill:      { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } },
            alignment: { horizontal: 'center', vertical: 'middle' },
        };

        // Apply title style to A1
        ws.getCell('A1').font = TITLE_STYLE.font;
        ws.getCell('A1').alignment = TITLE_STYLE.alignment;

        // Apply meta style to A2
        ws.getCell('A2').font = META_STYLE.font;
        ws.getCell('A2').alignment = META_STYLE.alignment;

        // Header row is row 4 (1-based)
        for (let c = 0; c < COLS.length; c++) {
            const cell = ws.getRow(4).getCell(c + 1);
            cell.font = HDR_STYLE.font;
            cell.fill = HDR_STYLE.fill;
            cell.alignment = HDR_STYLE.alignment;
        }

        const buf = await wb.xlsx.writeBuffer();
        const safeName = (staffName ? decodeURIComponent(staffName).replace(/\s+/g, '_') + '_' : '') +
            `client_tracker_${new Date().toISOString().slice(0,10)}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.send(buf);
    } catch (err) {
        console.error('[exportClientSubmissions] Error:', err);
        res.status(500).json({ error: err.message });
    }
};

module.exports = { listClientSubmissions, getClientSubmission, updateClientSubmission, exportClientSubmissions };
