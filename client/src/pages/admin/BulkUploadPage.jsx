import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import JobSearchSelect from '../../components/JobSearchSelect';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faArrowUpRightFromSquare, faBriefcase, faCircleCheck, faCircleXmark,
    faCloudArrowUp, faForward, faPhone, faRotate, faSpinner, faTriangleExclamation
} from '@fortawesome/free-solid-svg-icons';
import ShortReason from '../../components/ats/ShortReason';
import HeadlineScore from '../../components/ats/HeadlineScore';
import UploadResumesPage from './UploadResumesPage';
import { jobScreeningQuestions } from '../../utils/screeningQuestions';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import { startPolling } from '../../utils/polling';
import { MAX_FILES, planChunks, uploadInChunks } from './bulkChunkUpload';

const inputClass = 'w-full h-8 px-3 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const buttonClass = 'inline-flex items-center justify-center gap-2 h-10 px-5 text-sm font-semibold rounded-xl transition-all disabled:opacity-60 disabled:cursor-not-allowed';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

// A batch is persisted server-side the moment it's parsed (see
// server/prisma/schema.prisma's BulkUploadBatch), but the phase/batchId this
// page is looking at only lives in React state — an actual browser refresh
// mid-batch would otherwise drop straight back to the picker with no way to
// find the batch again. Keeping just the id here lets a remount re-fetch the
// real status and rejoin wherever the batch actually is.
const BATCH_STORAGE_KEY = 'bulkUploadBatchId';

// One upload action for up to MAX_FILES files, sent in
// several requests into one batch (see ./bulkChunkUpload.js). The person
// picking files never sees the chunking: one selection, one "Extract" click,
// one review table at the end.

// Per-item status badges for the progress table. 'parsed' there means the row
// has not reached its turn in the bounded commit pool yet (see
// server/services/ats/bulkUpload.js's scoreConcurrency), not that anything
// went wrong — it is only a warning sign back in the review table.
const STATUS_META = {
    parsed: { label: 'Queued', className: 'bg-slate-100 text-slate-500 border-slate-200' },
    committing: { label: 'Committing', className: 'bg-indigo-50 text-indigo-600 border-indigo-200' },
    scoring: { label: 'Scoring', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    scored: { label: 'Scored', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    failed: { label: 'Failed', className: 'bg-red-50 text-red-700 border-red-200' },
    skipped_duplicate: { label: 'Duplicate', className: 'bg-slate-100 text-slate-500 border-slate-200' },
    // The application was created but processATSScore did not actually score
    // it — a different outcome from 'failed' (nothing broke; a person needs to
    // act first) and definitely not 'scored' (there is no score to show).
    waiting_for_rubric: { label: 'Rubric not frozen', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    discarded: { label: 'Run cancelled', className: 'bg-slate-100 text-slate-500 border-slate-200' },
    // Reported by bulkStatus when this item's ScoringJob is paused on a
    // billing stop — not a failure, resumes on its own
    // once the AI provider balance recovers.
    paused_billing: { label: 'Paused: AI balance', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    // An AI phone screening batch: the application exists and is scored once
    // the call has collected the answers.
    waiting_for_screening: { label: 'Awaiting AI call', className: 'bg-amber-50 text-amber-700 border-amber-200' },
};

// Statuses a row does not leave on its own during this batch.
const SETTLED_STATUSES = ['scored', 'failed', 'skipped_duplicate', 'waiting_for_rubric', 'discarded', 'waiting_for_screening'];

// The bulk half of the Upload Resumes page (UploadResumesPage.jsx). Same
// `initialJobId` / `onJobChange` contract as SingleUploadPanel.
export function BulkUploadPanel({ initialJobId = '', onJobChange }) {
    const navigate = useNavigate();
    const [phase, setPhase] = useState('setup'); // setup -> review -> progress -> done
    const [jobs, setJobs] = useState([]);
    const [jobsError, setJobsError] = useState('');
    const [jobsLoading, setJobsLoading] = useState(true);
    const [jobId, setJobId] = useState(initialJobId);
    // How this batch's screening answers get collected when the job has
    // questions: 'deferred' (score now, answers later) or 'ai_call'.
    const [screeningMode, setScreeningMode] = useState('deferred');
    const [files, setFiles] = useState([]);
    // How many files were left out of a selection over the limit, so the page says so
    // instead of uploading everything and having the server refuse the batch.
    const [dropped, setDropped] = useState(0);
    // One sentence per file too large to send; the other files are kept.
    const [tooLarge, setTooLarge] = useState([]);
    const [parsing, setParsing] = useState(false);
    // Chunk progress for a selection that needs several requests — {filesDone, filesTotal}
    // so the button can say "247 of 620 resumes uploaded" instead of sitting on
    // one spinner for however long 1,000 files across 20 requests takes.
    const [parseProgress, setParseProgress] = useState(null);
    const [committing, setCommitting] = useState(false);
    const [error, setError] = useState(null);
    const [batchId, setBatchId] = useState(null);
    const [items, setItems] = useState([]);
    // Files a chunked upload did not get to send, and why. The batch the earlier chunks landed in is kept, so these go
    // to that SAME batch, never to a second one.
    const [unsent, setUnsent] = useState({ files: [], reason: null });
    const [sendingRest, setSendingRest] = useState(false);
    // Set by the poll effect below when a status fetch fails, so a stuck or
    // unreachable batch is visible instead of a silently swallowed rejection. 'not_found' vs 'error' controls the message.
    const [pollError, setPollError] = useState(null);

    useEffect(() => {
        apiClient.get('/jobs')
            .then((res) => setJobs((res.data || []).filter((job) => job.status === 'published')))
            .catch(err => setJobsError(err.response?.data?.error || 'The jobs could not be loaded.'))
            .finally(() => setJobsLoading(false));
    }, []);

    // Rejoin an in-flight batch after a refresh. A finished batch is not
    // restored — it already has its own "Upload Another Batch" reset, and
    // walking back into a completed batch every time this page is opened
    // would be more surprising than useful.
    useEffect(() => {
        const savedBatchId = localStorage.getItem(BATCH_STORAGE_KEY);
        if (!savedBatchId) return undefined;
        let cancelled = false;
        apiClient.get(`/ats/bulk-upload/${savedBatchId}/status`)
            .then(({ data }) => {
                if (cancelled) return;
                if (data.status === 'done') {
                    localStorage.removeItem(BATCH_STORAGE_KEY);
                    return;
                }
                setBatchId(savedBatchId);
                setItems(data.items);
                if (data.jobId) setJobId(data.jobId);
                if (data.screeningMode) setScreeningMode(data.screeningMode);
                setPhase(data.status === 'committing' ? 'progress' : 'review');
            })
            .catch(() => localStorage.removeItem(BATCH_STORAGE_KEY));
        return () => { cancelled = true; };
    }, []);

    // Poll until done. Cleared on unmount / when batchId or phase change, so a
    // navigated-away batch stops polling.
    useEffect(() => {
        if (!batchId || phase !== 'progress') return undefined;
        let cancelled = false;
        setPollError(null);
        const stop = startPolling(async () => {
            try {
                const { data } = await apiClient.get(`/ats/bulk-upload/${batchId}/status`);
                if (cancelled) return true;
                setItems(data.items);
                setPollError(null);
                if (data.status === 'done') {
                    localStorage.removeItem(BATCH_STORAGE_KEY);
                    setPhase('done');
                }
                return true;
            } catch (err) {
                // The next request comes later after each failure, and a transient blip
                // recovers on its own. This only makes a silent-forever failure visible
                // (and, via the Abandon Batch button in this phase, escapable).
                if (!cancelled) setPollError(err.response?.status === 404 ? 'not_found' : 'error');
                return false;
            }
        }, 2000, { now: true });
        return () => { cancelled = true; stop(); };
    }, [batchId, phase]);

    const selectedJob = jobs.find((job) => job.id === jobId);
    const questionCount = jobScreeningQuestions(selectedJob).length;

    const selectJob = (id) => {
        setJobId(id);
        if (onJobChange) onJobChange(id);
    };

    const handleParse = async (event) => {
        event.preventDefault();
        if (!selectedJob || files.length === 0) return;
        setParsing(true);
        setError(null);
        // A job without questions has nothing to collect: score now.
        const mode = questionCount ? screeningMode : 'deferred';
        setParseProgress(planChunks(files).length > 1 ? { filesDone: 0, filesTotal: files.length } : null);
        const result = await uploadInChunks({
            files, jobId, screeningMode: mode, post: postChunk,
            onProgress: ({ batchId: landedIn, filesSent }) => {
                // Saved as soon as the first chunk lands, so a refresh mid-upload
                // rejoins this batch instead of losing it.
                localStorage.setItem(BATCH_STORAGE_KEY, landedIn);
                setParseProgress((current) => (current ? { ...current, filesDone: filesSent } : current));
            },
        });
        setParsing(false);
        setParseProgress(null);
        if (!result.batchId) {
            // The first chunk failed: no batch exists, nothing was uploaded.
            setError(chunkError(result.error));
            return;
        }
        // At least one chunk landed. Keep that batch and show its rows; any
        // files not sent are offered for upload into the same batch.
        setScreeningMode(mode);
        setBatchId(result.batchId);
        setItems(result.items);
        setUnsent({ files: result.remaining, reason: result.error ? chunkError(result.error) : null });
        setPhase('review');
    };

    const postChunk = async (body) => {
        const { data } = await apiClient.post('/ats/bulk-upload/parse', body, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return data;
    };

    const chunkError = (err) => err?.response?.data?.error || 'Could not parse the uploaded resumes.';

    // Sends the files an interrupted upload did not get to, into the batch the
    // review table is already showing.
    const sendRemaining = async () => {
        if (sendingRest || unsent.files.length === 0) return;
        setSendingRest(true);
        const result = await uploadInChunks({ files: unsent.files, batchId, post: postChunk });
        setItems((current) => [...current, ...result.items]);
        setUnsent({ files: result.remaining, reason: result.error ? chunkError(result.error) : null });
        setSendingRest(false);
    };

    const updateItem = (id, field, value) => {
        setItems((current) => current.map((item) => (item.id === id ? { ...item, [field]: value } : item)));
    };

    // Only 'parsed' rows are reviewable/committable — a row whose extraction
    // itself failed has no resumeText to score and is excluded, shown instead
    // as a flagged, non-editable row above.
    const readyRows = items.filter((item) => item.status === 'parsed');
    const missingEmail = readyRows.filter((item) => !String(item.candidateEmail || '').trim()).length;
    // An AI phone screening batch calls every candidate, so each row needs a number.
    const needsPhone = screeningMode === 'ai_call';
    const missingPhone = needsPhone ? readyRows.filter((item) => !String(item.phone || '').trim()).length : 0;
    const failedToParse = items.filter((item) => item.status === 'failed');

    const handleCommit = async () => {
        if (missingEmail > 0 || missingPhone > 0 || readyRows.length === 0 || committing || sendingRest) return;
        setCommitting(true);
        setError(null);
        try {
            const rows = readyRows.map((item) => ({
                itemId: item.id,
                candidateName: String(item.candidateName || '').trim(),
                candidateEmail: String(item.candidateEmail || '').trim(),
                phone: String(item.phone || '').trim()
            }));
            await apiClient.post(`/ats/bulk-upload/${batchId}/commit`, { rows });
            setPhase('progress');
        } catch (err) {
            setError(err.response?.data?.error || 'Could not start scoring this batch.');
        } finally {
            setCommitting(false);
        }
    };

    // Also reachable from phase === 'progress' (see the button below the table):
    // a batch can stay at 'committing' if the server restarts mid-request, so this
    // must work as an escape hatch, not just a post-completion reset. It only
    // abandons this tab's tracking of the batch — there is no cancel endpoint,
    // and scoring already in flight on the server keeps running either way.
    const startOver = () => {
        localStorage.removeItem(BATCH_STORAGE_KEY);
        setPhase('setup');
        setJobId('');
        setScreeningMode('deferred');
        setFiles([]);
        setDropped(0);
        setTooLarge([]);
        setBatchId(null);
        setItems([]);
        setUnsent({ files: [], reason: null });
        setError(null);
        setPollError(null);
    };

    const retryFailed = async () => {
        setError(null);
        try {
            await apiClient.post(`/ats/bulk-upload/${batchId}/retry`);
            setPhase('progress');
        } catch (err) {
            setError(err.response?.data?.error || 'Could not retry the failed candidates.');
        }
    };

    // Rows whose application was saved but got no score. Every row carries the
    // reason, so each different one is said once above the table: the commit
    // answer itself does not mention rows left out of a partly scored batch.
    const savedUnscored = items.filter((item) => item.status === 'failed' && item.applicationId);
    const unscoredReasons = [...new Set(savedUnscored.map((item) => item.failureReason).filter(Boolean))];

    const processedCount = items.filter((item) => SETTLED_STATUSES.includes(item.status)).length;

    return (
        <>
            {error && (
                <div className="max-w-5xl mb-5 flex items-start gap-3 px-5 py-4 rounded-xl border border-red-200 bg-red-50 text-sm font-medium text-red-700">
                    <FontAwesomeIcon icon={faCircleXmark} className="mt-0.5 shrink-0" />
                    {error}
                </div>
            )}

            {phase === 'setup' && (
                <form onSubmit={handleParse} className="max-w-3xl">
                    <FormCard icon={faBriefcase} title="Job & Resumes">
                        <p className="text-sm text-slate-500 mb-5">Choose the job every resume in this batch is applying for, then choose the PDF or Word resumes to extract.</p>

                        <div className="mb-5">
                            <label className={labelClass}>Job Position <span className="text-red-500">*</span></label>
                            {jobsLoading ? (
                                <div className="h-10 rounded-xl bg-slate-100 animate-pulse" />
                            ) : jobsError ? (
                                <LoadError message={jobsError} />
                            ) : jobs.length === 0 ? (
                                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                                    No published jobs are accepting applications.
                                </div>
                            ) : (
                                <JobSearchSelect jobs={jobs} value={jobId} onChange={selectJob} placeholder="Search published jobs..." />
                            )}
                            {selectedJob && (
                                <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-700">
                                    Selected: <span className="font-semibold">{selectedJob.title}</span>
                                </div>
                            )}
                        </div>

                        {questionCount > 0 && (
                            <div className="mb-5">
                                <label className={labelClass}>Screening answers ({questionCount} question{questionCount === 1 ? '' : 's'})</label>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setScreeningMode('deferred')}
                                        className={`text-left rounded-xl border p-4 transition-all ${screeningMode === 'deferred' ? 'border-sky-500 bg-sky-50 ring-2 ring-sky-100' : 'border-slate-200 bg-white hover:border-sky-300'}`}
                                    >
                                        <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><FontAwesomeIcon icon={faForward} className="text-sky-600" /> Score now, collect answers later</div>
                                        <p className="text-xs text-slate-500 mt-1">Every candidate is scored as soon as the batch is uploaded. Answers can be collected afterwards.</p>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setScreeningMode('ai_call')}
                                        className={`text-left rounded-xl border p-4 transition-all ${screeningMode === 'ai_call' ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100' : 'border-slate-200 bg-white hover:border-emerald-300'}`}
                                    >
                                        <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><FontAwesomeIcon icon={faPhone} className="text-emerald-600" /> AI phone screening</div>
                                        <p className="text-xs text-slate-500 mt-1">Each candidate is scored after a recruiter-approved AI call collects the answers. Every row needs a phone number.</p>
                                    </button>
                                </div>
                            </div>
                        )}

                        <label className={labelClass}>Resumes (PDF or Word) <span className="text-red-500">*</span></label>
                        <label className="flex items-center gap-4 p-7 border-2 border-dashed border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/30 focus-within:ring-2 focus-within:ring-indigo-400 transition-all relative">
                            <div className="w-11 h-11 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600">
                                <FontAwesomeIcon icon={faCloudArrowUp} />
                            </div>
                            <div>
                                <div className="text-sm font-semibold text-slate-700">
                                    {files.length ? `${files.length} resume${files.length === 1 ? '' : 's'} selected` : 'Choose PDF or Word resumes to extract'}
                                </div>
                                <div className="text-xs text-slate-400 mt-0.5">Select up to {MAX_FILES} PDF or Word (.docx) files at once, up to {MAX_UPLOAD_LABEL} each.</div>
                            </div>
                            <input
                                type="file"
                                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                                multiple
                                className="sr-only"
                                onChange={(e) => {
                                    const picked = Array.from(e.target.files || []);
                                    // Cleared so choosing the same files again still fires a change.
                                    e.target.value = '';
                                    if (!picked.length) return;
                                    const fitting = picked.filter((file) => !fileTooLargeMessage(file));
                                    setTooLarge(picked.map(fileTooLargeMessage).filter(Boolean));
                                    setFiles(fitting.slice(0, MAX_FILES));
                                    setDropped(Math.max(0, fitting.length - MAX_FILES));
                                }}
                            />
                        </label>
                        {tooLarge.length > 0 && (
                            <div role="alert" className="mt-3 max-h-40 overflow-y-auto rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700 space-y-1 break-words">
                                {tooLarge.map((message, index) => <div key={index}>{message}</div>)}
                                {files.length > 0 && <div className="font-semibold">The other {files.length} {files.length === 1 ? 'file is' : 'files are'} ready to extract.</div>}
                            </div>
                        )}
                        {dropped > 0 && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                                Only the first {MAX_FILES} files were kept — {dropped} more {dropped === 1 ? 'was' : 'were'} left out.
                                Upload {dropped === 1 ? 'it' : 'them'} as a second batch.
                            </div>
                        )}
                        {files.length > 0 && (
                            <div className="mt-3 max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 space-y-1">
                                {files.map((file, index) => <div key={`${file.name}-${index}`} className="truncate">{file.name}</div>)}
                            </div>
                        )}
                    </FormCard>

                    <div className="mt-5 flex justify-end">
                        <button
                            type="submit"
                            disabled={parsing || !selectedJob || files.length === 0}
                            className={`${buttonClass} bg-gradient-to-r from-indigo-600 to-violet-600 text-white`}
                        >
                            <FontAwesomeIcon icon={parsing ? faSpinner : faCloudArrowUp} spin={parsing} />
                            {parsing
                                ? (parseProgress
                                    ? `Extracting ${parseProgress.filesDone} of ${parseProgress.filesTotal} resumes...`
                                    : `Extracting ${files.length} resume${files.length === 1 ? '' : 's'}...`)
                                : `Extract ${files.length || ''} Resume${files.length === 1 ? '' : 's'}`}
                        </button>
                    </div>
                </form>
            )}

            {phase === 'review' && (
                <div className="max-w-6xl">
                    <FormCard icon={faBriefcase} title={selectedJob ? `Review Batch — ${selectedJob.title}` : 'Review Batch'}>
                        <p className="text-sm text-slate-500 mb-5">
                            Correct any name, email, or phone number extraction got wrong. Rows without an email cannot be scored and are excluded from the upload.
                            {needsPhone && ' This batch uses AI phone screening, so every row also needs a phone number.'}
                        </p>

                        {unsent.files.length > 0 && (
                            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                                <span className="flex-1 min-w-[16rem]">
                                    <FontAwesomeIcon icon={faTriangleExclamation} className="mr-2" />
                                    {unsent.files.length} of {items.length + unsent.files.length} resume{unsent.files.length === 1 ? ' was' : 's were'} not uploaded{unsent.reason ? `: ${unsent.reason}` : '.'} The {items.length} below are saved in this batch. Scoring now leaves the rest out.
                                </span>
                                <button
                                    type="button"
                                    onClick={sendRemaining}
                                    disabled={sendingRest}
                                    className={`${buttonClass} h-9 bg-white border border-red-200 text-red-700`}
                                >
                                    <FontAwesomeIcon icon={sendingRest ? faSpinner : faCloudArrowUp} spin={sendingRest} />
                                    {sendingRest ? 'Uploading...' : `Upload the remaining ${unsent.files.length} to this batch`}
                                </button>
                            </div>
                        )}

                        {failedToParse.length > 0 && (
                            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                                <FontAwesomeIcon icon={faTriangleExclamation} className="mr-2" />
                                {failedToParse.length} file{failedToParse.length === 1 ? '' : 's'} could not be read and will not be uploaded.
                            </div>
                        )}

                        <div className="overflow-x-auto rounded-xl border border-slate-200">
                            <table className="w-full text-left text-xs border-collapse">
                                <thead>
                                    <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                                        <th className="py-2.5 px-3">File</th>
                                        <th className="py-2.5 px-3">Candidate Name</th>
                                        <th className="py-2.5 px-3">Email</th>
                                        <th className="py-2.5 px-3">Phone</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {items.map((item, index) => {
                                        const flagged = item.status === 'parsed' && !String(item.candidateEmail || '').trim();
                                        const phoneFlagged = needsPhone && item.status === 'parsed' && !String(item.phone || '').trim();
                                        return (
                                            <tr key={item.id || `${item.fileName}-${index}`} className={item.status === 'failed' ? 'bg-red-50/40' : (flagged || phoneFlagged) ? 'bg-amber-50/50' : ''}>
                                                <td className="py-2.5 px-3 align-top">
                                                    <div className="font-semibold text-slate-700 max-w-[180px] truncate" title={item.fileName}>{item.fileName}</div>
                                                    {item.status === 'failed' && (
                                                        <ShortReason text={item.failureReason || 'Could not read this file'} className="block text-[0.68rem] text-red-600 mt-0.5" />
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <input
                                                        className={inputClass}
                                                        aria-label={`Candidate name for ${item.fileName}`}
                                                        value={item.candidateName || ''}
                                                        disabled={item.status === 'failed'}
                                                        onChange={(e) => updateItem(item.id, 'candidateName', e.target.value)}
                                                        placeholder="Candidate name"
                                                    />
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <input
                                                        className={`${inputClass} ${flagged ? 'border-red-300 focus:ring-red-300' : ''}`}
                                                        aria-label={`Email for ${item.fileName}`}
                                                        value={item.candidateEmail || ''}
                                                        disabled={item.status === 'failed'}
                                                        onChange={(e) => updateItem(item.id, 'candidateEmail', e.target.value)}
                                                        placeholder="Required"
                                                    />
                                                    {flagged && (
                                                        <div className="text-[0.68rem] text-red-600 mt-1">
                                                            <FontAwesomeIcon icon={faTriangleExclamation} className="mr-1" />Email required
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-3 align-top">
                                                    <input
                                                        className={`${inputClass} ${phoneFlagged ? 'border-red-300 focus:ring-red-300' : ''}`}
                                                        aria-label={`Phone for ${item.fileName}`}
                                                        value={item.phone || ''}
                                                        disabled={item.status === 'failed'}
                                                        onChange={(e) => updateItem(item.id, 'phone', e.target.value)}
                                                        placeholder={needsPhone ? 'Required' : 'Phone'}
                                                    />
                                                    {phoneFlagged && (
                                                        <div className="text-[0.68rem] text-red-600 mt-1">
                                                            <FontAwesomeIcon icon={faTriangleExclamation} className="mr-1" />Phone required for AI screening
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </FormCard>

                    <div className="mt-5 flex items-center justify-between gap-3">
                        <button type="button" onClick={startOver} className={`${buttonClass} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}>
                            Start Over
                        </button>
                        <button
                            type="button"
                            onClick={handleCommit}
                            disabled={missingEmail > 0 || missingPhone > 0 || readyRows.length === 0 || committing || sendingRest}
                            className={`${buttonClass} bg-emerald-500 text-white hover:bg-emerald-400`}
                        >
                            <FontAwesomeIcon icon={committing ? faSpinner : faCircleCheck} spin={committing} />
                            {missingEmail > 0
                                ? `${missingEmail} row(s) need an email`
                                : missingPhone > 0
                                    ? `${missingPhone} row(s) need a phone number`
                                    : readyRows.length === 0
                                        ? 'No candidates ready to upload'
                                        : needsPhone
                                            ? `Upload ${readyRows.length} ${readyRows.length === 1 ? 'candidate' : 'candidates'} for AI screening`
                                            : `Upload & score ${readyRows.length} ${readyRows.length === 1 ? 'candidate' : 'candidates'}`}
                        </button>
                    </div>
                </div>
            )}

            {(phase === 'progress' || phase === 'done') && (
                <div className="max-w-6xl">
                    <FormCard icon={faCloudArrowUp} title={selectedJob ? `Scoring Batch — ${selectedJob.title}` : 'Scoring Batch'}>
                        <div className="mb-5 flex items-center gap-3">
                            {phase === 'progress' ? (
                                <>
                                    <FontAwesomeIcon icon={faSpinner} spin className="text-indigo-600" />
                                    <span className="text-sm text-slate-600">Scoring {processedCount} of {items.length} {items.length === 1 ? 'candidate' : 'candidates'}...</span>
                                </>
                            ) : (
                                <>
                                    <FontAwesomeIcon icon={faCircleCheck} className="text-emerald-600" />
                                    <span className="text-sm text-slate-600 font-semibold">Batch complete — {items.length} {items.length === 1 ? 'candidate' : 'candidates'} processed.</span>
                                </>
                            )}
                            {items.some((i) => i.status === 'failed' && i.applicationId) && (
                                <button
                                    type="button"
                                    className="ml-auto px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                    onClick={retryFailed}
                                >
                                    Retry failed
                                </button>
                            )}
                        </div>

                        {savedUnscored.length > 0 && (
                            <div role="status" className="mb-5 flex items-start gap-3 px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-sm text-amber-800">
                                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0" />
                                <div>
                                    <p className="font-semibold">
                                        {savedUnscored.length === 1 ? '1 resume was saved but not scored.' : `${savedUnscored.length} resumes were saved but not scored.`}
                                    </p>
                                    {unscoredReasons.map((reason) => <p key={reason} className="mt-0.5">{reason}</p>)}
                                </div>
                            </div>
                        )}

                        {phase === 'progress' && pollError && (
                            <div className={`mb-5 -mt-2 flex items-center gap-2 text-xs font-semibold ${pollError === 'not_found' ? 'text-red-600' : 'text-amber-600'}`}>
                                <FontAwesomeIcon icon={faTriangleExclamation} />
                                {pollError === 'not_found'
                                    ? 'This batch could not be found. Use "Abandon Batch" below to return to the upload screen.'
                                    : 'Having trouble checking status — will keep retrying.'}
                            </div>
                        )}

                        <div className="overflow-x-auto rounded-xl border border-slate-200">
                            <table className="w-full text-left text-xs border-collapse">
                                <thead>
                                    <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold">
                                        <th className="py-2.5 px-3">Candidate</th>
                                        <th className="py-2.5 px-3">Email</th>
                                        <th className="py-2.5 px-3">Status</th>
                                        <th className="py-2.5 px-3">Score</th>
                                        <th className="py-2.5 px-3 text-right">Action</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {items.map((item) => {
                                        const meta = STATUS_META[item.status] || STATUS_META.parsed;
                                        const isSavedUnscored = item.status === 'failed' && Boolean(item.applicationId);
                                        const reasonAbove = isSavedUnscored && unscoredReasons.length === 1;
                                        return (
                                            <tr key={item.id}>
                                                <td className="py-2.5 px-3 font-semibold text-slate-800">{item.candidateName || item.fileName}</td>
                                                <td className="py-2.5 px-3 text-slate-500">{item.candidateEmail || '—'}</td>
                                                <td className="py-2.5 px-3">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[0.68rem] font-bold border ${meta.className}`}>
                                                        {isSavedUnscored ? 'Not scored' : meta.label}
                                                    </span>
                                                    {!reasonAbove && ['failed', 'waiting_for_rubric', 'discarded', 'waiting_for_screening'].includes(item.status) && item.failureReason && (
                                                        <ShortReason text={item.failureReason} className={`block text-[0.65rem] mt-0.5 max-w-[220px] ${item.status === 'failed' ? 'text-red-500' : 'text-slate-500'}`} />
                                                    )}
                                                </td>
                                                <td className="py-2.5 px-3">
                                                    {/* The detailed score and its band, from the row's newest score (bulkStatus), not the banded atsScore. */}
                                                    <HeadlineScore source={item} legacyScore={item.atsScore} empty="—" />
                                                </td>
                                                <td className="py-2.5 px-3 text-right">
                                                    {item.applicationId && (
                                                        <button
                                                            type="button"
                                                            onClick={() => navigate(`/admin/candidate/${item.applicationId}`)}
                                                            className="inline-flex items-center gap-1.5 text-indigo-600 font-bold hover:text-indigo-700"
                                                        >
                                                            View <FontAwesomeIcon icon={faArrowUpRightFromSquare} size="xs" />
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </FormCard>

                    {/* Visible in BOTH phases — not just 'done' — because a batch stuck at
                        'committing' server-side (a Node restart mid-request; nothing
                        server-side ever reconciles it) otherwise traps the user here with
                        no way out, on this visit and every future one via the
                        restore-on-mount effect above. This does not cancel anything
                        server-side — there is no cancel endpoint — it only clears this
                        tab's tracking of the batch. */}
                    <div className="mt-5 flex items-center justify-end gap-3">
                        {phase === 'progress' && (
                            <span className="text-xs text-slate-400">
                                Leaving won&apos;t stop scoring on the server — this only stops watching the batch here.
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={startOver}
                            className={phase === 'done'
                                ? `${buttonClass} bg-gradient-to-r from-indigo-600 to-violet-600 text-white`
                                : pollError === 'not_found'
                                    ? `${buttonClass} bg-red-500 text-white hover:bg-red-400`
                                    : `${buttonClass} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}
                        >
                            <FontAwesomeIcon icon={faRotate} />
                            {phase === 'done' ? 'Upload Another Batch' : 'Abandon Batch'}
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}

export default function BulkUploadPage() {
    return <UploadResumesPage initialMode="bulk" />;
}

function FormCard({ icon, title, children }) {
    return (
        <section className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-visible">
            <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                {icon && <div className="w-8 h-8 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600 text-sm"><FontAwesomeIcon icon={icon} /></div>}
                <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
            </div>
            <div className="px-6 py-5">{children}</div>
        </section>
    );
}
