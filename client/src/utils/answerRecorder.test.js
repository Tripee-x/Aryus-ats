import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANSWER_AUDIO_BITS_PER_SECOND, ANSWER_VIDEO_BITS_PER_SECOND, MAX_ANSWER_BYTES, MAX_ANSWER_SECONDS,
    createAnswerRecorder, recorderOptions, recordingFileName,
} from './answerRecorder';

let recorders;
class FakeRecorder {
    static supported = (type) => type.includes('webm');
    static isTypeSupported(type) { return FakeRecorder.supported(type); }
    constructor(stream, options) {
        Object.assign(this, { stream, options, mimeType: options.mimeType, state: 'inactive' });
        this.kind = stream.tracks.some((t) => t.kind === 'video') ? 'video' : 'audio';
        recorders[this.kind] = this;
    }
    start(slice) { this.slice = slice; this.state = 'recording'; }
    emit(size) { this.ondataavailable({ data: new Blob([new Uint8Array(size)]) }); }
    stop() { this.state = 'inactive'; queueMicrotask(() => { if (this.last) this.emit(this.last); this.onstop(); }); }
}
class FakeStream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
}
const track = (kind) => ({ kind, readyState: 'live' });
const stream = (...kinds) => new FakeStream(kinds.map(track));

beforeEach(() => {
    recorders = {};
    FakeRecorder.supported = (type) => type.includes('webm');
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
});
afterEach(() => vi.unstubAllGlobals());

describe('answer recorder', () => {
    it('asks for a bitrate that fits the longest answer with a third to spare', () => {
        const bytes = ((ANSWER_VIDEO_BITS_PER_SECOND + ANSWER_AUDIO_BITS_PER_SECOND) / 8) * MAX_ANSWER_SECONDS;
        expect(bytes).toBeLessThan(MAX_ANSWER_BYTES * 0.67);
        expect(recorderOptions('video')).toMatchObject({ videoBitsPerSecond: ANSWER_VIDEO_BITS_PER_SECOND, audioBitsPerSecond: ANSWER_AUDIO_BITS_PER_SECOND });
        expect(recorderOptions('audio')).not.toHaveProperty('videoBitsPerSecond');
    });

    it('sends the video when it fits', async () => {
        const answer = createAnswerRecorder(stream('video', 'audio'), { maxBytes: 10_000 });
        answer.start();
        recorders.video.emit(4000);
        recorders.audio.emit(1500);
        recorders.video.last = 4000;
        answer.stop();
        expect(await answer.finished).toMatchObject({ kind: 'video', bytes: 8000, limitReached: false });
    });

    it('keeps the whole answer as sound when the browser ignores the bitrate', async () => {
        const onVideoDropped = vi.fn();
        const answer = createAnswerRecorder(stream('video', 'audio'), { maxBytes: 10_000, onVideoDropped });
        answer.start();
        for (let i = 0; i < 4; i++) { recorders.video.emit(3000); recorders.audio.emit(500); }
        expect(onVideoDropped).toHaveBeenCalledTimes(1);
        expect(recorders.video.state).toBe('inactive');
        expect(recorders.audio.state).toBe('recording');
        recorders.audio.emit(500);
        answer.stop();
        const result = await answer.finished;
        expect(result).toMatchObject({ kind: 'audio', bytes: 2500, limitReached: false });
        expect(result.blob.type).toMatch(/^audio\/webm/);
    });

    it('falls back to sound when only the last piece goes over the limit', async () => {
        const answer = createAnswerRecorder(stream('video', 'audio'), { maxBytes: 10_000 });
        answer.start();
        recorders.video.emit(9000);
        recorders.audio.emit(2000);
        recorders.video.last = 1500;
        answer.stop();
        expect(await answer.finished).toMatchObject({ kind: 'audio', bytes: 2000 });
    });

    it('stops before the limit when there is nothing smaller to send', async () => {
        const answer = createAnswerRecorder(stream('audio'), { maxBytes: 10_000 });
        answer.start();
        recorders.audio.last = 2000;
        for (let i = 0; i < 4 && recorders.audio.state === 'recording'; i++) recorders.audio.emit(2000);
        const result = await answer.finished;
        expect(result.limitReached).toBe(true);
        expect(result.bytes).toBeLessThanOrEqual(10_000);
        expect(result.blob.size).toBe(result.bytes);
    });

    it('reports an empty recording instead of a file', async () => {
        const answer = createAnswerRecorder(stream('video', 'audio'));
        answer.start();
        answer.stop();
        expect(await answer.finished).toMatchObject({ blob: null, kind: null });
        expect(() => createAnswerRecorder(stream())).toThrow(/camera or microphone/);
    });

    it('never finishes after cancel', async () => {
        const answer = createAnswerRecorder(stream('video', 'audio'));
        const done = vi.fn();
        answer.finished.then(done);
        answer.start();
        recorders.video.emit(5000);
        answer.cancel();
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(done).not.toHaveBeenCalled();
    });

    it('labels the file with the bare type, which the server needs to keep mp4 as mp4', async () => {
        const answer = createAnswerRecorder(stream('video', 'audio'));
        recorders.video.mimeType = 'video/mp4;codecs=avc1.42E01E,mp4a.40.2';
        answer.start();
        recorders.video.emit(5000);
        answer.stop();
        expect((await answer.finished).blob.type).toBe('video/mp4');
    });

    it('uses mp4 with its own extension where webm is missing', () => {
        FakeRecorder.supported = (type) => type.includes('mp4');
        expect(recorderOptions('video').mimeType).toBe('video/mp4');
        expect(recordingFileName('round_1', 'video/mp4')).toBe('round_1.mp4');
        expect(recordingFileName('round_1', 'audio/webm;codecs=opus')).toBe('round_1.webm');
    });
});
