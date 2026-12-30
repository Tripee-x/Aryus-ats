import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API_BASE, resolveApiOrigin, resolveSocketUrl } from './apiBase';

const page = (href) => new URL(href);

describe('resolveApiOrigin', () => {
    it("maps '/' to an empty prefix so paths stay on the page's origin", () => {
        expect(resolveApiOrigin('/')).toBe('');
        expect(`${resolveApiOrigin('/')}/api/chat`).toBe('/api/chat');
    });

    it('keeps the local default when nothing is configured', () => {
        expect(resolveApiOrigin(undefined)).toBe('http://localhost:5000');
        expect(resolveApiOrigin('')).toBe('http://localhost:5000');
    });

    it('drops a trailing slash from an absolute URL', () => {
        expect(resolveApiOrigin('https://api.example.com/')).toBe('https://api.example.com');
    });

    it('never yields a protocol-relative API base', () => {
        expect(API_BASE.startsWith('//')).toBe(false);
        expect(API_BASE.endsWith('/api')).toBe(true);
    });
});

describe('resolveSocketUrl', () => {
    it("uses the page's origin, https included, for a same-origin API", () => {
        expect(resolveSocketUrl('/', page('https://ats.example.com/admin'))).toBe('https://ats.example.com');
    });

    it('keeps the local default, and follows the page host on a LAN', () => {
        expect(resolveSocketUrl(undefined, page('http://localhost:5173/'))).toBe('http://localhost:5000');
        expect(resolveSocketUrl('http://localhost:4000', page('http://192.168.1.7:5173/'))).toBe('http://192.168.1.7:4000');
    });

    it('leaves a remote API host alone', () => {
        expect(resolveSocketUrl('https://api.example.com', page('https://app.example.com/'))).toBe('https://api.example.com');
    });
});

it('is the only file that reads the API and socket URLs', () => {
    const root = resolve(import.meta.dirname, '..');
    const offenders = readdirSync(root, { recursive: true })
        .filter((file) => /\.jsx?$/.test(file) && !/api[\\/]apiBase(\.test)?\.js$/.test(file))
        .filter((file) => /VITE_(API|SOCKET)_|localhost:5000/.test(readFileSync(join(root, file), 'utf8')));
    expect(offenders).toEqual([]);
});
