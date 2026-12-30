import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ErrorBoundary from '../components/common/ErrorBoundary';
import lazyPage, { PageLoadError, isPagePending, loadPage } from './lazyPage';

const gone = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
const Page = () => <p>the page</p>;
const found = () => Promise.resolve({ default: Page });
const settled = async (promise) => {
    let state = 'waiting';
    promise.then(() => { state = 'loaded'; }, () => { state = 'failed'; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return state;
};

beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('loadPage', () => {
    it('uses the default export, or the export with the page name', async () => {
        expect((await loadPage('A', found)).default).toBe(Page);
        expect((await loadPage('Page', () => Promise.resolve({ Page }))).default).toBe(Page);
    });

    it('reloads once when the file is gone and keeps waiting, then reports the second failure', async () => {
        const reload = vi.fn();
        expect(await settled(loadPage('A', gone, reload))).toBe('waiting');
        expect(reload).toHaveBeenCalledTimes(1);
        await expect(loadPage('A', gone, reload)).rejects.toBeInstanceOf(PageLoadError);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not repeat the reload because another page loaded in between', async () => {
        const reload = vi.fn();
        await settled(loadPage('Users', gone, reload));
        await loadPage('AppShell', found, reload);
        await expect(loadPage('Users', gone, reload)).rejects.toThrow(/did not download/);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('can reload again after a later success (a second deploy)', async () => {
        const reload = vi.fn();
        await settled(loadPage('A', gone, reload));
        await loadPage('A', found, reload);
        expect(await settled(loadPage('A', gone, reload))).toBe('waiting');
        expect(reload).toHaveBeenCalledTimes(2);
    });

    it('never reloads when offline, and does not use up the reload', async () => {
        const reload = vi.fn();
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        await expect(loadPage('A', gone, reload)).rejects.toThrow(/offline/);
        expect(reload).not.toHaveBeenCalled();
        online.mockReturnValue(true);
        await settled(loadPage('A', gone, reload));
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('never reloads when storage throws, and still loads pages', async () => {
        const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
        const reload = vi.fn();
        await expect(loadPage('A', gone, reload)).rejects.toBeInstanceOf(PageLoadError);
        expect(reload).not.toHaveBeenCalled();
        expect((await loadPage('A', found, reload)).default).toBe(Page);
    });

    it('treats a stylesheet without rules (index.html in its place) as a missing file', async () => {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/assets/page.css' });
        document.head.append(link);
        const rules = [];
        Object.defineProperty(link, 'sheet', { value: { cssRules: rules } });
        const reload = vi.fn();
        expect(await settled(loadPage('A', found, reload))).toBe('waiting');
        expect(reload).toHaveBeenCalledTimes(1);
        rules.push({});
        expect(await settled(loadPage('A', found, reload))).toBe('loaded');
        link.remove();
    });

    it('is pending only while a file is on its way', async () => {
        const loading = loadPage('A', found);
        expect(isPagePending()).toBe(true);
        await loading;
        expect(isPagePending()).toBe(false);
        sessionStorage.setItem('ats-reloaded:B', '1');
        await loadPage('B', gone).catch(() => {});
        expect(isPagePending()).toBe(false);
    });
});

describe('lazyPage', () => {
    const show = (Lazy) => render(
        <ErrorBoundary><Suspense fallback={<p>loading</p>}><Lazy /></Suspense></ErrorBoundary>,
    );

    it('renders the page', async () => {
        show(lazyPage('A', found));
        expect(await screen.findByText('the page')).toBeInTheDocument();
    });

    it('shows a clear message with a reload button after the second failure', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sessionStorage.setItem('ats-reloaded:A', '1');
        show(lazyPage('A', gone));
        expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded');
        expect(screen.getByRole('button', { name: 'Reload Page' })).toBeInTheDocument();
        expect(screen.queryByText(/dynamically imported/)).not.toBeInTheDocument();
    });
});
