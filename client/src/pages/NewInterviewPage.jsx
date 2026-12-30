import { useState, useEffect } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { openMedia } from '../utils/recording';
import { useRecordingOff } from '../hooks/useDemoConfig';
import { useToast } from '../hooks/useToast';
import SearchableDropdown from '../components/SearchableDropdown';
import QuestionUploader from '../components/QuestionUploader';
import Loader from '../components/Loader';
import rolesData from '../../Roles.json';
import techStackData from '../../Techstack.json';
import { Video } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import { API_BASE } from '../api/apiBase';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../utils/uploadLimits';

// An assigned interview fixes the setup of this form.
function readAssignment() {
    try {
        const assignment = JSON.parse(localStorage.getItem('assignmentContext'));
        if (!assignment) return null;
        const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : undefined);
        const { techStack } = assignment;
        return {
            ...assignment,
            techStack: typeof techStack === 'string' ? techStack.split(',').map((item) => item.trim()).filter(Boolean) : techStack,
            questionCount: count(assignment.questionCount),
            videoQuestionCount: count(assignment.videoQuestionCount),
        };
    } catch {
        localStorage.removeItem('assignmentContext');
        return null;
    }
}

function NewInterviewPage() {
    const [assignmentContext] = useState(readAssignment);
    const [jobRole, setJobRole] = useState(assignmentContext?.jobRole || '');
    const [techStack, setTechStack] = useState(assignmentContext?.techStack || []);
    const [experienceYears, setExperienceYears] = useState(assignmentContext?.experienceYears || '');
    const [questionCount, setQuestionCount] = useState(assignmentContext?.questionCount ?? 10);
    const [sampleQuestions, setSampleQuestions] = useState([]);
    const [chosenVideoCount, setVideoQuestionCount] = useState(assignmentContext?.videoQuestionCount);
    const recordingOff = useRecordingOff(); // the demo has no video round and no device check
    const videoQuestionCount = recordingOff ? 0 : chosenVideoCount ?? 5;
    const [skipChatChosen, setSkipChat] = useState(assignmentContext?.questionCount === 0);
    const skipChat = skipChatChosen && !recordingOff;
    const [resumeFile, setResumeFile] = useState(null);
    const [mediaStatus, setMediaStatus] = useState(null);
    const [starting, setStarting] = useState(false);
    const [storedResume, setStoredResume] = useState(null);
    const [useStored, setUseStored] = useState(false);
    const navigate = useNavigate();
    const { toast } = useToast();

    useEffect(() => {
        const fetchUser = async () => {
            const token = localStorage.getItem('token');
            try {
                const res = await axios.get(API_BASE + '/user', {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (res.data.resumeFileName) {
                    setStoredResume(res.data.resumeFileName);
                    setUseStored(true);
                }
            } catch (err) {
                console.error("Failed to fetch user profile", err);
            }
        };
        fetchUser();
    }, []);

    const checkMedia = async () => {
        setMediaStatus('checking');
        try {
            const stream = await openMedia({ video: true, audio: true });
            stream.getTracks().forEach(track => track.stop());
            setMediaStatus('success');
        } catch (err) {
            console.error(err);
            setMediaStatus('error');
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (!recordingOff && mediaStatus !== 'success') {
            toast('Please run the device check before starting the interview.', 'warn');
            return;
        }

        const formData = new FormData();
        formData.append('jobRole', jobRole);
        const techStackValue = Array.isArray(techStack) ? techStack.join(', ') : techStack;
        formData.append('techStack', techStackValue);
        formData.append('experienceYears', experienceYears);

        // LOGIC CONFIRMATION
        const finalQCount = skipChat ? 0 : questionCount;
        const normalizedChatCount = Number(finalQCount);
        const normalizedVideoCount = Number(videoQuestionCount);

        // If Skip Chat is checked, send 0 for chat questionCount
        formData.append('questionCount', String(normalizedChatCount));
        formData.append('videoQuestionCount', String(normalizedVideoCount));

        if (sampleQuestions.length > 0) {
            formData.append('sampleQuestions', JSON.stringify(sampleQuestions));
        }

        if (assignmentContext?.assignmentId) {
            formData.append('assignmentId', assignmentContext.assignmentId);
        }

        if (useStored && storedResume) {
            // No file needed, backend checks user profile
        } else if (resumeFile) {
            const isPdf = resumeFile.type === 'application/pdf' || resumeFile.name.toLowerCase().endsWith('.pdf');
            if (!isPdf) {
                toast('Only PDF files (.pdf) are allowed for resume uploads.', 'error');
                return;
            }
            formData.append('resume', resumeFile);
        } else if (!assignmentContext) {
            toast('Please upload a resume PDF or use your stored resume.', 'warn');
            return;
        }

        setStarting(true);
        try {
            const token = localStorage.getItem('token');
            const res = await axios.post(API_BASE + '/start',
                formData,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'multipart/form-data'
                    }
                }
            );
            localStorage.removeItem('assignmentContext');
            const interviewId = res.data.interviewId;
            const mcqQuestions = res.data.mcqQuestions ? JSON.parse(res.data.mcqQuestions) : [];
            
            if (mcqQuestions.length > 0) {
                navigate(`/mcq/${interviewId}`);
            } else if (normalizedChatCount > 0) {
                navigate(`/chat/${interviewId}`);
            } else if (normalizedVideoCount > 0) {
                navigate(`/record/${interviewId}`);
            } else {
                navigate(`/report/${interviewId}`);
            }
        } catch (err) {
            console.error(err);
            toast('Failed to start interview: ' + (err.response?.data?.error || err.message), 'error');
            setStarting(false);
        }
    };

    const statusClass = mediaStatus === 'success'
        ? 'status-pill success'
        : mediaStatus === 'error'
            ? 'status-pill error'
            : 'status-pill';

    const statusLabel = mediaStatus === 'checking'
        ? 'Checking devices...'
        : mediaStatus === 'success'
            ? 'Camera and mic ready'
            : mediaStatus === 'error'
                ? 'Camera or mic blocked'
                : 'Run device check';

    return (
        <div className="page">
            {starting && <Loader text="Starting interview session..." />}
            <PageHeader
                icon={Video}
                eyebrow="Session setup"
                title="New interview session"
                subtitle="Tell us the role you want to practice for and upload your resume so the questions feel real."
                actions={<span className="status-pill">Step 1 of 3</span>}
            />

            {assignmentContext && (
                <div className="panel assignment-summary">
                    <div>
                        <h2 className="panel-title">Recruiter instructions</h2>
                        <p className="panel-text">
                            This interview is pre-configured with role requirements and focus areas.
                        </p>
                    </div>
                    <div className="assignment-summary-grid">
                        {assignmentContext.experienceYears !== null && assignmentContext.experienceYears !== undefined && (
                            <div className="assignment-summary-item">
                                <div className="assignment-summary-label">Experience</div>
                                <div className="assignment-summary-value">
                                    {assignmentContext.experienceYears}+ years
                                </div>
                            </div>
                        )}
                        {assignmentContext.techStack?.length > 0 && (
                            <div className="assignment-summary-item">
                                <div className="assignment-summary-label">Tech stack</div>
                                <div className="assignment-summary-value">
                                    {assignmentContext.techStack.join(', ')}
                                </div>
                            </div>
                        )}
                        {assignmentContext.sampleQuestions?.length > 0 && (
                            <div className="assignment-summary-item full">
                                <div className="assignment-summary-label">Sample questions</div>
                                <ul className="assignment-question-list">
                                    {assignmentContext.sampleQuestions.map((question, index) => (
                                        <li key={index}>{question}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                </div>
            )}

            <form onSubmit={handleSubmit} className="form-card panel">
                <div className="form-group" role="group" aria-labelledby="interview-role">
                    <span className="label" id="interview-role">Target job role</span>
                    <SearchableDropdown
                        options={rolesData}
                        value={jobRole}
                        onChange={setJobRole}
                        placeholder="Senior Backend Engineer"
                        multiSelect={false}
                        disabled={!!assignmentContext}
                    />
                    {assignmentContext && (
                        <small className="help-text">Your recruiter has already set the role.</small>
                    )}
                </div>

                <div className="form-group" role="group" aria-labelledby="interview-stack">
                    <span className="label" id="interview-stack">Tech stack</span>
                    <SearchableDropdown
                        options={techStackData}
                        value={techStack}
                        onChange={setTechStack}
                        placeholder="React, Node.js, TypeScript"
                        multiSelect={true}
                        disabled={!!assignmentContext}
                    />
                </div>

                <div className="form-group">
                    <label className="label" htmlFor="interview-experience">Years of Experience</label>
                    <input
                            id="interview-experience"
                        className="input"
                        type="number"
                        min="0"
                        max="50"
                        value={experienceYears}
                        onChange={(e) => setExperienceYears(e.target.value)}
                        placeholder="e.g. 5"
                    />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                    <div className="form-group">
                        <label className="label" htmlFor="interview-chat-count">Chat Questions</label>
                        <input
                            id="interview-chat-count"
                            className="input"
                            type="number"
                            min="0"
                            max="20"
                            value={questionCount}
                            onChange={(e) => setQuestionCount(e.target.value)}
                            disabled={skipChat}
                            placeholder="e.g. 10"
                        />
                        <small className="help-text">Technical & Project screening (Text)</small>
                    </div>

                    {!recordingOff && (
                    <div className="form-group">
                        <label className="label" htmlFor="interview-video-count">Video Questions</label>
                        <input
                            id="interview-video-count"
                            className="input"
                            type="number"
                            min="0"
                            max="10"
                            value={videoQuestionCount}
                            onChange={(e) => setVideoQuestionCount(e.target.value)}
                            placeholder="e.g. 5"
                        />
                        <small className="help-text">Behavioral & Deep Dive (Video)</small>
                    </div>
                    )}
                </div>

                {!recordingOff && (
                <div className="form-group" style={{ marginBottom: '1.5rem' }}>
                    <label className="checkbox-label" style={{ fontWeight: 500 }}>
                        <input
                            type="checkbox"
                            checked={skipChat}
                            onChange={(e) => setSkipChat(e.target.checked)}
                        />
                        Skip Chat Round (Direct to Video Interview)
                    </label>
                </div>
                )}

                <div className="form-group" role="group" aria-labelledby="interview-questions">
                    <span className="label" id="interview-questions">Custom Questions (Practice Mode)</span>
                    <QuestionUploader
                        onQuestionsChange={setSampleQuestions}
                        initialQuestions={sampleQuestions}
                    />
                    <small className="help-text">
                        Want to practice specific questions? Upload them here.
                    </small>
                </div>

                <div className="form-group">
                    <label className="label" htmlFor="interview-resume">Resume (PDF, up to {MAX_UPLOAD_LABEL})</label>

                    {storedResume && (
                        <div className="resume-option">
                            <label className="checkbox-label">
                                <input
                                    type="checkbox"
                                    checked={useStored}
                                    onChange={(e) => setUseStored(e.target.checked)}
                                />
                                Use stored resume: <strong>{storedResume}</strong>
                            </label>
                        </div>
                    )}

                    {(!useStored || !storedResume) && (
                        <input
                            className="input"
                            type="file"
                            id="interview-resume"
                            accept=".pdf,application/pdf"
                            onChange={(e) => {
                                const f = e.target.files[0];
                                const isPdf = f && (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
                                const problem = f && (isPdf ? fileTooLargeMessage(f) : 'Only PDF files (.pdf) are allowed for resume uploads.');
                                if (problem) {
                                    toast(problem, 'error', 6000);
                                    e.target.value = '';
                                }
                                setResumeFile(f && !problem ? f : null);
                            }}
                            required={!storedResume && !assignmentContext}
                        />
                    )}
                    <small className="help-text">
                        {assignmentContext
                            ? 'Resume is optional for recruiter-assigned interviews.'
                            : 'Upload your resume so the interview can target real experience.'}
                    </small>
                </div>

                {!recordingOff && (
                <div className="form-group" role="group" aria-labelledby="interview-devices">
                    <span className="label" id="interview-devices">Device readiness</span>
                    <div className="controls">
                        <button type="button" onClick={checkMedia} className="secondary-btn">
                            Check camera and microphone
                        </button>
                        <span className={statusClass} role="status">{statusLabel}</span>
                    </div>
                </div>
                )}

                {recordingOff && <p className="help-text">This is a demo: your camera and microphone are not used, and no picture or sound is recorded.</p>}

                <div className="controls">
                    <button type="submit" className="primary-btn">Start interview</button>
                </div>
            </form >
        </div >
    );
}

export default NewInterviewPage;
