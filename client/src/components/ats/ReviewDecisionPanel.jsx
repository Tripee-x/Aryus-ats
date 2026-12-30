import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import apiClient from '../../api/apiClient';
import { toISTDateTimeLocalInput } from '../../utils/dateUtils';
import { useRecordingOff } from '../../hooks/useDemoConfig';
import { DECISIONS, canActOnPipeline, isShortlistStage, submitDecision } from '../../utils/applicationDecision';

// The one decision window. The My Reviews card and the application page both open this panel for
// Shortlist / Hold / Reject, so the same thing happens wherever it is taken: the recommendation is
// filed, and for someone who runs the pipeline the candidate also moves on (Shortlist forwards the AI
// interview, Hold and Reject set the status). utils/applicationDecision.js does the work and announces
// the change; both screens re-read when it does.

const STAGE_LABELS = {
    ats_review: 'ATS Review', shortlist: 'Shortlist', applied: 'Applied', tech_team_review: 'Tech Team Review',
    chat_review: 'Chat Review', video_review: 'Video Review', management_round: 'Management Round',
};
const OPTION_CLS = {
    shortlist: 'border-emerald-300 bg-emerald-50 text-emerald-700',
    hold: 'border-amber-300 bg-amber-50 text-amber-700',
    reject: 'border-red-300 bg-red-50 text-red-700',
};
const SUBMIT_LABEL = { shortlist: 'Shortlist', hold: 'Put on hold', reject: 'Reject candidate' };

const toApiDateTime = (value) => {
    if (!value) return '';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
};
const parseJson = (value, fallback) => {
    if (value && typeof value === 'object') return value;
    try { return JSON.parse(value); } catch { return fallback; }
};
const rolesOfStoredUser = () => {
    try {
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        return [u?.role, ...(Array.isArray(u?.roles) ? u.roles : [])].filter(Boolean);
    } catch { return []; }
};
const inHours = (hours) => toISTDateTimeLocalInput(new Date(Date.now() + hours * 60 * 60 * 1000));

export default function ReviewDecisionPanel({ app, stage, initialDecision = 'shortlist', roles, onClose, onDone }) {
    // `roles` is the caller's own idea of who is signed in (the application page reads its staff profile); else the stored login.
    const canAct = canActOnPipeline(Array.isArray(roles) && roles.length ? roles : rolesOfStoredUser());
    const forwards = canAct && isShortlistStage(app?.pipelineStage);
    const [decision, setDecision] = useState(DECISIONS[initialDecision] ? initialDecision : 'shortlist');
    const [note, setNote] = useState('');
    const [assign, setAssign] = useState(() => ({ questionCount: 10, completeBy: inHours(24) }));
    const recordingOff = useRecordingOff();
    const videoQuestionCount = recordingOff ? 0 : assign.videoQuestionCount ?? 5;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [emailQuestion, setEmailQuestion] = useState(null);

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose?.(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [busy, onClose]);

    const willForward = decision === 'shortlist' && forwards;
    const mcq = parseJson(app?.job?.interviewSettings, {})?.mcqQuestions ?? 0;

    const submit = async (sendApplicantEmail) => {
        setBusy(true); setError(''); setEmailQuestion(null);
        const result = await submitDecision({
            apiClient, applicationId: app.id, decision, stage, pipelineStage: app.pipelineStage, note, canAct,
            assign: willForward ? { ...assign, videoQuestionCount, completeBy: toApiDateTime(assign.completeBy) } : null,
            sendApplicantEmail,
        });
        setBusy(false);
        if (result.needsEmailDecision) { setEmailQuestion(result.needsEmailDecision.message); return; }
        if (!result.ok) {
            setError(result.error || 'Could not record the decision.');
            // A partial result changed something (the candidate moved, or the recommendation was filed): let the screens re-read.
            if (result.partial) onDone?.({ ...result, decision });
            return;
        }
        onDone?.({ ...result, decision });
        onClose?.();
    };

    const hint = decision === 'shortlist'
        ? (forwards ? null
            : canAct ? 'Recorded as your recommendation. Move the candidate on from the Pipeline & Reviews tab.'
                : 'Your recommendation goes to the recruiter, who moves the candidate to the next round.')
        : (canAct ? (decision === 'hold' ? 'Puts this application on hold. You can change it later.' : 'Rejects this application. A person is deciding: nothing here is automatic.')
            : 'Your recommendation goes to the recruiter, who sets the status.');

    const inputCls = 'w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-300';
    const labelCls = 'block text-xs font-semibold text-slate-600 mb-1.5';

    return (
        <>
            <div data-testid="review-decision-backdrop" className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={() => !busy && onClose?.()} />
            <div role="dialog" aria-label="Review decision" className="fixed right-0 top-0 bottom-0 z-50 w-full max-w-[420px] bg-white border-l border-slate-200 shadow-xl flex flex-col">
                <div className="flex items-start justify-between px-5 py-4 border-b border-slate-100">
                    <div className="min-w-0">
                        <div className="text-[0.68rem] font-bold uppercase tracking-wider text-slate-400">Review decision</div>
                        <h2 className="text-base font-bold text-slate-900 truncate">{app?.candidate?.name || 'Candidate'}</h2>
                        <div className="text-xs text-slate-500 mt-0.5">
                            {app?.job?.title || '—'}
                            {stage && <span className="ml-2 inline-block rounded-full bg-indigo-50 border border-indigo-100 px-2 py-0.5 text-[0.65rem] font-semibold text-indigo-700">{STAGE_LABELS[stage] || stage}</span>}
                        </div>
                    </div>
                    <button type="button" aria-label="Close" onClick={() => !busy && onClose?.()} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100">
                        <X size={16} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                    <div role="radiogroup" aria-label="Decision" className="grid grid-cols-3 gap-2">
                        {Object.entries(DECISIONS).map(([key, spec]) => (
                            <button key={key} type="button" role="radio" aria-checked={decision === key} onClick={() => { setDecision(key); setError(''); setEmailQuestion(null); }}
                                className={`rounded-xl border px-2 py-2.5 text-sm font-semibold transition-colors ${decision === key ? OPTION_CLS[key] : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                                {spec.label}
                            </button>
                        ))}
                    </div>

                    <div>
                        <label className={labelCls} htmlFor="rdp-note">Decision note</label>
                        <textarea id="rdp-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional: your notes on this candidate…"
                            className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-300 resize-none" />
                    </div>

                    {willForward && (
                        <div className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3.5">
                            <div className="text-xs text-indigo-900">
                                Shortlisting forwards this candidate to the AI interview (the next round). {recordingOff ? 'MCQ and chat' : 'MCQ, chat and video'} run together based on the job settings
                                {mcq ? ` (${mcq} MCQ questions)` : ''}.
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={labelCls} htmlFor="rdp-chat">Chat questions</label>
                                    <input id="rdp-chat" type="number" min="0" className={inputCls} value={assign.questionCount}
                                        onChange={(e) => setAssign((a) => ({ ...a, questionCount: Math.max(0, parseInt(e.target.value, 10) || 0) }))} />
                                </div>
                                {!recordingOff && (
                                <div>
                                    <label className={labelCls} htmlFor="rdp-video">Video questions</label>
                                    <input id="rdp-video" type="number" min="0" className={inputCls} value={videoQuestionCount}
                                        onChange={(e) => setAssign((a) => ({ ...a, videoQuestionCount: Math.max(0, parseInt(e.target.value, 10) || 0) }))} />
                                </div>
                                )}
                            </div>
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className="text-xs font-semibold text-slate-600" htmlFor="rdp-by">Complete by</label>
                                    <div className="flex gap-1.5">
                                        {[{ label: '+24h', hours: 24 }, { label: '+48h', hours: 48 }, { label: '+7d', hours: 168 }].map(({ label, hours }) => (
                                            <button key={label} type="button" onClick={() => setAssign((a) => ({ ...a, completeBy: inHours(hours) }))}
                                                className="text-xs text-indigo-600 font-semibold bg-white hover:bg-indigo-100 border border-indigo-200 rounded-md px-2 py-0.5">{label}</button>
                                        ))}
                                    </div>
                                </div>
                                <input id="rdp-by" type="datetime-local" className={inputCls} value={assign.completeBy} onChange={(e) => setAssign((a) => ({ ...a, completeBy: e.target.value }))} />
                            </div>
                        </div>
                    )}

                    {hint && <p className="text-xs text-slate-500">{hint}</p>}

                    {emailQuestion && (
                        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2.5">
                            <p className="text-sm text-amber-900">{emailQuestion}</p>
                            <div className="flex gap-2">
                                <button type="button" disabled={busy} onClick={() => submit(true)} className="flex-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold py-2 hover:bg-indigo-500 disabled:opacity-60">Send the email</button>
                                <button type="button" disabled={busy} onClick={() => submit(false)} className="flex-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold py-2 hover:bg-slate-50 disabled:opacity-60">Don&apos;t send the email</button>
                            </div>
                        </div>
                    )}

                    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                </div>

                <div className="px-5 py-4 border-t border-slate-100">
                    <button type="button" disabled={busy || (willForward && !assign.completeBy)} onClick={() => submit()}
                        className="w-full rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-sm font-semibold py-2.5 hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60">
                        {busy ? 'Working…' : (willForward ? 'Shortlist & forward to AI interview' : SUBMIT_LABEL[decision])}
                    </button>
                </div>
            </div>
        </>
    );
}
