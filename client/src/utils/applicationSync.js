import { useEffect, useRef } from 'react';

// The one place that says "an application changed", so a decision made on My Reviews and one made on
// the application page show up on the other at once. Whoever changes an application calls
// publishApplicationChange(id, reason); every open screen that shows applications subscribes and
// re-reads.
//
//  - same tab: a window event, so My Reviews and the application page both hear it;
//  - other tabs or windows of this browser: a BroadcastChannel (the author's own tab ignores its own
//  message, which would otherwise arrive twice);
//  - another person's change: nothing pushes it to this browser, so a screen also re-reads when it
//  regains focus.

const CHANNEL_NAME = 'ats-application-sync';
const EVENT_NAME = 'ats:application-changed';
const TAB_ID = `tab-${Math.random().toString(36).slice(2)}`;

const openChannel = () => {
    try { return typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null; } catch { return null; }
};

export function publishApplicationChange(applicationId, reason = 'changed') {
    const detail = { applicationId: applicationId == null ? null : String(applicationId), reason, origin: TAB_ID };
    try { window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail })); } catch { /* no window: nothing to tell */ }
    const channel = openChannel();
    if (channel) {
        try { channel.postMessage(detail); } catch { /* a closed channel is not an error */ }
        channel.close();
    }
}

export function subscribeApplicationChanges(handler) {
    const onWindow = (event) => handler(event.detail);
    window.addEventListener(EVENT_NAME, onWindow);
    const channel = openChannel();
    if (channel) {
        channel.onmessage = (event) => {
            if (event.data && event.data.origin === TAB_ID) return;
            handler(event.data);
        };
    }
    return () => {
        window.removeEventListener(EVENT_NAME, onWindow);
        if (channel) { channel.onmessage = null; channel.close(); }
    };
}

/**
 * Re-read when an application changes anywhere, and when this tab comes back into view.
 * `handler({ applicationId, reason })` runs for every change; `applicationId` is null for "everything".
 * `applicationId` (option) narrows it to one application (a null change still counts: it means "all").
 */
export function useApplicationChanges(handler, { applicationId = null } = {}) {
    const latest = useRef(handler);
    useEffect(() => { latest.current = handler; });
    useEffect(() => {
        const wanted = applicationId == null ? null : String(applicationId);
        const call = (detail) => latest.current(detail);
        const off = subscribeApplicationChanges((detail) => {
            if (wanted !== null && detail && detail.applicationId !== null && detail.applicationId !== wanted) return;
            call(detail);
        });
        const onVisible = () => { if (document.visibilityState === 'visible') call({ applicationId: wanted, reason: 'focus' }); };
        window.addEventListener('focus', onVisible);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            off();
            window.removeEventListener('focus', onVisible);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [applicationId]);
}
