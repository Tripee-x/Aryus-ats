import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import apiClient from '../../api/apiClient';
import useCompanyList from '../../hooks/useCompanyList';
import { useRecordingOff } from '../../hooks/useDemoConfig';
import { useToast } from '../../hooks/useToast';
import JobActionModal from '../../components/JobActionModal';
import { isClientPoolJob } from '../../utils/jobRecommendations';
import ClientPoolJobMode from '../../components/ClientPoolJobMode';
import { usePermissions } from '../../hooks/usePermissions';
import JobCompanyMismatch from '../../components/JobCompanyMismatch';
import JDAutoFillModal from '../../components/JDAutoFillModal';
import { xlsxBufferToGrid, csvTextToGrid } from '../../utils/spreadsheetGrid';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faArrowLeft, faArrowRight, faBriefcase, faListCheck, faWrench,
    faCircleQuestion, faRobot, faGear, faCheck,
    faPlus, faSpinner, faFileArrowUp,
    faChevronRight, faXmark, faBolt, faChevronDown, faMagnifyingGlass, faUsersViewfinder
} from '@fortawesome/free-solid-svg-icons';
import { Briefcase } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

// ─── Searchable SPOC dropdown ─────────────────────────────────────────────────
function SpocSearchDropdown({ spocs, value, onChange, disabled, loading }) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const ref = useRef(null);

    const selected = spocs.find(s => s.id === value) || null;

    // Close on outside click
    useEffect(() => {
        const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);

    const filtered = spocs.filter(s => {
        const q = query.toLowerCase();
        return !q || s.name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q) || (s.designation || '').toLowerCase().includes(q);
    });

    const handleSelect = (spoc) => {
        onChange(spoc.id);
        setQuery('');
        setOpen(false);
    };

    const handleClear = (e) => {
        e.stopPropagation();
        onChange('');
        setQuery('');
        setOpen(false);
    };

    if (loading) return (
        <div className="h-10 flex items-center px-3.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-400 text-sm gap-2">
            <div className="w-3.5 h-3.5 rounded-full border-2 border-slate-300 border-t-indigo-400 animate-spin" />
            Loading SPOCs…
        </div>
    );

    if (spocs.length === 0) return (
        <div className="h-10 flex items-center px-3.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-700 text-sm">
            No SPOCs for this company — add one in Company settings.
        </div>
    );

    return (
        <div ref={ref} className="relative">
            {/* Trigger */}
            <button
                type="button"
                disabled={disabled}
                onClick={() => { setOpen(o => !o); setQuery(''); }}
                className={`w-full h-10 px-3.5 rounded-xl border text-sm flex items-center gap-2 transition-all outline-none
                    ${open ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-slate-300'}
                    ${disabled ? 'bg-slate-50 text-slate-400 cursor-not-allowed' : 'bg-white text-slate-800 cursor-pointer'}`}
            >
                {selected ? (
                    <span className="flex items-center gap-2 flex-1 min-w-0">
                        <span className="w-6 h-6 rounded-full bg-violet-100 text-violet-700 flex items-center justify-center text-[0.65rem] font-bold flex-shrink-0">
                            {selected.name[0].toUpperCase()}
                        </span>
                        <span className="font-semibold text-slate-800 truncate">{selected.name}</span>
                        <span className="text-xs text-slate-400 truncate">{selected.email}</span>
                    </span>
                ) : (
                    <span className="flex-1 text-slate-400 text-left">Search SPOC by name, email or designation…</span>
                )}
                <span className="flex items-center gap-1 flex-shrink-0 ml-auto">
                    {selected && (
                        <span onClick={handleClear} className="w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors">
                            <FontAwesomeIcon icon={faXmark} className="text-[0.6rem]" />
                        </span>
                    )}
                    <FontAwesomeIcon icon={faChevronDown} className={`text-slate-400 text-[0.6rem] transition-transform ${open ? 'rotate-180' : ''}`} />
                </span>
            </button>

            {/* Dropdown */}
            {open && (
                <div className="absolute z-30 left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                    {/* Search input */}
                    <div className="px-3 py-2 border-b border-slate-100">
                        <div className="relative">
                            <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-xs" />
                            <input
                                autoFocus
                                className="w-full h-8 pl-7 pr-3 text-sm rounded-lg border border-slate-200 bg-slate-50 outline-none focus:ring-1 focus:ring-indigo-400 focus:border-indigo-400 placeholder:text-slate-400 transition-all"
                                placeholder="Type to filter…"
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                onClick={e => e.stopPropagation()}
                            />
                        </div>
                    </div>

                    {/* Results */}
                    <div className="max-h-52 overflow-y-auto">
                        {filtered.length === 0 ? (
                            <div className="px-4 py-3 text-sm text-slate-400 text-center">No matches found</div>
                        ) : filtered.map(spoc => (
                            <button
                                key={spoc.id}
                                type="button"
                                onClick={() => handleSelect(spoc)}
                                className={`w-full text-left px-4 py-2.5 flex items-center gap-3 hover:bg-indigo-50 transition-colors ${spoc.id === value ? 'bg-indigo-50' : ''}`}
                            >
                                <span className="w-7 h-7 rounded-full bg-violet-100 text-violet-700 flex items-center justify-center text-xs font-bold flex-shrink-0">
                                    {spoc.name[0].toUpperCase()}
                                </span>
                                <span className="flex-1 min-w-0">
                                    <span className="text-sm font-semibold text-slate-800 block truncate">{spoc.name}</span>
                                    <span className="text-xs text-slate-400 truncate block">
                                        {spoc.email}{spoc.designation ? ` · ${spoc.designation}` : ''}
                                    </span>
                                </span>
                                {spoc.id === value && <FontAwesomeIcon icon={faCheck} className="text-indigo-500 text-xs flex-shrink-0" />}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

// ─── Predefined question bank keyed by skill/topic ───
const QUESTION_BANK = {
    general: [
        'Tell us about yourself and your professional background.',
        'Why are you interested in this role?',
        'What are your strengths and weaknesses?',
        'Where do you see yourself in 5 years?',
        'Are you comfortable relocating if required?',
        'What is your expected CTC (in LPA)?',
        'What is your current CTC (in LPA)?',
        'What is your notice period?',
        'Are you currently interviewing with other companies?',
        'Do you have any prior work experience relevant to this role?',
    ],
    javascript: [
        'How comfortable are you with JavaScript ES6+ features?',
        'Explain the difference between `var`, `let`, and `const`.',
        'What is the event loop in JavaScript?',
        'Have you worked with asynchronous JavaScript (Promises, async/await)?',
        'Describe your experience with TypeScript.',
    ],
    react: [
        'How many years of React.js experience do you have?',
        'Explain the concept of React hooks.',
        'Have you used state management libraries like Redux or Zustand?',
        'Describe your experience with React performance optimization.',
        'Have you built any production-level React applications?',
    ],
    node: [
        'How comfortable are you with Node.js and Express.js?',
        'Have you worked with REST APIs or GraphQL?',
        'Describe your experience with database integration in Node.js.',
        'Have you worked with microservices architecture?',
    ],
    python: [
        'How many years of Python experience do you have?',
        'Have you worked with Python frameworks like Django or FastAPI?',
        'Describe your experience with Python data structures and algorithms.',
        'Have you used Python for data analysis or machine learning?',
    ],
    java: [
        'How many years of Java experience do you have?',
        'Are you familiar with Java frameworks like Spring Boot?',
        'Describe your experience with multithreading in Java.',
        'Have you worked with JVM performance tuning?',
    ],
    sql: [
        'Are you comfortable writing complex SQL queries?',
        'Have you worked with database design and normalization?',
        'Do you have experience with query optimization?',
        'Have you used NoSQL databases like MongoDB or Redis?',
    ],
    aws: [
        'What AWS services have you worked with?',
        'Do you have any AWS certifications?',
        'Have you set up CI/CD pipelines on AWS?',
        'Describe your experience with AWS Lambda or serverless architecture.',
    ],
    devops: [
        'Are you familiar with Docker and Kubernetes?',
        'Have you worked with CI/CD tools like Jenkins, GitHub Actions, or GitLab CI?',
        'Describe your experience with infrastructure as code (Terraform, Ansible).',
        'Do you have experience monitoring production systems?',
    ],
    design: [
        'Are you proficient with Figma or Adobe XD?',
        'How do you approach user research?',
        'Can you walk us through your design process for a recent project?',
        'Do you have experience with design systems?',
    ],
    management: [
        'How many people have you managed directly?',
        'Describe your experience with agile/scrum methodologies.',
        'How do you handle conflicts within a team?',
        'What tools do you use for project tracking?',
    ],
    hr: [
        'How many years of HR experience do you have?',
        'Are you familiar with HRIS tools?',
        'Describe your experience with talent acquisition and on-boarding.',
        'Have you handled employee performance reviews?',
    ],
    sales: [
        'What is the largest deal you have closed?',
        'Which CRM tools are you experienced with?',
        'Describe your sales process from lead generation to closing.',
        'How comfortable are you with cold calling or outbound sales?',
    ],
    finance: [
        'Are you familiar with financial modelling and analysis?',
        'Have you worked with ERP systems like SAP or Oracle?',
        'Describe your experience with budgeting and forecasting.',
        'Do you hold any finance certifications (CA, CFA, CPA)?',
    ],
};

const skillToKeys = (skill) => {
    const s = skill.toLowerCase();
    if (s.includes('react')) return 'react';
    if (s.includes('node') || s.includes('express')) return 'node';
    if (s.includes('javascript') || s.includes('typescript') || s.includes('js')) return 'javascript';
    if (s.includes('python')) return 'python';
    if (s.includes('java') && !s.includes('javascript')) return 'java';
    if (s.includes('sql') || s.includes('mysql') || s.includes('postgres') || s.includes('mongodb') || s.includes('database')) return 'sql';
    if (s.includes('aws') || s.includes('azure') || s.includes('gcp') || s.includes('cloud')) return 'aws';
    if (s.includes('docker') || s.includes('kubernetes') || s.includes('devops') || s.includes('ci/cd')) return 'devops';
    if (s.includes('figma') || s.includes('design') || s.includes('ui') || s.includes('ux')) return 'design';
    if (s.includes('manag') || s.includes('lead') || s.includes('scrum') || s.includes('agile')) return 'management';
    if (s.includes('hr') || s.includes('human resource') || s.includes('recruit')) return 'hr';
    if (s.includes('sales') || s.includes('crm') || s.includes('business develop')) return 'sales';
    if (s.includes('financ') || s.includes('account') || s.includes('audit')) return 'finance';
    return null;
};

const getSuggestedQuestions = (requiredSkills, preferredSkills, description) => {
    const all = new Set();
    QUESTION_BANK.general.forEach(q => all.add(q));
    const allSkills = [...(requiredSkills || []), ...(preferredSkills || [])];
    const usedKeys = new Set();
    allSkills.forEach(skill => {
        const key = skillToKeys(skill);
        if (key && !usedKeys.has(key)) {
            usedKeys.add(key);
            (QUESTION_BANK[key] || []).forEach(q => all.add(q));
        }
    });
    if (description) {
        const desc = description.toLowerCase();
        Object.keys(QUESTION_BANK).forEach(key => {
            if (key !== 'general' && !usedKeys.has(key) && desc.includes(key)) {
                usedKeys.add(key);
                (QUESTION_BANK[key] || []).forEach(q => all.add(q));
            }
        });
    }
    return [...all];
};

const STAGES = [
    { id: 1, label: 'Basic Details', icon: faListCheck },
    { id: 2, label: 'Job Details', icon: faBriefcase },
    { id: 3, label: 'Skills', icon: faWrench },
    { id: 4, label: 'Screening', icon: faCircleQuestion },
    { id: 5, label: 'Interview Qs', icon: faRobot },
    { id: 6, label: 'Settings', icon: faGear },
];

const emptyOptionSet = { cities: [], departments: [], skills: [] };
const stageAliases = { mcq_round: 'ai_round', chat_round: 'ai_round', video_round: 'ai_round', chat_review: 'ai_review', video_review: 'ai_review' };
const stageOverrides = {
    ai_round: { key: 'ai_round', label: 'AI Round', description: 'One AI assessment with the parts chosen for the job', skippable: true, statusLabel: 'AI Round' },
    ai_review: { key: 'ai_review', label: 'AI Review', description: 'Review the combined AI round report', skippable: true, statusLabel: 'AI Review' }
};
const JOB_CREATION_VISIBLE_STAGES = new Set([
    'shortlist',
    'ai_round',
    'ai_review',
    'tech_team_review',
    'client_submission',
    'document_check'
]);
const normalizePipelineStages = (stages = []) => {
    const byKey = new Map();
    for (const stage of stages) {
        const key = stageAliases[stage.key] || stage.key;
        const normalized = stageOverrides[key] || { ...stage, key };
        if (!byKey.has(key)) byKey.set(key, normalized);
    }
    return [...byKey.values()];
};

// ─── Style constants ───
const inputCls = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const textareaCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 resize-vertical';
const selectCls = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all appearance-none cursor-pointer';
const labelCls = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';
const cardCls = 'bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] p-6';
const btnBase = 'inline-flex items-center justify-center gap-2 font-semibold rounded-xl transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed';
const btnPrimary = `${btnBase} h-9 px-4 text-sm bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5`;
const btnSecondary = `${btnBase} h-9 px-4 text-sm bg-white border border-slate-200 hover:border-slate-300 text-slate-700 hover:bg-slate-50`;
const btnSm = 'h-8 px-3 text-xs';

export default function JobFormPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const isEdit = !!id;
    const [searchParams, setSearchParams] = useSearchParams();
    const poolHidden = usePermissions().isModuleHidden('client_pool');
    const [poolJobRequested, setClientPoolMode] = useState(!id && searchParams.get('company') === 'client-pool');
    const clientPoolMode = poolJobRequested && !poolHidden;

    const [currentStage, setCurrentStage] = useState(1);
    const [saving, setSaving] = useState(false);
    const [parsing, setParsing] = useState(false);
    const [showJDModal, setShowJDModal] = useState(false);
    const [options, setOptions] = useState(emptyOptionSet);
    const [availableStages, setAvailableStages] = useState([]);
    const [requiredSkillInput, setRequiredSkillInput] = useState('');
    const [preferredSkillInput, setPreferredSkillInput] = useState('');
    const [customQuestion, setCustomQuestion] = useState('');
    const [customInterviewQuestion, setCustomInterviewQuestion] = useState('');
    const [bulkPasteText, setBulkPasteText] = useState('');
    const [staffList, setStaffList] = useState([]);
    const excelInputRef = useRef(null);

    const [companies, setCompanies] = useState([]);
    const [namedCompany, setNamedCompany] = useState(null); // the one the job description is about
    const [showSaveConfirm, setShowSaveConfirm] = useState(false);
    const [referenceLoading, setReferenceLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [jobLoading, setJobLoading] = useState(isEdit);
    const [currentUser, setCurrentUser] = useState(null);
    const [jobStatus, setJobStatus] = useState(null);
    const [classifying, setClassifying] = useState(false);

    const [form, setForm] = useState({
        title: '',
        department: '',
        industryType: '',
        numberOfOpenings: '',
        location: '',
        jobType: 'full_time',
        workMode: 'onsite',
        joiningDate: '',
        educationQualification: '',
        description: '',
        jdFileUrl: '',
        requiredSkills: [],
        preferredSkills: [],
        minExperience: '',
        maxExperience: '',
        salaryMin: '',
        salaryMax: '',
        screeningQuestions: [],
        interviewQuestions: [],
        mcqQuestions: [],
        questionTaskAssigneeId: '',
        interviewSettings: { mcqQuestions: 10, chatQuestions: 10, difficulty: 'intermediate' },
        pipelineStages: ['shortlist', 'ai_round', 'ai_review', 'tech_team_review', 'client_submission', 'document_check'],
        companyId: '',
        groupId: '',
        spocId: ''
    });
    const recordingOff = useRecordingOff();
    const videoQuestions = recordingOff ? 0 : Math.max(0, parseInt(form.interviewSettings.videoQuestions ?? 5, 10) || 0);
    const { toast } = useToast();

    const safeParseJSON = (s, fb = []) => { try { return JSON.parse(s); } catch { return fb; } };

    const classifyViaAI = async (questions) => {
        if (!questions.length) return [];
        try {
            const res = await apiClient.post('/jobs/classify-questions', { questions });
            return res.data.classified || questions.map(q => ({ question: q, category: 'personal' }));
        } catch {
            return questions.map(q => ({ question: q, category: 'personal' }));
        }
    };

    const normalizeQuestions = (arr) =>
        (Array.isArray(arr) ? arr : [])
            .map(q => {
                if (typeof q === 'object' && q !== null && q.question) {
                    return { question: q.question, category: q.category === 'technical' ? 'technical' : 'personal' };
                }
                const text = String(q || '').trim();
                return text ? { question: text, category: 'personal' } : null;
            })
            .filter(Boolean);

    const mergeOptions = (existing, values) => {
        const set = new Set(existing);
        for (const value of values) {
            const trimmed = String(value || '').trim();
            if (trimmed) set.add(trimmed);
        }
        return [...set].sort((a, b) => a.localeCompare(b));
    };

    useEffect(() => {
        const requests = [
            apiClient.get('/jobs/options')
            .then((res) => setOptions({
                cities: res.data?.cities || [],
                departments: res.data?.departments || [],
                skills: res.data?.skills || []
            }))
            .catch((err) => console.error(err)),

            apiClient.get('/jobs/pipeline-stages')
            .then((res) => setAvailableStages(
                normalizePipelineStages(res.data?.stages || [])
                    .filter(stage => JOB_CREATION_VISIBLE_STAGES.has(stage.key))
            ))
            .catch((err) => console.error(err)),

            apiClient.get('/users?role=staff')
            .then((res) => setStaffList(res.data || []))
            .catch(() => {}),

            apiClient.get('/companies')
            .then((res) => {
                setCompanies(res.data || []);
            })
            .catch(() => {})
        ];

        Promise.allSettled(requests).finally(() => setReferenceLoading(false));
    }, []);

    useEffect(() => {
        apiClient.get('/user').then(r => {
            const user = r.data;
            setCurrentUser(user);
            if (!isEdit && user?.companyId) {
                setForm(f => ({
                    ...f,
                    companyId: f.companyId || user.companyId,
                    groupId: f.groupId || user.groupId || ''
                }));
            }
        }).catch(() => {});
    }, [isEdit]);

    useEffect(() => {
        if (!isEdit) return;
        apiClient.get(`/jobs/${id}`)
            .then(res => {
                const j = res.data;
                const requiredSkills = safeParseJSON(j.requiredSkills);
                const preferredSkills = safeParseJSON(j.preferredSkills);
                setJobStatus(j.status);
                setForm({
                    title: j.title || '',
                    department: j.department || '',
                    industryType: j.industryType || '',
                    numberOfOpenings: j.numberOfOpenings ?? '',
                    location: j.location || '',
                    jobType: j.jobType || 'full_time',
                    workMode: j.workMode || 'onsite',
                    joiningDate: j.joiningDate || '',
                    educationQualification: j.educationQualification || '',
                    description: j.description || '',
                    jdFileUrl: j.jdFileUrl || '',
                    requiredSkills,
                    preferredSkills,
                    minExperience: j.minExperience ?? '',
                    maxExperience: j.maxExperience ?? '',
                    salaryMin: j.salaryMin ?? '',
                    salaryMax: j.salaryMax ?? '',
                    screeningQuestions: safeParseJSON(j.screeningQuestions),
                    interviewQuestions: normalizeQuestions(safeParseJSON(j.interviewQuestions)),
                    mcqQuestions: safeParseJSON(j.mcqQuestions),
                    questionTaskAssigneeId: j.questionTaskAssigneeId || '',
                    interviewSettings: safeParseJSON(j.interviewSettings, { mcqQuestions: 10, chatQuestions: 10, difficulty: 'intermediate' }),
                    pipelineStages: (safeParseJSON(j.pipelineConfig, { stages: [] }).stages || [])
                        .map(s => stageAliases[s] || s)
                        .filter((s, idx, arr) => arr.indexOf(s) === idx),
                    companyId: j.companyId || '',
                    groupId: (j.companyId && j.groupId) || '',
                    spocId: (j.companyId && j.spocId) || ''
                });
                setOptions((current) => ({
                    cities: mergeOptions(current.cities, [j.location]),
                    departments: mergeOptions(current.departments, [j.department]),
                    skills: mergeOptions(current.skills, [...requiredSkills, ...preferredSkills])
                }));
            })
            .catch(err => setLoadError(err.response?.data?.error || 'The job could not be loaded.'))
            .finally(() => setJobLoading(false));
    }, [id, isEdit]);

    const handleChange = (field, value) => setForm(f => ({ ...f, [field]: typeof value === 'function' ? value(f[field]) : value }));

    const { rows: companyGroups, loading: groupsLoading } = useCompanyList(form.companyId, 'groups');
    const { rows: companySpocs } = useCompanyList(form.companyId, 'spocs');
    // The user's own group when they have one, then the chosen group, then the first.
    const ownGroupId = currentUser?.groupId && companyGroups.find(g => g.id === currentUser.groupId)?.id;
    const groupId = ownGroupId || form.groupId || companyGroups[0]?.id || '';

    // Apply AI-extracted JD fields to the form
    const handleJDApply = (updates) => {
        setNamedCompany(updates.namedCompany || null);
        setForm(prev => {
            const next = { ...prev };
            if (updates.title)               next.title               = updates.title;
            if (updates.department)          next.department          = updates.department;
            if (updates.location)            next.location            = updates.location;
            if (updates.jobType)             next.jobType             = updates.jobType;
            if (updates.workMode)            next.workMode            = updates.workMode;
            if (updates.numberOfOpenings)    next.numberOfOpenings    = updates.numberOfOpenings;
            if (updates.minExperience)       next.minExperience       = updates.minExperience;
            if (updates.maxExperience)       next.maxExperience       = updates.maxExperience;
            if (updates.salaryMin)           next.salaryMin           = updates.salaryMin;
            if (updates.salaryMax)           next.salaryMax           = updates.salaryMax;
            if (updates.educationQualification) next.educationQualification = updates.educationQualification;
            if (updates.industryType)        next.industryType        = updates.industryType;
            if (updates.description)         next.description         = updates.description;
            if (updates.requiredSkills?.length)  next.requiredSkills  = [...new Set([...prev.requiredSkills,  ...updates.requiredSkills])];
            if (updates.preferredSkills?.length) next.preferredSkills = [...new Set([...prev.preferredSkills, ...updates.preferredSkills])];
            if (updates.interviewQuestions?.length) {
                // Normalize to { question, category, source } objects. source:'jd'
                // marks this batch as JD-generated — see the REPLACE note below for
                // why that tag exists.
                const normalized = updates.interviewQuestions.map(q =>
                    typeof q === 'string' ? { question: q, category: 'personal', source: 'jd' } : { ...q, source: 'jd' }
                );
                // Replace the previous JD-generated batch, don't add to it. Editing a JD and
                // re-running auto-fill is the normal workflow, and an exact-match dedup misses
                // the same question reworded, so appending would pile up near-duplicates.
                // Manually added / bulk-pasted / excel-imported questions have no 'jd' source
                // tag and are left untouched.
                const keepManual = prev.interviewQuestions.filter((q) => q.source !== 'jd');
                next.interviewQuestions = [...keepManual, ...normalized];
            }
            return next;
        });
        // Keep the normal flow: complete Basic Details first, then review JD in Step 2.
        setCurrentStage(1);
    };

    const questionWarnings = useMemo(() => {
        const personal  = form.interviewQuestions.filter(q => q.category !== 'technical').length;
        const technical = form.interviewQuestions.filter(q => q.category === 'technical').length;
        const total     = form.interviewQuestions.length;
        const chatQs    = form.interviewSettings.chatQuestions  || 0;
        const videoQs   = videoQuestions;
        const mcqQs     = form.interviewSettings.mcqQuestions   || 0;
        const warns     = [];

        // Overall pool vs rounds
        const needed = chatQs + videoQs;
        if (needed > 0 && total < needed)
            warns.push(`Only ${total} question${total !== 1 ? 's' : ''} added — ${needed} recommended for the ${videoQs > 0 ? 'chat and video rounds' : 'chat round'}. Add ${needed - total} more for better AI reference.`);

        // Personal: chat needs ~50%
        const needPersonal = Math.ceil(chatQs * 0.5);
        if (chatQs > 0 && personal < needPersonal)
            warns.push(`Chat round targets 50% personal/professional questions — only ${personal} added, need ~${needPersonal}. Add ${needPersonal - personal} more personal questions.`);

        // Technical: video needs ~80%
        const needTechVideo = Math.round(videoQs * 0.8);
        if (videoQs > 0 && technical < needTechVideo)
            warns.push(`Video round targets 80% technical questions — only ${technical} added, need ~${needTechVideo}. Add ${needTechVideo - technical} more technical questions.`);

        // Technical: MCQ needs references
        if (mcqQs > 0 && technical < 3)
            warns.push(`MCQ round uses technical questions as AI reference — only ${technical} technical question${technical !== 1 ? 's' : ''} added. Add at least 3–5 for quality MCQs.`);

        return warns;
    }, [form.interviewQuestions, form.interviewSettings, videoQuestions]);

    const addSkill = (field, inputValue, setter) => {
        const chosen = inputValue.trim();
        if (!chosen) return;
        if (!form[field].includes(chosen)) handleChange(field, [...form[field], chosen]);
        setOptions((current) => ({ ...current, skills: mergeOptions(current.skills, [chosen]) }));
        setter('');
    };

    const removeSkill = (field, skill) => handleChange(field, form[field].filter(s => s !== skill));

    const toggleQuestion = (questionText) => {
        const exists = form.screeningQuestions.some(q => q.question === questionText);
        if (exists) {
            handleChange('screeningQuestions', form.screeningQuestions.filter(q => q.question !== questionText));
        } else {
            handleChange('screeningQuestions', [...form.screeningQuestions, { question: questionText, type: 'text', required: true }]);
        }
    };

    const addCustomQuestion = () => {
        const q = customQuestion.trim();
        if (!q) return;
        if (!form.screeningQuestions.some(sq => sq.question === q)) {
            handleChange('screeningQuestions', [...form.screeningQuestions, { question: q, type: 'text', required: true }]);
        }
        setCustomQuestion('');
    };

    const removeQuestion = (idx) => handleChange('screeningQuestions', form.screeningQuestions.filter((_, i) => i !== idx));

    const toggleQuestionRequired = (idx) => handleChange('screeningQuestions', form.screeningQuestions.map((question, i) => (
        i === idx ? { ...question, required: question.required === false } : question
    )));

    const handleParseJD = async () => {
        if (!form.description.trim()) return alert('Enter JD text first');
        setParsing(true);
        try {
            const url = isEdit ? `/jobs/${id}/parse-jd` : '/jobs/parse-jd';
            const res = await apiClient.post(url, { description: form.description });
            const parsed = res.data;
            if (parsed.requiredSkills?.length) {
                handleChange('requiredSkills', parsed.requiredSkills);
                setOptions((current) => ({ ...current, skills: mergeOptions(current.skills, parsed.requiredSkills) }));
            }
            if (parsed.preferredSkills?.length) {
                handleChange('preferredSkills', parsed.preferredSkills);
                setOptions((current) => ({ ...current, skills: mergeOptions(current.skills, parsed.preferredSkills) }));
            }
            // Field names match parseJd's output (minExperience/maxExperience).
            if (parsed.minExperience !== null && parsed.minExperience !== undefined) handleChange('minExperience', parsed.minExperience);
            if (parsed.maxExperience !== null && parsed.maxExperience !== undefined) handleChange('maxExperience', parsed.maxExperience);
            if (parsed.jobTitle && !form.title) handleChange('title', parsed.jobTitle);
            if (parsed.department && !form.department) {
                handleChange('department', parsed.department);
                setOptions((current) => ({ ...current, departments: mergeOptions(current.departments, [parsed.department]) }));
            }
            if (parsed.location && !form.location) {
                handleChange('location', parsed.location);
                setOptions((current) => ({ ...current, cities: mergeOptions(current.cities, [parsed.location]) }));
            }
            if (parsed.interviewQuestions?.length) {
                const rawTexts = parsed.interviewQuestions.map(q => (typeof q === 'object' ? q.question : String(q)).trim()).filter(Boolean);
                if (rawTexts.length) {
                    setClassifying(true);
                    const classified = await classifyViaAI(rawTexts);
                    setClassifying(false);
                    // Replace the previous JD-generated batch rather than appending, for the same
                    // reason as handleJDApply: reworded questions would pile up. Manually added /
                    // bulk / excel questions carry no 'jd' source tag and survive untouched.
                    handleChange('interviewQuestions', (q) => {
                        const keepManual = q.filter((x) => x.source !== 'jd');
                        return [...keepManual, ...classified.map((c) => ({ ...c, source: 'jd' }))];
                    });
                }
            }
        } catch (err) {
            alert(err.response?.data?.error || 'Failed to parse JD');
        }
        setParsing(false);
    };

    const validateForSave = () => {
        if (!form.title || !form.description) return alert('Title and description are required');
        if (!form.location.trim()) return alert('Please enter a city');
        if (!form.department.trim()) return alert('Please enter a department');

        const aiSettings = {
            ...form.interviewSettings,
            mcqQuestions: Math.max(0, parseInt(form.interviewSettings.mcqQuestions, 10) || 0),
            chatQuestions: Math.max(0, parseInt(form.interviewSettings.chatQuestions, 10) || 0),
            videoQuestions
        };
        const aiRoundEnabled = form.pipelineStages.includes('ai_round');
        const aiQuestionTotal = aiSettings.mcqQuestions + aiSettings.chatQuestions + aiSettings.videoQuestions;
        if (aiRoundEnabled && aiQuestionTotal === 0) {
            setCurrentStage(6);
            alert('AI Round is selected, but no AI questions are configured. Add at least one MCQ, chat, or video question, or remove AI Round. AI Round will not happen without questions.');
            return false;
        }
        return true;
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        if (validateForSave()) setShowSaveConfirm(true);
    };

    const saveJob = async () => {
        const aiSettings = {
            ...form.interviewSettings,
            mcqQuestions: Math.max(0, parseInt(form.interviewSettings.mcqQuestions, 10) || 0),
            chatQuestions: Math.max(0, parseInt(form.interviewSettings.chatQuestions, 10) || 0),
            videoQuestions
        };
        const payload = {
            ...form,
            creationMode: !isEdit && clientPoolMode ? 'client_pool' : undefined,
            interviewSettings: aiSettings,
            mcqQuestions: [],
            location: form.location.trim(),
            department: form.department.trim(),
            pipelineConfig: { stages: form.pipelineStages },
            vendorId: null,
            groupId: groupId || null,
            spocId: form.spocId || null
        };

        setSaving(true);
        try {
            let saved;
            if (isEdit) {
                saved = (await apiClient.put(`/jobs/${id}`, payload)).data;
            } else {
                saved = (await apiClient.post('/jobs', payload)).data;
                if (isClientPoolJob(saved)) {
                    if (saved.notice) toast(saved.notice, 'warn', 8000);
                    setShowSaveConfirm(false);
                    navigate(`/admin/jobs/${saved.id}/recommendations`, { state: { justCreated: true } });
                    return;
                }
            }
            setShowSaveConfirm(false);
            // Something the server changed in what was asked for, such as a video round left out.
            if (saved?.notice) toast(saved.notice, 'warn', 8000);
            navigate('/admin/jobs');
        } catch (err) {
            alert(err.response?.data?.error || 'Failed to save');
        }
        setSaving(false);
    };

    const cityChoices = useMemo(() => mergeOptions(options.cities, [form.location]), [options.cities, form.location]);
    const departmentChoices = useMemo(() => mergeOptions(options.departments, [form.department]), [options.departments, form.department]);
    const skillChoices = useMemo(
        () => mergeOptions(options.skills, [...form.requiredSkills, ...form.preferredSkills]),
        [options.skills, form.requiredSkills, form.preferredSkills]
    );
    const suggestedQuestions = useMemo(
        () => getSuggestedQuestions(form.requiredSkills, form.preferredSkills, form.description),
        [form.requiredSkills, form.preferredSkills, form.description]
    );

    const canGoNext = () => {
        if (currentStage === 1) {
            const baseValid = form.title.trim() && form.department.trim();
            if (!clientPoolMode && form.companyId && !groupId) return false;
            return Boolean(baseValid);
        }
        if (currentStage === 2) return Boolean(form.description.trim() && form.location.trim());
        return true;
    };
    const aiRoundEnabled = form.pipelineStages.includes('ai_round');
    const aiQuestionTotal = ['mcqQuestions', 'chatQuestions']
        .reduce((total, key) => total + Math.max(0, parseInt(form.interviewSettings[key], 10) || 0), videoQuestions);

    const isLocked = isEdit && jobStatus === 'published' && currentUser?.role !== 'super_admin';
    // Staff may post for any company assigned to them (the API checks that); only a
    // company's own account, or staff with a single company, has the choice made for them.
    const companyLocked = ['spoc', 'company_hr', 'company_admin'].includes(currentUser?.role)
        || Boolean(currentUser?.companyId && companies.length <= 1);
    const selectJobMode = active => {
        setClientPoolMode(active);
        const params = new URLSearchParams(searchParams);
        if (active) params.set('company', 'client-pool'); else params.delete('company');
        setSearchParams(params, { replace: true });
        setForm(form => ({ ...form, companyId: active ? '' : currentUser?.companyId || '',
            groupId: active ? '' : currentUser?.groupId || '', spocId: '' }));
    };

    if (loadError) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;
    if (referenceLoading || jobLoading) {
        return (
            <AdminLayout>
                <div className="mb-6 flex items-center justify-between">
                    <div>
                        <div className="h-8 w-52 animate-pulse rounded-lg bg-slate-200" />
                        <div className="mt-2 h-4 w-72 animate-pulse rounded-md bg-slate-100" />
                    </div>
                    <div className="h-9 w-32 animate-pulse rounded-xl bg-slate-100" />
                </div>
                <div className={`${cardCls} mb-5 py-5`}>
                    <div className="flex gap-8">
                        {STAGES.map((stage) => (
                            <div key={stage.id} className="flex flex-1 flex-col items-center gap-2">
                                <div className="h-9 w-9 animate-pulse rounded-full bg-slate-200" />
                                <div className="h-3 w-16 animate-pulse rounded bg-slate-100" />
                            </div>
                        ))}
                    </div>
                </div>
                <div className={cardCls}>
                    <div className="h-5 w-36 animate-pulse rounded-md bg-slate-200" />
                    <div className="mb-6 mt-2 h-4 w-52 animate-pulse rounded-md bg-slate-100" />
                    <div className="grid grid-cols-2 gap-4">
                        {[1, 2, 3, 4, 5, 6].map((field) => (
                            <div key={field}>
                                <div className="mb-2 h-3 w-24 animate-pulse rounded bg-slate-100" />
                                <div className="h-10 animate-pulse rounded-xl bg-slate-100" />
                            </div>
                        ))}
                    </div>
                </div>
            </AdminLayout>
        );
    }

    return (
        <AdminLayout>
            {/* ── Header ── */}
            {/* JD Auto-fill Modal */}
            {showJDModal && (
                <JDAutoFillModal
                    onClose={() => setShowJDModal(false)}
                    onApply={handleJDApply}
                />
            )}

            <PageHeader
                icon={Briefcase}
                eyebrow="Recruitment Pipeline"
                title={isEdit ? 'Edit Job' : clientPoolMode ? 'Create job from the client pool' : 'Create New Job'}
                subtitle={isEdit ? 'Update job details and configuration' : 'Fill in the details to post a new position'}
                backButton={
                    <button className={btnSecondary} onClick={() => navigate('/admin/jobs')}>
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Back to Jobs
                    </button>
                }
                actions={
                    !isEdit && (
                        <button
                            onClick={() => setShowJDModal(true)}
                            className="inline-flex items-center gap-2 h-10 px-4 rounded-xl text-white text-sm font-bold transition-all hover:-translate-y-0.5"
                            style={{ background: 'linear-gradient(135deg, #4f46e5, #7c3aed)', boxShadow: '0 4px 14px rgba(79,70,229,0.3)' }}
                        >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>
                            </svg>
                            Auto-fill with JD
                        </button>
                    )
                }
            />

            {!isEdit && !poolHidden && <ClientPoolJobMode active={clientPoolMode} onSelect={selectJobMode} />}
            {isLocked && (
                <div className="flex items-start gap-3 mb-6 p-4 bg-amber-50 border border-amber-200 rounded-2xl">
                    <svg className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                        <rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                    </svg>
                    <div>
                        <p className="text-sm font-bold text-amber-800">This job is published and locked for editing.</p>
                        <p className="text-xs text-amber-600 mt-0.5">Only super admins can make changes to a published job. Contact your administrator.</p>
                    </div>
                </div>
            )}

            {/* ── Stage Progress Bar ── */}
            <div className={`${cardCls} mb-5 py-4`}>
                <div className="flex items-center overflow-x-auto py-1">
                    {STAGES.map((stage, idx) => (
                        <div key={stage.id} className={`flex items-center ${idx < STAGES.length - 1 ? 'flex-1' : ''}`}>
                            <button
                                type="button"
                                onClick={() => setCurrentStage(stage.id)}
                                className="flex flex-col items-center gap-1.5 bg-transparent border-0 cursor-pointer px-2 min-w-[72px]"
                            >
                                <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm transition-all ${
                                    currentStage === stage.id
                                        ? 'bg-indigo-600 text-white ring-4 ring-indigo-100'
                                        : currentStage > stage.id
                                        ? 'bg-emerald-500 text-white'
                                        : 'bg-slate-100 text-slate-400'
                                }`}>
                                    {currentStage > stage.id
                                        ? <FontAwesomeIcon icon={faCheck} className="text-xs" />
                                        : <FontAwesomeIcon icon={stage.icon} className="text-xs" />
                                    }
                                </div>
                                <span className={`text-[0.65rem] font-semibold whitespace-nowrap ${
                                    currentStage === stage.id ? 'text-indigo-600' : 'text-slate-400'
                                }`}>
                                    {stage.label}
                                </span>
                            </button>
                            {idx < STAGES.length - 1 && (
                                <div className={`flex-1 h-0.5 mx-1 mb-5 transition-all ${
                                    currentStage > stage.id ? 'bg-emerald-400' : 'bg-slate-200'
                                }`} />
                            )}
                        </div>
                    ))}
                </div>
            </div>

            <form onSubmit={handleSubmit}>

                {/* ─── Stage 1: Basic Details ─── */}
                {currentStage === 1 && (
                    <div className={cardCls}>
                        <h2 className="text-base font-bold text-slate-900 mb-0.5">Basic Details</h2>
                        <p className="text-sm text-slate-400 mb-5">Enter the core job information</p>

                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>Job Title <span className="text-red-500">*</span></label>
                                <input aria-label="Job Title" className={inputCls} value={form.title} onChange={e => handleChange('title', e.target.value)} placeholder="e.g. Senior React Developer" required />
                            </div>
                            <div>
                                <label className={labelCls}>Department <span className="text-red-500">*</span></label>
                                <input aria-label="Department"
                                    className={inputCls}
                                    list="job-department-options"
                                    value={form.department}
                                    onChange={e => handleChange('department', e.target.value)}
                                    placeholder="e.g. Engineering, Marketing"
                                />
                                <datalist id="job-department-options">
                                    {departmentChoices.map((d) => <option key={d} value={d} />)}
                                </datalist>
                            </div>
                        </div>

                        {/* Company + SPOC side by side */}
                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>Company</label>
                                {clientPoolMode ? (
                                    <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3">
                                        <strong className="block text-sm text-violet-800">Client pool</strong>
                                        <span className="text-xs text-violet-600">No company needed · candidates come from the pool</span>
                                    </div>
                                ) : companyLocked ? (
                                    <>
                                        <select
                                            aria-label="Company"
                                            className={`${selectCls} bg-slate-50 font-semibold text-slate-800 cursor-not-allowed`}
                                            value={form.companyId || currentUser?.companyId || ''}
                                            disabled
                                        >
                                            <option value={form.companyId || currentUser?.companyId || ''}>
                                                {companies.find(c => c.id === (form.companyId || currentUser?.companyId))?.name || currentUser?.companyName || 'My Company'}
                                            </option>
                                        </select>
                                        <p className="text-[0.73rem] text-indigo-600 font-medium mt-1">Auto-filled for your company account.</p>
                                    </>
                                ) : (
                                    <>
                                        <select
                                            aria-label="Company"
                                            className={selectCls}
                                            value={form.companyId}
                                            onChange={e => { handleChange('companyId', e.target.value); handleChange('spocId', ''); handleChange('groupId', ''); }}
                                        >
                                            <option value="">Self / Internal role</option>
                                            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                        </select>
                                        <p className="text-[0.73rem] text-slate-400 mt-1">Choose the company for this job.</p>
                                    </>
                                )}
                                <JobCompanyMismatch
                                    named={namedCompany}
                                    selectedId={form.companyId || currentUser?.companyId}
                                    selectedName={companies.find(c => c.id === (form.companyId || currentUser?.companyId))?.name || currentUser?.companyName}
                                    onUse={companyLocked ? null : (id) => setForm(f => ({ ...f, companyId: id, spocId: '', groupId: '' }))}
                                />
                            </div>

                            <div>
                                <label className={labelCls}>
                                    <FontAwesomeIcon icon={faUsersViewfinder} className="mr-1.5 text-emerald-600" />
                                    Company Group{form.companyId && !clientPoolMode && <span className="text-red-500 ml-0.5">*</span>}
                                </label>
                                {clientPoolMode ? (
                                    <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">No group setup needed. Add your role and JD to get started.</div>
                                ) : form.companyId ? (
                                    <>
                                        <select
                                            aria-label="Company group"
                                            className={`${selectCls} ${currentUser?.groupId && companyLocked ? 'bg-slate-50 font-semibold text-slate-800' : ''}`}
                                            value={groupId}
                                            onChange={e => handleChange('groupId', e.target.value)}
                                            disabled={groupsLoading || Boolean(companyLocked && currentUser?.groupId)}
                                            required
                                        >
                                            <option value="">-- Select Company Group (Required) --</option>
                                            {companyGroups.map(g => (
                                                <option key={g.id} value={g.id}>
                                                    {g.groupName} ({g.groupId})
                                                </option>
                                            ))}
                                        </select>
                                        {groupsLoading ? (
                                            <p className="text-[0.73rem] text-slate-400 mt-1">Loading groups…</p>
                                        ) : companyGroups.length === 0 ? (
                                            <p className="text-[0.73rem] text-amber-600 font-semibold mt-1">
                                                No groups found for this company. Please create a group in Company settings first.
                                            </p>
                                        ) : currentUser?.groupId && companyLocked ? (
                                            <p className="text-[0.73rem] text-emerald-600 font-medium mt-1">
                                                Auto-selected for your assigned company group.
                                            </p>
                                        ) : (
                                            <p className="text-[0.73rem] text-slate-400 mt-1">
                                                Select the company group associated with this job position.
                                            </p>
                                        )}
                                    </>
                                ) : (
                                    <div className="h-10 flex items-center px-3.5 rounded-xl border border-slate-100 bg-slate-50 text-slate-300 text-sm select-none">
                                        Select a company first to choose a group
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>Industry Type</label>
                                <select aria-label="Industry Type" className={selectCls} value={form.industryType} onChange={e => handleChange('industryType', e.target.value)}>
                                    <option value="">Select Industry</option>
                                    <option value="IT / Software">IT / Software</option>
                                    <option value="Banking / Finance">Banking / Finance</option>
                                    <option value="Healthcare">Healthcare</option>
                                    <option value="E-Commerce / Retail">E-Commerce / Retail</option>
                                    <option value="Manufacturing">Manufacturing</option>
                                    <option value="Education / EdTech">Education / EdTech</option>
                                    <option value="Media / Entertainment">Media / Entertainment</option>
                                    <option value="Consulting">Consulting</option>
                                    <option value="Telecom">Telecom</option>
                                    <option value="FMCG">FMCG</option>
                                    <option value="Logistics / Supply Chain">Logistics / Supply Chain</option>
                                    <option value="Real Estate">Real Estate</option>
                                    <option value="Automotive">Automotive</option>
                                    <option value="Others">Others</option>
                                </select>
                            </div>
                            <div>
                                <label className={labelCls}>Number of Openings</label>
                                <input aria-label="Number of Openings" className={inputCls} type="number" min="1" value={form.numberOfOpenings} onChange={e => handleChange('numberOfOpenings', e.target.value)} placeholder="e.g. 3" />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>Job Type</label>
                                <select aria-label="Job Type" className={selectCls} value={form.jobType} onChange={e => handleChange('jobType', e.target.value)}>
                                    <option value="full_time">Full Time</option>
                                    <option value="part_time">Part Time</option>
                                    <option value="contract">Contract</option>
                                    <option value="internship">Internship</option>
                                    <option value="freelance">Freelance</option>
                                </select>
                            </div>
                            <div>
                                <label className={labelCls}>Work Mode</label>
                                <select aria-label="Work Mode" className={selectCls} value={form.workMode} onChange={e => handleChange('workMode', e.target.value)}>
                                    <option value="onsite">On-site</option>
                                    <option value="remote">Remote</option>
                                    <option value="hybrid">Hybrid</option>
                                </select>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className={labelCls}>Joining Date</label>
                                <input aria-label="Joining Date" className={inputCls} type="date" value={form.joiningDate} onChange={e => handleChange('joiningDate', e.target.value)} />
                                <p className="text-[0.73rem] text-slate-400 mt-1">Expected date of joining</p>
                            </div>
                            <div>
                                <label className={labelCls}>Education Qualification</label>
                                <select aria-label="Education Qualification" className={selectCls} value={form.educationQualification} onChange={e => handleChange('educationQualification', e.target.value)}>
                                    <option value="">Any</option>
                                    <option value="10th Pass">10th Pass</option>
                                    <option value="12th Pass">12th Pass</option>
                                    <option value="Diploma">Diploma</option>
                                    <option value="Graduate">Graduate (Any Stream)</option>
                                    <option value="B.Tech / B.E.">B.Tech / B.E.</option>
                                    <option value="BCA / BSc (CS/IT)">BCA / BSc (CS/IT)</option>
                                    <option value="B.Com / BBA">B.Com / BBA</option>
                                    <option value="MBA / PGDM">MBA / PGDM</option>
                                    <option value="M.Tech / ME">M.Tech / ME</option>
                                    <option value="MCA">MCA</option>
                                    <option value="PhD">PhD</option>
                                    <option value="CA / CMA / CS">CA / CMA / CS</option>
                                    <option value="Any Post Graduate">Any Post Graduate</option>
                                </select>
                            </div>
                        </div>
                    </div>
                )}

                {/* ─── Stage 2: Job Details ─── */}
                {currentStage === 2 && (
                    <div className={cardCls}>
                        <h2 className="text-base font-bold text-slate-900 mb-0.5">Job Details</h2>
                        <p className="text-sm text-slate-400 mb-5">Location, salary, experience, and job description</p>

                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>City / Location <span className="text-red-500">*</span></label>
                                <input aria-label="City / Location"
                                    className={inputCls}
                                    list="job-city-options"
                                    value={form.location}
                                    onChange={e => handleChange('location', e.target.value)}
                                    placeholder="e.g. Bengaluru, Mumbai"
                                />
                                <datalist id="job-city-options">
                                    {cityChoices.map((city) => <option key={city} value={city} />)}
                                </datalist>
                            </div>
                            <div>
                                <label className={labelCls}>Experience Required</label>
                                <div className="flex gap-2 items-center">
                                    <input
                                        className={inputCls}
                                        type="number"
                                        value={form.minExperience}
                                        onChange={e => handleChange('minExperience', e.target.value)}
                                        placeholder="Min yrs"
                                    />
                                    <span className="text-slate-400 text-sm shrink-0">to</span>
                                    <input
                                        className={inputCls}
                                        type="number"
                                        value={form.maxExperience}
                                        onChange={e => handleChange('maxExperience', e.target.value)}
                                        placeholder="Max yrs"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div>
                                <label className={labelCls}>Salary (Min) — ₹ LPA</label>
                                <input aria-label="Salary (Min) — ₹ LPA" className={inputCls} type="number" value={form.salaryMin} onChange={e => handleChange('salaryMin', e.target.value)} placeholder="e.g. 600000" />
                            </div>
                            <div>
                                <label className={labelCls}>Salary (Max) — ₹ LPA</label>
                                <input aria-label="Salary (Max) — ₹ LPA" className={inputCls} type="number" value={form.salaryMax} onChange={e => handleChange('salaryMax', e.target.value)} placeholder="e.g. 1200000" />
                            </div>
                        </div>

                        <div className="mb-4">
                            <label className={labelCls}>Job Description / JD Text <span className="text-red-500">*</span></label>
                            <textarea aria-label="Job Description / JD Text"
                                className={textareaCls}
                                value={form.description}
                                onChange={e => handleChange('description', e.target.value)}
                                rows={10}
                                placeholder="Paste the full job description here. Include responsibilities, requirements, and any other relevant information..."
                                required
                            />
                        </div>
                        <button type="button" className={btnSecondary} onClick={handleParseJD} disabled={parsing}>
                            {parsing
                                ? <><FontAwesomeIcon icon={faSpinner} spin /> Parsing with AI...</>
                                : <><FontAwesomeIcon icon={faBolt} className="text-amber-500" /> Auto-Extract Skills from JD</>
                            }
                        </button>
                    </div>
                )}

                {/* ─── Stage 3: Skills ─── */}
                {currentStage === 3 && (
                    <div className={cardCls}>
                        <h2 className="text-base font-bold text-slate-900 mb-0.5">Skills & Requirements</h2>
                        <p className="text-sm text-slate-400 mb-5">Define required and preferred technical/functional skills</p>

                        {/* The skills can be extracted here as well as on Step 2: handleParseJD only
                            needs form.description, which is already in memory. */}
                        {(form.requiredSkills.length === 0 && form.preferredSkills.length === 0) && (
                            form.description.trim() ? (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 mb-5 flex items-center justify-between gap-3 flex-wrap">
                                    <span className="text-sm text-amber-800">No skills extracted yet from the job description.</span>
                                    <button
                                        type="button"
                                        onClick={handleParseJD}
                                        disabled={parsing}
                                        className={`${btnSecondary} ${btnSm} shrink-0`}
                                    >
                                        {parsing
                                            ? <><FontAwesomeIcon icon={faSpinner} spin /> Extracting…</>
                                            : <><FontAwesomeIcon icon={faBolt} className="text-amber-500" /> Extract Skills from JD</>}
                                    </button>
                                </div>
                            ) : (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 mb-5 text-sm text-amber-800">
                                    No job description yet, so there is nothing to extract skills from — add one on the Job Details step, or type skills in directly below.
                                </div>
                            )
                        )}

                        {/* Required Skills */}
                        <div className="mb-6">
                            <label className={labelCls}>
                                Required Skills
                                <span className="text-slate-400 font-normal ml-1">— Must-have for the role</span>
                            </label>
                            <div className="flex gap-2 mb-3">
                                <input
                                    className={inputCls}
                                    list="job-skill-options-required"
                                    value={requiredSkillInput}
                                    onChange={e => setRequiredSkillInput(e.target.value)}
                                    placeholder="Type or choose a skill"
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') { e.preventDefault(); addSkill('requiredSkills', requiredSkillInput, setRequiredSkillInput); }
                                    }}
                                />
                                <button type="button" className={`${btnSecondary} ${btnSm} shrink-0`} onClick={() => addSkill('requiredSkills', requiredSkillInput, setRequiredSkillInput)}>
                                    <FontAwesomeIcon icon={faPlus} />
                                    Add
                                </button>
                            </div>
                            <datalist id="job-skill-options-required">
                                {skillChoices.map((skill) => <option key={skill} value={skill} />)}
                            </datalist>
                            <div className="flex flex-wrap gap-2">
                                {form.requiredSkills.length === 0 && <span className="text-slate-400 text-sm">No required skills added yet</span>}
                                {form.requiredSkills.map((s, i) => (
                                    <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-full text-[0.8rem] font-semibold">
                                        {s}
                                        <button type="button" onClick={() => removeSkill('requiredSkills', s)} className="text-indigo-400 hover:text-indigo-700 cursor-pointer bg-transparent border-0 p-0 leading-none">
                                            <FontAwesomeIcon icon={faXmark} className="text-xs" />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        </div>

                        {/* Preferred Skills */}
                        <div>
                            <label className={labelCls}>
                                Preferred Skills
                                <span className="text-slate-400 font-normal ml-1">— Good to have</span>
                            </label>
                            <div className="flex gap-2 mb-3">
                                <input
                                    className={inputCls}
                                    list="job-skill-options-preferred"
                                    value={preferredSkillInput}
                                    onChange={e => setPreferredSkillInput(e.target.value)}
                                    placeholder="Type or choose a skill"
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') { e.preventDefault(); addSkill('preferredSkills', preferredSkillInput, setPreferredSkillInput); }
                                    }}
                                />
                                <button type="button" className={`${btnSecondary} ${btnSm} shrink-0`} onClick={() => addSkill('preferredSkills', preferredSkillInput, setPreferredSkillInput)}>
                                    <FontAwesomeIcon icon={faPlus} />
                                    Add
                                </button>
                            </div>
                            <datalist id="job-skill-options-preferred">
                                {skillChoices.map((skill) => <option key={skill} value={skill} />)}
                            </datalist>
                            <div className="flex flex-wrap gap-2">
                                {form.preferredSkills.length === 0 && <span className="text-slate-400 text-sm">No preferred skills added yet</span>}
                                {form.preferredSkills.map((s, i) => (
                                    <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-[0.8rem] font-semibold">
                                        {s}
                                        <button type="button" onClick={() => removeSkill('preferredSkills', s)} className="text-emerald-400 hover:text-emerald-700 cursor-pointer bg-transparent border-0 p-0 leading-none">
                                            <FontAwesomeIcon icon={faXmark} className="text-xs" />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {/* ─── Stage 4: Screening Questions ─── */}
                {currentStage === 4 && (
                    <div className="flex flex-col lg:flex-row gap-5">
                        {/* Left: Suggested questions */}
                        <div className={`flex-1 ${cardCls}`}>
                            <h2 className="text-base font-bold text-slate-900 mb-0.5">Screening Questions</h2>
                            <p className="text-sm text-slate-400 mb-4">Shown on the candidate application form. Click to add/remove.</p>
                            <div className="flex flex-col gap-2 max-h-[480px] overflow-y-auto pr-1">
                                {suggestedQuestions.map((q, i) => {
                                    const selected = form.screeningQuestions.some(sq => sq.question === q);
                                    return (
                                        <div
                                            key={i}
                                            onClick={() => toggleQuestion(q)}
                                            className={`flex items-start gap-3 px-3 py-2.5 rounded-xl cursor-pointer text-sm transition-all ${
                                                selected
                                                    ? 'bg-indigo-50 border-2 border-indigo-400 text-indigo-800'
                                                    : 'bg-slate-50 border border-slate-200 text-slate-700 hover:border-indigo-300'
                                            }`}
                                        >
                                            <div className={`shrink-0 w-5 h-5 rounded-md flex items-center justify-center text-[0.65rem] mt-0.5 ${
                                                selected ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-400'
                                            }`}>
                                                {selected ? <FontAwesomeIcon icon={faCheck} /> : <FontAwesomeIcon icon={faPlus} />}
                                            </div>
                                            {q}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Right: Add custom + selected */}
                        <div className="w-full lg:w-[380px] flex flex-col gap-4">
                            <div className={cardCls}>
                                <h3 className="text-sm font-bold text-slate-800 mb-3">Add Custom Question</h3>
                                <textarea
                                    className={textareaCls}
                                    value={customQuestion}
                                    onChange={e => setCustomQuestion(e.target.value)}
                                    placeholder="Type your own question..."
                                    rows={3}
                                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addCustomQuestion(); } }}
                                />
                                <button type="button" className={`${btnPrimary} w-full mt-3`} onClick={addCustomQuestion}>
                                    <FontAwesomeIcon icon={faPlus} />
                                    Add Question
                                </button>
                            </div>

                            <div className={`${cardCls} flex-1`}>
                                <div className="flex items-center gap-2 mb-3">
                                    <h3 className="text-sm font-bold text-slate-800">Selected</h3>
                                    <span className="px-2 py-0.5 bg-indigo-600 text-white rounded-full text-[0.7rem] font-bold">{form.screeningQuestions.length}</span>
                                </div>
                                {form.screeningQuestions.length === 0 ? (
                                    <p className="text-slate-400 text-sm">No questions selected yet.</p>
                                ) : (
                                    <div className="flex flex-col gap-2">
                                        {form.screeningQuestions.map((q, i) => (
                                            <div key={i} className="px-3 py-2 bg-slate-50 rounded-xl border border-slate-200">
                                                <div className="flex items-start gap-2">
                                                    <span className="flex-1 text-[0.82rem] text-slate-700">{i + 1}. {q.question}</span>
                                                    <button type="button" onClick={() => removeQuestion(i)} className="text-red-400 hover:text-red-600 cursor-pointer bg-transparent border-0 p-0 shrink-0">
                                                        <FontAwesomeIcon icon={faXmark} />
                                                    </button>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => toggleQuestionRequired(i)}
                                                    className={`mt-2 text-[0.68rem] font-bold px-2 py-1 rounded-full border cursor-pointer ${
                                                        q.required === false
                                                            ? 'bg-slate-100 border-slate-200 text-slate-500'
                                                            : 'bg-red-50 border-red-200 text-red-600'
                                                    }`}
                                                >
                                                    {q.required === false ? 'Optional' : 'Mandatory'}
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* ─── Stage 5: Interview Questions ─── */}
                {currentStage === 5 && (
                    <div className="flex flex-col lg:flex-row gap-5">
                        {/* Left: Add methods */}
                        <div className="flex-1 flex flex-col gap-4">
                            {/* Method 1: Add one by one */}
                            <div className={cardCls}>
                                <h3 className="text-sm font-bold text-slate-800 mb-0.5">Add Question</h3>
                                <p className="text-xs text-slate-400 mb-3">Type a question and press Enter or click Add.</p>
                                <div className="flex gap-2">
                                    <input
                                        className={inputCls}
                                        value={customInterviewQuestion}
                                        onChange={e => setCustomInterviewQuestion(e.target.value)}
                                        placeholder="e.g. Explain your experience with microservices..."
                                        onKeyDown={async e => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                const q = customInterviewQuestion.trim();
                                                if (q && !form.interviewQuestions.some(x => x.question === q)) {
                                                    setCustomInterviewQuestion('');
                                                    setClassifying(true);
                                                    const [classified] = await classifyViaAI([q]);
                                                    setClassifying(false);
                                                    handleChange('interviewQuestions', prev => [...prev, classified]);
                                                } else {
                                                    setCustomInterviewQuestion('');
                                                }
                                            }
                                        }}
                                    />
                                    <button type="button" className={`${btnPrimary} shrink-0`} onClick={async () => {
                                        const q = customInterviewQuestion.trim();
                                        if (q && !form.interviewQuestions.some(x => x.question === q)) {
                                            setCustomInterviewQuestion('');
                                            setClassifying(true);
                                            const [classified] = await classifyViaAI([q]);
                                            setClassifying(false);
                                            handleChange('interviewQuestions', prev => [...prev, classified]);
                                        } else {
                                            setCustomInterviewQuestion('');
                                        }
                                    }}>
                                        <FontAwesomeIcon icon={faPlus} />
                                        Add
                                    </button>
                                </div>
                            </div>

                            {/* Method 2: Bulk paste */}
                            <div className={cardCls}>
                                <h3 className="text-sm font-bold text-slate-800 mb-0.5">Paste Bulk Questions</h3>
                                <p className="text-xs text-slate-400 mb-3">Paste multiple questions — one per line.</p>
                                <textarea
                                    className={textareaCls}
                                    value={bulkPasteText}
                                    onChange={e => setBulkPasteText(e.target.value)}
                                    placeholder={"What is your experience with React?\nDescribe a challenging project you built.\nHow do you handle performance issues?"}
                                    rows={5}
                                />
                                <button
                                    type="button"
                                    className={`${btnSecondary} mt-3`}
                                    onClick={async () => {
                                        const existing = form.interviewQuestions.map(x => x.question);
                                        const lines = bulkPasteText.split('\n').map(l => l.trim()).filter(l => l.length > 0 && !existing.includes(l));
                                        setBulkPasteText('');
                                        if (!lines.length) return;
                                        setClassifying(true);
                                        const classified = await classifyViaAI(lines);
                                        setClassifying(false);
                                        handleChange('interviewQuestions', prev => [...prev, ...classified]);
                                    }}
                                >
                                    <FontAwesomeIcon icon={faChevronRight} className="text-xs" />
                                    Import {bulkPasteText.split('\n').filter(l => l.trim()).length > 0 ? `(${bulkPasteText.split('\n').filter(l => l.trim()).length} lines)` : ''}
                                </button>
                            </div>

                            {/* Method 3: Excel upload */}
                            <div className={cardCls}>
                                <h3 className="text-sm font-bold text-slate-800 mb-0.5">Upload Excel / CSV</h3>
                                <p className="text-xs text-slate-400 mb-3">
                                    Upload a .xlsx or .csv file, up to {MAX_UPLOAD_LABEL}. Questions should be in the first column (no header required).
                                </p>
                                <input
                                    ref={excelInputRef}
                                    type="file"
                                    accept=".xlsx,.csv"
                                    className="hidden"
                                    onChange={e => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        const tooLarge = fileTooLargeMessage(file);
                                        if (tooLarge) {
                                            e.target.value = '';
                                            alert(tooLarge);
                                            return;
                                        }
                                        const ext = file.name.split('.').pop().toLowerCase();

                                        const applyGrid = (rows) => {
                                            const existing = form.interviewQuestions.map(x => x.question);
                                            const questions = rows
                                                .map(row => String(row[0] || '').trim())
                                                .filter(q => q.length > 0 && !existing.includes(q));
                                            if (questions.length) {
                                                setClassifying(true);
                                                classifyViaAI(questions).then(classified => {
                                                    setClassifying(false);
                                                    handleChange('interviewQuestions', prev => [...prev, ...classified]);
                                                });
                                            } else {
                                                alert('No new questions were found in the first column of that file.');
                                            }
                                        };

                                        if (ext === 'csv') {
                                            const reader = new FileReader();
                                            reader.onload = evt => applyGrid(csvTextToGrid(evt.target.result));
                                            reader.readAsText(file);
                                        } else if (ext === 'xlsx') {
                                            const reader = new FileReader();
                                            reader.onload = async evt => {
                                                try {
                                                    applyGrid(await xlsxBufferToGrid(evt.target.result));
                                                } catch {
                                                    alert('Could not read file. Make sure it is a valid .xlsx or .csv.');
                                                }
                                            };
                                            reader.readAsArrayBuffer(file);
                                        } else {
                                            alert('Only .xlsx or .csv files are supported. Legacy .xls files must be re-saved as .xlsx first.');
                                        }
                                        e.target.value = '';
                                    }}
                                />
                                <button type="button" className={btnSecondary} onClick={() => excelInputRef.current?.click()}>
                                    <FontAwesomeIcon icon={faFileArrowUp} />
                                    Choose File (.xlsx / .csv)
                                </button>
                            </div>
                        </div>

                        {/* Right: Question list + assign */}
                        <div className="w-full lg:w-[380px] flex flex-col gap-4">
                            <div className={`${cardCls} flex-1`}>
                                <div className="flex items-center justify-between mb-3">
                                    <div className="flex items-center gap-2">
                                        <h3 className="text-sm font-bold text-slate-800">Interview Questions</h3>
                                        <span className="px-2 py-0.5 bg-emerald-500 text-white rounded-full text-[0.7rem] font-bold">{form.interviewQuestions.length}</span>
                                        {classifying && (
                                            <span className="flex items-center gap-1 text-[0.7rem] text-indigo-600 font-semibold">
                                                <FontAwesomeIcon icon={faSpinner} spin className="text-xs" />
                                                Classifying…
                                            </span>
                                        )}
                                    </div>
                                    {form.interviewQuestions.length > 0 && (
                                        <button type="button" onClick={() => handleChange('interviewQuestions', [])} className="text-red-400 hover:text-red-600 text-xs font-semibold bg-transparent border-0 cursor-pointer">
                                            Clear all
                                        </button>
                                    )}
                                </div>
                                {form.interviewQuestions.length === 0 ? (
                                    <p className="text-slate-400 text-sm">
                                        No questions yet. Add individually, paste bulk, or upload a file.
                                        {' '}Parsing the JD in Stage 2 also auto-extracts questions.
                                    </p>
                                ) : (
                                    <div className="flex flex-col gap-3 max-h-[460px] overflow-y-auto">
                                        {/* Personal / Interview section */}
                                        {(() => {
                                            const personalQs = form.interviewQuestions.filter(q => q.category !== 'technical');
                                            const technicalQs = form.interviewQuestions.filter(q => q.category === 'technical');
                                            const toggleCategory = (idx) => {
                                                const updated = form.interviewQuestions.map((q, i) =>
                                                    i === idx ? { ...q, category: q.category === 'technical' ? 'personal' : 'technical' } : q
                                                );
                                                handleChange('interviewQuestions', updated);
                                            };
                                            const removeQ = (idx) => handleChange('interviewQuestions', form.interviewQuestions.filter((_, j) => j !== idx));

                                            return (
                                                <>
                                                    <div>
                                                        <div className="flex items-center gap-2 mb-2">
                                                            <span className="text-[0.72rem] font-bold text-violet-700 uppercase tracking-wider">Personal / Interview</span>
                                                            <span className="px-1.5 py-0.5 bg-violet-100 text-violet-700 rounded-full text-[0.65rem] font-bold">{personalQs.length}</span>
                                                        </div>
                                                        {personalQs.length === 0 ? (
                                                            <p className="text-[0.75rem] text-slate-400 italic px-1">None yet</p>
                                                        ) : (
                                                            <div className="flex flex-col gap-1.5">
                                                                {form.interviewQuestions.map((q, i) => q.category !== 'technical' ? (
                                                                    <div key={i} className="flex items-start gap-2 px-3 py-2 bg-violet-50 border border-violet-200 rounded-xl">
                                                                        <span className="flex-1 text-[0.8rem] text-violet-900 leading-relaxed">{q.question}</span>
                                                                        <button type="button" title="Move to Technical" onClick={() => toggleCategory(i)} className="shrink-0 text-[0.62rem] font-bold bg-slate-100 hover:bg-blue-100 text-slate-500 hover:text-blue-700 border border-slate-200 hover:border-blue-300 rounded-md px-1.5 py-0.5 cursor-pointer whitespace-nowrap">
                                                                            → Technical
                                                                        </button>
                                                                        <button type="button" onClick={() => removeQ(i)} className="text-red-400 hover:text-red-600 cursor-pointer bg-transparent border-0 p-0 shrink-0">
                                                                            <FontAwesomeIcon icon={faXmark} className="text-xs" />
                                                                        </button>
                                                                    </div>
                                                                ) : null)}
                                                            </div>
                                                        )}
                                                    </div>

                                                    <div className="border-t border-slate-100 pt-3">
                                                        <div className="flex items-center gap-2 mb-2">
                                                            <span className="text-[0.72rem] font-bold text-blue-700 uppercase tracking-wider">Technical</span>
                                                            <span className="px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full text-[0.65rem] font-bold">{technicalQs.length}</span>
                                                        </div>
                                                        {technicalQs.length === 0 ? (
                                                            <p className="text-[0.75rem] text-slate-400 italic px-1">None yet</p>
                                                        ) : (
                                                            <div className="flex flex-col gap-1.5">
                                                                {form.interviewQuestions.map((q, i) => q.category === 'technical' ? (
                                                                    <div key={i} className="flex items-start gap-2 px-3 py-2 bg-blue-50 border border-blue-200 rounded-xl">
                                                                        <span className="flex-1 text-[0.8rem] text-blue-900 leading-relaxed">{q.question}</span>
                                                                        <button type="button" title="Move to Personal" onClick={() => toggleCategory(i)} className="shrink-0 text-[0.62rem] font-bold bg-slate-100 hover:bg-violet-100 text-slate-500 hover:text-violet-700 border border-slate-200 hover:border-violet-300 rounded-md px-1.5 py-0.5 cursor-pointer whitespace-nowrap">
                                                                            → Personal
                                                                        </button>
                                                                        <button type="button" onClick={() => removeQ(i)} className="text-red-400 hover:text-red-600 cursor-pointer bg-transparent border-0 p-0 shrink-0">
                                                                            <FontAwesomeIcon icon={faXmark} className="text-xs" />
                                                                        </button>
                                                                    </div>
                                                                ) : null)}
                                                            </div>
                                                        )}
                                                    </div>
                                                </>
                                            );
                                        })()}
                                    </div>
                                )}
                            </div>

                            {/* Question coverage warnings — Stage 5 */}
                            {questionWarnings.length > 0 && (
                                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                                    <div className="flex items-center gap-1.5 mb-2">
                                        <span className="text-amber-500 text-sm font-bold">⚠</span>
                                        <span className="text-[0.72rem] font-bold text-amber-700 uppercase tracking-wider">Coverage Warnings</span>
                                    </div>
                                    <ul className="flex flex-col gap-1.5">
                                        {questionWarnings.map((w, i) => (
                                            <li key={i} className="text-[0.78rem] text-amber-800 leading-relaxed">• {w}</li>
                                        ))}
                                    </ul>
                                    <p className="text-[0.72rem] text-amber-600 mt-2 font-medium">More questions = better AI variety. You can still save and add more later.</p>
                                </div>
                            )}

                            {/* Assign to staff member or SPOC */}
                            <div className={cardCls}>
                                <h4 className="text-sm font-bold text-slate-800 mb-0.5">Assign to staff member or SPOC</h4>
                                <p className="text-xs text-slate-400 mb-3">Assign a team member or SPOC to add or review these interview questions.</p>
                                <select
                                    className={selectCls}
                                    value={form.questionTaskAssigneeId}
                                    onChange={e => handleChange('questionTaskAssigneeId', e.target.value)}
                                >
                                    <option value="">— Not assigned —</option>

                                    {/* Company SPOCs (strictly for the selected company) */}
                                    {form.companyId && companySpocs.length > 0 && (
                                        <optgroup label={`${form.companyId ? (companies.find(c => c.id === form.companyId)?.name || currentUser?.companyName || 'Company') : 'Company'} SPOCs`}>
                                            {companySpocs.map(s => (
                                                <option key={s.id} value={s.id}>
                                                    {s.name || s.email} ({s.designation || s.role?.toUpperCase() || 'SPOC'})
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}

                                    {/* Internal Staff Members & Super Admins */}
                                    {staffList.length > 0 && (
                                        <optgroup label="Internal Staff & Admins">
                                            {staffList.map(s => (
                                                <option key={s.id} value={s.id}>
                                                    {s.name || s.email} ({s.role?.replace(/_/g, ' ')})
                                                </option>
                                            ))}
                                        </optgroup>
                                    )}
                                </select>
                                {form.questionTaskAssigneeId && (
                                    <p className="text-[0.73rem] text-emerald-600 mt-2 font-medium">
                                        ✓ Assigned member will see a pending task to add/edit questions for this job.
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* ─── Stage 6: Interview Settings & Pipeline ─── */}
                {currentStage === 6 && (
                    <div className={cardCls}>
                        <h2 className="text-base font-bold text-slate-900 mb-0.5">Interview Settings</h2>
                        <p className="text-sm text-slate-400 mb-4">Configure the single AI round. Set any count to 0 to skip that part.</p>

                        {questionWarnings.length > 0 && (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 mb-5">
                                <div className="flex items-center gap-1.5 mb-2">
                                    <span className="text-amber-500 font-bold">⚠</span>
                                    <span className="text-[0.72rem] font-bold text-amber-700 uppercase tracking-wider">Question Coverage Warnings</span>
                                </div>
                                <ul className="flex flex-col gap-1.5">
                                    {questionWarnings.map((w, i) => (
                                        <li key={i} className="text-[0.78rem] text-amber-800 leading-relaxed">• {w}</li>
                                    ))}
                                </ul>
                                <p className="text-[0.72rem] text-amber-600 mt-2 font-medium">
                                    Go back to Stage 5 to add more questions, or proceed — the AI will generate freely when references run out.
                                </p>
                            </div>
                        )}

                        <div className="grid grid-cols-4 gap-4 mb-8 max-lg:grid-cols-2 max-sm:grid-cols-1">
                            <div>
                                <label className={labelCls}>MCQ Questions (AI Round)</label>
                                <input aria-label="MCQ Questions (AI Round)"
                                    className={inputCls}
                                    type="number"
                                    min="0" max="100"
                                    value={form.interviewSettings.mcqQuestions ?? 10}
                                    onChange={e => handleChange('interviewSettings', { ...form.interviewSettings, mcqQuestions: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                                />
                            </div>
                            <div>
                                <label className={labelCls}>Chat Questions (AI Round)</label>
                                <input aria-label="Chat Questions (AI Round)"
                                    className={inputCls}
                                    type="number"
                                    min="0" max="30"
                                    value={form.interviewSettings.chatQuestions ?? 10}
                                    onChange={e => handleChange('interviewSettings', { ...form.interviewSettings, chatQuestions: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                                />
                            </div>
                            {!recordingOff && (
                            <div>
                                <label className={labelCls}>Video Questions (AI Round)</label>
                                <input aria-label="Video Questions (AI Round)"
                                    className={inputCls}
                                    type="number"
                                    min="0" max="20"
                                    value={videoQuestions}
                                    onChange={e => handleChange('interviewSettings', { ...form.interviewSettings, videoQuestions: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                                />
                            </div>
                            )}
                            <div>
                                <label className={labelCls}>Difficulty Level</label>
                                <select aria-label="Difficulty Level"
                                    className={selectCls}
                                    value={form.interviewSettings.difficulty || 'intermediate'}
                                    onChange={e => handleChange('interviewSettings', { ...form.interviewSettings, difficulty: e.target.value })}
                                >
                                    <option value="beginner">Beginner</option>
                                    <option value="intermediate">Intermediate</option>
                                    <option value="advanced">Advanced</option>
                                    <option value="expert">Expert</option>
                                </select>
                            </div>
                        </div>

                        {aiRoundEnabled && aiQuestionTotal === 0 && (
                            <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3">
                                <div className="text-sm font-bold text-red-700">AI Round will not happen without questions</div>
                                <p className="mt-1 text-sm text-red-600">
                                    AI Round is selected in the pipeline, but {recordingOff ? 'the MCQ and chat' : 'MCQ, chat, and video'} question counts are all 0. Add at least one question count or remove AI Round before saving.
                                </p>
                            </div>
                        )}

                        <h3 className="text-sm font-bold text-slate-800 mb-1">Pipeline Configuration</h3>
                        <p className="text-sm text-slate-400 mb-4">Enable or disable hiring stages for this job. Locked stages are always included.</p>

                        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 mb-8">
                            {availableStages.map((stage) => {
                                const isEnabled = form.pipelineStages.includes(stage.key);
                                return (
                                    <div key={stage.key} className={`px-4 py-3 border rounded-xl transition-all ${
                                        stage.skippable
                                            ? isEnabled
                                                ? 'bg-indigo-50 border-indigo-200'
                                                : 'bg-white border-slate-200'
                                            : 'bg-slate-50 border-slate-200 opacity-60'
                                    }`}>
                                        <label className={`flex items-center gap-2.5 text-sm font-semibold text-slate-700 mb-1 ${stage.skippable ? 'cursor-pointer' : 'cursor-default'}`}>
                                            <input
                                                type="checkbox"
                                                checked={isEnabled}
                                                disabled={!stage.skippable}
                                                onChange={(e) => {
                                                    if (!stage.skippable) return;
                                                    const newStages = e.target.checked
                                                        ? [...form.pipelineStages, stage.key]
                                                        : form.pipelineStages.filter(s => s !== stage.key);
                                                    handleChange('pipelineStages', newStages);
                                                }}
                                                className="w-4 h-4 rounded accent-indigo-600"
                                            />
                                            {stage.label}
                                            {!stage.skippable && (
                                                <span className="ml-auto text-[0.65rem] bg-slate-200 text-slate-500 rounded px-1.5 py-0.5">Locked</span>
                                            )}
                                        </label>
                                        <p className="text-[0.73rem] text-slate-400 pl-6">{stage.description}</p>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Submit buttons */}
                        <div className="flex gap-3">
                            <button type="submit" className={btnPrimary} disabled={saving || isLocked}>
                                {saving
                                    ? <><FontAwesomeIcon icon={faSpinner} spin /> Saving...</>
                                    : <><FontAwesomeIcon icon={faCheck} /> {isEdit ? 'Update Job' : 'Create Job'}</>
                                }
                            </button>
                            <button type="button" className={btnSecondary} onClick={() => navigate('/admin/jobs')}>Cancel</button>
                        </div>
                    </div>
                )}

                {/* ── Navigation buttons ── */}
                <div className="flex items-center justify-between mt-5">
                    <button
                        type="button"
                        className={`${btnSecondary} ${currentStage === 1 ? 'invisible' : ''}`}
                        onClick={() => setCurrentStage(s => Math.max(1, s - 1))}
                    >
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Previous
                    </button>
                    {currentStage < STAGES.length ? (
                        <div className="flex items-center gap-3">
                            {!canGoNext() && (
                                <span className="text-xs text-amber-600 font-medium">
                                    {currentStage === 1
                                        ? 'Fill in Job Title, Department & Group to proceed'
                                        : currentStage === 2
                                        ? 'Fill in Job Description & Location to proceed'
                                        : 'Complete required fields to proceed'}
                                </span>
                            )}
                            <button
                                type="button"
                                className={btnPrimary}
                                onClick={() => setCurrentStage(s => s + 1)}
                                disabled={!canGoNext()}
                            >
                                Next
                                <FontAwesomeIcon icon={faArrowRight} className="text-xs" />
                            </button>
                        </div>
                    ) : (
                        <div />
                    )}
                </div>
            </form>
            <JobActionModal
                open={showSaveConfirm}
                title={isEdit ? 'Update this job?' : 'Create this job?'}
                description={isEdit
                    ? 'Your changes will immediately update the role details and hiring workflow.'
                    : 'The new job will be created as a draft and ready for review or publishing.'}
                detail={form.title || 'Untitled job'}
                warnings={questionWarnings}
                confirmLabel={isEdit ? 'Update Job' : 'Create Job'}
                pendingLabel={isEdit ? 'Updating...' : 'Creating...'}
                busy={saving}
                onClose={() => setShowSaveConfirm(false)}
                onConfirm={saveJob}
            />
        </AdminLayout>
    );
}
