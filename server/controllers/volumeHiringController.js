const prisma = require('../utils/prismaClient');
const { xlsxBufferToGrid, jsonRowsToXlsxBuffer } = require('../utils/xlsxGrid');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const { assertNotDemoAccount, isDemoMode, isDemoError } = require('../services/demo/config');
const { pagination } = require('../utils/pagination');

// What the volume screens and exports show of a person; never the password hash.
const CANDIDATE_FIELDS = { id: true, name: true, email: true, phone: true, pan: true, location: true };
// The sheet limit of utils/xlsxGrid.js; the page sends one parsed sheet at a time.
// A company filter narrows what the caller may see; it never widens it.
const allowedCompanies = (id, allocatedIds) => (allocatedIds === null || allocatedIds.includes(id) ? [id] : []);
const MAX_IMPORT_ROWS = 5000;
const DEMO_IMPORT_ROWS = 200;

/**
 * Standard column definitions and normalization mapping
 */
const STANDARD_COLUMNS = [
    { key: 'bbId', label: 'BB', aliases: ['bb', 'bb id', 'bbid'] },
    { key: 'clientName', label: 'Client Name', aliases: ['client name', 'client', 'company name', 'company'] },
    { key: 'pocName', label: 'POC', aliases: ['poc', 'spoc', 'poc name'] },
    { key: 'jobId', label: 'Job ID', aliases: ['job id', 'jobid', 'job role', 'job code'] },
    { key: 'skill', label: 'Skill', aliases: ['skill', 'skills', 'primary skill'] },
    { key: 'pan', label: 'PAN', aliases: ['pan', 'pan card', 'pan number', 'pancard'] },
    { key: 'candidateName', label: 'Candidate Name', aliases: ['candidate name', 'name', 'applicant name', 'candidate'] },
    { key: 'phone', label: 'Mobile Number', aliases: ['mobile number', 'mobile', 'phone', 'contact number', 'phone number'] },
    { key: 'email', label: 'Email Id', aliases: ['email id', 'email', 'candidate email', 'mail id'] },
    { key: 'currentCompany', label: 'Current / Last - Company Name', aliases: ['current / last - company name', 'current company', 'current / last company', 'company name', 'last company'] },
    { key: 'totalExperience', label: 'Total Years of experience', aliases: ['total years of experience', 'total experience', 'total exp', 'experience'] },
    { key: 'relevantExperience', label: 'Relevant Years of experience', aliases: ['relevant years of experience', 'relevant experience', 'relevant exp'] },
    { key: 'currentCTC', label: 'Current CTC', aliases: ['current ctc', 'currentctc', 'present ctc'] },
    { key: 'expectedCTC', label: 'Expected CTC', aliases: ['expected ctc', 'expectedctc', 'ectc'] },
    { key: 'currentLocation', label: 'Current Location', aliases: ['current location', 'location', 'present location'] },
    { key: 'preferredLocation', label: 'Preferred Location', aliases: ['preferred location', 'pref location', 'preferred city'] },
    { key: 'education', label: 'Education', aliases: ['education', 'qualification', 'highest qualification'] },
    { key: 'noticePeriod', label: 'Notice Period', aliases: ['notice period', 'np', 'notice period (days)'] },
    { key: 'interviewStatus', label: 'Interview Status', aliases: ['interview status', 'interview stage', 'round status'] },
    { key: 'interviewDate', label: 'Interview - Date', aliases: ['interview - date', 'interview date', 'date of interview'] },
    { key: 'interviewTime', label: 'Interview - Time', aliases: ['interview - time', 'interview time', 'time of interview'] },
    { key: 'finalStatus', label: 'Final Status', aliases: ['final status', 'decision', 'overall status', 'status'] },
    { key: 'joiningDate', label: 'Joining Date', aliases: ['joining date', 'doj', 'date of joining'] },
    { key: 'offeredCTC', label: 'Offered CTC / Daily Rate', aliases: ['offered ctc / daily rate', 'offered ctc', 'daily rate', 'offered rate'] },
    { key: 'remarks', label: 'Remarks', aliases: ['remarks', 'notes', 'comments', 'feedback'] },
];

// Fields that may be read by position when the template's column has an unknown title.
const POSITIONAL_KEYS = ['clientName', 'skill', 'pan', 'candidateName', 'phone', 'email', 'totalExperience',
    'relevantExperience', 'noticePeriod', 'interviewStatus', 'finalStatus', 'remarks'];
const PAN_SHAPE = /^[A-Z]{5}[0-9]{4}[A-Z]$/i;
// The PAN as it is compared and stored for a candidate. Empty for anything that is not
// one ("NA", "-", a typing mistake), so two people never match on it.
const panOf = (value) => {
    const pan = String(value || '').replace(/[\s-]/g, '').toUpperCase();
    return PAN_SHAPE.test(pan) ? pan : '';
};

/**
 * STANDARD_COLUMNS is in the order of the template. When every title that was recognised
 * is in its template position, a column with an unknown title can be read by position.
 * In any other layout the position says nothing: a shared "Source" or "Location" would
 * be taken for a PAN and make every row a duplicate.
 */
function columnsByPosition(columnMapping) {
    const mapped = Object.entries(columnMapping);
    if (!mapped.every(([colIdx, key]) => STANDARD_COLUMNS[colIdx]?.key === key)) return [];
    return STANDARD_COLUMNS
        .map(({ key }, colIdx) => [colIdx, key])
        .filter(([colIdx, key]) => POSITIONAL_KEYS.includes(key) && !columnMapping[colIdx]);
}

/**
 * Normalizes header string
 */
function normalizeHeaderStr(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

/**
 * Parses numeric experience from text (e.g., "5.2 Yrs", "8+ yrs", "10")
 */
function parseExperience(val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return val;
    const match = String(val).match(/([0-9]+(?:\.[0-9]+)?)/);
    return match ? parseFloat(match[1]) : null;
}

/**
 * Parses date safely
 */
function parseDateSafe(val) {
    if (!val) return null;
    if (val instanceof Date && !isNaN(val.getTime())) return val;
    if (typeof val === 'number') {
        // Excel serial date format
        const excelEpoch = new Date(Date.UTC(1899, 11, 30));
        const ms = val * 86400 * 1000;
        const d = new Date(excelEpoch.getTime() + ms);
        return isNaN(d.getTime()) ? null : d;
    }
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
}

/**
 * Normalizes any status (L1 Reject, L2 Reject, Profile Rejected, Client Hold, Offer Drop, Joined, Selected, etc.)
 * Ensures:
 * 1. If any stage is rejected (L1, L2, Profile, Tech, Client, etc.):
 *    - Main status = 'rejected'
 *    - Final status = 'rejected'
 *    - Interview status = 'rejected'
 *    - Remarks is updated to capture the rejection stage message (e.g. "L1 - Reject", "Profile Rejected", etc.)
 * 2. If hold -> 'on_hold'
 * 3. If drop -> 'dropped'
 * 4. If join -> 'joined'
 * 5. If select -> 'selected'
 */
function normalizeStatusAndRejectionRemarks(interviewStatusRaw, finalStatusRaw, remarksRaw) {
    const intw = (interviewStatusRaw || '').trim();
    const fin = (finalStatusRaw || '').trim();
    const rem = (remarksRaw || '').trim();

    const combined = `${intw} ${fin}`.trim();
    const combinedLower = combined.toLowerCase();

    let isRejected = false;
    let rejectionStageName = '';

    if (combinedLower.includes('l1') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'L1 Rejected';
    } else if (combinedLower.includes('l2') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'L2 Rejected';
    } else if (combinedLower.includes('l3') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'L3 Rejected';
    } else if (combinedLower.includes('profile') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'Profile Rejected';
    } else if (combinedLower.includes('tech') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'Technical Interview Rejected';
    } else if (combinedLower.includes('client') && (combinedLower.includes('reject') || combinedLower.includes('declined'))) {
        isRejected = true;
        rejectionStageName = 'Client Rejected';
    } else if (combinedLower.includes('reject') || combinedLower.includes('declined')) {
        isRejected = true;
        rejectionStageName = fin || intw || 'Rejected';
    }

    let finalStatus = 'pending';
    let interviewStatus = 'pending_schedule';
    let appStatus = 'applied';

    if (isRejected) {
        finalStatus = 'rejected';
        interviewStatus = 'rejected';
        appStatus = 'rejected';
    } else if (combinedLower.includes('join')) {
        finalStatus = 'joined';
        interviewStatus = 'selected';
        appStatus = 'selected';
    } else if (combinedLower.includes('select') || combinedLower.includes('offered') || combinedLower.includes('offer released')) {
        finalStatus = 'selected';
        interviewStatus = 'selected';
        appStatus = 'selected';
    } else if (combinedLower.includes('hold')) {
        finalStatus = 'on_hold';
        interviewStatus = 'on_hold';
        appStatus = 'applied';
    } else if (combinedLower.includes('drop')) {
        finalStatus = 'dropped';
        interviewStatus = 'dropped';
        appStatus = 'dropped';
    } else if (combinedLower.includes('schedule')) {
        interviewStatus = 'scheduled';
    } else if (combinedLower.includes('attend')) {
        interviewStatus = 'attended';
    }

    // Build updated remarks
    let updatedRemarks = rem;
    if (isRejected) {
        if (!updatedRemarks) {
            updatedRemarks = rejectionStageName;
        } else if (!updatedRemarks.toLowerCase().includes(rejectionStageName.toLowerCase())) {
            updatedRemarks = `${rejectionStageName} - ${updatedRemarks}`;
        }
    } else if (combined && !rem && (combinedLower.includes('hold') || combinedLower.includes('drop') || combinedLower.includes('join'))) {
        updatedRemarks = fin || intw;
    }

    return {
        isRejected,
        rejectionStageName,
        appStatus,
        finalStatus,
        interviewStatus,
        remarks: updatedRemarks,
        rejectionReason: isRejected ? (updatedRemarks || rejectionStageName) : null
    };
}

/**
 * POST /api/volume-hiring/parse-excel
 * Reads Excel, removes header, validates row-by-row, detects duplicates & cooling-off periods
 */
const parseVolumeExcel = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'Please upload an Excel file (.xlsx).' });
        }

        const originalName = req.file.originalname || '';
        const ext = originalName.split('.').pop().toLowerCase();
        if (ext !== 'xlsx') {
            return res.status(400).json({
                error: `Invalid file format '.${ext}'. Only Excel format files (.xlsx) are acceptable.`
            });
        }

        let sheetName, rawGrid;
        try {
            ({ sheetName, grid: rawGrid } = await xlsxBufferToGrid(req.file.buffer));
        } catch (e) {
            return res.status(400).json({ error: 'Failed to read Excel workbook: ' + e.message });
        }

        if (!sheetName) {
            return res.status(400).json({ error: 'The uploaded Excel file contains no sheets.' });
        }

        if (!rawGrid || rawGrid.length < 2) {
            return res.status(400).json({
                error: 'Excel file is empty or contains only a header row. At least 1 data row is required.'
            });
        }

        // Header is Row 1 (index 0)
        const headerRow = rawGrid[0];
        const columnMapping = {};

        headerRow.forEach((colHeader, colIdx) => {
            const norm = normalizeHeaderStr(colHeader);
            for (const std of STANDARD_COLUMNS) {
                if (norm === normalizeHeaderStr(std.label) || std.aliases.includes(norm)) {
                    columnMapping[colIdx] = std.key;
                    break;
                }
            }
        });

        const positionalColumns = columnsByPosition(columnMapping);

        // Preload existing database context for fast lookups
        const [allCompanies, allJobs, allExistingApplications] = await Promise.all([
            prisma.company.findMany({ select: { id: true, name: true, rejectionCooldownMonths: true } }),
            prisma.job.findMany({ select: { id: true, title: true, companyId: true, company: { select: { id: true, name: true, rejectionCooldownMonths: true } } } }),
            prisma.application.findMany({
                select: {
                    id: true,
                    jobId: true,
                    candidateId: true,
                    pan: true,
                    status: true,
                    updatedAt: true,
                    createdAt: true,
                    candidate: { select: { email: true, pan: true, name: true, phone: true } },
                    clientSubmission: {
                        select: {
                            finalStatus: true,
                            interviewStatus: true,
                            remarks: true,
                            updatedAt: true
                        }
                    },
                    job: {
                        select: {
                            id: true,
                            title: true,
                            companyId: true,
                            company: { select: { id: true, name: true, rejectionCooldownMonths: true } }
                        }
                    }
                },
                orderBy: { updatedAt: 'desc' }
            })
        ]);

        const rowsData = [];
        const errors = [];
        const seenPansInFile = new Map(); // PAN -> excelRow
        const seenEmailsInFile = new Map(); // Email -> excelRow

        // Process data rows (1-indexed in Excel: Row 1 is header, data starts at Row 2)
        for (let r = 1; r < rawGrid.length; r++) {
            const excelRowNum = r + 1; // Real 1-indexed row number in Excel
            const rowValues = rawGrid[r];

            // Check if entire row is empty
            const isAllEmpty = !rowValues || rowValues.every(val => String(val).trim() === '');
            if (isAllEmpty) continue;

            const record = { excelRowNum };
            rowValues.forEach((cellVal, colIdx) => {
                const mappedKey = columnMapping[colIdx] || `col_${colIdx}`;
                if (cellVal instanceof Date && !isNaN(cellVal.getTime())) {
                    if (mappedKey === 'bbId') {
                        // Keep raw integer/string for BB ID
                        record[mappedKey] = cellVal.toISOString().slice(0, 10);
                    } else {
                        record[mappedKey] = cellVal.toISOString().slice(0, 10);
                    }
                } else {
                    record[mappedKey] = cellVal !== undefined && cellVal !== null ? String(cellVal).trim() : '';
                }
            });

            for (const [colIdx, key] of positionalColumns) {
                const value = String(rowValues[colIdx] ?? '').trim();
                if (value && !record[key] && (key !== 'pan' || PAN_SHAPE.test(value))) record[key] = value;
            }

            // Normalize rejection statuses (L1, L2, Profile Rejected -> 'rejected') and update remarks
            const statusInfo = normalizeStatusAndRejectionRemarks(record.interviewStatus, record.finalStatus, record.remarks);
            record.finalStatus = statusInfo.finalStatus;
            record.interviewStatus = statusInfo.interviewStatus;
            record.remarks = statusInfo.remarks;
            record.isRejected = statusInfo.isRejected;
            record.rejectionStageName = statusInfo.rejectionStageName;

            // Validate mandatory fields
            const rowErrors = [];
            if (!record.candidateName) {
                rowErrors.push('Missing Candidate Name');
            }
            if (!record.email && !record.phone && !panOf(record.pan)) {
                rowErrors.push('Must provide at least one identifier (Email, Mobile Number, or PAN)');
            }
            if (record.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email)) {
                rowErrors.push(`Invalid email format: "${record.email}"`);
            }

            if (rowErrors.length > 0) {
                errors.push({
                    rowNumber: excelRowNum,
                    candidateName: record.candidateName || 'N/A',
                    error: rowErrors.join('; ')
                });
            }

            rowsData.push(record);
        }

        const targetJobId = req.body.jobId || req.query.jobId || null;
        let selectedJob = null;
        let selectedCompany = null;

        if (targetJobId) {
            selectedJob = allJobs.find(j => j.id === targetJobId);
            if (selectedJob) {
                selectedCompany = allCompanies.find(c => c.id === selectedJob.companyId) || selectedJob.company;
            }
        }

        const duplicateRecords = [];
        const uniqueRecords = [];

        const now = new Date();

        for (const row of rowsData) {
            const rawPan = panOf(row.pan);
            const rawEmail = (row.email || '').trim().toLowerCase();
            let isDuplicate = false;
            let duplicateReason = '';
            
            // Company context: use selected company if provided, otherwise fallback to row clientName
            let matchedCompany = selectedCompany;
            if (!matchedCompany && row.clientName) {
                matchedCompany = allCompanies.find(c =>
                    c.name.toLowerCase() === row.clientName.toLowerCase() ||
                    row.clientName.toLowerCase().includes(c.name.toLowerCase())
                );
            }

            // 1. Check duplicate within the same Excel file by PAN or Email
            if (rawPan && seenPansInFile.has(rawPan)) {
                isDuplicate = true;
                duplicateReason = `Duplicate PAN in uploaded Excel file (First seen in Excel Row ${seenPansInFile.get(rawPan)})`;
            } else if (!rawPan && rawEmail && seenEmailsInFile.has(rawEmail)) {
                isDuplicate = true;
                duplicateReason = `Duplicate Email in uploaded Excel file (First seen in Excel Row ${seenEmailsInFile.get(rawEmail)})`;
            }

            // 2. Check duplicate ONLY for THIS TARGET JOB (jobId)
            if (!isDuplicate && targetJobId) {
                const existingSameJobApp = allExistingApplications.find(app => {
                    if (app.jobId !== targetJobId) return false;
                    const appPan = panOf(app.pan) || panOf(app.candidate?.pan);
                    const appEmail = (app.candidate?.email || '').trim().toLowerCase();
                    return (rawPan && appPan === rawPan) || (rawEmail && appEmail === rawEmail);
                });

                if (existingSameJobApp) {
                    isDuplicate = true;
                    duplicateReason = `Candidate already applied / exists for this specific job role ('${selectedJob?.title || 'Selected Job'}').`;
                }
            }

            // 3. Check Company Rejection Cooling-Off Policy for the target company
            if (!isDuplicate && matchedCompany) {
                const candidateRejectionsForCompany = allExistingApplications.filter(app => {
                    if (app.job?.companyId !== matchedCompany.id) return false;
                    const appPan = panOf(app.pan) || panOf(app.candidate?.pan);
                    const appEmail = (app.candidate?.email || '').trim().toLowerCase();
                    const matchesCand = (rawPan && appPan === rawPan) || (rawEmail && appEmail === rawEmail);
                    if (!matchesCand) return false;

                    const status = (app.status || '').toLowerCase();
                    const finStatus = (app.clientSubmission?.finalStatus || '').toLowerCase();
                    const intwStatus = (app.clientSubmission?.interviewStatus || '').toLowerCase();
                    const remarks = (app.clientSubmission?.remarks || '').toLowerCase();
                    return status.includes('reject') || finStatus.includes('reject') || intwStatus.includes('reject') || remarks.includes('reject') || status === 'declined';
                });

                if (candidateRejectionsForCompany.length > 0) {
                    const cooldownMonths = matchedCompany.rejectionCooldownMonths || 6;
                    const mostRecentRejection = candidateRejectionsForCompany[0];
                    const rejectionDate = mostRecentRejection.updatedAt || mostRecentRejection.createdAt || new Date();
                    const cooldownExpiry = new Date(rejectionDate);
                    cooldownExpiry.setMonth(cooldownExpiry.getMonth() + cooldownMonths);

                    if (now < cooldownExpiry) {
                        isDuplicate = true;
                        const daysRemaining = Math.ceil((cooldownExpiry - now) / (1000 * 60 * 60 * 24));
                        const formattedExpiry = cooldownExpiry.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
                        const stageText = mostRecentRejection.clientSubmission?.remarks || mostRecentRejection.status || 'Previous Rejection';
                        duplicateReason = `Company Rejection Cooling-Off Policy (${matchedCompany.name}): Candidate was previously rejected (${stageText}) on ${new Date(rejectionDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })}. Cooldown active for ${cooldownMonths} months (${daysRemaining} days remaining until ${formattedExpiry}).`;
                    }
                }
            }

            if (isDuplicate) {
                duplicateRecords.push({
                    ...row,
                    isDuplicate: true,
                    duplicateReason
                });
            } else {
                if (rawPan) seenPansInFile.set(rawPan, row.excelRowNum);
                if (rawEmail) seenEmailsInFile.set(rawEmail, row.excelRowNum);
                uniqueRecords.push(row);
            }
        }

        return res.json({
            success: true,
            fileName: originalName,
            totalRowsExtracted: rowsData.length, // excluding header
            errorCount: errors.length,
            errors,
            duplicateCount: duplicateRecords.length,
            duplicateRecords,
            uniqueCount: uniqueRecords.length,
            uniqueRecords,
            detectedColumns: Object.values(columnMapping)
        });
    } catch (err) {
        console.error('[parseVolumeExcel] Error:', err);
        return res.status(500).json({ error: 'Failed to process Excel file: ' + err.message });
    }
};

/** Why a row was not saved. The error itself can quote the query with its values, so only the log has it. */
const rowProblem = (err) => {
    if (isDemoError(err)) return err.message;
    if (err?.code === 'P2002') return 'Another candidate already uses this email address or another of these details.';
    if (err?.name === 'PrismaClientValidationError' || err instanceof TypeError) return 'A value in this row is not in the expected form. Please check the row and import it again.';
    return 'This row could not be saved. Please import it again.';
};

/**
 * POST /api/volume-hiring/commit-import
 * Inserts confirmed unique candidate records into Candidate, Application, and ClientSubmission
 */
const commitVolumeImport = async (req, res) => {
    try {
        const { records, batchName } = req.body;
        if (!Array.isArray(records) || records.length === 0) {
            return res.status(400).json({ error: 'No valid records provided for insertion.' });
        }
        const maxRows = isDemoMode() ? DEMO_IMPORT_ROWS : MAX_IMPORT_ROWS;
        if (records.length > maxRows) {
            return res.status(413).json({ error: `Please import at most ${maxRows} candidates at a time.` });
        }

        const staffUser = req.user;
        const batchId = `VB_${Date.now()}_${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

        // Validate staff ID in Staff table
        let validStaffId = null;
        const staffId = staffUser?.userId || staffUser?.id;
        if (staffId) {
            const staffRecord = await prisma.staff.findUnique({ where: { id: staffId } });
            if (staffRecord) validStaffId = staffRecord.id;
        }

        const [allCompanies, allJobs] = await Promise.all([
            prisma.company.findMany(),
            prisma.job.findMany({ include: { company: true } })
        ]);

        const targetJobId = req.body.jobId;
        if (!targetJobId) {
            return res.status(400).json({ error: 'Target Job selection is required to import candidates.' });
        }

        const matchedJob = allJobs.find(j => j.id === targetJobId);
        if (!matchedJob) {
            return res.status(400).json({ error: 'The selected target Job was not found in the database.' });
        }
        const allocatedIds = await getAllocatedCompanyIds(staffUser);
        if (allocatedIds !== null && matchedJob.companyId && !allocatedIds.includes(matchedJob.companyId)) {
            return res.status(403).json({ error: 'You do not have access to this job.' });
        }

        let insertedCount = 0;
        const insertedApplications = [];
        const creationErrors = [];

        for (let i = 0; i < records.length; i++) {
            const row = records[i];
            try {
                const candidateName = row.candidateName || row.name || 'Applicant';
                const email = (row.email || row.emailId || `candidate_${Date.now()}_${i}@no-email.invalid`).trim().toLowerCase();
                const phone = row.phone || row.mobileNumber || null;
                const pan = panOf(row.pan) || null;
                const skill = row.skill || '';

                // 1. Create or Find Candidate
                let candidate = null;
                if (pan) {
                    candidate = await prisma.candidate.findFirst({ where: { pan } });
                }
                if (!candidate && email) {
                    candidate = await prisma.candidate.findUnique({ where: { email } });
                }

                if (!candidate) {
                    // Nobody is told this password: an imported candidate sets their own
                    // through "Forgot password". A shared default would open every account.
                    const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), 10);
                    candidate = await prisma.candidate.create({
                        data: {
                            name: candidateName,
                            email: email,
                            password: passwordHash,
                            phone: phone,
                            pan: pan,
                            location: row.currentLocation || row.preferredLocation || null,
                        }
                    });
                } else {
                    assertNotDemoAccount(candidate.email);
                    // Update missing fields
                    candidate = await prisma.candidate.update({
                        where: { id: candidate.id },
                        data: {
                            pan: pan || candidate.pan,
                            phone: phone || candidate.phone,
                            name: candidateName || candidate.name,
                            location: row.currentLocation || candidate.location
                        }
                    });
                }

                // 2. Normalize status & rejection remarks
                const statusInfo = normalizeStatusAndRejectionRemarks(row.interviewStatus, row.finalStatus, row.remarks);
                
                // 3. Create Application
                const totalExp = parseExperience(row.totalExperience);
                const relExp = parseExperience(row.relevantExperience);

                const application = await prisma.application.create({
                    data: {
                        jobId: matchedJob.id,
                        candidateId: candidate.id,
                        status: statusInfo.appStatus,
                        pipelineStage: statusInfo.isRejected ? 'rejected' : 'applied',
                        totalExperience: totalExp,
                        relevantExperience: relExp,
                        currentCompany: row.currentCompany || null,
                        currentCTC: row.currentCTC || null,
                        expectedCTC: row.expectedCTC || null,
                        noticePeriod: row.noticePeriod || null,
                        currentLocation: row.currentLocation || null,
                        preferredLocation: row.preferredLocation || null,
                        pan: pan || String(row.pan || '').trim() || null,
                        bbId: row.bbId ? String(row.bbId) : null,
                        pocName: row.pocName || null,
                        skill: skill,
                        isVolumeImport: true,
                        importBatchId: batchId,
                        submissionSource: 'staff_submission',
                        submittedById: validStaffId,
                        submittedByName: staffUser?.name || 'Staff User',
                        submittedByRole: staffUser?.role || 'recruiter',
                    }
                });

                // 3. Create ClientSubmission record
                const interviewDate = parseDateSafe(row.interviewDate);
                const joiningDate = parseDateSafe(row.joiningDate);

                const rounds = [];
                if (row.interviewStatus || interviewDate || statusInfo.isRejected) {
                    rounds.push({
                        id: `r_${Date.now()}_1`,
                        label: statusInfo.rejectionStageName || 'L1 Interview',
                        date: interviewDate ? interviewDate.toISOString().slice(0, 10) : '',
                        time: row.interviewTime || '',
                        status: statusInfo.interviewStatus,
                        notes: statusInfo.remarks || ''
                    });
                }

                await prisma.clientSubmission.create({
                    data: {
                        applicationId: application.id,
                        interviewRounds: JSON.stringify(rounds),
                        interviewStatus: statusInfo.interviewStatus,
                        interviewDate: interviewDate,
                        finalStatus: statusInfo.finalStatus,
                        joiningDate: joiningDate,
                        offeredCTC: row.offeredCTC || null,
                        remarks: statusInfo.remarks || null,
                        submittedById: validStaffId,
                    }
                });

                insertedApplications.push(application.id);
                insertedCount++;
            } catch (rowErr) {
                console.error(`[commitVolumeImport] Row ${i + 1} error:`, rowErr);
                creationErrors.push({ rowNumber: row?.excelRowNum || i + 1, error: rowProblem(rowErr) });
            }
        }

        return res.status(201).json({
            message: `Successfully inserted ${insertedCount} unique candidate records.`,
            batchId,
            insertedCount,
            totalSubmitted: records.length,
            errors: creationErrors
        });
    } catch (err) {
        console.error('[commitVolumeImport] Error:', err);
        return res.status(500).json({ error: 'Failed to insert records: ' + err.message });
    }
};

/**
 * GET /api/volume-hiring/candidates
 * Lists volume hiring candidates with full company allocation scoping and top filters
 */
const listVolumeCandidates = async (req, res) => {
    try {
        const {
            companyId,
            jobId,
            interviewStatus,
            finalStatus,
            importDateFrom,
            importDateTo,
            modifiedDateFrom,
            modifiedDateTo,
            search
        } = req.query;
        const { page, limit, skip } = pagination(req.query);

        const allocatedIds = await getAllocatedCompanyIds(req.user);

        const where = {
            // Include applications marked as volume import or having submissions
            isVolumeImport: true
        };

        const jobFilter = {};
        if (allocatedIds !== null) {
            jobFilter.companyId = { in: allocatedIds };
        }
        if (companyId) {
            jobFilter.companyId = { in: allowedCompanies(companyId, allocatedIds) };
        }
        if (jobId) {
            where.jobId = jobId;
        }

        // Apply group isolation if user is scoped to a specific group (e.g. SPOC / Company Group)
        if (req.user?.groupId) {
            jobFilter.OR = [
                { groupId: req.user.groupId },
                { group: { id: req.user.groupId } },
                { group: { groupId: req.user.groupId } }
            ];
        }

        if (Object.keys(jobFilter).length > 0) {
            where.job = jobFilter;
        }

        // Date range filters
        if (importDateFrom || importDateTo) {
            where.createdAt = {};
            if (importDateFrom) where.createdAt.gte = new Date(importDateFrom);
            if (importDateTo) {
                const end = new Date(importDateTo);
                end.setHours(23, 59, 59, 999);
                where.createdAt.lte = end;
            }
        }

        if (modifiedDateFrom || modifiedDateTo) {
            where.updatedAt = {};
            if (modifiedDateFrom) where.updatedAt.gte = new Date(modifiedDateFrom);
            if (modifiedDateTo) {
                const end = new Date(modifiedDateTo);
                end.setHours(23, 59, 59, 999);
                where.updatedAt.lte = end;
            }
        }

        // Search bar filter
        if (search && search.trim()) {
            const q = search.trim();
            where.OR = [
                { candidate: { name: { contains: q, mode: 'insensitive' } } },
                { candidate: { email: { contains: q, mode: 'insensitive' } } },
                { candidate: { phone: { contains: q, mode: 'insensitive' } } },
                { pan: { contains: q, mode: 'insensitive' } },
                { skill: { contains: q, mode: 'insensitive' } },
                { currentCompany: { contains: q, mode: 'insensitive' } }
            ];
        }

        // Client submission status filters
        const subFilter = {};
        if (interviewStatus) subFilter.interviewStatus = interviewStatus;
        if (finalStatus) subFilter.finalStatus = finalStatus;
        if (Object.keys(subFilter).length > 0) {
            where.clientSubmission = subFilter;
        }

        const [candidates, total] = await Promise.all([
            prisma.application.findMany({
                where,
                include: {
                    candidate: { select: CANDIDATE_FIELDS },
                    job: {
                        include: {
                            company: true
                        }
                    },
                    clientSubmission: true,
                    notes: {
                        orderBy: { createdAt: 'desc' },
                        take: 5
                    }
                },
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit
            }),
            prisma.application.count({ where })
        ]);

        return res.json({
            candidates,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit)
        });
    } catch (err) {
        console.error('[listVolumeCandidates] Error:', err);
        return res.status(500).json({ error: err.message });
    }
};

/**
 * GET /api/volume-hiring/export-columns
 * Returns list of exportable columns
 */
const getExportColumns = async (req, res) => {
    return res.json({
        availableColumns: STANDARD_COLUMNS.map(c => ({ key: c.key, label: c.label }))
    });
};

/**
 * POST /api/volume-hiring/export-excel
 * Custom column selection and custom column order export to Excel
 */
const exportVolumeExcel = async (req, res) => {
    try {
        const { selectedColumns, columnOrder, filters = {} } = req.body;

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        const where = { isVolumeImport: true };

        const jobFilter = {};
        if (allocatedIds !== null) jobFilter.companyId = { in: allocatedIds };
        if (filters.companyId) jobFilter.companyId = { in: allowedCompanies(filters.companyId, allocatedIds) };
        if (filters.jobId) where.jobId = filters.jobId;

        // Apply group isolation if user is scoped to a specific group (e.g. SPOC / Company Group)
        if (req.user?.groupId) {
            jobFilter.OR = [
                { groupId: req.user.groupId },
                { group: { id: req.user.groupId } },
                { group: { groupId: req.user.groupId } }
            ];
        }

        if (Object.keys(jobFilter).length > 0) where.job = jobFilter;

        if (filters.search) {
            const q = filters.search.trim();
            where.OR = [
                { candidate: { name: { contains: q, mode: 'insensitive' } } },
                { candidate: { email: { contains: q, mode: 'insensitive' } } },
                { candidate: { phone: { contains: q, mode: 'insensitive' } } },
                { pan: { contains: q, mode: 'insensitive' } }
            ];
        }

        const applications = await prisma.application.findMany({
            where,
            include: {
                candidate: { select: CANDIDATE_FIELDS },
                job: { include: { company: true } },
                clientSubmission: true
            },
            orderBy: { createdAt: 'desc' },
            take: 5000
        });

        // Determine ordered column keys
        let orderedKeys = columnOrder && columnOrder.length > 0 ? columnOrder : STANDARD_COLUMNS.map(c => c.key);
        if (selectedColumns && selectedColumns.length > 0) {
            orderedKeys = orderedKeys.filter(k => selectedColumns.includes(k));
        }

        const columnLabelMap = {};
        STANDARD_COLUMNS.forEach(c => { columnLabelMap[c.key] = c.label; });

        // Map application data to dynamic row object
        const exportRows = applications.map(app => {
            const row = {};
            orderedKeys.forEach(k => {
                const headerName = columnLabelMap[k] || k;
                let val = '';
                switch (k) {
                    case 'bbId': val = app.bbId || ''; break;
                    case 'clientName': val = app.job?.company?.name || ''; break;
                    case 'pocName': val = app.pocName || ''; break;
                    case 'jobId': val = app.job?.id || ''; break;
                    case 'skill': val = app.skill || ''; break;
                    case 'pan': val = app.pan || app.candidate?.pan || ''; break;
                    case 'candidateName': val = app.candidate?.name || ''; break;
                    case 'phone': val = app.candidate?.phone || ''; break;
                    case 'email': val = app.candidate?.email || ''; break;
                    case 'currentCompany': val = app.currentCompany || ''; break;
                    case 'totalExperience': val = app.totalExperience !== null ? `${app.totalExperience} Yrs` : ''; break;
                    case 'relevantExperience': val = app.relevantExperience !== null ? `${app.relevantExperience} Yrs` : ''; break;
                    case 'currentCTC': val = app.currentCTC || ''; break;
                    case 'expectedCTC': val = app.expectedCTC || ''; break;
                    case 'currentLocation': val = app.currentLocation || ''; break;
                    case 'preferredLocation': val = app.preferredLocation || ''; break;
                    case 'education': val = app.educationDetails || ''; break;
                    case 'noticePeriod': val = app.noticePeriod || ''; break;
                    case 'interviewStatus': val = app.clientSubmission?.interviewStatus || ''; break;
                    case 'interviewDate': val = app.clientSubmission?.interviewDate ? new Date(app.clientSubmission.interviewDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : ''; break;
                    case 'interviewTime': val = ''; break;
                    case 'finalStatus': val = app.clientSubmission?.finalStatus || app.status || ''; break;
                    case 'joiningDate': val = app.clientSubmission?.joiningDate ? new Date(app.clientSubmission.joiningDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : ''; break;
                    case 'offeredCTC': val = app.clientSubmission?.offeredCTC || app.billRate || ''; break;
                    case 'remarks': val = app.clientSubmission?.remarks || ''; break;
                    default: break;
                }
                row[headerName] = val;
            });
            return row;
        });

        const buffer = await jsonRowsToXlsxBuffer(exportRows, 'Volume_Candidates');

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=Volume_Hiring_Export_${Date.now()}.xlsx`);
        return res.send(buffer);
    } catch (err) {
        console.error('[exportVolumeExcel] Error:', err);
        return res.status(500).json({ error: 'Failed to export Excel: ' + err.message });
    }
};

/**
 * POST /api/volume-hiring/export-duplicates
 * Exports duplicate records identified during import review
 */
const exportDuplicatesExcel = async (req, res) => {
    try {
        const { duplicateRecords } = req.body;
        if (!Array.isArray(duplicateRecords) || duplicateRecords.length === 0) {
            return res.status(400).json({ error: 'No duplicate records to export.' });
        }

        const formatted = duplicateRecords.map(r => ({
            'Excel Row': r.excelRowNum || '',
            'Duplicate Reason': r.duplicateReason || '',
            'PAN': r.pan || '',
            'Candidate Name': r.candidateName || '',
            'Mobile Number': r.phone || '',
            'Email Id': r.email || '',
            'Client Name': r.clientName || '',
            'Skill': r.skill || '',
            'Total Experience': r.totalExperience || '',
            'Current Location': r.currentLocation || '',
            'Notice Period': r.noticePeriod || '',
            'Interview Status': r.interviewStatus || '',
            'Final Status': r.finalStatus || ''
        }));

        const buffer = await jsonRowsToXlsxBuffer(formatted, 'Duplicate_Records');

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=Duplicate_Candidates_${Date.now()}.xlsx`);
        return res.send(buffer);
    } catch (err) {
        console.error('[exportDuplicatesExcel] Error:', err);
        return res.status(500).json({ error: 'Failed to export duplicate records: ' + err.message });
    }
};

module.exports = {
    parseVolumeExcel,
    commitVolumeImport,
    listVolumeCandidates,
    getExportColumns,
    exportVolumeExcel,
    exportDuplicatesExcel,
};
