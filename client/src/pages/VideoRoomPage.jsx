/**
 * VideoRoomPage — authenticated video interview room
 *
 * Two entry modes:
 *  HOST  → /video-room/:roomCode?role=host   (staff JWT required)
 *  GUEST → /video-room/:roomCode?token=<guestToken>
 *
 * Features: HD video, fullscreen, spotlight/pin, speaking indicators,
 * lobby camera preview, call timer, join/leave toasts.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { formatISTDateTime } from '../utils/dateUtils';
import './VideoRoomPage.css';
import { API_BASE, SOCKET_PATH, SOCKET_URL } from '../api/apiBase';
import { statusMessage } from '../utils/uploadLimits';
import useDemoConfig from '../hooks/useDemoConfig';
import { RecordingOffError, openMedia, openScreen } from '../utils/recording';
import { dashboardPath } from '../utils/dashboardPath';


const STAFF_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager'];

const FALLBACK_ICE = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302'  },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ]
};

const HD_VIDEO = {
    width:     { ideal: 1280, max: 1920 },
    height:    { ideal: 720,  max: 1080 },
    frameRate: { ideal: 30,   max: 60   },
    facingMode: 'user',
};

const HD_AUDIO = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl:  true,
    sampleRate:       48000,
    channelCount:     1,
};

const AUTH = {
    CHECKING:   'checking',
    AUTHORISED: 'authorised',
    DENIED:     'denied',
    ENDED:      'ended',
    TOO_EARLY:  'too_early',
};

// fetch() keeps a proxy's plain-text or HTML error page as it is, so a failed call
// always gets a sentence here, whatever its body was.
async function fetchJson(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => null);
    if (response.ok && data) return { ok: true, data };
    return { ok: false, data: { ...data, error: data?.error || statusMessage(response.status) } };
}

// Not every browser has notifications (Safari on iPhone does not), and naming the
// missing global throws.
const notificationsAllowed = () => 'Notification' in window && Notification.permission === 'granted';

function getInitials(name = '') {
    return name.trim().split(/\s+/).map(w => w[0]?.toUpperCase()).join('').slice(0, 2) || '?';
}

function formatDuration(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
    return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
}

// ─── icons ────────────────────────────────────────────────────────────────────
const ICONS = {
    mic:        '🎙',
    micOff:     '🔇',
    cam:        '📷',
    camOff:     '📵',
    screen:     '🖥',
    leave:      '☎',
    end:        '⏹',
    fullscreen: '⛶',
    shrink:     '⊡',
    link:       '🔗',
    pin:        '📌',
};

export default function VideoRoomPage() {
    const { roomCode }   = useParams();
    const [searchParams] = useSearchParams();
    const navigate       = useNavigate();

    const guestToken = searchParams.get('token') || null;
    const isHost     = !guestToken;
    const { recordingOff } = useDemoConfig();

    // ── auth ─────────────────────────────────────────────────────────────
    const [authState,   setAuthState]   = useState(AUTH.CHECKING);
    const [authError,   setAuthError]   = useState('');
    const [roomInfo,    setRoomInfo]    = useState(null);
    const [displayName, setDisplayName] = useState('');
    const [hostUser,    setHostUser]    = useState(null);
    const [openTime,    setOpenTime]    = useState(null);
    const [countdown,   setCountdown]   = useState('');
    const [retryKey,    setRetryKey]    = useState(0);

    // ── call ─────────────────────────────────────────────────────────────
    const [joined,           setJoined]           = useState(false);
    const [peers,            setPeers]            = useState([]);
    const [micOn,            setMicOn]            = useState(true);
    const [camOn,            setCamOn]            = useState(true);
    const [screenSharing,    setScreenSharing]    = useState(false);
    const [roomEnded,        setRoomEnded]        = useState(false);
    const [mediaError,       setMediaError]       = useState('');
    const [connectionError,  setConnectionError]  = useState('');
    const [screenSharerId,   setScreenSharerId]   = useState(null);
    const [screenSharerName, setScreenSharerName] = useState('');
    const [copyMsg,          setCopyMsg]          = useState('');

    // ── UI extras ────────────────────────────────────────────────────────
    const [pinnedId,      setPinnedId]      = useState(null);   // 'local' | socketId | null
    const [isFullscreen,  setIsFullscreen]  = useState(false);
    const [callDuration,  setCallDuration]  = useState(0);
    const [toasts,        setToasts]        = useState([]);
    const [speaking,      setSpeaking]      = useState({});     // 'local' | socketId → bool
    const [lobbyReady,    setLobbyReady]    = useState(false);

    // ── refs ─────────────────────────────────────────────────────────────
    const socketRef       = useRef(null);
    const localStreamRef  = useRef(null);
    const screenStreamRef = useRef(null);
    const pcMap           = useRef(new Map());
    const localVideoRef   = useRef(null);
    const lobbyVideoRef   = useRef(null);
    const lobbyStreamRef  = useRef(null);
    const remoteVideosRef = useRef({});
    const iceConfigRef    = useRef(FALLBACK_ICE);
    const displayNameRef  = useRef(displayName);
    const roomRef         = useRef(null);
    const callStartRef    = useRef(null);
    const audioCtxRef     = useRef(null);
    const analysersRef    = useRef({});
    const toastIdRef      = useRef(0);
    const mountedRef      = useRef(false);
    const joiningRef      = useRef(false);

    useEffect(() => { displayNameRef.current = displayName; }, [displayName]);

    // ═════════════════════════════════════════════════════════════════════
    // AUTH CHECK
    // ═════════════════════════════════════════════════════════════════════
    useEffect(() => {
        async function check() {
            try {
                // The title is only sent to a signed-in member of staff; a guest gets it with the invite check below.
                const hostToken = isHost && localStorage.getItem('token');
                const { ok, data } = await fetchJson(`${API_BASE}/video-rooms/${roomCode}`,
                    hostToken ? { headers: { Authorization: `Bearer ${hostToken}` } } : undefined);
                if (!ok || data.error) { setAuthError(data.error); setAuthState(AUTH.DENIED); return; }
                if (data.room?.status === 'ended') { setAuthState(AUTH.ENDED); return; }
                setRoomInfo(data.room);
                if (data.room?.scheduledAt) {
                    const openAt = new Date(new Date(data.room.scheduledAt).getTime() - 30 * 60 * 1000);
                    if (new Date() < openAt) { setOpenTime(openAt); setAuthState(AUTH.TOO_EARLY); return; }
                }
            } catch {
                setAuthError('Could not reach server. Please try again.');
                setAuthState(AUTH.DENIED);
                return;
            }

            async function fetchIceConfig() {
                try {
                    const { data } = await fetchJson(`${API_BASE}/video-rooms/${roomCode}/ice-servers`);
                    if (data.iceServers?.length) iceConfigRef.current = { iceServers: data.iceServers };
                } catch { /* the public STUN servers stay in use */ }
            }

            if (isHost) {
                const token = localStorage.getItem('token');
                const user  = JSON.parse(localStorage.getItem('user') || '{}');
                if (!token) {
                    navigate(`/staff-login?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`);
                    return;
                }
                if (!STAFF_ROLES.includes(user.role)) {
                    setAuthError('You must be a staff member to join as host.');
                    setAuthState(AUTH.DENIED);
                    return;
                }
                setHostUser(user);
                setDisplayName(user.name || user.email || 'Host');
                await fetchIceConfig();
                setAuthState(AUTH.AUTHORISED);
            } else {
                try {
                    const { ok, data } = await fetchJson(`${API_BASE}/video-rooms/${roomCode}/verify-guest`, {
                        method:  'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body:    JSON.stringify({ token: guestToken }),
                    });
                    if (!ok || !data.valid) {
                        setAuthError(data.error || 'Invalid or expired invite link. Please contact the interviewer.');
                        setAuthState(AUTH.DENIED);
                        return;
                    }
                    setDisplayName(data.candidateName || '');
                    if (data.roomTitle) setRoomInfo((room) => ({ ...room, title: data.roomTitle }));
                    await fetchIceConfig();
                    setAuthState(AUTH.AUTHORISED);
                } catch {
                    setAuthError('Could not verify your invite link. Please try again.');
                    setAuthState(AUTH.DENIED);
                }
            }
        }
        check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomCode, retryKey]);

    // Lobby camera preview
    useEffect(() => {
        if (authState !== AUTH.AUTHORISED || joined) return;
        let left = false;
        openMedia({ video: HD_VIDEO, audio: false })
            .catch(() => openMedia({ video: true, audio: false })) // fallback: simpler constraints
            .then(stream => {
                if (left) { stream.getTracks().forEach(t => t.stop()); return; }
                lobbyStreamRef.current = stream;
                if (lobbyVideoRef.current) lobbyVideoRef.current.srcObject = stream;
                setLobbyReady(true);
            })
            .catch(() => setLobbyReady(false));
        return () => {
            left = true;
            lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
            lobbyStreamRef.current = null;
        };
    }, [authState, joined]);

    // Countdown for TOO_EARLY
    useEffect(() => {
        if (authState !== AUTH.TOO_EARLY || !openTime) return;
        const tick = () => {
            const diff = openTime - new Date();
            if (diff <= 0) { setRetryKey(k => k + 1); return; }
            const h = Math.floor(diff / 3600000);
            const m = Math.floor((diff % 3600000) / 60000);
            const s = Math.floor((diff % 60000) / 1000);
            setCountdown(`${h > 0 ? h + 'h ' : ''}${m}m ${s}s`);
        };
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [authState, openTime]);

    // Browser notification at scheduled time (fires for host + guest in lobby)
    useEffect(() => {
        if (!roomInfo?.scheduledAt || joined) return;
        const scheduledMs = new Date(roomInfo.scheduledAt).getTime();
        const now = Date.now();
        const msUntil = scheduledMs - now;
        if (msUntil <= 0 || msUntil > 4 * 60 * 60 * 1000) return; // skip if past or >4h away

        // Request browser notification permission
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
        }

        // Fire 5-minute warning
        const warn5Ms = msUntil - 5 * 60 * 1000;
        let warnTimer = null;
        if (warn5Ms > 0) {
            warnTimer = setTimeout(() => {
                showToast('Your interview starts in 5 minutes!', 'info');
                if (notificationsAllowed()) {
                    new Notification('Interview in 5 minutes', {
                        body: `${roomInfo.title || 'Video Interview'} starts soon. Please get ready.`,
                        icon: '/favicon-32.png',
                    });
                }
            }, warn5Ms);
        }

        // Fire at exact scheduled time
        const exactTimer = setTimeout(() => {
            showToast('Interview time! Please join now.', 'join');
            if (notificationsAllowed()) {
                new Notification('Interview Starting Now', {
                    body: `${roomInfo.title || 'Video Interview'} is starting. Click to join.`,
                    icon: '/favicon-32.png',
                });
            }
        }, msUntil);

        return () => {
            clearTimeout(warnTimer);
            clearTimeout(exactTimer);
        };
    }, [roomInfo, joined]);

    // Auto-fullscreen + rehydrate local video stream when call starts
    useEffect(() => {
        if (!joined) return;
        // Request fullscreen after DOM has mounted the room
        roomRef.current?.requestFullscreen?.().catch(() => {});
        // Ensure the local video element has the stream (ref callback may have fired before stream was ready)
        if (localVideoRef.current && localStreamRef.current) {
            localVideoRef.current.srcObject = localStreamRef.current;
        }
    }, [joined]);

    // Call duration
    useEffect(() => {
        if (!joined) return;
        callStartRef.current = Date.now();
        const id = setInterval(() => {
            setCallDuration(Math.floor((Date.now() - callStartRef.current) / 1000));
        }, 1000);
        return () => clearInterval(id);
    }, [joined]);

    // Speaking detection
    useEffect(() => {
        if (!joined) return;
        const id = setInterval(() => {
            const next = {};
            for (const [key, { analyser }] of Object.entries(analysersRef.current)) {
                const buf = new Uint8Array(analyser.frequencyBinCount);
                analyser.getByteFrequencyData(buf);
                next[key] = buf.reduce((a, b) => a + b, 0) / buf.length > 12;
            }
            setSpeaking(next);
        }, 150);
        return () => clearInterval(id);
    }, [joined]);

    // Fullscreen change listener
    useEffect(() => {
        const handler = () => setIsFullscreen(!!document.fullscreenElement);
        document.addEventListener('fullscreenchange', handler);
        return () => document.removeEventListener('fullscreenchange', handler);
    }, []);

    // Cleanup on unmount
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; leaveRoom(); };
    }, []);

    // ═════════════════════════════════════════════════════════════════════
    // HELPERS
    // ═════════════════════════════════════════════════════════════════════
    function createAnalyser(key, stream) {
        try {
            if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
            const ctx      = audioCtxRef.current;
            const src      = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            analysersRef.current[key] = { analyser, src };
        } catch { /* no speaking indicator for this person */ }
    }

    function removeAnalyser(key) {
        const entry = analysersRef.current[key];
        if (!entry) return;
        try { entry.src.disconnect(); } catch { /* already disconnected */ }
        delete analysersRef.current[key];
    }

    function showToast(msg, type = 'info') {
        const id = ++toastIdRef.current;
        setToasts(prev => [...prev, { id, msg, type }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 3500);
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) roomRef.current?.requestFullscreen?.();
        else document.exitFullscreen?.();
    }

    // ═════════════════════════════════════════════════════════════════════
    // WebRTC
    // ═════════════════════════════════════════════════════════════════════
    function createPC(remoteId) {
        const pc = new RTCPeerConnection(iceConfigRef.current);
        pc.onicecandidate = ({ candidate }) => {
            if (candidate) socketRef.current?.emit('ice-candidate', { roomCode, to: remoteId, candidate });
        };
        pc.ontrack = ({ streams }) => {
            const stream = streams[0];
            setPeers(prev => prev.map(p => p.socketId === remoteId ? { ...p, stream } : p));
            if (remoteVideosRef.current[remoteId]) remoteVideosRef.current[remoteId].srcObject = stream;
            createAnalyser(remoteId, stream);
        };
        pcMap.current.set(remoteId, pc);
        return pc;
    }

    function addLocalTracks(pc) {
        localStreamRef.current?.getTracks().forEach(t => pc.addTrack(t, localStreamRef.current));
    }

    async function makeOffer(remoteId) {
        const pc = createPC(remoteId);
        addLocalTracks(pc);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socketRef.current.emit('offer', { roomCode, to: remoteId, offer });
    }

    // ═════════════════════════════════════════════════════════════════════
    // JOIN
    // ═════════════════════════════════════════════════════════════════════
    async function joinRoom() {
        if (joiningRef.current) return; // one click, one connection
        joiningRef.current = true;
        // Stop lobby preview
        lobbyStreamRef.current?.getTracks().forEach(t => t.stop());
        lobbyStreamRef.current = null;

        // Acquire HD media — try HD first, fall back to basic constraints
        try {
            let stream;
            try {
                stream = await openMedia({ video: HD_VIDEO, audio: HD_AUDIO });
            } catch (hdErr) {
                // OverconstrainedError or similar — retry with basic constraints
                if (hdErr.name === 'OverconstrainedError' || hdErr.name === 'ConstraintNotSatisfiedError' || hdErr.name === 'NotReadableError') {
                    stream = await openMedia({ video: true, audio: true });
                } else {
                    throw hdErr;
                }
            }
            if (!mountedRef.current) { stream.getTracks().forEach(t => t.stop()); return; }
            localStreamRef.current = stream;
            if (localVideoRef.current) localVideoRef.current.srcObject = stream;
            setMediaError('');
            createAnalyser('local', stream);
        } catch (err) {
            const msg = err instanceof RecordingOffError ? err.message
                      : err.name === 'NotAllowedError'    ? 'Camera/mic permission denied. Please click "Allow" when the browser asks.'
                      : err.name === 'NotFoundError'      ? 'No camera or microphone found on this device.'
                      : err.name === 'NotReadableError'   ? 'Camera is in use by another app. Close it and try again.'
                      : err.name === 'MediaDevicesUnavailable' ? 'Camera requires a secure connection (HTTPS). Ask your admin to enable HTTPS.'
                      : 'Could not access camera/mic — check browser permissions.';
            setMediaError(msg);
            localStreamRef.current = new MediaStream();
        }
        if (!mountedRef.current) return;

        // Hosts send their login JWT; guests join from a link and have none.
        // The server keeps video events open to both (socket/socketAuth.js).
        const socket = io(SOCKET_URL, {
            path: SOCKET_PATH,
            auth: (cb) => cb(isHost ? { token: localStorage.getItem('token') } : {}),
            transports: ['websocket'],
            reconnectionAttempts: 5,
            reconnectionDelay:    1000,
        });
        socketRef.current = socket;

        socket.on('room-users', async (users) => {
            setPeers(users.map(u => ({ ...u, stream: null })));
            for (const u of users) await makeOffer(u.socketId);
        });

        socket.on('user-joined', ({ socketId, userName, role }) => {
            setPeers(prev => prev.find(p => p.socketId === socketId)
                ? prev
                : [...prev, { socketId, userName, role, stream: null }]);
            showToast(`${userName} joined`, 'join');
        });

        socket.on('user-left', ({ socketId, userName }) => {
            setPeers(prev => prev.filter(p => p.socketId !== socketId));
            pcMap.current.get(socketId)?.close();
            pcMap.current.delete(socketId);
            delete remoteVideosRef.current[socketId];
            removeAnalyser(socketId);
            setPinnedId(prev => (prev === socketId ? null : prev));
            showToast(`${userName || 'A participant'} left`, 'leave');
        });

        socket.on('offer', async ({ from, offer }) => {
            const pc = createPC(from);
            addLocalTracks(pc);
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit('answer', { roomCode, to: from, answer });
        });

        socket.on('answer', async ({ from, answer }) => {
            await pcMap.current.get(from)?.setRemoteDescription(new RTCSessionDescription(answer));
        });

        socket.on('ice-candidate', async ({ from, candidate }) => {
            try { await pcMap.current.get(from)?.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* a late or unusable route; others are tried */ }
        });

        socket.on('screen-share-started', ({ fromSocketId, userName }) => {
            setScreenSharerId(fromSocketId);
            setScreenSharerName(userName);
            showToast(`${userName} started screen sharing`, 'info');
        });

        socket.on('screen-share-stopped', () => {
            setScreenSharerId(null);
            setScreenSharerName('');
        });

        socket.on('room-ended', () => {
            setRoomEnded(true);
            leaveRoom(false);
        });

        // Also runs after a dropped connection: the server has forgotten us by then, and
        // the others call again.
        socket.on('connect', () => {
            setConnectionError('');
            pcMap.current.forEach(pc => pc.close());
            pcMap.current.clear();
            socket.emit('join-room', { roomCode, userName: displayNameRef.current, role: isHost ? 'host' : 'guest' });
        });
        socket.on('connect_error', () => setConnectionError('Not connected to the meeting. Trying again...'));
        socket.io.on('reconnect_failed', () => setConnectionError('Could not connect to the meeting. Check your connection, then reload this page to try again.'));
        socket.on('disconnect', (reason) => {
            if (reason !== 'io client disconnect') setConnectionError('The connection to the meeting was lost. Reconnecting...');
        });
        setJoined(true);
    }

    // ═════════════════════════════════════════════════════════════════════
    // LEAVE / END
    // ═════════════════════════════════════════════════════════════════════
    const leaveRoom = useCallback((emit = true) => {
        if (emit) socketRef.current?.emit('leave-room', { roomCode });
        socketRef.current?.disconnect();
        localStreamRef.current?.getTracks().forEach(t => t.stop());
        screenStreamRef.current?.getTracks().forEach(t => t.stop());
        pcMap.current.forEach(pc => pc.close());
        pcMap.current.clear();
        audioCtxRef.current?.close().catch(() => {});
        audioCtxRef.current = null;
        analysersRef.current = {};
    }, [roomCode]);

    async function endRoom() {
        if (!window.confirm('End the meeting for everyone?')) return;
        // The socket message closes the room for the people in it; the request records it.
        const announced = Boolean(socketRef.current?.connected);
        if (announced) socketRef.current.emit('end-room', { roomCode });
        const result = await fetchJson(`${API_BASE}/video-rooms/${roomCode}/end`, {
            method:  'PATCH',
            headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
        }).catch(() => ({ ok: false, data: { error: 'The server could not be reached.' } }));
        if (!result.ok && !announced) {
            showToast(`The meeting was not ended. ${result.data.error}`);
            return;
        }
        setRoomEnded(true);
        leaveRoom(false);
    }

    // ═════════════════════════════════════════════════════════════════════
    // CONTROLS
    // ═════════════════════════════════════════════════════════════════════
    function toggleMic() {
        localStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = !t.enabled; });
        setMicOn(p => !p);
    }

    function toggleCam() {
        localStreamRef.current?.getVideoTracks().forEach(t => { t.enabled = !t.enabled; });
        setCamOn(p => !p);
    }

    async function startScreenShare() {
        if (!navigator.mediaDevices?.getDisplayMedia) {
            setMediaError('Screen sharing not available on HTTP. See camera error for fix.');
            return;
        }
        try {
            const ss = await openScreen({
                video: { cursor: 'always', width: { ideal: 1920 }, height: { ideal: 1080 } },
                audio: true,
            });
            screenStreamRef.current = ss;
            const track = ss.getVideoTracks()[0];
            pcMap.current.forEach(pc => {
                const sender = pc.getSenders().find(s => s.track?.kind === 'video');
                if (sender) sender.replaceTrack(track);
            });
            if (localVideoRef.current) localVideoRef.current.srcObject = ss;
            setScreenSharing(true);
            socketRef.current?.emit('screen-share-start', { roomCode });
            track.onended = () => stopScreenShare();
        } catch (err) {
            if (err instanceof RecordingOffError) setMediaError(err.message);
            // Otherwise the person closed the picker.
        }
    }

    function stopScreenShare() {
        if (!screenStreamRef.current) return;
        screenStreamRef.current?.getTracks().forEach(t => t.stop());
        screenStreamRef.current = null;
        // Back to the camera track that was running before. A new one would come up
        // switched on even when the person had turned their video off.
        const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
        pcMap.current.forEach(pc => {
            const sender = pc.getSenders().find(s => s.track?.kind === 'video');
            if (sender) sender.replaceTrack(camTrack);
        });
        if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
        setScreenSharing(false);
        socketRef.current?.emit('screen-share-stop', { roomCode });
        setScreenSharerId(null);
    }

    async function copyGuestLink() {
        try {
            const token = localStorage.getItem('token');
            const { ok, data } = await fetchJson(`${API_BASE}/video-rooms/${roomCode}/guest-link`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!ok || !data.guestLink) {
                showToast(data.error || 'The candidate link is not available.');
                return;
            }
            await navigator.clipboard.writeText(new URL(data.guestLink, window.location.origin).href);
            setCopyMsg('Copied!');
        } catch {
            setCopyMsg('Failed to copy.');
        }
        setTimeout(() => setCopyMsg(''), 3000);
    }

    // Attach remote video + rehydrate srcObject when tile re-mounts
    function attachRemoteVideo(socketId, el) {
        if (!el) return;
        remoteVideosRef.current[socketId] = el;
        const peer = peers.find(p => p.socketId === socketId);
        // This runs on every render, and setting srcObject again restarts the picture.
        if (peer?.stream && el.srcObject !== peer.stream) el.srcObject = peer.stream;
    }

    // Local video ref callback — rehydrates when tile moves (spotlight ↔ grid)
    function setLocalVideoEl(el) {
        localVideoRef.current = el;
        const stream = screenStreamRef.current || localStreamRef.current;
        if (el && stream && el.srcObject !== stream) el.srcObject = stream;
    }

    function togglePin(id) {
        setPinnedId(prev => prev === id ? null : id);
    }

    // ═════════════════════════════════════════════════════════════════════
    // RENDER GUARDS
    // ═════════════════════════════════════════════════════════════════════
    if (recordingOff) {
        return (
            <div className="vr-center-screen">
                <div className="vr-error-card">
                    <h2 style={{ color: '#f9fafb' }}>Video calls are off in this demo</h2>
                    <p>Your camera, microphone and screen are not used, and no picture or sound is recorded.</p>
                    <a href={dashboardPath()} className="vr-btn vr-btn-primary">Back to Dashboard</a>
                </div>
            </div>
        );
    }

    if (authState === AUTH.CHECKING) {
        return (
            <div className="vr-center-screen">
                <div className="vr-checking">
                    <div className="vr-spinner" />
                    <p>{isHost ? 'Verifying your session…' : 'Verifying your invite link…'}</p>
                </div>
            </div>
        );
    }

    if (authState === AUTH.TOO_EARLY) {
        return (
            <div className="vr-center-screen">
                <div className="vr-error-card">
                    <div className="vr-error-icon" style={{ color: '#6366f1' }}>⏰</div>
                    <h2 style={{ color: '#f9fafb' }}>Room Not Open Yet</h2>
                    <p>This room opens 30 minutes before the scheduled time.</p>
                    {roomInfo?.scheduledAt && (
                        <p style={{ color: '#d1d5db', fontSize: '0.9rem', marginBottom: '1rem' }}>
                            Scheduled: {formatISTDateTime(roomInfo.scheduledAt)}
                        </p>
                    )}
                    <div className="vr-countdown">{countdown}</div>
                    <p className="vr-hint">This page will automatically open when it&apos;s time.</p>
                </div>
            </div>
        );
    }

    if (authState === AUTH.ENDED || roomEnded) {
        return (
            <div className="vr-center-screen">
                <div className="vr-error-card">
                    <div className="vr-error-icon" style={{ color: '#6b7280' }}>📴</div>
                    <h2 style={{ color: '#f9fafb' }}>Meeting Ended</h2>
                    <p>This meeting has been ended by the host.</p>
                    <a href={dashboardPath()} className="vr-btn vr-btn-primary">{isHost ? 'Back to Dashboard' : 'Close'}</a>
                </div>
            </div>
        );
    }

    if (authState === AUTH.DENIED) {
        return (
            <div className="vr-center-screen">
                <div className="vr-error-card">
                    <div className="vr-error-icon">⚠️</div>
                    <h2 style={{ color: '#f9fafb' }}>The room could not be opened</h2>
                    <p>{authError}</p>
                    <button
                        className="vr-btn vr-btn-primary"
                        style={{ marginBottom: '0.75rem' }}
                        onClick={() => { setAuthState(AUTH.CHECKING); setRetryKey(k => k + 1); }}
                    >
                        Try again
                    </button>
                    {isHost
                        ? <a href="/staff-login" className="vr-btn vr-btn-outline">Go to Login</a>
                        : <p className="vr-hint">If this keeps happening, ask your interviewer to resend the link.</p>
                    }
                </div>
            </div>
        );
    }

    // ═════════════════════════════════════════════════════════════════════
    // LOBBY
    // ═════════════════════════════════════════════════════════════════════
    if (!joined) {
        return (
            <div className="vr-center-screen">
                <div className="vr-lobby">
                    <div className="vr-lobby-header">
                        <div className="vr-lobby-brand">
                            <span className="brand-mark" aria-hidden="true" />
                            <span className="vr-lobby-brand-name">Ats</span>
                        </div>
                        {isHost
                            ? <span className="vr-role-badge vr-role-host">Host</span>
                            : <span className="vr-role-badge vr-role-guest">Candidate</span>
                        }
                    </div>

                    {/* Camera preview */}
                    <div className="vr-lobby-preview">
                        <video ref={lobbyVideoRef} autoPlay muted playsInline className="vr-lobby-preview-video" />
                        {!lobbyReady && (
                            <div className="vr-lobby-preview-placeholder">
                                <span>📷</span>
                                <p>Camera preview</p>
                            </div>
                        )}
                        <div className="vr-lobby-preview-label">{displayName || 'You'}</div>
                    </div>

                    <h2 className="vr-lobby-title" style={{ color: '#f9fafb' }}>{roomInfo?.title || 'Video Interview'}</h2>
                    <p className="vr-lobby-code">Room: <code>{roomCode}</code></p>

                    {roomInfo?.scheduledAt && (
                        <p className="vr-lobby-scheduled">
                            Scheduled: {formatISTDateTime(roomInfo.scheduledAt)}
                        </p>
                    )}

                    <div className="vr-lobby-form">
                        <label htmlFor="vr-display-name">Your display name</label>
                        <input
                            id="vr-display-name"
                            value={displayName}
                            onChange={e => setDisplayName(e.target.value)}
                            placeholder="Enter your name"
                            className="vr-input"
                            onKeyDown={e => e.key === 'Enter' && displayName.trim() && joinRoom()}
                        />
                        <button
                            className="vr-btn vr-btn-primary vr-btn-full vr-btn-join"
                            onClick={joinRoom}
                            disabled={!displayName.trim()}
                        >
                            Join Meeting
                        </button>
                    </div>

                    {isHost && (
                        <div className="vr-lobby-info">
                            <p>Joining as <strong>Host</strong> · {hostUser?.email}</p>
                            <p className="vr-hint">Share the candidate link from the admin panel to invite them.</p>
                        </div>
                    )}
                </div>
            </div>
        );
    }

    // ═════════════════════════════════════════════════════════════════════
    // ACTIVE CALL — tile renderer
    // ═════════════════════════════════════════════════════════════════════
    function renderTile({ id, label, isLocal, peer, compact }) {
        const isSpeaking = speaking[isLocal ? 'local' : id];
        const hasVideo   = isLocal ? (camOn || screenSharing) : !!peer?.stream;
        const isPinned   = pinnedId === id;

        return (
            <div
                key={id}
                className={[
                    'vr-tile',
                    isSpeaking     ? 'vr-speaking'     : '',
                    compact        ? 'vr-tile-compact'  : '',
                ].join(' ')}
                role="button"
                tabIndex={0}
                aria-pressed={isPinned}
                aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${label}`}
                onClick={() => togglePin(id)}
                onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePin(id); }
                }}
                title={isPinned ? 'Click to unpin' : 'Click to pin'}
            >
                {isLocal ? (
                    <>
                        <video
                            ref={setLocalVideoEl}
                            autoPlay muted playsInline
                            className={`vr-video vr-video-mirror ${!hasVideo ? 'vr-video-hidden' : ''}`}
                        />
                        {!hasVideo && <div className="vr-avatar">{getInitials(displayName)}</div>}
                        {!micOn && <div className="vr-muted-icon">🔇</div>}
                    </>
                ) : (
                    <>
                        <video
                            ref={el => attachRemoteVideo(id, el)}
                            autoPlay playsInline
                            className={`vr-video ${!peer?.stream ? 'vr-video-hidden' : ''}`}
                        />
                        {!peer?.stream && <div className="vr-avatar">{getInitials(peer?.userName)}</div>}
                        {screenSharerId === id && <div className="vr-sharing-badge">🖥 Sharing</div>}
                    </>
                )}

                <div className="vr-tile-label">
                    <span className="vr-tile-label-text">{label}</span>
                    {isSpeaking && <span className="vr-speaking-dot" />}
                </div>

                {isPinned && (
                    <span className="vr-unpin-btn" aria-hidden="true">✕ Unpin</span>
                )}
            </div>
        );
    }

    const total     = peers.length + 1;
    const gridClass = total === 1 ? 'vr-grid-1' : total === 2 ? 'vr-grid-2' : total <= 4 ? 'vr-grid-4' : 'vr-grid-n';

    const allTiles = [
        {
            id:      'local',
            label:   `${displayName} (You)${isHost ? ' · Host' : ' · Candidate'}${screenSharing ? ' · Sharing' : ''}`,
            isLocal: true,
        },
        ...peers.map(p => ({
            id:    p.socketId,
            label: `${p.userName}${p.role === 'host' ? ' · Host' : ' · Candidate'}${screenSharerId === p.socketId ? ' · Sharing' : ''}`,
            isLocal: false,
            peer:  p,
        })),
    ];

    const pinnedTile = pinnedId ? allTiles.find(t => t.id === pinnedId) : null;
    const otherTiles = allTiles.filter(t => t.id !== pinnedId);

    return (
        <div className={`vr-room ${isFullscreen ? 'vr-fullscreen' : ''}`} ref={roomRef}>
            {/* ── Header ─────────────────────────────────────────────── */}
            <div className="vr-header">
                <div className="vr-header-left">
                    <span className="vr-room-title">{roomInfo?.title || 'Video Interview'}</span>
                    <span className="vr-room-code">{roomCode}</span>
                    {isHost
                        ? <span className="vr-role-badge vr-role-host">Host</span>
                        : <span className="vr-role-badge vr-role-guest">Candidate</span>
                    }
                    <span className="vr-call-timer">{formatDuration(callDuration)}</span>
                </div>
                <div className="vr-header-right">
                    {screenSharerId && screenSharerId !== socketRef.current?.id && (
                        <span className="vr-screen-banner">🖥️ {screenSharerName} sharing</span>
                    )}
                    {isHost && (
                        <button className="vr-btn vr-btn-outline vr-btn-sm" onClick={copyGuestLink}>
                            {ICONS.link} Candidate Link
                            {copyMsg && <span className="vr-copy-inline">{copyMsg}</span>}
                        </button>
                    )}
                    <button
                        className="vr-btn vr-btn-outline vr-btn-sm vr-btn-fs"
                        onClick={toggleFullscreen}
                        title="Toggle fullscreen"
                    >
                        {isFullscreen ? '⊡ Exit' : `${ICONS.fullscreen} Full`}
                    </button>
                </div>
            </div>

            {/* ── Media error ────────────────────────────────────────── */}
            {mediaError && (
                <div className="vr-media-error">⚠️ {mediaError}</div>
            )}

            {connectionError && (
                <div className="vr-media-error" role="alert">⚠️ {connectionError}</div>
            )}

            {/* ── Video stage ────────────────────────────────────────── */}
            <div className={`vr-stage ${pinnedTile ? 'vr-stage-spotlight' : ''}`}>
                {pinnedTile ? (
                    <>
                        <div className="vr-spotlight-main">
                            {renderTile(pinnedTile)}
                        </div>
                        {otherTiles.length > 0 && (
                            <div className="vr-spotlight-strip">
                                {otherTiles.map(t => renderTile({ ...t, compact: true }))}
                            </div>
                        )}
                    </>
                ) : (
                    <div className={`vr-grid ${gridClass}`}>
                        {allTiles.map(t => renderTile(t))}
                    </div>
                )}
            </div>

            {/* ── Controls bar ───────────────────────────────────────── */}
            <div className="vr-controls">
                <button className={`vr-ctrl-btn ${!micOn ? 'vr-ctrl-btn-off' : ''}`} onClick={toggleMic}>
                    <span className="vr-ctrl-icon">{micOn ? ICONS.mic : ICONS.micOff}</span>
                    <span>{micOn ? 'Mute' : 'Unmute'}</span>
                </button>

                <button className={`vr-ctrl-btn ${!camOn ? 'vr-ctrl-btn-off' : ''}`} onClick={toggleCam}>
                    <span className="vr-ctrl-icon">{camOn ? ICONS.cam : ICONS.camOff}</span>
                    <span>{camOn ? 'Stop Video' : 'Start Video'}</span>
                </button>

                <button
                    className={`vr-ctrl-btn ${screenSharing ? 'vr-ctrl-btn-active' : ''}`}
                    onClick={screenSharing ? stopScreenShare : startScreenShare}
                >
                    <span className="vr-ctrl-icon">{ICONS.screen}</span>
                    <span>{screenSharing ? 'Stop Share' : 'Share Screen'}</span>
                </button>

                <button
                    className="vr-ctrl-btn vr-ctrl-btn-leave"
                    onClick={() => { leaveRoom(); navigate(dashboardPath()); }}
                >
                    <span className="vr-ctrl-icon">{ICONS.leave}</span>
                    <span>Leave</span>
                </button>

                {isHost && (
                    <button className="vr-ctrl-btn vr-ctrl-btn-end" onClick={endRoom}>
                        <span className="vr-ctrl-icon">{ICONS.end}</span>
                        <span>End for All</span>
                    </button>
                )}
            </div>

            {/* ── Toasts ─────────────────────────────────────────────── */}
            <div className="vr-toasts" aria-live="polite">
                {toasts.map(t => (
                    <div key={t.id} className={`vr-toast vr-toast-${t.type}`}>
                        {t.type === 'join'  ? '👤 ' : t.type === 'leave' ? '👋 ' : 'ℹ️ '}
                        {t.msg}
                    </div>
                ))}
            </div>
        </div>
    );
}
