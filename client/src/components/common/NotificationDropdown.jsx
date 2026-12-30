import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faComments, faCheckDouble, faClock } from '@fortawesome/free-solid-svg-icons';
import { formatISTDate } from '../../utils/dateUtils';
import { useNotifications } from '../../hooks/useNotifications';
import { readStoredUser } from '../../utils/storedUser';

function timeAgo(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    const now = new Date();
    const seconds = Math.floor((now - date) / 1000);

    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return formatISTDate(dateString);
}

export default function NotificationDropdown({ notifications = [], onClose, onMarkAllRead, unreadTotal = 0 }) {
    const dropdownRef = useRef(null);
    const navigate = useNavigate();
    const { permissionState, requestNotificationPermission, testDesktopAlert } = useNotifications();
    const user = readStoredUser();
    const isCompanyUser = ['spoc', 'company_hr', 'company_admin'].includes(user?.role);

    // Close on click outside or Escape
    useEffect(() => {
        function handleClickOutside(e) {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                onClose();
            }
        }
        function handleKeyDown(e) {
            if (e.key === 'Escape') onClose();
        }

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [onClose]);

    const handleNotificationClick = (notif) => {
        onClose();
        const path = isCompanyUser
            ? `/company/candidate/${notif.applicationId}`
            : `/admin/candidate/${notif.applicationId}`;
        navigate(path);
    };

    return (
        <div
            ref={dropdownRef}
            className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl shadow-2xl border border-slate-200/80 z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150"
            role="dialog"
            aria-label="Notifications"
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-slate-50 to-indigo-50/40 border-b border-slate-100">
                <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-600 flex items-center justify-center text-xs">
                        <FontAwesomeIcon icon={faComments} />
                    </div>
                    <div>
                        <h4 className="text-xs font-bold text-slate-800 tracking-tight">Candidate Messages</h4>
                        <span className="text-[10px] text-slate-400 font-medium">Real-time candidate discussions</span>
                    </div>
                </div>
                {unreadTotal > 0 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-600 text-white shadow-sm">
                        {unreadTotal} new
                    </span>
                )}
            </div>

            {/* Desktop Notification Prompt / Status */}
            {permissionState === 'default' && (
                <div className="mx-3 my-2.5 p-2.5 rounded-xl bg-gradient-to-r from-indigo-50 to-violet-50 border border-indigo-100 flex items-center justify-between gap-2 shadow-xs">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-base shrink-0">🔔</span>
                        <div className="text-[11px] leading-tight min-w-0">
                            <span className="font-bold text-slate-800 block truncate">Enable Desktop Alerts</span>
                            <span className="text-slate-500 text-[10px] block truncate">Get instant pop-up notifications for candidate messages</span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={requestNotificationPermission}
                        className="px-2.5 py-1 text-[10px] font-bold text-white bg-indigo-600 hover:bg-indigo-700 active:scale-95 rounded-lg shadow-xs transition-all cursor-pointer shrink-0"
                    >
                        Allow
                    </button>
                </div>
            )}
            {permissionState === 'granted' && (
                <div className="px-3.5 py-2 bg-emerald-50/80 border-b border-emerald-100/60 flex items-center justify-between text-[11px] text-emerald-800 gap-2">
                    <span className="flex items-center gap-1.5 font-medium truncate">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
                        <span className="truncate">Pop-up alerts & sound active</span>
                    </span>
                    <button
                        type="button"
                        onClick={testDesktopAlert}
                        className="px-2 py-0.5 text-[10px] font-bold text-emerald-700 hover:text-white bg-emerald-100/90 hover:bg-emerald-600 rounded-md border border-emerald-300/70 transition-all cursor-pointer shrink-0"
                        title="Click to test both in-app and desktop pop-up alerts on your screen"
                    >
                        Test Pop-up
                    </button>
                </div>
            )}
            {permissionState === 'denied' && (
                <div className="mx-3 my-2.5 p-2.5 bg-amber-50/90 border border-amber-200/80 rounded-xl text-[11px] text-amber-900 shadow-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                        <span className="font-bold flex items-center gap-1.5 text-amber-900 text-[11px]">
                            <span>🔒</span> Notifications blocked in this browser
                        </span>
                        <span className="text-[9px] text-amber-700 bg-amber-200/60 px-1.5 py-0.2 rounded font-semibold uppercase">Action Needed</span>
                    </div>
                    <p className="text-[10px] text-amber-800 leading-tight">
                        To enable pop-up alerts on your screen:
                    </p>
                    <div className="bg-white/90 p-2 rounded-lg border border-amber-200/60 space-y-1 text-[10px] text-slate-700 font-medium">
                        <div className="flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center text-[8px] shrink-0">1</span>
                            <span>Click the <b>tune icon 🎛️ (or lock 🔒)</b> beside the URL bar</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center text-[8px] shrink-0">2</span>
                            <span>Set <b>Notifications</b> to <b className="text-emerald-700">Allow</b></span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center text-[8px] shrink-0">3</span>
                            <span>Refresh or click <b>Apply</b> below</span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="w-full mt-1 py-1 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white rounded-lg text-[10px] font-bold transition-all cursor-pointer text-center"
                    >
                        Apply & Refresh
                    </button>
                </div>
            )}

            {/* List Body */}
            <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-100/80">
                {notifications.length === 0 ? (
                    <div className="py-10 px-4 text-center">
                        <div className="w-12 h-12 mx-auto rounded-full bg-slate-100 text-slate-400 flex items-center justify-center text-lg mb-2">
                            <FontAwesomeIcon icon={faCheckDouble} />
                        </div>
                        <p className="text-xs font-semibold text-slate-700">All caught up!</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">No unread candidate messages.</p>
                    </div>
                ) : (
                    notifications.map((notif) => {
                        const senderName = notif.authorName || 'Team Member';
                        const senderRole = notif.authorRole || notif.authorType || 'HR';
                        const initial = senderName.charAt(0).toUpperCase();

                        return (
                            <button
                                type="button"
                                key={notif.id}
                                onClick={() => handleNotificationClick(notif)}
                                className="w-full text-left p-3.5 hover:bg-indigo-50/40 transition-colors cursor-pointer group flex items-start gap-3"
                            >
                                {/* Sender Avatar */}
                                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-700 text-white flex items-center justify-center text-xs font-bold shrink-0 shadow-sm ring-1 ring-indigo-200 mt-0.5">
                                    {initial}
                                </div>

                                {/* Info */}
                                <div className="flex-1 min-w-0">
                                    {/* Sender header line */}
                                    <div className="flex items-center justify-between gap-1 mb-0.5">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="text-xs font-bold text-slate-900 truncate group-hover:text-indigo-600 transition-colors">
                                                {senderName}
                                            </span>
                                            <span className="text-[9px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/70 px-1.5 py-0.2 rounded shrink-0">
                                                {senderRole}
                                            </span>
                                        </div>
                                        <span className="text-[10px] text-slate-400 shrink-0 flex items-center gap-1 font-medium">
                                            <FontAwesomeIcon icon={faClock} className="text-[9px]" />
                                            {timeAgo(notif.createdAt)}
                                        </span>
                                    </div>

                                    {/* Regarding candidate context */}
                                    <div className="text-[11px] text-slate-500 font-medium mb-1 flex items-center gap-1 truncate">
                                        <span className="text-slate-400 text-[10px] shrink-0">Regarding candidate:</span>
                                        <span className="font-semibold text-slate-800 text-[11px] truncate bg-slate-100/80 px-1.5 py-0.2 rounded border border-slate-200/60">
                                            {notif.candidateName}
                                        </span>
                                    </div>

                                    {/* Message content */}
                                    <p className="text-xs text-slate-700 line-clamp-2 leading-relaxed bg-slate-50 group-hover:bg-white p-2 rounded-lg border border-slate-100 transition-colors">
                                        "{notif.content}"
                                    </p>
                                </div>
                            </button>
                        );
                    })
                )}
            </div>

            {/* Footer */}
            <div className="p-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px]">
                {onMarkAllRead && unreadTotal > 0 ? (
                    <button
                        type="button"
                        onClick={onMarkAllRead}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-indigo-600 hover:text-indigo-800 hover:bg-indigo-100/60 font-semibold rounded-lg transition-colors cursor-pointer"
                        title="Mark all notifications as read"
                    >
                        <FontAwesomeIcon icon={faCheckDouble} className="text-[11px]" />
                        <span>Mark all as read</span>
                    </button>
                ) : (
                    <span className="text-slate-400 px-2 font-medium">
                        {notifications.length > 0 ? 'Click a message to view candidate' : 'No new messages'}
                    </span>
                )}
                <button
                    onClick={onClose}
                    className="px-2.5 py-1 text-slate-500 hover:text-slate-800 font-semibold rounded-lg transition-colors cursor-pointer"
                >
                    Close
                </button>
            </div>
        </div>
    );
}
