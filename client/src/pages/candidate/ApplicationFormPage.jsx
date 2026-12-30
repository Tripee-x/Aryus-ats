import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { useToast } from '../../hooks/useToast';
import { RecordingOffError, openMedia } from '../../utils/recording';
import useDemoConfig from '../../hooks/useDemoConfig';
import { readStoredUser } from '../../utils/storedUser';
import { MAX_REQUEST_BYTES, MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import {
    ArrowLeft,
    ArrowRight,
    Check,
    CheckCircle2,
    Plus,
    Trash2,
    UploadCloud,
    FileText,
    User,
    Briefcase,
    HelpCircle,
    ClipboardCheck,
    Camera,
    RotateCw,
    AlertTriangle,
    Loader2,
    ExternalLink,
    Building2,
    MapPin,
    ShieldCheck,
} from 'lucide-react';

const steps = [
    { label: 'Resume', icon: FileText },
    { label: 'Personal', icon: User },
    { label: 'Professional', icon: Briefcase },
    { label: 'Questions', icon: HelpCircle },
    { label: 'Review', icon: ClipboardCheck },
];

// Room for the typed answers, which travel in the same request as the files.
const FORM_TEXT_BYTES = 64 * 1024;

const emptyExperienceEntry = () => ({ company: '', role: '', duration: '', location: '', description: '' });
const emptyEducationEntry = () => ({ institution: '', degree: '', fieldOfStudy: '', year: '', grade: '' });
const emptyProjectEntry = () => ({ name: '', technologies: '', description: '' });

// ─── Style Constants (Our Light Theme: Ats Green Brand Action & Crisp Backgrounds) ───
const inputCls = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-900 text-xs sm:text-sm outline-none focus:border-[#4a7c3f] focus:ring-2 focus:ring-[#4a7c3f]/15 transition-all placeholder:text-slate-400';
const textareaCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-900 text-xs sm:text-sm outline-none focus:border-[#4a7c3f] focus:ring-2 focus:ring-[#4a7c3f]/15 transition-all placeholder:text-slate-400 resize-vertical';
const selectCls = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-900 text-xs sm:text-sm outline-none focus:border-[#4a7c3f] focus:ring-2 focus:ring-[#4a7c3f]/15 transition-all cursor-pointer';
const labelCls = 'block text-xs font-semibold text-slate-700 mb-1.5';
const btnBase = 'inline-flex items-center justify-center gap-1.5 font-bold rounded-xl transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed border shadow-xs';
const btnPrimary = `${btnBase} h-10 px-5 text-xs bg-[#4a7c3f] hover:bg-[#3d6834] text-white border-transparent`;
const btnSecondary = `${btnBase} h-10 px-4 text-xs bg-white border-slate-200 hover:border-slate-300 text-slate-700 hover:bg-slate-50`;
const btnSuccess = `${btnBase} h-10 px-6 text-xs bg-[#4a7c3f] hover:bg-[#3d6834] text-white border-transparent`;

export default function ApplicationFormPage() {
    const { id: jobId } = useParams();
    const navigate = useNavigate();
    const { toast } = useToast();
    const { loaded: demoKnown, recordingOff } = useDemoConfig();
    const selfieRequired = !recordingOff; // the demo never uses the camera
    const [step, setStep] = useState(0);
    const [job, setJob] = useState(null);
    const [jobError, setJobError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [parsing, setParsing] = useState(false);
    const [file, setFile] = useState(null);
    const [fileError, setFileError] = useState('');
    const pickedFileRef = useRef(false);
    const [fileNote, setFileNote] = useState('');
    const [resumeMode, setResumeMode] = useState('upload');
    const [resumeOptions, setResumeOptions] = useState([]);
    const [selectedResumeKey, setSelectedResumeKey] = useState('');

    // ── Live Camera Selfie States ──
    const [photoData, setPhotoData] = useState(null);
    const [photoBlob, setPhotoBlob] = useState(null);
    const [cameraActive, setCameraActive] = useState(false);
    const [cameraError, setCameraError] = useState('');
    const videoRef = useRef(null);
    const streamRef = useRef(null);

    const startCamera = async () => {
        setCameraError('');
        try {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(t => t.stop());
            }
            const stream = await openMedia({
                video: {
                    facingMode: 'user',
                    width: { ideal: 640 },
                    height: { ideal: 480 }
                },
                audio: false
            });
            streamRef.current = stream;
            setCameraActive(true);
        } catch (err) {
            console.error('Camera access error:', err);
            setCameraError(err instanceof RecordingOffError ? err.message : err.name === 'NotAllowedError'
                ? 'Camera access was denied. Please allow camera permissions in your browser to take a live selfie.'
                : 'Unable to access your camera. Please ensure a working webcam is connected and enabled.');
            setCameraActive(false);
        }
    };

    const stopCamera = () => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        setCameraActive(false);
    };

    const capturePhoto = () => {
        if (!videoRef.current) return;
        const video = videoRef.current;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d');
        // Mirror horizontally for natural selfie view
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        setPhotoData(dataUrl);

        canvas.toBlob((blob) => {
            if (blob) setPhotoBlob(blob);
        }, 'image/jpeg', 0.9);

        stopCamera();
    };

    const retakePhoto = () => {
        setPhotoData(null);
        setPhotoBlob(null);
        startCamera();
    };

    useEffect(() => {
        if (cameraActive && videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(console.error);
        }
    }, [cameraActive]);

    useEffect(() => {
        return () => {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(t => t.stop());
            }
        };
    }, []);

    const [form, setForm] = useState({
        fullName: '', email: '', phone: '', location: '', linkedIn: '', github: '',
        totalExperience: '', currentCompany: '', currentCTC: '', expectedCTC: '',
        noticePeriod: '', workAuthorization: '',
        experienceEntries: [emptyExperienceEntry()],
        educationEntries: [emptyEducationEntry()],
        projectEntries: [emptyProjectEntry()],
        answers: []
    });

    const [dbFilledStatus, setDbFilledStatus] = useState({ hasExp: false, hasEdu: false, hasProj: false, allFilled: false });

    useEffect(() => {
        let active = true;
        apiClient.get(`/jobs/${jobId}`).then(res => {
            if (!active) return;
            setJob(res.data);
            const rawQuestions = safeParseJSON(res.data.screeningQuestions);
            const questions = (Array.isArray(rawQuestions) ? rawQuestions : []).map(q => {
                if (typeof q === 'string') {
                    return { question: q, type: 'text', required: true, answer: '' };
                }
                const questionText = typeof q === 'object' && q !== null
                    ? (q.question || q.text || q.label || q.title || String(q || ''))
                    : String(q || '');
                return {
                    question: questionText,
                    type: q?.type || 'text',
                    required: q?.required !== false,
                    answer: ''
                };
            }).filter(q => q.question.trim());
            setForm(f => ({ ...f, answers: questions }));
        }).catch(err => {
            if (!active) return;
            setJobError(err.response?.status === 404
                ? 'This job is no longer available.'
                : (err.response?.data?.error || 'The job could not be loaded. Please check your connection and try again.'));
        });

        Promise.all([
            apiClient.get('/user'),
            apiClient.get('/applications/my')
        ]).then(([userRes, applicationsRes]) => {
            if (!active) return;
            const u = userRes.data;
            const existingApplication = (applicationsRes.data || []).find((application) => application.jobId === jobId);
            if (existingApplication) {
                navigate(`/jobs/${jobId}`, { replace: true, state: { appliedJobId: jobId, alreadyApplied: true, applicationId: existingApplication.id } });
                return;
            }

            const dbHasExp = Array.isArray(u.experiences) && u.experiences.some(e => e.company || e.role);
            const dbHasEdu = Array.isArray(u.educations) && u.educations.some(e => e.institution || e.degree);
            const dbHasProj = Array.isArray(u.projects) && u.projects.some(p => p.name);
            const allFilled = dbHasExp && dbHasEdu && dbHasProj;

            setDbFilledStatus({ hasExp: dbHasExp, hasEdu: dbHasEdu, hasProj: dbHasProj, allFilled });

            setForm(f => ({
                ...f,
                fullName: f.fullName || u.name || '',
                email: f.email || u.email || '',
                phone: f.phone || u.phone || '',
                location: f.location || u.location || '',
                linkedIn: f.linkedIn || u.linkedIn || '',
                github: f.github || u.github || '',
                ...(dbHasExp ? { experienceEntries: normalizeExperienceEntries(u.experiences) } : {}),
                ...(dbHasEdu ? { educationEntries: normalizeEducationEntries(u.educations) } : {}),
                ...(dbHasProj ? { projectEntries: normalizeProjectEntries(u.projects) } : {})
            }));
            const options = buildResumeOptions(u, applicationsRes.data || []);
            setResumeOptions(options);
            // A file picked while this was loading stays the chosen resume.
            if (options.length > 0 && !pickedFileRef.current) {
                setResumeMode('existing');
                setSelectedResumeKey(options[0].key);
                applyResumeData(options[0], setForm, { skipExp: dbHasExp, skipEdu: dbHasEdu, skipProj: dbHasProj });

                if (allFilled) {
                    toast('Your details were filled in from your profile.', 'success', 4000);
                } else {
                    parseSavedResume(options[0], { skipExp: dbHasExp, skipEdu: dbHasEdu, skipProj: dbHasProj });
                }
            }
        }).catch(() => {
            if (active) toast('Your saved profile could not be loaded. You can still fill in the form yourself.', 'warn', 6000);
        });
        return () => { active = false; };
    }, [jobId]); // eslint-disable-line react-hooks/exhaustive-deps -- load once per job

    const parseSavedResume = async (option, skipOptions = {}) => {
        if (!option) return;
        const skipExp = skipOptions.skipExp ?? dbFilledStatus.hasExp;
        const skipEdu = skipOptions.skipEdu ?? dbFilledStatus.hasEdu;
        const skipProj = skipOptions.skipProj ?? dbFilledStatus.hasProj;

        if (skipExp && skipEdu && skipProj) {
            return;
        }

        setParsing(true);
        try {
            const res = await apiClient.post('/applications/parse-saved-resume', {
                sourceType: option.sourceType,
                sourceId: option.sourceId,
                resumeUrl: option.url,
                resumeText: option.resumeText
            });
            if (res.data) {
                hydrateFromResumeData(res.data, setForm, { skipExp, skipEdu, skipProj });
                if (res.data.fromDatabase) {
                    toast('Details loaded from your saved profile.', 'info', 3000);
                }
            }
        } catch (err) {
            console.error('[parseSavedResume] Error parsing saved resume:', err);
            toast(err.response?.data?.error || 'Could not read this resume. Fill in the details yourself.', 'warn', 5000);
        } finally {
            setParsing(false);
        }
    };

    const handleChange = (field, value) => setForm(f => ({ ...f, [field]: value }));

    const updateAnswer = (idx, value) => {
        setForm(f => {
            const answers = [...f.answers];
            answers[idx] = { ...answers[idx], answer: value };
            return { ...f, answers };
        });
    };

    const updateArrayEntry = (field, index, key, value) => {
        setForm((current) => {
            const next = [...current[field]];
            next[index] = { ...next[index], [key]: value };
            return { ...current, [field]: next };
        });
    };

    const addArrayEntry = (field, factory) => {
        setForm((current) => ({ ...current, [field]: [...current[field], factory()] }));
    };

    const removeArrayEntry = (field, index, factory) => {
        setForm((current) => {
            const next = current[field].filter((_, itemIndex) => itemIndex !== index);
            return { ...current, [field]: next.length ? next : [factory()] };
        });
    };

    const handleResumeUpload = async (e) => {
        const selected = e.target.files[0];
        e.target.value = '';
        if (!selected) return;
        setFileError('');
        setFileNote('');

        const isPdf = selected.type === 'application/pdf' || selected.name.toLowerCase().endsWith('.pdf');
        if (!isPdf) {
            setFileError('Only PDF files can be uploaded as a resume.');
            setFile(null);
            return;
        }
        const tooLarge = fileTooLargeMessage(selected);
        if (tooLarge) {
            setFileError(tooLarge);
            setFile(null);
            return;
        }

        setResumeMode('upload');
        setSelectedResumeKey('');
        pickedFileRef.current = true;
        setFile(selected);

        // Check which sections are ALREADY filled in the form / database
        const hasExp = cleanExperienceEntries(form.experienceEntries).length > 0;
        const hasEdu = cleanEducationEntries(form.educationEntries).length > 0;
        const hasProj = cleanProjectEntries(form.projectEntries).length > 0;

        // If all 3 sections are already filled in DB/form, skip parsing completely!
        if (hasExp && hasEdu && hasProj) {
            setFileNote('Your profile details are kept as they are.');
            return;
        }

        setParsing(true);
        try {
            const fd = new FormData();
            fd.append('resume', selected);
            const res = await apiClient.post('/applications/parse-resume', fd, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            hydrateFromResumeData(res.data, setForm, { skipExp: hasExp, skipEdu: hasEdu, skipProj: hasProj });
            setFileNote('Empty fields were filled in from this file. Please check them.');
        } catch (err) {
            console.error('Resume parse failed:', err);
            setFileNote('Its details could not be read automatically, so please fill in the next steps yourself.');
            toast(err.response?.data?.error || 'The resume is attached, but its details could not be read.', 'warn', 6000);
        } finally {
            setParsing(false);
        }
    };

    const handleResumeModeChange = (mode) => {
        setResumeMode(mode);
        if (mode === 'upload') { setSelectedResumeKey(''); return; }
        setFile(null);
        const nextOption = resumeOptions[0];
        if (nextOption) {
            setSelectedResumeKey(nextOption.key);
            applyResumeData(nextOption, setForm);
            parseSavedResume(nextOption);
        }
    };

    const handleExistingResumeSelect = (key) => {
        setSelectedResumeKey(key);
        setFile(null);
        const selectedOption = resumeOptions.find((option) => option.key === key);
        if (selectedOption) {
            applyResumeData(selectedOption, setForm);
            parseSavedResume(selectedOption);
        }
    };

    // The resume and the photo travel in one request, so they share the limit.
    const filesTooLarge = () => {
        const total = (resumeMode === 'upload' && file ? file.size : 0) + (photoBlob?.size || 0);
        if (total + FORM_TEXT_BYTES <= MAX_REQUEST_BYTES) return false;
        setStep(0);
        setFileError(`The resume and photo together are over the ${MAX_UPLOAD_LABEL} limit. Please choose a smaller resume.`);
        return true;
    };

    const handleSubmit = async () => {
        if (selfieRequired && !photoData && !photoBlob) {
            setStep(0);
            toast('This application needs a selfie. Please take your photo before submitting.', 'warn', 6000);
            return;
        }
        if (filesTooLarge()) return;

        const missingRequired = getMissingRequiredAnswers(form.answers);
        if (missingRequired.length > 0) {
            setStep(3);
            toast(`Please answer mandatory screening question${missingRequired.length > 1 ? 's' : ''}: ${missingRequired.map(q => q.question).join(', ')}`, 'warn', 6000);
            return;
        }

        setSubmitting(true);
        try {
            const formData = new FormData();
            formData.append('jobId', jobId);
            formData.append('fullName', form.fullName);
            formData.append('email', form.email);
            formData.append('phone', form.phone);
            formData.append('location', form.location);
            formData.append('linkedIn', form.linkedIn);
            formData.append('github', form.github);
            formData.append('totalExperience', form.totalExperience);
            formData.append('currentCompany', form.currentCompany);
            formData.append('currentCTC', form.currentCTC);
            formData.append('expectedCTC', form.expectedCTC);
            formData.append('noticePeriod', form.noticePeriod);
            formData.append('workAuthorization', form.workAuthorization);
            formData.append('experienceDetails', JSON.stringify(cleanExperienceEntries(form.experienceEntries)));
            formData.append('educationDetails', JSON.stringify(cleanEducationEntries(form.educationEntries)));
            formData.append('projectDetails', JSON.stringify(cleanProjectEntries(form.projectEntries)));
            formData.append('questionnaireAnswers', JSON.stringify(form.answers));
            if (resumeMode === 'upload' && file) formData.append('resume', file);
            if (resumeMode === 'existing') {
                const selectedOption = resumeOptions.find((option) => option.key === selectedResumeKey);
                if (selectedOption?.sourceType === 'application') {
                    formData.append('resumeSourceType', 'application');
                    formData.append('resumeSourceId', selectedOption.sourceId);
                } else {
                    formData.append('resumeSourceType', 'profile');
                }
            }
            if (photoBlob) {
                formData.append('photo', photoBlob, 'selfie.jpg');
            } else if (photoData) {
                formData.append('photo', photoData);
            }
            await apiClient.post('/applications', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
            navigate('/jobs', { state: { appliedJobId: jobId, justApplied: true } });
        } catch (err) {
            if (err.response?.data?.error === 'You have already applied for this job.') {
                navigate(`/jobs/${jobId}`, { replace: true, state: { appliedJobId: jobId, alreadyApplied: true } });
                return;
            }
            toast(err.response?.data?.error || 'Failed to submit application', 'error', 6000);
        }
        setSubmitting(false);
    };

    // Staff can open this address too, but an application belongs to a candidate account.
    const blockedReason = readStoredUser().role === 'candidate' ? jobError : 'You are signed in with a staff account. Sign in as a candidate to apply for this job.';
    if (blockedReason) return (
        <div className="min-h-screen bg-[#f8fafb] pt-28 pb-20 px-4 flex items-start justify-center">
            <div role="alert" className="max-w-md w-full bg-white border border-[#dbe2ea] rounded-2xl p-8 text-center">
                <h1 className="text-base font-bold text-[#0d2352] mb-2">This application cannot be opened</h1>
                <p className="text-sm text-slate-600 mb-5">{blockedReason}</p>
                <Link to="/jobs" className={`${btnPrimary} !text-white`}>Browse open jobs</Link>
            </div>
        </div>
    );

    if (!job) return (
        <div className="min-h-screen bg-[#f8fafb] pt-28 pb-20 flex items-center justify-center">
            <div className="flex flex-col items-center gap-2.5">
                <Loader2 className="w-7 h-7 text-[#0d2352] animate-spin" />
                <span className="text-xs font-medium text-slate-500">Loading application...</span>
            </div>
        </div>
    );

    const companyName = job.company?.name || job.createdBy?.companyName || '';

    return (
        <div className="min-h-screen bg-[#fbfaf6] pt-3 sm:pt-4 pb-12">
            <div className="max-w-3xl mx-auto px-4 sm:px-6">

                {/* ── Compact Navigation & Job Header Bar ── */}
                <div className="flex items-center justify-between gap-3 mb-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <button
                            onClick={() => navigate(`/jobs/${jobId}`)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 px-3 py-1.5 rounded-xl border border-[#dbe2ea] shadow-xs transition-all cursor-pointer shrink-0"
                        >
                            <ArrowLeft size={13} />
                            <span>Back</span>
                        </button>
                        <div className="min-w-0">
                            <h1 className="text-sm sm:text-base font-bold text-[#0d2352] truncate">
                                Apply for {job.title}
                            </h1>
                        </div>
                        {companyName && (
                            <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-[#e5f4e2] text-[#2e5924] border border-[#d7e0d9] shrink-0">
                                {companyName}
                            </span>
                        )}
                    </div>

                    <span className="text-[11px] font-bold text-[#2e5924] bg-[#e5f4e2] px-2.5 py-1 rounded-lg border border-[#d7e0d9] shrink-0">
                        Step {step + 1} of {steps.length}
                    </span>
                </div>

                {/* ── Compact Stepper Bar ── */}
                <div className="bg-white border border-[#dbe2ea] rounded-xl px-4 py-2.5 shadow-xs mb-3">
                    <div className="flex items-center">
                        {steps.map((s, i) => {
                            const isCompleted = i < step;
                            const isCurrent = i === step;

                            return (
                                <div key={i} className={`flex items-center ${i < steps.length - 1 ? 'flex-1' : ''}`}>
                                    <div className="flex items-center gap-2">
                                        <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold transition-all shrink-0 ${
                                            isCompleted
                                                ? 'bg-[#4a7c3f] text-white'
                                                : isCurrent
                                                ? 'bg-[#4a7c3f] text-white ring-3 ring-[#4a7c3f]/20'
                                                : 'bg-slate-100 text-slate-400 border border-slate-200'
                                        }`}>
                                            {isCompleted ? <Check size={12} strokeWidth={3} /> : i + 1}
                                        </div>
                                        <span className={`text-xs font-semibold whitespace-nowrap hidden sm:inline-block ${
                                            isCurrent ? 'text-[#4a7c3f] font-bold' : isCompleted ? 'text-[#2e5924]' : 'text-slate-400'
                                        }`}>
                                            {s.label}
                                        </span>
                                    </div>
                                    {i < steps.length - 1 && (
                                        <div className={`flex-1 h-[2px] mx-2.5 transition-all ${
                                            isCompleted ? 'bg-[#4a7c3f]' : 'bg-slate-200'
                                        }`} />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* ── Main Step Content Card ── */}
                <div className="bg-white border border-[#dbe2ea] rounded-2xl p-5 sm:p-7 shadow-xs">

                    {/* ── Step 0: Resume & Selfie ── */}
                    {step === 0 && (
                        <div>
                            <div className="mb-4">
                                <h2 className="text-base font-bold text-slate-900 tracking-tight">Select or Upload Resume</h2>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Attach your resume to automatically extract and pre-fill your experience, education, and skills.
                                </p>
                            </div>

                            {/* Mode Toggle Pills */}
                            {resumeOptions.length > 0 && (
                                <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 mb-4">
                                    <button
                                        type="button"
                                        onClick={() => handleResumeModeChange('existing')}
                                        className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                                            resumeMode === 'existing'
                                                ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80'
                                                : 'text-slate-500 hover:text-slate-700'
                                        }`}
                                    >
                                        Saved Resumes ({resumeOptions.length})
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleResumeModeChange('upload')}
                                        className={`px-4 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                                            resumeMode === 'upload'
                                                ? 'bg-white text-slate-900 shadow-xs border border-slate-200/80'
                                                : 'text-slate-500 hover:text-slate-700'
                                        }`}
                                    >
                                        Upload New Resume
                                    </button>
                                </div>
                            )}

                            {/* Existing Saved Resumes */}
                            {resumeMode === 'existing' && resumeOptions.length > 0 && (
                                <div className="space-y-2.5">
                                    <div className="flex items-center justify-between">
                                        <span className={labelCls}>Choose from previous applications or profile</span>
                                        <span className="text-[11px] text-slate-400 font-medium">
                                            {resumeOptions.length} available
                                        </span>
                                    </div>

                                    {/* Scrollable list so all resumes from the lot are easily accessible */}
                                    <div className="grid gap-2.5 max-h-72 overflow-y-auto pr-1">
                                        {resumeOptions.map((option) => {
                                            const isSelected = selectedResumeKey === option.key;
                                            return (
                                                <label
                                                    key={option.key}
                                                    className={`relative flex items-start gap-3.5 px-4 py-3 rounded-xl border cursor-pointer transition-all ${
                                                        isSelected
                                                            ? 'border-[#4a7c3f] bg-[#f4faf5] ring-1 ring-[#4a7c3f]'
                                                            : 'border-slate-200 bg-white hover:border-slate-300'
                                                    }`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="savedResume"
                                                        checked={isSelected}
                                                        onChange={() => handleExistingResumeSelect(option.key)}
                                                        className="sr-only peer"
                                                    />
                                                    <div className={`peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-[#4a7c3f] w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 transition-all ${
                                                        isSelected
                                                            ? 'border-[#4a7c3f] bg-[#4a7c3f]'
                                                            : 'border-slate-300 bg-white'
                                                    }`}>
                                                        {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center justify-between gap-2 flex-wrap">
                                                            <div className="flex items-center gap-2 min-w-0">
                                                                <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                                                                    {option.fileName || 'Resume.pdf'}
                                                                </span>
                                                                {option.isMostRecent && (
                                                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-[#e5f4e2] text-[#2e5924] border border-[#d7e0d9]">
                                                                        Most Recent
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {option.url && (
                                                                <a
                                                                    href={option.url}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    onClick={e => e.stopPropagation()}
                                                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2e5924] hover:underline shrink-0"
                                                                >
                                                                    <span>Preview</span>
                                                                    <ExternalLink size={11} />
                                                                </a>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-2 mt-1 text-xs text-slate-600 font-medium flex-wrap">
                                                            <span>{option.label}</span>
                                                            {option.companyName && (
                                                                <>
                                                                    <span className="text-slate-300">•</span>
                                                                    <span className="text-slate-500">{option.companyName}</span>
                                                                </>
                                                            )}
                                                            {option.dateFormatted && (
                                                                <>
                                                                    <span className="text-slate-300">•</span>
                                                                    <span className="text-slate-400 text-[11px]">{option.dateFormatted}</span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </div>
                                                </label>
                                            );
                                        })}
                                    </div>

                                    {parsing && (
                                        <div className="mt-3 flex items-center gap-2 px-3.5 py-2 bg-[#f4faf5] text-[#2e5924] border border-[#d7e0d9] rounded-xl text-xs font-semibold">
                                            <Loader2 size={13} className="animate-spin text-[#4a7c3f]" />
                                            <span>Extracting profile information from resume...</span>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Upload New Resume */}
                            {resumeMode === 'upload' && (
                                <div>
                                    <label htmlFor="resume-file" className={labelCls}>
                                        Upload Resume <span className="text-rose-500">*</span>
                                    </label>
                                    <div className="relative border-2 border-dashed border-slate-300 hover:border-slate-400 rounded-2xl p-8 sm:p-10 text-center bg-slate-50/50 transition-colors cursor-pointer group focus-within:ring-2 focus-within:ring-[#4a7c3f]">
                                        <UploadCloud size={36} className="text-slate-400 mx-auto mb-3 group-hover:text-slate-600 transition-colors" />
                                        <div className="text-xs sm:text-sm text-slate-800 font-semibold mb-1">
                                            Click to select or drag and drop your PDF resume
                                        </div>
                                        <div className="text-xs text-slate-400">PDF only, up to {MAX_UPLOAD_LABEL}</div>
                                        <input
                                            id="resume-file"
                                            type="file"
                                            accept=".pdf,application/pdf"
                                            onChange={handleResumeUpload}
                                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        />

                                        {parsing && (
                                            <div className="mt-5 inline-flex items-center gap-2 px-3.5 py-2 bg-blue-50 text-[#0d2352] border border-blue-200 rounded-xl text-xs font-semibold">
                                                <Loader2 size={13} className="animate-spin" />
                                                <span>Parsing resume details...</span>
                                            </div>
                                        )}

                                        {file && !parsing && (
                                            <div className="mt-5 inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-semibold">
                                                <Check size={14} className="text-emerald-600 shrink-0" />
                                                <span className="min-w-0 [overflow-wrap:anywhere] text-left">{file.name} attached. {fileNote}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}

                            {fileError && (
                                <div role="alert" className="mt-3 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                                    <AlertTriangle size={15} className="text-red-500 shrink-0 mt-0.5" />
                                    <span className="min-w-0 [overflow-wrap:anywhere]">{fileError}</span>
                                </div>
                            )}

                            {/* ── Selfie: not in the demo, where any visitor could see it ── */}
                            {demoKnown && !recordingOff && (
                            <div className="mt-8 pt-6 border-t border-slate-200">
                                <div className="flex items-start justify-between mb-4 gap-3 flex-wrap">
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <Camera size={16} className="text-[#4a7c3f]" />
                                            <h3 className="text-sm font-bold text-slate-900">
                                                Selfie <span className="text-rose-500">*</span>
                                            </h3>
                                        </div>
                                        <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                                            The hiring team sees this photo with your application.
                                        </p>
                                    </div>
                                    {photoData && (
                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-[#e5f4e2] text-[#2e5924] border border-[#d7e0d9] shrink-0">
                                            <CheckCircle2 size={13} className="text-[#4a7c3f]" />
                                            Photo added
                                        </span>
                                    )}
                                </div>

                                {cameraError && (
                                    <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                                        <AlertTriangle size={15} className="text-red-500 shrink-0 mt-0.5" />
                                        <span>{cameraError}</span>
                                    </div>
                                )}

                                {/* State 1: Photo already captured */}
                                {photoData ? (
                                    <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center gap-5">
                                        <div className="relative w-28 h-28 rounded-xl overflow-hidden border border-slate-200 shadow-xs shrink-0 bg-slate-200">
                                            <img src={photoData} alt="Live selfie" className="w-full h-full object-cover" />
                                            <div className="absolute top-1.5 right-1.5 bg-[#4a7c3f] text-white w-5 h-5 rounded-full flex items-center justify-center text-[10px] shadow-xs">
                                                <Check size={11} strokeWidth={3} />
                                            </div>
                                        </div>
                                        <div className="flex-1 text-center sm:text-left">
                                            <div className="text-xs sm:text-sm font-bold text-slate-900 mb-1">
                                                Photo taken
                                            </div>
                                            <p className="text-xs text-slate-500 mb-3 leading-relaxed">
                                                It will be sent with your application.
                                            </p>
                                            <button
                                                type="button"
                                                onClick={retakePhoto}
                                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                                            >
                                                <RotateCw size={12} />
                                                <span>Retake Photo</span>
                                            </button>
                                        </div>
                                    </div>
                                ) : cameraActive ? (
                                    /* State 2: Camera active */
                                    <div className="bg-slate-900 rounded-2xl p-4 flex flex-col items-center">
                                        <div className="relative w-full max-w-sm aspect-4/3 rounded-xl overflow-hidden bg-black shadow-inner">
                                            <video
                                                ref={videoRef}
                                                autoPlay
                                                playsInline
                                                muted
                                                className="w-full h-full object-cover scale-x-[-1]"
                                            />
                                            {/* Subtle Guide Frame */}
                                            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                                                <div className="w-40 h-52 border-2 border-dashed border-white/60 rounded-[50%]" />
                                            </div>
                                            <div className="absolute top-3 left-3 bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1">
                                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                                Live
                                            </div>
                                        </div>
                                        <p className="text-xs text-slate-300 mt-3 text-center">
                                            Center your face inside the frame and click Capture Photo.
                                        </p>
                                        <div className="flex items-center gap-3 mt-4">
                                            <button
                                                type="button"
                                                onClick={capturePhoto}
                                                className="px-4 py-2 rounded-xl bg-[#4a7c3f] hover:bg-[#3d6834] text-white font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs"
                                            >
                                                <Camera size={14} />
                                                <span>Capture Photo</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={stopCamera}
                                                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
                                            >
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    /* State 3: Prompt to open camera */
                                    <div className="border border-[#dbe2ea] bg-[#f4faf5] rounded-2xl p-6 sm:p-7 text-center">
                                        <div className="w-11 h-11 mx-auto rounded-xl bg-white border border-[#dbe2ea] text-[#4a7c3f] flex items-center justify-center text-lg mb-3 shadow-xs">
                                            <Camera size={20} />
                                        </div>
                                        <div className="font-bold text-slate-900 text-xs sm:text-sm mb-1">Take a selfie</div>
                                        <p className="text-xs text-slate-500 max-w-md mx-auto mb-4 leading-relaxed">
                                            Your browser will ask for permission to use the camera. The photo is only sent when you submit the application.
                                        </p>
                                        <button
                                            type="button"
                                            onClick={startCamera}
                                            className={`${btnPrimary} text-xs px-5 py-2`}
                                        >
                                            <Camera size={14} />
                                            <span>Open Camera & Take Selfie</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                            )}
                        </div>
                    )}

                    {/* ── Step 1: Personal Details ── */}
                    {step === 1 && (
                        <div>
                            <div className="mb-6">
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">Personal Details</h2>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Confirm your contact information so recruiters can reach out.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                                <label className="block">
                                    <span className={labelCls}>Full Name</span>
                                    <input className={inputCls} value={form.fullName} onChange={e => handleChange('fullName', e.target.value)} placeholder="e.g. Rahul Sharma" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>Email address</span>
                                    <input className={inputCls} type="email" value={form.email} onChange={e => handleChange('email', e.target.value)} placeholder="rahul@example.com" />
                                </label>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                                <label className="block">
                                    <span className={labelCls}>Phone Number</span>
                                    <input className={inputCls} value={form.phone} onChange={e => handleChange('phone', e.target.value)} placeholder="+91 98765 43210" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>Location (City, Country)</span>
                                    <input className={inputCls} value={form.location} onChange={e => handleChange('location', e.target.value)} placeholder="e.g. Bengaluru, India" />
                                </label>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <label className="block">
                                    <span className={labelCls}>LinkedIn Profile</span>
                                    <input className={inputCls} value={form.linkedIn} onChange={e => handleChange('linkedIn', e.target.value)} placeholder="https://linkedin.com/in/username" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>GitHub / Portfolio</span>
                                    <input className={inputCls} value={form.github} onChange={e => handleChange('github', e.target.value)} placeholder="https://github.com/username" />
                                </label>
                            </div>
                        </div>
                    )}

                    {/* ── Step 2: Professional Details ── */}
                    {step === 2 && (
                        <div>
                            <div className="mb-6">
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">Professional Background</h2>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Provide compensation expectations, employment status, and detailed career history.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                                <label className="block">
                                    <span className={labelCls}>Total Experience (years)</span>
                                    <input className={inputCls} type="number" step="0.1" min="0" value={form.totalExperience} onChange={e => handleChange('totalExperience', e.target.value)} placeholder="e.g. 3.5" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>Current / Most Recent Company</span>
                                    <input className={inputCls} value={form.currentCompany} onChange={e => handleChange('currentCompany', e.target.value)} placeholder="e.g. Acme Corp" />
                                </label>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
                                <label className="block">
                                    <span className={labelCls}>Current CTC (LPA)</span>
                                    <input className={inputCls} type="number" step="0.01" min="0" inputMode="decimal" value={form.currentCTC} onChange={e => handleChange('currentCTC', e.target.value)} placeholder="e.g. 12.5" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>Expected CTC (LPA)</span>
                                    <input className={inputCls} type="number" step="0.01" min="0" inputMode="decimal" value={form.expectedCTC} onChange={e => handleChange('expectedCTC', e.target.value)} placeholder="e.g. 16.0" />
                                </label>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
                                <label className="block">
                                    <span className={labelCls}>Notice Period</span>
                                    <input className={inputCls} value={form.noticePeriod} onChange={e => handleChange('noticePeriod', e.target.value)} placeholder="e.g. Immediate / 30 days" />
                                </label>
                                <label className="block">
                                    <span className={labelCls}>Work Authorization</span>
                                    <select className={selectCls} value={form.workAuthorization} onChange={e => handleChange('workAuthorization', e.target.value)}>
                                        <option value="">Select authorization...</option>
                                        <option value="citizen">Citizen</option>
                                        <option value="permanent_resident">Permanent Resident</option>
                                        <option value="work_visa">Work Visa</option>
                                        <option value="need_sponsorship">Need Sponsorship</option>
                                    </select>
                                </label>
                            </div>

                            <RepeatableSection
                                title="Work Experience"
                                description="Add your relevant work history. Automatically populated from your resume if available."
                                items={form.experienceEntries}
                                onAdd={() => addArrayEntry('experienceEntries', emptyExperienceEntry)}
                                onRemove={(index) => removeArrayEntry('experienceEntries', index, emptyExperienceEntry)}
                                renderItem={(entry, index) => (
                                    <div className="space-y-3">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <label className="block"><span className={labelCls}>Company</span><input className={inputCls} value={entry.company} onChange={e => updateArrayEntry('experienceEntries', index, 'company', e.target.value)} placeholder="Company name" /></label>
                                            <label className="block"><span className={labelCls}>Role / Designation</span><input className={inputCls} value={entry.role} onChange={e => updateArrayEntry('experienceEntries', index, 'role', e.target.value)} placeholder="Job title" /></label>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <label className="block"><span className={labelCls}>Duration</span><input className={inputCls} value={entry.duration} onChange={e => updateArrayEntry('experienceEntries', index, 'duration', e.target.value)} placeholder="e.g. Jan 2022 - Present" /></label>
                                            <label className="block"><span className={labelCls}>Location</span><input className={inputCls} value={entry.location} onChange={e => updateArrayEntry('experienceEntries', index, 'location', e.target.value)} placeholder="e.g. Bengaluru, India" /></label>
                                        </div>
                                        <label className="block">
                                            <span className={labelCls}>Description / Responsibilities</span>
                                            <textarea className={textareaCls} rows={2} value={entry.description} onChange={e => updateArrayEntry('experienceEntries', index, 'description', e.target.value)} placeholder="Key responsibilities and achievements..." />
                                        </label>
                                    </div>
                                )}
                            />

                            <RepeatableSection
                                title="Education"
                                description="Degrees, colleges, certifications, or relevant academic qualifications."
                                items={form.educationEntries}
                                onAdd={() => addArrayEntry('educationEntries', emptyEducationEntry)}
                                onRemove={(index) => removeArrayEntry('educationEntries', index, emptyEducationEntry)}
                                renderItem={(entry, index) => (
                                    <div className="space-y-3">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <label className="block"><span className={labelCls}>Institution / University</span><input className={inputCls} value={entry.institution} onChange={e => updateArrayEntry('educationEntries', index, 'institution', e.target.value)} placeholder="University name" /></label>
                                            <label className="block"><span className={labelCls}>Degree</span><input className={inputCls} value={entry.degree} onChange={e => updateArrayEntry('educationEntries', index, 'degree', e.target.value)} placeholder="e.g. B.Tech / M.S." /></label>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                            <label className="block"><span className={labelCls}>Field of Study</span><input className={inputCls} value={entry.fieldOfStudy} onChange={e => updateArrayEntry('educationEntries', index, 'fieldOfStudy', e.target.value)} placeholder="e.g. Computer Science" /></label>
                                            <label className="block"><span className={labelCls}>Year</span><input className={inputCls} value={entry.year} onChange={e => updateArrayEntry('educationEntries', index, 'year', e.target.value)} placeholder="e.g. 2023" /></label>
                                            <label className="block"><span className={labelCls}>Grade / CGPA</span><input className={inputCls} value={entry.grade} onChange={e => updateArrayEntry('educationEntries', index, 'grade', e.target.value)} placeholder="e.g. 8.5 / 10" /></label>
                                        </div>
                                    </div>
                                )}
                            />

                            <RepeatableSection
                                title="Projects"
                                description="Highlight relevant software or engineering projects."
                                items={form.projectEntries}
                                onAdd={() => addArrayEntry('projectEntries', emptyProjectEntry)}
                                onRemove={(index) => removeArrayEntry('projectEntries', index, emptyProjectEntry)}
                                renderItem={(entry, index) => (
                                    <div className="space-y-3">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <label className="block"><span className={labelCls}>Project Title</span><input className={inputCls} value={entry.name} onChange={e => updateArrayEntry('projectEntries', index, 'name', e.target.value)} placeholder="Project name" /></label>
                                            <label className="block"><span className={labelCls}>Technologies</span><input className={inputCls} value={entry.technologies} onChange={e => updateArrayEntry('projectEntries', index, 'technologies', e.target.value)} placeholder="React, Node.js, PostgreSQL" /></label>
                                        </div>
                                        <label className="block">
                                            <span className={labelCls}>Description</span>
                                            <textarea className={textareaCls} rows={2} value={entry.description} onChange={e => updateArrayEntry('projectEntries', index, 'description', e.target.value)} placeholder="Overview of what you built..." />
                                        </label>
                                    </div>
                                )}
                            />
                        </div>
                    )}

                    {/* ── Step 3: Screening Questions ── */}
                    {step === 3 && (
                        <div>
                            <div className="mb-6">
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">Screening Questions</h2>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Please answer these role-specific questions provided by the hiring team.
                                </p>
                            </div>

                            {form.answers.length === 0 ? (
                                <div className="text-center py-8 bg-slate-50 border border-slate-200 rounded-xl">
                                    <p className="text-xs text-slate-500">No additional screening questions are required for this role.</p>
                                </div>
                            ) : form.answers.map((a, i) => (
                                <div key={i} className="mb-5 bg-slate-50/60 border border-slate-200 rounded-xl p-4">
                                    <div className="flex items-center justify-between gap-3 mb-2">
                                        <label htmlFor={`screening-${i}`} className="text-xs sm:text-sm font-semibold text-slate-800">{i + 1}. {a.question}</label>
                                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border shrink-0 ${
                                            a.required === false
                                                ? 'bg-slate-100 border-slate-200 text-slate-500'
                                                : 'bg-rose-50 border-rose-200 text-rose-700'
                                        }`}>
                                            {a.required === false ? 'Optional' : 'Required'}
                                        </span>
                                    </div>
                                    {a.type === 'yes_no' ? (
                                        <select id={`screening-${i}`} className={selectCls} value={a.answer} onChange={e => updateAnswer(i, e.target.value)} required={a.required !== false}>
                                            <option value="">Select option...</option>
                                            <option value="yes">Yes</option>
                                            <option value="no">No</option>
                                        </select>
                                    ) : (
                                        <textarea id={`screening-${i}`} className={textareaCls} value={a.answer} onChange={e => updateAnswer(i, e.target.value)} rows={3} placeholder="Your answer here..." required={a.required !== false} />
                                    )}
                                </div>
                            ))}
                        </div>
                    )}

                    {/* ── Step 4: Application Review ── */}
                    {step === 4 && (
                        <div>
                            <div className="mb-6">
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">Review Application</h2>
                                <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                                    Please verify all submitted details before finalizing your application.
                                </p>
                            </div>

                            <div className="space-y-4">
                                <ReviewSection title="Candidate Profile">
                                    <ReviewRow label="Resume Attachment" value={getSelectedResumeLabel({ resumeMode, file, resumeOptions, selectedResumeKey })} />
                                    {photoData && (
                                        <div className="flex justify-between items-center gap-4 py-2.5">
                                            <span className="text-xs text-slate-500">Live Selfie</span>
                                            <img src={photoData} alt="Selfie" className="w-10 h-10 rounded-lg object-cover border border-slate-200 shadow-xs" />
                                        </div>
                                    )}
                                    <ReviewRow label="Full Name" value={form.fullName} />
                                    <ReviewRow label="Email Address" value={form.email} />
                                    <ReviewRow label="Phone Number" value={form.phone} />
                                    <ReviewRow label="Location" value={form.location} />
                                    {form.linkedIn && <ReviewRow label="LinkedIn" value={form.linkedIn} />}
                                    {form.github && <ReviewRow label="GitHub / Portfolio" value={form.github} />}
                                </ReviewSection>

                                <ReviewSection title="Professional Background">
                                    <ReviewRow label="Total Experience" value={form.totalExperience ? `${form.totalExperience} years` : '—'} />
                                    <ReviewRow label="Current / Last Company" value={form.currentCompany || '—'} />
                                    <ReviewRow label="Current CTC" value={form.currentCTC ? `${form.currentCTC} LPA` : '—'} />
                                    <ReviewRow label="Expected CTC" value={form.expectedCTC ? `${form.expectedCTC} LPA` : '—'} />
                                    <ReviewRow label="Notice Period" value={form.noticePeriod || '—'} />
                                    <ReviewRow label="Work Authorization" value={form.workAuthorization || '—'} />
                                </ReviewSection>

                                <ReviewSection title="Experience & Education Summary">
                                    <ReviewRow label="Work History Entries" value={`${cleanExperienceEntries(form.experienceEntries).length} record(s)`} />
                                    <ReviewRow label="Education Entries" value={`${cleanEducationEntries(form.educationEntries).length} record(s)`} />
                                    <ReviewRow label="Projects" value={`${cleanProjectEntries(form.projectEntries).length} record(s)`} />
                                </ReviewSection>

                                <ReviewSection title="Screening Question Answers">
                                    {form.answers.length === 0 ? (
                                        <p className="text-xs text-slate-400 py-2">No screening questions for this job.</p>
                                    ) : form.answers.map((answer, index) => (
                                        <div key={index} className="py-2.5 border-b border-slate-100 last:border-b-0">
                                            <div className="flex items-start justify-between gap-3 mb-1">
                                                <div className="text-xs font-semibold text-slate-800">{index + 1}. {answer.question}</div>
                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md border shrink-0 ${
                                                    answer.required === false
                                                        ? 'bg-slate-100 border-slate-200 text-slate-500'
                                                        : 'bg-rose-50 border-rose-200 text-rose-700'
                                                }`}>
                                                    {answer.required === false ? 'Optional' : 'Required'}
                                                </span>
                                            </div>
                                            <div className="text-xs text-slate-600 whitespace-pre-wrap">{answer.answer || 'Not answered'}</div>
                                        </div>
                                    ))}
                                </ReviewSection>
                            </div>
                        </div>
                    )}

                    {/* ── Step Navigation Bar ── */}
                    <div className="flex items-center justify-between mt-8 pt-6 border-t border-slate-200">
                        {step > 0 ? (
                            <button
                                type="button"
                                className={btnSecondary}
                                onClick={() => setStep(s => s - 1)}
                            >
                                <ArrowLeft size={14} />
                                <span>Back</span>
                            </button>
                        ) : <div />}

                        {step < steps.length - 1 ? (
                            <button
                                type="button"
                                className={btnPrimary}
                                onClick={() => {
                                    if (step === 0 && filesTooLarge()) return;
                                    const missingRequired = step === 3 ? getMissingRequiredAnswers(form.answers) : [];
                                    if (missingRequired.length > 0) {
                                        toast(`Please answer mandatory screening question${missingRequired.length > 1 ? 's' : ''}: ${missingRequired.map(q => q.question).join(', ')}`, 'warn', 6000);
                                        return;
                                    }
                                    setStep(s => s + 1);
                                }}
                                disabled={step === 0 && (!hasResumeSelection({ resumeMode, file, selectedResumeKey }) || parsing || (selfieRequired && !photoData))}
                            >
                                <span>Continue</span>
                                <ArrowRight size={14} />
                            </button>
                        ) : (
                            <button
                                type="button"
                                className={btnSuccess}
                                onClick={handleSubmit}
                                disabled={submitting}
                            >
                                {submitting ? (
                                    <>
                                        <Loader2 size={14} className="animate-spin" />
                                        <span>Submitting Application...</span>
                                    </>
                                ) : (
                                    <>
                                        <Check size={14} strokeWidth={3} />
                                        <span>Submit Application</span>
                                    </>
                                )}
                            </button>
                        )}
                    </div>

                </div>

            </div>
        </div>
    );
}

function RepeatableSection({ title, description, items, onAdd, onRemove, renderItem }) {
    return (
        <div className="mt-6 pt-5 border-t border-slate-200">
            <div className="flex items-start justify-between mb-3">
                <div>
                    <div className="font-bold text-slate-900 text-xs sm:text-sm">{title}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{description}</div>
                </div>
                <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 shadow-xs cursor-pointer transition-all"
                    onClick={onAdd}
                >
                    <Plus size={12} />
                    <span>Add Entry</span>
                </button>
            </div>
            <div className="space-y-3">
                {items.map((item, index) => (
                    <div key={`${title}-${index}`} className="border border-slate-200 rounded-xl p-4 bg-slate-50/60">
                        <div className="flex items-center justify-between mb-3 pb-2 border-b border-slate-200/60">
                            <div className="text-xs font-bold text-slate-600">{title} #{index + 1}</div>
                            {items.length > 1 && (
                                <button
                                    type="button"
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                                    onClick={() => onRemove(index)}
                                >
                                    <Trash2 size={12} />
                                    <span>Remove</span>
                                </button>
                            )}
                        </div>
                        {renderItem(item, index)}
                    </div>
                ))}
            </div>
        </div>
    );
}

function ReviewRow({ label, value }) {
    return (
        <div className="flex justify-between items-center gap-4 py-2 border-b border-slate-100 last:border-b-0">
            <span className="text-xs text-slate-500">{label}</span>
            <span className="text-xs font-semibold text-slate-900 text-right">{value || '—'}</span>
        </div>
    );
}

function ReviewSection({ title, children }) {
    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2.5">{title}</h3>
            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-xs">
                {children}
            </div>
        </div>
    );
}

function buildResumeOptions(user, applications) {
    const options = [];
    const seenUrls = new Set();
    const seenIds  = new Set();

    // 1. Process application resumes (sorted by createdAt desc from server)
    (applications || []).forEach((app) => {
        if (!app.resumeUrl && !app.resumeText && !app.resumeFileName) return;

        // Skip exact duplicate files/applications
        if (app.resumeUrl && seenUrls.has(app.resumeUrl)) return;
        if (seenIds.has(`app:${app.id}`)) return;

        if (app.resumeUrl) seenUrls.add(app.resumeUrl);
        seenIds.add(`app:${app.id}`);

        const appDate = app.createdAt ? new Date(app.createdAt) : new Date(0);
        const companyName = app.job?.company?.name || app.job?.createdBy?.companyName || app.companyName || '';

        options.push({
            key: `application:${app.id}`,
            sourceType: 'application',
            sourceId: app.id,
            date: appDate,
            dateFormatted: app.createdAt ? formatISTDate(app.createdAt, { month: 'short', day: 'numeric', year: 'numeric' }) : '',
            label: app.job?.title || 'Application Resume',
            companyName: companyName,
            description: companyName ? `Used for ${app.job?.title || 'Role'} at ${companyName}` : `Used for ${app.job?.title || 'a previous role'}`,
            fileName: app.resumeFileName || 'Resume.pdf',
            url: app.resumeViewerUrl || app.resumeUrl,
            resumeHash: app.resumeHash || null,
            resumeText: app.resumeText || null,
            parsedResume: parseStoredJSON(app.parsedResume, null),
            fallbackFields: {
                name: user?.name,
                email: user?.email,
                phone: user?.phone,
                location: user?.location,
                linkedIn: user?.linkedIn,
                github: user?.github,
                totalYearsExperience: app.totalExperience,
                currentCompany: app.currentCompany,
                currentCTC: app.currentCTC,
                expectedCTC: app.expectedCTC,
                noticePeriod: app.noticePeriod,
                workAuthorization: app.workAuthorization,
                experience: parseStoredJSON(app.experienceDetails, app.currentCompany ? [{ company: app.currentCompany }] : []),
                education: parseStoredJSON(app.educationDetails, []),
                projects: parseStoredJSON(app.projectDetails, [])
            }
        });
    });

    // 2. Add profile resume if exists and not duplicate
    if (user?.resumeText || user?.resumeUrl || user?.resumeFileName) {
        const profileUrl = user.resumeViewerUrl || user.resumeUrl;
        if (!profileUrl || !seenUrls.has(profileUrl)) {
            const userDate = user.updatedAt ? new Date(user.updatedAt) : (user.createdAt ? new Date(user.createdAt) : new Date(0));
            options.push({
                key: 'profile',
                sourceType: 'profile',
                sourceId: null,
                date: userDate,
                dateFormatted: user.updatedAt ? formatISTDate(user.updatedAt, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Profile',
                label: 'Profile Resume',
                companyName: '',
                description: 'Saved on your candidate profile',
                fileName: user.resumeFileName || 'Profile resume.pdf',
                url: profileUrl,
                resumeHash: user.resumeHash || null,
                resumeText: user.resumeText || null,
                parsedResume: parseStoredJSON(user.parsedResume, null),
                fallbackFields: {
                    name: user.name,
                    email: user.email,
                    phone: user.phone,
                    location: user.location,
                    linkedIn: user.linkedIn,
                    github: user.github,
                    totalYearsExperience: user.totalExperience || user.totalYearsExperience || '',
                    currentCompany: user.currentCompany || '',
                    currentCTC: user.currentCTC || '',
                    expectedCTC: user.expectedCTC || '',
                    noticePeriod: user.noticePeriod || '',
                    workAuthorization: user.workAuthorization || '',
                    experience: (Array.isArray(user.experiences) && user.experiences.length) ? user.experiences : parseStoredJSON(user.experienceDetails, []),
                    education: (Array.isArray(user.educations) && user.educations.length) ? user.educations : parseStoredJSON(user.educationDetails, []),
                    projects: (Array.isArray(user.projects) && user.projects.length) ? user.projects : parseStoredJSON(user.projectDetails, [])
                }
            });
        }
    }

    // 3. Sort options by date descending (most recent first)
    options.sort((a, b) => (b.date?.getTime?.() || 0) - (a.date?.getTime?.() || 0));

    // 4. Mark top one as most recent
    if (options.length > 0) {
        options[0].isMostRecent = true;
    }

    return options;
}

function firstValue(...values) {
    return String(values.find((value) => value != null && value !== '') ?? '');
}

function hydrateFromResumeData(parsed, setForm, skipOptions = {}) {
    if (!parsed) return;
    const { skipExp = false, skipEdu = false, skipProj = false } = skipOptions;

    setForm((current) => {
        const hasCurrentExp = skipExp || cleanExperienceEntries(current.experienceEntries).length > 0;
        const hasCurrentEdu = skipEdu || cleanEducationEntries(current.educationEntries).length > 0;
        const hasCurrentProj = skipProj || cleanProjectEntries(current.projectEntries).length > 0;

        return {
            ...current,
            fullName: current.fullName || parsed.name || '',
            email: current.email || parsed.email || '',
            phone: current.phone || parsed.phone || '',
            location: current.location || parsed.location || '',
            linkedIn: current.linkedIn || parsed.linkedIn || '',
            github: current.github || parsed.github || '',
            totalExperience: current.totalExperience || firstValue(parsed.totalYearsExperience, parsed.totalExperience),
            currentCompany: current.currentCompany || parsed.currentCompany || (parsed.experience && parsed.experience[0]?.company) || '',
            currentCTC: current.currentCTC || (parsed.currentCTC != null && parsed.currentCTC !== '' ? String(parsed.currentCTC) : ''),
            expectedCTC: current.expectedCTC || (parsed.expectedCTC != null && parsed.expectedCTC !== '' ? String(parsed.expectedCTC) : ''),
            noticePeriod: current.noticePeriod || parsed.noticePeriod || '',
            workAuthorization: current.workAuthorization || parsed.workAuthorization || '',
            experienceEntries: hasCurrentExp ? current.experienceEntries : normalizeExperienceEntries(parsed.experience),
            educationEntries: hasCurrentEdu ? current.educationEntries : normalizeEducationEntries(parsed.education),
            projectEntries: hasCurrentProj ? current.projectEntries : normalizeProjectEntries(parsed.projects)
        };
    });
}

function applyResumeData(option, setForm, skipOptions = {}) {
    const parsed = option?.parsedResume && typeof option.parsedResume === 'object' ? option.parsedResume : {};
    const fallback = option?.fallbackFields || {};
    const { skipExp = false, skipEdu = false, skipProj = false } = skipOptions;

    setForm((current) => {
        const hasCurrentExp = skipExp || cleanExperienceEntries(current.experienceEntries).length > 0;
        const hasCurrentEdu = skipEdu || cleanEducationEntries(current.educationEntries).length > 0;
        const hasCurrentProj = skipProj || cleanProjectEntries(current.projectEntries).length > 0;

        return {
            ...current,
            fullName: current.fullName || parsed.name || fallback.name || '',
            email: current.email || parsed.email || fallback.email || '',
            phone: current.phone || parsed.phone || fallback.phone || '',
            location: current.location || parsed.location || fallback.location || '',
            linkedIn: current.linkedIn || parsed.linkedIn || fallback.linkedIn || '',
            github: current.github || parsed.github || fallback.github || '',
            totalExperience: current.totalExperience || firstValue(parsed.totalYearsExperience, fallback.totalYearsExperience, fallback.totalExperience),
            currentCompany: current.currentCompany || (parsed.experience && parsed.experience[0]?.company) || fallback.currentCompany || (fallback.experience && fallback.experience[0]?.company) || '',
            currentCTC: current.currentCTC || (parsed.currentCTC != null && parsed.currentCTC !== '' ? String(parsed.currentCTC) : (fallback.currentCTC != null && fallback.currentCTC !== '' ? String(fallback.currentCTC) : '')),
            expectedCTC: current.expectedCTC || (parsed.expectedCTC != null && parsed.expectedCTC !== '' ? String(parsed.expectedCTC) : (fallback.expectedCTC != null && fallback.expectedCTC !== '' ? String(fallback.expectedCTC) : '')),
            noticePeriod: current.noticePeriod || parsed.noticePeriod || fallback.noticePeriod || '',
            workAuthorization: current.workAuthorization || parsed.workAuthorization || fallback.workAuthorization || '',
            experienceEntries: hasCurrentExp ? current.experienceEntries : normalizeExperienceEntries(parsed.experience || fallback.experience),
            educationEntries: hasCurrentEdu ? current.educationEntries : normalizeEducationEntries(parsed.education || fallback.education),
            projectEntries: hasCurrentProj ? current.projectEntries : normalizeProjectEntries(parsed.projects || fallback.projects)
        };
    });
}

function normalizeExperienceEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const normalized = list.map((item) => ({
        company: item?.company || '',
        role: item?.role || '',
        duration: item?.duration || '',
        location: item?.location || '',
        description: item?.description || ''
    })).filter((item) => item.company || item.role || item.duration || item.location || item.description);
    return normalized.length ? normalized : [emptyExperienceEntry()];
}

function normalizeEducationEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const normalized = list.map((item) => ({
        institution: item?.institution || '',
        degree: item?.degree || '',
        fieldOfStudy: item?.fieldOfStudy || '',
        year: item?.year || '',
        grade: item?.grade || ''
    })).filter((item) => item.institution || item.degree || item.fieldOfStudy || item.year || item.grade);
    return normalized.length ? normalized : [emptyEducationEntry()];
}

// A stored profile can hold the list as JSON text: '["TypeScript"]'.
function technologiesText(value) {
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'string' && value.trim().startsWith('[')) {
        try { return JSON.parse(value).join(', '); } catch { return value; }
    }
    return value || '';
}

function normalizeProjectEntries(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const normalized = list.map((item) => ({
        name: item?.name || '',
        technologies: technologiesText(item?.technologies),
        description: item?.description || ''
    })).filter((item) => item.name || item.technologies || item.description);
    return normalized.length ? normalized : [emptyProjectEntry()];
}

function cleanExperienceEntries(entries) {
    return (entries || []).filter((entry) => entry.company || entry.role || entry.duration || entry.location || entry.description);
}

function cleanEducationEntries(entries) {
    return (entries || []).filter((entry) => entry.institution || entry.degree || entry.fieldOfStudy || entry.year || entry.grade);
}

function cleanProjectEntries(entries) {
    return (entries || []).map((entry) => ({
        ...entry,
        technologies: String(entry.technologies || '')
            .split(',')
            .map((technology) => technology.trim())
            .filter(Boolean)
    })).filter((entry) => entry.name || entry.technologies.length || entry.description);
}

function parseStoredJSON(value, fallback) {
    if (value == null || value === '') return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i += 1) {
        if (typeof parsed !== 'string') return parsed;
        try { parsed = JSON.parse(parsed); } catch { return fallback; }
    }
    return parsed;
}

function safeParseJSON(s, fb = []) {
    try { return JSON.parse(s); } catch { return fb; }
}

function hasResumeSelection({ resumeMode, file, selectedResumeKey }) {
    if (resumeMode === 'upload') return Boolean(file);
    return Boolean(selectedResumeKey);
}

function getSelectedResumeLabel({ resumeMode, file, resumeOptions, selectedResumeKey }) {
    if (resumeMode === 'upload') return file?.name || 'No file';
    const selectedOption = resumeOptions.find((option) => option.key === selectedResumeKey);
    return selectedOption ? `${selectedOption.label} - ${selectedOption.fileName || 'Saved resume'}` : 'No saved resume selected';
}

function getMissingRequiredAnswers(answers = []) {
    return answers.filter((answer) => answer.required !== false && !String(answer.answer || '').trim());
}
