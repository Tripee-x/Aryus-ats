import { useEffect, useRef } from 'react';
import axios from 'axios';
import { API_BASE } from '../api/apiBase';
import { openMedia } from './recording';


/**
 * Proctoring snapshots hook.
 *
 * Snapshot triggers (in order of priority):
 *   1. interview_start   — once, ~1.8 s after `active` becomes true
 *   2. question_N        — immediately when `questionIndex` changes
 *   3. question_N_delay  — every 30 s while the candidate remains on question N
 *
 * If `stream` is provided (e.g. the already-running MediaStream in the video round)
 * the hook reuses that stream and does not open the camera itself.
 * In the demo the camera stays off (utils/recording.js), so nothing is captured or sent.
 */
export function useProctoringSnapshots({
    active,
    interviewId,
    round,
    token,
    toast,
    questionIndex = null,   // increment on each new question
    stream        = null,   // optional existing MediaStream (avoids opening the camera twice)
}) {
    const videoRef        = useRef(null);
    const streamReadyRef  = useRef(false);
    const ownStreamRef    = useRef(null);   // stream we opened ourselves (so we can close it)
    const warnedRef       = useRef(false);
    const delayTimerRef   = useRef(null);

    // Stable reference to latest call-site props — lets async callbacks avoid stale closures
    const optsRef = useRef({ interviewId, round, token });
    useEffect(() => { optsRef.current = { interviewId, round, token }; });

    // ── Core capture (always reads latest refs) ──────────────────────────────────
    const captureRef = useRef(null);
    useEffect(() => { captureRef.current = (reason) => {
        const video = videoRef.current;
        if (!video || !streamReadyRef.current) return;
        if (video.readyState < 2) return; // HAVE_CURRENT_DATA not yet available

        const canvas = document.createElement('canvas');
        canvas.width  = 320;
        canvas.height = 240;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = canvas.toDataURL('image/jpeg', 0.55);

        const { interviewId: id, round: r, token: tk } = optsRef.current;
        axios.post(
            `${API_BASE}/proctoring/snapshot`,
            { interviewId: id, round: r, imageData, reason, capturedAt: new Date().toISOString() },
            { headers: { Authorization: `Bearer ${tk}` } }
        ).catch(err => console.error('Proctoring snapshot failed:', err));
    }; });

    // ── Camera stream setup ──────────────────────────────────────────────────────
    useEffect(() => {
        if (!active || !interviewId) return;

        if (stream) {
            // Reuse caller-supplied stream — just point our video element at it
            const video = document.createElement('video');
            video.muted      = true;
            video.playsInline = true;
            video.srcObject   = stream;
            videoRef.current  = video;
            video.play()
                .then(() => { streamReadyRef.current = true; })
                .catch(() => { streamReadyRef.current = true; }); // still usable even without play()

            return () => {
                streamReadyRef.current = false;
                video.srcObject = null;
                videoRef.current = null;
            };
        }

        // Open our own stream
        let cancelled = false;
        const video = document.createElement('video');
        video.muted      = true;
        video.playsInline = true;
        videoRef.current = video;

        openMedia({ video: true, audio: false })
            .then(async (s) => {
                if (cancelled) { s.getTracks().forEach(t => t.stop()); return; }
                ownStreamRef.current  = s;
                video.srcObject       = s;
                await video.play();
                streamReadyRef.current = true;
            })
            .catch((err) => {
                if (!cancelled && !err.demo && !warnedRef.current) {
                    warnedRef.current = true;
                    toast?.('Camera access is required for proctoring. Please allow camera access.', 'warn');
                }
            });

        return () => {
            cancelled = true;
            streamReadyRef.current = false;
            if (delayTimerRef.current) { clearInterval(delayTimerRef.current); delayTimerRef.current = null; }
            if (ownStreamRef.current) {
                ownStreamRef.current.getTracks().forEach(t => t.stop());
                ownStreamRef.current = null;
            }
            if (video.srcObject) { video.srcObject = null; }
            videoRef.current = null;
        };
    }, [active, interviewId, stream]); // eslint-disable-line

    // ── Interview-start snapshot ─────────────────────────────────────────────────
    useEffect(() => {
        if (!active || !interviewId) return;
        // Short delay so the camera stream has time to warm up
        const t = setTimeout(() => captureRef.current('interview_start'), 1800);
        return () => clearTimeout(t);
    }, [active, interviewId]);

    // ── Per-question snapshot + 30-second delay snapshots ───────────────────────
    useEffect(() => {
        if (!active || questionIndex === null || questionIndex === undefined) return;

        // Immediate snapshot for this question
        captureRef.current(`question_${questionIndex}`);

        // Clear timer from previous question
        if (delayTimerRef.current) { clearInterval(delayTimerRef.current); delayTimerRef.current = null; }

        // Fire every 30 s while candidate is still on this question
        delayTimerRef.current = setInterval(
            () => captureRef.current(`question_${questionIndex}_delay`),
            30_000
        );

        return () => {
            if (delayTimerRef.current) { clearInterval(delayTimerRef.current); delayTimerRef.current = null; }
        };
    }, [active, questionIndex]);
}
