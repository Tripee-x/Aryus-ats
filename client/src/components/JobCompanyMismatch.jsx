const plain = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// After a job description was read into the form: says so when it names another company than
// the one selected. `named` is { name, id }; without an id the user may not post for it.
export default function JobCompanyMismatch({ named, selectedId, selectedName, onUse }) {
    if (!named?.name || (named.id && named.id === selectedId) || plain(named.name) === plain(selectedName)) return null;
    return (
        <div role="alert" className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800 [overflow-wrap:anywhere]">
            <p>
                The job description names <strong>{named.name}</strong>, but this job is set to <strong>{selectedName || 'an internal role'}</strong>.
                {!(named.id && onUse) && ' Please check that this is right.'}
            </p>
            {named.id && onUse && (
                <button type="button" onClick={() => onUse(named.id)} className="mt-1.5 font-bold text-amber-900 underline cursor-pointer">
                    Change to {named.name}
                </button>
            )}
        </div>
    );
}
