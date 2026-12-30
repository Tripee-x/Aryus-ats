import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { useToast } from '../hooks/useToast';
import { useProctoringSnapshots } from '../utils/proctoringSnapshots';
import { useRecordingOff } from '../hooks/useDemoConfig';
import { API_BASE } from '../api/apiBase';
import { dashboardPath } from '../utils/dashboardPath';

function MCQInterviewPage() {
    const { interviewId } = useParams();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const [questions, setQuestions] = useState([]);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [answers, setAnswers] = useState({}); // { questionIndex: selectedOptionIndex }
    const [interviewMeta, setInterviewMeta] = useState(null);
    const [hasStarted, setHasStarted] = useState(searchParams.get('autostart') === '1');
    const [isTerminated, setIsTerminated] = useState(false);
    const [terminationReason, setTerminationReason] = useState("");
    const [warnings, setWarnings] = useState(0);
    const [awaySeconds, setAwaySeconds] = useState(0);
    const [showEnforcement, setShowEnforcement] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);

    const enforcementTimer = useRef(null);
    const warningIssued = useRef(false);
    const token = localStorage.getItem('token');
    const { toast } = useToast();

    const recordingOff = useRecordingOff();
    useProctoringSnapshots({
        active:        hasStarted && !isTerminated && questions.length > 0,
        interviewId,
        round:         'mcq',
        token,
        toast,
        questionIndex: currentIndex,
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
        axios.post(`${API_BASE}/interview/${interviewId}/skip`, { reason }, {
            headers: { Authorization: `Bearer ${token}` }
        }).catch(err => console.error('Failed to mark interview incomplete', err));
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

    useEffect(() => {
        // Nobody is sent away over a page that has not loaded.
        if (!hasStarted || isTerminated || !questions.length) return;

        const evaluateState = () => {
            const fullscreenSupported = document.documentElement.requestFullscreen ||
                document.documentElement.webkitRequestFullscreen ||
                document.documentElement.mozRequestFullScreen ||
                document.documentElement.msRequestFullscreen;

            const isHidden = document.hidden;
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
    }, [hasStarted, isTerminated, questions.length, interviewId, token]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        const fetchDetails = async () => {
            try {
                const res = await axios.get(`${API_BASE}/interview/${interviewId}`, {
                    headers: { Authorization: `Bearer ${token}` }
                });

                const mcqQs = res.data.mcqQuestions || [];
                setQuestions(mcqQs);
                setInterviewMeta(res.data.assignment || null);

                // If already completed or no questions, move to next round
                if (res.data.assignment?.mcqCompleted || mcqQs.length === 0) {
                    const chatCount = Number(res.data.questionCount ?? 0);
                    const videoCount = Number(res.data.videoQuestionCount ?? 0);
                    if (chatCount > 0) navigate(`/chat/${interviewId}?autostart=1`);
                    else if (videoCount > 0 && res.data.assignment?.videoRoundEnabled !== false) navigate(`/record/${interviewId}`);
                    else navigate(res.data.assignment?.applicationId
                        ? (res.data.assignment.redirectRoute || `/candidate/interview-invite/${res.data.assignment.applicationId}`)
                        : `/report/${interviewId}`);
                    return;
                }
            } catch (err) {
                console.error("Failed to load MCQ details", err);
                setLoadError(err.response?.data?.error || 'The server could not be reached. Check your connection and try again.');
            }
        };
        if (interviewId) {
            fetchDetails();
        }
    }, [interviewId, token, navigate, reloadKey]);

    const startAssessment = () => {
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
                    toast("Full screen is required to attempt the assessment.", 'error');
                    console.error(err);
                });
        }
    };

    const handleOptionSelect = (optIndex) => {
        setAnswers({ ...answers, [currentIndex]: optIndex });
    };

    const handleNext = () => {
        if (currentIndex < questions.length - 1) {
            setCurrentIndex(currentIndex + 1);
        } else {
            submitResults();
        }
    };

    const submitResults = async () => {
        setIsSubmitting(true);
        try {
            const selectedOptions = questions.map((_, i) => (Number.isInteger(answers[i]) ? answers[i] : null));
            try {
                await axios.post(`${API_BASE}/mcq/submit`, {
                    interviewId,
                    selectedOptions
                }, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                toast('Assessment submitted successfully', 'success');
            } catch (submitErr) {
                if (submitErr?.response?.status === 409) {
                    // Already graded (e.g. a retried request after a lost response) — the
                    // round is done, so continue the flow exactly like a fresh success.
                    toast('Your answers were already submitted.', 'info');
                } else {
                    throw submitErr;
                }
            }

            const chatCount = Number(interviewMeta?.questionCount ?? 0);
            const videoCount = Number(interviewMeta?.videoQuestionCount ?? 0);
            if (chatCount > 0) {
                // Stay in fullscreen — chat page will auto-start
                navigate(`/chat/${interviewId}?autostart=1`);
            } else if (videoCount > 0 && interviewMeta?.videoRoundEnabled !== false) {
                // Keep fullscreen active — video round will detect it and start automatically
                navigate(`/record/${interviewId}`);
            } else {
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                navigate(interviewMeta?.applicationId
                    ? (interviewMeta.redirectRoute || `/candidate/interview-invite/${interviewMeta.applicationId}`)
                    : `/report/${interviewId}`);
            }
        } catch (err) {
            console.error(err);
            toast(err.response?.data?.error || 'Failed to submit results', 'error', 6000);
        } finally {
            setIsSubmitting(false);
        }
    };

    if (loadError) {
        return (
            <div className="page start-overlay">
                <div style={{ textAlign: 'center', marginTop: '100px' }} role="alert">
                    <h2>The assessment could not be loaded</h2>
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
                    <div className="eyebrow">Technical Assessment</div>
                    <h2>Multiple Choice Questions</h2>
                    <p>This assessment is proctored. You must remain in full-screen mode.</p>
                    <ul style={{ listStyle: 'none', padding: 0, color: '#666', margin: '20px 0' }}>
                        <li>{questions.length ? `${questions.length} questions in total` : 'Loading questions...'}</li>
                        <li>Do not switch tabs or windows</li>
                        <li>Do not exit full screen</li>
                        <li>{recordingOff
                            ? 'This is a demo: your camera and microphone are not used, and no picture or sound is recorded.'
                            : 'Camera snapshots are taken during the assessment for the hiring team to review.'}</li>
                    </ul>
                    <button onClick={startAssessment} disabled={!questions.length} className="primary-btn" style={{ fontSize: '1.2rem', padding: '15px 30px' }}>
                        Start Assessment
                    </button>
                </div>
            </div>
        );
    }

    if (isTerminated) {
        return (
            <div className="page termination-overlay">
                <div style={{ textAlign: 'center', marginTop: '100px', color: 'red' }}>
                    <h1>Assessment Terminated</h1>
                    <p style={{ fontSize: '1.2rem' }}>{terminationReason}</p>
                    <button onClick={() => navigate(dashboardPath())} className="secondary-btn" style={{ marginTop: '20px' }}>
                        Return to Dashboard
                    </button>
                </div>
            </div>
        );
    }

    const currentQuestion = questions[currentIndex];
    const progress = questions.length ? ((currentIndex + 1) / questions.length) * 100 : 0;

    return (
        <div className="page chat-page">
            <div className={showEnforcement ? 'proctor-blur' : ''}>
                <div className="page-header">
                    <div>
                        <div className="eyebrow">Round One</div>
                        <h2 className="page-title">Technical MCQ</h2>
                        <p className="page-subtitle">Select the most appropriate answer for each question.</p>
                    </div>
                    <div className="topbar-actions">
                        <span className="status-pill">Question: {currentIndex + 1}/{questions.length}</span>
                        <span className={`warning-badge ${warnings > 0 ? 'active' : ''}`}>
                            Warnings: {warnings}
                        </span>
                    </div>
                </div>

                <div className="single-question-container">
                    <div className="progress-bar-container">
                        <div className="progress-bar" style={{ width: `${progress}%` }}></div>
                    </div>

                    <div className="question-card" style={{ padding: '40px' }}>
                        {currentQuestion ? (
                            <>
                                <div className="question-header" style={{ marginBottom: '24px' }}>
                                    <span className="question-number" style={{ fontSize: '1.1rem', color: '#4f46e5', fontWeight: 600 }}>Question {currentIndex + 1}</span>
                                </div>
                                <h3 style={{ fontSize: '1.4rem', lineHeight: '1.6', color: '#1f2937', marginBottom: '32px' }}>
                                    {currentQuestion.question}
                                </h3>
                                <div role="radiogroup" aria-label="Answers" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '16px' }}>
                                    {currentQuestion.options.map((opt, i) => (
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={answers[currentIndex] === i}
                                            key={i}
                                            onClick={() => handleOptionSelect(i)}
                                            style={{
                                                width: '100%',
                                                textAlign: 'left',
                                                font: 'inherit',
                                                padding: '20px 24px',
                                                borderRadius: '12px',
                                                border: answers[currentIndex] === i ? '2px solid #4f46e5' : '1px solid #e5e7eb',
                                                background: answers[currentIndex] === i ? '#eef2ff' : '#fff',
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '16px',
                                                transition: 'all 0.2s',
                                                boxShadow: answers[currentIndex] === i ? '0 4px 6px -1px rgba(79, 70, 229, 0.1)' : 'none'
                                            }}
                                        >
                                            <div style={{
                                                width: '24px',
                                                height: '24px',
                                                borderRadius: '50%',
                                                border: '2px solid',
                                                borderColor: answers[currentIndex] === i ? '#4f46e5' : '#d1d5db',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                background: answers[currentIndex] === i ? '#4f46e5' : 'transparent',
                                                color: '#fff',
                                                fontSize: '0.8rem',
                                                flexShrink: 0
                                            }}>
                                                {answers[currentIndex] === i ? '✓' : ''}
                                            </div>
                                            <span style={{ 
                                                fontSize: '1rem', 
                                                color: answers[currentIndex] === i ? '#1e1b4b' : '#374151',
                                                fontWeight: answers[currentIndex] === i ? 600 : 400
                                            }}>
                                                {opt}
                                            </span>
                                        </button>
                                    ))}
                                </div>

                                <div style={{ marginTop: '40px', display: 'flex', justifyContent: 'flex-end' }}>
                                    <button 
                                        onClick={handleNext} 
                                        className="primary-btn" 
                                        disabled={answers[currentIndex] === undefined || isSubmitting}
                                        style={{ minWidth: '160px', padding: '14px 28px' }}
                                    >
                                        {isSubmitting ? 'Submitting...' : (currentIndex === questions.length - 1 ? 'Finish Assessment' : 'Next Question')}
                                    </button>
                                </div>
                            </>
                        ) : (
                            <p>Loading question...</p>
                        )}
                    </div>
                </div>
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
                        <button onClick={startAssessment} className="primary-btn">
                            Re-enter Full Screen
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

export default MCQInterviewPage;
