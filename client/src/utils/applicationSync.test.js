import { describe, it, expect, vi, afterEach } from 'vitest';
import { publishApplicationChange, subscribeApplicationChanges } from './applicationSync';

// A decision made on My Reviews and one made on the application page must show up on the other at
// once. This module is the one place that says "an application changed"; both screens listen to it.
describe('applicationSync', () => {
    const unsubs = [];
    afterEach(() => { while (unsubs.length) unsubs.pop()(); vi.restoreAllMocks(); });
    const listen = (handler) => { const off = subscribeApplicationChanges(handler); unsubs.push(off); return off; };

    it('tells every listener in the same tab which application changed and why', () => {
        const a = vi.fn(); const b = vi.fn();
        listen(a); listen(b);
        publishApplicationChange(42, 'shortlisted');
        expect(a).toHaveBeenCalledTimes(1);
        expect(a).toHaveBeenCalledWith(expect.objectContaining({ applicationId: '42', reason: 'shortlisted' }));
        expect(b).toHaveBeenCalledTimes(1);
    });

    it('stops telling a listener once it has unsubscribed', () => {
        const a = vi.fn();
        const off = listen(a);
        off();
        publishApplicationChange('7', 'hold');
        expect(a).not.toHaveBeenCalled();
    });

    it('a change with no id is still announced (a listener refreshes everything)', () => {
        const a = vi.fn();
        listen(a);
        publishApplicationChange(null, 'bulk');
        expect(a).toHaveBeenCalledWith(expect.objectContaining({ applicationId: null, reason: 'bulk' }));
    });

    it('hears a change another tab publishes through the BroadcastChannel, once', () => {
        const channels = [];
        class FakeChannel {
            constructor(name) { this.name = name; channels.push(this); }
            postMessage(data) { channels.filter((c) => c !== this && c.name === this.name).forEach((c) => c.onmessage && c.onmessage({ data })); }
            close() { channels.splice(channels.indexOf(this), 1); }
        }
        vi.stubGlobal('BroadcastChannel', FakeChannel);
        const a = vi.fn();
        listen(a);
        // another tab's publisher is a different channel object whose message carries a different origin
        const otherTab = new FakeChannel('ats-application-sync');
        otherTab.postMessage({ applicationId: '9', reason: 'rejected', origin: 'some-other-tab' });
        expect(a).toHaveBeenCalledTimes(1);
        expect(a).toHaveBeenCalledWith(expect.objectContaining({ applicationId: '9', reason: 'rejected' }));
        // this tab's own publish reaches the listener through the window event only, never twice
        a.mockClear();
        publishApplicationChange('9', 'again');
        expect(a).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});
