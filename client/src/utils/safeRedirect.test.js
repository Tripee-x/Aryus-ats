import { describe, it, expect } from 'vitest';
import { safeRedirect } from './safeRedirect';

describe('safeRedirect', () => {
    it('keeps a path on this site', () => {
        expect(safeRedirect('/jobs/1/apply?a=b#top')).toBe('/jobs/1/apply?a=b#top');
    });

    it.each([null, '', 'https://evil.example/x', '//evil.example', '/\\evil.example', '/.//evil.example', 'javascript:alert(1)', 'jobs'])(
        'refuses %s', (value) => expect(safeRedirect(value)).toBeNull()
    );
});
