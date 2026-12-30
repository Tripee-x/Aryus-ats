/**
 * Bulk resume upload, in two phases.
 *
 * PHASE 1 (here: createParseBatch) reads every uploaded PDF or DOCX, pulls the
 * candidate's identity out of it, and writes ONLY batch/item rows. No Candidate
 * and no Application yet: extraction genuinely gets names wrong, so HR has to
 * eyeball an extracted name and email before it becomes a record, as on the
 * single-upload page. At 50 resumes you cannot review 50 forms, but you can
 * review 50 table rows, so the review step survives at batch scale.
 *
 * PHASE 2 (here: createBatchApplications) turns the rows HR confirmed into
 * real applications. Scoring is a separate, durable step:
 * atsController.bulkCommit enqueues each row this phase hands back in
 * `toScore` through the leased scoring worker (services/jobs/index.js).
 *
 * Both phases are bounded: every item is real work (OCR in phase 1, bounded
 * DB writes in phase 2) and an unbounded fan-out over 50 of them is how you
 * trip a provider rate limit or a DB connection pool.
 */
'use strict';

const { recruiterMessage } = require('../../utils/recruiterMessage');
const { getResumeHash } = require('../../utils/resumeDeduplication');
const { parseContact } = require('../ingestion/resumeContact');

const DEFAULT_PARSE_CONCURRENCY = Number(process.env.BULK_PARSE_CONCURRENCY) || 6;

async function createParseBatch({
    jobId,
    uploadedById,
    files,
    deps,
    screeningMode = 'deferred',
    parseConcurrency = DEFAULT_PARSE_CONCURRENCY,
    // A later chunk of the SAME upload (up to 1,000 files) names the batch its
    // first chunk created instead of getting one of its own — same job, same
    // uploader, same 'reviewing' status, one review table at the end. The
    // caller (atsController.bulkParse) validates that the named batch exists,
    // is still 'reviewing' and belongs to this job before it ever reaches
    // here; this function only does the write.
    appendToBatchId = null,
}) {
    const {
        prisma, extractResumeWithStyles, parseResume, extractContact, concurrency,
        hiddenTextFindingsAt, checkIngestionIntegrity,
    } = deps;

    const batch = appendToBatchId
        ? await prisma.bulkUploadBatch.update({
            where: { id: appendToBatchId },
            data: { totalCount: { increment: files.length } },
        })
        : await prisma.bulkUploadBatch.create({
            data: { jobId, uploadedById, status: 'reviewing', totalCount: files.length, screeningMode },
        });

    const parsed = await concurrency(files, parseConcurrency, async (file) => {
        // Size, then kind, before any extraction: a file that is
        // too big or not a PDF/DOCX fails as its own item with the sentence
        // HR sees next to it, and is neither extracted nor stored.
        if (deps.validateFile) {
            const check = deps.validateFile(file.buffer, file.originalname);
            if (!check.ok) return { refused: check.reason };
        }
        // ONE extraction, not two: styledRuns and text come off the same pass
        // over the buffer (screeningBridge.js's extractResumeWithStyles) —
        // calling a second extractor for styles alone would re-run OCR on a
        // scanned resume, doubling a real per-page cost for no reason.
        const extracted = await extractResumeWithStyles(file.buffer, file.originalname);
        const text = extracted.text;

        // The buffer (and its styledRuns) is gone by commit time — this is the
        // ONLY moment this batch path ever sees them, so the hidden-text finding
        // is computed and persisted here (never a refusal — see integrityGate.js's
        // header); commit reads it back off the item. Language is a refusal, same
        // mechanism as validateFile above: a per-file, non-batch-ending failure.
        if (checkIngestionIntegrity) {
            const problem = checkIngestionIntegrity({ text });
            if (problem) return { refused: problem.reason };
        }
        const ingestionIntegrityJson = {
            hiddenTextFindings: hiddenTextFindingsAt
                ? hiddenTextFindingsAt({ styledRuns: extracted.styledRuns, backgroundColor: extracted.backgroundColor })
                : [],
        };

        const facts = parseResume(text) || {};
        // Email/phone deliberately do NOT come from `facts` — resumeParser.js's
        // documented contract (see its header comment) is that its output
        // carries no contact PII, matching resumeContact.js's own assumption
        // about it. They come from resumeContact.js's parseContact instead,
        // the same function screeningBridge.js's parseApplicantResume already
        // uses for the manual-upload intake form, which also handles
        // real-world grouped phone formats ("+91 90000 00012") that
        // resumeParser.js's own PHONE regex does not.
        // The parsed name lets the whole-document fallback confirm that a
        // lone email below the header is the candidate's (resumeContact.js).
        const contact = extractContact(text, { name: facts.name }) || {};
        // Stored now, while the buffer still exists: commit is a separate
        // request, and without the file a bulk application would have resume
        // text but no resumeUrl, so no viewable resume and no report.
        const stored = deps.storeFile ? await deps.storeFile(file.buffer, file.originalname) : null;
        return {
            fileName: file.originalname,
            candidateName: facts.name || null,
            candidateEmail: contact.email ? String(contact.email).trim().toLowerCase() : null,
            phone: contact.phone || null,
            // Kept on the item, not just returned here, because commit is a
            // SEPARATE request and the multer buffer this came from is long
            // gone by then — this is the only copy of the resume text commit
            // will ever get to read (see schema.prisma's BulkUploadItem.resumeText).
            resumeText: text,
            // sha256 of the file itself, the fingerprint the candidate apply path
            // stores, so commit can run the same duplicate check. Like
            // resumeText it can only be taken now, while the bytes exist.
            resumeHash: getResumeHash(file.buffer),
            resumeUrl: stored ? stored.url : null,
            ingestionIntegrityJson,
        };
    });

    const items = [];
    for (let i = 0; i < files.length; i += 1) {
        const outcome = parsed[i];
        const base = { batchId: batch.id, fileName: files[i].originalname };

        // failureReason below carries only the recruiter sentence, so this log
        // line is the one record of the raw error (same pattern as
        // middleware/sanitizeErrors.js). The item has no id yet: batch + file
        // index find it. Never the file name: uploads often carry the
        // candidate's name in it, and logs carry ids only.
        const fileRef = `file ${i + 1} of ${files.length}`;
        if (outcome.status !== 'fulfilled') {
            console.error(`[bulkUpload] batch ${batch.id} ${fileRef} could not be parsed:`, outcome.reason);
        }

        // A failed item carries no identity and no text: explicit nulls, not
        // absent keys, so it can't be confused with "not written yet". Its
        // reason is shown to HR next to the file name, so it says why.
        const failedItem = (failureReason) => ({
            ...base,
            candidateName: null,
            candidateEmail: null,
            phone: null,
            resumeText: null,
            ingestionIntegrityJson: null,
            status: 'failed',
            failureReason,
        });

        let data;
        if (outcome.status !== 'fulfilled') {
            // Extraction threw for this file.
            data = failedItem(recruiterMessage(outcome.reason || 'Could not read this file'));
        } else if (outcome.value.refused) {
            // The per-file check refused it; its sentence is already the one to show.
            data = failedItem(outcome.value.refused);
        } else {
            data = { ...base, ...outcome.value, status: 'parsed' };
        }

        // Same "one bad file must not take the batch down" rule the parse
        // step above already follows, applied to the write itself: without
        // this try/catch, item N's write throwing rejects the whole function
        // AFTER items 0..N-1 are already persisted, so the batch row exists
        // but the caller never gets batchId back to find them by.
        try {
            items.push(await prisma.bulkUploadItem.create({ data }));
        } catch (err) {
            console.error(`[bulkUpload] batch ${batch.id} ${fileRef} could not be saved:`, err);
            // No row will ever point at the file stored for it, so nothing could
            // find it to erase it later.
            if (data.resumeUrl && deps.removeStoredFile) {
                try {
                    await deps.removeStoredFile(data.resumeUrl);
                } catch (removeErr) {
                    console.error(`[bulkUpload] batch ${batch.id} could not remove the stored file of an unsaved item:`, removeErr);
                }
            }
            items.push({
                ...base,
                candidateName: null,
                candidateEmail: null,
                phone: null,
                resumeText: null,
                ingestionIntegrityJson: null,
                status: 'failed',
                failureReason: recruiterMessage(err || 'Could not save this item'),
            });
        }
    }

    return { batchId: batch.id, items };
}

/**
 * Location, LinkedIn and GitHub / portfolio from a resume's own text, only the
 * ones it actually names. Phase 1 keeps name, email and phone on the item and
 * the review table edits just those, so these three are read again from the
 * stored text at commit: parseContact is deterministic, so this is the same
 * answer parse time would have recorded, without an extra column.
 * Returns `{}` when there is nothing to carry; never throws.
 */
function profileFieldsFromResume(resumeText, { name = '', extractContact = parseContact } = {}) {
    let contact = null;
    try {
        contact = resumeText ? extractContact(String(resumeText), { name }) : null;
    } catch {
        contact = null;
    }
    const out = {};
    for (const key of ['location', 'linkedIn', 'github']) {
        const value = contact && typeof contact[key] === 'string' ? contact[key].trim() : '';
        if (value) out[key] = value;
    }
    return out;
}

const DEFAULT_SCORE_CONCURRENCY = Number(process.env.BULK_SCORE_CONCURRENCY) || 5;

/**
 * PHASE 2: turn the rows HR confirmed into applications. No model calls.
 *
 * Kept apart from scoring so the HTTP request that starts a batch can answer as
 * soon as the applications exist. This is bounded database work measured in
 * milliseconds per row; scoring is a live model call per row at 15-18s, which is
 * minutes for a full batch and does not belong inside a request.
 * atsController.bulkCommit awaits this phase, then enqueues each row in `toScore`
 * through the durable scoring worker (services/jobs/index.js).
 *
 * Returns the tally plus `toScore` — the rows that produced a real application
 * and are therefore worth spending a model call on.
 */
async function createBatchApplications({
    batchId,
    rows,
    deps,
    screeningMode = 'deferred',
    concurrency: commitConcurrency = DEFAULT_SCORE_CONCURRENCY,
}) {
    const { prisma, createApplicationFromResume, concurrency } = deps;

    await prisma.bulkUploadBatch.update({ where: { id: batchId }, data: { status: 'committing' } });

    let committed = 0;
    let skipped = 0;
    let failed = 0;
    const toScore = [];

    async function commitRow(row, outcome) {
        const email = String(row.candidateEmail || '').trim().toLowerCase();

        // manualUpload requires an email and there is no safe way to invent one:
        // the candidate record is keyed on it, so a made-up address silently
        // creates a person who cannot be contacted or de-duplicated.
        if (!email) {
            failed += 1;
            await prisma.bulkUploadItem.update({
                where: { id: row.itemId },
                data: { status: 'failed', failureReason: 'A candidate email is required — add one in the review table' },
            });
            return;
        }

        // An AI phone screening batch calls every candidate, so a row with no
        // number cannot be screened. Same rule manualUpload applies one at a time.
        if (screeningMode === 'ai_call' && !String(row.phone || '').trim()) {
            failed += 1;
            await prisma.bulkUploadItem.update({
                where: { id: row.itemId },
                data: { status: 'failed', failureReason: 'A candidate phone number is required for AI phone screening — add one in the review table' },
            });
            return;
        }

        await prisma.bulkUploadItem.update({ where: { id: row.itemId }, data: { status: 'committing' } });

        let applicationId = null;
        try {
            const created = await createApplicationFromResume({
                itemId: row.itemId,
                candidateName: row.candidateName,
                candidateEmail: email,
                phone: row.phone,
            });

            // A candidate already on this job is an ordinary outcome in a batch of
            // 50, not an error: manualUpload answers 400 for it one at a time, and
            // that must not take this row's neighbours down.
            if (created.duplicate) {
                skipped += 1;
                await prisma.bulkUploadItem.update({
                    where: { id: row.itemId },
                    data: { status: 'skipped_duplicate', failureReason: 'Already applied to this job' },
                });
                return;
            }

            applicationId = created.applicationId;
            outcome.keptUrl = created.resumeUrl || null;
            committed += 1;
        } catch (err) {
            failed += 1;
            // The raw error survives only here; failureReason gets the recruiter sentence.
            console.error(`[bulkUpload] item ${row.itemId} application could not be created:`, err);
            await prisma.bulkUploadItem.update({
                where: { id: row.itemId },
                data: { status: 'failed', failureReason: recruiterMessage(err) },
            });
            return;
        }

        // ai_call rows are not scored yet: the application waits for the call's
        // answers (processATSScore's screening gate would refuse it), and the
        // call's completion is what scores it. Settled here, not left at
        // 'scoring', so the batch can finish.
        if (screeningMode === 'ai_call') {
            await prisma.bulkUploadItem.update({
                where: { id: row.itemId },
                data: { status: 'waiting_for_screening', applicationId, failureReason: 'Scores after the AI phone screening is completed' },
            });
            return;
        }

        await prisma.bulkUploadItem.update({
            where: { id: row.itemId },
            data: { status: 'scoring', applicationId },
        });
        toScore.push({ itemId: row.itemId, applicationId });
    }

    await concurrency(rows, commitConcurrency, async (row) => {
        // Parse stored this row's PDF. Whatever happens below, a row that does not
        // end up owning that file (a duplicate, a failure, a dedup hit that reused
        // the candidate's older file) releases it, so no stored resume is left that
        // erasure cannot reach.
        const outcome = { keptUrl: null };
        try {
            await commitRow(row, outcome);
        } finally {
            if (deps.releaseStoredResume) {
                try {
                    await deps.releaseStoredResume({ itemId: row.itemId, keptUrl: outcome.keptUrl });
                } catch (err) {
                    console.error(`[bulkUpload] item ${row.itemId} could not release its stored resume:`, err);
                }
            }
        }
    });

    return { batchId, committed, skipped, failed, toScore };
}

/**
 * Releases the file parse stored for a bulk row, when the row did not end up
 * owning it (`keptUrl` is the URL its application uses, or null when no
 * application was created). The item stops pointing at it; the file itself is
 * deleted unless another Candidate or Application row points at it (a candidate
 * row written just before its application failed to save), in which case that
 * row owns it and erasing that candidate deletes it.
 *
 * Returns true when the item gave the file up.
 */
async function releaseStoredResume({ prisma, removeFile, item, keptUrl }) {
    if (!item || !item.resumeUrl || item.resumeUrl === keptUrl) return false;
    await prisma.bulkUploadItem.update({ where: { id: item.id }, data: { resumeUrl: null } });
    const [applicationRefs, candidateRefs] = await Promise.all([
        prisma.application.count({ where: { resumeUrl: item.resumeUrl } }),
        prisma.candidate.count({ where: { resumeUrl: item.resumeUrl } }),
    ]);
    if (applicationRefs + candidateRefs === 0) await removeFile(item.resumeUrl);
    return true;
}

// Scoring is not in this file. bulkCommit (controllers/atsController.js) and
// freezeRubric (controllers/screeningRubricController.js) enqueue rows through the
// durable, leased scoring worker, and its onSettled hook (services/jobs/index.js)
// keeps BulkUploadItem in sync: scored / waiting_for_rubric / discarded / failed
// per row, and the batch flipping to 'done' once nothing is left open. That is
// tested in services/jobs/index.test.js.

module.exports = {
    createParseBatch,
    createBatchApplications,
    releaseStoredResume,
    profileFieldsFromResume,
    DEFAULT_PARSE_CONCURRENCY,
    DEFAULT_SCORE_CONCURRENCY,
};
