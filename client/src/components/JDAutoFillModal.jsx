import { useState, useRef } from 'react';
import apiClient from '../api/apiClient';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage, formatFileSize } from '../utils/uploadLimits';

const FIELD_LABELS = {
    title:               'Job Title',
    department:          'Department',
    location:            'Location',
    jobType:             'Job Type',
    workMode:            'Work Mode',
    numberOfOpenings:    'Openings',
    minExperience:       'Min. Experience',
    maxExperience:       'Max. Experience',
    salaryMin:           'Salary Min',
    salaryMax:           'Salary Max',
    educationQualification: 'Education',
    industryType:        'Industry Type',
    description:         'Job Description',
    requiredSkills:      'Required Skills',
    preferredSkills:     'Preferred Skills',
    interviewQuestions:  'Interview Questions',
};

// Which parsed fields map to which form field
const FIELD_MAP = {
    title:               p => p.jobTitle,
    department:          p => p.department,
    location:            p => p.location,
    jobType:             p => p.jobType,
    workMode:            p => p.workMode,
    numberOfOpenings:    p => p.numberOfOpenings != null ? String(p.numberOfOpenings) : null,
    minExperience:       p => p.minExperience != null ? String(p.minExperience) : null,
    maxExperience:       p => p.maxExperience != null ? String(p.maxExperience) : null,
    salaryMin:           p => p.salaryMin != null ? String(p.salaryMin) : null,
    salaryMax:           p => p.salaryMax != null ? String(p.salaryMax) : null,
    educationQualification: p => p.educationQualification,
    industryType:        p => p.industryType,
    description:         p => p.rawDescription || p.description,
    requiredSkills:      p => p.requiredSkills?.length ? p.requiredSkills : null,
    preferredSkills:     p => p.preferredSkills?.length ? p.preferredSkills : null,
    interviewQuestions:  p => p.interviewQuestions?.length ? p.interviewQuestions : null,
};

const isTextFile = (f) => f.type === 'text/plain' || /\.(txt|md)$/i.test(f.name);

// What the server can read; it refuses old Word files (.doc) too.
const jdFileProblem = (f) => {
    if (!isTextFile(f) && !/\.(pdf|docx)$/i.test(f.name)) return 'Only PDF, Word (.docx), TXT or MD files can be read here. Save an old .doc file as .docx or PDF, or paste its text.';
    return fileTooLargeMessage(f);
};

function PreviewValue({ field, value }) {
    if (Array.isArray(value)) {
        if (value.length === 0) return <span className="text-slate-300 text-xs italic">none</span>;
        return (
            <div className="flex flex-wrap gap-1 mt-0.5">
                {value.slice(0, 6).map((v, i) => (
                    <span key={i} className="text-[0.68rem] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                        {typeof v === 'object' ? v.question || JSON.stringify(v) : v}
                    </span>
                ))}
                {value.length > 6 && (
                    <span className="text-[0.68rem] text-slate-400 font-medium">+{value.length - 6} more</span>
                )}
            </div>
        );
    }
    if (field === 'description') {
        return <p className="text-xs text-slate-500 line-clamp-2 mt-0.5">{value}</p>;
    }
    if (field === 'jobType' || field === 'workMode') {
        return <span className="text-sm font-semibold text-slate-800 first-letter:uppercase inline-block">{String(value).replace(/_/g, '-')}</span>;
    }
    return <span className="text-sm font-semibold text-slate-800">{value}</span>;
}

export default function JDAutoFillModal({ onClose, onApply }) {
    const [step, setStep]         = useState('input');   // input | parsing | preview
    const [mode, setMode]         = useState('paste');   // paste | upload
    const [jdText, setJdText]     = useState('');
    const [file, setFile]         = useState(null);
    const [parsed, setParsed]     = useState(null);
    const [selected, setSelected] = useState({});
    const [error, setError]       = useState('');
    const [dragging, setDragging] = useState(false);
    const fileRef = useRef();

    const toggleField = (key) =>
        setSelected(s => ({ ...s, [key]: !s[key] }));

    const handleFile = (f) => {
        if (!f) return;
        const problem = jdFileProblem(f);
        setError(problem || '');
        setFile(problem ? null : f);
        if (problem) return;
        // Read txt/md files into the textarea too for preview
        if (isTextFile(f)) {
            const reader = new FileReader();
            reader.onload = e => setJdText(e.target.result);
            reader.readAsText(f);
        }
    };

    const handleParse = async () => {
        setError('');
        setStep('parsing');
        try {
            let res;
            if (mode === 'upload' && file) {
                const fd = new FormData();
                fd.append('jdFile', file);
                res = await apiClient.post('/jobs/parse-jd', fd, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
            } else {
                if (!jdText.trim()) { setStep('input'); setError('Please paste a job description first.'); return; }
                res = await apiClient.post('/jobs/parse-jd', { description: jdText });
            }
            const data = {
                ...res.data,
                // A PDF's text is not in the paste box; what is there belongs to something else.
                rawDescription: res.data?.rawDescription || (mode === 'upload' && file && !isTextFile(file) ? '' : jdText)
            };
            setParsed(data);

            // Pre-select all fields that have a value
            const initialSelected = {};
            Object.entries(FIELD_MAP).forEach(([key, getter]) => {
                const val = getter(data);
                if (val !== null && val !== undefined && val !== '' && !(Array.isArray(val) && val.length === 0)) {
                    initialSelected[key] = true;
                }
            });
            setSelected(initialSelected);
            setStep('preview');
        } catch (err) {
            setStep('input');
            setError(err.response?.data?.error || 'AI parsing failed. Please try again.');
        }
    };

    const handleApply = () => {
        const updates = {};
        Object.entries(FIELD_MAP).forEach(([key, getter]) => {
            if (selected[key]) {
                const val = getter(parsed);
                if (val !== null && val !== undefined) updates[key] = val;
            }
        });
        // Not a field of its own: the form compares it with the company chosen there.
        if (parsed.companyName) updates.namedCompany = { name: parsed.companyName, id: parsed.companyId || null };
        onApply(updates);
        onClose();
    };

    const selectedCount = Object.values(selected).filter(Boolean).length;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm">
            <div className="flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
                 style={{ maxHeight: '90vh' }}>

                {/* ── Header ── */}
                <div className="flex-shrink-0 border-b border-slate-200 bg-white px-7 py-5">
                    <div className="flex items-start justify-between">
                        <div className="flex items-center gap-3.5">
                            <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50 text-indigo-600">
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M12 2L2 7l10 5 10-5-10-5z"/>
                                    <path d="M2 17l10 5 10-5"/>
                                    <path d="M2 12l10 5 10-5"/>
                                </svg>
                            </div>
                            <div>
                                <h2 className="text-lg font-bold leading-tight text-slate-950">Auto-fill from JD</h2>
                                <p className="mt-1 text-sm text-slate-500">Paste or upload a job description, review extracted fields, then apply them to the form.</p>
                            </div>
                        </div>
                        <button onClick={onClose} aria-label="Close"
                            className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                        </button>
                    </div>

                    {/* Step indicators */}
                    <div className="mt-5 flex items-center gap-2 rounded-xl bg-slate-50 p-2">
                        {[['input','1','Add JD'], ['parsing','2','AI Reading'], ['preview','3','Review & Apply']].map(([s, n, label], i) => {
                            const states = ['input','parsing','preview'];
                            const cur = states.indexOf(step);
                            const idx = states.indexOf(s);
                            const done = cur > idx;
                            const active = cur === idx;
                            return (
                                <div key={s} className="flex flex-1 items-center gap-1.5">
                                    <div className={`flex h-6 w-6 items-center justify-center rounded-full text-[0.65rem] font-bold transition-all ${
                                        done ? 'bg-emerald-500 text-white' : active ? 'bg-indigo-600 text-white' : 'bg-white text-slate-400 ring-1 ring-slate-200'
                                    }`}>
                                        {done ? '✓' : n}
                                    </div>
                                    <span className={`text-[0.72rem] font-semibold ${active ? 'text-slate-900' : done ? 'text-emerald-700' : 'text-slate-400'}`}>{label}</span>
                                    {i < 2 && <div className="mx-1 h-px flex-1 bg-slate-200" />}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* ── Body ── */}
                <div className="flex-1 overflow-y-auto">

                    {/* ── STEP: input ── */}
                    {step === 'input' && (
                        <div className="px-7 py-6 space-y-5">
                            {/* Tabs */}
                            <div className="flex gap-1 bg-slate-100 rounded-xl p-1">
                                {[['paste', 'Paste Text'], ['upload', 'Upload File']].map(([m, label]) => (
                                    <button key={m} onClick={() => setMode(m)}
                                        className={`flex-1 h-8 rounded-lg text-xs font-bold transition-all ${mode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>

                            {mode === 'paste' ? (
                                <div>
                                    <div className="flex items-center justify-between mb-2">
                                        <label className="text-xs font-bold text-slate-600 uppercase tracking-wide">Job Description</label>
                                        <span className="text-[0.68rem] text-slate-400 font-medium">{jdText.length} chars</span>
                                    </div>
                                    <textarea
                                        aria-label="Job description"
                                        value={jdText}
                                        onChange={e => setJdText(e.target.value)}
                                        placeholder="Paste the full job description here — responsibilities, requirements, benefits, skills, salary…"
                                        rows={12}
                                        className="w-full resize-none rounded-xl border border-slate-200 bg-white px-4 py-3.5 text-sm leading-relaxed text-slate-800 outline-none transition-all placeholder:text-slate-400"
                                        style={{ fontFamily: 'inherit' }}
                                        onFocus={e => { e.target.style.borderColor = '#6366f1'; e.target.style.boxShadow = '0 0 0 3px rgba(99,102,241,0.1)'; e.target.style.background = '#fff'; }}
                                        onBlur={e => { e.target.style.borderColor = '#e2e8f0'; e.target.style.boxShadow = ''; e.target.style.background = '#fff'; }}
                                    />
                                </div>
                            ) : (
                                <div>
                                    <label className="text-xs font-bold text-slate-600 uppercase tracking-wide mb-2 block">Upload File</label>
                                    <div
                                        role="button"
                                        tabIndex={0}
                                        aria-label={file ? `Replace ${file.name}` : 'Choose a job description file'}
                                        onClick={() => fileRef.current?.click()}
                                        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fileRef.current?.click(); } }}
                                        onDragOver={e => { e.preventDefault(); setDragging(true); }}
                                        onDragLeave={() => setDragging(false)}
                                        onDrop={e => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
                                        className={`relative flex flex-col items-center justify-center gap-3 h-44 rounded-2xl border-2 border-dashed cursor-pointer transition-all ${
                                            dragging ? 'border-indigo-400 bg-indigo-50' : file ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50 hover:border-indigo-300 hover:bg-indigo-50/40'
                                        }`}>
                                        <input ref={fileRef} type="file" className="hidden"
                                            accept=".pdf,.docx,.txt,.md"
                                            onClick={e => e.stopPropagation()}
                                            onChange={e => { handleFile(e.target.files[0]); e.target.value = ''; }} />
                                        {file ? (
                                            <>
                                                <div className="w-12 h-12 rounded-2xl bg-emerald-100 flex items-center justify-center">
                                                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
                                                    </svg>
                                                </div>
                                                <div className="text-center">
                                                    <p className="text-sm font-bold text-emerald-700">{file.name}</p>
                                                    <p className="text-xs text-slate-400 mt-0.5">{formatFileSize(file.size)}</p>
                                                </div>
                                                <button type="button" aria-label="Remove file" onClick={e => { e.stopPropagation(); setFile(null); }}
                                                    className="absolute top-3 right-3 w-6 h-6 rounded-full bg-white shadow text-slate-400 hover:text-red-500 flex items-center justify-center text-xs font-bold transition-colors">✕</button>
                                            </>
                                        ) : (
                                            <>
                                                <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center">
                                                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                                                    </svg>
                                                </div>
                                                <div className="text-center">
                                                    <p className="text-sm font-semibold text-slate-600">Drop your JD file here</p>
                                                    <p className="text-xs text-slate-400 mt-0.5">PDF, Word (.docx), TXT or MD, up to {MAX_UPLOAD_LABEL}</p>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}

                            {error && (
                                <div role="alert" className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>
                            )}
                        </div>
                    )}

                    {/* ── STEP: parsing ── */}
                    {step === 'parsing' && (
                        <div className="flex flex-col items-center justify-center gap-6 px-7 py-20">
                            <div className="flex h-16 w-16 items-center justify-center rounded-xl border border-indigo-100 bg-indigo-50">
                                <div className="h-7 w-7 animate-spin rounded-full border-[3px] border-indigo-200 border-t-indigo-600" />
                            </div>
                            <div className="text-center">
                                <p className="text-lg font-bold text-slate-900">Reading your job description</p>
                                <p className="mt-1.5 max-w-xs text-sm text-slate-500">Extracting title, skills, requirements, salary, experience and interview questions.</p>
                            </div>
                        </div>
                    )}

                    {/* ── STEP: preview ── */}
                    {step === 'preview' && parsed && (
                        <div className="px-7 py-5">
                            <div className="flex items-center justify-between mb-4">
                                <div>
                                    <p className="text-sm font-black text-slate-900">AI extracted {Object.values(selected).filter(Boolean).length} fields</p>
                                    <p className="text-xs text-slate-400 mt-0.5">Uncheck any field you don't want auto-filled</p>
                                </div>
                                <button onClick={() => {
                                    const allOn = Object.values(selected).every(Boolean);
                                    const newSel = {};
                                    Object.keys(selected).forEach(k => newSel[k] = !allOn);
                                    setSelected(newSel);
                                }} className="text-xs font-bold text-indigo-600 hover:text-indigo-700 transition-colors">
                                    {Object.values(selected).every(Boolean) ? 'Deselect all' : 'Select all'}
                                </button>
                            </div>

                            <div className="space-y-2.5">
                                {Object.entries(FIELD_MAP).map(([key, getter]) => {
                                    const val = getter(parsed);
                                    if (val === null || val === undefined || val === '' || (Array.isArray(val) && val.length === 0)) return null;
                                    const isOn = selected[key];
                                    return (
                                        <div key={key}
                                            role="checkbox"
                                            aria-checked={Boolean(isOn)}
                                            aria-label={FIELD_LABELS[key]}
                                            tabIndex={0}
                                            onClick={() => toggleField(key)}
                                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleField(key); } }}
                                            className={`group flex items-start gap-3 px-4 py-3 rounded-xl border cursor-pointer transition-all select-none ${
                                                isOn ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-100 bg-slate-50/60 opacity-50'
                                            }`}>
                                            {/* Checkbox */}
                                            <div className={`flex-shrink-0 w-5 h-5 rounded-md border-2 flex items-center justify-center mt-0.5 transition-all ${
                                                isOn ? 'border-indigo-500 bg-indigo-500' : 'border-slate-300 bg-white'
                                            }`}>
                                                {isOn && <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="white" strokeWidth="2.5"><polyline points="2 6 5 9 10 3"/></svg>}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <span className="text-[0.72rem] font-bold text-slate-500 uppercase tracking-wide">{FIELD_LABELS[key]}</span>
                                                <div className="mt-0.5"><PreviewValue field={key} value={val} /></div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>

                {/* ── Footer ── */}
                <div className="px-7 py-4 border-t border-slate-100 flex-shrink-0 bg-white flex items-center gap-3">
                    {step === 'input' && (
                        <>
                            <button onClick={onClose}
                                className="flex-1 h-11 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors">
                                Cancel
                            </button>
                            <button onClick={handleParse}
                                disabled={mode === 'paste' ? !jdText.trim() : !file}
                                className="h-11 flex-[2] rounded-xl bg-indigo-600 text-sm font-bold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50">
                                <span className="flex items-center justify-center gap-2">
                                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>
                                    </svg>
                                    Let AI Fill the Form
                                </span>
                            </button>
                        </>
                    )}
                    {step === 'preview' && (
                        <>
                            <button onClick={() => setStep('input')}
                                className="h-11 px-5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors">
                                ← Back
                            </button>
                            <button onClick={handleApply} disabled={selectedCount === 0}
                                className="h-11 flex-1 rounded-xl bg-emerald-600 text-sm font-bold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50">
                                Apply {selectedCount} field{selectedCount !== 1 ? 's' : ''} to Form
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
