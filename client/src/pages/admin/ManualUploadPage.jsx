import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import JobSearchSelect from '../../components/JobSearchSelect';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faArrowLeft, faArrowRight, faBriefcase, faClipboardCheck, faCloudArrowUp, faCircleCheck,
    faCircleQuestion, faCircleXmark, faForward, faKeyboard, faPhone, faPlus, faSpinner, faTrash, faUser
} from '@fortawesome/free-solid-svg-icons';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import UploadResumesPage from './UploadResumesPage';
import { jobScreeningQuestions } from '../../utils/screeningQuestions';

const steps = [
    { label: 'Job', icon: faBriefcase },
    { label: 'Resume', icon: faCloudArrowUp },
    { label: 'Extraction', icon: faUser },
    { label: 'Details', icon: faBriefcase },
    { label: 'Screening', icon: faCircleQuestion },
    { label: 'Confirm', icon: faClipboardCheck }
];
const emptyExperience = () => ({ company: '', role: '', duration: '', location: '', description: '' });
const emptyEducation = () => ({ institution: '', degree: '', fieldOfStudy: '', year: '', grade: '' });
const emptyProject = () => ({ name: '', technologies: '', description: '' });
const emptyForm = () => ({
    jobId: '', candidateName: '', candidateEmail: '', phone: '', location: '', linkedIn: '', github: '',
    totalExperience: '', relevantExperience: '', currentCompany: '', currentCTC: '', expectedCTC: '',
    noticePeriod: '', workAuthorization: '', currentLocation: '', preferredLocation: '',
    experienceEntries: [emptyExperience()], educationEntries: [emptyEducation()],
    projectEntries: [emptyProject()], answers: [], screeningMode: ''
});

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const textareaClass = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 resize-vertical';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';
const buttonClass = 'inline-flex items-center justify-center gap-2 h-10 px-5 text-sm font-semibold rounded-xl transition-all disabled:opacity-60 disabled:cursor-not-allowed';

// The single-resume half of the Upload Resumes page (UploadResumesPage.jsx).
// `initialJobId` preselects a job (the Single/Bulk switch carries it across);
// `onJobChange` reports a new selection back up so the switch can.
export function SingleUploadPanel({ initialJobId = '', onJobChange }) {
    const navigate = useNavigate();
    const [step, setStep] = useState(0);
    const [jobs, setJobs] = useState([]);
    const [jobsError, setJobsError] = useState('');
    const [jobsLoading, setJobsLoading] = useState(true);
    const [form, setForm] = useState(emptyForm);
    const [file, setFile] = useState(null);
    const [parsing, setParsing] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [result, setResult] = useState(null);

    useEffect(() => {
        apiClient.get('/jobs')
            .then((res) => {
                const published = (res.data || []).filter((job) => job.status === 'published');
                setJobs(published);
                const initialJob = initialJobId && published.find((job) => job.id === initialJobId);
                if (initialJob) setForm((current) => (current.jobId ? current : { ...current, ...jobSelection(initialJob) }));
            })
            .catch(err => setJobsError(err.response?.data?.error || 'The jobs could not be loaded.'))
            .finally(() => setJobsLoading(false));
    // initialJobId is only the starting selection; a later change is the user's own pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const selectedJob = useMemo(() => jobs.find((job) => job.id === form.jobId), [jobs, form.jobId]);

    const changeField = (field, value) => setForm((current) => ({ ...current, [field]: value }));

    const selectJob = (jobId) => {
        const job = jobs.find((item) => item.id === jobId);
        setForm((current) => ({ ...current, ...jobSelection(job), jobId }));
        if (onJobChange) onJobChange(jobId);
    };

    const updateAnswer = (index, answer) => {
        setForm((current) => ({
            ...current,
            answers: current.answers.map((item, itemIndex) => (
                itemIndex === index ? { ...item, answer } : item
            ))
        }));
    };

    const updateListEntry = (field, index, key, value) => {
        setForm((current) => ({
            ...current,
            [field]: current[field].map((entry, entryIndex) => (
                entryIndex === index ? { ...entry, [key]: value } : entry
            ))
        }));
    };

    const addListEntry = (field, factory) => {
        setForm((current) => ({ ...current, [field]: [...current[field], factory()] }));
    };

    const removeListEntry = (field, index, factory) => {
        setForm((current) => {
            const next = current[field].filter((_, entryIndex) => entryIndex !== index);
            return { ...current, [field]: next.length ? next : [factory()] };
        });
    };

    const handleResume = async (event) => {
        const selected = event.target.files[0];
        if (!selected) return;

        // PDF or Word (.docx); the server checks the bytes, this only saves a round trip.
        const name = selected.name.toLowerCase();
        const isResume = name.endsWith('.pdf') || name.endsWith('.docx');
        const problem = isResume ? fileTooLargeMessage(selected) : 'Only PDF or Word (.docx) resumes can be read.';
        event.target.value = '';
        if (problem) {
            setResult({ success: false, message: problem });
            setFile(null);
            return;
        }

        setFile(selected);
        setParsing(true);
        setResult(null);
        try {
            const body = new FormData();
            body.append('resume', selected);
            const response = await apiClient.post('/ats/parse-resume', body, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            hydrateFromResume(response.data.parsed, setForm);
            setResult({ success: true, message: 'Resume parsed. Verify the extracted candidate details and phone number before submitting.' });
        } catch (err) {
            setResult({ success: false, message: err.response?.data?.error || 'Resume parsing failed. You can continue by entering details manually.' });
        } finally {
            setParsing(false);
        }
    };

    const handleSubmit = async (event) => {
        event.preventDefault();
        if (!form.jobId || !form.candidateName.trim() || !form.candidateEmail.trim()) return;
        setUploading(true);
        setResult(null);
        try {
            const body = new FormData();
            const scalarFields = [
                'jobId', 'candidateName', 'candidateEmail', 'phone', 'location', 'linkedIn', 'github',
                'totalExperience', 'relevantExperience', 'currentCompany', 'currentCTC', 'expectedCTC',
                'noticePeriod', 'workAuthorization', 'currentLocation', 'preferredLocation'
            ];
            scalarFields.forEach((field) => body.append(field, form[field]));
            body.append('experienceDetails', JSON.stringify(cleanEntries(form.experienceEntries)));
            body.append('educationDetails', JSON.stringify(cleanEntries(form.educationEntries)));
            body.append('projectDetails', JSON.stringify(cleanEntries(form.projectEntries)));
            body.append('questionnaireAnswers', JSON.stringify(form.answers));
            body.append('screeningMode', form.screeningMode);
            if (file) body.append('resume', file);
            const response = await apiClient.post('/ats/manual-upload', body, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
            setResult({
                success: true,
                message: response.data.message,
                applicationId: response.data.applicationId,
                screeningMode: response.data.screeningMode,
                notScored: response.data.atsStatus === 'NOT_SCORED'
            });
            setForm(emptyForm());
            setFile(null);
            setStep(0);
        } catch (err) {
            setResult({ success: false, message: err.response?.data?.error || 'Application submission failed.' });
        } finally {
            setUploading(false);
        }
    };

    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.candidateEmail.trim());
    const manualAnswersComplete = form.answers.some((answer) => Boolean(String(answer.answer || '').trim()))
        && form.answers.every((answer) => (
            answer.required === false || Boolean(String(answer.answer || '').trim())
        ));
    const screeningReady = form.answers.length === 0
        || form.screeningMode === 'deferred'
        || (form.screeningMode === 'manual' && manualAnswersComplete)
        || (form.screeningMode === 'ai_call' && Boolean(form.phone.trim()));
    const canContinue = (
        (step === 0 && Boolean(form.jobId))
        || (step === 2 && Boolean(form.candidateName.trim() && hasValidEmail))
        || (step === 4 && screeningReady)
        || ![0, 2, 4].includes(step)
    );

    return (
        <form onSubmit={handleSubmit} className="max-w-5xl">
            <StepBar step={step} />

            {step === 0 && (
                <FormCard icon={faBriefcase} title="Select Job">
                    <p className="text-sm text-slate-500 mb-5">Choose the job before entering the candidate application. Its screening questions will be loaded for the later stage.</p>
                    <div className="max-w-xl">
                        <Field label="Job Position" required as="div">
                            {jobsLoading ? (
                                <div className="h-10 rounded-xl bg-slate-100 animate-pulse" />
                            ) : jobsError ? (
                                <LoadError message={jobsError} />
                            ) : jobs.length === 0 ? (
                                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                                    No published jobs are accepting applications.
                                </div>
                            ) : (
                                <JobSearchSelect
                                    jobs={jobs}
                                    value={form.jobId}
                                    onChange={selectJob}
                                    placeholder="Search published jobs..."
                                />
                            )}
                        </Field>
                        {selectedJob && (
                            <div className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3 text-sm text-indigo-700">
                                Selected: <span className="font-semibold">{selectedJob.title}</span>
                            </div>
                        )}
                    </div>
                </FormCard>
            )}

            {step === 1 && (
                <FormCard icon={faCloudArrowUp} title="Resume Upload or Skip">
                    <p className="text-sm text-slate-500 mb-5">Upload a resume for extraction, or skip this step and enter all candidate information manually.</p>
                    <label className="flex items-center gap-4 p-7 border-2 border-dashed border-slate-200 rounded-xl cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/30 focus-within:ring-2 focus-within:ring-indigo-400 transition-all relative">
                        <div className="w-11 h-11 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600">
                            <FontAwesomeIcon icon={parsing ? faSpinner : faCloudArrowUp} spin={parsing} />
                        </div>
                        <div>
                            <div className="text-sm font-semibold text-slate-700">{file ? file.name : 'Choose a PDF or Word resume to extract details'}</div>
                            <div className="text-xs text-slate-400 mt-0.5">{parsing ? 'Extracting candidate information...' : `Optional PDF or Word (.docx) upload, up to ${MAX_UPLOAD_LABEL}. You can continue without a file.`}</div>
                        </div>
                        <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="sr-only" onChange={handleResume} />
                    </label>
                    {file && !parsing && (
                        <div className="mt-4 inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700">
                            <FontAwesomeIcon icon={faCircleCheck} /> Resume selected and extracted fields can be checked in the next stage.
                        </div>
                    )}
                    {!file && (
                        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
                            No resume selected. ATS will use the verified details after screening answers are collected.
                        </div>
                    )}
                </FormCard>
            )}

            {step === 2 && (
                <FormCard icon={faUser} title={file ? 'Verify Extracted Information' : 'Enter Candidate Information'}>
                    {file ? (
                        <p className="text-sm text-indigo-600 bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-3 mb-5">Information extracted from the resume is shown below. Correct missing or inaccurate values before continuing.</p>
                    ) : (
                        <p className="text-sm text-slate-500 mb-5">No resume was uploaded. Enter candidate identity and contact details manually.</p>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <Field label="Candidate Name" required><input className={inputClass} value={form.candidateName} onChange={(event) => changeField('candidateName', event.target.value)} required /></Field>
                        <Field label="Candidate Email" required><input type="email" className={inputClass} value={form.candidateEmail} onChange={(event) => changeField('candidateEmail', event.target.value)} required /></Field>
                        <Field label="Phone"><input className={inputClass} value={form.phone} onChange={(event) => changeField('phone', event.target.value)} /></Field>
                        <Field label="Location"><input className={inputClass} value={form.location} onChange={(event) => changeField('location', event.target.value)} /></Field>
                        <Field label="LinkedIn"><input className={inputClass} value={form.linkedIn} onChange={(event) => changeField('linkedIn', event.target.value)} /></Field>
                        <Field label="GitHub / Portfolio"><input className={inputClass} value={form.github} onChange={(event) => changeField('github', event.target.value)} /></Field>
                    </div>
                </FormCard>
            )}

            {step === 3 && (
                <FormCard icon={faBriefcase} title="Professional and Compensation Details">
                    <p className="text-sm text-slate-500 mb-5">Complete the candidate&apos;s employment, compensation, availability, education, and project information.</p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                        <Field label="Total Experience (years)"><input type="number" min="0" step="0.1" className={inputClass} value={form.totalExperience} onChange={(event) => changeField('totalExperience', event.target.value)} /></Field>
                        <Field label="Relevant Experience (years)"><input type="number" min="0" step="0.1" className={inputClass} value={form.relevantExperience} onChange={(event) => changeField('relevantExperience', event.target.value)} /></Field>
                        <Field label="Current / Last Company"><input className={inputClass} value={form.currentCompany} onChange={(event) => changeField('currentCompany', event.target.value)} /></Field>
                        <Field label="Notice Period"><input className={inputClass} value={form.noticePeriod} onChange={(event) => changeField('noticePeriod', event.target.value)} /></Field>
                        <Field label="Current CTC (LPA)"><input type="number" min="0" step="0.01" className={inputClass} value={form.currentCTC} onChange={(event) => changeField('currentCTC', event.target.value)} /></Field>
                        <Field label="Expected CTC (LPA)"><input type="number" min="0" step="0.01" className={inputClass} value={form.expectedCTC} onChange={(event) => changeField('expectedCTC', event.target.value)} /></Field>
                        <Field label="Current Location"><input className={inputClass} placeholder="City where currently based" value={form.currentLocation} onChange={(event) => changeField('currentLocation', event.target.value)} /></Field>
                        <Field label="Preferred Location"><input className={inputClass} placeholder="Preferred work location" value={form.preferredLocation} onChange={(event) => changeField('preferredLocation', event.target.value)} /></Field>
                        <Field label="Work Authorization">
                            <select className={inputClass} value={form.workAuthorization} onChange={(event) => changeField('workAuthorization', event.target.value)}>
                                <option value="">Select...</option>
                                <option value="citizen">Citizen</option>
                                <option value="permanent_resident">Permanent Resident</option>
                                <option value="work_visa">Work Visa</option>
                                <option value="need_sponsorship">Need Sponsorship</option>
                            </select>
                        </Field>
                    </div>

                    <EntrySection title="Experience" entries={form.experienceEntries} onAdd={() => addListEntry('experienceEntries', emptyExperience)} onRemove={(index) => removeListEntry('experienceEntries', index, emptyExperience)}>
                    {(entry, index) => (
                        <>
                            <EntryInput label="Company" value={entry.company} onChange={(value) => updateListEntry('experienceEntries', index, 'company', value)} />
                            <EntryInput label="Role" value={entry.role} onChange={(value) => updateListEntry('experienceEntries', index, 'role', value)} />
                            <EntryInput label="Duration" value={entry.duration} onChange={(value) => updateListEntry('experienceEntries', index, 'duration', value)} />
                            <EntryInput label="Location" value={entry.location} onChange={(value) => updateListEntry('experienceEntries', index, 'location', value)} />
                            <EntryTextArea label="Description" value={entry.description} onChange={(value) => updateListEntry('experienceEntries', index, 'description', value)} />
                        </>
                    )}
                    </EntrySection>

                    <EntrySection title="Education" entries={form.educationEntries} onAdd={() => addListEntry('educationEntries', emptyEducation)} onRemove={(index) => removeListEntry('educationEntries', index, emptyEducation)}>
                    {(entry, index) => (
                        <>
                            <EntryInput label="Institution" value={entry.institution} onChange={(value) => updateListEntry('educationEntries', index, 'institution', value)} />
                            <EntryInput label="Degree" value={entry.degree} onChange={(value) => updateListEntry('educationEntries', index, 'degree', value)} />
                            <EntryInput label="Field of Study" value={entry.fieldOfStudy} onChange={(value) => updateListEntry('educationEntries', index, 'fieldOfStudy', value)} />
                            <EntryInput label="Year" value={entry.year} onChange={(value) => updateListEntry('educationEntries', index, 'year', value)} />
                            <EntryInput label="Grade / CGPA" value={entry.grade} onChange={(value) => updateListEntry('educationEntries', index, 'grade', value)} />
                        </>
                    )}
                    </EntrySection>

                    <EntrySection title="Projects" entries={form.projectEntries} onAdd={() => addListEntry('projectEntries', emptyProject)} onRemove={(index) => removeListEntry('projectEntries', index, emptyProject)}>
                    {(entry, index) => (
                        <>
                            <EntryInput label="Project Name" value={entry.name} onChange={(value) => updateListEntry('projectEntries', index, 'name', value)} />
                            <EntryInput label="Technologies" value={entry.technologies} onChange={(value) => updateListEntry('projectEntries', index, 'technologies', value)} />
                            <EntryTextArea label="Description" value={entry.description} onChange={(value) => updateListEntry('projectEntries', index, 'description', value)} />
                        </>
                    )}
                    </EntrySection>
                </FormCard>
            )}

            {step === 4 && (
                <FormCard icon={faCircleQuestion} title="Screening Questions">
                {!selectedJob ? (
                    <p className="text-sm text-slate-400">Select a job to load its screening questions.</p>
                ) : form.answers.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
                        No screening questions are configured. ATS scoring will start after submission.
                    </div>
                ) : (
                    <>
                        <p className="text-sm text-slate-500 mb-4">Choose how to collect the screening answers. Score now to rank the candidate straight away and collect the answers later; otherwise ATS scoring starts once the required answers are available.</p>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-5">
                            <button
                                type="button"
                                onClick={() => changeField('screeningMode', 'deferred')}
                                className={`text-left rounded-xl border p-4 transition-all ${form.screeningMode === 'deferred' ? 'border-sky-500 bg-sky-50 ring-2 ring-sky-100' : 'border-slate-200 bg-white hover:border-sky-300'}`}
                            >
                                <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><FontAwesomeIcon icon={faForward} className="text-sky-600" /> Score now, collect answers later</div>
                                <p className="text-xs text-slate-500 mt-1">ATS scoring starts on submission. Answers can be collected afterwards, by staff or an AI call.</p>
                            </button>
                            <button
                                type="button"
                                onClick={() => changeField('screeningMode', 'manual')}
                                className={`text-left rounded-xl border p-4 transition-all ${form.screeningMode === 'manual' ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-100' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
                            >
                                <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><FontAwesomeIcon icon={faKeyboard} className="text-indigo-600" /> Staff fills answers now</div>
                                <p className="text-xs text-slate-500 mt-1">Enter answers provided by the candidate, then submit for ATS scoring.</p>
                            </button>
                            <button
                                type="button"
                                onClick={() => changeField('screeningMode', 'ai_call')}
                                className={`text-left rounded-xl border p-4 transition-all ${form.screeningMode === 'ai_call' ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100' : 'border-slate-200 bg-white hover:border-emerald-300'}`}
                            >
                                <div className="flex items-center gap-2 text-sm font-bold text-slate-800"><FontAwesomeIcon icon={faPhone} className="text-emerald-600" /> Collect answers by AI call</div>
                                <p className="text-xs text-slate-500 mt-1">Submit first, then a recruiter reviews and approves the call. ATS waits for completion.</p>
                            </button>
                        </div>

                        {form.screeningMode === 'ai_call' && !form.phone.trim() && (
                            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                                Add the candidate phone number in the Extraction step before choosing an AI call.
                            </div>
                        )}

                        {form.screeningMode === 'manual' && form.answers.map((answer, index) => (
                            <div key={`${answer.question}-${index}`} className="mb-4 last:mb-0 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                                <div className="flex items-start justify-between gap-3 mb-2">
                                    <label className="text-sm font-semibold text-slate-700">{index + 1}. {answer.question}</label>
                                    <span className={`text-[0.65rem] font-bold px-2 py-0.5 rounded-full border ${answer.required === false ? 'bg-white border-slate-200 text-slate-500' : 'bg-red-50 border-red-200 text-red-600'}`}>
                                        {answer.required === false ? 'Optional' : 'Required'}
                                    </span>
                                </div>
                                {answer.type === 'yes_no' || answer.type === 'boolean' ? (
                                    <select className={inputClass} value={answer.answer} onChange={(event) => updateAnswer(index, event.target.value)}>
                                        <option value="">Select...</option>
                                        <option value="yes">Yes</option>
                                        <option value="no">No</option>
                                    </select>
                                ) : answer.type === 'mcq' && answer.options.length ? (
                                    <select className={inputClass} value={answer.answer} onChange={(event) => updateAnswer(index, event.target.value)}>
                                        <option value="">Select...</option>
                                        {answer.options.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
                                    </select>
                                ) : (
                                    <textarea className={textareaClass} rows={3} value={answer.answer} onChange={(event) => updateAnswer(index, event.target.value)} placeholder="Enter the candidate's answer" />
                                )}
                            </div>
                        ))}
                    </>
                )}
                </FormCard>
            )}

            {step === 5 && (
                <FormCard icon={faClipboardCheck} title="Final Confirmation Report">
                    <p className="text-sm text-slate-500 mb-5">Confirm the candidate details and selected screening method. ATS scoring begins on submission when answers are entered or deferred, or after the AI call.</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
                        <ReviewPanel title="Application">
                            <ReviewRow label="Job" value={selectedJob?.title} />
                            <ReviewRow label="Submission" value="Staff submission on candidate behalf" />
                            <ReviewRow label="Resume" value={file?.name || 'No resume attached - entered details used'} />
                        </ReviewPanel>
                        <ReviewPanel title="Candidate">
                            <ReviewRow label="Name" value={form.candidateName} />
                            <ReviewRow label="Email" value={form.candidateEmail} />
                            <ReviewRow label="Phone" value={form.phone} />
                            <ReviewRow label="Location" value={form.location} />
                        </ReviewPanel>
                        <ReviewPanel title="Professional Summary">
                            <ReviewRow label="Experience" value={form.totalExperience ? `${form.totalExperience} years` : null} />
                            <ReviewRow label="Company" value={form.currentCompany} />
                            <ReviewRow label="Current CTC" value={form.currentCTC ? `${form.currentCTC} LPA` : null} />
                            <ReviewRow label="Expected CTC" value={form.expectedCTC ? `${form.expectedCTC} LPA` : null} />
                            <ReviewRow label="Notice Period" value={form.noticePeriod} />
                            <ReviewRow label="Work Authorization" value={formatValue(form.workAuthorization)} />
                        </ReviewPanel>
                        <ReviewPanel title="Provided Records">
                            <ReviewRow label="Experience Entries" value={cleanEntries(form.experienceEntries).length} />
                            <ReviewRow label="Education Entries" value={cleanEntries(form.educationEntries).length} />
                            <ReviewRow label="Project Entries" value={cleanEntries(form.projectEntries).length} />
                            <ReviewRow label="Screening Questions" value={form.answers.length} />
                            <ReviewRow label="Answer Collection" value={form.answers.length === 0 ? 'Not required' : form.screeningMode === 'manual' ? 'Entered by staff' : form.screeningMode === 'deferred' ? 'Later (scored now)' : 'Recruiter-approved AI call'} />
                        </ReviewPanel>
                    </div>
                    {form.screeningMode === 'ai_call' && (
                        <p className="mb-5 text-xs text-amber-700 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">ATS score will remain pending until a recruiter approves the AI call and the candidate completes the questions.</p>
                    )}
                    {form.screeningMode === 'manual' && (
                        <ReviewDetails title="Screening Answers" entries={form.answers.filter((answer) => answer.answer)} formatEntry={(answer) => [answer.question, answer.answer]} />
                    )}
                    <ReviewDetails title="Experience History" entries={cleanEntries(form.experienceEntries)} formatEntry={(entry) => [entry.role, entry.company, entry.duration, entry.location, entry.description]} />
                    <ReviewDetails title="Education History" entries={cleanEntries(form.educationEntries)} formatEntry={(entry) => [entry.degree, entry.fieldOfStudy, entry.institution, entry.year, entry.grade]} />
                    <ReviewDetails title="Projects" entries={cleanEntries(form.projectEntries)} formatEntry={(entry) => [entry.name, entry.technologies, entry.description]} />
                </FormCard>
            )}

            <div className="mt-5 flex items-center justify-between gap-4">
                {result && (
                    <div role="status" className={`flex-1 flex items-start gap-3 px-5 py-4 rounded-xl border text-sm font-medium ${result.notScored ? 'bg-amber-50 border-amber-200 text-amber-800' : result.success ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
                        <FontAwesomeIcon icon={result.success ? faCircleCheck : faCircleXmark} className="mt-0.5 shrink-0" />
                        <div className="flex-1">
                            <div>{result.message}</div>
                            {result.applicationId && (
                                <button
                                    type="button"
                                    onClick={() => navigate(`/admin/candidate/${result.applicationId}`)}
                                    className="mt-3 inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-500"
                                >
                                    {result.screeningMode === 'ai_call' ? 'Review & Approve Call' : 'View Candidate & ATS Status'}
                                </button>
                            )}
                        </div>
                    </div>
                )}
                <div className="ml-auto flex gap-3">
                    {step > 0 && (
                        <button type="button" onClick={() => setStep((current) => current - 1)} className={`${buttonClass} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}>
                            <FontAwesomeIcon icon={faArrowLeft} /> Back
                        </button>
                    )}
                    {step < steps.length - 1 ? (
                        // Without the keys both buttons are one element, and the click that opens the
                        // last step would then submit the form.
                        <button
                            key="continue"
                            type="button"
                            disabled={parsing || !canContinue}
                            onClick={() => setStep((current) => current + 1)}
                            className={`${buttonClass} bg-gradient-to-r from-indigo-600 to-violet-600 text-white`}
                        >
                            {step === 1 && !file ? 'Skip Resume & Continue' : 'Continue'}
                            <FontAwesomeIcon icon={faArrowRight} />
                        </button>
                    ) : (
                        <button
                            key="submit"
                            type="submit"
                            disabled={uploading || !form.jobId || !form.candidateName.trim() || !form.candidateEmail.trim() || !screeningReady}
                            className={`${buttonClass} bg-emerald-500 text-white hover:bg-emerald-400`}
                        >
                            <FontAwesomeIcon icon={uploading ? faSpinner : faCircleCheck} spin={uploading} />
                            {uploading ? 'Submitting...' : form.screeningMode === 'ai_call' ? 'Submit for Phone Screening' : 'Submit & Start ATS Scoring'}
                        </button>
                    )}
                </div>
            </div>
        </form>
    );
}

export default function ManualUploadPage() {
    return <UploadResumesPage initialMode="single" />;
}

// The job-dependent part of the form: its screening questions (blank answers)
// and, when it has none, the not_required mode.
function jobSelection(job) {
    const questions = jobScreeningQuestions(job);
    return { jobId: job?.id || '', answers: questions, screeningMode: questions.length ? '' : 'not_required' };
}

function StepBar({ step }) {
    return (
        <div className="flex items-center max-w-3xl mb-7 overflow-x-auto py-1 -mx-2 px-2 sm:mx-0 sm:px-1">
            {steps.map((item, index) => (
                <div key={item.label} className={`flex items-center ${index < steps.length - 1 ? 'flex-1' : ''}`}>
                    <div className="flex flex-col items-center gap-1.5">
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm ${index < step ? 'bg-emerald-500 text-white' : index === step ? 'bg-indigo-600 text-white ring-4 ring-indigo-100' : 'bg-slate-100 text-slate-400'}`}>
                            <FontAwesomeIcon icon={index < step ? faCircleCheck : item.icon} />
                        </div>
                        <span className={`text-[0.6rem] sm:text-[0.68rem] font-semibold ${index === step ? 'text-indigo-600' : index < step ? 'text-emerald-600' : 'text-slate-400'}`}>{item.label}</span>
                    </div>
                    {index < steps.length - 1 && <div className={`flex-1 h-0.5 mx-0.5 sm:mx-3 mb-5 ${index < step ? 'bg-emerald-400' : 'bg-slate-200'}`} />}
                </div>
            ))}
        </div>
    );
}

function FormCard({ icon, title, children }) {
    return (
        <section className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-visible">
            <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                {icon && <div className="w-8 h-8 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600 text-sm"><FontAwesomeIcon icon={icon} /></div>}
                <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
            </div>
            <div className="px-6 py-5">{children}</div>
        </section>
    );
}

function ReviewPanel({ title, children }) {
    return (
        <section className="border border-slate-200 rounded-xl bg-slate-50 px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">{title}</div>
            <div className="divide-y divide-slate-200">{children}</div>
        </section>
    );
}

function ReviewRow({ label, value }) {
    return (
        <div className="flex justify-between gap-4 py-2 text-sm">
            <span className="text-slate-500">{label}</span>
            <span className="text-right font-semibold text-slate-800">{value || '—'}</span>
        </div>
    );
}

function ReviewDetails({ title, entries, formatEntry }) {
    if (entries.length === 0) return null;
    return (
        <section className="mt-4 border border-slate-200 rounded-xl bg-slate-50 px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">{title}</div>
            {entries.map((entry, index) => (
                <div key={`${title}-${index}`} className="py-2 border-t first:border-t-0 border-slate-200 text-sm text-slate-700">
                    <span className="font-semibold mr-2">{index + 1}.</span>
                    {formatEntry(entry).filter(Boolean).join(' | ')}
                </div>
            ))}
        </section>
    );
}

// `as="div"` is for a control with its own popup, which a wrapping label would re-click.
function Field({ label, required, children, as: Tag = 'label' }) {
    return <Tag className="block"><span className={labelClass}>{label} {required && <span className="text-red-500">*</span>}</span>{children}</Tag>;
}

function EntrySection({ title, entries, onAdd, onRemove, children }) {
    return (
        <div className="mt-6 first:mt-0">
            <div className="flex items-center justify-between mb-3">
                <div className="text-sm font-bold text-slate-800">{title}</div>
                <button type="button" onClick={onAdd} className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50">
                    <FontAwesomeIcon icon={faPlus} /> Add
                </button>
            </div>
            <div className="space-y-3">
                {entries.map((entry, index) => (
                    <div key={`${title}-${index}`} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                        <div className="flex justify-between items-center mb-3">
                            <span className="text-xs font-bold text-slate-500">{title} #{index + 1}</span>
                            <button type="button" onClick={() => onRemove(index)} className="text-xs text-red-600 font-semibold"><FontAwesomeIcon icon={faTrash} className="mr-1" />Remove</button>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{children(entry, index)}</div>
                    </div>
                ))}
            </div>
        </div>
    );
}

function EntryInput({ label, value, onChange }) {
    return <Field label={label}><input className={inputClass} value={value} onChange={(event) => onChange(event.target.value)} /></Field>;
}

function EntryTextArea({ label, value, onChange }) {
    return <div className="md:col-span-2"><Field label={label}><textarea rows={2} className={textareaClass} value={value} onChange={(event) => onChange(event.target.value)} /></Field></div>;
}

function cleanEntries(entries) {
    return entries.filter((entry) => Object.values(entry).some((value) => String(value || '').trim()));
}

function formatValue(value) {
    return value ? value.replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase()) : null;
}

function hydrateFromResume(parsed = {}, setForm) {
    setForm((current) => ({
        ...current,
        candidateName: parsed.name || current.candidateName,
        candidateEmail: parsed.email || current.candidateEmail,
        phone: parsed.phone || current.phone,
        location: parsed.location || current.location,
        linkedIn: parsed.linkedIn || current.linkedIn,
        github: parsed.github || current.github,
        totalExperience: parsed.totalYearsExperience != null ? String(parsed.totalYearsExperience) : current.totalExperience,
        currentCompany: parsed.experience?.[0]?.company || current.currentCompany,
        experienceEntries: normalizeParsedEntries(parsed.experience, emptyExperience, ['company', 'role', 'duration', 'location', 'description']),
        educationEntries: normalizeParsedEntries(parsed.education, emptyEducation, ['institution', 'degree', 'fieldOfStudy', 'year', 'grade']),
        projectEntries: normalizeProjects(parsed.projects)
    }));
}

function normalizeParsedEntries(entries, factory, keys) {
    const normalized = (Array.isArray(entries) ? entries : []).map((entry) => (
        Object.fromEntries(keys.map((key) => [key, entry?.[key] || '']))
    )).filter((entry) => Object.values(entry).some(Boolean));
    return normalized.length ? normalized : [factory()];
}

function normalizeProjects(entries) {
    const normalized = (Array.isArray(entries) ? entries : []).map((entry) => ({
        name: entry?.name || '',
        technologies: Array.isArray(entry?.technologies) ? entry.technologies.join(', ') : (entry?.technologies || ''),
        description: entry?.description || ''
    })).filter((entry) => entry.name || entry.technologies || entry.description);
    return normalized.length ? normalized : [emptyProject()];
}
