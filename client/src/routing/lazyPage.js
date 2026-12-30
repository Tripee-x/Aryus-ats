import { lazy } from 'react';

// Pages are separate files with a content hash in their name. After a deploy
// the old names are gone, so a tab opened earlier cannot load a page it has not
// visited yet. (A host can also answer 200 with index.html for a missing file;
// the browser then refuses it for its type.) A reload fetches the new names.

const markKey = (name) => `ats-reloaded:${name}`;

// One mark per page: a shared one would be cleared by any other page that loads
// fine after the reload, and the reload would repeat for ever.
// False when already marked, or when storage is blocked and nothing could stop a loop.
function markReload(name) {
    try {
        if (sessionStorage.getItem(markKey(name))) return false;
        sessionStorage.setItem(markKey(name), '1');
        return sessionStorage.getItem(markKey(name)) === '1';
    } catch {
        return false;
    }
}

function clearReload(name) {
    try {
        sessionStorage.removeItem(markKey(name));
    } catch { /* storage is blocked, so there was no mark either */ }
}

export class PageLoadError extends Error {
    constructor(offline, cause) {
        super(offline
            ? 'You appear to be offline. Check your connection, then reload the page.'
            : 'The page did not download. Ats may have been updated, or the connection dropped. Reload to get the latest version.', { cause });
        this.name = 'PageLoadError';
    }
}

let pending = 0;
const listeners = new Set();
const setPending = (change) => {
    pending += change;
    listeners.forEach((listener) => listener());
};
export const subscribePending = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
export const isPagePending = () => pending > 0;

// Vite rejects the import when a stylesheet fails to load (vite:preloadError).
// But index.html sent in its place counts as loaded in Chrome: a sheet without
// rules, and an unstyled page. The build never writes an empty stylesheet.
const firstSheets = new Set(document.querySelectorAll('link[rel="stylesheet"]'));
function checkStylesheets() {
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        const ours = !firstSheets.has(link) && link.href.startsWith(window.location.origin);
        if (ours && !link.sheet?.cssRules.length) throw new Error(`Stylesheet not loaded: ${link.href}`);
    }
}

export async function loadPage(name, load, reload = () => window.location.reload()) {
    setPending(1);
    try {
        const module = await load();
        checkStylesheets();
        clearReload(name);
        return { default: module[name] || module.default };
    } catch (cause) {
        const offline = navigator.onLine === false;
        if (!offline && markReload(name)) {
            reload();
            return new Promise(() => {}); // keep the loading state until the browser reloads
        }
        throw new PageLoadError(offline, cause);
    } finally {
        setPending(-1);
    }
}

// `name` must be unique. It is also the export to use when the file has no default export.
export default function lazyPage(name, load) {
    return lazy(() => loadPage(name, load));
}
