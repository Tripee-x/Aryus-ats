import { useEffect, useState } from 'react';
import apiClient from '../api/apiClient';

const NOTHING = { source: null, url: null, error: null };

// server/routes/files.routes.js's /api/files/* download route requires
// authMiddleware — a Bearer header, read from req.headers.authorization only
// (server/middleware/auth.js has no cookie or query-token fallback). A plain
// `<object data="...">`, `<img src="...">` or `<a href="...">` load is a
// browser-native request with no custom headers, so every one of those against
// a locally-stored resume 401s with an empty response — the request itself
// never goes through apiClient's axios interceptor, which is the only place
// the token gets attached.
//
// This never showed up before because every resume that successfully uploaded
// was going to Cloudinary (a public secure_url, no auth needed). Once local
// storage became the real fallback (Cloudinary has no credentials configured
// here), every newly-uploaded resume's viewer URL started being one of these
// protected /api/files/... paths, and "View Resume" started rendering empty.
//
// Fetches the file through apiClient (token attached, same as every other
// authenticated call in this app) and hands back a same-origin blob: URL that
// <object>/<img>/<a href>/<a download> can all load directly. External URLs
// (Cloudinary's https://... secure_url, or anything not under this app's own
// API) are returned unchanged — nothing to fix there.
//
// @param {string|null} url  a resumeViewerUrl-style value — /api/files/... or
//                            an absolute external URL
// @returns {{ url: string|null, loading: boolean, error: string|null }}
export default function useAuthedFileUrl(url) {
    const [loaded, setLoaded] = useState(NOTHING);

    // Only our own API paths need the blob treatment. A relative path
    // (starts with '/') that isn't under /api/ or /files/ isn't one of
    // ours; leave it as-is rather than guessing. External absolute URLs
    // (Cloudinary, Supabase public URLs, etc.) pass through unchanged.
    const needsAuth = /^\/(api\/)?files\//.test(url || '');

    useEffect(() => {
        if (!needsAuth) return undefined;

        let cancelled = false;
        let objectUrl = null;

        // apiClient's baseURL already carries '/api' — strip a leading '/api'
        // so 'server/routes/files.routes.js' style '/api/files/...' values
        // don't double up into '/api/api/files/...'.
        const path = url.replace(/^\/api(?=\/)/, '');

        apiClient.get(path, { responseType: 'blob' })
            .then((res) => {
                if (cancelled) return;
                objectUrl = URL.createObjectURL(res.data);
                setLoaded({ source: url, url: objectUrl, error: null });
            })
            .catch((err) => {
                if (cancelled) return;
                // responseType:'blob' means a JSON error body arrives as a Blob too,
                // not a parsed object — err.response.data.error would silently be
                // undefined rather than the real message, so this doesn't reach for it.
                const status = err.response?.status;
                const message = status === 404 ? 'This file could not be found.'
                    : status === 401 || status === 403 ? 'You are not authorised to view this file.'
                    : err.message || 'Could not load this file.';
                setLoaded({ source: url, url: null, error: message });
            });

        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            setLoaded(NOTHING); // its blob URL is gone, so coming back to this file loads it again
        };
    }, [url, needsAuth]);

    if (!needsAuth) return { url: url || null, loading: false, error: null };
    if (loaded.source !== url) return { url: null, loading: true, error: null };
    return { url: loaded.url, loading: false, error: loaded.error };
}
