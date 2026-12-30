import React, { useState, useEffect, useCallback } from 'react';
import apiClient from '../api/apiClient';
import useDemoConfig from '../hooks/useDemoConfig';
import { PermissionContext } from '../hooks/usePermissions';
import { readStoredUser } from '../utils/storedUser';

const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];

export const PermissionProvider = ({ children }) => {
    const [permissions, setPermissions] = useState({});
    const [isAdmin, setIsAdmin] = useState(false);
    const [loading, setLoading] = useState(true);
    const { hiddenModules } = useDemoConfig();

    // Modules whose data source does not exist in the public demo, for every role.
    const isModuleHidden = useCallback((moduleKey) => hiddenModules.includes(moduleKey), [hiddenModules]);

    const fetchPermissions = useCallback(async () => {
        const token = localStorage.getItem('token');
        const user = readStoredUser();

        if (!token || !user.role) {
            setPermissions({});
            setIsAdmin(false);
            setLoading(false);
            return;
        }

        // Candidates and Company SPOC / Company Portal staff are completely isolated from internal staff RBAC
        if (user.role === 'candidate' || COMPANY_ROLES.includes(user.role)) {
            setIsAdmin(false);
            setLoading(false);
            return;
        }

        // Super Admin / HR Admin automatically bypasses permission checks
        if (['super_admin', 'hr_admin'].includes(user.role)) {
            setIsAdmin(true);
            setLoading(false);
            return;
        }

        try {
            setLoading(true);
            const response = await apiClient.get('/roles/my-permissions');
            if (response.data && response.data.permissions) {
                setPermissions(response.data.permissions);
                setIsAdmin(!!response.data.isAdmin);
            }
        } catch (err) {
            console.error('Failed to load user module permissions:', err);
            // Safe fallback so UI doesn't break on network glitch
            setPermissions({
                dashboard: 'view',
                jobs: 'view',
                applicants: 'view',
                my_reviews: 'view',
                interviews: 'view',
                companies: 'view',
                follow_ups: 'view',
                client_tracker: 'view',
                work_orders: 'view',
                bulk_upload: 'view',
                client_pool: 'view',
                opportunity_pool: 'view',
            });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchPermissions();

        const handleAuthChange = () => {
            fetchPermissions();
        };

        window.addEventListener('auth-change', handleAuthChange);
        window.addEventListener('storage', handleAuthChange);

        return () => {
            window.removeEventListener('auth-change', handleAuthChange);
            window.removeEventListener('storage', handleAuthChange);
        };
    }, [fetchPermissions]);

    /**
     * Check if current user has required permission level for a module
     * @param {string} moduleKey - e.g. 'jobs', 'applicants', 'companies'
     * @param {string} level - 'view' or 'edit'
     */
    const hasPermission = useCallback(
        (moduleKey, level = 'view') => {
            if (isModuleHidden(moduleKey)) return false;

            const user = readStoredUser();

            // Candidate users and Company Portal staff always return true for their authorized pages
            if (user.role === 'candidate' || COMPANY_ROLES.includes(user.role)) {
                return true;
            }

            if (isAdmin || ['super_admin', 'hr_admin'].includes(user.role)) {
                return true;
            }

            // Return true while loading to prevent premature redirect loops
            if (loading) {
                return true;
            }

            const currentLevel = permissions[moduleKey] || 'none';

            if (currentLevel === 'none') {
                return false;
            }

            if (level === 'view') {
                return currentLevel === 'view' || currentLevel === 'edit';
            }

            if (level === 'edit') {
                return currentLevel === 'edit';
            }

            return false;
        },
        [isAdmin, isModuleHidden, loading, permissions]
    );

    return (
        <PermissionContext.Provider
            value={{
                permissions,
                isAdmin,
                loading,
                hasPermission,
                isModuleHidden,
                refreshPermissions: fetchPermissions,
            }}
        >
            {children}
        </PermissionContext.Provider>
    );
};
