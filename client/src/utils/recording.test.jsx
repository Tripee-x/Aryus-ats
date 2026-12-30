import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';

const camera = vi.fn();
const display = vi.fn();
let recording;
let demo;

beforeEach(async () => {
    vi.restoreAllMocks();
    vi.resetModules();
    camera.mockReset().mockResolvedValue('camera stream');
    display.mockReset().mockResolvedValue('screen stream');
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: camera, getDisplayMedia: display } });
    recording = await import('./recording');
    demo = await import('../hooks/useDemoConfig');
});

describe('camera, microphone and screen', () => {
    it('are never asked for in the demo', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ data: { demoMode: true } });
        await expect(recording.openMedia({ video: true })).rejects.toMatchObject({ name: 'RecordingOffError', demo: true });
        await expect(recording.openScreen({ video: true })).rejects.toMatchObject({ name: 'RecordingOffError' });
        expect(camera).not.toHaveBeenCalled();
        expect(display).not.toHaveBeenCalled();
    });

    it('open as before outside the demo', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ data: { demoMode: false } });
        await expect(recording.openMedia({ video: true })).resolves.toBe('camera stream');
        await expect(recording.openScreen({ video: true })).resolves.toBe('screen stream');
        expect(camera).toHaveBeenCalledWith({ video: true });
    });

    it('stay off while the server does not say, and the next try asks it again', async () => {
        const get = vi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { demoMode: false } });
        await expect(recording.openMedia({ video: true })).rejects.toMatchObject({ name: 'RecordingOffError', demo: false });
        expect(camera).not.toHaveBeenCalled();
        await expect(recording.openMedia({ video: true })).resolves.toBe('camera stream');
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('tells an open page when a later answer says this is the demo', async () => {
        vi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { demoMode: true } });
        const Page = () => { const c = demo.default(); return <p>{c.loaded ? (c.recordingOff ? 'off' : 'on') : 'waiting'}</p>; };
        render(<Page />);
        await waitFor(() => expect(screen.getByText('on')).toBeTruthy());
        await recording.openMedia({ video: true }).catch(() => {});
        await waitFor(() => expect(screen.getByText('off')).toBeTruthy());
    });

    it('are opened from no other file', () => {
        const src = join(import.meta.dirname, '..');
        const callers = readdirSync(src, { recursive: true })
            .filter((file) => /\.jsx?$/.test(file) && !/\.test\./.test(file))
            .filter((file) => /(getUserMedia|getDisplayMedia)\s*\(/.test(readFileSync(join(src, file), 'utf8')));
        expect(callers).toEqual([join('utils', 'recording.js')]);
    });
});
