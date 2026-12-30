import { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { createCompany, getCompany, updateCompany, createCompanySpoc, updateCompanySpoc, deactivateCompanySpoc, activateCompanySpoc, resendCompanySpocCredentials, createCompanyGroup } from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faBuilding, faFloppyDisk, faPlus, faPen, faUserTie, faXmark, faCheck, faFolderPlus, faUsersViewfinder, faPaperPlane, faUserSlash, faRotateLeft, faCopy } from '@fortawesome/free-solid-svg-icons';
import { Building2 } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const INDUSTRIES = [
    'Technology', 'Finance', 'Healthcare', 'Manufacturing', 'Retail',
    'Education', 'Media', 'Consulting', 'Government', 'Non-profit', 'Other'
];

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 disabled:bg-slate-50 disabled:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

const COMPANY_USER_ROLES = [
    { value: 'company_admin', label: 'Company Admin' },
    { value: 'company_hr', label: 'Company HR' },
    { value: 'spoc', label: 'SPOC' },
];

const emptySpoc = { name: '', email: '', phone: '', alternatePhone: '', designation: '', role: 'spoc', roles: ['spoc'], groupId: '' };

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
        <div className="bg-indigo-50/70 border border-indigo-100 rounded-xl p-3.5 space-y-2.5">
            <div className="grid grid-cols-2 gap-2.5">
                <div>
                    <label className={labelClass}>Name <span className="text-red-500">*</span></label>
                    <input aria-label="Name" className={inputClass} value={spoc.name} onChange={e => onChange('name', e.target.value)} placeholder="Rahul Sharma" />
                </div>
                <div>
                    <label className={labelClass}>Email <span className="text-red-500">*</span></label>
                    <input aria-label="Email" className={inputClass} type="email" value={spoc.email} onChange={e => onChange('email', e.target.value)} placeholder="rahul@company.com" />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
                <div>
                    <label className={labelClass}>Phone</label>
                    <input aria-label="Phone" className={inputClass} value={spoc.phone} onChange={e => onChange('phone', e.target.value)} placeholder="+91 9876543210" />
                </div>
                <div>
                    <label className={labelClass}>Alternate Phone</label>
                    <input aria-label="Alternate Phone" className={inputClass} value={spoc.alternatePhone} onChange={e => onChange('alternatePhone', e.target.value)} placeholder="+91 9876543211" />
                </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
                <div>
                    <label className={labelClass}>Designation</label>
                    <input aria-label="Designation" className={inputClass} value={spoc.designation} onChange={e => onChange('designation', e.target.value)} placeholder="HR Manager" />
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

            <div className="flex justify-end gap-2 pt-0.5">
                <button type="button" onClick={onCancel} className="h-8 px-3 rounded-lg bg-white border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50 transition-colors">
                    <FontAwesomeIcon icon={faXmark} className="mr-1" />Cancel
                </button>
                <button type="button" onClick={onSave} disabled={saving} className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors disabled:opacity-60">
                    <FontAwesomeIcon icon={faCheck} className="mr-1" />{saving ? 'Saving…' : 'Save'}
                </button>
            </div>
        </div>
    );
}

export default function CompanyFormPage() {
    const navigate = useNavigate();
    const { id } = useParams();
    const isEdit = Boolean(id);
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const userRoles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
    const canCreateCompany = userRoles.some(r => ['super_admin', 'company_onboarder'].includes(r));

    useEffect(() => {
        if (!isEdit && !canCreateCompany) {
            navigate('/admin/companies', { replace: true });
        }
    }, [isEdit, canCreateCompany, navigate]);

    const [form, setForm] = useState({
        name: '', industry: '', website: '', address: '', logoUrl: '',
        portalAccessCode: '', rejectionCooldownMonths: 6, status: 'active'
    });
    const [loading, setLoading]   = useState(isEdit);
    const [saving, setSaving]     = useState(false);
    const [loadError, setLoadError] = useState('');
    const [error, setError]       = useState('');

    const [groups, setGroups]             = useState([]);
    const [newGroupName, setNewGroupName] = useState('');
    const [groupSaving, setGroupSaving]   = useState(false);
    const [groupError, setGroupError]     = useState('');
    const [showAddGroup, setShowAddGroup] = useState(false);

    const [spocs, setSpocs]               = useState([]);
    const [showAddSpoc, setShowAddSpoc]   = useState(false);
    const [newSpoc, setNewSpoc]           = useState(emptySpoc);
    const [editingSpocId, setEditingSpocId] = useState(null);
    const [editingSpoc, setEditingSpoc]   = useState(emptySpoc);
    const [spocSaving, setSpocSaving]     = useState(false);
    const [spocError, setSpocError]       = useState('');
    const [savedCompanyId, setSavedCompanyId] = useState(id || null);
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

    useEffect(() => {
        if (!isEdit) return;
        getCompany(id)
            .then(r => {
                const c = r.data;
                setForm({
                    name: c.name || '',
                    industry: c.industry || '',
                    website: c.website || '',
                    address: c.address || '',
                    logoUrl: c.logoUrl || '',
                    portalAccessCode: c.portalAccessCode || '',
                    rejectionCooldownMonths: c.rejectionCooldownMonths ?? 6,
                    status: c.status || 'active'
                });
                setSpocs(c.companySpocs || []);
                setGroups(c.groups || []);
            })
            .catch(err => setLoadError(err.response?.data?.error || 'The company could not be loaded.'))
            .finally(() => setLoading(false));
    }, [id, isEdit]);

    const handleCreateGroup = async () => {
        if (!newGroupName.trim()) { setGroupError('Group name is required'); return; }
        setGroupSaving(true); setGroupError('');
        try {
            const res = await createCompanyGroup(savedCompanyId, { groupName: newGroupName.trim() });
            setGroups(g => [...g, res.data]);
            setNewGroupName('');
            setShowAddGroup(false);
        } catch (err) {
            setGroupError(err.response?.data?.error || 'Failed to create group');
        } finally { setGroupSaving(false); }
    };

    const set = (key) => (e) => {
        let val = e.target.value;
        if (key === 'portalAccessCode') {
            val = val.toLowerCase().replace(/[^a-z0-9]/g, '');
        }
        setForm(f => ({ ...f, [key]: val }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!form.name.trim()) { setError('Company name is required'); return; }
        if (!form.portalAccessCode.trim()) { setError('Company portal access code is required'); return; }
        setSaving(true); setError('');
        try {
            if (isEdit) {
                await updateCompany(id, form);
                navigate('/admin/companies');
            } else {
                const res = await createCompany(form);
                setSavedCompanyId(res.data.id);
                setShowAddGroup(true);
            }
        } catch (err) {
            setError(err.response?.data?.error || 'Save failed');
        } finally { setSaving(false); }
    };

    const handleOpenAddSpoc = () => {
        if (groups.length === 0) {
            setSpocError('Please create at least one Group first before adding Company Personnel.');
            setShowAddGroup(true);
            return;
        }
        setNewSpoc({ ...emptySpoc, groupId: groups[0]?.id || '' });
        setShowAddSpoc(true);
        setSpocError('');
    };

    const handleAddSpoc = async () => {
        if (!newSpoc.name.trim() || !newSpoc.email.trim()) { setSpocError('Name and email are required'); return; }
        if (!newSpoc.groupId) { setSpocError('Assigned Group is required. Please select a group.'); return; }
        setSpocSaving(true); setSpocError('');
        const compId = id || savedCompanyId;
        try {
            const res = await createCompanySpoc(compId, newSpoc);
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

    const handleUpdateSpoc = async () => {
        if (!editingSpoc.name.trim() || !editingSpoc.email.trim()) { setSpocError('Name and email are required'); return; }
        if (!editingSpoc.groupId) { setSpocError('Assigned Group is required. Please select a group.'); return; }
        setSpocSaving(true); setSpocError('');
        const compId = id || savedCompanyId;
        try {
            const res = await updateCompanySpoc(compId, editingSpocId, editingSpoc);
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
        const compId = id || savedCompanyId;
        try {
            await deactivateCompanySpoc(compId, spoc.id);
            const res = await getCompany(compId);
            setSpocs(res.data?.companySpocs || []);
            if (res.data?.groups) setGroups(res.data.groups);
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to deactivate user');
        }
    };

    const handleActivateSpoc = async (spoc) => {
        if (!window.confirm(`Reactivate ${spoc.name}? The user will be able to log in again.`)) return;
        setSpocError('');
        const compId = id || savedCompanyId;
        try {
            await activateCompanySpoc(compId, spoc.id);
            const res = await getCompany(compId);
            setSpocs(res.data?.companySpocs || []);
            if (res.data?.groups) setGroups(res.data.groups);
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to activate user');
        }
    };

    const handleResendSpocCredentials = async (spoc) => {
        if (!window.confirm(`Resend login credentials email to ${spoc.name}?`)) return;
        setSpocSaving(true); setSpocError('');
        const compId = id || savedCompanyId;
        try {
            const res = await resendCompanySpocCredentials(compId, spoc.id);
            setSpocs(s => s.map(sp => sp.id === spoc.id ? { ...sp, mustChangePassword: true } : sp));
            if (res.data?.temporaryPassword) {
                showTemporaryCredential(res.data);
            }
        } catch (err) {
            setSpocError(err.response?.data?.error || 'Failed to resend SPOC credentials');
        } finally { setSpocSaving(false); }
    };

    const isCompanySaved = Boolean(savedCompanyId);
    const locked = !isEdit && isCompanySaved;

    if (loadError) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;
    if (loading) return (
        <AdminLayout>
            <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                Loading workspace…
            </div>
        </AdminLayout>
    );

    return (
        <AdminLayout>
            {/* ── Header ── */}
            <PageHeader
                icon={Building2}
                eyebrow={isEdit ? 'Edit Company' : 'Onboard Company'}
                title={isEdit ? 'Update Company Profile' : 'Onboard New Company'}
                subtitle="Configure company details and points of contact side by side."
                backButton={
                    <button onClick={() => navigate('/admin/companies')} className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm">
                        <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                        Back to Companies
                    </button>
                }
            />

            {error && <div className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}
            {!isEdit && isCompanySaved && !saving && (
                <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm font-medium">
                    Company saved — add at least one SPOC to enable it for job assignments.
                </div>
            )}

            {/* ── Side-by-side grid ── */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">

                {/* ── Left: Company form ── */}
                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Core Info */}
                    <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="flex items-center gap-2 mb-4">
                            <div className="w-7 h-7 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-xs">
                                <FontAwesomeIcon icon={faBuilding} />
                            </div>
                            <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Core Information</div>
                        </div>
                        <div className="space-y-4">
                            <div>
                                <label className={labelClass}>Company Name <span className="text-red-500">*</span></label>
                                <input aria-label="Company Name" className={inputClass} value={form.name} onChange={set('name')} placeholder="e.g. Acme Corporation" required disabled={locked} />
                            </div>
                            <div>
                                <label className={labelClass}>
                                    Company Portal Access Code <span className="text-red-500">*</span>
                                </label>
                                <input aria-label="Company Portal Access Code"
                                    className={`${inputClass} font-mono lowercase`}
                                    value={form.portalAccessCode}
                                    onChange={set('portalAccessCode')}
                                    placeholder="e.g. yourcode or org123"
                                    required
                                    disabled={locked}
                                />
                                <p className="text-[0.7rem] text-slate-400 mt-1 font-medium">Only small lowercase letters and numbers allowed (e.g., acme, org123, corp).</p>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={labelClass}>Industry</label>
                                    <select aria-label="Industry" className={`${inputClass} appearance-none cursor-pointer`} value={form.industry} onChange={set('industry')} disabled={locked}>
                                        <option value="">Select industry</option>
                                        {INDUSTRIES.map(i => <option key={i} value={i}>{i}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className={labelClass}>Status</label>
                                    <select aria-label="Status" className={`${inputClass} appearance-none cursor-pointer`} value={form.status} onChange={set('status')} disabled={locked}>
                                        <option value="active">Active</option>
                                        <option value="inactive">Inactive</option>
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label className={labelClass}>
                                    Rejection Prohibition / Cooling-Off Period (Months)
                                </label>
                                <div className="flex items-center gap-3">
                                    <input
                                        type="number"
                                        min="0"
                                        max="60"
                                        className={`${inputClass} max-w-[180px] font-semibold text-indigo-700`}
                                        value={form.rejectionCooldownMonths}
                                        onChange={set('rejectionCooldownMonths')}
                                        placeholder="e.g. 3 or 6"
                                        disabled={locked}
                                    />
                                    <span className="text-xs text-slate-500 font-medium">Months cooldown from date of rejection before accepting candidate again</span>
                                </div>
                                <p className="text-[0.7rem] text-slate-400 mt-1">
                                    When candidates apply again for this company, applications within this cooldown window will be flagged as duplicates during Volume Hiring import.
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Contact & Media */}
                    <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-4">Contact & Media</div>
                        <div className="space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={labelClass}>Website</label>
                                    <input aria-label="Website" className={inputClass} value={form.website} onChange={set('website')} placeholder="https://acme.com" type="url" disabled={locked} />
                                </div>
                                <div>
                                    <label className={labelClass}>Logo URL</label>
                                    <input aria-label="Logo URL" className={inputClass} value={form.logoUrl} onChange={set('logoUrl')} placeholder="https://.../logo.png" disabled={locked} />
                                </div>
                            </div>
                            <div>
                                <label className={labelClass}>Address</label>
                                <input aria-label="Address" className={inputClass} value={form.address} onChange={set('address')} placeholder="123 Main St, City, Country" disabled={locked} />
                            </div>
                        </div>
                    </div>

                    {/* Action */}
                    {!locked && (
                        <div className="flex justify-end gap-3">
                            <button type="button" onClick={() => navigate('/admin/companies')} className="h-10 px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors">
                                Cancel
                            </button>
                            <button type="submit" disabled={saving}
                                className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60">
                                <FontAwesomeIcon icon={faFloppyDisk} className="text-xs" />
                                {saving ? 'Processing…' : isEdit ? 'Save Changes' : 'Save & Add SPOCs'}
                            </button>
                        </div>
                    )}
                </form>

                {/* ── Right Column: Groups & SPOCs ── */}
                <div className="space-y-5">
                    {/* ── Company Groups Panel ── */}
                    <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-2">
                                <div className="w-7 h-7 rounded-lg bg-emerald-50 flex items-center justify-center text-emerald-600 text-xs">
                                    <FontAwesomeIcon icon={faFolderPlus} />
                                </div>
                                <div>
                                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">Company Groups</div>
                                    <p className="text-[0.7rem] text-slate-500 font-medium">Create groups first with a unique name. Each group gets a unique Group ID (e.g. grp_acme_00001).</p>
                                </div>
                            </div>
                            {isCompanySaved && !showAddGroup && (
                                <button type="button" onClick={() => { setShowAddGroup(true); setGroupError(''); }}
                                    className="flex items-center gap-1.5 h-7 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors">
                                    <FontAwesomeIcon icon={faPlus} className="text-[0.6rem]" />Add Group
                                </button>
                            )}
                        </div>

                        {!isCompanySaved ? (
                            <div className="flex flex-col items-center justify-center py-6 text-center">
                                <p className="text-xs text-slate-400">Save the company core info first to unlock group creation.</p>
                            </div>
                        ) : (
                            <>
                                {groupError && <div className="mb-3 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-600 text-xs">{groupError}</div>}

                                {showAddGroup && (
                                    <div className="mb-3.5 p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-3">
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

                                <div className="space-y-2">
                                    {groups.length === 0 && !showAddGroup && (
                                        <div className="text-center py-4 text-slate-400 text-xs bg-slate-50 border border-dashed border-slate-200 rounded-xl">
                                            No groups created yet. Click <strong>Add Group</strong> to create your first group.
                                        </div>
                                    )}

                                    {groups.map(grp => (
                                        <div key={grp.id} className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200">
                                            <div>
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs font-bold text-slate-800">{grp.groupName}</span>
                                                    <code className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 font-mono font-bold text-indigo-700 text-[0.68rem]">
                                                        {grp.groupId}
                                                    </code>
                                                </div>
                                                <div className="text-[0.7rem] text-slate-500 mt-0.5">
                                                    {grp._count?.spocs || 0} members assigned
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>

                    {/* ── SPOC Panel ── */}
                    <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        {/* Panel header */}
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-2">
                                <div className="w-7 h-7 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600 text-xs">
                                    <FontAwesomeIcon icon={faUserTie} />
                                </div>
                                <div>
                                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider">
                                        Company Personnel (SPOC & Staff)
                                    </div>
                                    {isCompanySaved && spocs.length === 0 && (
                                        <p className="text-[0.7rem] text-amber-600 font-semibold mt-0.5">
                                            At least 1 SPOC required for job assignments
                                        </p>
                                    )}
                                </div>
                            </div>
                            {isCompanySaved && !showAddSpoc && editingSpocId === null && (
                                <button type="button" onClick={handleOpenAddSpoc}
                                    className="flex items-center gap-1.5 h-7 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors">
                                    <FontAwesomeIcon icon={faPlus} className="text-[0.6rem]" />Add Person
                                </button>
                            )}
                        </div>

                        {/* Locked overlay when company not yet saved */}
                        {!isCompanySaved && (
                            <div className="flex flex-col items-center justify-center py-12 text-center">
                                <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center text-slate-300 mb-3">
                                    <FontAwesomeIcon icon={faUserTie} className="text-xl" />
                                </div>
                                <p className="text-sm text-slate-400 font-medium">Save the company first</p>
                                <p className="text-xs text-slate-300 mt-1">SPOC management will unlock after saving.</p>
                            </div>
                        )}

                        {isCompanySaved && (
                            <>
                                {spocError && <div className="mb-3 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-600 text-xs">{spocError}</div>}

                                {temporaryCredential && (
                                    <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-xs">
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

                                {groups.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center py-8 px-4 text-center bg-amber-50/60 border border-amber-200 rounded-xl space-y-2">
                                        <div className="w-8 h-8 rounded-lg bg-amber-100 flex items-center justify-center text-amber-700 font-bold text-xs">
                                            <FontAwesomeIcon icon={faFolderPlus} />
                                        </div>
                                        <p className="text-xs font-bold text-amber-900">Group Creation Required First</p>
                                        <p className="text-[0.72rem] text-amber-700 max-w-xs">
                                            Create a Group first using the section above. Every SPOC/personnel must be associated with a group.
                                        </p>
                                    </div>
                                ) : (
                                    <>
                                        {/* Add form */}
                                        {showAddSpoc && (
                                            <div className="mb-3">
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

                                        {/* SPOC list */}
                                        <div className="space-y-2">
                                            {spocs.length === 0 && !showAddSpoc && (
                                                <div className="text-center py-8 text-slate-400 text-sm">
                                                    No personnel created yet — click <strong>Add Person</strong> to create one under a group.
                                                </div>
                                            )}

                                            {(() => {
                                             const validSpocs = spocs;
                                             const activeSpocs = validSpocs.filter(s => !s.isDeactivated);
                                             const deactivatedSpocs = validSpocs.filter(s => {
                                                 if (!s.isDeactivated) return false;
                                                 const deactivatedDate = s.deactivatedAt ? new Date(s.deactivatedAt) : new Date();
                                                 const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
                                                 const daysRemaining = 30 - daysElapsed;
                                                 return daysRemaining > 0;
                                             });

                                             return (
                                                 <div className="space-y-4">
                                                     {/* Active List */}
                                                     <div className="space-y-2">
                                                         {activeSpocs.map(spoc => {
                                                             const spocRoles = Array.isArray(spoc.roles)
                                                                 ? spoc.roles
                                                                 : (spoc.roles ? (typeof spoc.roles === 'string' && spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role || 'spoc']);
                                                             const spocGroup = spoc.group || groups.find(g => g.id === spoc.groupId);

                                                             return (
                                                                 <div key={spoc.id}>
                                                                     {editingSpocId === spoc.id ? (
                                                                         <SpocForm
                                                                             spoc={editingSpoc}
                                                                             groups={groups}
                                                                             onChange={(k, v) => setEditingSpoc(s => ({ ...s, [k]: v }))}
                                                                             onSave={handleUpdateSpoc}
                                                                             onCancel={() => { setEditingSpocId(null); setSpocError(''); }}
                                                                             saving={spocSaving}
                                                                             isEdit={true}
                                                                         />
                                                                     ) : (
                                                                         <div className="flex items-start justify-between px-3.5 py-3 rounded-xl bg-slate-50 border border-slate-100 gap-3">
                                                                             <div className="min-w-0 flex-1">
                                                                                 <div className="flex items-center gap-1.5 flex-wrap mb-1">
                                                                                     <span className="text-sm font-semibold text-slate-800 truncate">{spoc.name}</span>

                                                                                     {spocRoles.map(r => (
                                                                                         <span key={r} className="inline-flex items-center px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 uppercase">
                                                                                             {COMPANY_USER_ROLES.find(opt => opt.value === r)?.label || r}
                                                                                         </span>
                                                                                     ))}

                                                                                     {spocGroup && (
                                                                                         <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                                                                             <FontAwesomeIcon icon={faUsersViewfinder} className="text-[0.6rem]" />
                                                                                             {spocGroup.groupName} ({spocGroup.groupId})
                                                                                         </span>
                                                                                     )}

                                                                                     {spoc.mustChangePassword === false ? (
                                                                                         <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                                             ● Active
                                                                                         </span>
                                                                                     ) : (
                                                                                         <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.65rem] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                                                                             ● Pending Setup
                                                                                         </span>
                                                                                     )}
                                                                                 </div>
                                                                                 <div className="text-xs text-slate-500 truncate mt-0.5">
                                                                                     {spoc.email}{spoc.designation ? ` · ${spoc.designation}` : ''}
                                                                                 </div>
                                                                             </div>
                                                                             <div className="flex items-center gap-1.5 flex-shrink-0">
                                                                                 {spoc.mustChangePassword !== false && (
                                                                                     <button type="button"
                                                                                         onClick={() => handleResendSpocCredentials(spoc)}
                                                                                         disabled={spocSaving}
                                                                                         className="h-7 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-bold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors cursor-pointer"
                                                                                         title="Resend welcome email & password credentials">
                                                                                         <FontAwesomeIcon icon={faPaperPlane} className="text-[0.68rem]" />
                                                                                         Resend
                                                                                     </button>
                                                                                 )}
                                                                                 <button type="button"
                                                                                     onClick={() => {
                                                                                         setEditingSpocId(spoc.id);
                                                                                         setEditingSpoc({
                                                                                             name: spoc.name,
                                                                                             email: spoc.email,
                                                                                             phone: spoc.phone || '',
                                                                                             alternatePhone: spoc.alternatePhone || '',
                                                                                             designation: spoc.designation || '',
                                                                                             role: spoc.role || 'spoc',
                                                                                             roles: spocRoles,
                                                                                             groupId: spoc.groupId || ''
                                                                                         });
                                                                                         setShowAddSpoc(false);
                                                                                         setSpocError('');
                                                                                     }}
                                                                                     className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 transition-colors cursor-pointer" title="Edit">
                                                                                     <FontAwesomeIcon icon={faPen} className="text-xs" />
                                                                                 </button>
                                                                                 {(() => {
                                                                                      const groupActiveSpocCount = spoc.groupId ? activeSpocs.filter(s => s.groupId === spoc.groupId).length : 99;
                                                                                      const isOnlySpocInGroup = spoc.groupId ? groupActiveSpocCount <= 1 : false;
                                                                                     return (
                                                                                         <button type="button"
                                                                                             onClick={() => handleDeactivateSpoc(spoc)}
                                                                                             disabled={isOnlySpocInGroup}
                                                                                             className="h-7 px-2.5 rounded-lg flex items-center gap-1 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                                                                             title={isOnlySpocInGroup ? "Each group must have at least one active user" : "Deactivate user"}>
                                                                                             <FontAwesomeIcon icon={faUserSlash} className="text-xs" />
                                                                                             <span>Deactivate</span>
                                                                                         </button>
                                                                                     );
                                                                                 })()}
                                                                             </div>
                                                                         </div>
                                                                     )}
                                                                 </div>
                                                             );
                                                         })}
                                                     </div>

                                                     {/* Deactivated List */}
                                                     {deactivatedSpocs.length > 0 && (
                                                         <div className="pt-5 border-t border-slate-200 space-y-2">
                                                             <h4 className="text-xs font-bold text-amber-900 flex items-center gap-2 uppercase tracking-wider">
                                                                 <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
                                                                 Deactivated Personnel ({deactivatedSpocs.length})
                                                             </h4>
                                                             <div className="space-y-2">
                                                                 {deactivatedSpocs.map(spoc => {
                                                                     const spocGroup = spoc.group || groups.find(g => g.id === spoc.groupId);
                                                                     const deactivatedDate = spoc.deactivatedAt ? new Date(spoc.deactivatedAt) : new Date();
                                                                     const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
                                                                     const daysRemaining = Math.max(0, 30 - daysElapsed);

                                                                     return (
                                                                         <div key={spoc.id} className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-amber-50/50 border border-amber-200/80 gap-3">
                                                                             <div className="min-w-0 flex-1">
                                                                                 <div className="flex items-center gap-2 flex-wrap">
                                                                                     <span className="text-sm font-semibold text-slate-800">{spoc.name}</span>
                                                                                     <span className="text-xs text-slate-500">({spoc.email})</span>
                                                                                     {spocGroup && (
                                                                                         <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.62rem] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                                                                             {spocGroup.groupName}
                                                                                         </span>
                                                                                     )}
                                                                                 </div>
                                                                                 <div className="text-[0.72rem] text-amber-800 font-medium mt-0.5">
                                                                                     Deactivated on {formatISTDate(deactivatedDate)} · ⏳ <strong className="font-bold">{daysRemaining} days remaining</strong> before archival
                                                                                 </div>
                                                                             </div>
                                                                             <button
                                                                                 type="button"
                                                                                 onClick={() => handleActivateSpoc(spoc)}
                                                                                 className="h-7 px-3 rounded-lg flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 transition-colors cursor-pointer shadow-xs"
                                                                                 title="Reactivate user"
                                                                             >
                                                                                 <FontAwesomeIcon icon={faRotateLeft} className="text-xs" />
                                                                                 Reactivate
                                                                             </button>
                                                                         </div>
                                                                     );
                                                                 })}
                                                             </div>
                                                         </div>
                                                     )}
                                                 </div>
                                             );
                                         })()}

                                        {/* Done (new company flow) */}
                                        {!isEdit && (
                                            <div className="flex justify-end pt-4 border-t border-slate-50 mt-4">
                                                <button type="button" onClick={() => navigate('/admin/companies')}
                                                    disabled={spocs.length === 0}
                                                    title={spocs.length === 0 ? 'Add at least 1 SPOC first' : ''}
                                                    className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-40 disabled:cursor-not-allowed">
                                                    <FontAwesomeIcon icon={faCheck} className="text-xs" />
                                                    Complete Onboarding
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}
                        </>
                    )}
                    </div>
                </div>
            </div>
        </AdminLayout>
    );
}
