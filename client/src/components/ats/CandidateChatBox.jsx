import { useState, useEffect, useRef, useCallback } from 'react';
import LoadError from '../common/LoadError';
import { startPolling } from '../../utils/polling';
import apiClient from '../../api/apiClient';
import { formatISTDate, formatISTTime } from '../../utils/dateUtils';
import { io } from 'socket.io-client';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPaperPlane, faComments, faUserTie, faBuilding, faSpinner, faSync, faCircle, faCalendarCheck, faUserCheck } from '@fortawesome/free-solid-svg-icons';
import { useNotifications } from '../../hooks/useNotifications';
import FeedbackModal from '../common/FeedbackModal';
import { SOCKET_PATH, SOCKET_URL } from '../../api/apiBase';

export default function CandidateChatBox({ applicationId, initialNotes = [] }) {
    const [notes, setNotes] = useState(initialNotes);
    const [message, setMessage] = useState('');
    const [loading, setLoading] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [fetching, setFetching] = useState(false);
    const [feedbackModal, setFeedbackModal] = useState(null);
    const [connected, setConnected] = useState(false);
    const chatContainerRef = useRef(null);
    const isFirstLoad = useRef(true);
    const { markAsRead } = useNotifications();

    // Mark messages as read when viewing this candidate's chat
    useEffect(() => {
        if (applicationId && markAsRead) {
            markAsRead(applicationId);
        }
    }, [applicationId, markAsRead, notes.length]);

    const scrollToBottom = (behavior = 'auto') => {
        if (chatContainerRef.current) {
            chatContainerRef.current.scrollTo({
                top: chatContainerRef.current.scrollHeight,
                behavior
            });
        }
    };

    const fetchNotes = useCallback((showLoadingIndicator = true) => {
        if (!applicationId) return Promise.resolve(true);
        if (showLoadingIndicator) setFetching(true);
        return apiClient.get(`/applications/${applicationId}/notes`)
            .then(res => {
                if (Array.isArray(res.data)) {
                    setNotes(res.data);
                }
                setLoadFailed(false);
                return true;
            })
            .catch(() => { setLoadFailed(true); return false; })
            .finally(() => {
                if (showLoadingIndicator) setFetching(false);
            });
    }, [applicationId]);

    // Initial fetch & synchronization
    useEffect(() => {
        if (initialNotes && initialNotes.length > 0) {
            setNotes(initialNotes);
        } else {
            fetchNotes(true);
        }
    }, [applicationId, initialNotes, fetchNotes]);

    // Real-time Socket.IO connection & polling fallback
    useEffect(() => {
        if (!applicationId) return;

        // The server lets a socket join this chat only with a login JWT whose
        // user may read the application's notes. The token is read on every
        // (re)connect, and a login/logout reconnects so the join is re-checked.
        const socket = io(SOCKET_URL, {
            path: SOCKET_PATH,
            auth: (cb) => cb({ token: localStorage.getItem('token') }),
            transports: ['websocket'],
            withCredentials: true,
            reconnectionAttempts: 5,
            reconnectionDelay: 3000
        });
        const reconnectOnAuthChange = () => {
            socket.disconnect();
            socket.connect();
        };
        window.addEventListener('auth-change', reconnectOnAuthChange);

        socket.on('connect_error', () => {
            setConnected(false);
        });

        socket.on('connect', () => {
            setConnected(true);
            socket.emit('join-candidate-chat', { applicationId });
        });

        socket.on('disconnect', () => {
            setConnected(false);
        });

        socket.on('new-note', (newNote) => {
            if (newNote && (!newNote.applicationId || newNote.applicationId === applicationId)) {
                setNotes(prev => {
                    if (prev.some(n => n.id === newNote.id)) return prev;
                    return [...prev, newNote];
                });
            }
        });

        const stopPolling = startPolling(() => fetchNotes(false), 4000);

        return () => {
            stopPolling();
            window.removeEventListener('auth-change', reconnectOnAuthChange);
            socket.emit('leave-candidate-chat', { applicationId });
            socket.off('new-note');
            socket.disconnect();
        };
    }, [applicationId, fetchNotes]);

    // Only scroll the internal chat container (never window) on new messages if already near bottom
    useEffect(() => {
        if (!chatContainerRef.current) return;
        const container = chatContainerRef.current;
        const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
        
        if (isFirstLoad.current || isNearBottom) {
            scrollToBottom('auto');
            isFirstLoad.current = false;
        }
    }, [notes]);

    const handleSendMessage = async (e) => {
        if (e) e.preventDefault();
        if (!message.trim() || loading) return;

        const textToSend = message.trim();
        setMessage('');
        setLoading(true);

        try {
            const res = await apiClient.post(`/applications/${applicationId}/note`, {
                content: textToSend
            });
            if (res.data) {
                setNotes(prev => {
                    if (prev.some(n => n.id === res.data.id)) return prev;
                    return [...prev, res.data];
                });
                setTimeout(() => scrollToBottom('smooth'), 50);
            } else {
                fetchNotes(false);
            }
        } catch (err) {
            setFeedbackModal({
                title: 'Message Delivery Failed',
                message: err.response?.data?.error || 'Failed to post message. Please try again.',
                type: 'error'
            });
            setMessage(textToSend);
        } finally {
            setLoading(false);
        }
    };

    const currentUser = (() => {
        try {
            return JSON.parse(localStorage.getItem('user') || '{}');
        } catch {
            return {};
        }
    })();
    const currentUserId = currentUser.id || currentUser.userId;
    const currentUserName = currentUser.name?.trim().toLowerCase();

    return (
        <div className="bg-white border border-slate-200/90 rounded-2xl shadow-md overflow-hidden flex flex-col h-[600px]">
            {/* Header */}
            <div className="px-4 py-3.5 bg-gradient-to-r from-indigo-900 to-slate-900 text-white flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/30 border border-indigo-400/40 flex items-center justify-center text-indigo-300">
                        <FontAwesomeIcon icon={faComments} className="text-sm" />
                    </div>
                    <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
                            Candidate Notes & Discussion
                        </h3>
                        <p className="text-[0.68rem] text-slate-300 font-medium">Shared chat between Company & Staff</p>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => fetchNotes(true)}
                        disabled={fetching}
                        className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer text-xs flex items-center gap-1.5"
                        title={connected ? "Real-time Live Sync active" : "Syncing discussion"}
                    >
                        <span className="flex items-center gap-1 text-[0.65rem] font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                            <FontAwesomeIcon icon={faCircle} className={`text-[0.45rem] ${connected ? 'text-emerald-400 animate-pulse' : 'text-slate-400'}`} />
                            {connected ? 'Live' : 'Syncing'}
                        </span>
                        <FontAwesomeIcon icon={faSync} className={`text-xs ${fetching ? 'animate-spin' : ''}`} />
                    </button>
                </div>
            </div>

            {/* Chat Messages Body */}
            <div ref={chatContainerRef} className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-50/50">
                {loadFailed && notes.length === 0 ? (
                    <LoadError message="The notes could not be loaded." onRetry={() => fetchNotes(true)} />
                ) : notes.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-2">
                        <FontAwesomeIcon icon={faComments} className="text-3xl text-slate-300" />
                        <div className="text-xs font-bold text-slate-600">No notes posted yet</div>
                        <p className="text-[0.72rem] text-slate-400 max-w-xs">
                            Start the conversation by posting a note or feedback about this candidate.
                        </p>
                    </div>
                ) : (
                    [...notes]
                        .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
                        .map((item, index) => {
                        const isCandidateAction = item.authorType === 'candidate' || (
                            typeof item.content === 'string' && (
                                item.content.includes('Candidate') && (
                                    item.content.includes('selected and confirmed') || 
                                    item.content.includes('confirmed interview slot') || 
                                    item.content.includes('availability')
                                )
                            )
                        );

                        const isCompanyAuthor = item.authorType === 'company';
                        const authorName = item.authorName || item.author?.name || 'User';
                        const authorRole = item.authorRole || item.author?.role || (isCompanyAuthor ? 'Company HR' : isCandidateAction ? 'Candidate' : 'Staff');
                        const authorId = item.authorId || item.author?.id;

                        const timeStr = item.createdAt ? formatISTTime(item.createdAt, { hour: '2-digit', minute: '2-digit' }) : '';
                        const dateStr = item.createdAt ? formatISTDate(item.createdAt) : '';

                        // If it's a candidate action / slot confirmation, render as a distinct emerald activity card
                        if (isCandidateAction) {
                            return (
                                <div key={item.id || index} className="flex flex-col items-center my-1.5 w-full">
                                    <div className="w-full bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-200/90 rounded-2xl p-3 shadow-xs">
                                        <div className="flex items-center justify-between gap-2 mb-1.5 pb-1.5 border-b border-emerald-200/60">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[0.65rem] shrink-0">
                                                    <FontAwesomeIcon icon={faCalendarCheck} />
                                                </span>
                                                <span className="text-[0.68rem] font-bold text-emerald-950 uppercase tracking-wider">
                                                    Candidate Update
                                                </span>
                                                <span className="text-[0.6rem] font-bold px-1.5 py-0.2 rounded-full bg-emerald-100/90 text-emerald-800 border border-emerald-300/80 truncate">
                                                    <FontAwesomeIcon icon={faUserCheck} className="mr-1 text-[0.55rem]" />
                                                    {authorName}
                                                </span>
                                            </div>
                                            <span className="text-[0.62rem] text-emerald-700 font-medium shrink-0">
                                                {timeStr} · {dateStr}
                                            </span>
                                        </div>
                                        <div className="text-xs text-emerald-950 font-medium leading-relaxed whitespace-pre-wrap pl-6">
                                            {item.content}
                                        </div>
                                    </div>
                                </div>
                            );
                        }

                        // Check if current user is the author of this message
                        const isMe = Boolean(
                            (currentUserId && authorId && String(authorId) === String(currentUserId)) ||
                            (currentUserName && authorName && currentUserName === authorName.trim().toLowerCase())
                        );

                        return (
                            <div
                                key={item.id || index}
                                className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                            >
                                <div className={`flex items-center gap-1.5 mb-1 px-1 ${isMe ? 'flex-row-reverse' : ''}`}>
                                    <span className="text-[0.68rem] font-bold text-slate-700">
                                        {isMe ? 'You' : authorName}
                                    </span>
                                    <span className={`text-[0.6rem] font-bold px-1.5 py-0.2 rounded-full border ${
                                        isMe
                                            ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                            : isCompanyAuthor
                                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                                            : 'bg-slate-100 text-slate-700 border-slate-200'
                                    }`}>
                                        <FontAwesomeIcon icon={isCompanyAuthor ? faBuilding : faUserTie} className="mr-1 text-[0.55rem]" />
                                        {isCompanyAuthor ? (item.companyName ? `${item.companyName} (${authorRole})` : authorRole) : authorRole}
                                    </span>
                                    <span className="text-[0.62rem] text-slate-400">{timeStr} · {dateStr}</span>
                                </div>

                                <div className={`p-3 rounded-2xl text-xs leading-relaxed max-w-[88%] shadow-xs whitespace-pre-wrap ${
                                    isMe
                                        ? 'bg-indigo-600 text-white rounded-tr-none font-medium'
                                        : 'bg-white text-slate-800 border border-slate-200/90 rounded-tl-none font-normal'
                                }`}>
                                    {item.content}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* Input Form */}
            <form onSubmit={handleSendMessage} className="p-3 bg-white border-t border-slate-100 flex gap-2 items-center">
                <textarea
                    aria-label="Message about this candidate"
                    rows={2}
                    value={message}
                    onChange={e => setMessage(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSendMessage();
                        }
                    }}
                    placeholder="Write a message regarding this candidate..."
                    className="flex-1 p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 text-xs outline-none focus:ring-2 focus:ring-indigo-400 focus:bg-white transition-all resize-none placeholder:text-slate-400"
                />
                <button
                    type="submit"
                    disabled={loading || !message.trim()}
                    className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-200 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shrink-0 shadow-xs cursor-pointer disabled:cursor-default"
                >
                    {loading ? (
                        <FontAwesomeIcon icon={faSpinner} className="animate-spin text-xs" />
                    ) : (
                        <>
                            <FontAwesomeIcon icon={faPaperPlane} className="text-xs" />
                            <span>Send</span>
                        </>
                    )}
                </button>
            </form>

            <FeedbackModal
                isOpen={Boolean(feedbackModal)}
                onClose={() => setFeedbackModal(null)}
                title={feedbackModal?.title}
                message={feedbackModal?.message}
                type={feedbackModal?.type}
            />
        </div>
    );
}
