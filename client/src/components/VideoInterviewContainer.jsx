
import { useState, useRef, useEffect } from 'react';
import * as faceapi from 'face-api.js';
import axios from 'axios';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useToast } from '../hooks/useToast';
import { openMedia } from '../utils/recording';
import { useProctoringSnapshots } from '../utils/proctoringSnapshots';
import { takeInterviewMediaStream } from '../utils/interviewMediaStream';
import { ANSWER_MEDIA_CONSTRAINTS, MAX_ANSWER_SECONDS, createAnswerRecorder, recordingFileName } from '../utils/answerRecorder';
import { MAX_UPLOAD_LABEL, formatFileSize } from '../utils/uploadLimits';
import { dashboardPath } from '../utils/dashboardPath';
import './WarningOverlay.css';
import { API_BASE, API_ORIGIN } from '../api/apiBase';

const getQuestionText = (value) => {
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    if (!value || typeof value !== 'object') return '';
    return String(value.question ?? value.text ?? value.prompt ?? value.label ?? value.title ?? '').trim();
};

const formatClock = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

const authHeaders = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });

const VideoInterviewContainer = ({ interviewId }) => {
    const [searchParams] = useSearchParams();
    const [step, setStep] = useState('loading'); // loading, instruction, round, unsent, problem, complete
    const [roundNumber, setRoundNumber] = useState(1);
    const [totalRounds, setTotalRounds] = useState(5);
    const [question, setQuestion] = useState("");
    const [isRecording, setIsRecording] = useState(false);
    const [timeLeft, setTimeLeft] = useState(MAX_ANSWER_SECONDS);
    const [uploading, setUploading] = useState(false);
    const [soundOnly, setSoundOnly] = useState(false); // this answer has no picture
    const [unsent, setUnsent] = useState(null);        // { message, bytes, seconds } while an answer waits to be sent
    const [problem, setProblem] = useState(null);      // { title, message, retry }
    const [warnings, setWarnings] = useState(0);
    const [hasStarted, setHasStarted] = useState(searchParams.get('autostart') === '1');
    const [awaySeconds, setAwaySeconds] = useState(0);
    const [showEnforcement, setShowEnforcement] = useState(false);
    const [activeWarning, setActiveWarning] = useState(null); // { type, message }
    const [stream, setStream] = useState(null);
    const [faceModelsReady, setFaceModelsReady] = useState(false);

    // Avatar & TTS State
    const [isInterviewerSpeaking, setIsInterviewerSpeaking] = useState(false);

    // Guard against stale-closure double-start of recording
    const roundStartedRef = useRef(false);

    // Media Refs
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const cameraRequestRef = useRef(null); // resolves to the stream, or null without a microphone
    const recorderRef = useRef(null);
    const answerRef = useRef(null);        // recorded answer the server has not confirmed yet
    const sendingRef = useRef(null);       // the send in progress, so an answer never goes out twice
    const answerFlowRef = useRef(null);    // resolves to false while that answer is still unsent
    const roundRef = useRef({ number: 1, question: '' });
    const speechRef = useRef({ id: 0, audio: null });
    const questionTimerRef = useRef(null);
    const mountedRef = useRef(false);
    const abandoningRef = useRef(false);
    const enforcementTimer = useRef(null);
    const warningIssued = useRef(false);
    const notLookingTimer = useRef(0);
    const multipleFacesTimer = useRef(0);
    const faceCheckInterval = useRef(null);
    const currentViolation = useRef(null); // 'no_face', 'looking_away', 'multiple_faces'

    const navigate = useNavigate();
    const { toast } = useToast();
    const token = localStorage.getItem('token');

    useProctoringSnapshots({
        active:        hasStarted && Boolean(stream) && !['loading', 'problem', 'complete'].includes(step),
        interviewId,
        round:         'video',
        token,
        toast,
        questionIndex: roundNumber - 1, // the report counts questions from 0
        stream,
    });

    useEffect(() => {
        mountedRef.current = true;
        startCamera();
        if (document.fullscreenElement) {
            // Already in fullscreen (came from MCQ/Chat) — start immediately
            setHasStarted(true);
        } else {
            // Try to enter fullscreen programmatically; may succeed if navigated via user click
            const elem = document.documentElement;
            const requestFS = elem.requestFullscreen || elem.webkitRequestFullscreen || elem.mozRequestFullScreen || elem.msRequestFullscreen;
            if (requestFS) {
                requestFS.call(elem)
                    .then(() => setHasStarted(true))
                    .catch(() => { /* fallback overlay will be shown */ });
            }
        }
        return () => {
            mountedRef.current = false;
            clearTimeout(questionTimerRef.current);
            stopSpeaking();
            recorderRef.current?.cancel();
            stopCamera();
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Closing the tab would lose an answer that is being recorded or waits to be sent.
    useEffect(() => {
        if (!isRecording && !uploading && !unsent) return;
        const warn = (event) => event.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [isRecording, uploading, unsent]);

    useEffect(() => {
        if (hasStarted && stream && videoRef.current) {
            videoRef.current.srcObject = stream;
        }
    }, [hasStarted, stream]);

    useEffect(() => {
        if (hasStarted) initInterview();
    }, [hasStarted]); // eslint-disable-line

    // --- FACE DETECTION LOGIC ---
    useEffect(() => {
        const loadModels = async () => {
            try {
                // Load detection models
                await faceapi.nets.tinyFaceDetector.loadFromUri('https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js/weights');
                await faceapi.nets.faceLandmark68TinyNet.loadFromUri('https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js/weights');
                setFaceModelsReady(true);
            } catch (err) {
                console.error("Failed to load face models", err);
            }
        };
        loadModels();
    }, []);

    useEffect(() => {
        // Only run if camera is started and the round is not complete
        if (!hasStarted || step === 'complete' || !stream || !faceModelsReady) {
            if (faceCheckInterval.current) clearInterval(faceCheckInterval.current);
            return;
        }

        const startFaceDetection = () => {
            if (faceCheckInterval.current) clearInterval(faceCheckInterval.current);

            faceCheckInterval.current = setInterval(async () => {
                if (videoRef.current && !videoRef.current.paused && !videoRef.current.ended) {
                    try {
                        const options = new faceapi.TinyFaceDetectorOptions();
                        // Get faces with landmarks
                        const detections = await faceapi.detectAllFaces(videoRef.current, options).withFaceLandmarks(true);

                        if (!detections || detections.length === 0) {
                            notLookingTimer.current += 1;
                            multipleFacesTimer.current = 0;
                            currentViolation.current = 'no_face';
                        } else if (detections.length === 1) {
                            const landmarks = detections[0].landmarks;
                            const nose = landmarks.getNose();
                            const jaw = landmarks.getJawOutline();

                            const noseX = nose[3].x;
                            const jawLeftX = jaw[0].x;
                            const jawRightX = jaw[16].x;
                            const faceWidth = jawRightX - jawLeftX;

                            const ratio = (noseX - jawLeftX) / faceWidth;
                            const isLookingAway = ratio < 0.3 || ratio > 0.7;

                            if (isLookingAway) {
                                notLookingTimer.current += 1;
                                currentViolation.current = 'looking_away';
                            } else {
                                notLookingTimer.current = 0;
                                currentViolation.current = null;
                            }
                            multipleFacesTimer.current = 0;
                        } else if (detections.length >= 2) {
                            multipleFacesTimer.current += 1;
                            notLookingTimer.current = 0;
                            currentViolation.current = 'multiple_faces';
                        }

                        // Warn if "not looking" (either no face or looking away) for 10s
                        if (notLookingTimer.current >= 10) {
                            setWarnings(prev => prev + 1);

                            let message = "Warning: Please look at the camera.";
                            let reason = 'User not looking at camera';

                            if (currentViolation.current === 'no_face') {
                                message = "Warning: Face not detected. Please stay in the frame.";
                                reason = 'Face not detected';
                            } else if (currentViolation.current === 'looking_away') {
                                message = "Warning: Please maintain eye contact with the camera.";
                                reason = 'User looking away';
                            }

                            toast(message, 'warn');

                            // Send warning to backend
                            const token = localStorage.getItem('token');
                            axios.post(API_BASE + '/cheat-warning', {
                                interviewId,
                                reason: reason
                            }, {
                                headers: { Authorization: `Bearer ${token}` }
                            }).catch(err => console.error('Failed to record face warning', err));

                            // Show active warning overlay
                            setActiveWarning({
                                type: currentViolation.current || 'warning',
                                title: currentViolation.current === 'multiple_faces' ? 'Multiple Faces Detected' : 'Attention Needed',
                                message: message
                            });

                            // Clear overlay after 5 seconds if not persistent (or keep until resolved?)
                            // For now, let's clear it after 4 seconds to avoid blocking too much, 
                            // or rely on the next check to clear it?
                            // Let's clear it after 4s so it doesn't get stuck if state flashes
                            setTimeout(() => setActiveWarning(null), 4000);

                            notLookingTimer.current = 0;
                        }

                        // Warn if multiple faces for 2+ seconds
                        if (multipleFacesTimer.current >= 2) {
                            setWarnings(prev => prev + 1);
                            toast("Warning: Multiple faces detected.", 'warn');

                            // Send warning to backend
                            const token = localStorage.getItem('token');
                            axios.post(API_BASE + '/cheat-warning', {
                                interviewId,
                                reason: 'Multiple faces detected'
                            }, {
                                headers: { Authorization: `Bearer ${token}` }
                            }).catch(err => console.error('Failed to record face warning', err));

                            setActiveWarning({
                                type: 'multiple_faces',
                                title: 'Security Alert',
                                message: "Multiple faces detected in the frame."
                            });
                            setTimeout(() => setActiveWarning(null), 4000);

                            multipleFacesTimer.current = 0;
                        }

                    } catch {
                        // This frame could not be read; try the next one.
                    }
                }
            }, 1000);
        };

        startFaceDetection();

        return () => {
            if (faceCheckInterval.current) clearInterval(faceCheckInterval.current);
        };
    }, [hasStarted, stream, faceModelsReady, step, interviewId]); // eslint-disable-line react-hooks/exhaustive-deps

    // --- ENFORCEMENT LOGIC ---
    const clearEnforcement = () => {
        setShowEnforcement(false);
        setAwaySeconds(0);
        warningIssued.current = false;
        if (enforcementTimer.current) {
            clearInterval(enforcementTimer.current);
            enforcementTimer.current = null;
        }
    };

    const handleAbandon = async () => {
        if (abandoningRef.current) return;
        abandoningRef.current = true;
        clearEnforcement();
        clearTimeout(questionTimerRef.current);
        stopSpeaking();
        // Send what is recorded first: once the round is closed it cannot be added.
        stopRecording();
        const sent = answerRef.current ? await sendAnswer() : (await answerFlowRef.current) ?? true;
        if (!mountedRef.current) return;
        if (!sent) {
            abandoningRef.current = false;
            return; // the unsent screen is showing
        }
        try {
            const res = await axios.post(`${API_BASE}/video/abandon`, { interviewId }, authHeaders());
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            navigate(res.data.redirectRoute || `/report/${interviewId}`);
        } catch (err) {
            abandoningRef.current = false;
            setProblem({
                title: 'The interview could not be closed',
                message: err.response?.data?.error || 'The server could not be reached. Check your connection and try again.',
                retry: handleAbandon,
            });
            setStep('problem');
        }
    };

    const startEnforcement = () => {
        if (enforcementTimer.current) return;
        let seconds = 1;
        setShowEnforcement(true);
        setAwaySeconds(seconds);
        enforcementTimer.current = setInterval(() => {
            seconds += 1;
            setAwaySeconds(seconds);
            if (seconds >= 10 && !warningIssued.current) {
                warningIssued.current = true;
                setWarnings(count => count + 1);
                toast("Warning: Session unattended. Will auto-submit in 2 minutes if you don't return.", 'warn');
                axios.post(API_BASE + '/cheat-warning', { interviewId }, authHeaders())
                    .catch(err => console.error('Failed to record warning', err));
            }
            // 2 minutes unattended: submit what is recorded
            if (seconds >= 120) handleAbandon();
        }, 1000);
    };

    // Full Screen & Visibility Logic
    useEffect(() => {
        if (!hasStarted || ['problem', 'complete'].includes(step)) return;

        const evaluateState = () => {
            // Check if fullscreen API is actually supported on this device
            const fullscreenSupported = document.documentElement.requestFullscreen ||
                document.documentElement.webkitRequestFullscreen ||
                document.documentElement.mozRequestFullScreen ||
                document.documentElement.msRequestFullscreen;

            const isHidden = document.hidden;
            // Only check fullscreen element if the API is supported
            const isNotFullscreen = fullscreenSupported && !document.fullscreenElement;

            if (isHidden || isNotFullscreen) {
                startEnforcement();
            } else {
                clearEnforcement();
            }
        };

        evaluateState();
        document.addEventListener('visibilitychange', evaluateState);
        document.addEventListener('fullscreenchange', evaluateState);

        return () => {
            document.removeEventListener('visibilitychange', evaluateState);
            document.removeEventListener('fullscreenchange', evaluateState);
            clearEnforcement();
        };
    }, [hasStarted, step, interviewId]); // eslint-disable-line react-hooks/exhaustive-deps

    // Reuses the stream from the device-check screen when there is one, so the browser
    // does not ask twice. Without a camera the interview goes on with sound alone.
    const openAnswerMedia = async () => {
        const handedOver = takeInterviewMediaStream();
        if (handedOver?.getAudioTracks().some(track => track.readyState === 'live')) {
            await handedOver.getVideoTracks()[0]?.applyConstraints(ANSWER_MEDIA_CONSTRAINTS.video).catch(() => {});
            return handedOver;
        }
        handedOver?.getTracks().forEach(track => track.stop());
        try {
            return await openMedia(ANSWER_MEDIA_CONSTRAINTS);
        } catch (err) {
            console.error("Camera Error:", err);
            return openMedia({ audio: true });
        }
    };

    const startCamera = () => {
        const request = openAnswerMedia().then((opened) => {
            if (!mountedRef.current || cameraRequestRef.current !== request) {
                opened.getTracks().forEach(track => track.stop());
                return null;
            }
            streamRef.current = opened;
            setStream(opened);
            if (!opened.getVideoTracks().length) toast('Your camera is not available. Your answers will be recorded as sound only.', 'warn', 6000);
            return opened;
        }).catch((err) => {
            console.error("Microphone Error:", err);
            return null;
        });
        cameraRequestRef.current = request;
        return request;
    };

    const stopSpeaking = () => {
        speechRef.current.id += 1; // callbacks of the interrupted question no longer count
        speechRef.current.audio?.pause();
        speechRef.current.audio = null;
        window.speechSynthesis?.cancel();
        setIsInterviewerSpeaking(false);
    };

    const speakText = (text, onEndCallback, audioUrl = null) => {
        stopSpeaking();
        const id = speechRef.current.id;
        const onEnd = () => { if (speechRef.current.id === id) onEndCallback(); };

        // If we have a server-generated audio URL, play that
        if (audioUrl) {
            const audio = new Audio(audioUrl.startsWith('data:') ? audioUrl : `${API_ORIGIN}${audioUrl}`);
            speechRef.current.audio = audio;
            setIsInterviewerSpeaking(true);

            let failed = false; // a broken file reports through both onerror and play()
            const useBrowserVoice = (err) => {
                if (failed || speechRef.current.id !== id) return;
                failed = true;
                console.error("Audio Playback Failed:", err);
                setIsInterviewerSpeaking(false);
                fallbackTTS(text, onEnd);
            };
            audio.onended = () => {
                setIsInterviewerSpeaking(false);
                onEnd();
            };
            audio.onerror = useBrowserVoice;
            audio.play().catch(useBrowserVoice);
            return;
        }

        fallbackTTS(text, onEnd);
    };

    const fallbackTTS = (text, onEndCallback) => {
        if (!window.speechSynthesis) {
            console.warn("TTS not supported");
            if (onEndCallback) onEndCallback();
            return;
        }

        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.0;
        utterance.pitch = 1.0;
        const voices = window.speechSynthesis.getVoices();
        const preferredVoice = voices.find(v => v.name.includes("Google US English") || v.name.includes("Samantha")) || voices[0];
        if (preferredVoice) utterance.voice = preferredVoice;

        utterance.onstart = () => setIsInterviewerSpeaking(true);
        utterance.onend = () => {
            setIsInterviewerSpeaking(false);
            if (onEndCallback) onEndCallback();
        };
        utterance.onerror = (e) => {
            console.error("TTS Error:", e);
            setIsInterviewerSpeaking(false);
            if (onEndCallback) onEndCallback();
        };

        window.speechSynthesis.speak(utterance);
    };

    const stopCamera = () => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
        }
    };

    // --- INTERVIEW ROUND LOGIC ---
    const askQuestion = ({ question: value, number, total, audioUrl }) => {
        const text = getQuestionText(value);
        // The recorder starts from a speech callback created many renders earlier, so it
        // reads the current round from this ref, not from state.
        roundRef.current = { number, question: text };
        roundStartedRef.current = false;
        setQuestion(text);
        setRoundNumber(number);
        if (total) setTotalRounds(total);
        setStep('instruction');
        clearTimeout(questionTimerRef.current);
        questionTimerRef.current = setTimeout(() => speakText(text, startRoundRecording, audioUrl), 500);
    };

    const initInterview = async () => {
        setStep('loading');
        setProblem(null);
        try {
            const res = await axios.post(API_BASE + '/video/init', { interviewId }, authHeaders());
            if (!mountedRef.current) return;
            if (res.data.complete) {
                finishInterview();
            } else {
                askQuestion({
                    question: res.data.question,
                    number: res.data.roundNumber || 1,
                    total: res.data.totalRounds || 5,
                    audioUrl: res.data.audioUrl,
                });
            }
        } catch (err) {
            console.error("Init Error:", err);
            if (!mountedRef.current) return;
            const message = err.response?.data?.error || 'The server could not be reached. Check your connection and try again.';
            if (err.response?.data?.redirectRoute) {
                toast(message, 'error');
                navigate(err.response.data.redirectRoute);
                return;
            }
            setProblem({ title: 'The video round could not start', message, retry: initInterview });
            setStep('problem');
        }
    };

    const finishInterview = (redirectRoute) => {
        setStep('complete');
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(err => console.log(err));
        }
        clearTimeout(questionTimerRef.current);
        questionTimerRef.current = setTimeout(() => navigate(redirectRoute || `/report/${interviewId}`), 2000);
    };

    const startRoundRecording = async () => {
        // Ref-based guard prevents a double start (e.g. TTS callback + button click)
        if (roundStartedRef.current) return;
        roundStartedRef.current = true;
        clearTimeout(questionTimerRef.current);
        stopSpeaking(); // or the microphone records the interviewer

        const media = await cameraRequestRef.current;
        if (!mountedRef.current || abandoningRef.current) return;
        const showMicProblem = () => {
            setProblem({
                title: 'Your microphone is not available',
                message: 'Allow microphone access for this site, check that no other app is using it, then try again. Nothing has been recorded for this question.',
                retry: async () => {
                    stopCamera();
                    await startCamera();
                    if (mountedRef.current) await initInterview();
                },
            });
            setStep('problem');
        };
        if (!media?.getAudioTracks().some(track => track.readyState === 'live')) {
            showMicProblem();
            return;
        }

        let recorder;
        try {
            recorder = createAnswerRecorder(media, {
                onVideoDropped: () => {
                    setSoundOnly(true);
                    toast(`Your video is too large to send (the limit is ${MAX_UPLOAD_LABEL}), so this answer is recorded as sound only.`, 'warn', 6000);
                },
            });
            recorder.start();
        } catch (err) {
            console.error("Recorder Error:", err);
            recorder?.cancel();
            showMicProblem();
            return;
        }
        recorderRef.current = recorder;
        setSoundOnly(!media.getVideoTracks().some(track => track.readyState === 'live'));
        setTimeLeft(MAX_ANSWER_SECONDS);
        setStep('round');
        setIsRecording(true);
        const round = roundRef.current;
        answerFlowRef.current = recorder.finished.then(recorded => handleRecorded(recorded, round));
    };

    const stopRecording = () => {
        recorderRef.current?.stop();
        setIsRecording(false);
    };

    useEffect(() => {
        if (!isRecording) return;
        // Counted from the clock: a busy or hidden tab delays timers.
        const endsAt = Date.now() + MAX_ANSWER_SECONDS * 1000;
        const timer = setInterval(() => {
            const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
            setTimeLeft(left);
            if (left === 0) stopRecording();
        }, 250);
        return () => clearInterval(timer);
    }, [isRecording]);

    // Resolves to false when the answer still has to be sent.
    const handleRecorded = async (recorded, round) => {
        if (!mountedRef.current) return true;
        setIsRecording(false);
        if (!recorded.blob) {
            if (abandoningRef.current) return true;
            setProblem({
                title: 'Nothing was recorded',
                message: 'No sound or picture reached the browser, so there is no answer to send. Check your camera and microphone, then try this question again.',
                retry: initInterview,
            });
            setStep('problem');
            return true;
        }
        if (recorded.limitReached) {
            toast(`The recording reached the ${MAX_UPLOAD_LABEL} limit after ${recorded.seconds} seconds and stopped there. The answer up to that point is being sent.`, 'warn', 8000);
        }
        answerRef.current = { ...recorded, round, mayHaveArrived: false };
        return sendAnswer();
    };

    const sendAnswer = () => {
        sendingRef.current ??= postAnswer().finally(() => { sendingRef.current = null; });
        return sendingRef.current;
    };

    const postAnswer = async () => {
        const answer = answerRef.current;
        if (!answer) return true;
        setUploading(true);
        try {
            let result = null;
            if (answer.mayHaveArrived) {
                // The last try ended without a clear reply. Sending twice would count as
                // another question, so ask the server which question it is waiting for.
                const { data } = await axios.post(API_BASE + '/video/init', { interviewId }, authHeaders());
                if (data.complete || Number(data.roundNumber) > answer.round.number) {
                    result = { complete: data.complete, nextQuestion: data.question, nextRoundNumber: data.roundNumber };
                }
            }
            if (!result) {
                const formData = new FormData();
                // Append text fields FIRST so multer parses them before the file stream
                formData.append('interviewId', interviewId);
                formData.append('roundNumber', answer.round.number);
                formData.append('questionText', answer.round.question);
                formData.append('video', answer.blob, recordingFileName(`round_${answer.round.number}`, answer.blob.type));
                result = (await axios.post(API_BASE + '/video/submit', formData, authHeaders())).data;
            }

            answerRef.current = null;
            if (!mountedRef.current) return true;
            setUnsent(null);
            if (result.audioStatus === 'no_audio') {
                toast("Your answer was sent, but no words could be made out. Check your microphone and speak louder.", 'warn', 6000);
            } else if (result.audioStatus === 'low_audio') {
                toast("Your answer was sent, but only a word or two could be made out. Please speak louder.", 'warn', 6000);
            } else if (result.audioStatus === 'not_transcribed') {
                toast("Your answer was saved. The transcript is not available.", 'info', 6000);
            }
            if (abandoningRef.current) return true;
            if (result.complete) {
                finishInterview(result.redirectRoute);
            } else {
                askQuestion({ question: result.nextQuestion, number: result.nextRoundNumber, audioUrl: result.audioUrl });
            }
            return true;
        } catch (err) {
            console.error("Submit Error:", err);
            if (!mountedRef.current) return false;
            const message = err.response?.data?.error || 'The server could not be reached. Check your connection.';
            if (err.response?.data?.redirectRoute) {
                // The server will not take answers for this round any more.
                answerRef.current = null;
                setUnsent(null);
                toast(`${message} Your last answer was not saved.`, 'error', 8000);
                navigate(err.response.data.redirectRoute);
                return false;
            }
            if (!err.response || err.response.status >= 500) answer.mayHaveArrived = true;
            setUnsent({ message, bytes: answer.bytes, seconds: answer.seconds });
            setStep('unsent');
            return false;
        } finally {
            if (mountedRef.current) setUploading(false);
        }
    };

    const unlockAudio = () => {
        // Unlock TTS
        if (window.speechSynthesis) {
            const utterance = new SpeechSynthesisUtterance(" ");
            window.speechSynthesis.speak(utterance);
        }

        // Unlock HTML5 Audio
        const audio = new Audio();
        audio.play().catch(() => { });
    };

    const startFullScreen = () => {
        unlockAudio();
        const fullscreenSupported = document.documentElement.requestFullscreen ||
            document.documentElement.webkitRequestFullscreen ||
            document.documentElement.mozRequestFullScreen ||
            document.documentElement.msRequestFullscreen;

        if (!fullscreenSupported) {
            // On iOS or devices without API, just start
            setHasStarted(true);
            return;
        }

        const elem = document.documentElement;
        const requestFS = elem.requestFullscreen ||
            elem.webkitRequestFullscreen ||
            elem.mozRequestFullScreen ||
            elem.msRequestFullscreen;

        if (requestFS) {
            requestFS.call(elem)
                .then(() => {
                    setHasStarted(true);
                })
                .catch(err => {
                    toast("Full screen is required to continue.", 'error');
                    console.error(err);
                });
        } else {
            // Fallback for safety
            setHasStarted(true);
        }
    };

    if (!hasStarted) {
        return (
            <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#EEF3F8' }}>
                <div style={{ background: '#fff', borderRadius: 20, boxShadow: '0 18px 45px rgba(15,23,42,0.10)', padding: '40px 48px', textAlign: 'center', maxWidth: 400, width: '100%' }}>
                    <div style={{ width: 48, height: 48, background: '#0F2A43', borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}>
                        <svg width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="#9ADBD4" strokeWidth="1.8">
                            <path d="m22 8-6 4 6 4V8z"/><rect x="2" y="6" width="14" height="12" rx="2"/>
                        </svg>
                    </div>
                    <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: '#14B8A6', marginBottom: 8 }}>Video Round</p>
                    <h2 style={{ fontSize: 20, fontWeight: 700, color: '#0F2A43', margin: '0 0 8px' }}>Full-screen required</h2>
                    <p style={{ fontSize: 13, color: '#64748B', lineHeight: 1.6, marginBottom: 28 }}>Click below to enter full-screen mode and begin your video interview. Questions will be read aloud automatically.</p>
                    <button
                        onClick={startFullScreen}
                        style={{ width: '100%', padding: '13px 0', background: '#14B8A6', color: '#fff', border: 'none', borderRadius: 12, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}
                    >
                        Enter Full-Screen &amp; Begin
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="video-round-page">
            <div className={showEnforcement ? 'proctor-blur' : ''}>
                <div className="video-round-header">
                    <div>
                        <div className="eyebrow">Video round</div>
                        <h1 className="video-round-title">Live video interview</h1>
                        <p className="video-round-subtitle">Keep eye contact, speak clearly, and stay on screen like a real call.</p>
                    </div>
                    <div className="video-round-status">
                        <span className="status-pill">Question {roundNumber} / {totalRounds}</span>
                        <span className={`warning-badge ${warnings > 0 ? 'active' : ''}`}>Warnings: {warnings}</span>
                    </div>
                </div>

                <div className="video-round-shell">
                    <section className="video-stage">
                        <div className="video-frame">
                            <video ref={videoRef} autoPlay muted playsInline className="video-canvas" />
                            <div className="video-overlay">
                                <span className="video-chip">You</span>
                                {isRecording && (
                                    <span className="video-chip recording">
                                        <span className="record-dot" />
                                        REC {formatClock(timeLeft)}
                                    </span>
                                )}
                            </div>

                            {activeWarning && (
                                <div className="warning-overlay">
                                    <div className="warning-overlay-card">
                                        <div className="warning-icon">
                                            <svg fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                            </svg>
                                        </div>
                                        <h3 className="warning-title">{activeWarning.title}</h3>
                                        <p className="warning-message">{activeWarning.message}</p>
                                    </div>
                                </div>
                            )}
                        </div>
                        <div className="video-controls">
                            {isRecording ? (
                                <button onClick={stopRecording} className="danger-btn">
                                    Stop &amp; Submit Early
                                </button>
                            ) : (
                                <span className="video-hint" style={{ color: '#cbd5e1' }}>
                                    {step === 'instruction' ? 'Not recording yet. Recording starts after the question is read.' : 'Not recording.'}
                                </span>
                            )}
                        </div>
                        <div className="video-call-grid">
                            <div className="video-tile interviewer-tile">
                                <div className={`avatar-circle ${isInterviewerSpeaking ? 'speaking' : ''}`}>
                                    <span className="avatar-initials">AI</span>
                                </div>
                                <div>
                                    <p className="tile-title" style={{ color: '#f8fafc' }}>Interviewer</p>
                                    <p className="tile-subtitle" style={{ color: '#cbd5e1' }}>{isInterviewerSpeaking ? "Speaking..." : "Listening"}</p>
                                </div>
                            </div>
                            <div className="video-tile status-tile">
                                <p className="tile-title" style={{ color: '#f8fafc' }}>Session status</p>
                                <p className="tile-subtitle" style={{ color: '#cbd5e1' }}>
                                    {step === 'loading' ? 'Initialising…'
                                        : isRecording ? 'Recording'
                                        : uploading ? 'Sending your answer'
                                        : step === 'unsent' ? 'Answer not sent'
                                        : step === 'problem' ? 'Needs attention'
                                        : step === 'complete' ? 'Complete' : 'Active'}
                                </p>
                            </div>
                        </div>
                    </section>

                    <aside className="interview-panel">
                        {step === 'loading' && (
                            <div className="interview-card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '1rem', minHeight: '120px' }}>
                                <div style={{ width: 32, height: 32, borderRadius: '50%', border: '3px solid #e2e8f0', borderTopColor: '#14B8A6', animation: 'spin 0.8s linear infinite' }} />
                                <p style={{ fontSize: '0.875rem', color: '#64748b', fontWeight: 500 }}>Loading interview session…</p>
                            </div>
                        )}

                        {step === 'instruction' && (
                            <div className="interview-card">
                                <div className="interviewer-row">
                                    <div className={`avatar-circle ${isInterviewerSpeaking ? 'speaking' : ''}`}>
                                        <span className="avatar-initials">AI</span>
                                    </div>
                                    <div>
                                        <p className="tile-title">Interviewer prompt</p>
                                        <p className="tile-subtitle">{isInterviewerSpeaking ? "Speaking..." : "Waiting for response..."}</p>
                                    </div>
                                </div>
                                <div className="question-panel">
                                    <p className="question-meta">Question {roundNumber} of {totalRounds}</p>
                                    <p className="question-text">"{question}"</p>
                                </div>
                                <div className="card-actions">
                                    <button onClick={startRoundRecording} className="primary-btn">
                                        Start answering now
                                    </button>
                                    <p className="help-text">Recording starts automatically after the question is read.</p>
                                </div>
                            </div>
                        )}

                        {step === 'round' && (
                            <div className="interview-card">
                                <div className="question-panel">
                                    <p className="question-meta">Current question</p>
                                    <p className="question-text">"{question}"</p>
                                </div>
                                {isRecording && (
                                    <div className="recording-banner" role="status">
                                        {soundOnly ? 'Recording sound only. Keep speaking.' : 'Recording in progress...'}
                                    </div>
                                )}
                            </div>
                        )}

                        {step === 'unsent' && unsent && (
                            <div className="interview-card" role="alert" style={{ alignContent: 'start' }}>
                                <div className="question-panel">
                                    <p className="question-meta">Your answer has not been sent</p>
                                    <p style={{ margin: 0, lineHeight: 1.6 }}>{unsent.message}</p>
                                </div>
                                <p style={{ margin: 0, lineHeight: 1.6 }}>
                                    Your recording ({formatClock(unsent.seconds)}, {formatFileSize(unsent.bytes)}) is still in this tab. Keep the page open and send it again.
                                </p>
                                <button onClick={sendAnswer} disabled={uploading} className="primary-btn">
                                    Send answer again
                                </button>
                            </div>
                        )}

                        {step === 'problem' && problem && (
                            <div className="interview-card" role="alert" style={{ alignContent: 'start' }}>
                                <h2 style={{ margin: 0, fontSize: '1.3rem' }}>{problem.title}</h2>
                                <p style={{ margin: 0, lineHeight: 1.6 }}>{problem.message}</p>
                                <div className="card-actions">
                                    <button onClick={problem.retry} className="primary-btn">Try again</button>
                                    <button
                                        onClick={() => {
                                            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                                            navigate(dashboardPath());
                                        }}
                                        className="secondary-btn"
                                    >
                                        Back to dashboard
                                    </button>
                                </div>
                            </div>
                        )}

                        {step === 'complete' && (
                            <div className="interview-card success">
                                <div className="success-icon">
                                    <svg className="icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path>
                                    </svg>
                                </div>
                                <h2>Interview complete!</h2>
                                <p>Your answers have been sent. You will be redirected shortly.</p>
                            </div>
                        )}

                        {uploading && (
                            <div className="video-processing-overlay" role="status">
                                <div className="video-processing-card">
                                    <div className="spinner"></div>
                                    <h3>Sending your answer</h3>
                                    <p>Keep this page open until it has been sent.</p>
                                </div>
                            </div>
                        )}
                    </aside>
                </div>
            </div>

            {showEnforcement && (
                <div className="enforcement-overlay">
                    <div className="enforcement-card">
                        <p className="enforcement-title">Full-screen required</p>
                        <p className="enforcement-subtitle">
                            Return to full-screen to continue. Auto-submitting in {Math.max(0, 120 - awaySeconds)}s.
                        </p>
                        <div className="enforcement-countdown">
                            {Math.max(0, 120 - awaySeconds)}
                        </div>
                        <button onClick={startFullScreen} className="primary-btn">
                            Re-enter Full Screen
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default VideoInterviewContainer;
