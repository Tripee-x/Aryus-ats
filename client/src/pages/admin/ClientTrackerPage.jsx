import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { SendToBack } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate, toISTDateInput } from '../../utils/dateUtils';
import { API_BASE } from '../../api/apiBase';

// ── Status labels / colors ────────────────────────────────────────────────────
const INTERVIEW_STATUSES = [
    { value: 'pending_schedule', label: 'Pending Schedule', color: '#94a3b8' },
    { value: 'scheduled',        label: 'Scheduled',        color: '#6366f1' },
    { value: 'attended',         label: 'Attended',         color: '#0ea5e9' },
    { value: 'selected',         label: 'Selected',         color: '#10b981' },
    { value: 'rejected',         label: 'Rejected',         color: '#ef4444' },
    { value: 'on_hold',          label: 'On Hold',          color: '#f59e0b' },
    { value: 'dropped',          label: 'Dropped',          color: '#64748b' },
];

const FINAL_STATUSES = [
    { value: 'pending',  label: 'Pending',  color: '#94a3b8' },
    { value: 'selected', label: 'Selected', color: '#10b981' },
    { value: 'rejected', label: 'Rejected', color: '#ef4444' },
    { value: 'on_hold',  label: 'On Hold',  color: '#f59e0b' },
    { value: 'dropped',  label: 'Dropped',  color: '#64748b' },
    { value: 'joined',   label: 'Joined',   color: '#059669' },
];

function statusPill(value, list) {
    const found = list.find(s => s.value === value);
    if (!found) return <span className="text-slate-400 text-xs">—</span>;
    return (
        <span className="inline-flex items-center gap-1.5 text-[0.7rem] font-bold px-2 py-0.5 rounded-full"
            style={{ background: `${found.color}18`, color: found.color, border: `1px solid ${found.color}30` }}>
            {found.label}
        </span>
    );
}

const fmt = (d) => formatISTDate(d);
const fmtInput = (d) => toISTDateInput(d);

const inputCls = 'w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const selectCls = `${inputCls} cursor-pointer`;
const labelCls = 'block text-[0.75rem] font-semibold text-slate-600 mb-1';

// ── Interview Rounds display pill for the table cell ─────────────────────────
function InterviewRoundsPill({ rounds: roundsJson }) {
    let rounds = [];
    try { rounds = JSON.parse(roundsJson || '[]'); } catch { rounds = []; }
    const active = rounds.filter(r => r.date || r.status);
    if (active.length === 0) return <span className="text-slate-300 text-xs">—</span>;
    return (
        <div className="flex flex-col gap-1">
            {active.map((r, i) => {
                const found = INTERVIEW_STATUSES.find(s => s.value === r.status);
                const color = found?.color || '#94a3b8';
                return (
                    <div key={r.id || i} className="flex items-center gap-1.5">
                        <span className="text-[0.65rem] font-black text-slate-400 w-7 shrink-0">{r.label || `R${i+1}`}</span>
                        <span className="text-[0.65rem] font-bold px-1.5 py-0.5 rounded-full shrink-0"
                            style={{ background: `${color}18`, color, border: `1px solid ${color}30` }}>
                            {found?.label || r.status || '—'}
                        </span>
                        {r.date && <span className="text-[0.6rem] text-slate-400">{fmt(r.date)}</span>}
                    </div>
                );
            })}
        </div>
    );
}

const ROUND_LABELS = ['L1', 'L2', 'L3', 'HR', 'Management', 'Technical', 'Final'];
const newRound = (index) => ({
    id: `${Date.now()}_${index}`,
    label: ROUND_LABELS[index] || `Round ${index + 1}`,
    date: '',
    status: '',
    notes: '',
});

// ── Edit Drawer ───────────────────────────────────────────────────────────────
function EditDrawer({ open, submission, onClose, onSaved, staffList = [] }) {
    const [rounds, setRounds]   = useState([]);
    const [form, setForm]       = useState({});
    const [saving, setSaving]   = useState(false);
    const [error, setError]     = useState('');

    useEffect(() => {
        if (!submission) return;
        const app = submission.application || {};
        let parsed = [];
        try { parsed = JSON.parse(submission.interviewRounds || '[]'); } catch { parsed = []; }
        if (parsed.length === 0) parsed = [newRound(0)];
        setRounds(parsed);
        setForm({
            // Submission fields
            finalStatus:       submission.finalStatus  || '',
            joiningDate:       fmtInput(submission.joiningDate),
            offeredCTC:        submission.offeredCTC   || '',
            dailyRate:         submission.dailyRate    || '',
            remarks:           submission.remarks      || '',
            followUpDate:      fmtInput(submission.followUpDate),
            managedById:       submission.managedById  || '',
            // Application fields
            currentCompany:    app.currentCompany    || '',
            currentCTC:        app.currentCTC        || '',
            expectedCTC:       app.expectedCTC       || '',
            noticePeriod:      app.noticePeriod      || '',
            totalExperience:   app.totalExperience   ?? '',
            relevantExperience:app.relevantExperience ?? '',
            currentLocation:   app.currentLocation   || '',
            preferredLocation: app.preferredLocation || '',
        });
        setError('');
    }, [submission]);

    useEffect(() => {
        const handleEsc = (e) => e.key === 'Escape' && onClose();
        if (open) document.addEventListener('keydown', handleEsc);
        return () => document.removeEventListener('keydown', handleEsc);
    }, [open, onClose]);

    const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

    const setRound = (idx, field, val) =>
        setRounds(rs => rs.map((r, i) => i === idx ? { ...r, [field]: val } : r));

    const addRound = () => setRounds(rs => [...rs, newRound(rs.length)]);

    const removeRound = (idx) =>
        setRounds(rs => rs.length > 1 ? rs.filter((_, i) => i !== idx) : rs);

    const handleSave = async () => {
        setSaving(true);
        setError('');
        try {
            // Strip empty rounds (no date AND no status)
            const cleanRounds = rounds.filter(r => r.date || r.status);
            const payload = { ...form, interviewRounds: cleanRounds };
            const res = await apiClient.patch(`/client-submissions/${submission.id}`, payload);
            onSaved(res.data);
            onClose();
        } catch (err) {
            setError(err.response?.data?.error || 'Save failed.');
        } finally {
            setSaving(false);
        }
    };

    const app  = submission?.application || {};
    const cand = app?.candidate || {};
    const job  = app?.job || {};

    return (
        <>
            <div className={`fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] z-40 transition-opacity duration-300 ${open ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                onClick={onClose} />
            <div inert={!open} role="dialog" aria-label="Client submission" className={`fixed top-0 right-0 h-full w-[560px] max-w-full bg-white shadow-2xl z-50 flex flex-col transition-transform duration-300 ease-out ${open ? 'translate-x-0' : 'translate-x-full'}`}>
                {/* Header */}
                <div className="flex items-start justify-between px-6 pt-5 pb-4 border-b border-slate-100 flex-shrink-0">
                    <div>
                        <h2 className="text-base font-black text-slate-900">{cand.name || '—'}</h2>
                        <p className="text-xs text-slate-400 mt-0.5">{job.title || '—'} · {job.company?.name || '—'}</p>
                    </div>
                    <button aria-label="Close" onClick={onClose}
                        className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center transition-colors text-slate-500 shrink-0 ml-4">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
                    {error && (
                        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-600 font-medium">{error}</div>
                    )}

                    {/* ── Interview Rounds ── */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                        <div className="flex items-center justify-between mb-3">
                            <p className="text-[0.7rem] font-black text-slate-400 uppercase tracking-wider">Interview Rounds</p>
                            <button
                                onClick={addRound}
                                className="flex items-center gap-1.5 h-7 px-3 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-600 text-[0.72rem] font-bold transition-colors"
                            >
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                                Add Round
                            </button>
                        </div>

                        <div className="space-y-3">
                            {rounds.map((round, idx) => (
                                <div key={round.id || idx}
                                    className="bg-white rounded-xl border border-slate-200 p-3 shadow-[0_1px_3px_rgba(15,23,42,0.05)]">
                                    {/* Round header */}
                                    <div className="flex items-center gap-2 mb-3">
                                        <div className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-600 text-[0.65rem] font-black flex items-center justify-center shrink-0">
                                            {idx + 1}
                                        </div>
                                        <select
                                            className="flex-1 h-8 px-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold outline-none focus:ring-2 focus:ring-indigo-400"
                                            value={round.label}
                                            onChange={e => setRound(idx, 'label', e.target.value)}
                                        >
                                            {ROUND_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
                                            <option value={round.label}>{round.label}</option>
                                        </select>
                                        {rounds.length > 1 && (
                                            <button
                                                onClick={() => removeRound(idx)}
                                                className="w-7 h-7 rounded-lg bg-red-50 hover:bg-red-100 text-red-400 hover:text-red-600 flex items-center justify-center transition-colors shrink-0"
                                                title="Remove this round"
                                            >
                                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                                            </button>
                                        )}
                                    </div>

                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className={labelCls}>Date</label>
                                            <input aria-label="Date" type="date" className={inputCls}
                                                value={round.date ? round.date.slice(0, 10) : ''}
                                                onChange={e => setRound(idx, 'date', e.target.value)} />
                                        </div>
                                        <div>
                                            <label className={labelCls}>Status</label>
                                            <select aria-label="Status" className={selectCls}
                                                value={round.status}
                                                onChange={e => setRound(idx, 'status', e.target.value)}>
                                                <option value="">— Select —</option>
                                                {INTERVIEW_STATUSES.map(s => (
                                                    <option key={s.value} value={s.value}>{s.label}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div className="col-span-2">
                                            <label className={labelCls}>Notes (optional)</label>
                                            <input aria-label="Notes (optional)" className={inputCls} placeholder="e.g. Technical cleared, moved to HR"
                                                value={round.notes || ''}
                                                onChange={e => setRound(idx, 'notes', e.target.value)} />
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ── Candidate Details (application-level) ── */}
                    <div className="rounded-xl border border-amber-100 bg-amber-50/50 p-4 space-y-3">
                        <p className="text-[0.7rem] font-black text-amber-500 uppercase tracking-wider">Candidate Details</p>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelCls}>Current Company</label>
                                <input aria-label="Current Company" className={inputCls} value={form.currentCompany} onChange={e => set('currentCompany', e.target.value)} placeholder="Company name" />
                            </div>
                            <div>
                                <label className={labelCls}>Notice Period</label>
                                <input aria-label="Notice Period" className={inputCls} value={form.noticePeriod} onChange={e => set('noticePeriod', e.target.value)} placeholder="e.g. 30 days" />
                            </div>
                            <div>
                                <label className={labelCls}>Current CTC (LPA)</label>
                                <input aria-label="Current CTC (LPA)" type="number" min="0" step="0.1" className={inputCls} value={form.currentCTC} onChange={e => set('currentCTC', e.target.value)} placeholder="e.g. 8" />
                            </div>
                            <div>
                                <label className={labelCls}>Expected CTC (LPA)</label>
                                <input aria-label="Expected CTC (LPA)" type="number" min="0" step="0.1" className={inputCls} value={form.expectedCTC} onChange={e => set('expectedCTC', e.target.value)} placeholder="e.g. 12" />
                            </div>
                            <div>
                                <label className={labelCls}>Total Experience (yrs)</label>
                                <input aria-label="Total Experience (yrs)" type="number" min="0" step="0.1" className={inputCls} value={form.totalExperience} onChange={e => set('totalExperience', e.target.value)} placeholder="e.g. 5" />
                            </div>
                            <div>
                                <label className={labelCls}>Relevant Experience (yrs)</label>
                                <input aria-label="Relevant Experience (yrs)" type="number" min="0" step="0.1" className={inputCls} value={form.relevantExperience} onChange={e => set('relevantExperience', e.target.value)} placeholder="e.g. 3" />
                            </div>
                            <div>
                                <label className={labelCls}>Current Location</label>
                                <input aria-label="Current Location" className={inputCls} value={form.currentLocation} onChange={e => set('currentLocation', e.target.value)} placeholder="City" />
                            </div>
                            <div>
                                <label className={labelCls}>Preferred Location</label>
                                <input aria-label="Preferred Location" className={inputCls} value={form.preferredLocation} onChange={e => set('preferredLocation', e.target.value)} placeholder="City" />
                            </div>
                        </div>
                    </div>

                    {/* ── Final Outcome ── */}
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-3">
                        <p className="text-[0.7rem] font-black text-slate-400 uppercase tracking-wider">Outcome</p>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className={labelCls}>Final Status</label>
                                <select aria-label="Final Status" className={selectCls} value={form.finalStatus} onChange={e => set('finalStatus', e.target.value)}>
                                    <option value="">— Select —</option>
                                    {FINAL_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className={labelCls}>Joining Date</label>
                                <input aria-label="Joining Date" type="date" className={inputCls} value={form.joiningDate} onChange={e => set('joiningDate', e.target.value)} />
                            </div>
                            <div>
                                <label className={labelCls}>Offered CTC (LPA)</label>
                                <input aria-label="Offered CTC (LPA)" className={inputCls} placeholder="e.g. 12" value={form.offeredCTC} onChange={e => set('offeredCTC', e.target.value)} />
                            </div>
                            <div>
                                <label className={labelCls}>Daily Rate</label>
                                <input aria-label="Daily Rate" className={inputCls} placeholder="e.g. 4500/day" value={form.dailyRate} onChange={e => set('dailyRate', e.target.value)} />
                            </div>
                        </div>
                    </div>

                    {/* ── Ownership ── */}
                    {staffList.length > 0 && (
                        <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-3">
                            <p className="text-[0.7rem] font-black text-slate-400 uppercase tracking-wider">Ownership</p>
                            <div>
                                <label className={labelCls}>Managed By</label>
                                {submission?.application?.submissionSource === 'candidate_self' && (
                                    <p className="text-[0.68rem] text-amber-600 mb-1.5">Self-applied candidate — assign the accountable recruiter or manager.</p>
                                )}
                                <select aria-label="Managed by" className={selectCls} value={form.managedById} onChange={e => set('managedById', e.target.value)}>
                                    <option value="">— None assigned —</option>
                                    {staffList
                                        .filter(u => ['recruiter','recruitment_manager','hr_admin','super_admin'].includes(u.role))
                                        .map(u => (
                                            <option key={u.id} value={u.id}>
                                                {u.name || u.email} ({u.role.replace(/_/g, ' ')})
                                            </option>
                                        ))}
                                </select>
                            </div>
                        </div>
                    )}

                    {/* ── Follow-up & Remarks ── */}
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-3">
                        <p className="text-[0.7rem] font-black text-slate-400 uppercase tracking-wider">Follow-up &amp; Remarks</p>
                        <div>
                            <label className={labelCls}>Follow-up Date</label>
                            <input aria-label="Follow-up Date" type="date" className={inputCls} value={form.followUpDate} onChange={e => set('followUpDate', e.target.value)} />
                        </div>
                        <div>
                            <label className={labelCls}>Remarks</label>
                            <textarea aria-label="Remarks" rows={3}
                                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 resize-none"
                                value={form.remarks}
                                onChange={e => set('remarks', e.target.value)}
                                placeholder="Add notes, client feedback summary…"
                            />
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-slate-100 flex-shrink-0 flex gap-3">
                    <button onClick={onClose}
                        className="flex-1 h-10 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors">
                        Cancel
                    </button>
                    <button onClick={handleSave} disabled={saving}
                        className="flex-1 h-10 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold transition-colors disabled:opacity-60">
                        {saving ? 'Saving…' : 'Save Changes'}
                    </button>
                </div>
            </div>
        </>
    );
}

// ── Column list (for the header row) ─────────────────────────────────────────
const ALL_COLS = [
    { key: 'date',        label: 'Date Sent' },
    { key: 'client',      label: 'Client' },
    { key: 'spoc',        label: 'SPOC' },
    { key: 'role',        label: 'Job Role' },
    { key: 'name',        label: 'Candidate' },
    { key: 'contact',     label: 'Email / Mobile' },
    { key: 'company',     label: 'Curr. Company' },
    { key: 'experience',  label: 'Exp (Tot/Rel)' },
    { key: 'ctc',         label: 'CTC (Curr/Exp)' },
    { key: 'location',    label: 'Location' },
    { key: 'education',   label: 'Education' },
    { key: 'notice',      label: 'Notice' },
    { key: 'interviews',  label: 'Interviews' },
    { key: 'finalStatus', label: 'Final Status' },
    { key: 'joiningDate', label: 'Joining' },
    { key: 'offeredCTC',  label: 'Offered CTC' },
    { key: 'decision',    label: 'Client Decision' },
    { key: 'rejReason',   label: 'Rejection Reason' },
    { key: 'followUp',    label: 'Follow-up' },
    { key: 'remarks',     label: 'Remarks' },
    { key: 'uploadedBy',  label: 'Uploaded By' },
    { key: 'managedBy',   label: 'Managed By' },
];

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function ClientTrackerPage() {
    const navigate = useNavigate();

    const [submissions, setSubmissions] = useState([]);
    const [total, setTotal]             = useState(0);
    const [loading, setLoading]         = useState(true);
    const [companies, setCompanies]     = useState([]);

    const [filters, setFilters] = useState({
        clientId: '', jobId: '', interviewStatus: '', finalStatus: '',
        dateFrom: '', dateTo: '', search: '', submittedById: ''
    });
    const [staffList, setStaffList] = useState([]);
    const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
    // recruitment_manager also sees all and can filter by recruiter
    const isAdmin = ['hr_admin', 'super_admin', 'recruitment_manager'].includes(currentUser.role);

    const [editTarget, setEditTarget]   = useState(null);
    const [exporting, setExporting]     = useState(false);

    // Load companies and staff for filters
    useEffect(() => {
        apiClient.get('/companies').then(r => setCompanies(r.data || [])).catch(() => {});
        if (isAdmin) {
            apiClient.get('/admin/staff').then(r => setStaffList(r.data || [])).catch(() => {});
        }
    }, [isAdmin]);

    const [loadError, setLoadError] = useState('');
    const load = useCallback(async () => {
        setLoading(true);
        setLoadError('');
        try {
            const params = {};
            if (filters.clientId)        params.clientId        = filters.clientId;
            if (filters.jobId)           params.jobId           = filters.jobId;
            if (filters.interviewStatus) params.interviewStatus = filters.interviewStatus;
            if (filters.finalStatus)     params.finalStatus     = filters.finalStatus;
            if (filters.dateFrom)        params.dateFrom        = filters.dateFrom;
            if (filters.dateTo)          params.dateTo          = filters.dateTo;
            if (filters.submittedById)   params.submittedById   = filters.submittedById;
            params.limit = 500;
            const res = await apiClient.get('/client-submissions', { params });
            setSubmissions(res.data.submissions || []);
            setTotal(res.data.total || 0);
        } catch (err) {
            setLoadError(err.response?.data?.error || 'Could not load the submissions.');
        } finally {
            setLoading(false);
        }
    }, [filters]);

    useEffect(() => { load(); }, [load]);

    const setFilter = (k, v) => setFilters(f => ({ ...f, [k]: v }));

    const handleSaved = (updated) => {
        setSubmissions(prev => prev.map(s => s.id === updated.id ? updated : s));
    };

    const handleExport = async () => {
        setExporting(true);
        setLoadError('');
        try {
            const params = new URLSearchParams();
            if (filters.clientId)        params.set('clientId',        filters.clientId);
            if (filters.jobId)           params.set('jobId',           filters.jobId);
            if (filters.interviewStatus) params.set('interviewStatus',  filters.interviewStatus);
            if (filters.finalStatus)     params.set('finalStatus',      filters.finalStatus);
            if (filters.dateFrom)        params.set('dateFrom',         filters.dateFrom);
            if (filters.dateTo)          params.set('dateTo',           filters.dateTo);
            if (filters.submittedById)   params.set('submittedById',    filters.submittedById);

            // Pass human-readable labels for the report header
            const selectedClient = companies.find(c => c.id === filters.clientId);
            const selectedStaff  = staffList.find(u => u.id === filters.submittedById);
            if (selectedClient) params.set('clientName', encodeURIComponent(selectedClient.name));
            if (selectedStaff)  params.set('staffName',  encodeURIComponent(selectedStaff.name || selectedStaff.email));
            if (selectedStaff) {
                params.set('reportTitle', encodeURIComponent(`Client Tracker Report — ${selectedStaff.name || selectedStaff.email}`));
            } else if (!filters.submittedById && currentUser.role === 'recruiter') {
                params.set('reportTitle', encodeURIComponent(`Client Tracker Report — ${currentUser.name || currentUser.email || 'My Submissions'}`));
                params.set('staffName',   encodeURIComponent(currentUser.name || currentUser.email || 'Me'));
            }

            const token = localStorage.getItem('token');
            const base  = API_BASE;
            const url   = `${base}/client-submissions/export?${params.toString()}`;
            const resp  = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
            if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || 'Could not export the report.');
            const blob  = await resp.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `client_tracker_${new Date().toISOString().slice(0, 10)}.xlsx`;
            a.click();
        } catch (err) {
            setLoadError(err.message);
        } finally {
            setExporting(false);
        }
    };

    const getHighestEdu = (json) => {
        try {
            const arr = JSON.parse(json || '[]');
            if (!arr.length) return '—';
            const l = arr[arr.length - 1];
            return [l.degree, l.institution].filter(Boolean).join(', ') || '—';
        } catch { return '—'; }
    };

    // Client-side search filter
    const filtered = useMemo(() => {
        if (!filters.search.trim()) return submissions;
        const q = filters.search.toLowerCase();
        return submissions.filter(s => {
            const cand = s.application?.candidate || {};
            const job  = s.application?.job || {};
            return (
                (cand.name  || '').toLowerCase().includes(q) ||
                (cand.email || '').toLowerCase().includes(q) ||
                (job.title  || '').toLowerCase().includes(q) ||
                (job.company?.name || '').toLowerCase().includes(q) ||
                (s.application?.currentCompany || '').toLowerCase().includes(q)
            );
        });
    }, [submissions, filters.search]);

    return (
        <AdminLayout>
            {/* ── Header ── */}
            {/* ── Standard Page Header ── */}
            <PageHeader
                icon={SendToBack}
                eyebrow="Submission Tracking"
                title="Client Submissions"
                subtitle={loading ? 'Loading…' : loadError ? 'Candidates sent to clients' : `${total} submission${total !== 1 ? 's' : ''} sent to clients`}
                actions={
                    <button
                        onClick={handleExport}
                        disabled={exporting || loading}
                        className="flex items-center gap-2 h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-colors disabled:opacity-50 shadow-sm cursor-pointer"
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
                        </svg>
                        <span>{exporting ? 'Exporting…' : 'Export Excel'}</span>
                    </button>
                }
            />

            {loadError && submissions.length > 0 && (
                <div role="alert" className="mb-5 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{loadError}</div>
            )}

            {/* ── Filters ── */}
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 mb-5">
                {/* Row 1: search + dropdowns */}
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mb-3">
                    <div>
                        <label className={labelCls}>Search</label>
                        <input aria-label="Search" className={inputCls} placeholder="Name, email, role, client…"
                            value={filters.search} onChange={e => setFilter('search', e.target.value)} />
                    </div>
                    <div>
                        <label className={labelCls}>Client</label>
                        <select aria-label="Client" className={selectCls} value={filters.clientId} onChange={e => setFilter('clientId', e.target.value)}>
                            <option value="">All Clients</option>
                            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={labelCls}>Interview Status</label>
                        <select aria-label="Interview Status" className={selectCls} value={filters.interviewStatus} onChange={e => setFilter('interviewStatus', e.target.value)}>
                            <option value="">All</option>
                            {INTERVIEW_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={labelCls}>Final Status</label>
                        <select aria-label="Final Status" className={selectCls} value={filters.finalStatus} onChange={e => setFilter('finalStatus', e.target.value)}>
                            <option value="">All</option>
                            {FINAL_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                        </select>
                    </div>
                    {isAdmin && (
                        <div>
                            <label className={labelCls}>Uploaded By</label>
                            <select aria-label="Uploaded By" className={selectCls} value={filters.submittedById} onChange={e => setFilter('submittedById', e.target.value)}>
                                <option value="">All Staff</option>
                                {staffList.map(u => (
                                    <option key={u.id} value={u.id}>
                                        {u.name || u.email} ({u.role?.replace(/_/g, ' ')})
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                </div>

                {/* Row 2: date range side by side */}
                <div className="grid grid-cols-2 gap-3 max-w-sm">
                    <div>
                        <label className={labelCls}>Date Sent From</label>
                        <input aria-label="Date Sent From" type="date" className={inputCls} value={filters.dateFrom} onChange={e => setFilter('dateFrom', e.target.value)} />
                    </div>
                    <div>
                        <label className={labelCls}>Date Sent To</label>
                        <input aria-label="Date Sent To" type="date" className={inputCls} value={filters.dateTo} onChange={e => setFilter('dateTo', e.target.value)} />
                    </div>
                </div>
                {(filters.clientId || filters.interviewStatus || filters.finalStatus || filters.dateFrom || filters.dateTo || filters.search || filters.submittedById) && (
                    <div className="mt-3 flex items-center gap-2">
                        <span className="text-xs text-slate-500 font-medium">{filtered.length} result{filtered.length !== 1 ? 's' : ''}</span>
                        <button onClick={() => setFilters({ clientId: '', jobId: '', interviewStatus: '', finalStatus: '', dateFrom: '', dateTo: '', search: '', submittedById: '' })}
                            className="text-xs font-bold text-indigo-600 hover:text-indigo-700 underline underline-offset-2">
                            Clear filters
                        </button>
                    </div>
                )}
            </div>

            {/* ── Table ── */}
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
                {loading ? (
                    <div className="flex items-center justify-center gap-3 py-20 text-slate-400">
                        <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin" />
                        <span className="text-sm font-semibold">Loading submissions…</span>
                    </div>
                ) : loadError && submissions.length === 0 ? (
                    <div className="p-4"><LoadError message={loadError} onRetry={load} /></div>
                ) : filtered.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-slate-400">
                        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="mb-3">
                            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
                            <path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                        </svg>
                        <div className="text-sm font-bold text-slate-500 mb-1">No client submissions found</div>
                        <div className="text-xs text-slate-400">Candidates sent to clients via &quot;Send to Client&quot; will appear here.</div>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm border-collapse min-w-[1400px]">
                            <thead>
                                <tr className="border-b border-slate-100 bg-slate-50">
                                    {ALL_COLS.map(col => (
                                        <th key={col.key} className="text-left text-[0.65rem] font-bold text-slate-400 uppercase tracking-wider px-3 py-3 whitespace-nowrap">
                                            {col.label}
                                        </th>
                                    ))}
                                    <th className="px-3 py-3" />
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map((s, idx) => {
                                    const app  = s.application || {};
                                    const cand = app.candidate || {};
                                    const job  = app.job || {};
                                    const spoc = job.spoc || {};
                                    const feedback = app.clientFeedback || {};
                                    const avatarColors = ['#6366f1','#3b82f6','#10b981','#f59e0b','#0ea5e9','#8b5cf6','#ec4899','#14b8a6'];
                                    const ac = avatarColors[idx % avatarColors.length];
                                    const initials = (cand.name || '?').split(' ').slice(0,2).map(n => n[0]).join('').toUpperCase();

                                    const isFollowUpSoon = s.followUpDate && (() => {
                                        const diff = new Date(s.followUpDate) - new Date();
                                        return diff > 0 && diff < 3 * 86400 * 1000;
                                    })();

                                    return (
                                        <tr key={s.id}
                                            className={`border-b border-slate-50 hover:bg-indigo-50/30 transition-colors group ${isFollowUpSoon ? 'bg-amber-50/40' : ''}`}>

                                            {/* Date */}
                                            <td className="px-3 py-3 whitespace-nowrap text-xs text-slate-500 font-medium">
                                                {fmt(s.dateSentToClient)}
                                            </td>

                                            {/* Client */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <span className="text-xs font-semibold text-slate-700">{job.company?.name || '—'}</span>
                                            </td>

                                            {/* SPOC */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <span className="text-xs text-slate-500">{spoc.name || spoc.email || '—'}</span>
                                            </td>

                                            {/* Role */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <button onClick={() => navigate(`/admin/jobs/${job.id}/${isAdmin ? 'edit' : 'rubric'}`)}
                                                    className="text-xs font-semibold text-indigo-600 hover:underline">
                                                    {job.title || '—'}
                                                </button>
                                            </td>

                                            {/* Candidate */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white text-[0.6rem] font-extrabold shrink-0"
                                                        style={{ background: `linear-gradient(135deg, ${ac}, ${ac}bb)` }}>
                                                        {initials}
                                                    </div>
                                                    <button onClick={() => navigate(`/admin/candidate/${app.id}`)}
                                                        className="text-xs font-bold text-slate-800 hover:text-indigo-600 hover:underline text-left">
                                                        {cand.name || '—'}
                                                    </button>
                                                </div>
                                            </td>

                                            {/* Contact */}
                                            <td className="px-3 py-3">
                                                <div className="text-xs text-slate-500">{cand.email || '—'}</div>
                                                <div className="text-xs text-slate-400 mt-0.5">{cand.phone || '—'}</div>
                                            </td>

                                            {/* Current Company */}
                                            <td className="px-3 py-3 whitespace-nowrap text-xs text-slate-600">{app.currentCompany || '—'}</td>

                                            {/* Experience */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <span className="text-xs text-slate-600">
                                                    {app.totalExperience != null ? `${app.totalExperience}y` : '—'}
                                                    {app.relevantExperience != null ? ` / ${app.relevantExperience}y` : ''}
                                                </span>
                                            </td>

                                            {/* CTC */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <div className="text-xs text-slate-600">{app.currentCTC ? `${app.currentCTC} LPA` : '—'}</div>
                                                <div className="text-xs text-slate-400 mt-0.5">{app.expectedCTC ? `Exp: ${app.expectedCTC} LPA` : ''}</div>
                                            </td>

                                            {/* Location */}
                                            <td className="px-3 py-3">
                                                <div className="text-xs text-slate-600">{app.currentLocation || cand.location || '—'}</div>
                                                {app.preferredLocation && <div className="text-xs text-slate-400 mt-0.5">→ {app.preferredLocation}</div>}
                                            </td>

                                            {/* Education */}
                                            <td className="px-3 py-3 max-w-[140px]">
                                                <span className="text-xs text-slate-500 line-clamp-2">{getHighestEdu(app.educationDetails)}</span>
                                            </td>

                                            {/* Notice */}
                                            <td className="px-3 py-3 whitespace-nowrap text-xs text-slate-600">{app.noticePeriod || '—'}</td>

                                            {/* Interview Rounds */}
                                            <td className="px-3 py-3 min-w-[180px] max-w-[240px]">
                                                <InterviewRoundsPill rounds={s.interviewRounds} />
                                            </td>

                                            {/* Final Status */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {statusPill(s.finalStatus, FINAL_STATUSES)}
                                            </td>

                                            {/* Joining Date */}
                                            <td className="px-3 py-3 whitespace-nowrap text-xs text-slate-600">
                                                {s.joiningDate ? fmt(s.joiningDate) : '—'}
                                            </td>

                                            {/* Offered CTC */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {s.offeredCTC && <div className="text-xs font-semibold text-emerald-600">{s.offeredCTC} LPA</div>}
                                                {s.dailyRate   && <div className="text-xs text-slate-400 mt-0.5">{s.dailyRate}/day</div>}
                                                {!s.offeredCTC && !s.dailyRate && <span className="text-slate-300 text-xs">—</span>}
                                            </td>

                                            {/* Client Decision */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {feedback.decision ? (
                                                    <span className={`text-[0.7rem] font-bold px-2 py-0.5 rounded-full ${feedback.decision === 'selected' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'}`}>
                                                        {feedback.decision === 'selected' ? 'Selected' : 'Rejected'}
                                                    </span>
                                                ) : <span className="text-slate-300 text-xs">—</span>}
                                            </td>

                                            {/* Rejection Reason */}
                                            <td className="px-3 py-3 max-w-[120px]">
                                                <span className="text-xs text-slate-500 line-clamp-2">{feedback.rejectionReason || '—'}</span>
                                            </td>

                                            {/* Follow-up */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {s.followUpDate ? (
                                                    <span className={`text-xs font-medium ${isFollowUpSoon ? 'text-amber-600 font-bold' : 'text-slate-600'}`}>
                                                        {fmt(s.followUpDate)}
                                                        {isFollowUpSoon && ' ⚠'}
                                                    </span>
                                                ) : <span className="text-slate-300 text-xs">—</span>}
                                            </td>

                                            {/* Remarks */}
                                            <td className="px-3 py-3 max-w-[150px]">
                                                <span className="text-xs text-slate-500 line-clamp-2">{s.remarks || '—'}</span>
                                            </td>

                                            {/* Uploaded By (resume submitter) */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {app.submissionSource === 'candidate_self' ? (
                                                    <span className="text-[0.68rem] font-semibold text-indigo-600 bg-indigo-50 border border-indigo-100 px-1.5 py-0.5 rounded-full">Self-Applied</span>
                                                ) : (
                                                    <>
                                                        <div className="text-xs font-semibold text-slate-700">{app.submittedByName || '—'}</div>
                                                        {app.submittedByRole && (
                                                            <div className="text-[0.65rem] text-slate-400 capitalize mt-0.5">{app.submittedByRole.replace(/_/g, ' ')}</div>
                                                        )}
                                                    </>
                                                )}
                                            </td>

                                            {/* Managed By */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                {s.managedBy ? (
                                                    <>
                                                        <div className="text-xs font-semibold text-slate-700">{s.managedBy.name || s.managedBy.email}</div>
                                                        {s.managedBy.role && (
                                                            <div className="text-[0.65rem] text-slate-400 capitalize mt-0.5">{s.managedBy.role.replace(/_/g, ' ')}</div>
                                                        )}
                                                    </>
                                                ) : <span className="text-xs text-slate-400">—</span>}
                                            </td>

                                            {/* Edit button */}
                                            <td className="px-3 py-3 whitespace-nowrap">
                                                <button
                                                    onClick={() => setEditTarget(s)}
                                                    className="h-7 px-3 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-600 text-[0.7rem] font-bold transition-colors opacity-0 group-hover:opacity-100"
                                                >
                                                    Edit
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* ── Edit Drawer ── */}
            <EditDrawer
                open={Boolean(editTarget)}
                submission={editTarget}
                onClose={() => setEditTarget(null)}
                onSaved={handleSaved}
                staffList={staffList}
            />
        </AdminLayout>
    );
}
