import { useEffect, useMemo, useRef, useState } from 'react';

export default function JobSearchSelect({
    jobs,
    value,
    onChange,
    placeholder = 'Search and select a job...',
    allowAll = false,
    allLabel = 'All Jobs',
    compact = false
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const wrapperRef = useRef(null);
    const selectedJob = jobs.find((job) => job.id === value);

    useEffect(() => {
        const handleOutsideClick = (event) => {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener('mousedown', handleOutsideClick);
        return () => document.removeEventListener('mousedown', handleOutsideClick);
    }, []);

    const filteredJobs = useMemo(() => {
        const term = query.trim().toLowerCase();
        if (!term || (allowAll && term === allLabel.toLowerCase())) return jobs;
        return jobs.filter((job) => (
            `${job.title || ''} ${job.department || ''} ${job.location || ''} ${job.id || ''}`
                .toLowerCase()
                .includes(term)
        ));
    }, [allowAll, allLabel, jobs, query]);

    const choose = (jobId, label) => {
        onChange(jobId);
        setQuery(label);
        setOpen(false);
    };

    const inputSize = compact ? 'h-9 text-sm' : 'h-10 text-sm';
    const displayValue = open ? query : (selectedJob?.title || (allowAll && !value ? allLabel : query));
    const menuPosition = compact ? 'right-0 min-w-[300px]' : 'left-0 right-0';

    return (
        <div ref={wrapperRef} className="relative w-full min-w-0">
            <input
                type="text"
                value={displayValue}
                onChange={(event) => {
                    const next = event.target.value;
                    setQuery(next);
                    setOpen(true);
                    if (!next && !allowAll) onChange('');
                }}
                onFocus={() => {
                    setQuery('');
                    setOpen(true);
                }}
                placeholder={placeholder}
                className={`w-full ${inputSize} truncate rounded-xl border border-slate-200 bg-white pl-10 pr-9 font-medium text-slate-700 outline-none transition-all placeholder:font-normal placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100`}
            />
            <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>
            <svg className={`absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none transition-transform ${open ? 'rotate-180' : ''}`} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><polyline points="6 9 12 15 18 9" /></svg>
            {open && (
                <div className={`absolute z-[80] ${menuPosition} top-[calc(100%+6px)] max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-[0_18px_40px_rgba(15,23,42,0.16)]`}>
                    {allowAll && (
                        <button
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => choose('', allLabel)}
                            className={`w-full rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${!value ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-indigo-50 hover:text-indigo-700'}`}
                        >
                            {allLabel}
                        </button>
                    )}
                    {filteredJobs.length === 0 ? (
                        <div className="px-3 py-3 text-sm text-slate-400">No matching jobs found.</div>
                    ) : filteredJobs.map((job) => (
                        <button
                            type="button"
                            key={job.id}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => choose(job.id, job.title)}
                            className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors ${value === job.id ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700 hover:bg-slate-50'}`}
                        >
                            <div className="min-w-0">
                                <div className="truncate text-sm font-semibold">{job.title}</div>
                                <div className="truncate text-[0.7rem] text-slate-400">
                                    {[job.department, job.location].filter(Boolean).join(' | ') || `#${job.id.slice(-6).toUpperCase()}`}
                                </div>
                            </div>
                            {job.status && (
                                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.65rem] font-bold capitalize ${job.status === 'published' ? 'bg-emerald-50 text-emerald-600' : job.status === 'closed' ? 'bg-slate-100 text-slate-500' : 'bg-amber-50 text-amber-600'}`}>
                                    {job.status}
                                </span>
                            )}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
