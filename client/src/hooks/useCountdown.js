import { useEffect, useState } from 'react';

// The interview room opens to the candidate half an hour before the start.
const JOIN_EARLY_MS = 30 * 60 * 1000;

// Counts down to a time: `text` ("1h 5m 3s", empty once it is reached), `now` when it
// is reached and `soon` once the room is open.
export default function useCountdown(scheduledAt) {
    const [state, setState] = useState({ text: '', now: false, soon: false });
    useEffect(() => {
        if (!scheduledAt) return undefined;
        const tick = () => {
            const left = new Date(scheduledAt) - new Date();
            if (left <= 0) { setState({ text: '', now: true, soon: true }); return; }
            const h = Math.floor(left / 3600000), m = Math.floor((left % 3600000) / 60000), s = Math.floor((left % 60000) / 1000);
            setState({ text: h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`, now: false, soon: left <= JOIN_EARLY_MS });
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [scheduledAt]);
    return state;
}
