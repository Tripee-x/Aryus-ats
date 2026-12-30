import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { usePermissions } from '../../hooks/usePermissions';
import {
    getCompany, updateCompanyStatus, uploadCompanyDocument,
    deleteCompanyDocument, createCompanySpoc,
    updateCompanySpoc, deactivateCompanySpoc, activateCompanySpoc, resendCompanySpocCredentials,
    createCompanyGroup
} from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faArrowLeft, faPen, faPlus, faXmark, faFileLines, faTrash,
    faBuilding, faUserTie, faCheck, faPaperPlane, faFolderPlus,
    faUsersViewfinder, faUserSlash, faRotateLeft, faCopy
} from '@fortawesome/free-solid-svg-icons';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const DOC_TYPES = ['msa', 'compliance', 'insurance'];
const DOC_LABELS = { msa: 'Master Service Agreement', compliance: 'Compliance Document', insurance: 'Insurance Document' };

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

const docStatusCls = {
    active: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    superseded: 'bg-amber-50 border-amber-200 text-amber-700',
    expired: 'bg-red-50 border-red-200 text-red-700',
};

const COMPANY_USER_ROLES = [
    { value: 'company_admin', label: 'Company Admin' },
    { value: 'company_hr', label: 'Company HR' },
    { value: 'spoc', label: 'SPOC' },
];

const emptySpoc = { name: '', email: '', phone: '', alternatePhone: '', designation: '', role: 'spoc', roles: ['spoc'], groupId: '' };

// ─── Document upload modal ────────────────────────────────────────────────────
function DocUploadModal({ companyId, onUploaded, onClose }) {
    const [type, setType] = useState('msa');
    const [name, setName] = useState('');
    const [expiry, setExpiry] = useState('');
    const [file, setFile] = useState(null);
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState('');

    const handleFile = (e) => {
        const picked = e.target.files[0] || null;
        const problem = fileTooLargeMessage(picked);
        if (problem) e.target.value = '';
        setError(problem || '');
        setFile(problem ? null : picked);
    };

    const handleUpload = async (e) => {
        e.preventDefault();
        if (!file) { setError('Please select a file'); return; }
        setUploading(true); setError('');
        try {
            const fd = new FormData();
            fd.append('file', file);
            fd.append('type', type);
            if (name) fd.append('name', name);
            if (expiry) fd.append('expiryDate', expiry);
            await uploadCompanyDocument(companyId, fd);
            onUploaded();
        } catch (err) {
            setError(err.response?.data?.error || 'Upload failed');
        } finally { setUploading(false); }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
            <div className="relative bg-white rounded-2xl shadow-xl max-w-md w-full p-6" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-5">
                    <h3 className="text-base font-bold text-slate-900">Upload Document</h3>
                    <button onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                        <FontAwesomeIcon icon={faXmark} />
                    </button>
                </div>
                {error && <div role="alert" className="mb-4 px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}
                <form onSubmit={handleUpload} className="space-y-4">
                    <div>
                        <label className={labelClass}>Document Type</label>
                        <select aria-label="Document Type" className={`${inputClass} appearance-none cursor-pointer`} value={type} onChange={e => setType(e.target.value)}>
                            {DOC_TYPES.map(t => <option key={t} value={t}>{DOC_LABELS[t]}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={labelClass}>Document Name (optional)</label>
                        <input aria-label="Document Name (optional)" className={inputClass} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. MSA v2.pdf" />
                    </div>
                    <div>
                        <label className={labelClass}>Expiry Date (optional)</label>
                        <input aria-label="Expiry Date (optional)" className={inputClass} type="date" value={expiry} onChange={e => setExpiry(e.target.value)} />
                    </div>
                    <div>
                        <label className={labelClass} htmlFor="company-doc-file">File (up to {MAX_UPLOAD_LABEL}) <span className="text-red-500">*</span></label>
                        <input
                            id="company-doc-file"
                            type="file"
                            accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                            onChange={handleFile}
                            className="w-full text-sm text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 cursor-pointer"
                        />
                    </div>
                    <div className="flex justify-end gap-2.5 pt-1">
                        <button type="button" onClick={onClose} className="h-9 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">
                            Cancel
                        </button>
                        <button type="submit" disabled={uploading}
                            className="flex items-center gap-1.5 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] disabled:opacity-60">
                            {uploading ? 'Uploading…' : 'Upload'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// ─── Inline SPOC form ─────────────────────────────────────────────────────────
function SpocForm({ spoc, groups, onChange, onSave, onCancel, saving, isEdit }) {
    const selectedRoles = Array.isArray(spoc.roles)
        ? spoc.roles
        : (spoc.roles ? (typeof spoc.roles === 'string' ? (spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role]) : [spoc.role || 'spoc']);

    const handleRoleToggle = (roleValue) => {
        let updated = [...selectedRoles];
        if (updated.includes(roleValue)) {
            if (updated.length > 1) {
                updated = updated.filter(r => r !== roleValue);
            }
        } else {
            updated.push(roleValue);
        }
        onChange('roles', updated);
        onChange('role', updated[0]);
    };

    return (
        <div className="bg-indigo-50/70 border border-indigo-100 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className={labelClass}>Name <span className="text-red-500">*</span></label>
                    <input aria-label="Name" className={inputClass} value={spoc.name} onChange={e => onChange('name', e.target.value)} placeholder="e.g. Rahul Sharma" />
                </div>
                <div>
                    <label className={labelClass}>Email <span className="text-red-500">*</span></label>
                    <input aria-label="Email" className={inputClass} type="email" value={spoc.email} onChange={e => onChange('email', e.target.value)} placeholder="rahul@company.com" />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className={labelClass}>Phone</label>
                    <input aria-label="Phone" className={inputClass} value={spoc.phone} onChange={e => onChange('phone', e.target.value)} placeholder="+91 9876543210" />
                </div>
                <div>
                    <label className={labelClass}>Alternate Phone</label>
                    <input aria-label="Alternate Phone" className={inputClass} value={spoc.alternatePhone} onChange={e => onChange('alternatePhone', e.target.value)} placeholder="+91 9876543211" />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className={labelClass}>Designation</label>
                    <input aria-label="Designation" className={inputClass} value={spoc.designation} onChange={e => onChange('designation', e.target.value)} placeholder="e.g. HR Manager" />
                </div>
                <div>
                    <label className={labelClass}>Assigned Group <span className="text-red-500">*</span></label>
                    <select aria-label="Assigned Group"
                        className={`${inputClass} appearance-none cursor-pointer`}
                        value={spoc.groupId || ''}
                        onChange={e => onChange('groupId', e.target.value)}
                        required
                    >
                        <option value="">-- Select Group (Required) --</option>
                        {(groups || []).map(g => (
                            <option key={g.id} value={g.id}>{g.groupName} ({g.groupId})</option>
                        ))}
                    </select>
                </div>
            </div>

            <div>
                <label className={labelClass}>User Roles (Multi-select allowed)</label>
                <div className="flex items-center gap-3 pt-1 flex-wrap">
                    {COMPANY_USER_ROLES.map(r => {
                        const checked = selectedRoles.includes(r.value);
                        return (
                            <label key={r.value} className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-all ${checked ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => handleRoleToggle(r.value)}
                                    className="hidden"
                                />
                                <span className={`w-3.5 h-3.5 rounded flex items-center justify-center border text-[0.6rem] ${checked ? 'border-white bg-white text-indigo-600 font-black' : 'border-slate-300 bg-white'}`}>
                                    {checked ? '✓' : ''}
                                </span>
                                <span>{r.label}</span>
                            </label>
                        );
                    })}
                </div>
            </div>

            {isEdit && (
                <div className="pt-1">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg w-full select-none">
                        <input
                            type="checkbox"
                            checked={Boolean(spoc.resetPassword)}
                            onChange={e => onChange('resetPassword', e.target.checked)}
                            className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500 border-amber-300"
                        />
                        <span>Reset Password & Require First-Time Change (Generates new password)</span>
                    </label>
                </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={onCancel} className="h-8 px-4 rounded-lg bg-white border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50 transition-colors">
                    <FontAwesomeIcon icon={faXmark} className="mr-1" /> Cancel
                </button>
                <button type="button" onClick={onSave} disabled={saving}
                    className="h-8 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors disabled:opacity-60">
                    <FontAwesomeIcon icon={faCheck} className="mr-1" />{saving ? 'Saving…' : 'Save Person'}
                </button>
            </div>
        </div>
    );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function CompanyDetailPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const { hasPermission, isAdmin: isSuperAdmin } = usePermissions();
    const canEdit = isSuperAdmin || hasPermission('companies', 'edit');
    const isAdmin = canEdit;

    const [company, setCompany] = useState(null);
    const [tab, setTab] = useState('overview');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showDocModal, setShowDocModal] = useState(false);
    const [togglingStatus, setTogglingStatus] = useState(false);

    // Groups state
    const [groups, setGroups] = useState([]);
    const [newGroupName, setNewGroupName] = useState('');
    const [groupSaving, setGroupSaving] = useState(false);
    const [groupError, setGroupError] = useState('');
    const [showAddGroup, setShowAddGroup] = useState(false);

    // SPOC state
    const [spocs, setSpocs] = useState([]);
    const [showAddSpoc, setShowAddSpoc] = useState(false);
    const [newSpoc, setNewSpoc] = useState(emptySpoc);
    const [editingSpocId, setEditingSpocId] = useState(null);
    const [editingSpoc, setEditingSpoc] = useState(emptySpoc);
    const [spocSaving, setSpocSaving] = useState(false);
    const [spocError, setSpocError] = useState('');
    const [temporaryCredential, setTemporaryCredential] = useState(null);
    const [revealSeconds, setRevealSeconds] = useState(0);

    useEffect(() => {
        if (!temporaryCredential?.expiresAt) {
            setRevealSeconds(0);
            return undefined;
        }

        const updateRemaining = () => {
            const seconds = Math.max(0, Math.ceil((new Date(temporaryCredential.expiresAt).getTime() - Date.now()) / 1000));
            setRevealSeconds(seconds);
            if (seconds === 0) setTemporaryCredential(null);
        };

        updateRemaining();
        const timer = setInterval(updateRemaining, 1000);
        return () => clearInterval(timer);
    }, [temporaryCredential]);

    const showTemporaryCredential = (payload) => {
        if (!payload?.temporaryPassword) return;
        const expiresAt = payload.passwordRevealExpiresAt || new Date(Date.now() + 5 * 60 * 1000).toISOString();
        setTemporaryCredential({
            name: payload.name || '',
            email: payload.email || '',
            password: payload.temporaryPassword,
            expiresAt,
            emailSent: payload.emailSent !== false,
            mailError: payload.mailError || null
        });
    };

    const loadCompany = () => {
        setLoading(true);
        getCompany(id)
            .then(r => {
                setCompany(r.data);
                setError('');
                setSpocs(r.data.companySpocs || []);
                setGroups(r.data.groups || []);
            })
            .catch(err => setError(err.response?.data?.error || 'Failed to load company'))
            .finally(() => setLoading(false));
    };

    useEffect(loadCompany, [id]);

    const handleCreateGroup = async () => {
        if (!newGroupName.trim()) { setGroupError('Group name is required'); return; }
        setGroupSaving(true); setGroupError('');
        try {
            const res = await createCompanyGroup(id, { groupName: newGroupName.trim() });
            setGroups(g => [...g, res.data]);
            setNewGroupName('');
            setShowAddGroup(false);
        } catch (err) {
            setGroupError(err.response?.data?.error || 'Failed to create group');
        } finally {
            setGroupSaving(false);
        }
    };

    const handleDeleteDoc = async (docId) => {
        if (!window.confirm('Remove this document?')) return;
        try { await deleteCompanyDocument(id, docId); loadCompany(); }
        catch (err) { alert(err.response?.data?.error || 'Delete failed'); }
    };

    const toggleStatus = async () => {
        if (!company) return;
        const newStatus = company.status === 'active' ? 'inactive' : 'active';
        setTogglingStatus(true);
        try { await updateCompanyStatus(id, newStatus); loadCompany(); }
        catch (err) { alert(err.response?.data?.error || 'Status update failed'); }
        finally { setTogglingStatus(false); }
    };

    // SPOC handlers
    const handleAddSpoc = async () => {
        if (!newSpoc.name.trim() || !newSpoc.email.trim()) { setSpocError('Name and email are required'); return; }
        if (!newSpoc.groupId) { setSpocError('Assigned Group is required for every SPOC'); return; }
        setSpocSaving(true); setSpocError('');
        try {
            const res = await createCompanySpoc(id, newSpoc);
            setSpocs(s => [...s, res.data]);
            if (res.data?.temporaryPassword) {
                showTemporaryCredential(res.data);
            }
            setNewSpoc(emptySpoc);
            setShowAddSpoc(false);
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to add SPOC');
        } finally { setSpocSaving(false); }
    };

    const handleEditSpoc = (spoc) => {
        setEditingSpocId(spoc.id);
        const roles = Array.isArray(spoc.roles) ? spoc.roles : (spoc.roles ? (typeof spoc.roles === 'string' && spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role || 'spoc']);
        setEditingSpoc({
            name: spoc.name,
            email: spoc.email,
            phone: spoc.phone || '',
            alternatePhone: spoc.alternatePhone || '',
            designation: spoc.designation || '',
            role: spoc.role || 'spoc',
            roles,
            groupId: spoc.groupId || ''
        });
        setShowAddSpoc(false);
        setSpocError('');
    };

    const handleUpdateSpoc = async () => {
        if (!editingSpoc.name.trim() || !editingSpoc.email.trim()) { setSpocError('Name and email are required'); return; }
        if (!editingSpoc.groupId) { setSpocError('Assigned Group is required'); return; }
        setSpocSaving(true); setSpocError('');
        try {
            const res = await updateCompanySpoc(id, editingSpocId, editingSpoc);
            setSpocs(s => s.map(sp => sp.id === editingSpocId ? res.data : sp));
            if (res.data?.temporaryPassword) {
                showTemporaryCredential(res.data);
            }
            setEditingSpocId(null);
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to update SPOC');
        } finally { setSpocSaving(false); }
    };

    const handleDeactivateSpoc = async (spoc) => {
        if (!window.confirm(`Deactivate ${spoc.name}? The user will be unable to log in and will be moved to the Deactivated list for 30 days before automatic archival.`)) return;
        setSpocError('');
        try {
            await deactivateCompanySpoc(id, spoc.id);
            loadCompany();
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to deactivate user');
        }
    };

    const handleActivateSpoc = async (spoc) => {
        if (!window.confirm(`Reactivate ${spoc.name}? The user will be able to log in again.`)) return;
        setSpocError('');
        try {
            await activateCompanySpoc(id, spoc.id);
            loadCompany();
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to activate user');
        }
    };

    const handleResendSpocCredentials = async (spoc) => {
        if (!window.confirm(`Resend login credentials email to ${spoc.name}?`)) return;
        setSpocSaving(true); setSpocError('');
        try {
            const res = await resendCompanySpocCredentials(id, spoc.id);
            setSpocs(s => s.map(sp => sp.id === spoc.id ? { ...sp, mustChangePassword: true } : sp));
            if (res.data?.temporaryPassword) {
                showTemporaryCredential(res.data);
            }
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to resend SPOC credentials');
        } finally { setSpocSaving(false); }
    };

    if (loading) return (
        <AdminLayout>
            <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                Loading...
            </div>
        </AdminLayout>
    );
    if (error) return (
        <AdminLayout>
            <LoadError message={error} onRetry={loadCompany} />
        </AdminLayout>
    );
    if (!company) return null;

    const activeSpocsCount = spocs.filter(s => !s.isDeactivated).length;
    const deactivatedSpocsCount = spocs.filter(s => {
        if (!s.isDeactivated) return false;
        const deactivatedDate = s.deactivatedAt ? new Date(s.deactivatedAt) : new Date();
        const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
        const daysRemaining = 30 - daysElapsed;
        return daysRemaining > 0;
    }).length;

    const tabs = [
        { key: 'overview',  label: 'Overview',  icon: faBuilding },
        { key: 'groups',    label: `Company Groups (${groups.length})`, icon: faFolderPlus },
        { key: 'spocs',     label: `Personnel & SPOCs (${activeSpocsCount}${deactivatedSpocsCount > 0 ? ` + ${deactivatedSpocsCount} deactivated` : ''})`, icon: faUserTie },
        { key: 'documents', label: 'Documents',  icon: faFileLines },
    ];

    const validSpocs = spocs;

    return (
        <AdminLayout>
            {showDocModal && (
                <DocUploadModal
                    companyId={id}
                    onUploaded={() => { setShowDocModal(false); loadCompany(); }}
                    onClose={() => setShowDocModal(false)}
                />
            )}

            <div className="w-full max-w-6xl">
                <PageHeader
                    iconNode={
                        company.logoUrl
                            ? <img src={company.logoUrl} alt="logo" className="w-10 h-10 rounded-xl object-contain bg-slate-50 border border-slate-100 p-0.5" />
                            : <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white font-black text-base shrink-0">
                                {company.name[0]}
                            </div>
                    }
                    eyebrow="Company Profile"
                    title={company.name}
                    subtitle={
                        <span className="flex items-center gap-2 flex-wrap mt-0.5">
                            {company.industry && <span className="text-sm text-slate-500">{company.industry}</span>}
                            <span className={`text-[0.72rem] font-bold px-2.5 py-0.5 rounded-full border ${company.status === 'active' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
                                {company.status}
                            </span>
                            {groups.length === 0 && (
                                <span className="text-[0.72rem] font-bold px-2.5 py-0.5 rounded-full border bg-amber-50 border-amber-200 text-amber-700">
                                    No Group Created
                                </span>
                            )}
                        </span>
                    }
                    backButton={
                        <button onClick={() => navigate(-1)} className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm">
                            <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                            Back
                        </button>
                    }
                    actions={
                        isAdmin && (
                            <div className="flex gap-2 items-center flex-wrap">
                                <button
                                    onClick={toggleStatus}
                                    disabled={togglingStatus}
                                    className="h-9 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors disabled:opacity-60"
                                >
                                    {togglingStatus ? '…' : company.status === 'active' ? 'Deactivate' : 'Activate'}
                                </button>
                                <button
                                    onClick={() => navigate(`/admin/companies/${id}/edit`)}
                                    className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5"
                                >
                                    <FontAwesomeIcon icon={faPen} className="text-xs" />
                                    Edit Company
                                </button>
                            </div>
                        )
                    }
                />

                {/* Tabs */}
                <div className="flex gap-1 mb-6 border-b border-slate-100 overflow-x-auto">
                    {tabs.map(t => (
                        <button
                            key={t.key}
                            onClick={() => setTab(t.key)}
                            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold transition-all border-b-2 -mb-px ${tab === t.key ? 'text-indigo-600 border-indigo-500' : 'text-slate-500 border-transparent hover:text-slate-700'}`}
                        >
                            <FontAwesomeIcon icon={t.icon} className="text-xs" />
                            {t.label}
                        </button>
                    ))}
                </div>

                {/* Overview Tab */}
                {tab === 'overview' && (
                    <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-[0_1px_4px_rgba(15,23,42,0.06)] max-w-2xl">
                        <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-5 pb-2 border-b border-slate-100 flex items-center justify-between">
                            <span>Company Details</span>
                            <span className="text-slate-400 font-normal text-xs">ID: {company.id}</span>
                        </div>
                        <dl className="space-y-4">
                            {[
                                ['Name', company.name],
                                ['Portal Access Code', company.portalAccessCode ? <code key="pac" className="text-xs font-mono font-bold bg-indigo-50 border border-indigo-100 text-indigo-700 px-2.5 py-1 rounded-md">{company.portalAccessCode}</code> : '—'],
                                ['Industry', company.industry || '—'],
                                ['Status', (
                                    <span key="st" className={`inline-flex items-center text-xs font-bold px-2.5 py-0.5 rounded-full border capitalize ${
                                        company.status === 'active' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'
                                    }`}>
                                        {company.status || 'Active'}
                                    </span>
                                )],
                                ['Rejection Prohibition / Cooling-Off Period', (
                                    <div key="cooldown" className="space-y-0.5">
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-slate-900 bg-amber-50 border border-amber-200 text-amber-900 px-2 py-0.5 rounded text-xs">
                                                {company.rejectionCooldownMonths !== null && company.rejectionCooldownMonths !== undefined ? company.rejectionCooldownMonths : 6} Months
                                            </span>
                                            <span className="text-xs text-slate-500">Cooldown window</span>
                                        </div>
                                        <p className="text-[0.72rem] text-slate-400">
                                            Re-applications within this cooldown window will be flagged as duplicates during Volume Hiring import.
                                        </p>
                                    </div>
                                )],
                                ['Website', company.website ? <a key="site" href={company.website} target="_blank" rel="noreferrer" className="text-indigo-600 hover:text-indigo-500 font-semibold underline underline-offset-2">{company.website}</a> : '—'],
                                ['Logo URL', company.logoUrl ? <a key="logo" href={company.logoUrl} target="_blank" rel="noreferrer" className="text-slate-600 hover:text-indigo-600 text-xs font-mono truncate max-w-xs block underline">{company.logoUrl}</a> : '—'],
                                ['Address', company.address || '—'],
                                ['Groups', `${groups.length} Group${groups.length !== 1 ? 's' : ''}`],
                                ['Personnel / SPOCs', `${spocs.length} (${activeSpocsCount} active${deactivatedSpocsCount > 0 ? `, ${deactivatedSpocsCount} deactivated` : ''})`],
                                ['Open Jobs', company._count?.jobs ?? 0],
                                ['Documents', company.documents?.length ?? 0],
                            ].map(([label, value]) => (
                                <div key={label} className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-4 py-1.5 border-b border-slate-50 last:border-0">
                                    <dt className="sm:w-56 text-xs font-bold text-slate-500 pt-0.5 shrink-0">{label}</dt>
                                    <dd className="text-xs text-slate-800 font-medium flex-1">{value}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                )}

                {/* Company Groups Tab */}
                {tab === 'groups' && (
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <div>
                                <h3 className="text-base font-bold text-slate-900">Company Groups</h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Unique group names with auto-generated Group IDs (e.g. grp_{company.portalAccessCode || 'code'}_00001).
                                </p>
                            </div>
                            {isAdmin && !showAddGroup && (
                                <button
                                    onClick={() => { setShowAddGroup(true); setGroupError(''); }}
                                    className="flex items-center gap-1.5 h-9 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(16,185,129,0.35)]"
                                >
                                    <FontAwesomeIcon icon={faPlus} className="text-xs" />
                                    Add Group
                                </button>
                            )}
                        </div>

                        {groupError && <div className="px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{groupError}</div>}

                        {showAddGroup && (
                            <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-3">
                                <div>
                                    <label className={labelClass}>Group Name (Must be unique) <span className="text-red-500">*</span></label>
                                    <input aria-label="Group Name (Must be unique)"
                                        className={inputClass}
                                        value={newGroupName}
                                        onChange={e => setNewGroupName(e.target.value)}
                                        placeholder="e.g. Engineering Group"
                                    />
                                </div>
                                <div className="flex justify-end gap-2">
                                    <button type="button" onClick={() => { setShowAddGroup(false); setNewGroupName(''); setGroupError(''); }} className="h-8 px-3 rounded-lg bg-white border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50 transition-colors">
                                        Cancel
                                    </button>
                                    <button type="button" onClick={handleCreateGroup} disabled={groupSaving} className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors disabled:opacity-60">
                                        {groupSaving ? 'Creating…' : 'Create Group'}
                                    </button>
                                </div>
                            </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {groups.length === 0 && !showAddGroup && (
                                <div className="col-span-full text-center py-10 text-slate-400 text-sm bg-white border border-dashed border-slate-200 rounded-2xl">
                                    No groups created yet. Click <strong>Add Group</strong> to create the first group for this company.
                                </div>
                            )}

                            {groups.map(grp => (
                                <div key={grp.id} className="flex items-center justify-between p-4 rounded-xl bg-white border border-slate-100 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <span className="text-sm font-bold text-slate-800">{grp.groupName}</span>
                                            <code className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 font-mono font-bold text-indigo-700 text-xs">
                                                {grp.groupId}
                                            </code>
                                        </div>
                                        <div className="text-xs text-slate-500 mt-1">
                                            {spocs.filter(s => s.groupId === grp.id).length} personnel assigned
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Personnel & SPOCs Tab */}
                {tab === 'spocs' && (
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <div>
                                <h3 className="text-base font-bold text-slate-900">Company Personnel (SPOC & Staff)</h3>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Every person must be associated with an assigned group.
                                </p>
                            </div>
                            {isAdmin && !showAddSpoc && editingSpocId === null && groups.length > 0 && (
                                <button
                                    onClick={() => { setShowAddSpoc(true); setSpocError(''); }}
                                    className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)]"
                                >
                                    <FontAwesomeIcon icon={faPlus} className="text-xs" />
                                    Add Person
                                </button>
                            )}
                        </div>

                        {groups.length === 0 && (
                            <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-start gap-3">
                                <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center text-amber-700 font-bold text-xs flex-shrink-0 mt-0.5">
                                    <FontAwesomeIcon icon={faFolderPlus} />
                                </div>
                                <div>
                                    <p className="text-sm font-bold text-amber-900">Group Creation Required First</p>
                                    <p className="text-xs text-amber-700 mt-0.5">
                                        Please go to the <strong>Company Groups</strong> tab and create a group first. Every SPOC and personnel must be associated with an assigned group.
                                    </p>
                                </div>
                            </div>
                        )}

                        {spocError && <div className="px-4 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{spocError}</div>}

                        {temporaryCredential && (
                            <div className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-xs">
                                <div className="flex items-start justify-between gap-4">
                                    <div>
                                        <div className="text-sm font-bold text-amber-900">
                                            Temporary password visible for {Math.floor(revealSeconds / 60)}:{String(revealSeconds % 60).padStart(2, '0')}
                                        </div>
                                        <div className="mt-1 text-xs text-amber-800">
                                            {temporaryCredential.emailSent
                                                ? `Mail was sent to ${temporaryCredential.email}. Copy this password if the email is delayed.`
                                                : `Mail could not be delivered to ${temporaryCredential.email}. Copy and share this password directly.`}
                                        </div>
                                        {temporaryCredential.mailError && (
                                            <div className="mt-1 text-[0.72rem] text-amber-700">Mail error: {temporaryCredential.mailError}</div>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setTemporaryCredential(null)}
                                        className="text-xs font-semibold text-amber-700 hover:text-amber-900 cursor-pointer"
                                    >
                                        Hide
                                    </button>
                                </div>
                                <div className="mt-3 flex items-center gap-2 flex-wrap">
                                    <code className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900 select-all">
                                        {temporaryCredential.password}
                                    </code>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            navigator.clipboard.writeText(temporaryCredential.password);
                                        }}
                                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-200 transition-colors cursor-pointer"
                                    >
                                        <FontAwesomeIcon icon={faCopy} className="text-xs" />
                                        Copy Password
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Add form */}
                        {showAddSpoc && (
                            <div className="mb-4">
                                <SpocForm
                                    spoc={newSpoc}
                                    groups={groups}
                                    onChange={(k, v) => setNewSpoc(s => ({ ...s, [k]: v }))}
                                    onSave={handleAddSpoc}
                                    onCancel={() => { setShowAddSpoc(false); setNewSpoc(emptySpoc); setSpocError(''); }}
                                    saving={spocSaving}
                                />
                            </div>
                        )}

                        {(() => {
                            const activeSpocs = validSpocs.filter(s => !s.isDeactivated);
                            const deactivatedSpocs = validSpocs.filter(s => {
                                if (!s.isDeactivated) return false;
                                const deactivatedDate = s.deactivatedAt ? new Date(s.deactivatedAt) : new Date();
                                const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
                                const daysRemaining = 30 - daysElapsed;
                                return daysRemaining > 0;
                            });

                            return (
                                <>
                                    {activeSpocs.length === 0 && !showAddSpoc ? (
                                        <div className="bg-white border border-slate-100 rounded-2xl p-12 text-center shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                                            <div className="w-10 h-10 rounded-xl bg-violet-50 flex items-center justify-center mx-auto mb-3 text-violet-300">
                                                <FontAwesomeIcon icon={faUserTie} className="text-xl" />
                                            </div>
                                            <p className="text-sm font-semibold text-slate-500 mb-1">No active group-assigned personnel</p>
                                            <p className="text-xs text-slate-400">Add personnel and assign them to a company group.</p>
                                        </div>
                                    ) : (
                                        <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-x-auto">
                                            <table className="w-full text-xs align-middle">
                                                <thead>
                                                    <tr className="border-b border-slate-100 bg-slate-50/50">
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Status</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Name</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Assigned Group</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Role</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Email</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Phone</th>
                                                        <th className="text-left py-3 px-3 font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Designation</th>
                                                        {isAdmin && <th className="py-3 px-3 text-right font-bold text-slate-400 uppercase tracking-wider text-[0.68rem]">Actions</th>}
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-50">
                                                    {activeSpocs.map(spoc => {
                                                        const spocGroup = spoc.group || groups.find(g => g.id === spoc.groupId);
                                                        const spocRoles = Array.isArray(spoc.roles)
                                                            ? spoc.roles
                                                            : (spoc.roles ? (typeof spoc.roles === 'string' && spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role || 'spoc']);
                                                        const groupActiveSpocCount = spoc.groupId ? activeSpocs.filter(s => s.groupId === spoc.groupId).length : 99;
                                                        const isOnlySpocInGroup = spoc.groupId ? groupActiveSpocCount <= 1 : false;

                                                        return editingSpocId === spoc.id ? (
                                                            <tr key={spoc.id}>
                                                                <td colSpan={isAdmin ? 8 : 7} className="px-3 py-3">
                                                                    <SpocForm
                                                                        spoc={editingSpoc}
                                                                        groups={groups}
                                                                        onChange={(k, v) => setEditingSpoc(s => ({ ...s, [k]: v }))}
                                                                        onSave={handleUpdateSpoc}
                                                                        onCancel={() => { setEditingSpocId(null); setSpocError(''); }}
                                                                        saving={spocSaving}
                                                                        isEdit={true}
                                                                    />
                                                                </td>
                                                            </tr>
                                                        ) : (
                                                            <tr key={spoc.id} className="hover:bg-slate-50/50 transition-colors">
                                                                <td className="py-2.5 px-3 whitespace-nowrap">
                                                                    {spoc.mustChangePassword === false ? (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.62rem] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                            ● Active
                                                                        </span>
                                                                    ) : (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.62rem] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                                                            ● Pending Setup
                                                                        </span>
                                                                    )}
                                                                </td>
                                                                <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">{spoc.name}</td>
                                                                <td className="py-2.5 px-3">
                                                                    {spocGroup ? (
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap">
                                                                            <FontAwesomeIcon icon={faUsersViewfinder} className="text-[0.6rem]" />
                                                                            {spocGroup.groupName} ({spocGroup.groupId})
                                                                        </span>
                                                                    ) : (
                                                                        <span className="text-slate-400 text-xs italic">—</span>
                                                                    )}
                                                                </td>
                                                                <td className="py-2.5 px-3">
                                                                    <div className="flex items-center gap-1 flex-wrap">
                                                                        {spocRoles.map(r => (
                                                                            <span key={r} className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[0.62rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 uppercase whitespace-nowrap">
                                                                                {COMPANY_USER_ROLES.find(opt => opt.value === r)?.label || r}
                                                                            </span>
                                                                        ))}
                                                                    </div>
                                                                </td>
                                                                <td className="py-2.5 px-3 text-slate-600 truncate max-w-[180px]">{spoc.email}</td>
                                                                <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">{spoc.phone || spoc.alternatePhone || '—'}</td>
                                                                <td className="py-2.5 px-3 text-slate-500 truncate max-w-[120px]">{spoc.designation || '—'}</td>
                                                                {isAdmin && (
                                                                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                                        <div className="flex items-center gap-1 justify-end">
                                                                            {spoc.mustChangePassword !== false && (
                                                                                <button
                                                                                    onClick={() => handleResendSpocCredentials(spoc)}
                                                                                    disabled={spocSaving}
                                                                                    className="h-6 px-2 rounded-md flex items-center gap-1 text-[0.65rem] font-bold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors cursor-pointer"
                                                                                    title="Resend welcome email & credentials"
                                                                                >
                                                                                    <FontAwesomeIcon icon={faPaperPlane} className="text-[0.6rem]" />
                                                                                    Resend
                                                                                </button>
                                                                            )}
                                                                            <button
                                                                                onClick={() => handleEditSpoc(spoc)}
                                                                                className="w-6 h-6 flex items-center justify-center rounded-md text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                                                                                title="Edit"
                                                                            >
                                                                                <FontAwesomeIcon icon={faPen} className="text-[0.65rem]" />
                                                                            </button>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => handleDeactivateSpoc(spoc)}
                                                                                disabled={isOnlySpocInGroup}
                                                                                className="h-6 px-2 rounded-md flex items-center gap-1 text-[0.65rem] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                                                                title={isOnlySpocInGroup ? "Each group must have at least one active user" : "Deactivate user"}
                                                                            >
                                                                                <FontAwesomeIcon icon={faUserSlash} className="text-[0.6rem]" />
                                                                                <span>Deactivate</span>
                                                                            </button>
                                                                        </div>
                                                                    </td>
                                                                )}
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}

                                    {/* ── Deactivated Personnel List (30-Day Window) ── */}
                                    {deactivatedSpocs.length > 0 && (
                                        <div className="mt-8 pt-6 border-t border-slate-200 space-y-3">
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                                                        <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" />
                                                        Deactivated Personnel ({deactivatedSpocs.length})
                                                    </h4>
                                                    <p className="text-xs text-slate-500 mt-0.5">
                                                        Deactivated users can be reactivated within 30 days. After 30 days from deactivation, data is automatically moved to permanent archival storage.
                                                    </p>
                                                </div>
                                            </div>

                                            <div className="bg-amber-50/40 border border-amber-200/80 rounded-2xl overflow-x-auto shadow-xs">
                                                <table className="w-full text-xs align-middle">
                                                    <thead>
                                                        <tr className="border-b border-amber-200/70 bg-amber-100/50 text-amber-900">
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Status</th>
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Name</th>
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Assigned Group</th>
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Email</th>
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Deactivated Date</th>
                                                            <th className="text-left py-2.5 px-3 font-bold uppercase tracking-wider text-[0.68rem]">Archival Countdown</th>
                                                            {isAdmin && <th className="py-2.5 px-3 text-right font-bold uppercase tracking-wider text-[0.68rem]">Actions</th>}
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-amber-100/60 bg-white">
                                                        {deactivatedSpocs.map(spoc => {
                                                            const spocGroup = spoc.group || groups.find(g => g.id === spoc.groupId);
                                                            const deactivatedDate = spoc.deactivatedAt ? new Date(spoc.deactivatedAt) : new Date();
                                                            const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
                                                            const daysRemaining = Math.max(0, 30 - daysElapsed);

                                                            return (
                                                                <tr key={spoc.id} className="hover:bg-amber-50/30 transition-colors">
                                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.62rem] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                                                            ● Deactivated
                                                                        </span>
                                                                    </td>
                                                                    <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">{spoc.name}</td>
                                                                    <td className="py-2.5 px-3">
                                                                        {spocGroup ? (
                                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                                                                                {spocGroup.groupName} ({spocGroup.groupId})
                                                                            </span>
                                                                        ) : '—'}
                                                                    </td>
                                                                    <td className="py-2.5 px-3 text-slate-600 truncate max-w-[180px]">{spoc.email}</td>
                                                                    <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">{formatISTDate(deactivatedDate)}</td>
                                                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                                                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                                                            ⏳ {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'} remaining before archival
                                                                        </span>
                                                                    </td>
                                                                    {isAdmin && (
                                                                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => handleActivateSpoc(spoc)}
                                                                                className="h-7 px-3.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 transition-all cursor-pointer shadow-xs"
                                                                                title="Reactivate user"
                                                                            >
                                                                                <FontAwesomeIcon icon={faRotateLeft} className="text-[0.7rem]" />
                                                                                Reactivate
                                                                            </button>
                                                                        </td>
                                                                    )}
                                                                </tr>
                                                            );
                                                        })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>
                                    )}
                                </>
                            );
                        })()}
                    </div>
                )}

                {/* Documents Tab */}
                {tab === 'documents' && (
                    <div>
                        {isAdmin && (
                            <div className="flex justify-end mb-4">
                                <button
                                    onClick={() => setShowDocModal(true)}
                                    className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5"
                                >
                                    <FontAwesomeIcon icon={faPlus} className="text-xs" />
                                    Upload Document
                                </button>
                            </div>
                        )}
                        {!company.documents?.length ? (
                            <div className="bg-white border border-slate-100 rounded-2xl p-12 text-center shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                                <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center mx-auto mb-3 text-slate-300">
                                    <FontAwesomeIcon icon={faFileLines} className="text-xl" />
                                </div>
                                <p className="text-sm text-slate-400">No documents uploaded yet</p>
                            </div>
                        ) : (
                            <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-x-auto">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-slate-100">
                                            <th className="text-left py-3 px-5 text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider">Type</th>
                                            <th className="text-left py-3 px-5 text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider">Name</th>
                                            <th className="text-left py-3 px-5 text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider">Status</th>
                                            <th className="text-left py-3 px-5 text-[0.7rem] font-bold text-slate-400 uppercase tracking-wider">Expiry</th>
                                            {isAdmin && <th className="w-16 text-right px-5" />}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-50">
                                        {company.documents.map(doc => (
                                            <tr key={doc.id} className="hover:bg-slate-50/50 transition-colors">
                                                <td className="py-3 px-5 font-semibold text-slate-800">{DOC_LABELS[doc.type] || doc.type}</td>
                                                <td className="py-3 px-5 text-slate-600">
                                                    <a href={doc.fileUrl} target="_blank" rel="noreferrer" className="text-indigo-600 hover:text-indigo-500 font-medium">
                                                        {doc.name || 'View file'}
                                                    </a>
                                                </td>
                                                <td className="py-3 px-5">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[0.68rem] font-bold border capitalize ${docStatusCls[doc.status] || 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                                                        {doc.status}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-5 text-slate-500">{formatISTDate(doc.expiryDate)}</td>
                                                {isAdmin && (
                                                    <td className="py-3 px-5 text-right">
                                                        <button onClick={() => handleDeleteDoc(doc.id)} className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors">
                                                            <FontAwesomeIcon icon={faTrash} className="text-xs" />
                                                        </button>
                                                    </td>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </AdminLayout>
    );
}
