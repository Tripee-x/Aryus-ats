import { useEffect, useState } from 'react';
import { CompanyLayout } from '../../components/company/CompanySidebar';
import apiClient, { createCompanySpoc, updateCompanySpoc, resendCompanySpocCredentials } from '../../api/apiClient';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faUserTie, faPlus, faPen, faPaperPlane, faXmark, faCheck, faEnvelope } from '@fortawesome/free-solid-svg-icons';
import { UserPlus } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';

const inputClass = 'w-full h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.75rem] font-semibold text-slate-600 mb-1';

const COMPANY_USER_ROLES = [
    { value: 'company_admin', label: 'Company Admin' },
    { value: 'company_hr', label: 'Company HR' },
    { value: 'spoc', label: 'SPOC' },
];

const emptySpoc = { name: '', email: '', phone: '', alternatePhone: '', designation: '', role: 'spoc', roles: ['spoc'] };

function SpocInlineForm({ value, onChange, onSave, onCancel, saving, isEdit }) {
    const selectedRoles = Array.isArray(value.roles)
        ? value.roles
        : (value.roles ? (typeof value.roles === 'string' && value.roles.startsWith('[') ? JSON.parse(value.roles) : [value.roles]) : [value.role || 'spoc']);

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
        <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block">
                    <span className={labelClass}>Name <span className="text-red-500">*</span></span>
                    <input className={inputClass} value={value.name} onChange={e => onChange('name', e.target.value)} placeholder="e.g. Rahul Sharma" />
                </label>
                <label className="block">
                    <span className={labelClass}>Email <span className="text-red-500">*</span></span>
                    <input className={inputClass} type="email" value={value.email} onChange={e => onChange('email', e.target.value)} placeholder="rahul@company.com" />
                </label>
            </div>
            <label className="block">
                <span className={labelClass}>Designation</span>
                <input className={inputClass} value={value.designation} onChange={e => onChange('designation', e.target.value)} placeholder="e.g. HR Manager" />
            </label>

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
                                    className="sr-only"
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
                <label className="pt-1 block">
                    <span className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg w-full select-none">
                        <input
                            type="checkbox"
                            checked={Boolean(value.resetPassword)}
                            onChange={e => onChange('resetPassword', e.target.checked)}
                            className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500 border-amber-300"
                        />
                        <span>Reset Password & Require First-Time Change (Generates new password)</span>
                    </span>
                </label>
            )}

            <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={onCancel} className="h-8 px-4 rounded-lg bg-white border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50 transition-colors">
                    <FontAwesomeIcon icon={faXmark} className="mr-1" /> Cancel
                </button>
                <button type="button" onClick={onSave} disabled={saving}
                    className="h-8 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors disabled:opacity-60">
                    <FontAwesomeIcon icon={faCheck} className="mr-1" />{saving ? 'Saving…' : 'Save Staff'}
                </button>
            </div>
        </div>
    );
}

export default function CompanyStaffPage() {
    const [spocs, setSpocs]               = useState([]);
    const [companyInfo, setCompanyInfo]   = useState(null);
    const [loading, setLoading]           = useState(true);
    const [error, setError]               = useState('');
    const [loadError, setLoadError]       = useState('');
    const [copyNote, setCopyNote]         = useState('');

    // Admin controls for company_admin / hr_admin / super_admin
    const [showAddSpoc, setShowAddSpoc]   = useState(false);
    const [newSpoc, setNewSpoc]           = useState(emptySpoc);
    const [editingSpocId, setEditingSpocId] = useState(null);
    const [editingSpoc, setEditingSpoc]   = useState(emptySpoc);
    const [spocSaving, setSpocSaving]     = useState(false);
    const [spocTempPasswordInfo, setSpocTempPasswordInfo] = useState(null);

    const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
    const isCompanyAdmin = ['company_admin', 'hr_admin', 'super_admin'].includes(currentUser.role);

    useEffect(() => {
        const user = JSON.parse(localStorage.getItem('user') || '{}');
        setCompanyInfo({
            id: user.companyId,
            name: user.companyName || 'Company',
            groupId: user.groupId,
            groupName: user.groupName,
            groupIdCode: user.groupIdCode
        });

        if (user.companyId) {
            apiClient.get(`/companies/${user.companyId}/spocs`, {
                params: user.groupId ? { groupId: user.groupId } : {}
            })
                .then(res => setSpocs(res.data || []))
                .catch(err => setLoadError(err.response?.data?.error || 'Company staff could not be loaded. Please refresh the page to try again.'))
                .finally(() => setLoading(false));
        } else {
            setLoading(false);
        }
    }, []);

    const copyPassword = async () => {
        try {
            await navigator.clipboard.writeText(spocTempPasswordInfo.password);
            setCopyNote('Copied');
        } catch {
            setCopyNote('Could not copy. Please select the password instead.');
        }
        setTimeout(() => setCopyNote(''), 4000);
    };

    const handleAddSpoc = async () => {
        if (!newSpoc.name.trim() || !newSpoc.email.trim()) { setError('Name and email are required'); return; }
        if (!companyInfo?.groupId) { setError('Assigned Group is required. Your user account must belong to a group to add staff members.'); return; }
        setSpocSaving(true); setError('');
        try {
            const res = await createCompanySpoc(companyInfo.id, {
                ...newSpoc,
                groupId: companyInfo.groupId
            });
            setSpocs(s => [...s, res.data]);
            if (res.data?.temporaryPassword) {
                setSpocTempPasswordInfo({
                    name: res.data.name || newSpoc.name,
                    email: res.data.email || newSpoc.email,
                    password: res.data.temporaryPassword
                });
            }
            setNewSpoc(emptySpoc);
            setShowAddSpoc(false);
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to add staff member');
        } finally { setSpocSaving(false); }
    };

    const handleEditSpoc = (spoc) => {
        const spocRoles = Array.isArray(spoc.roles)
            ? spoc.roles
            : (spoc.roles ? (typeof spoc.roles === 'string' && spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role || 'spoc']);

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
        setError('');
    };

    const handleUpdateSpoc = async () => {
        if (!editingSpoc.name.trim() || !editingSpoc.email.trim()) { setError('Name and email are required'); return; }
        setSpocSaving(true); setError('');
        try {
            const res = await updateCompanySpoc(companyInfo.id, editingSpocId, editingSpoc);
            setSpocs(s => s.map(sp => sp.id === editingSpocId ? res.data : sp));
            if (res.data?.temporaryPassword) {
                setSpocTempPasswordInfo({
                    name: res.data.name || editingSpoc.name,
                    email: res.data.email || editingSpoc.email,
                    password: res.data.temporaryPassword
                });
            }
            setEditingSpocId(null);
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to update staff member');
        } finally { setSpocSaving(false); }
    };

    const handleResendSpocCredentials = async (spoc) => {
        setSpocSaving(true); setError('');
        try {
            const res = await resendCompanySpocCredentials(companyInfo.id, spoc.id);
            if (res.data?.temporaryPassword) {
                setSpocTempPasswordInfo({
                    name: spoc.name,
                    email: spoc.email,
                    password: res.data.temporaryPassword
                });
            }
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to resend email credentials');
        } finally { setSpocSaving(false); }
    };

    return (
        <CompanyLayout>
            <div className="max-w-5xl mx-auto space-y-6 pb-12">
                {/* Header */}
                <PageHeader
                    icon={UserPlus}
                    eyebrow="Company Directory"
                    title={`${companyInfo?.name || 'Company'} Staff Directory`}
                    subtitle={`Registered staff authorized to manage jobs and placements for ${companyInfo?.name || 'the company'}.`}
                    actions={
                        isCompanyAdmin && !showAddSpoc && editingSpocId === null && (
                            <button
                                onClick={() => { setShowAddSpoc(true); setError(''); }}
                                className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5"
                            >
                                <FontAwesomeIcon icon={faPlus} className="text-xs" />
                                Add Staff Member
                            </button>
                        )
                    }
                />

                {error && (
                    <div role="alert" className="p-4 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                        {error}
                    </div>
                )}

                {/* Password Banner for company_admin */}
                {spocTempPasswordInfo && isCompanyAdmin && (
                    <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-medium space-y-1.5 shadow-sm">
                        <div className="flex items-center justify-between">
                            <span className="font-bold text-emerald-800 text-sm">Account Created / Credentials Resent!</span>
                            <button type="button" aria-label="Dismiss" onClick={() => setSpocTempPasswordInfo(null)} className="text-emerald-700 hover:text-emerald-950 font-bold px-1 text-sm">✕</button>
                        </div>
                        <p className="text-xs"><strong>User:</strong> {spocTempPasswordInfo.name} ({spocTempPasswordInfo.email})</p>
                        <div className="flex items-center gap-2 pt-1 flex-wrap">
                            <span className="text-xs"><strong>Temporary Password:</strong></span>
                            <code className="px-2.5 py-1 rounded bg-emerald-100 border border-emerald-300 font-mono font-bold text-emerald-900 text-sm select-all">
                                {spocTempPasswordInfo.password}
                            </code>
                            <button
                                type="button"
                                onClick={copyPassword}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-colors"
                            >
                                Copy Password
                            </button>
                            {copyNote && <span role="status" className="text-xs">{copyNote}</span>}
                        </div>
                    </div>
                )}

                {/* Add Inline Form */}
                {showAddSpoc && isCompanyAdmin && (
                    <div className="mb-4">
                        <SpocInlineForm
                            value={newSpoc}
                            onChange={(k, v) => setNewSpoc(s => ({ ...s, [k]: v }))}
                            onSave={handleAddSpoc}
                            onCancel={() => { setShowAddSpoc(false); setNewSpoc(emptySpoc); setError(''); }}
                            saving={spocSaving}
                        />
                    </div>
                )}

                {loading ? (
                    <div className="flex items-center justify-center h-48 text-slate-400 text-sm font-medium">
                        Loading staff directory…
                    </div>
                ) : loadError ? (
                    <LoadError message={loadError} />
                ) : (
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                        <div className="p-5 border-b border-slate-100 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold text-sm">
                                    <FontAwesomeIcon icon={faUserTie} />
                                </div>
                                <span className="font-bold text-slate-900 text-sm">Company Staff List</span>
                            </div>
                            <span className="text-xs font-bold text-slate-400">Total Staff: {spocs.length}</span>
                        </div>

                        {/* ── Table Layout ── */}
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead>
                                    <tr className="border-b border-slate-100 text-slate-400 uppercase tracking-wider font-bold bg-slate-50/50">
                                        <th className="py-3 px-5">Name & Roles</th>
                                        <th className="py-3 px-5">Email</th>
                                        <th className="py-3 px-5">Designation</th>
                                        {isCompanyAdmin && <th className="py-3 px-5 text-right">Actions</th>}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {spocs.length === 0 ? (
                                        <tr>
                                            <td colSpan={isCompanyAdmin ? 4 : 3} className="p-8 text-center text-slate-400 text-sm">
                                                No staff members found.
                                            </td>
                                        </tr>
                                    ) : (
                                        spocs.map(spoc => {
                                            const spocRoles = Array.isArray(spoc.roles)
                                                ? spoc.roles
                                                : (spoc.roles ? (typeof spoc.roles === 'string' && spoc.roles.startsWith('[') ? JSON.parse(spoc.roles) : [spoc.roles]) : [spoc.role || 'spoc']);

                                            return editingSpocId === spoc.id && isCompanyAdmin ? (
                                                <tr key={spoc.id}>
                                                    <td colSpan={isCompanyAdmin ? 4 : 3} className="p-4">
                                                        <SpocInlineForm
                                                            value={editingSpoc}
                                                            onChange={(k, v) => setEditingSpoc(s => ({ ...s, [k]: v }))}
                                                            onSave={handleUpdateSpoc}
                                                            onCancel={() => { setEditingSpocId(null); setError(''); }}
                                                            saving={spocSaving}
                                                            isEdit={true}
                                                        />
                                                    </td>
                                                </tr>
                                            ) : (
                                                <tr key={spoc.id} className="hover:bg-slate-50/60 transition-colors">
                                                    {/* 1. Name & Roles */}
                                                    <td className="py-3.5 px-5 font-bold text-slate-900">
                                                        <div className="flex items-center gap-2.5">
                                                            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 font-bold flex items-center justify-center text-xs shrink-0">
                                                                {spoc.name?.[0]?.toUpperCase() || 'S'}
                                                            </div>
                                                            <div>
                                                                <div className="font-bold text-slate-900">{spoc.name}</div>
                                                                <div className="flex items-center gap-1 flex-wrap mt-0.5">
                                                                    {spocRoles.map(r => (
                                                                        <span key={r} className="inline-flex items-center px-1.5 py-0.2 rounded text-[0.62rem] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100 uppercase">
                                                                            {COMPANY_USER_ROLES.find(opt => opt.value === r)?.label || r}
                                                                        </span>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        </div>
                                                    </td>

                                                    {/* 2. Email */}
                                                    <td className="py-3.5 px-5 text-slate-600 font-medium">
                                                        <div className="flex items-center gap-1.5">
                                                            <FontAwesomeIcon icon={faEnvelope} className="text-slate-300 text-xs" />
                                                            <span>{spoc.email}</span>
                                                        </div>
                                                    </td>

                                                    {/* 3. Designation */}
                                                    <td className="py-3.5 px-5 text-slate-600">
                                                        {spoc.designation || '—'}
                                                    </td>

                                                    {/* 5. Actions */}
                                                    {isCompanyAdmin && (
                                                        <td className="py-3.5 px-5 text-right">
                                                            <div className="flex items-center justify-end gap-1.5">
                                                                <button
                                                                    onClick={() => handleResendSpocCredentials(spoc)}
                                                                    disabled={spocSaving}
                                                                    className="h-7 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-bold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors"
                                                                    title="Create a new temporary password for this person"
                                                                >
                                                                    <FontAwesomeIcon icon={faPaperPlane} className="text-[0.68rem]" />
                                                                    Resend
                                                                </button>
                                                                <button
                                                                    onClick={() => handleEditSpoc(spoc)}
                                                                    className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                                                                    title="Edit"
                                                                    aria-label={`Edit ${spoc.name}`}
                                                                >
                                                                    <FontAwesomeIcon icon={faPen} className="text-xs" />
                                                                </button>
                                                            </div>
                                                        </td>
                                                    )}
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </div>
        </CompanyLayout>
    );
}
