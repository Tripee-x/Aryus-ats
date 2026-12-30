import { useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { combineDateAndTime, addMinutesToTime, calculateDurationMinutes } from '../utils/interviewTimeUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faCircleCheck, faClipboard, faCheck, faKey, faVideo, faChartLine } from '@fortawesome/free-solid-svg-icons';
import { Video } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import { useRecordingOff } from '../hooks/useDemoConfig';
import { API_BASE } from '../api/apiBase';
import { dashboardPath } from '../utils/dashboardPath';

const defaultForm = {
    candidateEmail: '',
    jobRole: 'Frontend Developer',
    interviewDate: '',
    startTime: '10:00',
    endTime: '11:00',
    durationMinutes: 60,
    techStack: '',
    experienceYears: 2,
    sampleQuestions: '',
};

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

function AssignInterviewPage() {
    const recordingOff = useRecordingOff();
    const [form, setForm] = useState(defaultForm);
    const [loading, setLoading] = useState(false);
    const [assigned, setAssigned] = useState(null);
    const [error, setError] = useState('');
    const [copied, setCopied] = useState(false);

    const updateField = (key, value) => setForm(prev => ({ ...prev, [key]: value }));

    const handleSubmit = async (e) => {
        e.preventDefault();
        setLoading(true);
        setError('');
        try {
            const techStack = form.techStack.split(',').map(s => s.trim()).filter(Boolean);
            const sampleQuestions = form.sampleQuestions.split('\n').map(s => s.trim()).filter(Boolean);
            const token = localStorage.getItem('token');
            const scheduledAt = form.interviewDate && form.startTime ? combineDateAndTime(form.interviewDate, form.startTime) : null;
            const scheduledEndTime = form.interviewDate && form.endTime ? combineDateAndTime(form.interviewDate, form.endTime) : null;
            const calculatedDuration = form.startTime && form.endTime ? calculateDurationMinutes(form.startTime, form.endTime) : (form.durationMinutes ? parseInt(form.durationMinutes, 10) : 60);

            const res = await axios.post(
                API_BASE + '/recruiter/assignments',
                {
                    candidateEmail: form.candidateEmail,
                    jobRole: form.jobRole,
                    scheduledAt,
                    scheduledEndTime,
                    durationMinutes: calculatedDuration,
                    settings: { requireCamera: !recordingOff },
                    techStack,
                    experienceYears: form.experienceYears ? parseInt(form.experienceYears, 10) : null,
                    sampleQuestions,
                },
                { headers: { Authorization: `Bearer ${token}` } }
            );
            // The server may answer with a path only; the link has to work outside this site.
            setAssigned({ ...res.data, link: new URL(res.data.link, window.location.origin).href });
            setForm(defaultForm);
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to assign interview');
        } finally {
            setLoading(false);
        }
    };

    const handleCopy = async () => {
        if (!assigned?.link) return;
        try {
            await navigator.clipboard.writeText(assigned.link);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setError('The link could not be copied. Select it below and copy it yourself.');
        }
    };

    return (
        <div className="max-w-5xl mx-auto px-5 py-8">
            <PageHeader
                icon={Video}
                eyebrow="Recruiter Workspace"
                title="Assign an Interview"
                subtitle="Create a clean, shareable interview link with scheduling and duration rules in one step."
                actions={
                    <Link to={dashboardPath()} className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm">
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Back to Dashboard
                    </Link>
                }
            />

            <div className="grid grid-cols-[280px_1fr] max-xl:grid-cols-1 gap-5 items-start">
                {/* How it works sidebar */}
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="text-sm font-semibold text-slate-800 mb-1">How It Works</div>
                    <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                        We generate a candidate-specific link that keeps the session secure. You can schedule a time window or leave it open.
                    </p>
                    <div className="space-y-4">
                        {[
                            { icon: faKey,       color: 'text-indigo-600', bg: 'bg-indigo-50', title: 'Secure link',       desc: 'Access key tied to this candidate only.' },
                            { icon: faVideo,     color: 'text-violet-600', bg: 'bg-violet-50', title: 'Camera required',   desc: 'Keeps the interview authentic and verifiable.' },
                            { icon: faChartLine, color: 'text-emerald-600',bg: 'bg-emerald-50',title: 'Analytics ready',   desc: 'Interviews appear instantly on your dashboard.' },
                        ].map(item => (
                            <div key={item.title} className="flex items-start gap-3">
                                <div className={`w-8 h-8 rounded-lg ${item.bg} flex items-center justify-center ${item.color} flex-shrink-0`}>
                                    <FontAwesomeIcon icon={item.icon} className="text-sm" />
                                </div>
                                <div>
                                    <div className="text-xs font-semibold text-slate-800">{item.title}</div>
                                    <div className="text-xs text-slate-400 mt-0.5">{item.desc}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Form */}
                <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                    <div className="text-sm font-semibold text-slate-800 mb-4">Interview Details</div>

                    {error && (
                        <div className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>
                    )}

                    {assigned && (
                        <div className="mb-5 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                            <div className="flex items-center gap-2 text-emerald-700 font-semibold text-sm mb-2">
                                <FontAwesomeIcon icon={faCircleCheck} />
                                Interview Assigned!
                            </div>
                            <div className="text-xs text-emerald-600 font-mono bg-white px-3 py-2 rounded-lg border border-emerald-200 break-all mb-3">
                                {assigned.link}
                            </div>
                            <button
                                onClick={handleCopy}
                                className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${
                                    copied ? 'bg-emerald-600 text-white' : 'bg-white border border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                                }`}
                            >
                                <FontAwesomeIcon icon={copied ? faCheck : faClipboard} className="text-[10px]" />
                                {copied ? 'Copied!' : 'Copy Link'}
                            </button>
                        </div>
                    )}

                    <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelClass} htmlFor="assign-candidateEmail">Candidate Email</label>
                            <input type="email" id="assign-candidateEmail" className={inputClass} value={form.candidateEmail} onChange={e => updateField('candidateEmail', e.target.value)} placeholder="candidate@email.com" required />
                        </div>
                        <div>
                            <label className={labelClass} htmlFor="assign-jobRole">Role Title</label>
                            <input type="text" id="assign-jobRole" className={inputClass} value={form.jobRole} onChange={e => updateField('jobRole', e.target.value)} required />
                        </div>
                        <div className="sm:col-span-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                            <span className={labelClass}>Schedule Date &amp; Time Window (optional)</span>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <small className="block text-[0.68rem] font-medium text-slate-500 mb-1">Date</small>
                                    <input type="date" aria-label="Date" className={inputClass} value={form.interviewDate} onChange={e => updateField('interviewDate', e.target.value)} />
                                </div>
                                <div>
                                    <small className="block text-[0.68rem] font-medium text-slate-500 mb-1">Start Time</small>
                                    <input type="time" aria-label="Start Time" className={inputClass} value={form.startTime} onChange={e => {
                                        updateField('startTime', e.target.value);
                                        if (e.target.value) updateField('endTime', addMinutesToTime(e.target.value, 60));
                                    }} />
                                </div>
                                <div>
                                    <small className="block text-[0.68rem] font-medium text-slate-500 mb-1">End Time</small>
                                    <input type="time" aria-label="End Time" className={inputClass} value={form.endTime} onChange={e => updateField('endTime', e.target.value)} />
                                </div>
                            </div>
                            <span className="text-[0.72rem] text-slate-400 mt-1 block">Leave date blank to allow instant access anytime.</span>
                        </div>
                        <div>
                            <label className={labelClass} htmlFor="assign-techStack">Required Tech Stack</label>
                            <input type="text" id="assign-techStack" className={inputClass} value={form.techStack} onChange={e => updateField('techStack', e.target.value)} placeholder="React, Node.js, PostgreSQL" />
                            <span className="text-[0.72rem] text-slate-400 mt-1 block">Comma-separated list.</span>
                        </div>
                        <div>
                            <label className={labelClass} htmlFor="assign-experienceYears">Target Experience (years)</label>
                            <input type="number" id="assign-experienceYears" className={inputClass} value={form.experienceYears} onChange={e => updateField('experienceYears', e.target.value)} min="0" />
                        </div>
                        <div className="sm:col-span-2">
                            <label className={labelClass} htmlFor="assign-questions">Sample Questions</label>
                            <textarea
                                id="assign-questions"
                                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none placeholder:text-slate-400"
                                value={form.sampleQuestions}
                                onChange={e => updateField('sampleQuestions', e.target.value)}
                                rows={3}
                                placeholder={"Tell me about a tough bug you fixed.\nExplain a performance issue you solved."}
                            />
                            <span className="text-[0.72rem] text-slate-400 mt-1 block">Add one question per line. These guide the AI.</span>
                        </div>
                        <div className="sm:col-span-2 flex justify-end">
                            <button
                                type="submit"
                                disabled={loading}
                                className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60"
                            >
                                {loading ? 'Assigning...' : 'Assign Interview'}
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
}

export default AssignInterviewPage;
