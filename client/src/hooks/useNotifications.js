import { createContext, useContext } from 'react';

export const NotificationContext = createContext(null);

export function useNotifications() {
    const ctx = useContext(NotificationContext);
    if (!ctx) {
        return {
            unreadTotal: 0,
            candidateUnreadMap: {},
            recentNotifications: [],
            loading: false,
            permissionState: 'unsupported',
            requestNotificationPermission: async () => 'denied',
            testDesktopAlert: () => {},
            markAsRead: () => {},
            markAllAsRead: () => {},
            refreshNotifications: () => {}
        };
    }
    return ctx;
}
