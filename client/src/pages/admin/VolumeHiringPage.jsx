import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { CompanyLayout } from '../../components/company/CompanySidebar';
import { PageHeader } from '../../components/common/PageHeader';
import { usePermissions } from '../../hooks/usePermissions';
import { useToast } from '../../hooks/useToast';
import { formatISTDate } from '../../utils/dateUtils';
import {
    parseVolumeExcel,
    commitVolumeImport,
    getVolumeCandidates,
    exportVolumeExcel,
    getCompanies
} from '../../api/apiClient';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage, formatFileSize } from '../../utils/uploadLimits';
import { commitInGroups, duplicatesWorkbook, withoutErrorRows } from './volumeImport';
import {
    FileSpreadsheet, Upload, Download, Search, Filter, RefreshCw,
    CheckCircle2, AlertCircle, AlertTriangle, X, Check, ArrowRight,
    ArrowLeft, ArrowUp, ArrowDown, ArrowUpDown, ChevronRight, User, Phone, Mail,
    Building2, Briefcase, Calendar, Clock, CreditCard, MessageSquare,
    ExternalLink, Layers, ShieldAlert, Sparkles, FileText, CheckCircle
} from 'lucide-react';

const INTERVIEW_STATUS_OPTIONS = [
    { value: 'pending_schedule', label: 'Pending Schedule', color: 'bg-slate-100 text-slate-700 border-slate-200' },
    { value: 'scheduled', label: 'Scheduled', color: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
    { value: 'attended', label: 'Attended', color: 'bg-blue-50 text-blue-700 border-blue-200' },
    { value: 'selected', label: 'Selected', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    { value: 'rejected', label: 'Rejected', color: 'bg-rose-50 text-rose-700 border-rose-200' },
    { value: 'on_hold', label: 'On Hold', color: 'bg-amber-50 text-amber-700 border-amber-200' },
    { value: 'dropped', label: 'Dropped', color: 'bg-slate-100 text-slate-500 border-slate-200' },
];

const FINAL_STATUS_OPTIONS = [
    { value: 'pending', label: 'Pending', color: 'bg-slate-100 text-slate-700 border-slate-200' },
    { value: 'selected', label: 'Selected', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    { value: 'rejected', label: 'Rejected', color: 'bg-rose-50 text-rose-700 border-rose-200' },
    { value: 'on_hold', label: 'On Hold', color: 'bg-amber-50 text-amber-700 border-amber-200' },
    { value: 'dropped', label: 'Dropped', color: 'bg-slate-100 text-slate-500 border-slate-200' },
    { value: 'joined', label: 'Joined', color: 'bg-teal-50 text-teal-700 border-teal-200' },
];

const DEFAULT_EXPORT_COLUMNS = [
    { key: 'bbId', label: 'BB' },
    { key: 'clientName', label: 'Client Name' },
    { key: 'pocName', label: 'POC' },
    { key: 'jobId', label: 'Job ID' },
    { key: 'skill', label: 'Skill' },
    { key: 'pan', label: 'PAN' },
    { key: 'candidateName', label: 'Candidate Name' },
    { key: 'phone', label: 'Mobile Number' },
    { key: 'email', label: 'Email Id' },
    { key: 'currentCompany', label: 'Current / Last - Company Name' },
    { key: 'totalExperience', label: 'Total Years of experience' },
    { key: 'relevantExperience', label: 'Relevant Years of experience' },
    { key: 'currentCTC', label: 'Current CTC' },
    { key: 'expectedCTC', label: 'Expected CTC' },
    { key: 'currentLocation', label: 'Current Location' },
    { key: 'preferredLocation', label: 'Preferred Location' },
    { key: 'education', label: 'Education' },
    { key: 'noticePeriod', label: 'Notice Period' },
    { key: 'interviewStatus', label: 'Interview Status' },
    { key: 'interviewDate', label: 'Interview - Date' },
    { key: 'interviewTime', label: 'Interview - Time' },
    { key: 'finalStatus', label: 'Final Status' },
    { key: 'joiningDate', label: 'Joining Date' },
    { key: 'offeredCTC', label: 'Offered CTC / Daily Rate' },
    { key: 'remarks', label: 'Remarks' },
];

const fmtDate = (d) => {
    if (!d) return '—';
    try {
        return formatISTDate(d);
    } catch {
        return String(d);
    }
};

export default function VolumeHiringPage() {
    const navigate = useNavigate();
    const { toast } = useToast();
    const { hasPermission, isAdmin } = usePermissions();
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const isCompanyUser = ['spoc', 'company_hr', 'company_admin'].includes(user?.role);
    const canEdit = !isCompanyUser && (isAdmin || hasPermission('volume_hiring', 'edit'));

    // Main Candidate List State
    const [candidates, setCandidates] = useState([]);
    const [totalCandidates, setTotalCandidates] = useState(0);
    const [loading, setLoading] = useState(true);
    const [companies, setCompanies] = useState([]);
    const [jobs, setJobs] = useState([]);

    // Filters State
    const [filterCompany, setFilterCompany] = useState('');
    const [filterJob, setFilterJob] = useState('');
    const [filterInterviewStatus, setFilterInterviewStatus] = useState('');
    const [filterFinalStatus, setFilterFinalStatus] = useState('');
    const [filterSearch, setFilterSearch] = useState('');
    const [filterImportDateFrom, setFilterImportDateFrom] = useState('');
    const [filterImportDateTo, setFilterImportDateTo] = useState('');
    const [filterModifiedDateFrom, setFilterModifiedDateFrom] = useState('');
    const [filterModifiedDateTo, setFilterModifiedDateTo] = useState('');
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [sortField, setSortField] = useState('createdAt');
    const [sortOrder, setSortOrder] = useState('desc'); // 'asc' | 'desc'

    // Import Flow State
    const [showImportModal, setShowImportModal] = useState(false);
    const [importStep, setImportStep] = useState(1); // 1: Upload, 2: Metrics/Errors, 3: Duplicates, 4: Unique
    const [importCompanyId, setImportCompanyId] = useState('');
    const [importJobId, setImportJobId] = useState('');
    const [importFile, setImportFile] = useState(null);
    const [isParsing, setIsParsing] = useState(false);
    const [parseResult, setParseResult] = useState(null);
    const [isCommitting, setIsCommitting] = useState(false);
    const [showConfirmInsertAlert, setShowConfirmInsertAlert] = useState(false);
    const [isDownloadingDuplicates, setIsDownloadingDuplicates] = useState(false);

    // Export Modal State
    const [showExportModal, setShowExportModal] = useState(false);
    const [selectedExportCols, setSelectedExportCols] = useState(DEFAULT_EXPORT_COLUMNS.map(c => c.key));
    const [orderedExportCols, setOrderedExportCols] = useState(DEFAULT_EXPORT_COLUMNS.map(c => c.key));
    const [isExporting, setIsExporting] = useState(false);

    // Candidate Detail Drawer State
    const [selectedCandidateApp, setSelectedCandidateApp] = useState(null);
    const [drawerNoteText, setDrawerNoteText] = useState('');
    const [drawerSavingNote, setDrawerSavingNote] = useState(false);

    // Load initial lookup data (Companies & Jobs)
    useEffect(() => {
        getCompanies()
            .then(res => setCompanies(Array.isArray(res.data) ? res.data : []))
            .catch(() => {});

        apiClient.get('/jobs')
            .then(res => setJobs(Array.isArray(res.data?.jobs) ? res.data.jobs : (Array.isArray(res.data) ? res.data : [])))
            .catch(() => {});
    }, []);

    // Load candidates with active filters
    const [loadError, setLoadError] = useState('');
    const latestLoad = useRef(0);
    const loadCandidates = () => {
        const request = ++latestLoad.current;
        setLoading(true);
        const params = {
            page,
            limit,
            search: filterSearch.trim() || undefined,
            companyId: filterCompany || undefined,
            jobId: filterJob || undefined,
            interviewStatus: filterInterviewStatus || undefined,
            finalStatus: filterFinalStatus || undefined,
            importDateFrom: filterImportDateFrom || undefined,
            importDateTo: filterImportDateTo || undefined,
            modifiedDateFrom: filterModifiedDateFrom || undefined,
            modifiedDateTo: filterModifiedDateTo || undefined,
        };

        getVolumeCandidates(params)
            .then(res => {
                if (request !== latestLoad.current) return;
                setCandidates(res.data?.candidates || []);
                setTotalCandidates(res.data?.total || 0);
                setLoadError('');
            })
            .catch(err => {
                if (request !== latestLoad.current) return;
                console.error('Failed to load volume candidates:', err);
                setLoadError(err.response?.data?.error || 'The volume hiring candidates could not be loaded.');
            })
            .finally(() => { if (request === latestLoad.current) setLoading(false); });
    };

    useEffect(() => {
        loadCandidates();
    }, [page, limit, filterCompany, filterJob, filterInterviewStatus, filterFinalStatus, filterImportDateFrom, filterImportDateTo, filterModifiedDateFrom, filterModifiedDateTo]);

    // Handle Search with debounce
    const searchedOnce = useRef(false);
    useEffect(() => {
        if (!searchedOnce.current) { searchedOnce.current = true; return undefined; }
        const t = setTimeout(() => {
            if (page === 1) loadCandidates();
            else setPage(1);
        }, 350);
        return () => clearTimeout(t);
    }, [filterSearch]);

    // Filtered Jobs by selected company
    const availableJobs = useMemo(() => {
        if (!filterCompany) return jobs;
        return jobs.filter(j => j.companyId === filterCompany);
    }, [jobs, filterCompany]);

    // Filtered Jobs for Import Modal
    const importAvailableJobs = useMemo(() => {
        if (!importCompanyId) return jobs;
        return jobs.filter(j => j.companyId === importCompanyId);
    }, [jobs, importCompanyId]);

    const selectedImportJob = useMemo(() => {
        return jobs.find(j => j.id === importJobId);
    }, [jobs, importJobId]);

    const selectedImportCompany = useMemo(() => {
        return companies.find(c => c.id === importCompanyId) || selectedImportJob?.company;
    }, [companies, importCompanyId, selectedImportJob]);

    // ── Table Sorting Helpers ───────────────────────────────────────────────────
    const handleSort = (field) => {
        if (sortField === field) {
            setSortOrder(prev => (prev === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortField(field);
            setSortOrder('asc');
        }
    };

    const renderSortHeader = (field, label, align = 'left') => {
        const isActive = sortField === field;
        return (
            <button
                type="button"
                onClick={() => handleSort(field)}
                className={`inline-flex items-center gap-1.5 hover:text-indigo-600 transition-colors cursor-pointer group select-none py-0.5 ${
                    align === 'right' ? 'justify-end' : 'justify-start'
                } ${isActive ? 'text-indigo-600 font-black' : 'text-slate-700 font-bold'}`}
                title={`Sort by ${label} (${isActive && sortOrder === 'asc' ? 'Click for Descending' : 'Click for Ascending'})`}
            >
                <span>{label}</span>
                <span className={`w-4 h-4 rounded flex items-center justify-center transition-all ${
                    isActive 
                        ? 'bg-indigo-100 text-indigo-700 font-bold' 
                        : 'text-slate-300 group-hover:text-slate-600 group-hover:bg-slate-200/50'
                }`}>
                    {isActive ? (
                        sortOrder === 'asc' ? <ArrowUp size={11} strokeWidth={2.5} /> : <ArrowDown size={11} strokeWidth={2.5} />
                    ) : (
                        <ArrowUpDown size={10} strokeWidth={2} />
                    )}
                </span>
            </button>
        );
    };

    const sortedCandidates = useMemo(() => {
        if (!sortField) return candidates;
        const sorted = [...candidates].sort((a, b) => {
            let valA = '';
            let valB = '';

            switch (sortField) {
                case 'candidateName':
                    valA = a.candidate?.name || '';
                    valB = b.candidate?.name || '';
                    break;
                case 'pan':
                    valA = a.pan || a.candidate?.pan || '';
                    valB = b.pan || b.candidate?.pan || '';
                    break;
                case 'contact':
                    valA = a.candidate?.phone || a.candidate?.email || '';
                    valB = b.candidate?.phone || b.candidate?.email || '';
                    break;
                case 'experience':
                    valA = a.totalExperience ?? -1;
                    valB = b.totalExperience ?? -1;
                    return sortOrder === 'asc' ? valA - valB : valB - valA;
                case 'company':
                    valA = a.job?.company?.name || '';
                    valB = b.job?.company?.name || '';
                    break;
                case 'job':
                    valA = a.job?.title || '';
                    valB = b.job?.title || '';
                    break;
                case 'noticePeriod':
                    valA = a.noticePeriod || '';
                    valB = b.noticePeriod || '';
                    break;
                case 'interviewStatus':
                    valA = a.clientSubmission?.interviewStatus || '';
                    valB = b.clientSubmission?.interviewStatus || '';
                    break;
                case 'finalStatus':
                    valA = a.clientSubmission?.finalStatus || a.status || '';
                    valB = b.clientSubmission?.finalStatus || b.status || '';
                    break;
                case 'createdAt':
                    valA = new Date(a.createdAt || 0).getTime();
                    valB = new Date(b.createdAt || 0).getTime();
                    return sortOrder === 'asc' ? valA - valB : valB - valA;
                case 'updatedAt':
                    valA = new Date(a.updatedAt || 0).getTime();
                    valB = new Date(b.updatedAt || 0).getTime();
                    return sortOrder === 'asc' ? valA - valB : valB - valA;
                default:
                    valA = a[sortField] || '';
                    valB = b[sortField] || '';
                    break;
            }

            const comp = String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' });
            return sortOrder === 'asc' ? comp : -comp;
        });
        return sorted;
    }, [candidates, sortField, sortOrder]);

    // ── Excel Upload & Parsing ──────────────────────────────────────────────────
    const handleFileSelect = (file) => {
        if (!file) return;
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext !== 'xlsx') {
            toast?.('Invalid file format. Please upload an Excel (.xlsx) file. Legacy .xls files must be re-saved as .xlsx first.', 'error');
            return;
        }
        const tooLarge = fileTooLargeMessage(file);
        if (tooLarge) {
            toast?.(tooLarge, 'error');
            return;
        }
        setImportFile(file);
    };

    const handleParseExcel = async () => {
        if (!importJobId) {
            toast?.('Please select a Target Company and Job first.', 'error');
            return;
        }
        if (!importFile) {
            toast?.('Please select an Excel file first.', 'error');
            return;
        }
        setIsParsing(true);
        try {
            const formData = new FormData();
            formData.append('file', importFile);
            formData.append('jobId', importJobId);
            if (importCompanyId) formData.append('companyId', importCompanyId);
            const res = await parseVolumeExcel(formData);
            setParseResult(withoutErrorRows(res.data));
            setImportStep(2); // Advance to Metrics & Errors Review
            toast?.(`Extracted ${res.data.totalRowsExtracted} candidate records successfully!`, 'success');
        } catch (err) {
            console.error('Excel parse error:', err);
            toast?.(err.response?.data?.error || 'Failed to parse Excel file', 'error');
        } finally {
            setIsParsing(false);
        }
    };

    // ── Confirm & Commit Insertion ──────────────────────────────────────────────
    const handleCommitImport = async () => {
        if (!importJobId) {
            toast?.('Target Job is required.', 'error');
            return;
        }
        if (!parseResult || !parseResult.uniqueRecords || parseResult.uniqueRecords.length === 0) {
            toast?.('No unique records available to insert.', 'error');
            return;
        }

        setIsCommitting(true);
        const { inserted, rowErrors, remaining, error } = await commitInGroups({
            records: parseResult.uniqueRecords,
            post: async (records) => (await commitVolumeImport({ records, batchName: importFile?.name, jobId: importJobId })).data
        });
        setIsCommitting(false);
        setShowConfirmInsertAlert(false);
        if (inserted > 0) loadCandidates();

        if (error) {
            console.error('Commit import error:', error);
            const reason = error.response?.data?.error || 'The server did not answer.';
            if (error.response?.status < 500) {
                // Refused outright: the rest can be sent again from this screen.
                setParseResult(prev => ({ ...prev, uniqueRecords: remaining, uniqueCount: remaining.length }));
                toast?.(`${inserted} records were inserted and ${remaining.length} were not: ${reason}`, 'error');
            } else {
                // Some of the last request may have been saved, so the file is checked again before anything is resent.
                setParseResult(null);
                setImportStep(1);
                toast?.(`The import stopped after ${inserted} records: ${reason} Extract the file again to continue; candidates already added will be listed as duplicates.`, 'error');
            }
            return;
        }

        const failed = rowErrors.length
            ? ` ${rowErrors.length} could not be inserted (Excel row${rowErrors.length === 1 ? '' : 's'} ${rowErrors.slice(0, 10).map(e => e.rowNumber).join(', ')}${rowErrors.length > 10 ? ', …' : ''}).`
            : '';
        toast?.(`Inserted ${inserted} candidate record${inserted === 1 ? '' : 's'}.${failed}`, failed ? 'error' : 'success');
        setShowImportModal(false);
        resetImportState();
    };

    const resetImportState = () => {
        setImportStep(1);
        setImportCompanyId('');
        setImportJobId('');
        setImportFile(null);
        setParseResult(null);
        setShowConfirmInsertAlert(false);
    };

    // ── Download Duplicate Records ──────────────────────────────────────────────
    const handleDownloadDuplicates = async () => {
        if (!parseResult?.duplicateRecords?.length) {
            toast?.('No duplicate records to export.', 'info');
            return;
        }
        setIsDownloadingDuplicates(true);
        try {
            const blob = new Blob([await duplicatesWorkbook(parseResult.duplicateRecords)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Duplicate_Candidates_${Date.now()}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
            toast?.('Duplicate records Excel downloaded successfully!', 'success');
        } catch (err) {
            console.error('Error downloading duplicates:', err);
            toast?.('Failed to download duplicate records', 'error');
        } finally {
            setIsDownloadingDuplicates(false);
        }
    };

    // ── Download Standard Sample Template ───────────────────────────────────────
    const handleDownloadSampleTemplate = async () => {
        const headers = DEFAULT_EXPORT_COLUMNS.map(c => c.label);
        const sampleRow = {
            'BB': 46106,
            'Client Name': 'Example Client',
            'POC': 'Client Contact',
            'Job ID': '',
            'Skill': 'Java Full Stack Developer',
            'PAN': 'ABCDE1234F',
            'Candidate Name': 'Rahul Sharma',
            'Mobile Number': '9876543210',
            'Email Id': 'rahul.sharma@example.com',
            'Current / Last - Company Name': 'Tech Solutions Pvt Ltd',
            'Total Years of experience': '5.5 Yrs',
            'Relevant Years of experience': '4.0 Yrs',
            'Current CTC': '8.5 L',
            'Expected CTC': '14 L',
            'Current Location': 'Pune',
            'Preferred Location': 'Pune / Bangalore',
            'Education': 'B.Tech (Computer Science)',
            'Notice Period': 'Immediate',
            'Interview Status': 'Intw - Scheduled',
            'Interview - Date': '2026-03-25',
            'Interview - Time': '10:30 AM',
            'Final Status': 'Pending',
            'Joining Date': '',
            'Offered CTC / Daily Rate': '',
            'Remarks': 'Strong in Spring Boot and React'
        };

        const { default: ExcelJS } = await import('exceljs');
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Template');
        ws.addRow(headers);
        ws.addRow(headers.map(h => sampleRow[h] ?? ''));

        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Volume_Hiring_Sample_Template.xlsx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        toast?.('Sample Excel template downloaded!', 'success');
    };

    // ── Customizable Column Export ──────────────────────────────────────────────
    const handleExportCustomExcel = async () => {
        setIsExporting(true);
        try {
            const filters = {
                companyId: filterCompany || undefined,
                jobId: filterJob || undefined,
                search: filterSearch.trim() || undefined
            };

            const res = await exportVolumeExcel({
                selectedColumns: selectedExportCols,
                columnOrder: orderedExportCols,
                filters
            });

            const blob = new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Volume_Hiring_Export_${Date.now()}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);

            setShowExportModal(false);
            toast?.('Customized Excel report downloaded successfully!', 'success');
        } catch (err) {
            console.error('Export Excel error:', err);
            toast?.(err.response?.data?.error || 'Failed to export Excel file', 'error');
        } finally {
            setIsExporting(false);
        }
    };

    // Column ordering helpers
    const moveColumn = (index, direction) => {
        const newOrder = [...orderedExportCols];
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= newOrder.length) return;
        const temp = newOrder[index];
        newOrder[index] = newOrder[targetIndex];
        newOrder[targetIndex] = temp;
        setOrderedExportCols(newOrder);
    };

    const toggleColumnSelection = (key) => {
        if (selectedExportCols.includes(key)) {
            if (selectedExportCols.length === 1) {
                toast?.('At least one column must be selected.', 'info');
                return;
            }
            setSelectedExportCols(selectedExportCols.filter(k => k !== key));
        } else {
            setSelectedExportCols([...selectedExportCols, key]);
        }
    };

    // ── Quick Note in Candidate Drawer ──────────────────────────────────────────
    const handleAddDrawerNote = async () => {
        if (!drawerNoteText.trim() || !selectedCandidateApp) return;
        setDrawerSavingNote(true);
        try {
            const res = await apiClient.post(`/applications/${selectedCandidateApp.id}/notes`, {
                content: drawerNoteText.trim(),
                authorName: user?.name || user?.email || 'Staff'
            });
            setSelectedCandidateApp(prev => ({
                ...prev,
                notes: [res.data, ...(prev.notes || [])]
            }));
            setDrawerNoteText('');
            toast?.('Follow-up note added!', 'success');
        } catch (err) {
            toast?.(err.response?.data?.error || 'Failed to save note', 'error');
        } finally {
            setDrawerSavingNote(false);
        }
    };

    const LayoutWrapper = isCompanyUser ? CompanyLayout : AdminLayout;
    const candidateDetailBase = isCompanyUser ? '/company/candidate' : '/admin/candidate';

    return (
        <LayoutWrapper>
            <div className="space-y-5">
                {/* ── Standard Page Header ── */}
                <PageHeader
                    icon={FileSpreadsheet}
                    eyebrow="Work Orders / Bulk Ingestion"
                    title="Volume Hiring"
                    subtitle={loading ? 'Loading…' : loadError ? 'Candidates across allocated companies' : `${totalCandidates} candidate${totalCandidates !== 1 ? 's' : ''} across allocated companies`}
                    actions={
                        <div className="flex items-center gap-2.5 flex-wrap max-w-[calc(100vw-5rem)]">
                            <button
                                onClick={handleDownloadSampleTemplate}
                                className="flex items-center gap-2 h-9 px-3.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all shadow-xs cursor-pointer hover:border-slate-300"
                                title="Download standard Excel format template"
                            >
                                <Download size={13} />
                                Sample Excel
                            </button>

                            <button
                                onClick={() => setShowExportModal(true)}
                                className="flex items-center gap-2 h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer hover:-translate-y-0.5"
                            >
                                <FileSpreadsheet size={14} />
                                Export Excel (Custom Columns)
                            </button>

                            {canEdit && (
                                <button
                                    onClick={() => {
                                        resetImportState();
                                        setShowImportModal(true);
                                    }}
                                    className="flex items-center gap-2 h-9 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-sm hover:shadow-indigo-200 hover:-translate-y-0.5 cursor-pointer"
                                >
                                    <Upload size={14} />
                                    Import Excel Candidates
                                </button>
                            )}
                        </div>
                    }
                />

                {/* ── Top Filters Card ── */}
                <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm space-y-3">
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                        <div className="flex items-center gap-2">
                            <Filter size={15} className="text-indigo-600" />
                            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Candidate Filters</span>
                        </div>
                        <button
                            onClick={() => {
                                setFilterCompany('');
                                setFilterJob('');
                                setFilterInterviewStatus('');
                                setFilterFinalStatus('');
                                setFilterSearch('');
                                setFilterImportDateFrom('');
                                setFilterImportDateTo('');
                                setFilterModifiedDateFrom('');
                                setFilterModifiedDateTo('');
                                setPage(1);
                            }}
                            className="text-xs font-semibold text-slate-500 hover:text-indigo-600 transition-colors flex items-center gap-1 cursor-pointer"
                        >
                            <RefreshCw size={11} /> Reset Filters
                        </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
                        {/* Search Input */}
                        <div className="lg:col-span-2 relative">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                placeholder="Search by name, email, phone, PAN, skill..."
                                aria-label="Search candidates"
                                value={filterSearch}
                                onChange={(e) => setFilterSearch(e.target.value)}
                                className="w-full h-9 pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50/50 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all placeholder:text-slate-400"
                            />
                        </div>

                        {/* Company Filter */}
                        <div>
                            <select
                                aria-label="Company"
                                value={filterCompany}
                                onChange={(e) => {
                                    setFilterCompany(e.target.value);
                                    setFilterJob('');
                                    setPage(1);
                                }}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50/50 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all cursor-pointer"
                            >
                                <option value="">All Companies</option>
                                {companies.map(c => (
                                    <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                            </select>
                        </div>

                        {/* Job Filter */}
                        <div>
                            <select
                                aria-label="Job"
                                value={filterJob}
                                onChange={(e) => {
                                    setFilterJob(e.target.value);
                                    setPage(1);
                                }}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50/50 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all cursor-pointer"
                            >
                                <option value="">All Jobs</option>
                                {availableJobs.map(j => (
                                    <option key={j.id} value={j.id}>{j.title}</option>
                                ))}
                            </select>
                        </div>

                        {/* Interview Status Filter */}
                        <div>
                            <select
                                aria-label="Interview status"
                                value={filterInterviewStatus}
                                onChange={(e) => {
                                    setFilterInterviewStatus(e.target.value);
                                    setPage(1);
                                }}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50/50 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all cursor-pointer"
                            >
                                <option value="">Interview Status</option>
                                {INTERVIEW_STATUS_OPTIONS.map(s => (
                                    <option key={s.value} value={s.value}>{s.label}</option>
                                ))}
                            </select>
                        </div>

                        {/* Final Status Filter */}
                        <div>
                            <select
                                aria-label="Final status"
                                value={filterFinalStatus}
                                onChange={(e) => {
                                    setFilterFinalStatus(e.target.value);
                                    setPage(1);
                                }}
                                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-slate-50/50 text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all cursor-pointer"
                            >
                                <option value="">Final Status</option>
                                {FINAL_STATUS_OPTIONS.map(s => (
                                    <option key={s.value} value={s.value}>{s.label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Secondary Date Range Filters & Candidate Counter */}
                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4 text-xs">
                        <div className="flex flex-wrap items-center gap-5">
                            {/* Import Date Filter */}
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-slate-600 font-semibold shrink-0 text-[0.72rem] uppercase tracking-tight">Import Date:</span>
                                <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2 py-1">
                                    <input
                                        type="date"
                                        aria-label="Imported from"
                                        value={filterImportDateFrom}
                                        onChange={(e) => { setFilterImportDateFrom(e.target.value); setPage(1); }}
                                        className="h-6 px-1.5 rounded text-[0.72rem] text-slate-700 bg-white border border-slate-200/80 outline-none focus:ring-1 focus:ring-indigo-400"
                                    />
                                    <span className="text-slate-400 text-[0.7rem] font-medium">to</span>
                                    <input
                                        type="date"
                                        aria-label="Imported to"
                                        value={filterImportDateTo}
                                        onChange={(e) => { setFilterImportDateTo(e.target.value); setPage(1); }}
                                        className="h-6 px-1.5 rounded text-[0.72rem] text-slate-700 bg-white border border-slate-200/80 outline-none focus:ring-1 focus:ring-indigo-400"
                                    />
                                </div>
                            </div>

                            {/* Modified Date Filter */}
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-slate-600 font-semibold shrink-0 text-[0.72rem] uppercase tracking-tight">Modified Date:</span>
                                <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2 py-1">
                                    <input
                                        type="date"
                                        aria-label="Modified from"
                                        value={filterModifiedDateFrom}
                                        onChange={(e) => { setFilterModifiedDateFrom(e.target.value); setPage(1); }}
                                        className="h-6 px-1.5 rounded text-[0.72rem] text-slate-700 bg-white border border-slate-200/80 outline-none focus:ring-1 focus:ring-indigo-400"
                                    />
                                    <span className="text-slate-400 text-[0.7rem] font-medium">to</span>
                                    <input
                                        type="date"
                                        aria-label="Modified to"
                                        value={filterModifiedDateTo}
                                        onChange={(e) => { setFilterModifiedDateTo(e.target.value); setPage(1); }}
                                        className="h-6 px-1.5 rounded text-[0.72rem] text-slate-700 bg-white border border-slate-200/80 outline-none focus:ring-1 focus:ring-indigo-400"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="flex items-center gap-2 text-slate-600 text-xs font-semibold">
                            <span className="px-2.5 py-1 rounded-full bg-slate-100 border border-slate-200 text-slate-700">
                                Showing {candidates.length} of {totalCandidates} Candidates
                            </span>
                        </div>
                    </div>
                </div>

                {/* ── Main Candidates Table ── */}
                <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold tracking-tight select-none">
                                    <th className="py-3 px-4">{renderSortHeader('candidateName', 'Candidate & PAN')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('contact', 'Contact Info')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('experience', 'Experience & Skills')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('company', 'Company & Job')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('noticePeriod', 'Notice Period')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('interviewStatus', 'Interview Status')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('finalStatus', 'Final Status')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('createdAt', 'Import Date')}</th>
                                    <th className="py-3 px-4">{renderSortHeader('updatedAt', 'Last Modified')}</th>
                                    <th className="py-3 px-4 text-right font-bold text-slate-700">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {loading ? (
                                    <tr>
                                        <td colSpan="10" className="py-12 text-center text-slate-400">
                                            <div className="inline-block w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mb-2" />
                                            <p className="text-xs font-medium">Loading volume hiring records...</p>
                                        </td>
                                    </tr>
                                ) : loadError ? (
                                    <tr><td colSpan="10" className="p-4"><LoadError message={loadError} onRetry={loadCandidates} /></td></tr>
                                ) : sortedCandidates.length === 0 ? (
                                    <tr>
                                        <td colSpan="10" className="py-12 text-center text-slate-400">
                                            <FileSpreadsheet size={36} className="mx-auto mb-2 text-slate-300" />
                                            <p className="font-semibold text-slate-700 text-sm">No volume hiring candidates found</p>
                                            <p className="text-xs text-slate-400 mt-0.5">Try adjusting your filters or import an Excel file.</p>
                                        </td>
                                    </tr>
                                ) : (
                                    sortedCandidates.map((app) => {
                                        const cand = app.candidate || {};
                                        const job = app.job || {};
                                        const comp = job.company || {};
                                        const sub = app.clientSubmission || {};

                                        return (
                                            <tr
                                                key={app.id}
                                                onClick={() => setSelectedCandidateApp(app)}
                                                className="hover:bg-indigo-50/40 transition-colors cursor-pointer group"
                                            >
                                                {/* Candidate Name & PAN */}
                                                <td className="py-3 px-4">
                                                    <div className="font-bold text-slate-900 group-hover:text-indigo-600 transition-colors flex items-center gap-1.5">
                                                        {cand.name || 'Applicant'}
                                                    </div>
                                                    <div className="flex items-center gap-1.5 mt-0.5">
                                                        <span className="text-[0.68rem] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                                                            PAN: {app.pan || cand.pan || 'N/A'}
                                                        </span>
                                                        {app.bbId && (
                                                            <span className="text-[0.65rem] text-slate-400">BB: {app.bbId}</span>
                                                        )}
                                                    </div>
                                                </td>

                                                {/* Contact */}
                                                <td className="py-3 px-4">
                                                    <div className="text-slate-700 font-medium">{cand.phone || '—'}</div>
                                                    <div className="text-slate-400 text-[0.68rem] truncate max-w-[150px]" title={cand.email}>
                                                        {cand.email || '—'}
                                                    </div>
                                                </td>

                                                {/* Experience & Skills */}
                                                <td className="py-3 px-4">
                                                    <div className="font-semibold text-slate-800">
                                                        {app.totalExperience !== null ? `${app.totalExperience} yrs` : '—'}
                                                        {app.relevantExperience !== null && (
                                                            <span className="text-slate-400 text-[0.68rem] ml-1">({app.relevantExperience} rel)</span>
                                                        )}
                                                    </div>
                                                    <div className="text-[0.68rem] text-indigo-600 font-medium truncate max-w-[140px]" title={app.skill || job.title}>
                                                        {app.skill || '—'}
                                                    </div>
                                                </td>

                                                {/* Company & Job */}
                                                <td className="py-3 px-4">
                                                    <div className="font-bold text-slate-800 flex items-center gap-1">
                                                        <Building2 size={11} className="text-slate-400 shrink-0" />
                                                        <span className="truncate max-w-[120px]" title={comp.name}>{comp.name || '—'}</span>
                                                    </div>
                                                    <div className="text-[0.68rem] text-slate-500 truncate max-w-[130px]" title={job.title}>
                                                        {job.title || '—'}
                                                    </div>
                                                </td>

                                                {/* Notice Period */}
                                                <td className="py-3 px-4">
                                                    <span className="inline-block px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium text-[0.7rem]">
                                                        {app.noticePeriod || '—'}
                                                    </span>
                                                </td>

                                                {/* Interview Status */}
                                                <td className="py-3 px-4">
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.68rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 capitalize">
                                                        {sub.interviewStatus?.replace(/_/g, ' ') || 'Pending'}
                                                    </span>
                                                    {sub.interviewDate && (
                                                        <div className="text-[0.65rem] text-slate-400 mt-0.5">
                                                            {fmtDate(sub.interviewDate)}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* Final Status */}
                                                <td className="py-3 px-4">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[0.68rem] font-bold border capitalize ${
                                                        sub.finalStatus === 'selected' || sub.finalStatus === 'joined' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                                                        sub.finalStatus === 'rejected' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                                                        sub.finalStatus === 'on_hold' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                                                        'bg-slate-100 text-slate-600 border-slate-200'
                                                    }`}>
                                                        {sub.finalStatus || app.status || 'Pending'}
                                                    </span>
                                                    {sub.remarks && (
                                                        <div className={`text-[0.65rem] font-medium truncate max-w-[140px] mt-0.5 ${
                                                            sub.finalStatus === 'rejected' ? 'text-rose-600 font-semibold' : 'text-slate-400'
                                                        }`} title={sub.remarks}>
                                                            {sub.remarks}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* Import Date */}
                                                <td className="py-3 px-4 text-slate-600 font-medium">
                                                    {fmtDate(app.createdAt)}
                                                </td>

                                                {/* Modified Date */}
                                                <td className="py-3 px-4 text-slate-500 font-medium">
                                                    {fmtDate(app.updatedAt)}
                                                </td>

                                                {/* Action */}
                                                <td className="py-3 px-4 text-right">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            navigate(`${candidateDetailBase}/${app.id}`);
                                                        }}
                                                        className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-600 text-xs font-bold transition-all inline-flex items-center gap-1 cursor-pointer"
                                                    >
                                                        Details <ChevronRight size={12} />
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination */}
                    <div className="p-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 flex-wrap gap-2">
                        <div className="flex items-center gap-2">
                            <span>Rows per page:</span>
                            <select
                                aria-label="Rows per page"
                                value={limit}
                                onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}
                                className="h-7 px-2 rounded border border-slate-200 bg-white font-semibold text-slate-700 outline-none"
                            >
                                <option value="25">25</option>
                                <option value="50">50</option>
                                <option value="100">100</option>
                            </select>
                        </div>

                        <div className="flex items-center gap-2 font-semibold">
                            <button
                                disabled={page <= 1}
                                onClick={() => setPage(p => Math.max(1, p - 1))}
                                className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 transition-colors cursor-pointer"
                            >
                                Previous
                            </button>
                            <span>Page {page} of {Math.max(1, Math.ceil(totalCandidates / limit))}</span>
                            <button
                                disabled={page >= Math.ceil(totalCandidates / limit)}
                                onClick={() => setPage(p => p + 1)}
                                className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 transition-colors cursor-pointer"
                            >
                                Next
                            </button>
                        </div>
                    </div>
                </div>

                {/* ══════════════════════════════════════════════════════════════════════════
                    MULTI-STEP EXCEL IMPORT MODAL
                ══════════════════════════════════════════════════════════════════════════ */}
                {showImportModal && (
                    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
                        <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                            {/* Modal Header */}
                            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                                <div>
                                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                                        <FileSpreadsheet className="text-indigo-600" size={18} />
                                        Volume Candidate Excel Import
                                    </h2>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                        Upload standard Excel sheet, review errors & duplicates, and insert unique records
                                    </p>
                                </div>
                                <button
                                    onClick={() => {
                                        setShowImportModal(false);
                                        resetImportState();
                                    }}
                                    className="w-8 h-8 rounded-full hover:bg-slate-200/70 text-slate-400 hover:text-slate-700 flex items-center justify-center transition-colors cursor-pointer"
                                >
                                    <X size={16} />
                                </button>
                            </div>

                            {/* Stepper Wizard Bar */}
                            <div className="px-6 py-3 bg-white border-b border-slate-100 flex items-center justify-between text-xs font-bold text-slate-500">
                                <div className={`flex items-center gap-2 ${importStep >= 1 ? 'text-indigo-600' : ''}`}>
                                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[0.7rem] ${importStep >= 1 ? 'bg-indigo-600 text-white' : 'bg-slate-200'}`}>1</span>
                                    <span>Upload File</span>
                                </div>
                                <ChevronRight size={14} className="text-slate-300" />
                                <div className={`flex items-center gap-2 ${importStep >= 2 ? 'text-indigo-600' : ''}`}>
                                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[0.7rem] ${importStep >= 2 ? 'bg-indigo-600 text-white' : 'bg-slate-200'}`}>2</span>
                                    <span>Extraction & Errors</span>
                                </div>
                                <ChevronRight size={14} className="text-slate-300" />
                                <div className={`flex items-center gap-2 ${importStep >= 3 ? 'text-indigo-600' : ''}`}>
                                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[0.7rem] ${importStep >= 3 ? 'bg-indigo-600 text-white' : 'bg-slate-200'}`}>3</span>
                                    <span>Review Duplicates</span>
                                </div>
                                <ChevronRight size={14} className="text-slate-300" />
                                <div className={`flex items-center gap-2 ${importStep >= 4 ? 'text-indigo-600' : ''}`}>
                                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[0.7rem] ${importStep >= 4 ? 'bg-indigo-600 text-white' : 'bg-slate-200'}`}>4</span>
                                    <span>Insert Unique Records</span>
                                </div>
                            </div>

                            {/* Modal Body */}
                            <div className="p-6 overflow-y-auto flex-1 custom-scrollbar">
                                {/* STEP 1: Select Job & Upload Excel File */}
                                {importStep === 1 && (
                                    <div className="space-y-5">
                                        {/* Mandatory Job & Company Selection Card */}
                                        <div className="bg-indigo-50/60 rounded-2xl p-4 border border-indigo-200/80 space-y-3">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-2">
                                                    <Briefcase size={16} className="text-indigo-600" />
                                                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                                                        Step 1: Select Target Job Allocation (Mandatory)
                                                    </span>
                                                </div>
                                                <span className="text-[0.68rem] px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold">
                                                    Required
                                                </span>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                <div>
                                                    <label className="block text-[0.7rem] font-bold text-slate-700 uppercase tracking-tight mb-1">
                                                        Target Company *
                                                    </label>
                                                    <select aria-label="Target Company"
                                                        value={importCompanyId}
                                                        onChange={(e) => {
                                                            setImportCompanyId(e.target.value);
                                                            setImportJobId('');
                                                        }}
                                                        className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 font-medium outline-none focus:ring-2 focus:ring-indigo-500 transition-all cursor-pointer"
                                                    >
                                                        <option value="">— Select Target Company —</option>
                                                        {companies.map(c => (
                                                            <option key={c.id} value={c.id}>{c.name}</option>
                                                        ))}
                                                    </select>
                                                </div>

                                                <div>
                                                    <label className="block text-[0.7rem] font-bold text-slate-700 uppercase tracking-tight mb-1">
                                                        Target Job *
                                                    </label>
                                                    <select aria-label="Target Job"
                                                        value={importJobId}
                                                        disabled={!importCompanyId}
                                                        onChange={(e) => setImportJobId(e.target.value)}
                                                        className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 font-medium outline-none focus:ring-2 focus:ring-indigo-500 transition-all cursor-pointer disabled:bg-slate-100 disabled:text-slate-400"
                                                    >
                                                        <option value="">{importCompanyId ? '— Select Target Job —' : '— Choose Company First —'}</option>
                                                        {importAvailableJobs.map(j => (
                                                            <option key={j.id} value={j.id}>{j.title}</option>
                                                        ))}
                                                    </select>
                                                </div>
                                            </div>

                                            {selectedImportJob ? (
                                                <div className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-xl">
                                                    <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                                                    <span>
                                                        Candidates will be mapped exclusively to <strong>{selectedImportJob.title}</strong> at <strong>{selectedImportCompany?.name}</strong>.
                                                    </span>
                                                </div>
                                            ) : (
                                                <p className="text-[0.7rem] text-slate-500 font-medium">
                                                    Selecting a job ensures these imported candidates are only visible to authorized staff and this specific company's users.
                                                </p>
                                            )}
                                        </div>

                                        {/* File Upload Dropzone */}
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            aria-label="Choose an Excel file"
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    e.currentTarget.click();
                                                }
                                            }}
                                            onDragOver={(e) => e.preventDefault()}
                                            onDrop={(e) => {
                                                e.preventDefault();
                                                if (!importJobId) {
                                                    toast?.('Please select the Target Company and Job first.', 'info');
                                                    return;
                                                }
                                                const f = e.dataTransfer.files?.[0];
                                                handleFileSelect(f);
                                            }}
                                            className={`border-2 border-dashed rounded-2xl p-7 text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-3 ${
                                                !importJobId ? 'opacity-60 border-slate-200 bg-slate-50 cursor-not-allowed' : 'border-indigo-200 hover:border-indigo-400 bg-indigo-50/20'
                                            }`}
                                            onClick={() => {
                                                if (!importJobId) {
                                                    toast?.('Please select the Target Company and Job first.', 'info');
                                                    return;
                                                }
                                                document.getElementById('excel-file-input')?.click();
                                            }}
                                        >
                                            <input
                                                id="excel-file-input"
                                                type="file"
                                                accept=".xlsx"
                                                disabled={!importJobId}
                                                className="hidden"
                                                onClick={(e) => e.stopPropagation()}
                                                onChange={(e) => {
                                                    handleFileSelect(e.target.files?.[0]);
                                                    e.target.value = '';
                                                }}
                                            />
                                            <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-200">
                                                <Upload size={22} />
                                            </div>
                                            <div>
                                                <p className="text-xs font-bold text-slate-800">
                                                    {importFile ? importFile.name : (importJobId ? 'Choose an Excel file or drag & drop here' : 'Select a Target Job above to enable upload')}
                                                </p>
                                                <p className="text-[0.7rem] text-slate-500 mt-0.5">
                                                    Excel .xlsx files only, up to {MAX_UPLOAD_LABEL}.
                                                </p>
                                            </div>
                                            {importFile && (
                                                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold">
                                                    <CheckCircle2 size={13} />
                                                    {formatFileSize(importFile.size)} — Ready to parse
                                                </div>
                                            )}
                                        </div>

                                        <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 flex items-center justify-between gap-4 flex-wrap">
                                            <div className="flex items-center gap-2.5">
                                                <FileText size={18} className="text-indigo-600" />
                                                <div>
                                                    <p className="text-xs font-bold text-slate-800">Standard 25-Column Format</p>
                                                    <p className="text-[0.68rem] text-slate-500">BB, Client Name, POC, Skill, PAN, Name, Mobile, Email, Experience, CTC, etc.</p>
                                                </div>
                                            </div>
                                            <button
                                                onClick={handleDownloadSampleTemplate}
                                                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                                            >
                                                Download Template
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {/* STEP 2: Extraction Metrics & Row-Level Errors */}
                                {importStep === 2 && parseResult && (
                                    <div className="space-y-5">
                                        {/* Target Job Allocation Banner */}
                                        {selectedImportJob && (
                                            <div className="flex items-center justify-between px-3.5 py-2 bg-slate-100/90 rounded-xl border border-slate-200 text-xs">
                                                <div className="flex items-center gap-2">
                                                    <Briefcase size={14} className="text-indigo-600" />
                                                    <span className="font-bold text-slate-800">Target Job: {selectedImportJob.title}</span>
                                                    <span className="text-slate-400">•</span>
                                                    <span className="text-slate-600 font-semibold">{selectedImportCompany?.name}</span>
                                                </div>
                                                <span className="text-[0.68rem] px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-600 font-medium">
                                                    Company-Scoped Access
                                                </span>
                                            </div>
                                        )}

                                        {/* Metric Cards */}
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                            <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-4 text-center">
                                                <p className="text-[0.7rem] font-bold text-indigo-600 uppercase tracking-wider">Total Records Extracted</p>
                                                <p className="text-2xl font-black text-indigo-950 mt-1">{parseResult.totalRowsExtracted}</p>
                                                <p className="text-[0.65rem] text-slate-400 mt-0.5">(Header row automatically removed)</p>
                                            </div>

                                            <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4 text-center">
                                                <p className="text-[0.7rem] font-bold text-amber-700 uppercase tracking-wider">Duplicates Detected</p>
                                                <p className="text-2xl font-black text-amber-950 mt-1">{parseResult.duplicateCount}</p>
                                                <p className="text-[0.65rem] text-amber-600 mt-0.5">Matched by PAN, Email, or Cooldown</p>
                                            </div>

                                            <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 text-center">
                                                <p className="text-[0.7rem] font-bold text-emerald-700 uppercase tracking-wider">Unique Records Ready</p>
                                                <p className="text-2xl font-black text-emerald-950 mt-1">{parseResult.uniqueCount}</p>
                                                <p className="text-[0.65rem] text-emerald-600 mt-0.5">Validated and ready to insert</p>
                                            </div>
                                        </div>

                                        {/* Row-Level Errors Alert */}
                                        {parseResult.errorCount > 0 ? (
                                            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 space-y-2">
                                                <div className="flex items-center gap-2 text-rose-800 font-bold text-xs">
                                                    <AlertCircle size={16} className="text-rose-600 shrink-0" />
                                                    Found {parseResult.errorCount} row-level issues in the Excel file:
                                                </div>
                                                <div className="max-h-40 overflow-y-auto space-y-1.5 custom-scrollbar pr-1">
                                                    {parseResult.errors.map((err, idx) => (
                                                        <div key={idx} className="bg-white/80 border border-rose-200/60 rounded-lg px-3 py-1.5 text-xs text-rose-900 flex items-start gap-2">
                                                            <span className="font-bold text-rose-700 shrink-0">Excel Row {err.rowNumber}:</span>
                                                            <span className="flex-1">{err.error} (Candidate: {err.candidateName})</span>
                                                        </div>
                                                    ))}
                                                </div>
                                                <p className="text-[0.7rem] text-rose-700 font-medium">
                                                    Rows with errors are skipped. To include them, fix them in the file and extract it again.
                                                </p>
                                            </div>
                                        ) : (
                                            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 flex items-center gap-2 text-xs font-semibold text-emerald-800">
                                                <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                                                All {parseResult.totalRowsExtracted} data rows extracted successfully without structural errors!
                                            </div>
                                        )}

                                        <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 text-center">
                                            <p className="text-sm font-bold text-slate-800">Do you want to proceed to review duplicate records?</p>
                                            <p className="text-xs text-slate-500 mt-1">
                                                You can inspect each duplicate and download the duplicate list to Excel before inserting unique candidates.
                                            </p>
                                        </div>
                                    </div>
                                )}

                                {/* STEP 3: Duplicate Records Review & Download */}
                                {importStep === 3 && parseResult && (
                                    <div className="space-y-4">
                                        {/* Target Job Allocation Banner */}
                                        {selectedImportJob && (
                                            <div className="flex items-center justify-between px-3.5 py-2 bg-slate-100/90 rounded-xl border border-slate-200 text-xs">
                                                <div className="flex items-center gap-2">
                                                    <Briefcase size={14} className="text-indigo-600" />
                                                    <span className="font-bold text-slate-800">Target Job: {selectedImportJob.title}</span>
                                                    <span className="text-slate-400">•</span>
                                                    <span className="text-slate-600 font-semibold">{selectedImportCompany?.name}</span>
                                                </div>
                                                <span className="text-[0.68rem] px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-600 font-medium">
                                                    Company-Scoped Access
                                                </span>
                                            </div>
                                        )}

                                        <div className="flex items-center justify-between gap-3 flex-wrap bg-amber-50/70 border border-amber-200/70 rounded-2xl p-4">
                                            <div>
                                                <p className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                                                    <AlertTriangle size={15} className="text-amber-600" />
                                                    {parseResult.duplicateCount} Duplicate Records Identified
                                                </p>
                                                <p className="text-[0.7rem] text-amber-700 mt-0.5">
                                                    These records will NOT be inserted to prevent duplicate candidate creation or policy violations.
                                                </p>
                                            </div>
                                            <button
                                                onClick={handleDownloadDuplicates}
                                                disabled={isDownloadingDuplicates || parseResult.duplicateCount === 0}
                                                className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                            >
                                                <Download size={13} />
                                                {isDownloadingDuplicates ? 'Exporting...' : 'Download Duplicates Excel'}
                                            </button>
                                        </div>

                                        {parseResult.duplicateCount === 0 ? (
                                            <div className="text-center py-8 text-slate-400 bg-slate-50 rounded-2xl border border-slate-100">
                                                <CheckCircle2 size={32} className="mx-auto text-emerald-500 mb-2" />
                                                <p className="text-xs font-bold text-slate-700">No duplicate records found in this file!</p>
                                                <p className="text-[0.7rem] text-slate-400 mt-0.5">All extracted records are unique and ready to be imported.</p>
                                            </div>
                                        ) : (
                                            <div className="border border-slate-200 rounded-2xl max-h-72 overflow-auto custom-scrollbar">
                                                <table className="w-full text-left text-xs">
                                                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold sticky top-0">
                                                        <tr>
                                                            <th className="py-2.5 px-3">Excel Row</th>
                                                            <th className="py-2.5 px-3">Candidate & PAN</th>
                                                            <th className="py-2.5 px-3">Contact</th>
                                                            <th className="py-2.5 px-3">Duplicate Reason & Policy</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-slate-100">
                                                        {parseResult.duplicateRecords.map((r, idx) => (
                                                            <tr key={idx} className="hover:bg-slate-50/60">
                                                                <td className="py-2 px-3 font-bold text-slate-700">Row {r.excelRowNum}</td>
                                                                <td className="py-2 px-3">
                                                                    <div className="font-semibold text-slate-900">{r.candidateName || 'N/A'}</div>
                                                                    <div className="text-[0.68rem] font-mono text-slate-500">PAN: {r.pan || 'N/A'}</div>
                                                                </td>
                                                                <td className="py-2 px-3">
                                                                    <div className="text-slate-700">{r.phone || '—'}</div>
                                                                    <div className="text-[0.68rem] text-slate-400">{r.email || '—'}</div>
                                                                </td>
                                                                <td className="py-2 px-3">
                                                                    <span className="text-[0.72rem] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 block">
                                                                        {r.duplicateReason}
                                                                    </span>
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* STEP 4: Unique Records Ready To Insert */}
                                {importStep === 4 && parseResult && (
                                    <div className="space-y-4">
                                        {/* Target Job Allocation Banner */}
                                        {selectedImportJob && (
                                            <div className="flex items-center justify-between px-3.5 py-2 bg-slate-100/90 rounded-xl border border-slate-200 text-xs">
                                                <div className="flex items-center gap-2">
                                                    <Briefcase size={14} className="text-indigo-600" />
                                                    <span className="font-bold text-slate-800">Target Job: {selectedImportJob.title}</span>
                                                    <span className="text-slate-400">•</span>
                                                    <span className="text-slate-600 font-semibold">{selectedImportCompany?.name}</span>
                                                </div>
                                                <span className="text-[0.68rem] px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-600 font-medium">
                                                    Company-Scoped Access
                                                </span>
                                            </div>
                                        )}

                                        <div className="bg-emerald-50/70 border border-emerald-200/70 rounded-2xl p-4 flex items-center justify-between">
                                            <div>
                                                <p className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                                                    <CheckCircle2 size={15} className="text-emerald-600" />
                                                    {parseResult.uniqueCount} Unique Records Ready for Insertion
                                                </p>
                                                <p className="text-[0.7rem] text-emerald-700 mt-0.5">
                                                    Please review the candidate records below before submitting.
                                                </p>
                                            </div>
                                        </div>

                                        <div className="border border-slate-200 rounded-2xl max-h-80 overflow-auto custom-scrollbar">
                                            <table className="w-full text-left text-xs">
                                                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold sticky top-0">
                                                    <tr>
                                                        <th className="py-2.5 px-3">Row</th>
                                                        <th className="py-2.5 px-3">Candidate & PAN</th>
                                                        <th className="py-2.5 px-3">Phone & Email</th>
                                                        <th className="py-2.5 px-3">Skill</th>
                                                        <th className="py-2.5 px-3">Experience</th>
                                                        <th className="py-2.5 px-3">Notice Period</th>
                                                        <th className="py-2.5 px-3">Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {parseResult.uniqueRecords.map((r, idx) => (
                                                        <tr key={idx} className="hover:bg-slate-50/60">
                                                            <td className="py-2 px-3 font-semibold text-slate-500">#{r.excelRowNum}</td>
                                                            <td className="py-2 px-3">
                                                                <div className="font-bold text-slate-800">{r.candidateName}</div>
                                                                <div className="text-[0.68rem] font-mono text-indigo-600">PAN: {r.pan || '—'}</div>
                                                            </td>
                                                            <td className="py-2 px-3">
                                                                <div className="text-slate-700 font-medium">{r.phone || '—'}</div>
                                                                <div className="text-[0.68rem] text-slate-400">{r.email || '—'}</div>
                                                            </td>
                                                            <td className="py-2 px-3">
                                                                <div className="font-semibold text-slate-800">{r.skill || '—'}</div>
                                                            </td>
                                                            <td className="py-2 px-3 text-slate-700 font-medium">
                                                                {r.totalExperience || '—'}
                                                            </td>
                                                            <td className="py-2 px-3 text-slate-600">
                                                                {r.noticePeriod || '—'}
                                                            </td>
                                                            <td className="py-2 px-3">
                                                                <span className={`inline-block px-1.5 py-0.5 rounded font-bold text-[0.65rem] border capitalize ${
                                                                    r.finalStatus === 'rejected' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                                                                    r.finalStatus === 'selected' || r.finalStatus === 'joined' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                                                                    r.finalStatus === 'on_hold' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                                                                    'bg-slate-100 text-slate-700 border-slate-200'
                                                                }`}>
                                                                    {r.finalStatus || r.interviewStatus || 'Applied'}
                                                                </span>
                                                                {r.remarks && (
                                                                    <div className={`text-[0.65rem] font-medium truncate max-w-[130px] mt-0.5 ${
                                                                        r.finalStatus === 'rejected' ? 'text-rose-600 font-semibold' : 'text-slate-400'
                                                                    }`} title={r.remarks}>
                                                                        {r.remarks}
                                                                    </div>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Modal Footer Controls */}
                            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                                <div>
                                    {importStep > 1 && (
                                        <button
                                            onClick={() => setImportStep(s => Math.max(1, s - 1))}
                                            className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                                        >
                                            <ArrowLeft size={13} /> Back
                                        </button>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={() => {
                                            setShowImportModal(false);
                                            resetImportState();
                                        }}
                                        className="px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                                    >
                                        Cancel
                                    </button>

                                    {importStep === 1 && (
                                        <button
                                            onClick={handleParseExcel}
                                            disabled={!importJobId || !importFile || isParsing}
                                            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            {isParsing ? (
                                                <>
                                                    <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                                    Parsing Excel...
                                                </>
                                            ) : (
                                                <>
                                                    Extract & Analyze <ArrowRight size={13} />
                                                </>
                                            )}
                                        </button>
                                    )}

                                    {importStep === 2 && (
                                        <button
                                            onClick={() => setImportStep(3)}
                                            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-md flex items-center gap-1.5 cursor-pointer"
                                        >
                                            Proceed to Duplicates <ArrowRight size={13} />
                                        </button>
                                    )}

                                    {importStep === 3 && (
                                        <button
                                            onClick={() => setImportStep(4)}
                                            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-md flex items-center gap-1.5 cursor-pointer"
                                        >
                                            Proceed to Unique Records <ArrowRight size={13} />
                                        </button>
                                    )}

                                    {importStep === 4 && (
                                        <button
                                            onClick={() => setShowConfirmInsertAlert(true)}
                                            disabled={!parseResult?.uniqueCount}
                                            className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-md shadow-emerald-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                        >
                                            <Check size={14} /> Submit & Insert ({parseResult?.uniqueCount} Records)
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* ══════════════════════════════════════════════════════════════════════════
                    FINAL INSERTION CONFIRMATION ALERT MODAL
                ══════════════════════════════════════════════════════════════════════════ */}
                {showConfirmInsertAlert && (
                    <div className="fixed inset-0 z-60 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
                        <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl border border-slate-100 text-center space-y-4 animate-in zoom-in-95">
                            <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-100">
                                <CheckCircle size={28} />
                            </div>
                            <div>
                                <h3 className="text-base font-extrabold text-slate-900">
                                    Do you want to insert {parseResult?.uniqueCount} unique records?
                                </h3>
                                <p className="text-xs text-slate-500 mt-1">
                                    These candidates will be created and mapped strictly to <strong>{selectedImportJob?.title}</strong> ({selectedImportCompany?.name}).
                                </p>
                            </div>
                            <div className="flex items-center justify-center gap-3 pt-2">
                                <button
                                    onClick={() => setShowConfirmInsertAlert(false)}
                                    disabled={isCommitting}
                                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={handleCommitImport}
                                    disabled={isCommitting}
                                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-md shadow-emerald-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                    {isCommitting ? (
                                        <>
                                            <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                            Inserting Records...
                                        </>
                                    ) : (
                                        'Yes, Insert Records'
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* ══════════════════════════════════════════════════════════════════════════
                    CUSTOMIZABLE COLUMN EXCEL EXPORT MODAL
                ══════════════════════════════════════════════════════════════════════════ */}
                {showExportModal && (
                    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
                        <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95">
                            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                                <div>
                                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                                        <FileSpreadsheet className="text-indigo-600" size={18} />
                                        Custom Excel Column Export
                                    </h2>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                        Select and reorder columns according to client company specifications
                                    </p>
                                </div>
                                <button
                                    onClick={() => setShowExportModal(false)}
                                    className="w-8 h-8 rounded-full hover:bg-slate-200/70 text-slate-400 hover:text-slate-700 flex items-center justify-center transition-colors cursor-pointer"
                                >
                                    <X size={16} />
                                </button>
                            </div>

                            <div className="p-6 overflow-y-auto flex-1 custom-scrollbar space-y-4">
                                <div className="flex items-center justify-between text-xs font-semibold text-slate-500 pb-1 border-b border-slate-100">
                                    <span>{selectedExportCols.length} of {orderedExportCols.length} columns selected</span>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => setSelectedExportCols(DEFAULT_EXPORT_COLUMNS.map(c => c.key))}
                                            className="text-indigo-600 hover:underline cursor-pointer"
                                        >
                                            Select All
                                        </button>
                                        <span>•</span>
                                        <button
                                            onClick={() => setSelectedExportCols([DEFAULT_EXPORT_COLUMNS[0].key])}
                                            className="text-slate-500 hover:underline cursor-pointer"
                                        >
                                            Deselect All
                                        </button>
                                        <span>•</span>
                                        <button
                                            onClick={() => {
                                                setOrderedExportCols(DEFAULT_EXPORT_COLUMNS.map(c => c.key));
                                                setSelectedExportCols(DEFAULT_EXPORT_COLUMNS.map(c => c.key));
                                            }}
                                            className="text-slate-500 hover:underline cursor-pointer"
                                        >
                                            Reset Order
                                        </button>
                                    </div>
                                </div>

                                <div className="space-y-1.5">
                                    {orderedExportCols.map((colKey, idx) => {
                                        const colObj = DEFAULT_EXPORT_COLUMNS.find(c => c.key === colKey) || { key: colKey, label: colKey };
                                        const isSelected = selectedExportCols.includes(colKey);

                                        return (
                                            <div
                                                key={colKey}
                                                className={`flex items-center justify-between p-2.5 rounded-xl border transition-all ${
                                                    isSelected ? 'bg-indigo-50/40 border-indigo-200 text-slate-800' : 'bg-slate-50/40 border-slate-200 text-slate-400'
                                                }`}
                                            >
                                                <label className="flex items-center gap-2.5 cursor-pointer select-none flex-1">
                                                    <input
                                                        type="checkbox"
                                                        checked={isSelected}
                                                        onChange={() => toggleColumnSelection(colKey)}
                                                        className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300"
                                                    />
                                                    <span className="text-xs font-bold">{idx + 1}. {colObj.label}</span>
                                                    <span className="text-[0.65rem] font-mono text-slate-400">({colKey})</span>
                                                </label>

                                                <div className="flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        disabled={idx === 0}
                                                        onClick={() => moveColumn(idx, -1)}
                                                        title="Move column up"
                                                        className="w-6 h-6 rounded bg-white hover:bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500 disabled:opacity-30 cursor-pointer"
                                                    >
                                                        <ArrowUp size={12} />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={idx === orderedExportCols.length - 1}
                                                        onClick={() => moveColumn(idx, 1)}
                                                        title="Move column down"
                                                        className="w-6 h-6 rounded bg-white hover:bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500 disabled:opacity-30 cursor-pointer"
                                                    >
                                                        <ArrowDown size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                                <button
                                    onClick={() => setShowExportModal(false)}
                                    className="px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={handleExportCustomExcel}
                                    disabled={isExporting || selectedExportCols.length === 0}
                                    className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                    {isExporting ? (
                                        <>
                                            <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                            Generating Excel...
                                        </>
                                    ) : (
                                        <>
                                            <Download size={14} /> Download Customized Excel
                                        </>
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* ══════════════════════════════════════════════════════════════════════════
                    CANDIDATE DETAILS DRAWER / QUICK VIEW
                ══════════════════════════════════════════════════════════════════════════ */}
                {selectedCandidateApp && (
                    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-2xs flex justify-end">
                        <div className="bg-white w-full max-w-lg h-full shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
                            {/* Drawer Header */}
                            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                                <div>
                                    <h2 className="text-base font-extrabold text-slate-900">
                                        {selectedCandidateApp.candidate?.name || 'Applicant Profile'}
                                    </h2>
                                    <p className="text-xs text-slate-500">
                                        PAN: {selectedCandidateApp.pan || selectedCandidateApp.candidate?.pan || 'N/A'} • {selectedCandidateApp.job?.company?.name}
                                    </p>
                                </div>
                                <div className="flex items-center gap-1">
                                    <button
                                        onClick={() => navigate(`/admin/candidate/${selectedCandidateApp.id}`)}
                                        className="p-2 rounded-lg text-indigo-600 hover:bg-indigo-50 transition-colors"
                                        title="Open full candidate profile"
                                    >
                                        <ExternalLink size={16} />
                                    </button>
                                    <button
                                        onClick={() => setSelectedCandidateApp(null)}
                                        className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 transition-colors"
                                    >
                                        <X size={16} />
                                    </button>
                                </div>
                            </div>

                            {/* Drawer Content */}
                            <div className="p-6 overflow-y-auto flex-1 space-y-5 custom-scrollbar">
                                {/* Summary Grid */}
                                <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/70 space-y-3">
                                    <div className="grid grid-cols-2 gap-3 text-xs">
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Mobile Number</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.candidate?.phone || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Email Address</span>
                                            <span className="font-semibold text-slate-800 truncate block">{selectedCandidateApp.candidate?.email || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Total Experience</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.totalExperience ? `${selectedCandidateApp.totalExperience} yrs` : '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Notice Period</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.noticePeriod || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Current Location</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.currentLocation || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Preferred Location</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.preferredLocation || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Current CTC</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.currentCTC || '—'}</span>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 block text-[0.68rem] font-bold uppercase">Expected CTC</span>
                                            <span className="font-semibold text-slate-800">{selectedCandidateApp.expectedCTC || '—'}</span>
                                        </div>
                                    </div>
                                </div>

                                {/* Status & Submission Details */}
                                <div className="bg-indigo-50/40 rounded-2xl p-4 border border-indigo-100 space-y-2">
                                    <div className="flex items-center justify-between text-xs">
                                        <span className="font-bold text-slate-700">Interview Status</span>
                                        <span className="font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[0.7rem] capitalize">
                                            {selectedCandidateApp.clientSubmission?.interviewStatus || 'Pending'}
                                        </span>
                                    </div>
                                    <div className="flex items-center justify-between text-xs">
                                        <span className="font-bold text-slate-700">Final Outcome</span>
                                        <span className="font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[0.7rem] capitalize">
                                            {selectedCandidateApp.clientSubmission?.finalStatus || selectedCandidateApp.status || 'Pending'}
                                        </span>
                                    </div>
                                    {selectedCandidateApp.clientSubmission?.remarks && (
                                        <div className="pt-2 border-t border-indigo-100/60 text-xs">
                                            <span className="text-[0.68rem] font-bold text-indigo-700 uppercase block">Submission Remarks:</span>
                                            <p className="text-slate-600 mt-0.5">{selectedCandidateApp.clientSubmission.remarks}</p>
                                        </div>
                                    )}
                                </div>

                                {/* Notes / Follow-ups */}
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                                            <MessageSquare size={13} className="text-indigo-600" />
                                            Notes & Follow-ups
                                        </span>
                                    </div>

                                    <div className="flex gap-2">
                                        <input
                                            type="text"
                                            value={drawerNoteText}
                                            onChange={(e) => setDrawerNoteText(e.target.value)}
                                            onKeyDown={(e) => e.key === 'Enter' && handleAddDrawerNote()}
                                            placeholder="Write a note or status update..."
                                            className="flex-1 h-9 px-3 rounded-xl border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-indigo-500 bg-slate-50 focus:bg-white"
                                        />
                                        <button
                                            onClick={handleAddDrawerNote}
                                            disabled={drawerSavingNote || !drawerNoteText.trim()}
                                            className="px-3 h-9 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all disabled:opacity-50 cursor-pointer"
                                        >
                                            {drawerSavingNote ? 'Saving...' : 'Add Note'}
                                        </button>
                                    </div>

                                    <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                                        {selectedCandidateApp.notes && selectedCandidateApp.notes.length > 0 ? (
                                            selectedCandidateApp.notes.map(note => (
                                                <div key={note.id} className="p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                                                    <div className="flex items-center justify-between text-[0.68rem] text-slate-400">
                                                        <span className="font-bold text-slate-600">{note.authorName || 'Staff'}</span>
                                                        <span>{fmtDate(note.createdAt)}</span>
                                                    </div>
                                                    <p className="text-slate-700">{note.content}</p>
                                                </div>
                                            ))
                                        ) : (
                                            <p className="text-[0.7rem] text-slate-400 italic text-center py-2">No notes added yet.</p>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Drawer Footer */}
                            <div className="p-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between">
                                <button
                                    onClick={() => setSelectedCandidateApp(null)}
                                    className="px-4 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors"
                                >
                                    Close
                                </button>
                                <button
                                    onClick={() => navigate(`${candidateDetailBase}/${selectedCandidateApp.id}`)}
                                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
                                >
                                    Full Candidate Page <ExternalLink size={13} />
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </LayoutWrapper>
    );
}
