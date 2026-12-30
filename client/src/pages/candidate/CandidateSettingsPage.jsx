import { useState, useEffect, useRef } from 'react';
import { CandidateLayout } from '../../components/candidate/CandidateLayout';
import { RecordingOffError, openMedia } from '../../utils/recording';
import useDemoConfig, { useRecordingOff } from '../../hooks/useDemoConfig';
import apiClient from '../../api/apiClient';
import { formatISTDateTime } from '../../utils/dateUtils';
import UnlockMockInterviewsModal from '../../components/candidate/UnlockMockInterviewsModal';
import { useToast } from '../../hooks/useToast';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import {
    User, Mail, Phone, MapPin, Link2, Globe, Briefcase, GraduationCap,
    FolderGit2, Wrench, Lock, Save, Plus, Trash2, Sparkles, UploadCloud,
    Key, Loader2, CheckCircle2, FileText, Camera, RotateCw, Check, AlertTriangle
} from 'lucide-react';

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs sm:text-sm outline-none focus:border-[#4a7c3f] focus:ring-2 focus:ring-[#4a7c3f]/15 transition-all placeholder:text-slate-400';
const textareaClass = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs sm:text-sm outline-none focus:border-[#4a7c3f] focus:ring-2 focus:ring-[#4a7c3f]/15 transition-all placeholder:text-slate-400 resize-vertical';
const labelClass = 'block text-[0.78rem] font-semibold text-slate-700 mb-1';

const emptyExperience = () => ({ company: '', role: '', duration: '', location: '', description: '' });
const emptyEducation = () => ({ institution: '', degree: '', fieldOfStudy: '', year: '', grade: '' });
const emptyProject = () => ({ name: '', technologies: '', description: '', link: '' });

// Skills are stored as text: a JSON list from a parsed resume, or what was typed.
const skillsText = (value) => {
    let list = value;
    if (typeof value === 'string' && value.trim().startsWith('[')) {
        try { list = JSON.parse(value); } catch { return value; }
    }
    return Array.isArray(list) ? list.join(', ') : (list || '');
};

export default function CandidateSettingsPage() {
    const { toast } = useToast();
    const resumeInputRef = useRef(null);

    const [form, setForm] = useState({
        name: '',
        email: '',
        phone: '',
        location: '',
        linkedIn: '',
        github: '',
        skills: '',
        password: '',
        confirmPassword: '',
        experiences: [emptyExperience()],
        educations: [emptyEducation()],
        projects: [emptyProject()]
    });

    const [aiStatus, setAiStatus] = useState(null);
    const [unlockModalOpen, setUnlockModalOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [loading, setLoading] = useState(true);
    const [parsingResume, setParsingResume] = useState(false);
    const [resumeFile, setResumeFile] = useState(null);
    const [resumeError, setResumeError] = useState('');
    const [loadError, setLoadError] = useState('');

    // ── Live Camera Selfie States ──
    const recordingOff = useRecordingOff();
    const { demoMode } = useDemoConfig();
    const [photoData, setPhotoData] = useState(null);
    const [photoBlob, setPhotoBlob] = useState(null);
    const [savedPhotoUrl, setSavedPhotoUrl] = useState(null);
    const [cameraActive, setCameraActive] = useState(false);
    const [cameraError, setCameraError] = useState('');
    const [savingPhoto, setSavingPhoto] = useState(false);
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

    const handleSavePhotoDirectly = async () => {
        if (!photoData && !photoBlob) {
            toast('Please capture a photo first.', 'warn');
            return;
        }
        setSavingPhoto(true);
        try {
            const fd = new FormData();
            if (photoBlob) {
                fd.append('photo', photoBlob, 'selfie.jpg');
            } else if (photoData) {
                fd.append('photo', photoData);
            }
            const res = await apiClient.post('/user/photo', fd);
            const newUrl = res.data?.photoUrl || photoData;
            setSavedPhotoUrl(newUrl);
            setPhotoData(newUrl);
            setPhotoBlob(null);
            toast('Photo saved to your profile.', 'success');
        } catch (err) {
            console.error('Error saving photo:', err);
            toast(err.response?.data?.error || 'Failed to update photo', 'error');
        } finally {
            setSavingPhoto(false);
        }
    };

    const loadData = async () => {
        setLoading(true);
        setLoadError('');
        try {
            const [userRes, aiRes] = await Promise.allSettled([
                apiClient.get('/user'),
                apiClient.get('/candidate-ai/status'),
            ]);

            if (userRes.status === 'fulfilled' && userRes.value?.data) {
                const d = userRes.value.data;
                if (d.photoUrl) {
                    setPhotoData(d.photoUrl);
                    setSavedPhotoUrl(d.photoUrl);
                }
                setForm(prev => ({
                    ...prev,
                    name: d.name || '',
                    email: d.email || '',
                    phone: d.phone || '',
                    location: d.location || '',
                    linkedIn: d.linkedIn || '',
                    github: d.github || '',
                    skills: skillsText(d.skills),
                    password: '',
                    confirmPassword: '',
                    experiences: (Array.isArray(d.experiences) && d.experiences.length > 0)
                        ? d.experiences.map(e => ({
                            company: e.company || '',
                            role: e.role || '',
                            duration: e.duration || '',
                            location: e.location || '',
                            description: e.description || ''
                        }))
                        : [emptyExperience()],
                    educations: (Array.isArray(d.educations) && d.educations.length > 0)
                        ? d.educations.map(e => ({
                            institution: e.institution || '',
                            degree: e.degree || '',
                            fieldOfStudy: e.fieldOfStudy || '',
                            year: e.year || '',
                            grade: e.grade || ''
                        }))
                        : [emptyEducation()],
                    projects: (Array.isArray(d.projects) && d.projects.length > 0)
                        ? d.projects.map(p => {
                            let techStr = '';
                            if (typeof p.technologies === 'string' && p.technologies.startsWith('[')) {
                                try { techStr = JSON.parse(p.technologies).join(', '); } catch { techStr = p.technologies; }
                            } else {
                                techStr = p.technologies || '';
                            }
                            return {
                                name: p.name || '',
                                technologies: techStr,
                                description: p.description || '',
                                link: p.link || ''
                            };
                        })
                        : [emptyProject()]
                }));
            } else if (userRes.status === 'rejected') {
                console.error('[CandidateSettings] /user error:', userRes.reason);
                setLoadError(userRes.reason?.response?.data?.error || 'Your profile could not be loaded. Please check your connection and try again.');
            }

            if (aiRes.status === 'fulfilled' && aiRes.value?.data) {
                setAiStatus(aiRes.value.data);
            }
        } catch (err) {
            console.error('[CandidateSettings] Load error:', err);
            setLoadError('Your profile could not be loaded. Please try again.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadData();
    }, []);

    // Reads only the AI status, so edits that are not saved yet stay in the form.
    const loadAiStatus = () => apiClient.get('/candidate-ai/status')
        .then(res => setAiStatus(res.data))
        .catch(err => console.error('[CandidateSettings] AI status error:', err));

    const setField = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));

    // ── Array helpers for Experience, Education, Projects ──
    const updateExperience = (index, field, value) => {
        setForm(f => {
            const list = [...f.experiences];
            list[index] = { ...list[index], [field]: value };
            return { ...f, experiences: list };
        });
    };
    const addExperience = () => setForm(f => ({ ...f, experiences: [...f.experiences, emptyExperience()] }));
    const removeExperience = (index) => setForm(f => ({
        ...f,
        experiences: f.experiences.filter((_, i) => i !== index).length ? f.experiences.filter((_, i) => i !== index) : [emptyExperience()]
    }));

    const updateEducation = (index, field, value) => {
        setForm(f => {
            const list = [...f.educations];
            list[index] = { ...list[index], [field]: value };
            return { ...f, educations: list };
        });
    };
    const addEducation = () => setForm(f => ({ ...f, educations: [...f.educations, emptyEducation()] }));
    const removeEducation = (index) => setForm(f => ({
        ...f,
        educations: f.educations.filter((_, i) => i !== index).length ? f.educations.filter((_, i) => i !== index) : [emptyEducation()]
    }));

    const updateProject = (index, field, value) => {
        setForm(f => {
            const list = [...f.projects];
            list[index] = { ...list[index], [field]: value };
            return { ...f, projects: list };
        });
    };
    const addProject = () => setForm(f => ({ ...f, projects: [...f.projects, emptyProject()] }));
    const removeProject = (index) => setForm(f => ({
        ...f,
        projects: f.projects.filter((_, i) => i !== index).length ? f.projects.filter((_, i) => i !== index) : [emptyProject()]
    }));

    // ── Parse via Resume Handler ──
    const handleParseResume = async (fileToParse) => {
        const target = fileToParse || resumeFile;
        if (!target) {
            toast('Please select a PDF resume file first.', 'warn');
            return;
        }

        setParsingResume(true);
        try {
            const fd = new FormData();
            fd.append('resume', target);
            const res = await apiClient.post('/applications/parse-resume', fd, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });

            const parsed = res.data;
            if (parsed) {
                setForm(f => ({
                    ...f,
                    name: parsed.name || f.name,
                    email: parsed.email || f.email,
                    phone: parsed.phone || f.phone,
                    location: parsed.location || f.location,
                    linkedIn: parsed.linkedIn || f.linkedIn,
                    github: parsed.github || f.github,
                    skills: Array.isArray(parsed.skills)
                        ? parsed.skills.join(', ')
                        : (parsed.skills || f.skills),
                    experiences: Array.isArray(parsed.experience) && parsed.experience.length
                        ? parsed.experience.map(e => ({
                            company: e.company || '',
                            role: e.role || '',
                            duration: e.duration || '',
                            location: e.location || '',
                            description: e.description || ''
                        }))
                        : f.experiences,
                    educations: Array.isArray(parsed.education) && parsed.education.length
                        ? parsed.education.map(e => ({
                            institution: e.institution || '',
                            degree: e.degree || '',
                            fieldOfStudy: e.fieldOfStudy || '',
                            year: e.year || '',
                            grade: e.grade || ''
                        }))
                        : f.educations,
                    projects: Array.isArray(parsed.projects) && parsed.projects.length
                        ? parsed.projects.map(p => ({
                            name: p.name || '',
                            technologies: Array.isArray(p.technologies) ? p.technologies.join(', ') : (p.technologies || ''),
                            description: p.description || '',
                            link: p.link || ''
                        }))
                        : f.projects
                }));

                toast('The form was filled in from your resume. Check the details, then save your profile.', 'success', 6000);
            }
        } catch (err) {
            console.error('[handleParseResume] Error:', err);
            setResumeError(err.response?.data?.error || 'This resume could not be read. Please try another PDF or type your details in.');
        } finally {
            setParsingResume(false);
        }
    };

    const handleFileSelected = (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        const problem = isPdf ? fileTooLargeMessage(file) : 'Only PDF files can be uploaded as a resume.';
        setResumeError(problem || '');
        if (problem) {
            setResumeFile(null);
            return;
        }
        setResumeFile(file);
        handleParseResume(file);
    };

    // ── Save Changes ──
    const handleSave = async () => {
        if (form.password && form.password !== form.confirmPassword) {
            toast('Passwords do not match.', 'error');
            return;
        }
        setSaving(true);
        try {
            const cleanExperiences = form.experiences.filter(e => e.company || e.role || e.duration || e.location || e.description);
            const cleanEducations = form.educations.filter(e => e.institution || e.degree || e.fieldOfStudy || e.year || e.grade);
            const cleanProjects = form.projects.filter(p => p.name || p.technologies || p.description || p.link);

            const payload = {
                name: form.name,
                email: form.email,
                phone: form.phone,
                location: form.location,
                linkedIn: form.linkedIn,
                github: form.github,
                skills: form.skills,
                experiences: cleanExperiences,
                educations: cleanEducations,
                projects: cleanProjects,
                ...(photoData && photoData !== savedPhotoUrl ? { photo: photoData } : {}),
                ...(form.password ? { password: form.password } : {})
            };

            const res = await apiClient.put('/user/profile', payload);
            if (res.data) {
                if (res.data.photoUrl) {
                    setSavedPhotoUrl(res.data.photoUrl);
                    setPhotoData(res.data.photoUrl);
                } else if (photoData) {
                    setSavedPhotoUrl(photoData);
                }
                setPhotoBlob(null);
                localStorage.setItem('user', JSON.stringify({
                    id: res.data.id,
                    email: res.data.email,
                    name: res.data.name,
                    role: res.data.role
                }));
            }
            toast('Profile saved.', 'success');
            setForm(f => ({ ...f, password: '', confirmPassword: '' }));
        } catch (err) {
            console.error('[handleSave] Error:', err);
            toast(err.response?.data?.error || 'Failed to update profile.', 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
        <CandidateLayout>
            <PageHeader
                icon={User}
                eyebrow="Candidate Settings"
                title="Candidate Profile & Settings"
                subtitle="Your contact details, work history, education and skills. New applications are filled in from here."
                actions={
                    <button
                        onClick={handleSave}
                        disabled={saving || loading || Boolean(loadError)}
                        className="inline-flex items-center justify-center gap-2 h-10 px-5 bg-[#4a7c3f] hover:bg-[#3d6834] text-white font-bold rounded-xl text-xs sm:text-sm transition-all shadow-sm disabled:opacity-50 cursor-pointer"
                    >
                        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        {saving ? 'Saving...' : 'Save Profile'}
                    </button>
                }
            />

            {loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                    <Loader2 className="w-6 h-6 animate-spin text-[#4a7c3f] mr-2" />
                    Loading your profile...
                </div>
            ) : loadError ? (
                <LoadError message={loadError} onRetry={loadData} />
            ) : (
                <div className="max-w-4xl space-y-6 pb-12">
                    {/* ── 1. Quick Auto-Fill via Resume ── */}
                    <div className="bg-gradient-to-br from-[#f2f8f0] to-[#e8f3e5] border border-[#cfe6cb] rounded-2xl p-5 shadow-xs">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="flex items-start gap-3">
                                <div className="w-10 h-10 rounded-xl bg-[#4a7c3f]/15 flex items-center justify-center text-[#4a7c3f] flex-shrink-0 mt-0.5">
                                    <Sparkles className="w-5 h-5" />
                                </div>
                                <div>
                                    <h2 className="text-sm font-bold text-slate-900">Fill in from your resume</h2>
                                    <p className="text-xs text-slate-600 mt-0.5 max-w-xl">
                                        Upload a resume and we fill in your work experience, education, projects and skills below for you to check. PDF only, up to {MAX_UPLOAD_LABEL}.
                                    </p>
                                    {resumeError && (
                                        <p role="alert" className="mt-2 text-xs font-semibold text-red-700 [overflow-wrap:anywhere]">{resumeError}</p>
                                    )}
                                    {resumeFile && (
                                        <div className="mt-2 flex items-center gap-2 text-xs font-semibold text-[#2e5924]">
                                            <FileText className="w-4 h-4" />
                                            <span className="min-w-0 [overflow-wrap:anywhere]">Selected: {resumeFile.name}</span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="flex items-center gap-2.5 flex-shrink-0 self-start sm:self-auto">
                                <input
                                    ref={resumeInputRef}
                                    type="file"
                                    accept=".pdf,application/pdf"
                                    onChange={handleFileSelected}
                                    aria-label="Resume PDF"
                                    className="hidden"
                                />
                                <button
                                    type="button"
                                    disabled={parsingResume}
                                    onClick={() => resumeInputRef.current?.click()}
                                    className="inline-flex items-center gap-2 h-10 px-4 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-bold rounded-xl text-xs transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                                >
                                    {parsingResume ? (
                                        <>
                                            <Loader2 className="w-4 h-4 animate-spin text-[#4a7c3f]" />
                                            Reading resume...
                                        </>
                                    ) : (
                                        <>
                                            <UploadCloud className="w-4 h-4 text-[#4a7c3f]" />
                                            Choose a PDF
                                        </>
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* ── Candidate Photo ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                    <Camera className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">Your photo</h3>
                                    <p className="text-[11px] text-slate-500">Saved to your profile and shown to the hiring team</p>
                                </div>
                            </div>
                            {photoData && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold bg-[#e5f4e2] text-[#2e5924] border border-[#d7e0d9] shrink-0">
                                    <CheckCircle2 size={13} className="text-[#4a7c3f]" />
                                    Photo added
                                </span>
                            )}
                        </div>

                        <div className="p-6">
                            {cameraError && (
                                <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                                    <AlertTriangle size={15} className="text-red-500 shrink-0 mt-0.5" />
                                    <span>{cameraError}</span>
                                </div>
                            )}

                            {/* State 1: Photo captured or loaded */}
                            {photoData && !cameraActive ? (
                                <div className="bg-slate-50/80 border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-center gap-5">
                                    <div className="relative w-28 h-28 rounded-xl overflow-hidden border border-slate-200 shadow-xs shrink-0 bg-slate-200">
                                        <img src={photoData} alt="Live selfie" className="w-full h-full object-cover" />
                                        <div className="absolute top-1.5 right-1.5 bg-[#4a7c3f] text-white w-5 h-5 rounded-full flex items-center justify-center text-[10px] shadow-xs">
                                            <Check size={11} strokeWidth={3} />
                                        </div>
                                    </div>
                                    <div className="flex-1 text-center sm:text-left space-y-2">
                                        <div>
                                            <div className="text-xs sm:text-sm font-bold text-slate-900 flex items-center justify-center sm:justify-start gap-2">
                                                <span>Profile photo</span>
                                                {photoData === savedPhotoUrl ? (
                                                    <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                                        Saved
                                                    </span>
                                                ) : (
                                                    <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                                        Not saved yet
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                                                Hiring teams can see this photo on your applications. You can replace it at any time.
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-1">
                                            {!recordingOff && <button
                                                type="button"
                                                onClick={retakePhoto}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer shadow-2xs"
                                            >
                                                <RotateCw size={12} />
                                                <span>Retake Photo</span>
                                            </button>}
                                            {photoData !== savedPhotoUrl && (
                                                <button
                                                    type="button"
                                                    onClick={handleSavePhotoDirectly}
                                                    disabled={savingPhoto}
                                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-[#4a7c3f] hover:bg-[#3d6834] rounded-xl transition-colors cursor-pointer shadow-xs disabled:opacity-50"
                                                >
                                                    {savingPhoto ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                                                    <span>{savingPhoto ? 'Saving Photo…' : 'Save Photo'}</span>
                                                </button>
                                            )}
                                        </div>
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
                                        {/* Guide Frame */}
                                        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                                            <div className="w-40 h-52 border-2 border-dashed border-white/60 rounded-[50%]" />
                                        </div>
                                        <div className="absolute top-3 left-3 bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-md flex items-center gap-1">
                                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                            Live
                                        </div>
                                    </div>
                                    <p className="text-xs text-slate-300 mt-3 text-center">
                                        Center your face inside the oval frame and click Capture Photo.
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
                                            onClick={() => {
                                                stopCamera();
                                                if (savedPhotoUrl) setPhotoData(savedPhotoUrl);
                                            }}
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
                                    <div className="font-bold text-slate-900 text-xs sm:text-sm mb-1">No photo yet</div>
                                    <p className="text-xs text-slate-500 max-w-md mx-auto mb-4 leading-relaxed">
                                        {recordingOff
                                            ? 'Your camera is not used in this demo, because other visitors could see the photo.'
                                            : 'Take a photo with your camera to add it to your profile.'}
                                    </p>
                                    {!recordingOff && <button
                                        type="button"
                                        onClick={startCamera}
                                        className="px-4 py-2 rounded-xl bg-[#4a7c3f] hover:bg-[#3d6834] text-white font-bold text-xs inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-xs"
                                    >
                                        <Camera size={14} />
                                        <span>Take a photo</span>
                                    </button>}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* ── 2. Personal Information ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                <User className="w-4 h-4" />
                            </div>
                            <div>
                                <h3 className="text-sm font-bold text-slate-900">Personal Information</h3>
                                <p className="text-[11px] text-slate-500">Your core contact details pre-filled on job applications</p>
                            </div>
                        </div>
                        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <label className="block">
                                <span className={labelClass}>Full Name</span>
                                <input className={inputClass} value={form.name} onChange={setField('name')} placeholder="e.g. Alex Kumar" />
                            </label>
                            <label className="block">
                                <span className={labelClass}>Email Address</span>
                                <input className={inputClass} type="email" value={form.email} onChange={setField('email')} />
                            </label>
                            <label className="block">
                                <span className={labelClass}>Phone Number</span>
                                <input className={inputClass} value={form.phone} onChange={setField('phone')} placeholder="+91 98765 43210" />
                            </label>
                            <label className="block">
                                <span className={labelClass}>Current Location / City</span>
                                <input className={inputClass} value={form.location} onChange={setField('location')} placeholder="e.g. Bengaluru, Karnataka" />
                            </label>
                            <label className="block">
                                <span className={labelClass}>LinkedIn URL</span>
                                <input className={inputClass} value={form.linkedIn} onChange={setField('linkedIn')} placeholder="https://linkedin.com/in/..." />
                            </label>
                            <label className="block">
                                <span className={labelClass}>GitHub URL</span>
                                <input className={inputClass} value={form.github} onChange={setField('github')} placeholder="https://github.com/..." />
                            </label>
                        </div>
                    </div>

                    {/* ── 3. Work Experience ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                    <Briefcase className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">Work Experience</h3>
                                    <p className="text-[11px] text-slate-500">New applications are filled in from these entries</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={addExperience}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#4a7c3f]/10 hover:bg-[#4a7c3f]/20 text-[#2e5924] font-bold rounded-xl text-xs transition-all cursor-pointer"
                            >
                                <Plus className="w-3.5 h-3.5" />
                                Add Role
                            </button>
                        </div>
                        <div className="p-6 space-y-4">
                            {form.experiences.map((exp, idx) => (
                                <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/40 relative space-y-3">
                                    <div className="flex items-center justify-between pb-2 border-b border-slate-200/60">
                                        <span className="text-xs font-bold text-slate-700">Experience #{idx + 1}</span>
                                        {form.experiences.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => removeExperience(idx)}
                                                className="text-slate-400 hover:text-red-600 transition-colors p-1"
                                                title="Remove experience"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <label className="block">
                                            <span className={labelClass}>Company Name</span>
                                            <input
                                                className={inputClass}
                                                value={exp.company}
                                                onChange={(e) => updateExperience(idx, 'company', e.target.value)}
                                                placeholder="e.g. Infosys, TCS, Google"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Job Title / Role</span>
                                            <input
                                                className={inputClass}
                                                value={exp.role}
                                                onChange={(e) => updateExperience(idx, 'role', e.target.value)}
                                                placeholder="e.g. Senior Software Engineer"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Duration / Dates</span>
                                            <input
                                                className={inputClass}
                                                value={exp.duration}
                                                onChange={(e) => updateExperience(idx, 'duration', e.target.value)}
                                                placeholder="e.g. Jun 2021 - Present"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Location</span>
                                            <input
                                                className={inputClass}
                                                value={exp.location}
                                                onChange={(e) => updateExperience(idx, 'location', e.target.value)}
                                                placeholder="e.g. Bengaluru, India"
                                            />
                                        </label>
                                    </div>
                                    <label className="block">
                                        <span className={labelClass}>Key Responsibilities / Impact</span>
                                        <textarea
                                            rows={2}
                                            className={textareaClass}
                                            value={exp.description}
                                            onChange={(e) => updateExperience(idx, 'description', e.target.value)}
                                            placeholder="Describe your tech stack, responsibilities, and key achievements..."
                                        />
                                    </label>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ── 4. Education ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                    <GraduationCap className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">Education</h3>
                                    <p className="text-[11px] text-slate-500">Colleges, degrees, and academic qualifications</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={addEducation}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#4a7c3f]/10 hover:bg-[#4a7c3f]/20 text-[#2e5924] font-bold rounded-xl text-xs transition-all cursor-pointer"
                            >
                                <Plus className="w-3.5 h-3.5" />
                                Add Degree
                            </button>
                        </div>
                        <div className="p-6 space-y-4">
                            {form.educations.map((edu, idx) => (
                                <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/40 relative space-y-3">
                                    <div className="flex items-center justify-between pb-2 border-b border-slate-200/60">
                                        <span className="text-xs font-bold text-slate-700">Degree #{idx + 1}</span>
                                        {form.educations.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => removeEducation(idx)}
                                                className="text-slate-400 hover:text-red-600 transition-colors p-1"
                                                title="Remove education"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <label className="block">
                                            <span className={labelClass}>College / Institution</span>
                                            <input
                                                className={inputClass}
                                                value={edu.institution}
                                                onChange={(e) => updateEducation(idx, 'institution', e.target.value)}
                                                placeholder="e.g. National Institute of Technology"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Degree</span>
                                            <input
                                                className={inputClass}
                                                value={edu.degree}
                                                onChange={(e) => updateEducation(idx, 'degree', e.target.value)}
                                                placeholder="e.g. B.Tech, M.S, B.Sc"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Field of Study</span>
                                            <input
                                                className={inputClass}
                                                value={edu.fieldOfStudy}
                                                onChange={(e) => updateEducation(idx, 'fieldOfStudy', e.target.value)}
                                                placeholder="e.g. Computer Science and Engineering"
                                            />
                                        </label>
                                        <div className="grid grid-cols-2 gap-2">
                                            <label className="block">
                                                <span className={labelClass}>Year</span>
                                                <input
                                                    className={inputClass}
                                                    value={edu.year}
                                                    onChange={(e) => updateEducation(idx, 'year', e.target.value)}
                                                    placeholder="e.g. 2023"
                                                />
                                            </label>
                                            <label className="block">
                                                <span className={labelClass}>Grade / CGPA</span>
                                                <input
                                                    className={inputClass}
                                                    value={edu.grade}
                                                    onChange={(e) => updateEducation(idx, 'grade', e.target.value)}
                                                    placeholder="e.g. 8.8 / 10"
                                                />
                                            </label>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ── 5. Projects ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                    <FolderGit2 className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">Key Projects</h3>
                                    <p className="text-[11px] text-slate-500">Showcase your technical projects and live apps</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={addProject}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#4a7c3f]/10 hover:bg-[#4a7c3f]/20 text-[#2e5924] font-bold rounded-xl text-xs transition-all cursor-pointer"
                            >
                                <Plus className="w-3.5 h-3.5" />
                                Add Project
                            </button>
                        </div>
                        <div className="p-6 space-y-4">
                            {form.projects.map((proj, idx) => (
                                <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/40 relative space-y-3">
                                    <div className="flex items-center justify-between pb-2 border-b border-slate-200/60">
                                        <span className="text-xs font-bold text-slate-700">Project #{idx + 1}</span>
                                        {form.projects.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => removeProject(idx)}
                                                className="text-slate-400 hover:text-red-600 transition-colors p-1"
                                                title="Remove project"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <label className="block">
                                            <span className={labelClass}>Project Name</span>
                                            <input
                                                className={inputClass}
                                                value={proj.name}
                                                onChange={(e) => updateProject(idx, 'name', e.target.value)}
                                                placeholder="e.g. AI Interview Screening Platform"
                                            />
                                        </label>
                                        <label className="block">
                                            <span className={labelClass}>Technologies (comma separated)</span>
                                            <input
                                                className={inputClass}
                                                value={proj.technologies}
                                                onChange={(e) => updateProject(idx, 'technologies', e.target.value)}
                                                placeholder="e.g. React, Node.js, PostgreSQL, OpenAI"
                                            />
                                        </label>
                                    </div>
                                    <label className="block">
                                        <span className={labelClass}>Live Link / GitHub</span>
                                        <input
                                            className={inputClass}
                                            value={proj.link}
                                            onChange={(e) => updateProject(idx, 'link', e.target.value)}
                                            placeholder="e.g. https://github.com/my-repo"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className={labelClass}>Project Description</span>
                                        <textarea
                                            rows={2}
                                            className={textareaClass}
                                            value={proj.description}
                                            onChange={(e) => updateProject(idx, 'description', e.target.value)}
                                            placeholder="What did you build and what was the outcome?"
                                        />
                                    </label>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ── 6. Skills ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="w-8 h-8 rounded-lg bg-[#4a7c3f]/10 flex items-center justify-center text-[#4a7c3f]">
                                <Wrench className="w-4 h-4" />
                            </div>
                            <div>
                                <h3 className="text-sm font-bold text-slate-900">Skills & Tech Stack</h3>
                                <p className="text-[11px] text-slate-500">Comma-separated skills used for ATS matching</p>
                            </div>
                        </div>
                        <div className="p-6">
                            <input
                                aria-label="Skills, separated by commas"
                                className={inputClass}
                                value={form.skills}
                                onChange={setField('skills')}
                                placeholder="e.g. JavaScript, React, Node.js, Python, PostgreSQL, Docker, AWS"
                            />
                        </div>
                    </div>

                    {/* ── 7. AI Provider & BYOK Credentials (Mock Interviews) ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600">
                                    <Key className="w-4 h-4" />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">AI Provider & API Key (Mock Interviews)</h3>
                                    <p className="text-[11px] text-slate-500">Encrypted token used exclusively on your account for self-practice</p>
                                </div>
                            </div>
                            {(!demoMode || aiStatus?.isUnlocked) && <button
                                onClick={() => setUnlockModalOpen(true)}
                                className="px-3 py-1.5 bg-violet-50 hover:bg-violet-100 text-violet-700 font-bold rounded-xl text-xs transition-colors cursor-pointer"
                            >
                                {aiStatus?.isUnlocked ? 'Change AI Provider' : 'Unlock Mock Interviews'}
                            </button>}
                        </div>
                        <div className="p-6">
                            {aiStatus?.isUnlocked ? (
                                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs text-slate-700">
                                    <div className="flex items-center justify-between">
                                        <div>
                                            <span className="font-semibold text-slate-500">Selected Provider:</span>{' '}
                                            <strong className="text-slate-900">{aiStatus.activeCredential.provider}</strong>
                                        </div>
                                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold inline-flex items-center gap-1">
                                            <CheckCircle2 className="w-3 h-3" />
                                            Active
                                        </span>
                                    </div>
                                    <div>
                                        <span className="font-semibold text-slate-500">Masked Token:</span>{' '}
                                        <code className="bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-800 font-mono">
                                            {aiStatus.activeCredential.maskedKey}
                                        </code>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200 text-[11px] text-slate-500">
                                        <div>Terms Version: <strong>{aiStatus.activeCredential.termsVersion}</strong></div>
                                        <div>Privacy Version: <strong>{aiStatus.activeCredential.privacyVersion}</strong></div>
                                        <div>Consent Date: <strong>{formatISTDateTime(aiStatus.activeCredential.consentTime)}</strong></div>
                                    </div>
                                </div>
                            ) : demoMode ? (
                                <p className="text-xs text-slate-600">Mock interviews are free in this demo. You do not need your own AI key.</p>
                            ) : !aiStatus ? (
                                <p className="text-xs text-slate-500">Your mock interview status could not be loaded. Please try again later.</p>
                            ) : (
                                <div className="text-xs text-slate-600 bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center justify-between">
                                    <span>
                                        {aiStatus?.freeTrialAvailable
                                            ? '🎁 1 Free Mock Interview is ready on your account. No API key needed for your 1st session.'
                                            : '⚠️ You have used your 1 free mock interview. Provide your AI token to unlock more sessions.'}
                                    </span>
                                    <button
                                        onClick={() => setUnlockModalOpen(true)}
                                        className="font-bold text-amber-900 underline ml-2 flex-shrink-0 cursor-pointer"
                                    >
                                        Add API Token
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* ── 8. Password & Security ── */}
                    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
                        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-100 bg-slate-50/50">
                            <div className="w-8 h-8 rounded-lg bg-amber-50 flex items-center justify-center text-amber-600">
                                <Lock className="w-4 h-4" />
                            </div>
                            <div>
                                <h3 className="text-sm font-bold text-slate-900">Change Password</h3>
                                <p className="text-[11px] text-slate-500">Leave blank to keep current password</p>
                            </div>
                        </div>
                        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <label className="block">
                                <span className={labelClass}>New Password</span>
                                <input className={inputClass} type="password" value={form.password} onChange={setField('password')} placeholder="Leave blank to keep current" />
                            </label>
                            <label className="block">
                                <span className={labelClass}>Confirm Password</span>
                                <input className={inputClass} type="password" value={form.confirmPassword} onChange={setField('confirmPassword')} placeholder="Repeat new password" />
                            </label>
                        </div>
                    </div>

                    {/* ── 9. Save Button ── */}
                    <div className="flex justify-end pt-2">
                        <button
                            onClick={handleSave}
                            disabled={saving}
                            className="inline-flex items-center gap-2 h-11 px-7 bg-[#4a7c3f] hover:bg-[#3d6834] text-white font-bold rounded-xl text-sm transition-all shadow-sm hover:shadow cursor-pointer disabled:opacity-50"
                        >
                            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            {saving ? 'Saving Profile...' : 'Save Profile Changes'}
                        </button>
                    </div>
                </div>
            )}

            {/* ── Unlock / BYOK Modal ── */}
            <UnlockMockInterviewsModal
                isOpen={unlockModalOpen}
                onClose={() => setUnlockModalOpen(false)}
                onSuccess={loadAiStatus}
                initialStatusData={aiStatus}
            />
        </CandidateLayout>
    );
}
