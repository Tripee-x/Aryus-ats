import { useState, useEffect, useRef, useCallback } from 'react';
import LoadError from '../common/LoadError';
import apiClient from '../../api/apiClient';
import { formatISTDate, formatISTTime } from '../../utils/dateUtils';
import { io } from 'socket.io-client';
import { MessageSquare, Send, RefreshCw, Lock, ShieldCheck, User } from 'lucide-react';
import { startPolling } from '../../utils/polling';
import { SOCKET_PATH, SOCKET_URL } from '../../api/apiBase';

const getInitials = (name) => {
    if (!name) return '?';
    return name
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0])
        .join('')
        .toUpperCase();
};

export default function AdminCandidateNotesBox({ applicationId }) {
    const [notes, setNotes] = useState([]);
    const [content, setContent] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [sendError, setSendError] = useState('');
    const [emptyWarning, setEmptyWarning] = useState(false);
    const notesEndRef = useRef(null);
    const containerRef = useRef(null);
    const textareaRef = useRef(null);

    const scrollToBottom = (behavior = 'smooth') => {
        if (notesEndRef.current) {
            notesEndRef.current.scrollIntoView({ behavior, block: 'nearest' });
        }
    };

    const fetchNotes = useCallback(async (showSpinner = false) => {
        if (!applicationId) return true;
        if (showSpinner) setLoading(true);
        try {
            const res = await apiClient.get(`/applications/${applicationId}/internal-notes`);
            if (Array.isArray(res.data)) {
                setNotes(res.data);
            }
            setLoadFailed(false);
            return true;
        } catch (err) {
            console.error('[AdminCandidateNotesBox] Failed to fetch notes:', err);
            setLoadFailed(true);
            return false;
        } finally {
            if (showSpinner) setLoading(false);
        }
    }, [applicationId]);

    // Initial load
    useEffect(() => {
        fetchNotes(true);
    }, [fetchNotes]);

    // Scroll down whenever notes change
    useEffect(() => {
        scrollToBottom('auto');
    }, [notes.length]);

    // Socket.IO + Lightweight polling for multi-admin real-time sync
    useEffect(() => {
        if (!applicationId) return;

        // The server admits a chat join only with a login JWT, and sends
        // new-internal-note only to internal staff with access to the job.
        const socket = io(SOCKET_URL, {
            path: SOCKET_PATH,
            auth: (cb) => cb({ token: localStorage.getItem('token') }),
            transports: ['websocket'],
            withCredentials: true,
            reconnectionAttempts: 5,
            reconnectionDelay: 3000
        });

        socket.on('connect', () => {
            socket.emit('join-candidate-chat', { applicationId });
        });

        socket.on('new-internal-note', (newNote) => {
            if (newNote && (!newNote.applicationId || newNote.applicationId === applicationId)) {
                setNotes((prev) => {
                    if (prev.some((n) => n.id === newNote.id)) return prev;
                    return [...prev, newNote];
                });
            }
        });

        const stopPolling = startPolling(() => fetchNotes(false), 4000);

        return () => {
            stopPolling();
            socket.emit('leave-candidate-chat', { applicationId });
            socket.off('new-internal-note');
            socket.disconnect();
        };
    }, [applicationId, fetchNotes]);

    const handleSend = async (e) => {
        if (e) e.preventDefault();
        const text = content.trim();
        if (!text) {
            setEmptyWarning(true);
            textareaRef.current?.focus();
            setTimeout(() => setEmptyWarning(false), 3000);
            return;
        }
        if (submitting) return;

        setEmptyWarning(false);
        setSendError('');
        setSubmitting(true);
        try {
            const res = await apiClient.post(`/applications/${applicationId}/internal-notes`, {
                content: text
            });
            if (res.data) {
                setNotes((prev) => {
                    if (prev.some((n) => n.id === res.data.id)) return prev;
                    return [...prev, res.data];
                });
                setContent('');
                setTimeout(() => scrollToBottom('smooth'), 100);
            }
        } catch (err) {
            console.error('[AdminCandidateNotesBox] Failed to post note:', err);
            const msg = err.response?.data?.error || err.message || 'Failed to post note. Please try again.';
            setSendError(msg);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden flex flex-col">
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-slate-100 bg-gradient-to-r from-slate-50 to-indigo-50/30 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">
                        <MessageSquare size={16} />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <h3 className="text-sm font-bold text-slate-800">Candidate Team Notes</h3>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                <Lock size={10} /> Admin Only
                            </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            Private collaboration & updates for admin team. Not visible to company or candidate.
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => fetchNotes(true)}
                    title="Refresh notes"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                </button>
            </div>

            {/* Message Feed */}
            <div
                ref={containerRef}
                className="p-4 space-y-3.5 overflow-y-auto max-h-[360px] min-h-[160px] bg-slate-50/40"
            >
                {loading && notes.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-slate-400 text-xs">
                        <RefreshCw size={20} className="animate-spin mb-2 text-indigo-500" />
                        <span>Loading team notes…</span>
                    </div>
                ) : loadFailed && notes.length === 0 ? (
                    <LoadError message="The notes could not be loaded." onRetry={() => fetchNotes(true)} />
                ) : notes.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-center text-slate-400">
                        <ShieldCheck size={28} className="mb-2 text-slate-300" />
                        <p className="text-xs font-semibold text-slate-600">No notes posted yet</p>
                        <p className="text-[11px] text-slate-400 max-w-xs mt-0.5">
                            Use this private box to log candidate updates, screening remarks, and notes with your team.
                        </p>
                    </div>
                ) : (
                    notes.map((note) => {
                        const dateStr = formatISTDate(note.createdAt, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric'
                        });
                        const timeStr = formatISTTime(note.createdAt, {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                            hour12: true
                        });

                        return (
                            <div
                                key={note.id}
                                className="bg-white border border-slate-200/90 rounded-xl p-3.5 shadow-2xs transition-all hover:border-slate-300"
                            >
                                {/* Note Header: Author + Role + Exact Timestamp */}
                                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                                    <div className="flex items-center gap-2">
                                        <div className="w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[10px] font-bold shrink-0">
                                            {getInitials(note.authorName)}
                                        </div>
                                        <span className="text-xs font-bold text-slate-800">
                                            {note.authorName || 'Admin User'}
                                        </span>
                                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                            {note.authorRole || 'Admin'}
                                        </span>
                                    </div>
                                    <div className="text-[11px] font-medium text-slate-400 shrink-0">
                                        {dateStr} · {timeStr}
                                    </div>
                                </div>

                                {/* Note Body */}
                                <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap pl-8">
                                    {note.content}
                                </div>
                            </div>
                        );
                    })
                )}
                <div ref={notesEndRef} />
            </div>

            {/* Input Form */}
            <form onSubmit={handleSend} className="p-3 bg-white border-t border-slate-100 flex flex-col gap-1.5">
                {sendError && (
                    <div className="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between">
                        <span>{sendError}</span>
                        <button type="button" onClick={() => setSendError('')} className="text-rose-500 hover:text-rose-800 font-bold ml-2">×</button>
                    </div>
                )}
                {emptyWarning && (
                    <div className="px-3 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold animate-pulse">
                        Please type a message or note before clicking Post.
                    </div>
                )}
                <div className="flex items-start gap-2">
                    <textarea
                        ref={textareaRef}
                        rows={2}
                        value={content}
                        onChange={(e) => {
                            setContent(e.target.value);
                            if (emptyWarning) setEmptyWarning(false);
                            if (sendError) setSendError('');
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                handleSend();
                            }
                        }}
                        placeholder="Write an internal note or update for this candidate... (Enter to post, Shift+Enter for new line)"
                        className={`flex-1 px-3 py-2 border rounded-xl text-xs text-slate-700 outline-none placeholder:text-slate-400 resize-none transition-all ${
                            emptyWarning
                                ? 'border-amber-400 ring-2 ring-amber-200 bg-amber-50/20'
                                : 'border-slate-200 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100'
                        }`}
                    />
                    <button
                        type="submit"
                        disabled={submitting}
                        className={`h-[52px] px-4 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer shrink-0 ${
                            submitting
                                ? 'bg-indigo-400 text-white cursor-wait opacity-80'
                                : content.trim()
                                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md active:scale-95'
                                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 hover:border-indigo-300'
                        }`}
                    >
                        {submitting ? (
                            <RefreshCw size={14} className="animate-spin" />
                        ) : (
                            <Send size={14} />
                        )}
                        <span>Post</span>
                    </button>
                </div>
            </form>
        </div>
    );
}
