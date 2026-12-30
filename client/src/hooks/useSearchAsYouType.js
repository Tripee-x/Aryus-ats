import { useEffect, useRef } from 'react';

export const SEARCH_DELAY_MS = 400;

// Runs `apply` once the typing has paused. `typed` is what the box shows and
// `applied` what the list was last loaded with; nothing runs while they agree,
// so pressing Enter (which applies at once) does not load the list twice.
export default function useSearchAsYouType(typed, applied, apply) {
    const latest = useRef(apply);
    useEffect(() => { latest.current = apply; });

    useEffect(() => {
        if (typed.trim() === applied.trim()) return undefined;
        const timer = setTimeout(() => latest.current(), SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [typed, applied]);
}
