const LOCAL_API = 'http://localhost:5000';

// '/' means "the API is on the page's own origin", so it becomes an empty
// prefix. Concatenating '/' + '/api' would give '//api', which browsers read as
// a host called "api".
export function resolveApiOrigin(raw) {
    return (raw || LOCAL_API).trim().replace(/\/+$/, '');
}

// Same rule for sockets: no origin means the page's own. A localhost URL opened
// from another device on the LAN is pointed back at the machine serving the page.
export function resolveSocketUrl(raw, location = window.location) {
    const origin = resolveApiOrigin(raw);
    if (!origin) return location.origin;
    try {
        const url = new URL(origin);
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) return origin;
        const host = location.hostname === '127.0.0.1' ? 'localhost' : location.hostname;
        return `http://${host}:${url.port || '5000'}`;
    } catch {
        return origin;
    }
}

export const API_ORIGIN = resolveApiOrigin(import.meta.env.VITE_API_URL);
export const API_BASE = `${API_ORIGIN}/api`;
// Sockets live on the API server, so they follow VITE_API_URL unless told otherwise.
export const SOCKET_URL = resolveSocketUrl(import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL);
// Must match the server's SOCKET_IO_PATH. A host that only forwards /api needs '/api/socket.io'.
export const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH || '/socket.io';
