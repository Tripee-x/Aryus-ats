import { useEffect, useState, useMemo } from 'react';
import { AdminLayout } from './AdminDashboardPage';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { usePermissions } from '../../hooks/usePermissions';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faUsers, faPlus, faMagnifyingGlass, faPen, faXmark, faCopy,
    faBuilding, faPhone, faUserSlash, faRotateLeft, faGlobe,
    faShieldHalved, faTriangleExclamation, faCheckSquare, faSquare, faEye
} from '@fortawesome/free-solid-svg-icons';
import { UserPlus } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import JobActionModal from '../../components/JobActionModal';

const DEFAULT_STAFF_ROLES = [
    { value: 'super_admin',         label: 'Super Admin' },
    { value: 'hr_admin',            label: 'Admin' },
    { value: 'recruitment_manager', label: 'Recruitment Manager' },
    { value: 'recruiter',           label: 'Recruiter' },
    { value: 'employee',            label: 'Employee' },
    { value: 'bdm',                 label: 'BDM' },
    { value: 'hiring_manager',      label: 'Hiring Manager' },
    { value: 'company_onboarder',   label: 'Company Onboarding Manager' }
];

const EMPTY_FORM = { name: '', email: '', phone: '', companyIds: [], role: 'employee' };

const inputClass  = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass  = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

const ROLE_COLORS = [
    'bg-violet-50 text-violet-700', 'bg-blue-50 text-blue-700',
    'bg-emerald-50 text-emerald-700', 'bg-indigo-50 text-indigo-700',
    'bg-slate-100 text-slate-600', 'bg-amber-50 text-amber-700',
    'bg-cyan-50 text-cyan-700', 'bg-pink-50 text-pink-700',
    'bg-purple-50 text-purple-700', 'bg-teal-50 text-teal-700'
];

export default function StaffManagementPage() {
    const { hasPermission, isAdmin } = usePermissions();
    const canEditStaff = isAdmin || hasPermission('staff_management', 'edit');

    const [staff, setStaff]           = useState([]);
    const [roles, setRoles]           = useState(DEFAULT_STAFF_ROLES);
    const [companies, setCompanies]   = useState([]);
    const [loading, setLoading]       = useState(true);
    const [drawerMode, setDrawerMode] = useState(null);
    const [selectedStaff, setSelectedStaff] = useState(null);
    const [form, setForm]             = useState(EMPTY_FORM);
    const [statusMsg, setStatusMsg]   = useState('');
    const [error, setError]           = useState('');
    const [saving, setSaving]         = useState(false);
    const [filters, setFilters]       = useState({ search: '', role: '', companyId: '' });
    const [pendingSave, setPendingSave] = useState(false);
    const [resendingId, setResendingId] = useState('');
    const [temporaryCredential, setTemporaryCredential] = useState(null);
    const [revealSeconds, setRevealSeconds] = useState(0);

    // Deactivation Modal State
    const [deactivateModal, setDeactivateModal] = useState({ open: false, staff: null, loading: false });

    const formatRole = (roleKey) => {
        const found = roles.find(r => r.value === roleKey);
        if (found) return found.label;
        return (roleKey || '').split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    };

    const fetchRoles = async () => {
        try {
            const res = await apiClient.get('/roles');
            if (res.data && Array.isArray(res.data.roles) && res.data.roles.length > 0) {
                const companyPortalRoles = ['spoc', 'company_hr', 'company_admin', 'candidate'];
                const dynamicRoles = res.data.roles
                    .filter(r => !companyPortalRoles.includes(r.key))
                    .map(r => ({
                        value: r.key,
                        label: r.name,
                        isSystem: r.isSystem,
                        description: r.description
                    }));
                const merged = [...dynamicRoles];
                for (const def of DEFAULT_STAFF_ROLES) {
                    if (!merged.some(m => m.value === def.value)) {
                        merged.push(def);
                    }
                }
                setRoles(merged);
            }
        } catch (err) {
            console.error('Failed to load dynamic roles in staff page:', err);
        }
    };

    const fetchCompanies = async () => {
        try {
            const res = await apiClient.get('/companies');
            setCompanies(res.data || []);
        } catch (err) {
            console.error('Failed to load companies:', err);
        }
    };

    const [loadError, setLoadError] = useState('');
    const fetchStaff = async () => {
        try {
            setLoading(true);
            setError('');
            const res = await apiClient.get('/admin/staff');
            setLoadError('');
            // Keep all internal staff roles (filter out client-portal SPOC roles if any)
            const companyPortalRoles = ['spoc', 'company_hr', 'company_admin', 'candidate'];
            const allStaff = (res.data || []).filter(s => !companyPortalRoles.includes(s.role));
            setStaff(allStaff);
        } catch (err) {
            setLoadError(err.response?.data?.error || 'The staff list could not be loaded.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchStaff();
        fetchCompanies();
        fetchRoles();
    }, []);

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

    const openCreate = () => {
        fetchRoles();
        setDrawerMode('create');
        setSelectedStaff(null);
        setForm(EMPTY_FORM);
        setStatusMsg('');
        setError('');
    };

    const openEdit = (s) => {
        fetchRoles();
        setDrawerMode('edit');
        setSelectedStaff(s);
        const existingCompanyIds = Array.isArray(s.companyIds) && s.companyIds.length > 0
            ? s.companyIds
            : (s.companyId ? [s.companyId] : []);

        setForm({
            name: s.name || '',
            email: s.email || '',
            phone: s.phone || '',
            companyIds: existingCompanyIds,
            role: s.role || 'employee'
        });
        setStatusMsg('');
        setError('');
    };

    const closeDrawer = () => {
        setDrawerMode(null);
        setSelectedStaff(null);
        setForm(EMPTY_FORM);
        setStatusMsg('');
        setError('');
        setPendingSave(false);
    };

    const showTemporaryCredential = (payload) => {
        if (!payload?.temporaryPassword) return;
        setTemporaryCredential({
            name: payload.name,
            email: payload.email,
            password: payload.temporaryPassword,
            expiresAt: payload.passwordRevealExpiresAt,
            emailSent: payload.emailSent,
            mailError: payload.mailError
        });
    };

    const copyTemporaryPassword = async () => {
        if (!temporaryCredential?.password) return;
        try {
            await navigator.clipboard.writeText(temporaryCredential.password);
            setStatusMsg('Temporary password copied to clipboard.');
        } catch {
            setError('Could not copy password. Select and copy it manually.');
        }
    };

    const requestSave = () => {
        setError('');
        if (!form.name.trim() || !form.email.trim()) {
            setError('Name and Email are required.');
            return;
        }
        setPendingSave(true);
    };

    const confirmSave = async () => {
        try {
            setSaving(true);
            setStatusMsg('');
            setError('');
            let res = null;
            if (drawerMode === 'create') res = await apiClient.post('/admin/staff', form);
            else if (drawerMode === 'edit' && selectedStaff?.id) res = await apiClient.put(`/admin/staff/${selectedStaff.id}`, form);
            await fetchStaff();
            closeDrawer();
            showTemporaryCredential(res?.data);
            setStatusMsg(drawerMode === 'create' ? 'Staff member created successfully.' : 'Staff member updated successfully.');
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to save staff member');
        } finally {
            setSaving(false);
            setPendingSave(false);
        }
    };

    const resendWelcomeEmail = async (staffMember) => {
        try {
            setResendingId(staffMember.id);
            setStatusMsg('');
            setError('');
            const res = await apiClient.post(`/admin/staff/${staffMember.id}/resend-welcome`);
            await fetchStaff();
            showTemporaryCredential(res.data);
            setStatusMsg(res.data.emailSent
                ? `Welcome email resent to ${staffMember.email}.`
                : `Temporary password reset for ${staffMember.email}, but email sending failed.`);
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to resend welcome email');
        } finally {
            setResendingId('');
        }
    };

    // ── Deactivate Staff Handler ──
    const handleConfirmDeactivate = async () => {
        if (!deactivateModal.staff) return;
        setDeactivateModal(m => ({ ...m, loading: true }));
        try {
            const res = await apiClient.patch(`/admin/staff/${deactivateModal.staff.id}/deactivate`);
            await fetchStaff();
            setStatusMsg(res.data.message || 'Staff member deactivated successfully.');
            setDeactivateModal({ open: false, staff: null, loading: false });
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to deactivate staff member.');
            setDeactivateModal(m => ({ ...m, loading: false }));
        }
    };

    // ── Reactivate Staff Handler ──
    const handleReactivateStaff = async (staffMember) => {
        try {
            const res = await apiClient.patch(`/admin/staff/${staffMember.id}/activate`);
            await fetchStaff();
            setStatusMsg(res.data.message || 'Staff member reactivated successfully.');
        } catch (err) {
            setError(err.response?.data?.error || 'Failed to reactivate staff member.');
        }
    };

    // Split into Active and Deactivated
    const activeStaff = useMemo(() => staff.filter(s => !s.isDeactivated), [staff]);
    const deactivatedStaff = useMemo(() => staff.filter(s => s.isDeactivated), [staff]);

    const filteredActiveStaff = useMemo(() => {
        return activeStaff.filter(s => {
            const matchesRole = !filters.role || s.role === filters.role;

            let matchesCompany = true;
            if (filters.companyId) {
                if (filters.companyId === '__global__') {
                    const hasCompanies = (Array.isArray(s.companyIds) && s.companyIds.length > 0) || Boolean(s.companyId);
                    matchesCompany = !hasCompanies;
                } else {
                    const sCompanyIds = Array.isArray(s.companyIds) && s.companyIds.length > 0
                        ? s.companyIds
                        : (s.companyId ? [s.companyId] : []);
                    matchesCompany = sCompanyIds.includes(filters.companyId);
                }
            }

            const q = filters.search.trim().toLowerCase();
            const haystack = `${s.name || ''} ${s.email || ''} ${s.phone || ''} ${s.companyName || ''}`.toLowerCase();
            return matchesRole && matchesCompany && (!q || haystack.includes(q));
        });
    }, [activeStaff, filters]);

    const summary = useMemo(() => {
        return roles.map((r, i) => ({
            ...r,
            count: activeStaff.filter(s => s.role === r.value).length,
            colorCls: ROLE_COLORS[i % ROLE_COLORS.length],
        }));
    }, [roles, activeStaff]);

    // Helper to render allocated companies badges
    const renderCompanyBadges = (s) => {
        const allocated = s.allocatedCompanies && s.allocatedCompanies.length > 0
            ? s.allocatedCompanies
            : (s.company ? [s.company] : []);

        if (allocated.length > 0) {
            return (
                <div className="flex flex-wrap gap-1 items-center max-w-[280px]">
                    {allocated.map(c => (
                        <span key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[0.68rem] font-bold bg-indigo-50 border border-indigo-200 text-indigo-700">
                            <FontAwesomeIcon icon={faBuilding} className="text-[0.6rem] text-indigo-500" />
                            {c.name}
                        </span>
                    ))}
                </div>
            );
        }

        if (s.companyName) {
            const names = s.companyName.split(',').map(n => n.trim()).filter(Boolean);
            return (
                <div className="flex flex-wrap gap-1 items-center max-w-[280px]">
                    {names.map((name, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[0.68rem] font-bold bg-indigo-50 border border-indigo-200 text-indigo-700">
                            <FontAwesomeIcon icon={faBuilding} className="text-[0.6rem] text-indigo-500" />
                            {name}
                        </span>
                    ))}
                </div>
            );
        }

        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200/80">
                <FontAwesomeIcon icon={faGlobe} className="text-[0.65rem] text-slate-400" />
                Ats Global
            </span>
        );
    };

    return (
        <AdminLayout>
            {/* Header */}
            <PageHeader
                icon={UserPlus}
                eyebrow="Access Control"
                title="Staff Management"
                subtitle="Manage accounts, allocate multi-company access scopes, configure mobile contacts, and oversee lifecycle"
                actions={canEditStaff ? (
                    <button
                        onClick={openCreate}
                        className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 cursor-pointer"
                    >
                        <FontAwesomeIcon icon={faPlus} />
                        Add Staff
                    </button>
                ) : (
                    <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                        <FontAwesomeIcon icon={faShieldHalved} className="text-indigo-500 text-xs" />
                        <span>View Only</span>
                    </div>
                )}
            />

            {statusMsg && !drawerMode && (
                <div className="mb-5 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm font-medium flex items-center justify-between">
                    <span>{statusMsg}</span>
                    <button onClick={() => setStatusMsg('')} className="text-emerald-500 hover:text-emerald-700 cursor-pointer">
                        <FontAwesomeIcon icon={faXmark} />
                    </button>
                </div>
            )}
            {error && !drawerMode && (
                <div className="mb-5 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium flex items-center justify-between">
                    <span>{error}</span>
                    <button onClick={() => setError('')} className="text-red-500 hover:text-red-700 cursor-pointer">
                        <FontAwesomeIcon icon={faXmark} />
                    </button>
                </div>
            )}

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
                    <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-white p-2">
                        <code className="flex-1 select-all px-2 text-sm font-bold text-slate-900 font-mono">{temporaryCredential.password}</code>
                        <button
                            type="button"
                            onClick={copyTemporaryPassword}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-700 cursor-pointer"
                        >
                            <FontAwesomeIcon icon={faCopy} className="text-[10px]" />
                            Copy
                        </button>
                    </div>
                </div>
            )}

            {/* Role summary cards */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-3 mb-5">
                {summary.map(item => (
                    <div key={item.value} className="bg-white border border-slate-100 rounded-2xl p-3.5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="text-xl font-bold text-slate-800">{item.count}</div>
                        <div className={`mt-1.5 text-[0.68rem] font-bold px-2 py-0.5 rounded-md inline-block ${item.colorCls}`}>{item.label}</div>
                    </div>
                ))}
            </div>

            {/* Filters */}
            <div className="flex gap-3 mb-4 flex-wrap items-center">
                {/* Search */}
                <div className="relative">
                    <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
                    <input
                        className="h-9 pl-9 pr-4 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 placeholder:text-slate-400 w-64"
                        placeholder="Search by name, email, phone, company..."
                        value={filters.search}
                        onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
                    />
                </div>

                {/* Role Filter */}
                <select
                    className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold outline-none focus:ring-2 focus:ring-indigo-400 cursor-pointer"
                    aria-label="Role" value={filters.role}
                    onChange={e => setFilters(f => ({ ...f, role: e.target.value }))}
                >
                    <option value="">All Roles ({roles.length})</option>
                    {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>

                {/* Company Filter */}
                <select
                    className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold outline-none focus:ring-2 focus:ring-indigo-400 cursor-pointer"
                    aria-label="Company scope" value={filters.companyId}
                    onChange={e => setFilters(f => ({ ...f, companyId: e.target.value }))}
                >
                    <option value="">All Scopes (Global & Companies)</option>
                    <option value="__global__">🌐 Ats Global (All Companies)</option>
                    {companies.map(c => (
                        <option key={c.id} value={c.id}>
                            🏢 {c.name} {c.portalAccessCode ? `(${c.portalAccessCode})` : ''}
                        </option>
                    ))}
                </select>
            </div>

            {/* Active Staff Table */}
            {loadError ? <LoadError message={loadError} onRetry={fetchStaff} /> : loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading staff...</div>
            ) : (
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-center justify-between px-6 py-4 border-b border-slate-50">
                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600 text-sm">
                                <FontAwesomeIcon icon={faUsers} />
                            </div>
                            <div className="text-sm font-bold text-slate-800">
                                Active Staff Members
                                <span className="ml-2 text-xs font-semibold text-slate-400 bg-slate-100 px-2.5 py-0.5 rounded-full">{filteredActiveStaff.length}</span>
                            </div>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-50 bg-slate-50/50">
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3 pl-6">Name</th>
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3">Allocated Companies</th>
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3">Email</th>
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3">Mobile</th>
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3">Role</th>
                                    <th className="text-left text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 py-3">Created</th>
                                    <th className="text-right text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider px-5 pr-6 py-3">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {filteredActiveStaff.length === 0 ? (
                                    <tr><td colSpan={7} className="text-center text-slate-400 py-16 text-sm">No active staff members match criteria.</td></tr>
                                ) : filteredActiveStaff.map(s => (
                                    <tr key={s.id} className="hover:bg-slate-50/50 transition-colors">
                                        <td className="px-5 pl-6 py-3.5 whitespace-nowrap">
                                            <span className="font-bold text-slate-900">{s.name || '—'}</span>
                                            {s.mustChangePassword && (
                                                <span className="ml-2 text-[0.62rem] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200 align-middle">Pending Setup</span>
                                            )}
                                        </td>
                                        <td className="px-5 py-3.5">
                                            {renderCompanyBadges(s)}
                                        </td>
                                        <td className="px-5 py-3.5 text-slate-600">{s.email}</td>
                                        <td className="px-5 py-3.5 text-slate-700 font-medium whitespace-nowrap">
                                            {s.phone ? (
                                                <span className="inline-flex items-center gap-1.5 text-xs text-slate-700 font-mono">
                                                    <FontAwesomeIcon icon={faPhone} className="text-[0.62rem] text-slate-400" />
                                                    {s.phone}
                                                </span>
                                            ) : (
                                                <span className="text-slate-400 text-xs">—</span>
                                            )}
                                        </td>
                                        <td className="px-5 py-3.5 whitespace-nowrap">
                                            {(() => {
                                                const rIdx = roles.findIndex(r => r.value === s.role);
                                                const colorCls = ROLE_COLORS[(rIdx >= 0 ? rIdx : 0) % ROLE_COLORS.length] || 'bg-slate-100 text-slate-600';
                                                return (
                                                    <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${colorCls}`}>
                                                        {formatRole(s.role)}
                                                    </span>
                                                );
                                            })()}
                                        </td>
                                        <td className="px-5 py-3.5 text-xs text-slate-400 whitespace-nowrap">{formatISTDate(s.createdAt)}</td>
                                        <td className="px-5 pr-6 py-3.5 text-right whitespace-nowrap">
                                            <div className="flex items-center justify-end gap-1.5">
                                                {canEditStaff ? (
                                                    <>
                                                        <button
                                                            onClick={() => openEdit(s)}
                                                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer"
                                                            title="Edit staff details"
                                                        >
                                                            <FontAwesomeIcon icon={faPen} className="text-[10px]" />
                                                            Edit
                                                        </button>
                                                        <button
                                                            onClick={() => resendWelcomeEmail(s)}
                                                            disabled={resendingId === s.id}
                                                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-60 cursor-pointer"
                                                            title="Reset password and resend credentials email"
                                                        >
                                                            <FontAwesomeIcon icon={faRotateLeft} className="text-[10px]" />
                                                            {resendingId === s.id ? 'Resetting...' : 'Reset Password'}
                                                        </button>
                                                        <button
                                                            onClick={() => setDeactivateModal({ open: true, staff: s, loading: false })}
                                                            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200/80 px-2.5 py-1.5 text-xs font-bold text-rose-700 transition-colors cursor-pointer"
                                                            title="Deactivate staff member (30-day grace period)"
                                                        >
                                                            <FontAwesomeIcon icon={faUserSlash} className="text-[10px]" />
                                                            Deactivate
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button
                                                        onClick={() => openEdit(s)}
                                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                                                        title="View staff member details"
                                                    >
                                                        <FontAwesomeIcon icon={faEye} className="text-[10px]" />
                                                        View
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ── Deactivated Staff Members Section (30-Day Window) ── */}
            {deactivatedStaff.length > 0 && (
                <div className="mt-10 pt-6 border-t border-slate-200 space-y-3">
                    <div className="flex items-center justify-between">
                        <div>
                            <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                                <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" />
                                Deactivated Staff Members ({deactivatedStaff.length})
                            </h4>
                            <p className="text-xs text-slate-500 mt-0.5">
                                Deactivated staff accounts can be reactivated within 30 days. After 30 days, accounts are automatically migrated to permanent archival storage.
                            </p>
                        </div>
                    </div>

                    <div className="bg-amber-50/40 border border-amber-200/80 rounded-2xl overflow-x-auto shadow-xs">
                        <table className="w-full text-xs align-middle">
                            <thead>
                                <tr className="border-b border-amber-200/70 bg-amber-100/50 text-amber-900">
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Status</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Name</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Allocated Scope</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Email & Phone</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Role</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Deactivated Date</th>
                                    <th className="text-left py-2.5 px-4 font-bold uppercase tracking-wider text-[0.68rem]">Archival Countdown</th>
                                    <th className="py-2.5 px-4 text-right font-bold uppercase tracking-wider text-[0.68rem]">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-amber-100/60 bg-white">
                                {deactivatedStaff.map(s => {
                                    const deactivatedDate = s.deactivatedAt ? new Date(s.deactivatedAt) : new Date();
                                    const daysElapsed = Math.floor((Date.now() - deactivatedDate.getTime()) / (1000 * 60 * 60 * 24));
                                    const daysRemaining = Math.max(0, 30 - daysElapsed);

                                    return (
                                        <tr key={s.id} className="hover:bg-amber-50/30 transition-colors">
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[0.62rem] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                                    ● Deactivated
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-4 font-bold text-slate-800 whitespace-nowrap">{s.name}</td>
                                            <td className="py-2.5 px-4">
                                                {renderCompanyBadges(s)}
                                            </td>
                                            <td className="py-2.5 px-4 text-slate-600">
                                                <div>{s.email}</div>
                                                {s.phone && <div className="text-[0.65rem] text-slate-400 font-mono">{s.phone}</div>}
                                            </td>
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                <span className="text-[0.68rem] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                                                    {formatRole(s.role)}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatISTDate(deactivatedDate)}</td>
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                                    ⏳ {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'} left before archival
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                                {canEditStaff ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReactivateStaff(s)}
                                                        className="h-7 px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 transition-all cursor-pointer shadow-xs"
                                                        title="Reactivate staff account"
                                                    >
                                                        <FontAwesomeIcon icon={faRotateLeft} className="text-[0.7rem]" />
                                                        Reactivate
                                                    </button>
                                                ) : (
                                                    <span className="text-slate-400 text-xs italic">View Only</span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Slide-in Drawer for Add / Edit / View Staff */}
            {drawerMode && (
                <>
                    <div className="fixed inset-0 bg-black/40 z-40 backdrop-blur-sm" onClick={closeDrawer} />
                    <div className="fixed right-0 top-0 bottom-0 z-50 w-[440px] bg-white shadow-[-8px_0_40px_rgba(0,0,0,0.12)] flex flex-col">
                        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100">
                            <div className="flex items-center gap-2">
                                <h2 className="text-base font-bold text-slate-900">
                                    {drawerMode === 'create' ? 'Add Staff Member' : canEditStaff ? 'Edit Staff Member' : 'Staff Member Details'}
                                </h2>
                                {!canEditStaff && (
                                    <span className="px-2 py-0.5 text-[10px] font-bold rounded-md bg-slate-100 text-slate-600 uppercase border border-slate-200">
                                        View Only
                                    </span>
                                )}
                            </div>
                            <button onClick={closeDrawer} className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 transition-colors cursor-pointer">
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
                            {/* Full Name */}
                            <div>
                                <label className={labelClass}>Full Name *</label>
                                <input aria-label="Full Name"
                                    className={`${inputClass} ${!canEditStaff ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : ''}`}
                                    value={form.name}
                                    disabled={!canEditStaff}
                                    onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                                    placeholder="e.g. Alexander Pierce"
                                    autoFocus={canEditStaff}
                                />
                            </div>

                            {/* Email */}
                            <div>
                                <label className={labelClass}>Email Address *</label>
                                <input aria-label="Email Address"
                                    className={`${inputClass} ${!canEditStaff ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : ''}`}
                                    type="email"
                                    value={form.email}
                                    disabled={!canEditStaff}
                                    onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                                    placeholder="name@company.com"
                                />
                            </div>

                            {/* Mobile Number */}
                            <div>
                                <label className={labelClass}>
                                    <FontAwesomeIcon icon={faPhone} className="mr-1 text-slate-400 text-xs" />
                                    Mobile Number
                                </label>
                                <input aria-label="Mobile Number"
                                    className={`${inputClass} ${!canEditStaff ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : ''}`}
                                    type="tel"
                                    value={form.phone}
                                    disabled={!canEditStaff}
                                    onChange={e => setForm(f => ({ ...f, phone: e.target.value }))}
                                    placeholder="e.g. +91 98765 43210"
                                />
                                <span className="block text-[0.7rem] text-slate-400 mt-1">Direct phone/WhatsApp contact for recruitment notifications</span>
                            </div>

                            {/* Allocate Companies (Multi-Select) */}
                            <div className="space-y-2 pt-1">
                                <div className="flex items-center justify-between">
                                    <label className="block text-[0.8rem] font-semibold text-slate-700 flex items-center gap-1.5">
                                        <FontAwesomeIcon icon={faBuilding} className="text-indigo-500 text-xs" />
                                        Allocate Company Scope
                                    </label>
                                    {canEditStaff && companies.length > 0 && form.companyIds.length > 0 && (
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => setForm(f => ({ ...f, companyIds: f.companyIds.length === companies.length ? [] : companies.map(c => c.id) }))}
                                                className="text-[0.68rem] font-bold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded-lg transition-colors cursor-pointer border border-indigo-200/60"
                                            >
                                                {form.companyIds.length === companies.length ? 'Deselect All' : 'Select All'}
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Scope Mode Tabs: Global vs Specific Companies */}
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={!canEditStaff}
                                        onClick={() => setForm(f => ({ ...f, companyIds: [] }))}
                                        className={`p-2.5 rounded-xl border text-xs font-semibold flex flex-col items-center gap-1 text-center transition-all ${!canEditStaff ? 'cursor-not-allowed opacity-90' : 'cursor-pointer'} ${
                                            form.companyIds.length === 0
                                                ? 'bg-indigo-50/80 border-indigo-300 text-indigo-900 shadow-xs'
                                                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                        }`}
                                    >
                                        <span className="font-bold flex items-center gap-1">🌐 Ats Global</span>
                                        <span className="text-[0.65rem] text-slate-400 font-normal">All companies & jobs</span>
                                    </button>

                                    <button
                                        type="button"
                                        disabled={!canEditStaff}
                                        onClick={() => {
                                            if (form.companyIds.length === 0 && companies[0]) {
                                                setForm(f => ({ ...f, companyIds: [companies[0].id] }));
                                            }
                                        }}
                                        className={`p-2.5 rounded-xl border text-xs font-semibold flex flex-col items-center gap-1 text-center transition-all ${!canEditStaff ? 'cursor-not-allowed opacity-90' : 'cursor-pointer'} ${
                                            form.companyIds.length > 0
                                                ? 'bg-indigo-50/80 border-indigo-300 text-indigo-900 shadow-xs'
                                                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                        }`}
                                    >
                                        <span className="font-bold flex items-center gap-1">🏢 Specific Companies</span>
                                        <span className="text-[0.65rem] text-slate-500 font-bold">{form.companyIds.length} selected</span>
                                    </button>
                                </div>

                                {/* Multi-Company Interactive Checkbox List */}
                                {form.companyIds.length > 0 && (
                                    <div className="pt-2 space-y-1.5 max-h-52 overflow-y-auto p-2 bg-slate-50 rounded-xl border border-slate-200">
                                        <div className="text-[0.68rem] font-bold text-slate-500 uppercase tracking-wider mb-1 px-1">
                                            {canEditStaff ? 'Select 1 or more companies to allocate:' : 'Allocated Companies:'}
                                        </div>
                                        {companies.map(c => {
                                            const isSelected = form.companyIds.includes(c.id);
                                            if (!canEditStaff && !isSelected) return null; // In view mode, show only selected companies
                                            return (
                                                <button
                                                    key={c.id}
                                                    type="button"
                                                    disabled={!canEditStaff}
                                                    onClick={() => {
                                                        if (!canEditStaff) return;
                                                        setForm(f => ({
                                                            ...f,
                                                            companyIds: isSelected
                                                                ? f.companyIds.filter(id => id !== c.id)
                                                                : [...f.companyIds, c.id]
                                                        }));
                                                    }}
                                                    className={`w-full flex items-center justify-between p-2 rounded-lg border text-xs transition-all ${!canEditStaff ? 'cursor-default' : 'cursor-pointer'} ${
                                                        isSelected
                                                            ? 'bg-white border-indigo-300 text-indigo-950 font-bold shadow-xs'
                                                            : 'bg-white/70 border-slate-200/80 text-slate-700 hover:bg-white'
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-2">
                                                        <FontAwesomeIcon
                                                            icon={isSelected ? faCheckSquare : faSquare}
                                                            className={`text-xs ${isSelected ? 'text-indigo-600' : 'text-slate-400'}`}
                                                        />
                                                        <span>{c.name}</span>
                                                    </div>
                                                    {c.portalAccessCode && (
                                                        <span className="text-[0.62rem] font-mono px-1.5 py-0.2 rounded bg-slate-100 text-slate-500">
                                                            {c.portalAccessCode}
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            {/* Role */}
                            <div>
                                <label className={labelClass}>Staff Role *</label>
                                <select aria-label="Staff Role"
                                    className={`${inputClass} ${!canEditStaff ? 'bg-slate-50 text-slate-600 cursor-not-allowed' : 'cursor-pointer'}`}
                                    value={form.role}
                                    disabled={!canEditStaff}
                                    onChange={e => setForm(f => ({ ...f, role: e.target.value }))}
                                >
                                    {roles.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                                </select>
                            </div>

                            {drawerMode === 'create' && (
                                <div className="px-4 py-3 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-700 text-xs font-medium leading-relaxed">
                                    A secure temporary password will be auto-generated and emailed to the user with login instructions. They will be prompted to set their permanent password on first login.
                                </div>
                            )}

                            {statusMsg && (
                                <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm font-medium">{statusMsg}</div>
                            )}
                            {error && (
                                <div className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium">{error}</div>
                            )}
                        </div>

                        <div className="px-6 py-4 border-t border-slate-100 flex gap-3">
                            <button onClick={closeDrawer} className="flex-1 h-10 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors cursor-pointer">
                                {canEditStaff ? 'Cancel' : 'Close'}
                            </button>
                            {canEditStaff && (
                                <button
                                    onClick={requestSave}
                                    disabled={saving}
                                    className="flex-1 h-10 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all disabled:opacity-60 cursor-pointer shadow-xs"
                                >
                                    {saving ? 'Saving...' : drawerMode === 'create' ? 'Create Staff' : 'Save Changes'}
                                </button>
                            )}
                        </div>
                    </div>
                </>
            )}

            {/* Confirm Save Modal */}
            <JobActionModal
                open={pendingSave}
                title={drawerMode === 'create' ? 'Create Staff Account?' : 'Save Staff Changes?'}
                description={drawerMode === 'create'
                    ? 'Confirm staff account details, mobile contact, and allocated companies before creation.'
                    : 'Confirm updated details and allocated companies before saving.'}
                detail={`${form.name || 'Unnamed staff'} · ${form.email || 'No email'} · ${formatRole(form.role)}${form.phone ? ` · 📱 ${form.phone}` : ''}${form.companyIds.length > 0 ? ` · 🏢 ${form.companyIds.length} Companies Allocated` : ' · 🌐 Global Scope'}`}
                confirmLabel={drawerMode === 'create' ? 'Create Staff' : 'Save Changes'}
                pendingLabel="Saving..."
                busy={saving}
                onClose={() => !saving && setPendingSave(false)}
                onConfirm={confirmSave}
            />

            {/* Deactivate Staff Confirmation Modal */}
            {deactivateModal.open && deactivateModal.staff && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
                    <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
                        <div className="flex items-center gap-3 mb-4">
                            <div className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center text-rose-600 text-lg">
                                <FontAwesomeIcon icon={faTriangleExclamation} />
                            </div>
                            <div>
                                <h3 className="font-bold text-slate-900">Deactivate Staff Account</h3>
                                <p className="text-xs text-slate-500">30-day reactivation grace period</p>
                            </div>
                        </div>

                        <p className="text-sm text-slate-600 leading-relaxed mb-3">
                            Are you sure you want to deactivate <strong className="text-slate-900">{deactivateModal.staff.name || deactivateModal.staff.email}</strong>?
                        </p>

                        <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-800 space-y-1 mb-5">
                            <div className="font-bold flex items-center gap-1.5">
                                <FontAwesomeIcon icon={faShieldHalved} />
                                30-Day Grace Period Policy
                            </div>
                            <p>
                                Deactivated staff members cannot log in, but can be reactivated anytime within <strong>30 days</strong>. After 30 days, their records will be automatically moved to permanent archival storage.
                            </p>
                        </div>

                        <div className="flex justify-end gap-2.5">
                            <button
                                type="button"
                                onClick={() => setDeactivateModal({ open: false, staff: null, loading: false })}
                                disabled={deactivateModal.loading}
                                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmDeactivate}
                                disabled={deactivateModal.loading}
                                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 rounded-xl shadow-xs transition-all cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
                            >
                                {deactivateModal.loading ? 'Deactivating...' : 'Confirm Deactivation'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </AdminLayout>
    );
}
