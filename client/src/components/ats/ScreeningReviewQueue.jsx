import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import LoadError from '../common/LoadError';
import apiClient from '../../api/apiClient';
import HeadlineScore from './HeadlineScore';
import { headlineScoreOf, bandLabelFor, requirementReasonsOf, reviewNoteText } from './atsDisplay';

// Candidates the engine could not settle on its own. Shown as the "Review Queue" tab of My Reviews.
//
// The My Reviews route grants access to the company-portal roles (spoc, company_hr, company_admin)
// alongside internal staff, but /admin/candidate/:id does not, so a company user's link must point at
// /company/candidate/:id instead, as in VolumeHiringPage.jsx.
const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];

export default function ScreeningReviewQueue() {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const candidateDetailBase = COMPANY_ROLES.includes(user?.role) ? '/company/candidate' : '/admin/candidate';
    const [jobs, setJobs] = useState([]);
    const [jobId, setJobId] = useState('');
    const [rows, setRows] = useState([]);
    const [notes, setNotes] = useState({});
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [loadError, setLoadError] = useState('');
    const [jobsError, setJobsError] = useState('');

    useEffect(() => { apiClient.get('/jobs').then((r) => setJobs(Array.isArray(r.data) ? r.data : (r.data?.jobs || []))).catch((e) => setJobsError(e.response?.data?.error || 'The jobs could not be loaded.')); }, []);
    const load = () => {
        if (!jobId) { setRows([]); return; }
        setError('');
        setLoadError('');
        apiClient.get(`/screening/review-queue?jobId=${jobId}`)
            .then((r) => setRows(r.data?.data || []))
            .catch((e) => { setRows([]); setLoadError(e.response?.data?.error || 'Could not load the review queue.'); });
    };
    useEffect(load, [jobId]);

    const decide = async (scoreId, decision) => {
        setBusy(scoreId);
        try {
            await apiClient.post(`/screening/scores/${scoreId}/review`, { decision, note: notes[scoreId] || null });
            setRows((prev) => prev.filter((r) => r.scoreId !== scoreId));
        } catch (e) {
            setError(e.response?.data?.error || 'Could not record the decision.');
        } finally { setBusy(''); }
    };

    // Why a person has to look. A low match leads with the requirement it missed; an older note reads in
    // current words, and a legacy reason record ('machine_reject') never shows as its code.
    const reasonsOf = (r) => {
        // `reviewReasons` is the server's complete list (every reason the row holds, or the one honest generic line);
        // the card's own notes are read too, so a payload from before the field existed still shows its reasons.
        const notes = [...(r.reviewReasons || []), ...(r.recruiterSummary?.reviewNeeded || [])].map(reviewNoteText).filter(Boolean);
        return [...new Set([...requirementReasonsOf(r), ...notes])];
    };
    // What the headline is, in words, for the row's own line; the ring carries the number. p0Score and the
    // bar go in too: a Baseline row far below the bar reads "Low match".
    const bandWords = (r) => bandLabelFor(r.band ?? r.classification, r.bandLabel, r.p0Score, r.p0Threshold);
    const beforeRequirement = (r) => {
        const h = headlineScoreOf(r);
        return h.kind === 'p0' && h.band === 'Reject' && h.realizedScore != null
            ? `Rubric score before the requirement: ${Math.round(h.realizedScore)}%`
            : null;
    };

    return (
        <section aria-label="Screening review queue">
            <p className="mb-4 text-sm text-slate-500">Candidates the screening engine routed to a person</p>
            <div className="mb-4 flex items-center gap-3">
                <label className="text-sm font-semibold text-slate-600" htmlFor="rq-job">Job</label>
                <select id="rq-job" className="min-w-0 max-w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" value={jobId} onChange={(e) => setJobId(e.target.value)}>
                    <option value="">Select a job</option>
                    {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
                </select>
            </div>
            {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
            {jobsError && <LoadError message={jobsError} />}
            {loadError && <LoadError message={loadError} onRetry={load} />}
            {jobId && rows.length === 0 && !error && !loadError && <p className="text-sm text-slate-500">No candidates waiting for review on this job.</p>}
            <div className="space-y-3">
                {rows.map((r) => (
                    <div key={r.scoreId} className="rounded-xl border border-slate-200 bg-white p-4">
                        <div className="flex items-start justify-between gap-4">
                            <div>
                                <Link to={`${candidateDetailBase}/${r.applicationId}`} className="font-semibold text-slate-900 hover:underline">{r.candidateName || 'Candidate'}</Link>
                                {/* P0 score + band + threshold (reviewQueue rows), not the banded overallScore. */}
                                <p className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap mt-0.5">
                                    <HeadlineScore source={r} legacyScore={r.overallScore} empty={<span>{bandWords(r) || 'Not assessed'} · score n/a</span>} />
                                    {headlineScoreOf(r).kind === 'p0' && bandWords(r) && <span className="font-semibold text-slate-700">{bandWords(r)}</span>}
                                    {beforeRequirement(r) && <span>{beforeRequirement(r)}</span>}
                                    <span>confidence {r.confidence || 'n/a'} · waiting since {new Date(r.waitingSince).toLocaleString()}</span>
                                </p>
                                <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">{reasonsOf(r).map((t, i) => <li key={i}>{t}</li>)}</ul>
                            </div>
                            <div className="flex flex-col gap-2 w-64">
                                <textarea aria-label="Decision note" className="border border-slate-200 rounded-lg p-2 text-sm" rows={2} placeholder="Note (recorded with the decision)"
                                    value={notes[r.scoreId] || ''} onChange={(e) => setNotes({ ...notes, [r.scoreId]: e.target.value })} />
                                <div className="flex gap-2">
                                    {['approve', 'hold', 'reject'].map((d) => (
                                        <button key={d} type="button" disabled={busy === r.scoreId} onClick={() => decide(r.scoreId, d)}
                                            className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-semibold border ${d === 'reject' ? 'border-red-200 text-red-700 hover:bg-red-50' : d === 'approve' ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                                            {d[0].toUpperCase() + d.slice(1)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
}
