import { useSyncExternalStore } from 'react';
import { isPagePending, subscribePending } from './lazyPage';

// First load: takes the place of the page. App.css delays it, so a fast load shows nothing.
export default function PageLoading() {
    return (
        <div className="page-loading" role="status">
            <span className="page-loading-spinner" aria-hidden="true" />
            Loading…
        </div>
    );
}

// Later navigation: the router keeps the old page on screen until the new one
// is ready, and this thin bar at the top says that something is happening.
export function PagePendingBar() {
    const pending = useSyncExternalStore(subscribePending, isPagePending);
    return (
        <div className="page-pending" role="status">
            {pending && <><i aria-hidden="true" /><span className="sr-only">Loading page</span></>}
        </div>
    );
}
