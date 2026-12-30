import { createContext, useContext } from 'react';

export const PermissionContext = createContext({
    permissions: {},
    isAdmin: false,
    loading: true,
    hasPermission: () => true,
    isModuleHidden: () => false,
    refreshPermissions: () => {},
});

export const usePermissions = () => useContext(PermissionContext);
