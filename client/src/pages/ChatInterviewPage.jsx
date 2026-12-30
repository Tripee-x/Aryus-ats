import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import FormattedText from '../components/FormattedText';
import { useToast } from '../hooks/useToast';
import { useProctoringSnapshots } from '../utils/proctoringSnapshots';
import AiQuotaLimitAlert from '../components/candidate/AiQuotaLimitAlert';
import UnlockMockInterviewsModal from '../components/candidate/UnlockMockInterviewsModal';
import { API_BASE } from '../api/apiBase';
import { isDemoError, useRecordingOff } from '../hooks/useDemoConfig';
import { dashboardPath } from '../utils/dashboardPath';

const VIDEO_NEXT_MESSAGE = "Thanks for the responses. Please proceed to the video round when you're ready.";
const ASSESSMENT_SUBMITTED_MESSAGE = "Thanks for your responses. Your AI assessment has been submitted for review.";
const CHAT_COMPLETION_MESSAGES = [VIDEO_NEXT_MESSAGE, ASSESSMENT_SUBMITTED_MESSAGE];

function ChatInterviewPage() {
    const { interviewId } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [messages, setMessages] = useState([]); // Loaded from DB
    const [interviewMeta, setInterviewMeta] = useState(null);
    const [input, setInput] = useState('');
    const [warnings, setWarnings] = useState(0);
    const [isTerminated, setIsTerminated] = useState(false);
    const [terminationReason, setTerminationReason] = useState("");
    const [hasStarted, setHasStarted] = useState(searchParams.get('autostart') === '1'); // Skip start screen if coming from MCQ
    const [awaySeconds, setAwaySeconds] = useState(0);
    const [showEnforcement, setShowEnforcement] = useState(false);
    const [totalQuestions, setTotalQuestions] = useState(10); // Default, fetched from server
    const [quotaError, setQuotaError] = useState(null);
    const [unlockModalOpen, setUnlockModalOpen] = useState(false);
    const [sending, setSending] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);

    const enforcementTimer = useRef(null);
    const warningIssued = useRef(false);
    const token = localStorage.getItem('token');
    const { toast } = useToast();

    // Compute before hook so questionIndex is available — same value as the line ~252 declaration
    const aiQuestionCount = messages.filter(m => m.sender === 'ai').length;

    const recordingOff = useRecordingOff();
    useProctoringSnapshots({
        active:        hasStarted && !isTerminated && loaded,
        interviewId,
        round:         'chat',
        token,
        toast,
        questionIndex: aiQuestionCount > 0 ? aiQuestionCount - 1 : null, // the report counts questions from 0
    });

    const clearEnforcement = () => {
        setShowEnforcement(false);
        setAwaySeconds(0);
        warningIssued.current = false;
        if (enforcementTimer.current) {
            clearInterval(enforcementTimer.current);
            enforcementTimer.current = null;
        }
    };

    const handleTermination = (reason) => {
        setIsTerminated(true);
        setTerminationReason(reason);
        clearEnforcement();
        if (document.fullscreenElement) {
            document.exitFullscreen().catch(err => console.log(err));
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
                toast("Warning: Return to full-screen within 30 seconds.", 'warn');
                axios.post(API_BASE + '/cheat-warning', { interviewId }, {
                    headers: { Authorization: `Bearer ${token}` }
                }).catch(err => console.error('Failed to record warning', err));
            }
            if (seconds >= 30) {
                handleTermination("You did not return to full-screen within 30 seconds.");
            }
        }, 1000);
    };

    // Full Screen & Visibility Logic
    useEffect(() => {
        // Nobody is sent away over a page that has not loaded.
        if (!hasStarted || isTerminated || !loaded) return;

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
    }, [hasStarted, isTerminated, loaded, interviewId, token]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        const fetchDetails = async () => {
            try {
                const res = await axios.get(`${API_BASE}/interview/${interviewId}`, {
                    headers: { Authorization: `Bearer ${token}` }
                });

                const qCount = Number(res.data.questionCount ?? 0);
                setInterviewMeta(res.data.assignment
                    ? { ...res.data.assignment, videoQuestionCount: res.data.videoQuestionCount }
                    : null);
                setTotalQuestions(qCount);
                // Focus warnings are stored in the same list; as the last entry one would hide the question.
                const transcript = (res.data.chatTranscript || []).filter(message => message.type !== 'warning');
                setMessages(transcript);
                setWarnings(res.data.cheatWarnings || 0);
                setLoaded(true);
                const lastAiMessage = [...transcript].reverse().find(message => message.sender === 'ai');
                const chatCompleted = CHAT_COMPLETION_MESSAGES.includes(lastAiMessage?.text);

                // Check if MCQ is pending
                const mcqQuestions = res.data.mcqQuestions || [];
                const mcqCompleted = res.data.assignment?.mcqCompleted;
                if (mcqQuestions.length > 0 && !mcqCompleted) {
                    navigate(`/mcq/${interviewId}`);
                    return;
                }

                // If questionCount is 0, skip chat entirely
                if (qCount <= 0) {
                    const asgn = res.data.assignment;
                    if (Number(res.data.videoQuestionCount ?? 0) <= 0) {
                        navigate(asgn?.applicationId
                            ? (asgn.redirectRoute || `/candidate/interview-invite/${asgn.applicationId}`)
                            : `/report/${interviewId}`);
                    } else if (asgn?.applicationId && !asgn.videoRoundEnabled) {
                        navigate(asgn.redirectRoute || `/candidate/interview-invite/${asgn.applicationId}`);
                    } else if (asgn?.isMock && !asgn.videoRoundEnabled) {
                        navigate(`/report/${interviewId}`);
                    } else {
                        navigate(`/record/${interviewId}`);
                    }
                    return;
                }

                if (chatCompleted && Number(res.data.videoQuestionCount ?? 0) <= 0) {
                    navigate(res.data.assignment?.applicationId
                        ? (res.data.assignment.redirectRoute || `/candidate/interview-invite/${res.data.assignment.applicationId}`)
                        : `/report/${interviewId}`);
                }
            } catch (err) {
                console.error("Failed to load interview details", err);
                setLoadError(err.response?.data?.error || 'The server could not be reached. Check your connection and try again.');
            }
        };
        if (interviewId) {
            fetchDetails();
        }
    }, [interviewId, token, navigate, reloadKey]);

    const startInterview = () => {
        const fullscreenSupported = document.documentElement.requestFullscreen ||
            document.documentElement.webkitRequestFullscreen ||
            document.documentElement.mozRequestFullScreen ||
            document.documentElement.msRequestFullscreen;

        if (!fullscreenSupported) {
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
                    toast("Full screen is required to attempt the interview.", 'error');
                    console.error(err);
                });
        }
    };

    const sendMessage = async () => {
        if (!input.trim() || sending) return;
        const userMsg = { sender: 'user', text: input };
        setMessages(prev => [...prev, userMsg]);
        setInput('');
        setSending(true);

        try {
            const res = await axios.post(API_BASE + '/chat',
                { interviewId, message: userMsg.text },
                { headers: { Authorization: `Bearer ${token}` } }
            );
            setMessages(prev => [...prev, { sender: 'ai', text: res.data.reply }]);
            setQuotaError(null);
            if (res.data.complete && res.data.hasVideoRound === false) {
                if (document.fullscreenElement) {
                    document.exitFullscreen().catch(err => console.log(err));
                }
                navigate(res.data.nextRoute || (interviewMeta?.applicationId
                    ? (interviewMeta.redirectRoute || `/candidate/interview-invite/${interviewMeta.applicationId}`)
                    : `/report/${interviewId}`));
            }
        } catch (err) {
            console.error(err);
            // Roll back the user message so the candidate can retry
            setMessages(prev => prev.slice(0, -1));
            setInput(userMsg.text);
            if (isDemoError(err)) {
                // Not the candidate's own AI key, so the quota card would mislead.
                toast(err.response.data.error, 'error', 8000);
            } else if (err.response?.status === 429 || err.response?.data?.isQuotaLimit || err.response?.data?.quotaError) {
                setQuotaError({ isQuota: true, msg: err.response?.data?.error || '⚠️ Your AI API usage limit has been reached' });
            } else if (err.response?.status === 401 || err.response?.data?.isKeyInvalid) {
                setQuotaError({ isKeyInvalid: true, msg: err.response?.data?.error || '⚠️ Your AI API key is invalid or has expired' });
            } else {
                toast(err.response?.data?.error || 'Failed to get a response. Please try again.', 'error');
            }
        } finally {
            setSending(false);
        }
    };

    const nextRound = () => {
        if (interviewMeta?.applicationId && !interviewMeta.videoRoundEnabled) {
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            navigate(interviewMeta.redirectRoute || `/candidate/interview-invite/${interviewMeta.applicationId}`);
            return;
        }
        if (Number(interviewMeta?.videoQuestionCount ?? 0) <= 0) {
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            navigate(interviewMeta?.applicationId
                ? (interviewMeta.redirectRoute || `/candidate/interview-invite/${interviewMeta.applicationId}`)
                : `/report/${interviewId}`);
            return;
        }
        if (interviewMeta?.isMock && !interviewMeta.videoRoundEnabled) {
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            navigate(`/report/${interviewId}`);
            return;
        }
        // Keep fullscreen active — video round will detect it and start automatically
        navigate(`/record/${interviewId}`);
    };

    const aiMessageCount = aiQuestionCount; // already computed above before the proctoring hook

    // Track served question slot indices in sessionStorage so we can survive page refresh
    // and show the candidate which phase they're in (personal → technical → free generation).
    useEffect(() => {
        if (!interviewId || aiMessageCount === 0) return;
        const key = `iv_slots_${interviewId}`;
        const prev = JSON.parse(sessionStorage.getItem(key) || '[]');
        const current = Array.from({ length: aiMessageCount }, (_, i) => i);
        if (current.length > prev.length) sessionStorage.setItem(key, JSON.stringify(current));
    }, [aiMessageCount, interviewId]);

    const lastMessage = messages[messages.length - 1];
    const showProceed = lastMessage?.sender === 'ai' && CHAT_COMPLETION_MESSAGES.includes(lastMessage.text);
    const hasVideoRound = Number(interviewMeta?.videoQuestionCount ?? 0) > 0 && interviewMeta?.videoRoundEnabled !== false;
    const waitingForReview = Boolean(interviewMeta?.applicationId && !hasVideoRound);
    const mockNoVideo = Boolean(interviewMeta?.isMock && !hasVideoRound);

    if (loadError) {
        return (
            <div className="page start-overlay">
                <div style={{ textAlign: 'center', marginTop: '100px' }} role="alert">
                    <h2>The interview could not be loaded</h2>
                    <p>{loadError}</p>
                    <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', marginTop: 20 }}>
                        <button onClick={() => { setLoadError(''); setReloadKey(key => key + 1); }} className="primary-btn">Try again</button>
                        <button onClick={() => navigate(dashboardPath())} className="secondary-btn">Back to dashboard</button>
                    </div>
                </div>
            </div>
        );
    }

    if (!hasStarted) {
        return (
            <div className="page start-overlay">
                <div style={{ textAlign: 'center', marginTop: '100px' }}>
                    <h2>Ready to Start?</h2>
                    <p>This interview is proctored. You must remain in full-screen mode.</p>
                    <ul style={{ listStyle: 'none', padding: 0, color: '#666' }}>
                        <li>Do not switch tabs.</li>
                        <li>Do not exit full screen.</li>
                        <li>Warning at 10 seconds away.</li>
                        <li>Leaving for &gt; 30 seconds terminates the session.</li>
                        <li>{recordingOff
                            ? 'This is a demo: your camera and microphone are not used, and no picture or sound is recorded.'
                            : 'Camera snapshots are taken during the interview for the hiring team to review.'}</li>
                    </ul>
                    <button onClick={startInterview} className="primary-btn" style={{ fontSize: '1.2rem', padding: '15px 30px' }}>
                        Start Full-Screen Interview
                    </button>
                </div>
            </div>
        );
    }

    if (isTerminated) {
        return (
            <div className="page termination-overlay">
                <div style={{ textAlign: 'center', marginTop: '100px', color: 'red' }}>
                    <h1>Interview Terminated</h1>
                    <p style={{ fontSize: '1.2rem' }}>{terminationReason}</p>
                    <button onClick={() => navigate(dashboardPath())} className="secondary-btn" style={{ marginTop: '20px' }}>
                        Return to Dashboard
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="page chat-page">
            <div className={showEnforcement ? 'proctor-blur' : ''}>
                <div className="page-header">
                    <div>
                        <div className="eyebrow">Round one</div>
                        <h2 className="page-title">Technical interview</h2>
                        <p className="page-subtitle">Respond clearly and concisely. The AI interviewer may follow up for depth.</p>
                    </div>
                    <div className="topbar-actions">
                        <span className="status-pill">Messages: {aiMessageCount}/{totalQuestions}</span>
                        <span className={`warning-badge ${warnings > 0 ? 'active' : ''}`}>
                            Warnings: {warnings}
                        </span>
                    </div>
                </div>

                <div className="single-question-container">
                    {quotaError && (
                        <AiQuotaLimitAlert
                            isKeyInvalid={Boolean(quotaError.isKeyInvalid)}
                            customMessage={quotaError.msg}
                            provider={interviewMeta?.isMock ? 'Your Selected AI Provider' : 'AI Service'}
                            onOpenUnlockModal={() => setUnlockModalOpen(true)}
                            onRetry={quotaError.isKeyInvalid ? null : sendMessage}
                        />
                    )}
                    {!showProceed ? (
                        <>
                            <div className="progress-bar-container">
                                <div className="progress-bar" style={{ width: `${(aiMessageCount / totalQuestions) * 100}%` }}></div>
                            </div>

                            <div className="question-card">
                                <div className="question-header">
                                    <span className="question-number">Question {Math.min(aiMessageCount, totalQuestions)} of {totalQuestions}</span>
                                </div>
                                <div className="question-content">
                                    {messages.length > 0 ? (
                                        messages[messages.length - 1].sender === 'ai' ? (
                                            <FormattedText text={messages[messages.length - 1].text} />
                                        ) : (
                                            <div className="typing-indicator">
                                                <span>AI is reviewing your answer...</span>
                                                <div className="dots">
                                                    <div className="dot"></div><div className="dot"></div><div className="dot"></div>
                                                </div>
                                            </div>
                                        )
                                    ) : (
                                        <p>Loading interview...</p>
                                    )}
                                </div>
                            </div>
                        </>
                    ) : (
                        <div className="question-card success-card">
                            <div className="question-content" style={{ textAlign: 'center' }}>
                                <h2>Technical Round Complete</h2>
                                <p style={{ fontSize: '1rem', marginTop: '1rem', color: '#666' }}>
                                    {waitingForReview
                                        ? 'Your AI assessment has been submitted. The recruitment team will review it.'
                                        : mockNoVideo
                                            ? 'Great job! You have completed your mock interview. View your AI report below.'
                                            : 'Great job. You have completed the technical questions.'}
                                </p>
                                <button onClick={nextRound} className="primary-btn" style={{ marginTop: '2rem' }}>
                                    {waitingForReview ? 'Back to Interview Status' : mockNoVideo ? 'View Report' : hasVideoRound ? 'Proceed to Video Round' : 'Complete Assessment'}
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {!showProceed && (
                    <div className="chat-input-area">
                        <textarea
                            className="textarea"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            placeholder="Type your answer..."
                            aria-label="Your answer"
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    sendMessage();
                                }
                            }}
                        />
                        <button onClick={sendMessage} disabled={sending || !input.trim()} className="primary-btn">{sending ? 'Sending...' : 'Send'}</button>
                    </div>
                )}
            </div>

            {showEnforcement && !isTerminated && (
                <div className="enforcement-overlay">
                    <div className="enforcement-card">
                        <p className="enforcement-title">Full-screen required</p>
                        <p className="enforcement-subtitle">
                            Return to full-screen within 30 seconds to continue.
                        </p>
                        <div className="enforcement-countdown">
                            {Math.min(awaySeconds, 30)}
                        </div>
                        <button onClick={startInterview} className="primary-btn">
                            Re-enter Full Screen
                        </button>
                    </div>
                </div>
            )}

            <UnlockMockInterviewsModal
                isOpen={unlockModalOpen}
                onClose={() => setUnlockModalOpen(false)}
                onSuccess={() => {
                    setQuotaError(null);
                    toast('AI Provider updated! You can retry sending your response now.', 'success');
                }}
            />
        </div>
    );
}

export default ChatInterviewPage;
