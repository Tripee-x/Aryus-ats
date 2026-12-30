import { MAX_UPLOAD_BYTES } from './uploadLimits';

// Longest answer the video round allows.
export const MAX_ANSWER_SECONDS = 60;

// 320 + 48 kbit/s for 60 s is about 2.8 MB, two thirds of the 4 MB upload limit.
// The rest absorbs encoder overshoot. Browsers treat these numbers as targets, so
// the byte checks below are what really keeps an answer under the limit.
export const ANSWER_VIDEO_BITS_PER_SECOND = 320_000;
export const ANSWER_AUDIO_BITS_PER_SECOND = 48_000;

// The upload also carries the interview id and the question text.
export const MAX_ANSWER_BYTES = MAX_UPLOAD_BYTES - 32 * 1024;

// The API records anything smaller than this as silence.
const MIN_ANSWER_BYTES = 1024;

// A small picture is all the bitrate above can carry well.
export const ANSWER_MEDIA_CONSTRAINTS = {
    video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } },
    audio: true,
};

const MIME_TYPES = {
    video: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'],
    audio: ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'],
};

export function recorderOptions(kind) {
    const mimeType = MIME_TYPES[kind].find((type) => MediaRecorder.isTypeSupported(type));
    return {
        ...(mimeType && { mimeType }),
        audioBitsPerSecond: ANSWER_AUDIO_BITS_PER_SECOND,
        ...(kind === 'video' && { videoBitsPerSecond: ANSWER_VIDEO_BITS_PER_SECOND }),
    };
}

export const recordingFileName = (base, mimeType) => `${base}.${/mp4/.test(mimeType) ? 'mp4' : 'webm'}`;

// Records one answer twice: picture with sound, and sound alone. The API needs only
// the speech, so when a browser ignores the bitrate and the picture outgrows the
// upload limit, the whole answer still goes out as sound instead of being cut short.
//
// `finished` resolves once with { blob, kind, bytes, seconds, limitReached }; blob is
// null when nothing usable was captured. After cancel() it never resolves.
export function createAnswerRecorder(stream, { maxBytes = MAX_ANSWER_BYTES, onVideoDropped } = {}) {
    const live = (kind) => stream.getTracks().filter((track) => track.kind === kind && track.readyState === 'live');
    const audioTracks = live('audio');
    const videoTracks = live('video');
    if (!audioTracks.length && !videoTracks.length) throw new Error('No working camera or microphone.');

    let startedAt = 0;
    let limitReached = false;
    let videoDropped = false;
    let cancelled = false;
    let resolveFinished;
    const finished = new Promise((resolve) => { resolveFinished = resolve; });

    const open = (kind, tracks) => ({
        kind,
        recorder: new MediaRecorder(new MediaStream(tracks), recorderOptions(kind)),
        chunks: [],
        bytes: 0,
        largestChunk: 0,
        stopped: false,
    });

    const sound = audioTracks.length ? open('audio', audioTracks) : null;
    const picture = videoTracks.length ? open('video', [...videoTracks, ...audioTracks]) : null;
    const parts = [sound, picture].filter(Boolean);
    const lastResort = sound || picture;

    const stopPart = (part) => { if (part.recorder.state !== 'inactive') part.recorder.stop(); };
    const stop = () => parts.forEach(stopPart);

    const dropVideo = () => {
        videoDropped = true;
        picture.chunks = [];
        stopPart(picture);
        onVideoDropped?.();
    };

    const finish = () => {
        const seconds = Math.min(MAX_ANSWER_SECONDS, Math.round((Date.now() - startedAt) / 1000));
        const usable = (part) => part && part.bytes >= MIN_ANSWER_BYTES && part.bytes <= maxBytes;
        const chosen = [videoDropped ? null : picture, sound].find(usable);
        // Without the codecs: the comma in "avc1,mp4a" makes the server lose the type and store MP4 as webm.
        const type = chosen && (chosen.recorder.mimeType || `${chosen.kind}/webm`).split(';')[0];
        resolveFinished({
            blob: chosen ? new Blob(chosen.chunks, { type }) : null,
            kind: chosen?.kind || null,
            bytes: chosen?.bytes || 0,
            seconds,
            limitReached,
        });
    };

    parts.forEach((part) => {
        part.recorder.ondataavailable = ({ data }) => {
            if (cancelled || !data?.size || (part === picture && videoDropped)) return;
            part.chunks.push(data);
            part.bytes += data.size;
            part.largestChunk = Math.max(part.largestChunk, data.size);
            if (part === picture && sound) {
                if (part.bytes > maxBytes) dropVideo();
            } else if (part === lastResort && part.bytes + 2 * part.largestChunk > maxBytes) {
                // Nothing smaller to fall back to: stop while what we have still fits.
                if (part.recorder.state !== 'inactive') limitReached = true;
                stop();
            }
        };
        part.recorder.onstop = () => {
            part.stopped = true;
            if (!cancelled && parts.every((item) => item.stopped)) finish();
        };
    });

    return {
        finished,
        start() {
            startedAt = Date.now();
            // One-second pieces, so the size is known while recording.
            parts.forEach((part) => part.recorder.start(1000));
        },
        stop,
        cancel() {
            cancelled = true;
            stop();
        },
    };
}
