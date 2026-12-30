import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { useParams, useNavigate } from 'react-router-dom';
import { useToast } from '../hooks/useToast';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleXmark, faTriangleExclamation, faArrowRightFromBracket, faPlay, faBriefcase, faUser, faCode, faCamera } from '@fortawesome/free-solid-svg-icons';
import { handoffInterviewMediaStream } from '../utils/interviewMediaStream';
import { ANSWER_MEDIA_CONSTRAINTS, recorderOptions, recordingFileName } from '../utils/answerRecorder';
import LoadError from '../components/common/LoadError';
import { openMedia } from '../utils/recording';
import { useRecordingOff } from '../hooks/useDemoConfig';
import { API_BASE } from '../api/apiBase';


const StatusPill = ({ status }) => {
    if (status === 'ok') return (
        <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-semibold text-[#0F766E] bg-[#EAF7F6] border border-[#99E6DC] px-2.5 py-0.5 rounded-full tracking-wide">
            <span className="w-1.5 h-1.5 rounded-full bg-[#14B8A6] animate-pulse" />ACTIVE
        </span>
    );
    if (status === 'error') return (
        <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-semibold text-red-600 bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full tracking-wide">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500" />UNAVAILABLE
        </span>
    );
    return (
        <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full tracking-wide">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />REQUESTING
        </span>
    );
};

function InterviewLandingPage() {
    const { accessKey } = useParams();
    const navigate = useNavigate();
    const { toast } = useToast();

    const recordingOff = useRecordingOff();
    const [pageState, setPageState] = useState('loading');
    const [errorMsg, setErrorMsg] = useState('');
    const [interviewData, setInterviewData] = useState(null);
    const [starting, setStarting] = useState(false);
    const [showStartConfirm, setShowStartConfirm] = useState(false);

    // Device check state
    const [camStatus, setCamStatus]     = useState('pending'); // pending | ok | error
    const [micStatus, setMicStatus]     = useState('pending');
    const [micLevel,  setMicLevel]      = useState(0);         // 0–100 live audio level
    const [micPassed, setMicPassed]     = useState(false);     // true once level threshold hit
    const [whisperStatus, setWhisperStatus] = useState('idle'); // idle | recording | analyzing | success | fail
    const [whisperFeedback, setWhisperFeedback] = useState('');
    const videoRef        = useRef(null);
    const streamRef       = useRef(null);
    const audioCtxRef     = useRef(null);
    const animFrameRef    = useRef(null);
    const mediaRecorderRef = useRef(null);
    const micTimerRef      = useRef(null);
    const chunksRef        = useRef([]);
    const checkRef         = useRef(0); // changes whenever a device check starts or is left

    const stopDeviceStream = () => {
        checkRef.current += 1;
        clearTimeout(micTimerRef.current);
        if (mediaRecorderRef.current) {
            mediaRecorderRef.current.onstop = null; // a left check is not sent for analysis
            if (mediaRecorderRef.current.state === 'recording') mediaRecorderRef.current.stop();
            mediaRecorderRef.current = null;
        }
        if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
        if (audioCtxRef.current) { audioCtxRef.current.close().catch(() => {}); audioCtxRef.current = null; }
        if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }
    };

    useEffect(() => () => stopDeviceStream(), []);

    // The preview element exists only once the camera is ready.
    useEffect(() => {
        if (camStatus === 'ok' && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(() => {});
        }
    }, [camStatus, pageState]);

    const startDeviceCheck = async () => {
        stopDeviceStream();
        const check = checkRef.current;
        setShowStartConfirm(false);
        setPageState('device_check');
        setCamStatus('pending'); setMicStatus('pending'); setMicLevel(0); setMicPassed(false);
        setWhisperStatus('idle'); setWhisperFeedback('');

        let stream;
        // Try camera + mic together first
        try {
            stream = await openMedia(ANSWER_MEDIA_CONSTRAINTS);
        } catch {
            // Camera may be blocked — fall back to mic only
            try { stream = await openMedia({ audio: true }); }
            catch {
                if (checkRef.current === check) { setMicStatus('error'); setCamStatus('error'); }
                return;
            }
        }
        if (checkRef.current !== check) { // left while the browser was asking
            stream.getTracks().forEach(track => track.stop());
            return;
        }
        streamRef.current = stream;

        // Camera
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
            setCamStatus('ok');
        } else {
            setCamStatus('error');
        }

        // Mic via Web Audio API
        const audioTrack = stream.getAudioTracks()[0];
        if (audioTrack) {
            setMicStatus('ok');
            try {
                const ctx = new AudioContext();
                audioCtxRef.current = ctx;
                const source = ctx.createMediaStreamSource(stream);
                const analyser = ctx.createAnalyser();
                analyser.fftSize = 512;
                source.connect(analyser);
                const tick = () => {
                    const data = new Uint8Array(analyser.frequencyBinCount);
                    analyser.getByteFrequencyData(data);
                    const avg = data.reduce((a, b) => a + b, 0) / data.length;
                    const level = Math.min(100, Math.round(avg * 2.5));
                    setMicLevel(level);
                    if (level > 8) setMicPassed(true);
                    animFrameRef.current = requestAnimationFrame(tick);
                };
                tick();
            } catch { /* AudioContext not supported — mic still marked ok */ }
        } else {
            setMicStatus('error');
        }
    };

    const startWhisperCheck = () => {
        if (!streamRef.current) return;
        setWhisperStatus('recording');
        setWhisperFeedback('');
        chunksRef.current = [];

        const audioTracks = streamRef.current.getAudioTracks();
        if (!audioTracks.length) {
            setWhisperStatus('fail');
            setWhisperFeedback('No microphone detected.');
            return;
        }

        const audioStream = new MediaStream(audioTracks);
        const recorder = new MediaRecorder(audioStream, recorderOptions('audio'));

        recorder.ondataavailable = (e) => { if (e.data?.size > 0) chunksRef.current.push(e.data); };

        recorder.onstop = async () => {
            setWhisperStatus('analyzing');
            if (!chunksRef.current.length) {
                setWhisperStatus('fail');
                setWhisperFeedback('No audio captured. Please try again.');
                return;
            }
            const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
            const formData = new FormData();
            formData.append('audio', blob, recordingFileName('mic_check', blob.type));
            try {
                const tk = localStorage.getItem('token');
                const res = await axios.post(`${API_BASE}/video/check-mic`, formData, {
                    headers: { Authorization: `Bearer ${tk}` }
                });
                if (res.data.success) {
                    setWhisperStatus('success');
                    setWhisperFeedback('');
                    setMicPassed(true);
                } else {
                    setWhisperStatus('fail');
                    setWhisperFeedback(res.data.message || 'Microphone check failed. Please try again.');
                }
            } catch (err) {
                setWhisperStatus('fail');
                setWhisperFeedback(err.response?.data?.error || 'Verification failed. Please check your connection and try again.');
            }
        };

        mediaRecorderRef.current = recorder;
        recorder.start();
        // 6 seconds gives enough audio for Whisper to reliably detect speech
        micTimerRef.current = setTimeout(() => {
            if (recorder.state === 'recording') recorder.stop();
        }, 6000);
    };

    const token = localStorage.getItem('token');
    const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
    const redirectPath = `/interview/take/${accessKey}`;

    const addAutostartToInterviewRoute = (route) => {
        if (!route || route.startsWith('/candidate/interview-invite') || route.startsWith('/report')) {
            return route;
        }
        const separator = route.includes('?') ? '&' : '?';
        return `${route}${separator}autostart=1`;
    };

    const requestInterviewFullscreen = async () => {
        const fullscreenSupported = document.documentElement.requestFullscreen ||
            document.documentElement.webkitRequestFullscreen ||
            document.documentElement.mozRequestFullScreen ||
            document.documentElement.msRequestFullscreen;

        if (!fullscreenSupported || document.fullscreenElement) {
            return true;
        }

        const elem = document.documentElement;
        const requestFS = elem.requestFullscreen ||
            elem.webkitRequestFullscreen ||
            elem.mozRequestFullScreen ||
            elem.msRequestFullscreen;

        if (!requestFS) {
            return true;
        }

        try {
            await requestFS.call(elem);
            return true;
        } catch (err) {
            console.error('Failed to enter fullscreen', err);
            return false;
        }
    };

    const verifyAccess = useCallback(async () => {
        try {
            const res = await axios.post(`${API_BASE}/candidate/verify-access`, { accessKey }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = res.data;
            setInterviewData(data);
            localStorage.removeItem('assignmentContext');
            setPageState('ready');
        } catch (err) {
            const code = err.response?.data?.error;
            if (code === 'not_intended') {
                setPageState('wrong_user');
            } else if (code === 'unauthenticated') {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                navigate(`/login?redirect=${encodeURIComponent(redirectPath)}`, { replace: true });
            } else if (!err.response || err.response.status >= 500) {
                setErrorMsg(err.response?.data?.error || 'The interview could not be loaded. Please check your connection.');
                setPageState('unavailable');
            } else {
                setErrorMsg(err.response?.data?.error || 'Invalid or expired link.');
                setPageState('error');
            }
        }
    }, [accessKey, navigate, redirectPath, token]);

    useEffect(() => {
        if (!token) {
            navigate(`/login?redirect=${encodeURIComponent(redirectPath)}`, { replace: true });
            return;
        }
        // eslint-disable-next-line react-hooks/set-state-in-effect
        verifyAccess();
    }, [navigate, redirectPath, token, verifyAccess]);

    const handleStart = async (e) => {
        e.preventDefault();
        if (!interviewData?.applicationId) {
            toast('This interview invite is missing application details. Please contact the recruiter.', 'error');
            return;
        }
        setShowStartConfirm(true);
    };

    const startAssignedInterview = async () => {
        const fullscreenReady = await requestInterviewFullscreen();
        if (!fullscreenReady) {
            toast('Full screen is required to begin the interview.', 'error');
            return;
        }

        setStarting(true);
        try {
            const res = await axios.post(`${API_BASE}/applications/my/${interviewData.applicationId}/interview/start`,
                // Send assignmentId so the backend uses the exact assignment from this email link,
                // not whatever application.interviewAssignmentId happens to point to
                interviewData.assignmentId ? { assignmentId: interviewData.assignmentId } : {},
                { headers: { Authorization: `Bearer ${token}` } }
            );
            const nextRoute = res.data.nextRoute || `/chat/${res.data.interviewId}`;
            // The video round can use this very stream, which avoids a second permission
            // prompt. For any other round the camera is switched off here: nothing there
            // would pick the stream up, and it would stay on.
            if (nextRoute.startsWith('/record/') && streamRef.current) {
                handoffInterviewMediaStream(streamRef.current);
                streamRef.current = null;
            }
            stopDeviceStream();
            navigate(addAutostartToInterviewRoute(nextRoute));
        } catch (err) {
            stopDeviceStream();
            toast(err.response?.data?.error || 'Failed to start interview.', 'error');
            setStarting(false);
            setPageState('ready');
        }
    };

    const handleSwitchAccount = () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        navigate(`/login?redirect=${encodeURIComponent(redirectPath)}`, { replace: true });
    };

    if (pageState === 'loading') {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center">
                <div className="flex flex-col items-center gap-3">
                    <div className="w-8 h-8 rounded-full border-[3px] border-slate-200 border-t-indigo-500 animate-spin" />
                    <p className="text-sm text-slate-400 font-medium">Verifying interview access...</p>
                </div>
            </div>
        );
    }

    if (pageState === 'unavailable') {
        return <div className="max-w-md mx-auto px-5 py-16"><LoadError message={errorMsg} onRetry={() => { setPageState('loading'); verifyAccess(); }} /></div>;
    }

    if (pageState === 'wrong_user') {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-5">
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_4px_24px_rgba(15,23,42,0.08)] p-8 max-w-md w-full text-center">
                    <div className="w-16 h-16 rounded-2xl bg-red-50 border border-red-200 flex items-center justify-center text-red-500 text-2xl mx-auto mb-4">
                        <FontAwesomeIcon icon={faTriangleExclamation} />
                    </div>
                    <h2 className="text-xl font-black text-slate-900 mb-2">Not Intended for You</h2>
                    <p className="text-sm text-slate-500 leading-relaxed mb-4">
                        This interview link was assigned to a different candidate.
                    </p>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs text-slate-600 font-medium mb-6">
                        Currently logged in as: <strong className="text-slate-800">{currentUser.email || 'Unknown'}</strong>
                    </div>
                    <p className="text-xs text-slate-400 mb-4">
                        If you are the intended candidate, please log in with the correct account.
                    </p>
                    <button
                        onClick={handleSwitchAccount}
                        className="w-full flex items-center justify-center gap-2 h-10 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold rounded-xl text-sm shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 transition-all"
                    >
                        <FontAwesomeIcon icon={faArrowRightFromBracket} />
                        Switch Account
                    </button>
                </div>
            </div>
        );
    }

    if (pageState === 'error') {
        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-5">
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_4px_24px_rgba(15,23,42,0.08)] p-8 max-w-md w-full text-center">
                    <div className="w-16 h-16 rounded-2xl bg-red-50 border border-red-200 flex items-center justify-center text-red-500 text-2xl mx-auto mb-4">
                        <FontAwesomeIcon icon={faCircleXmark} />
                    </div>
                    <h2 className="text-xl font-black text-slate-900 mb-2">Access Denied</h2>
                    <p className="text-sm text-slate-500">{errorMsg}</p>
                </div>
            </div>
        );
    }

    if (pageState === 'device_check') {
        // Mic is verified if audio level was detected (micPassed) OR Whisper confirmed speech.
        // We don't require Whisper since it depends on ffmpeg + Groq being reachable.
        const micVerified = micPassed || whisperStatus === 'success';
        const allOk = camStatus !== 'pending' && micVerified;

        const bars = Array.from({ length: 20 }, (_, i) => {
            const center = 9.5;
            const dist = Math.abs(i - center);
            const baseH = Math.max(8, 75 - dist * 7);
            const active = micLevel > (dist + 1) * 4;
            return { height: active ? Math.min(100, baseH + micLevel * 0.4) : baseH * 0.18, active };
        });

        return (
            <div className="min-h-[calc(100vh-64px)] flex items-center justify-center bg-[#EEF3F8] px-5 py-8">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl shadow-[0_18px_45px_rgba(15,23,42,0.10)] max-w-2xl w-full overflow-hidden">

                    {/* Header */}
                    <div className="bg-[#0F2A43] px-8 py-5">
                        <p className="text-[0.68rem] font-bold uppercase tracking-[0.15em] text-[#9ADBD4] mb-1.5">
                            Pre-Interview System Check
                        </p>
                        <h2 className="text-xl font-semibold text-white leading-snug">Camera &amp; Audio Verification</h2>
                        <p className="text-sm text-[#D9E7EF] mt-1.5 leading-relaxed">
                            Confirm that your devices are functioning correctly before the session begins. This takes under 30 seconds.
                        </p>
                    </div>

                    {/* Device panels */}
                    <div className="p-6 grid grid-cols-2 gap-5 max-sm:grid-cols-1">

                        {/* Camera */}
                        <div className="flex flex-col gap-2.5">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <svg className="w-[15px] h-[15px] text-slate-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
                                        <path d="m22 8-6 4 6 4V8z"/><rect x="2" y="6" width="14" height="12" rx="2"/>
                                    </svg>
                                    <span className="text-[0.8rem] font-semibold text-[#0F2A43] tracking-tight">Camera</span>
                                </div>
                                <StatusPill status={camStatus} />
                            </div>

                            <div className="relative rounded-xl overflow-hidden bg-[#0F2A43] aspect-video border border-[#E2E8F0]">
                                {camStatus === 'ok'
                                    ? <>
                                        <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover" />
                                        <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5 bg-black/50 backdrop-blur-sm px-2 py-1 rounded-md">
                                            <span className="w-1.5 h-1.5 rounded-full bg-[#14B8A6] animate-pulse flex-shrink-0" />
                                            <span className="text-[0.6rem] font-semibold text-white tracking-widest">LIVE</span>
                                        </div>
                                      </>
                                    : <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5">
                                        <svg className="w-9 h-9 text-slate-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.2">
                                            <path d="m22 8-6 4 6 4V8z"/><rect x="2" y="6" width="14" height="12" rx="2"/>
                                            {camStatus === 'error' && <path d="m2 2 20 20" strokeWidth="1.4"/>}
                                        </svg>
                                        <span className="text-xs text-slate-500 text-center leading-relaxed px-4">
                                            {camStatus === 'error' ? 'Camera access denied.\nCheck browser permissions.' : 'Awaiting permission…'}
                                        </span>
                                      </div>
                                }
                            </div>

                            {camStatus === 'ok' && (
                                <div className="flex items-center gap-1.5 mt-0.5">
                                    <svg className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                                        <path d="m5 13 4 4L19 7"/>
                                    </svg>
                                    <span className="text-xs text-emerald-700 font-medium">Video feed confirmed</span>
                                </div>
                            )}
                        </div>

                        {/* Microphone */}
                        <div className="flex flex-col gap-2.5">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <svg className="w-[15px] h-[15px] text-slate-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
                                        <rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3M8 22h8"/>
                                    </svg>
                                    <span className="text-[0.8rem] font-semibold text-[#0F2A43] tracking-tight">Microphone</span>
                                </div>
                                {whisperStatus === 'success'
                                    ? <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full tracking-wide">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />VERIFIED
                                      </span>
                                    : <StatusPill status={micStatus} />
                                }
                            </div>

                            <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] aspect-video flex flex-col items-center justify-center gap-3 px-5">
                                {micStatus === 'error'
                                    ? <div className="flex flex-col items-center gap-3 text-center">
                                        <div className="w-11 h-11 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center">
                                            <svg className="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8">
                                                <rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3M8 22h8"/>
                                                <path d="m2 2 20 20" strokeWidth="1.4"/>
                                            </svg>
                                        </div>
                                        <p className="text-xs text-slate-500 leading-relaxed">
                                            Microphone access denied.<br/>Check your browser permissions.
                                        </p>
                                      </div>
                                    : <>
                                        {/* Live level bars */}
                                        <div className="flex items-end gap-px h-10 px-1 w-full">
                                            {bars.map((b, i) => (
                                                <div
                                                    key={i}
                                                    className="flex-1 rounded-sm transition-all duration-75"
                                                    style={{
                                                        height: `${b.height}%`,
                                                        background: b.active ? '#14B8A6' : '#E2E8F0',
                                                        minHeight: '3px'
                                                    }}
                                                />
                                            ))}
                                        </div>

                                        {/* Whisper check state */}
                                        {whisperStatus === 'idle' && (
                                            <div className="flex flex-col items-center gap-2 text-center">
                                                <p className="text-xs text-slate-500 leading-relaxed">
                                                    Click <strong className="text-[#0F2A43]">Test Microphone</strong> and say:
                                                </p>
                                                <p className="text-sm font-semibold text-[#0F2A43] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-1.5 leading-relaxed">
                                                    "Hello, this is a microphone test"
                                                </p>
                                                <button
                                                    type="button"
                                                    onClick={startWhisperCheck}
                                                    disabled={micStatus !== 'ok'}
                                                    className="mt-1 inline-flex items-center gap-2 h-8 px-4 rounded-lg bg-[#0F2A43] text-white text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[#1a3d5c] transition-colors"
                                                >
                                                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                                        <rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3M8 22h8"/>
                                                    </svg>
                                                    Test Microphone
                                                </button>
                                            </div>
                                        )}

                                        {whisperStatus === 'recording' && (
                                            <div className="flex flex-col items-center gap-2">
                                                <div className="flex items-center gap-2">
                                                    <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse flex-shrink-0" />
                                                    <span className="text-xs font-semibold text-[#0F2A43]">Recording — speak clearly for ~5 seconds…</span>
                                                </div>
                                                <p className="text-[0.68rem] text-slate-400">Auto-stops after 6 seconds</p>
                                            </div>
                                        )}

                                        {whisperStatus === 'analyzing' && (
                                            <div className="flex flex-col items-center gap-2">
                                                <div className="flex items-center gap-2">
                                                    <div className="w-4 h-4 border-2 border-slate-200 border-t-[#14B8A6] rounded-full animate-spin flex-shrink-0" />
                                                    <span className="text-xs font-semibold text-[#0F2A43]">Verifying audio quality…</span>
                                                </div>
                                            </div>
                                        )}

                                        {whisperStatus === 'success' && (
                                            <div className="flex items-center gap-2">
                                                <div className="w-5 h-5 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center flex-shrink-0">
                                                    <svg className="w-2.5 h-2.5 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                                                        <path d="m5 13 4 4L19 7"/>
                                                    </svg>
                                                </div>
                                                <p className="text-sm font-semibold text-emerald-700">Audio verified</p>
                                            </div>
                                        )}

                                        {whisperStatus === 'fail' && (
                                            <div className="flex flex-col items-center gap-2 text-center">
                                                <p className="text-xs text-red-600 font-medium leading-relaxed">{whisperFeedback || 'Microphone check failed.'}</p>
                                                <button
                                                    type="button"
                                                    onClick={startWhisperCheck}
                                                    className="inline-flex items-center gap-1.5 h-7 px-3 rounded-lg border border-red-200 bg-red-50 text-red-600 text-xs font-semibold hover:bg-red-100 transition-colors"
                                                >
                                                    Retry Check
                                                </button>
                                            </div>
                                        )}
                                      </>
                                }
                            </div>
                        </div>
                    </div>

                    {/* Device warning */}
                    {(camStatus === 'error' || micStatus === 'error') && (
                        <div className="mx-6 mb-4 flex items-start gap-3 bg-amber-50 border border-amber-200 border-l-[3px] border-l-amber-400 rounded-xl px-4 py-3">
                            <svg className="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                                <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                            </svg>
                            <p className="text-xs text-amber-800 leading-relaxed">
                                One or more devices could not be accessed. Verify that no other application is using them and that browser permissions have been granted. You may still proceed, but proctoring capabilities may be limited.
                            </p>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="px-6 pb-6 flex flex-col gap-2">
                        <div className="flex gap-3">
                            <button
                                type="button"
                                onClick={() => { stopDeviceStream(); setPageState('ready'); }}
                                className="h-11 flex-1 rounded-xl border border-[#E2E8F0] bg-white text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                            >
                                ← Back
                            </button>
                            <button
                                type="button"
                                disabled={!allOk || starting}
                                onClick={startAssignedInterview}
                                className="h-11 flex-[2] rounded-xl bg-[#14B8A6] hover:bg-[#0F9E8E] text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors shadow-[0_2px_12px_rgba(20,184,166,0.25)]"
                            >
                                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                                    <polygon points="5 3 19 12 5 21 5 3"/>
                                </svg>
                                {starting
                                    ? 'Initialising…'
                                    : allOk
                                        ? 'Confirm & Begin Interview'
                                        : whisperStatus === 'analyzing'
                                            ? 'Verifying audio…'
                                            : 'Speak into your mic to continue'
                                }
                            </button>
                        </div>
                        <button
                            type="button"
                            disabled={starting}
                            onClick={startAssignedInterview}
                            className="text-xs text-slate-400 hover:text-slate-500 text-center disabled:opacity-50 py-1 transition-colors"
                        >
                            Skip device check and proceed
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // Ready state
    return (
        <div className="min-h-[calc(100vh-64px)] flex items-center justify-center px-5 py-8">
            <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_4px_24px_rgba(15,23,42,0.08)] max-w-lg w-full overflow-hidden">
                {/* Header */}
                <div className="bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-5">
                    <div className="text-xs font-semibold text-indigo-200 uppercase tracking-wider mb-1">
                        {interviewData.companyName || 'Interview Invitation'}
                    </div>
                    <h2 className="text-xl font-black text-white">{interviewData.jobRole} Interview</h2>
                    <p className="text-sm text-indigo-200 mt-0.5">Hosted by {interviewData.recruiterName}</p>
                </div>

                {/* Details */}
                <div className="p-6 space-y-3">
                    {[
                        { icon: faUser,     label: 'Candidate',  value: interviewData.candidateEmail },
                        { icon: faBriefcase,label: 'Role',       value: interviewData.jobRole },
                        interviewData.experienceYears != null && { icon: faUser, label: 'Experience', value: `${interviewData.experienceYears}+ years` },
                        interviewData.techStack?.length > 0 && { icon: faCode,  label: 'Tech Stack', value: interviewData.techStack.join(', ') },
                    ].filter(Boolean).map(item => (
                        <div key={item.label} className="flex items-start gap-3 bg-slate-50 px-4 py-3 rounded-xl">
                            <div className="w-7 h-7 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-500 text-xs flex-shrink-0 mt-0.5">
                                <FontAwesomeIcon icon={item.icon} />
                            </div>
                            <div>
                                <div className="text-[0.7rem] font-semibold text-slate-400 uppercase tracking-wider">{item.label}</div>
                                <div className="text-sm font-semibold text-slate-800 mt-0.5">{item.value}</div>
                            </div>
                        </div>
                    ))}

                    {interviewData.sampleQuestions?.length > 0 && (
                        <div className="bg-slate-50 px-4 py-3 rounded-xl">
                            <div className="text-[0.7rem] font-semibold text-slate-400 uppercase tracking-wider mb-2">Sample Questions</div>
                            <ul className="space-y-1">
                                {interviewData.sampleQuestions.map((q, i) => (
                                    <li key={i} className="text-sm text-slate-700 flex items-start gap-2">
                                        <span className="text-indigo-400 font-bold mt-0.5">{i + 1}.</span>
                                        {q}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {recordingOff ? (
                        <div className="flex items-center gap-2 bg-indigo-50 border border-indigo-200 px-4 py-2.5 rounded-xl text-sm text-indigo-800">
                            This is a demo: your camera and microphone are not used, and no picture or sound is recorded.
                        </div>
                    ) : interviewData.settings?.requireCamera && (
                        <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 px-4 py-2.5 rounded-xl text-sm text-amber-700">
                            <FontAwesomeIcon icon={faCamera} className="text-xs" />
                            Camera access will be required for this interview.
                        </div>
                    )}

                    <div className="flex items-start gap-2 bg-red-50 border border-red-200 px-4 py-3 rounded-xl text-sm text-red-700">
                        <FontAwesomeIcon icon={faTriangleExclamation} className="text-xs mt-1" />
                        <span>
                            Start only when you are ready. This is a one-time assigned interview, and you cannot restart it, retake it, or return to change interview setup after starting.
                        </span>
                    </div>
                </div>

                {/* Action */}
                <div className="px-6 pb-6">
                    <form onSubmit={handleStart}>
                        <button
                            type="submit"
                            disabled={starting}
                            className="w-full flex items-center justify-center gap-2 h-11 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60"
                        >
                            <FontAwesomeIcon icon={faPlay} />
                            {starting ? 'Starting...' : 'Start Interview'}
                        </button>
                    </form>
                </div>
            </div>
            {showStartConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 px-4">
                    <div role="dialog" aria-modal="true" aria-label="Start assigned interview?" className="w-full max-w-md rounded-2xl bg-white border border-slate-100 shadow-xl p-6">
                        <h3 className="text-lg font-black text-slate-900 mb-2">Start assigned interview?</h3>
                        <p className="text-sm text-slate-500 leading-relaxed mb-5">
                            Once you start, this counts as your active attempt. You cannot restart, retake, or return to change setup unless the hiring team grants a second chance.
                        </p>
                        <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => setShowStartConfirm(false)} className="h-10 px-4 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50">
                                Cancel
                            </button>
                            <button type="button" disabled={starting} onClick={recordingOff ? startAssignedInterview : startDeviceCheck} className="h-10 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-sm font-semibold text-white shadow-[0_2px_8px_rgba(99,102,241,0.35)]">
                                {starting ? 'Starting...' : recordingOff ? 'Start interview' : 'Check Devices & Continue'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default InterviewLandingPage;
