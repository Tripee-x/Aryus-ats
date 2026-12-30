import { beforeEach, describe, expect, it } from 'vitest';
import { dropDamagedSession, readStoredUser } from './storedUser';

beforeEach(() => localStorage.clear());

describe('readStoredUser', () => {
    it.each([[null], ['{"id":'], ['null'], ['"x"'], ['[]'], ['undefined']])('gives {} for %s', (raw) => {
        if (raw !== null) localStorage.setItem('user', raw);
        expect(readStoredUser()).toEqual({});
    });

    it('gives the same object until the saved value changes', () => {
        localStorage.setItem('user', '{"id":"1","role":"recruiter"}');
        const first = readStoredUser();
        expect(readStoredUser()).toBe(first);
        localStorage.setItem('user', '{"id":"2","role":"recruiter"}');
        expect(readStoredUser().id).toBe('2');
    });

    it('reads an account without a role as a candidate', () => {
        localStorage.setItem('user', '{"id":"1","roles":[null]}');
        expect(readStoredUser().role).toBe('candidate');
    });
});

describe('dropDamagedSession', () => {
    it('signs out when the saved user cannot be read', () => {
        localStorage.setItem('token', 't');
        localStorage.setItem('user', '{"id":');
        dropDamagedSession();
        expect(localStorage.getItem('token')).toBeNull();
        expect(localStorage.getItem('user')).toBeNull();
    });

    it('leaves a good session alone', () => {
        localStorage.setItem('token', 't');
        localStorage.setItem('user', '{"id":"1"}');
        dropDamagedSession();
        expect(localStorage.getItem('token')).toBe('t');
        expect(localStorage.getItem('user')).toBe('{"id":"1"}');
    });
});
