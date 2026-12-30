import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { submitClientFeedback, getClientFeedback } from '../../api/apiClient';
import apiClient from '../../api/apiClient';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faFloppyDisk } from '@fortawesome/free-solid-svg-icons';
import { MessageSquare } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

function RatingInput({ label, value, onChange }) {
    const color = value >= 8 ? 'bg-emerald-500' : value >= 5 ? 'bg-amber-500' : value > 0 ? 'bg-red-500' : 'bg-slate-200';
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
            <div className="text-sm text-slate-700 w-40 flex-shrink-0">{label}</div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
                {[1,2,3,4,5,6,7,8,9,10].map(n => (
                    <button
                        key={n}
                        type="button"
                        onClick={() => onChange(n)}
                        className={`w-8 h-8 rounded-lg text-xs font-bold transition-all ${
                            value >= n
                                ? `${color} text-white scale-105`
                                : 'bg-slate-100 text-slate-400 hover:bg-slate-200'
                        }`}
                    >
                        {n}
                    </button>
                ))}
            </div>
            {value > 0 && <span className="text-xs text-slate-400 w-8">{value}/10</span>}
        </div>
    );
}

export default function ClientFeedbackPage() {
    const { id: applicationId } = useParams();
    const navigate = useNavigate();
    const [application, setApplication] = useState(null);
    const [loading, setLoading]   = useState(true);
    const [saving, setSaving]     = useState(false);
    const [loadError, setLoadError] = useState('');
    const [error, setError]       = useState('');
    const [success, setSuccess]   = useState('');

    const [form, setForm] = useState({
        conductedBy: '', scheduledAt: '', conductedAt: '',
        techRatings: {}, attitudeScore: 0, communicationScore: 0, overallRating: 0,
        decision: '', rejectionReason: '', additionalNotes: ''
    });

    useEffect(() => {
        Promise.all([
            apiClient.get(`/applications/${applicationId}`),
            getClientFeedback(applicationId).catch(err => { if (err.response?.status === 404) return null; throw err; })
        ]).then(([appRes, fbRes]) => {
            setApplication(appRes.data);
            if (fbRes?.data) {
                const fb = fbRes.data;
                setForm({
                    conductedBy: fb.conductedBy || '',
                    scheduledAt: fb.scheduledAt ? fb.scheduledAt.slice(0,10) : '',
                    conductedAt: fb.conductedAt ? fb.conductedAt.slice(0,10) : '',
                    techRatings: fb.techRatings || {},
                    attitudeScore: fb.attitudeScore || 0,
                    communicationScore: fb.communicationScore || 0,
                    overallRating: fb.overallRating || 0,
                    decision: fb.decision || '',
                    rejectionReason: fb.rejectionReason || '',
                    additionalNotes: fb.additionalNotes || ''
                });
            }
        }).catch(err => setLoadError(err.response?.data?.error || 'The application could not be loaded.'))
        .finally(() => setLoading(false));
    }, [applicationId]);

    const set          = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));
    const setRating    = (key, val) => setForm(f => ({ ...f, [key]: val }));
    const setTechRating = (skill, val) => setForm(f => ({ ...f, techRatings: { ...f.techRatings, [skill]: val } }));

    const requiredSkills = (() => { try { return JSON.parse(application?.job?.requiredSkills || '[]'); } catch { return []; } })();

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (form.decision === 'rejected' && !form.rejectionReason.trim()) {
            setError('Rejection reason is required when candidate is rejected');
            return;
        }
        setSaving(true); setError(''); setSuccess('');
        try {
            await submitClientFeedback(applicationId, form);
            setSuccess('Feedback saved successfully');
        } catch (err) {
            setError(err.response?.data?.error || 'Save failed');
        } finally {
            setSaving(false);
        }
    };

    if (loadError) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;
    if (loading) return <AdminLayout><div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading...</div></AdminLayout>;

    const candidate = application?.candidate;
    const job       = application?.job;

    const SectionCard = ({ title, sub, children }) => (
        <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-50">
                <div className="font-semibold text-slate-800 text-sm">{title}</div>
                {sub && <div className="text-xs text-slate-400 mt-0.5">{sub}</div>}
            </div>
            <div className="px-6 py-5">{children}</div>
        </div>
    );

    return (
        <AdminLayout>
            <PageHeader
                icon={MessageSquare}
                eyebrow="Client Engagement"
                title="Client Interview Feedback"
                subtitle={`${candidate?.name || 'Candidate'} — ${job?.title || 'Job'}`}
                backButton={
                    <button onClick={() => navigate(-1)} className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm">
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Back
                    </button>
                }
            />

            {error && <div className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}
            {success && <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm">{success}</div>}

            <form onSubmit={handleSubmit} className="max-w-3xl space-y-5">
                <SectionCard title="Interview Details">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className={labelClass}>Conducted By (Client)</label>
                            <input aria-label="Conducted By (Client)" className={inputClass} value={form.conductedBy} onChange={set('conductedBy')} placeholder="Name / Designation" />
                        </div>
                        <div>
                            <label className={labelClass}>Scheduled Date</label>
                            <input aria-label="Scheduled Date" className={inputClass} type="date" value={form.scheduledAt} onChange={set('scheduledAt')} />
                        </div>
                        <div>
                            <label className={labelClass}>Conducted Date</label>
                            <input aria-label="Conducted Date" className={inputClass} type="date" value={form.conductedAt} onChange={set('conductedAt')} />
                        </div>
                    </div>
                </SectionCard>

                {requiredSkills.length > 0 && (
                    <SectionCard title="Technology Ratings" sub="Rate candidate's competency per technology (1 = poor, 10 = expert)">
                        <div className="divide-y divide-slate-50">
                            {requiredSkills.map(skill => (
                                <RatingInput key={skill} label={skill} value={form.techRatings[skill] || 0} onChange={(v) => setTechRating(skill, v)} />
                            ))}
                        </div>
                    </SectionCard>
                )}

                <SectionCard title="Soft Skills Assessment">
                    <div className="divide-y divide-slate-50">
                        <RatingInput label="Attitude"          value={form.attitudeScore}       onChange={(v) => setRating('attitudeScore', v)} />
                        <RatingInput label="Communication"     value={form.communicationScore}  onChange={(v) => setRating('communicationScore', v)} />
                        <RatingInput label="Overall Rating"    value={form.overallRating}       onChange={(v) => setRating('overallRating', v)} />
                    </div>
                </SectionCard>

                <SectionCard title="Final Decision">
                    <div className="flex gap-3 mb-4">
                        {['selected', 'rejected'].map(d => (
                            <button
                                key={d}
                                type="button"
                                onClick={() => setForm(f => ({ ...f, decision: d }))}
                                className={`flex-1 py-3 rounded-xl border-2 font-bold text-sm transition-all ${
                                    form.decision === d
                                        ? d === 'selected'
                                            ? 'border-emerald-400 bg-emerald-50 text-emerald-700'
                                            : 'border-red-400 bg-red-50 text-red-700'
                                        : 'border-slate-200 bg-slate-50 text-slate-500 hover:border-slate-300'
                                }`}
                            >
                                {d === 'selected' ? 'Selected' : 'Rejected'}
                            </button>
                        ))}
                    </div>

                    {form.decision === 'rejected' && (
                        <div className="mb-4">
                            <label className={labelClass}>Rejection Reason <span className="text-red-500">*</span></label>
                            <textarea aria-label="Rejection Reason"
                                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none placeholder:text-slate-400"
                                value={form.rejectionReason}
                                onChange={set('rejectionReason')}
                                rows={3}
                                placeholder="Please provide a specific reason for rejection..."
                                required
                            />
                        </div>
                    )}

                    <div>
                        <label className={labelClass}>Additional Notes</label>
                        <textarea aria-label="Additional Notes"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none placeholder:text-slate-400"
                            value={form.additionalNotes}
                            onChange={set('additionalNotes')}
                            rows={3}
                            placeholder="Any other observations..."
                        />
                    </div>
                </SectionCard>

                <div className="flex justify-end gap-3">
                    <button type="button" onClick={() => navigate(-1)} className="h-10 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={saving}
                        className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60"
                    >
                        <FontAwesomeIcon icon={faFloppyDisk} />
                        {saving ? 'Saving...' : 'Save Feedback'}
                    </button>
                </div>
            </form>
        </AdminLayout>
    );
}
