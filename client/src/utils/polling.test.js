import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPolling } from './polling';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('startPolling', () => {
    it('never has two requests open, even when each takes ten times the interval', async () => {
        let open = 0;
        let most = 0;
        const tick = vi.fn(() => new Promise((resolve) => {
            open += 1;
            most = Math.max(most, open);
            setTimeout(() => { open -= 1; resolve(); }, 20_000);
        }));
        const stop = startPolling(tick, 2000, { now: true });
        await vi.advanceTimersByTimeAsync(66_000);
        expect(most).toBe(1);
        expect(tick).toHaveBeenCalledTimes(4); // at 0, 22, 44 and 66 seconds
        stop();
    });

    it('waits longer after each failure and returns to the normal pace after an answer', async () => {
        const at = [];
        const start = Date.now();
        const results = [false, new Error('offline'), true, true];
        const stop = startPolling(async () => {
            at.push((Date.now() - start) / 1000);
            const result = results.shift() ?? true;
            if (result instanceof Error) throw result;
            return result;
        }, 2000);
        await vi.advanceTimersByTimeAsync(18_000);
        expect(at).toEqual([2, 6, 14, 16, 18]);
        stop();
    });

    it('waits at most a minute', async () => {
        const tick = vi.fn(async () => false);
        const stop = startPolling(tick, 2000);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        const calls = tick.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(calls + 1);
        stop();
    });

    it('asks nothing more once stopped, also when an answer was still on its way', async () => {
        const tick = vi.fn(() => new Promise((resolve) => { setTimeout(resolve, 5000); }));
        const stop = startPolling(tick, 2000, { now: true });
        await vi.advanceTimersByTimeAsync(1000);
        stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(tick).toHaveBeenCalledTimes(1);
    });
});
