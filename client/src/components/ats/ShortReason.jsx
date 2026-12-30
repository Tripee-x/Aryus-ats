import { useState } from 'react';
// First sentence, at most 140 characters; the rest behind a toggle.
export default function ShortReason({ text, className = '' }) {
    const [open, setOpen] = useState(false);
    const full = String(text || '').trim();
    if (!full) return null;
    const first = (full.match(/^.*?[.!?](\s|$)/) || [full])[0].trim();
    const short = first.length > 140 ? `${first.slice(0, 137)}…` : first;
    const more = full.length > short.length;
    return (
        <span className={className}>
            {open ? full : short}
            {more && <button type="button" className="ml-1 underline text-xs" onClick={() => setOpen(!open)}>{open ? 'less' : 'details'}</button>}
        </span>
    );
}
