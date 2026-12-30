import React, { useState, useEffect } from 'react';
import LoadError from '../../components/common/LoadError';
import apiClient from '../../api/apiClient';
import AdminSidebar from '../../components/ats/AdminSidebar';
import { PageHeader } from '../../components/common/PageHeader';
import { useToast } from '../../hooks/useToast';
import { usePermissions } from '../../hooks/usePermissions';
import {
    ShieldCheck, Eye, Edit3, Slash, Plus, Save, Trash2,
    Search, Check, AlertCircle, Info, Lock
} from 'lucide-react';

export default function RolesPermissionsPage() {
    const toastContext = useToast();
    const showToast = (msg, variant = 'info') => {
        if (toastContext?.toast) toastContext.toast(msg, variant);
        else if (toastContext?.addToast) toastContext.addToast(msg, variant);
    };
    const { refreshPermissions } = usePermissions();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [roles, setRoles] = useState([]);
    const [modules, setModules] = useState([]);
    const [selectedRoleId, setSelectedRoleId] = useState(null);
    const [rolePermissions, setRolePermissions] = useState({});
    const [searchTerm, setSearchTerm] = useState('');
    const [loadError, setLoadError] = useState('');
    const [isDirty, setIsDirty] = useState(false);

    // Modal state for adding a custom role
    const [showNewRoleModal, setShowNewRoleModal] = useState(false);
    const [newRoleName, setNewRoleName] = useState('');
    const [newRoleDescription, setNewRoleDescription] = useState('');

    const fetchRolesData = async (targetRoleId = null) => {
        try {
            setLoading(true);
            const res = await apiClient.get('/roles');
            setLoadError('');
            if (res.data) {
                const fetchedModules = res.data.modules || [];
                const fetchedRoles = res.data.roles || [];
                setModules(fetchedModules);
                setRoles(fetchedRoles);

                if (fetchedRoles.length > 0) {
                    let roleToSelect = null;
                    if (targetRoleId) {
                        roleToSelect = fetchedRoles.find(r => r.id === targetRoleId);
                    }
                    if (!roleToSelect && selectedRoleId) {
                        roleToSelect = fetchedRoles.find(r => r.id === selectedRoleId);
                    }
                    if (!roleToSelect) {
                        roleToSelect = fetchedRoles.find(r => r.key === 'recruitment_manager') || fetchedRoles[0];
                    }

                    if (roleToSelect) {
                        setSelectedRoleId(roleToSelect.id);
                        setRolePermissions(roleToSelect.permissions || {});
                    }
                } else {
                    setSelectedRoleId(null);
                    setRolePermissions({});
                }
                setIsDirty(false);
            }
        } catch (err) {
            console.error('Failed to load roles and permissions:', err);
            setLoadError(err.response?.data?.error || 'The roles could not be loaded.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchRolesData();
    }, []);

    const selectedRole = roles.find(r => r.id === selectedRoleId);

    const handleSelectRole = (role) => {
        if (isDirty) {
            if (!window.confirm('You have unsaved permission changes. Switch role without saving?')) {
                return;
            }
        }
        setSelectedRoleId(role.id);
        setRolePermissions(role.permissions || {});
        setIsDirty(false);
    };

    const handlePermissionChange = (moduleKey, accessLevel) => {
        if (selectedRole?.key === 'super_admin' || selectedRole?.key === 'hr_admin') {
            showToast('Super Admin and HR Admin roles cannot have restricted permissions.', 'info');
            return;
        }

        setRolePermissions(prev => ({
            ...prev,
            [moduleKey]: accessLevel
        }));
        setIsDirty(true);
    };

    const handleBulkSetPermissions = (accessLevel) => {
        if (selectedRole?.key === 'super_admin' || selectedRole?.key === 'hr_admin') return;

        const updated = {};
        modules.forEach(m => {
            updated[m.key] = accessLevel;
        });
        setRolePermissions(updated);
        setIsDirty(true);
    };

    const handleSavePermissions = async () => {
        if (!selectedRoleId) return;
        try {
            setSaving(true);
            await apiClient.put(`/roles/${selectedRoleId}/permissions`, {
                permissions: rolePermissions
            });
            showToast(`Permissions updated for '${selectedRole?.name}'`, 'success');
            setIsDirty(false);

            // Update local role list state immediately
            setRoles(prev => prev.map(r => r.id === selectedRoleId ? { ...r, permissions: { ...rolePermissions } } : r));

            // Refresh global session permissions immediately
            if (refreshPermissions) {
                await refreshPermissions();
            }
        } catch (err) {
            console.error('Failed to save permissions:', err);
            showToast(err.response?.data?.error || 'Failed to save role permissions', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleCreateCustomRole = async (e) => {
        e.preventDefault();
        if (!newRoleName.trim()) return;

        try {
            setSaving(true);
            const res = await apiClient.post('/roles', {
                name: newRoleName.trim(),
                description: newRoleDescription.trim(),
            });

            showToast(`Custom role '${newRoleName}' created successfully!`, 'success');
            setShowNewRoleModal(false);
            setNewRoleName('');
            setNewRoleDescription('');

            const newRoleId = res.data?.role?.id;
            await fetchRolesData(newRoleId);
            if (refreshPermissions) {
                await refreshPermissions();
            }
        } catch (err) {
            console.error('Error creating custom role:', err);
            showToast(err.response?.data?.error || 'Failed to create role', 'error');
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteRole = async (roleId, roleName) => {
        if (!window.confirm(`Are you sure you want to delete custom role '${roleName}'?`)) return;

        try {
            await apiClient.delete(`/roles/${roleId}`);
            showToast(`Role '${roleName}' deleted successfully`, 'success');

            const remaining = roles.filter(r => r.id !== roleId);
            const fallbackRole = remaining.find(r => r.key === 'recruitment_manager') || remaining[0];

            await fetchRolesData(fallbackRole?.id);
            if (refreshPermissions) {
                await refreshPermissions();
            }
        } catch (err) {
            console.error('Failed to delete role:', err);
            showToast(err.response?.data?.error || 'Failed to delete role', 'error');
        }
    };

    const filteredModules = modules.filter(m =>
        m.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        m.key.toLowerCase().includes(searchTerm.toLowerCase())
    );

    const isAdminRole = selectedRole?.key === 'super_admin' || selectedRole?.key === 'hr_admin';

    return (
        <div className="min-h-screen bg-slate-50 flex">
            <AdminSidebar />

            <div className="flex-1 ml-[220px] pt-16 p-8 max-w-7xl">
                {/* Standard Page Header */}
                <PageHeader
                    icon={ShieldCheck}
                    eyebrow="Access & Security"
                    title="Role & Module Permissions"
                    subtitle="Configure customizable access permissions (None, View, Edit) per module for each role"
                    actions={
                        <div className="flex items-center gap-3 flex-wrap">
                            <button
                                onClick={() => setShowNewRoleModal(true)}
                                className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-all shadow-xs hover:border-slate-300"
                            >
                                <Plus size={15} />
                                <span>Add Custom Role</span>
                            </button>

                            <button
                                onClick={handleSavePermissions}
                                disabled={saving || isAdminRole || !isDirty}
                                className={`flex items-center gap-2 px-5 py-2 text-xs font-bold rounded-xl transition-all shadow-xs ${
                                    isDirty && !isAdminRole
                                        ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-indigo-200 shadow-md hover:-translate-y-0.5'
                                        : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                                }`}
                            >
                                <Save size={15} />
                                <span>{saving ? 'Saving...' : 'Save Permissions'}</span>
                            </button>
                        </div>
                    }
                />

                {loadError ? <LoadError message={loadError} onRetry={() => fetchRolesData()} /> : loading ? (
                    <div className="bg-white rounded-2xl p-12 text-center border border-slate-100 shadow-sm">
                        <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                        <p className="text-sm font-medium text-slate-500">Loading module permissions matrix...</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">

                        {/* Left: Roles Selector Sidebar */}
                        <div className="lg:col-span-4 space-y-3">
                            <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm">
                                <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider px-2 mb-3">
                                    Select Staff Role
                                </h3>

                                <div className="space-y-1.5">
                                    {roles.map(role => {
                                        const isSelected = role.id === selectedRoleId;
                                        const isSys = role.isSystem;

                                        return (
                                            <div
                                                key={role.id}
                                                onClick={() => handleSelectRole(role)}
                                                className={`w-full flex items-center justify-between p-3 rounded-xl cursor-pointer text-left transition-all ${
                                                    isSelected
                                                        ? 'bg-indigo-50/90 border-2 border-indigo-500 shadow-sm'
                                                        : 'bg-slate-50/60 hover:bg-slate-100/80 border border-transparent text-slate-700'
                                                }`}
                                            >
                                                <div className="min-w-0 pr-2">
                                                    <div className="flex items-center gap-2">
                                                        <span className={`text-sm font-bold truncate ${isSelected ? 'text-indigo-900' : 'text-slate-800'}`}>
                                                            {role.name}
                                                        </span>
                                                        {isSys && (
                                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-200 text-slate-600 shrink-0">
                                                                System
                                                            </span>
                                                        )}
                                                    </div>
                                                    <p className="text-xs text-slate-400 truncate mt-0.5">
                                                        {role.description || role.key}
                                                    </p>
                                                </div>

                                                {!isSys && (
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleDeleteRole(role.id, role.name);
                                                        }}
                                                        title="Delete custom role"
                                                        className="text-slate-400 hover:text-rose-600 p-1.5 hover:bg-rose-50 rounded-lg transition-colors"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        {/* Right: Permission Matrix Table */}
                        <div className="lg:col-span-8 space-y-4">
                            {/* Role Banner */}
                            <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                                <div>
                                    <div className="flex items-center gap-2">
                                        <h2 className="text-lg font-black text-slate-900">
                                            {selectedRole?.name}
                                        </h2>
                                        {isAdminRole && (
                                            <span className="flex items-center gap-1 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                                                <Lock size={12} />
                                                Unrestricted Full Access
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                        {selectedRole?.description || `Configure module level view/edit rights for ${selectedRole?.name}`}
                                    </p>
                                </div>

                                {!isAdminRole && (
                                    <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl text-xs font-medium">
                                        <span className="text-slate-500 px-2 text-[11px] font-bold">Set All:</span>
                                        <button
                                            onClick={() => handleBulkSetPermissions('none')}
                                            className="px-2.5 py-1 rounded-lg text-rose-600 hover:bg-white transition-all font-semibold"
                                        >
                                            None
                                        </button>
                                        <button
                                            onClick={() => handleBulkSetPermissions('view')}
                                            className="px-2.5 py-1 rounded-lg text-amber-600 hover:bg-white transition-all font-semibold"
                                        >
                                            View
                                        </button>
                                        <button
                                            onClick={() => handleBulkSetPermissions('edit')}
                                            className="px-2.5 py-1 rounded-lg text-emerald-600 hover:bg-white transition-all font-semibold"
                                        >
                                            Edit
                                        </button>
                                    </div>
                                )}
                            </div>

                            {/* Search bar */}
                            <div className="relative">
                                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                                <input
                                    type="text"
                                    placeholder="Search modules..."
                                    value={searchTerm}
                                    onChange={(e) => setSearchTerm(e.target.value)}
                                    className="w-full pl-10 pr-4 py-2.5 text-xs font-medium bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 shadow-sm"
                                />
                            </div>

                            {/* Matrix list */}
                            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden divide-y divide-slate-100">
                                {filteredModules.map(mod => {
                                    const currentAccess = isAdminRole ? 'edit' : (rolePermissions[mod.key] || 'none');

                                    return (
                                        <div
                                            key={mod.key}
                                            className="p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 hover:bg-slate-50/50 transition-colors"
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2">
                                                    <h4 className="text-sm font-bold text-slate-800">
                                                        {mod.name}
                                                    </h4>
                                                    <span className="text-[10px] font-mono font-medium text-slate-400 bg-slate-100 px-2 py-0.5 rounded">
                                                        {mod.key}
                                                    </span>
                                                </div>
                                                {mod.description && (
                                                    <p className="text-xs text-slate-400 mt-1 leading-normal">
                                                        {mod.description}
                                                    </p>
                                                )}
                                            </div>

                                            {/* Access Level Selector */}
                                            <div className="flex items-center gap-1.5 shrink-0 bg-slate-100/80 p-1 rounded-xl">
                                                {/* None Option */}
                                                <button
                                                    type="button"
                                                    disabled={isAdminRole}
                                                    onClick={() => handlePermissionChange(mod.key, 'none')}
                                                    className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                                        currentAccess === 'none'
                                                            ? 'bg-rose-500 text-white shadow-sm'
                                                            : 'text-slate-500 hover:text-slate-800'
                                                    }`}
                                                >
                                                    <Slash size={13} />
                                                    <span>None</span>
                                                </button>

                                                {/* View Option */}
                                                <button
                                                    type="button"
                                                    disabled={isAdminRole}
                                                    onClick={() => handlePermissionChange(mod.key, 'view')}
                                                    className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                                        currentAccess === 'view'
                                                            ? 'bg-amber-500 text-white shadow-sm'
                                                            : 'text-slate-500 hover:text-slate-800'
                                                    }`}
                                                >
                                                    <Eye size={13} />
                                                    <span>View</span>
                                                </button>

                                                {/* Edit Option */}
                                                <button
                                                    type="button"
                                                    disabled={isAdminRole}
                                                    onClick={() => handlePermissionChange(mod.key, 'edit')}
                                                    className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                                        currentAccess === 'edit'
                                                            ? 'bg-emerald-600 text-white shadow-sm'
                                                            : 'text-slate-500 hover:text-slate-800'
                                                    }`}
                                                >
                                                    <Edit3 size={13} />
                                                    <span>Edit</span>
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                )}

                {/* Create Custom Role Modal */}
                {showNewRoleModal && (
                    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-100 animate-in fade-in zoom-in duration-150">
                            <h3 className="text-lg font-black text-slate-900 mb-1">Create Custom Staff Role</h3>
                            <p className="text-xs text-slate-500 mb-4">
                                Add a new custom role to assign custom module permissions to specific staff members.
                            </p>

                            <form onSubmit={handleCreateCustomRole} className="space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">
                                        Role Name <span className="text-rose-500">*</span>
                                    </label>
                                    <input aria-label="Role Name"
                                        type="text"
                                        required
                                        placeholder="e.g. Senior Talent Partner"
                                        value={newRoleName}
                                        onChange={(e) => setNewRoleName(e.target.value)}
                                        className="w-full px-3.5 py-2.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1">
                                        Description
                                    </label>
                                    <textarea aria-label="Description"
                                        rows={3}
                                        placeholder="Optional description of role responsibilities..."
                                        value={newRoleDescription}
                                        onChange={(e) => setNewRoleDescription(e.target.value)}
                                        className="w-full px-3.5 py-2.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-none"
                                    />
                                </div>

                                <div className="flex items-center justify-end gap-2 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowNewRoleModal(false)}
                                        className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-all shadow-sm"
                                    >
                                        Create Role
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
