// The ?redirect= value comes from the address bar. Only a path on this site is
// followed, so a crafted sign-in link cannot send someone to another site.
export function safeRedirect(value) {
    if (!value) return null;
    try {
        const url = new URL(value, window.location.origin);
        // "/.//host" resolves to the path "//host", which browsers read as another site.
        const isPath = value.startsWith('/') && url.origin === window.location.origin && !url.pathname.startsWith('//');
        return isPath ? url.pathname + url.search + url.hash : null;
    } catch {
        return null;
    }
}
