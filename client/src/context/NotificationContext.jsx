import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import apiClient from '../api/apiClient';
import { SOCKET_PATH, SOCKET_URL } from '../api/apiBase';
import { NotificationContext } from '../hooks/useNotifications';
import { readStoredUser } from '../utils/storedUser';

let audioCtxInstance = null;
function playNotificationChime() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioCtxInstance || audioCtxInstance.state === 'closed') {
            audioCtxInstance = new AudioCtx();
        }
        if (audioCtxInstance.state === 'suspended') {
            audioCtxInstance.resume().catch(() => {});
        }
        const now = audioCtxInstance.currentTime;

        // Tone 1: 587.33Hz (D5)
        const osc1 = audioCtxInstance.createOscillator();
        const gain1 = audioCtxInstance.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(587.33, now);
        gain1.gain.setValueAtTime(0.12, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc1.connect(gain1);
        gain1.connect(audioCtxInstance.destination);
        osc1.start(now);
        osc1.stop(now + 0.16);

        // Tone 2: 880.00Hz (A5)
        const osc2 = audioCtxInstance.createOscillator();
        const gain2 = audioCtxInstance.createGain();
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(880.00, now + 0.08);
        gain2.gain.setValueAtTime(0.15, now + 0.08);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc2.connect(gain2);
        gain2.connect(audioCtxInstance.destination);
        osc2.start(now + 0.08);
        osc2.stop(now + 0.35);
    } catch { /* sound is optional */ }
}

export function NotificationProvider({ children }) {
    const navigate = useNavigate();
    const location = useLocation();

    const [authToken, setAuthToken] = useState(() => localStorage.getItem('token'));
    const [authUser, setAuthUser] = useState(readStoredUser);

    const [unreadTotal, setUnreadTotal] = useState(0);
    const [candidateUnreadMap, setCandidateUnreadMap] = useState({});
    const [recentNotifications, setRecentNotifications] = useState([]);
    const [loading, setLoading] = useState(false);
    const [activePopup, setActivePopup] = useState(null);

    const [permissionState, setPermissionState] = useState(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            return Notification.permission;
        }
        return 'unsupported';
    });
    // Chat notifications are for staff and company users only.
    const listens = Boolean(authToken) && authUser.role !== 'candidate';
    // Read by the socket handlers, so that changing page does not reconnect the socket.
    const routeRef = useRef({ pathname: location.pathname, navigate });
    useEffect(() => { routeRef.current = { pathname: location.pathname, navigate }; }, [location.pathname, navigate]);

    // Sync auth state from localStorage reactively
    useEffect(() => {
        const syncAuth = () => {
            setAuthToken(localStorage.getItem('token'));
            setAuthUser(readStoredUser());
        };

        window.addEventListener('storage', syncAuth);
        window.addEventListener('focus', syncAuth);
        window.addEventListener('auth-change', syncAuth);
        const pollInterval = setInterval(syncAuth, 2500);

        return () => {
            window.removeEventListener('storage', syncAuth);
            window.removeEventListener('focus', syncAuth);
            window.removeEventListener('auth-change', syncAuth);
            clearInterval(pollInterval);
        };
    }, []);

    // Unlock Web Audio API on first user interaction so chime plays reliably
    useEffect(() => {
        if (!listens) return undefined;
        const unlockAudio = () => {
            if (!audioCtxInstance) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) audioCtxInstance = new AudioCtx();
            }
            if (audioCtxInstance && audioCtxInstance.state === 'suspended') {
                audioCtxInstance.resume().catch(() => {});
            }
            window.removeEventListener('click', unlockAudio);
            window.removeEventListener('keydown', unlockAudio);
        };

        window.addEventListener('click', unlockAudio);
        window.addEventListener('keydown', unlockAudio);
        return () => {
            window.removeEventListener('click', unlockAudio);
            window.removeEventListener('keydown', unlockAudio);
        };
    }, [listens]);

    // Auto-detect and listen for notification permission changes
    useEffect(() => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            setPermissionState(Notification.permission);
        }
        if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
            navigator.permissions.query({ name: 'notifications' }).then((status) => {
                const mapState = (s) => (s === 'prompt' ? 'default' : s);
                setPermissionState(mapState(status.state));
                status.onchange = () => {
                    setPermissionState(mapState(status.state));
                };
            }).catch(() => {});
        }
    }, []);

    // Request browser notification permission
    const requestNotificationPermission = useCallback(async () => {
        if (typeof window !== 'undefined' && 'Notification' in window) {
            try {
                let permission;
                if (window.Notification.requestPermission.length) {
                    permission = await new Promise(resolve => Notification.requestPermission(resolve));
                } else {
                    permission = await Notification.requestPermission();
                }
                setPermissionState(permission);
                if (permission === 'granted') {
                    try {
                        const welcomeNotif = new Notification('🔔 Notifications Enabled!', {
                            body: 'You will now receive instant candidate chat pop-up alerts.',
                            icon: `${window.location.origin}/favicon-32.png`,
                            tag: `permission-granted-${Date.now()}`
                        });
                        welcomeNotif.onclick = () => {
                            window.focus();
                            welcomeNotif.close();
                        };
                        playNotificationChime();
                    } catch { /* permission is granted either way */ }
                }
                return permission;
            } catch (err) {
                console.error('[Notification] Permission request failed:', err);
                if (typeof window !== 'undefined' && 'Notification' in window) {
                    setPermissionState(Notification.permission);
                }
            }
        }
        return 'denied';
    }, []);

    // Fetch initial unread counts
    const fetchCounts = useCallback(async () => {
        const token = localStorage.getItem('token');
        if (!token) return;

        if (readStoredUser().role === 'candidate') {
            setUnreadTotal(0);
            setCandidateUnreadMap({});
            setRecentNotifications([]);
            return;
        }

        setLoading(true);
        try {
            const res = await apiClient.get('/notifications/unread-chat-counts');
            if (res.data) {
                setUnreadTotal(res.data.totalUnread || 0);
                setCandidateUnreadMap(res.data.candidateUnreadMap || {});
                setRecentNotifications(res.data.recentNotifications || []);
            }
        } catch {
            // non-blocking
        } finally {
            setLoading(false);
        }
    }, []);

    // Mark an application's chat as read
    const markAsRead = useCallback(async (applicationId) => {
        if (!applicationId) return;

        setCandidateUnreadMap(prev => {
            const countForApp = prev[applicationId] || 0;
            if (countForApp > 0) {
                setUnreadTotal(total => Math.max(0, total - countForApp));
            }
            const next = { ...prev };
            delete next[applicationId];
            return next;
        });

        setRecentNotifications(prev => prev.filter(n => n.applicationId !== applicationId));
        if (activePopup?.applicationId === applicationId) {
            setActivePopup(null);
        }

        try {
            await apiClient.post(`/notifications/mark-chat-read/${applicationId}`);
        } catch {
            // fallback
        }
    }, [activePopup?.applicationId]);

    // Mark ALL chat messages as read across all candidates
    const markAllAsRead = useCallback(async () => {
        setCandidateUnreadMap({});
        setUnreadTotal(0);
        setRecentNotifications([]);
        setActivePopup(null);

        try {
            await apiClient.post('/notifications/mark-all-read');
        } catch {
            fetchCounts();
        }
    }, [fetchCounts]);

    // Test Desktop Notification alert (both in-app and browser popup)
    const testDesktopAlert = useCallback(() => {
        playNotificationChime();

        // 1. Show in-app interactive popup
        setActivePopup({
            id: `test-${Date.now()}`,
            applicationId: 'test',
            candidateName: 'Sample candidate (test alert)',
            authorName: 'Demo Team Member',
            authorRole: 'Recruiter',
            content: 'This is a test candidate message alert. Real-time pop-ups and sound alerts are working properly!',
            isTest: true
        });

        // 2. Show desktop browser OS notification
        if (typeof window !== 'undefined' && 'Notification' in window) {
            if (Notification.permission === 'granted') {
                try {
                    const testNotif = new Notification('💬 Test Alert: Candidate Messages', {
                        body: 'Demo Team Member: This is a test pop-up alert for candidate discussions.',
                        icon: `${window.location.origin}/favicon-32.png`,
                        tag: `test-notif-${Date.now()}`,
                        renotify: true,
                        requireInteraction: false
                    });
                    testNotif.onclick = () => {
                        window.focus();
                        testNotif.close();
                    };
                } catch (err) {
                    console.error('[Notification] Test notification error:', err);
                }
            } else if (Notification.permission === 'default') {
                requestNotificationPermission();
            }
        }
    }, [requestNotificationPermission]);

    // Initial load on auth token
    useEffect(() => {
        if (listens) {
            fetchCounts();
        }
    }, [listens, authToken, authUser.role, fetchCounts]);

    // Auto-dismiss active in-app popup after 7 seconds
    useEffect(() => {
        if (!activePopup) return;
        const timer = setTimeout(() => {
            setActivePopup(null);
        }, 7000);
        return () => clearTimeout(timer);
    }, [activePopup]);

    // Global Socket.IO listener for real-time notifications
    useEffect(() => {
        if (!listens) return undefined;
        let socket = null;
        let stopped = false;

        // The server only sends chat notifications to sockets that authenticate
        // with the login JWT. authToken is a dependency, so logging in or out
        // tears this socket down and opens one with the new token.
        const connect = ({ io }) => {
            if (stopped) return;
            socket = io(SOCKET_URL, {
                path: SOCKET_PATH,
                auth: (cb) => cb({ token: localStorage.getItem('token') }),
                // No polling: its requests could each reach a different API instance.
                transports: ['websocket'],
                withCredentials: true,
                reconnectionAttempts: 8,
                reconnectionDelay: 2000
            });

            // Handle new chat message anywhere in the app
            socket.on('chat-notification', (notif) => {
                const currentUserId = authUser.userId || authUser.id;
                // Ignore messages authored by current user
                if (currentUserId && notif.authorId && notif.authorId === currentUserId) {
                    return;
                }

                // Increment unread count for this candidate
                setCandidateUnreadMap(prev => ({
                    ...prev,
                    [notif.applicationId]: (prev[notif.applicationId] || 0) + 1
                }));

                // Increment total unread
                setUnreadTotal(prev => prev + 1);

                // Prepend to recent notifications
                setRecentNotifications(prev => [notif, ...prev.slice(0, 24)]);

                // Play notification sound alert
                playNotificationChime();

                // 1. Show In-App Interactive Toast Popup (if not already viewing this candidate's chat)
                if (!routeRef.current.pathname.includes(notif.applicationId)) {
                    setActivePopup(notif);
                }

                // 2. Browser OS desktop pop-up notification (with unique tag to prevent OS suppression)
                if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                    try {
                        const title = `💬 ${notif.candidateName || 'Candidate'} — New Message`;
                        const sender = notif.authorName ? `${notif.authorName} (${notif.authorRole || notif.authorType || 'User'})` : 'Team Member';
                        const body = `${sender}: ${notif.content || ''}`;

                        const desktopNotif = new Notification(title, {
                            body,
                            icon: `${window.location.origin}/favicon-32.png`,
                            tag: `candidate-msg-${notif.id || Date.now()}`,
                            renotify: true,
                            requireInteraction: false
                        });

                        desktopNotif.onclick = () => {
                            window.focus();
                            const isCompanyUser = ['spoc', 'company_hr', 'company_admin'].includes(authUser?.role);
                            const targetUrl = isCompanyUser
                                ? `/company/candidate/${notif.applicationId}`
                                : `/admin/candidate/${notif.applicationId}`;
                            routeRef.current.navigate(targetUrl);
                            desktopNotif.close();
                        };
                    } catch (err) {
                        console.warn('[Notification] Desktop notification dispatch failed:', err);
                    }
                }
            });

            // Handle chat marked as read
            socket.on('chat-read', ({ applicationId, userId }) => {
                const currentUserId = authUser.userId || authUser.id;
                if (userId === currentUserId) {
                    setCandidateUnreadMap(prev => {
                        const count = prev[applicationId] || 0;
                        if (count > 0) {
                            setUnreadTotal(tot => Math.max(0, tot - count));
                        }
                        const next = { ...prev };
                        delete next[applicationId];
                        return next;
                    });
                    setRecentNotifications(prev => prev.filter(n => n.applicationId !== applicationId));
                }
            });

            // Handle all chats marked as read
            socket.on('chat-all-read', ({ userId }) => {
                const currentUserId = authUser.userId || authUser.id;
                if (userId === currentUserId) {
                    setCandidateUnreadMap({});
                    setUnreadTotal(0);
                    setRecentNotifications([]);
                }
            });
        };

        // Loaded here so visitors who are not signed in never download it.
        // Without it the counts still load; only the live updates are missing.
        import('socket.io-client').then(connect).catch((err) => {
            console.warn('[Notification] Live updates are not available:', err);
        });

        return () => {
            stopped = true;
            socket?.disconnect();
        };
    }, [listens, authToken, authUser.id, authUser.userId, authUser.role]);

    return (
        <NotificationContext.Provider
            value={{
                unreadTotal,
                candidateUnreadMap,
                recentNotifications,
                loading,
                permissionState,
                requestNotificationPermission,
                testDesktopAlert,
                markAsRead,
                markAllAsRead,
                refreshNotifications: fetchCounts
            }}
        >
            {children}

            {/* In-App Interactive Toast Popup for Real-time Candidate Discussion */}
            {activePopup && (
                <div
                    className="fixed bottom-6 right-6 z-[99999] max-w-md w-[calc(100vw-3rem)] bg-white/95 backdrop-blur-md rounded-2xl shadow-2xl border border-indigo-100 p-4 transition-all duration-300 animate-in slide-in-from-bottom-5 fade-in"
                    role="alert"
                >
                    <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-indigo-200">
                            <span className="text-base">💬</span>
                        </div>
                        <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-900 truncate">
                                    {activePopup.candidateName || 'Candidate'}
                                </span>
                                <span className="text-[10px] font-semibold text-indigo-600 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-full shrink-0">
                                    New Message
                                </span>
                            </div>
                            <p className="text-[11px] text-slate-500 font-medium truncate mt-0.5">
                                From <span className="font-semibold text-slate-700">{activePopup.authorName}</span> ({activePopup.authorRole || activePopup.authorType || 'User'})
                            </p>
                            <p className="text-xs text-slate-700 font-normal line-clamp-2 mt-1.5 bg-slate-50 p-2 rounded-lg border border-slate-100 italic">
                                "{activePopup.content}"
                            </p>
                            <div className="flex items-center justify-end gap-2 mt-3">
                                <button
                                    type="button"
                                    onClick={() => setActivePopup(null)}
                                    className="px-2.5 py-1 text-xs font-medium text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                                >
                                    Dismiss
                                </button>
                                {!activePopup.isTest && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const isCompanyUser = ['spoc', 'company_hr', 'company_admin'].includes(authUser?.role);
                                            const path = isCompanyUser
                                                ? `/company/candidate/${activePopup.applicationId}`
                                                : `/admin/candidate/${activePopup.applicationId}`;
                                            navigate(path);
                                            setActivePopup(null);
                                        }}
                                        className="px-3 py-1 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
                                    >
                                        <span>Open Discussion</span>
                                        <span>→</span>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </NotificationContext.Provider>
    );
}
