/* global process */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
    LOW_MATCH_FRACTION, bandLabelFor, bandToneOf, headlineScoreOf, headlineText, headlineLabel,
} from './atsDisplay';

// A Baseline row whose headline is below 0.4 x the strong-match bar reads "Low match". The server
// defines it once (headlineScore.js bandLabelOf); this is the client mirror for a payload that
// predates the rule, and these tests fail if the two drift.
const serverPath = (relative) => {
    const tail = ['server', 'services', 'screening', relative];
    const found = [resolve(process.cwd(), '..', ...tail), resolve(process.cwd(), ...tail)].find(existsSync);
    if (!found) throw new Error(`server/services/screening/${relative} not found from ${process.cwd()}`);
    return found;
};
const serverHeadline = () => createRequire(import.meta.url)(serverPath('headlineScore.js'));

describe('the low-match line, client mirror of headlineScore.js', () => {
    it('carries the same fraction as the server', () => {
        expect(LOW_MATCH_FRACTION).toBe(serverHeadline().LOW_MATCH_FRACTION);
        expect(LOW_MATCH_FRACTION).toBe(0.4);
        // Read as text too, so a rename on the server cannot silently detach the mirror.
        expect(readFileSync(serverPath('headlineScore.js'), 'utf8')).toMatch(/const LOW_MATCH_FRACTION = 0\.4;/);
    });

    it('agrees with the server bandLabelOf over a grid of classifications, scores and bars', () => {
        const { bandLabelOf } = serverHeadline();
        const classes = ['P0', 'Baseline', 'Reject', 'nonsense', null];
        const scores = [null, 0, 1, 28, 28.8, 29, 30, 40, 74, 100];
        const bars = [null, 0, 50, 72, 75];
        for (const c of classes) for (const s of scores) for (const b of bars) {
            expect(bandLabelFor(c, undefined, s, b), `${c} ${s} ${b}`).toBe(bandLabelOf(c, s, b));
        }
    });

    it('Marcus-shaped (Baseline, 0 against 72) reads Low match; Priya-shaped (40) stays Partial match', () => {
        expect(bandLabelFor('Baseline', 'Partial match', 0, 72)).toBe('Low match');
        expect(bandLabelFor('Baseline', 'Partial match', 40, 72)).toBe('Partial match');
        expect(bandLabelFor('P0', 'Strong match', 95, 72)).toBe('Strong match');
    });

    it('overrides a stale stored "Partial match" label, since the label is a function of the numbers', () => {
        expect(headlineScoreOf({ p0Score: 0, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72 }).bandLabel).toBe('Low match');
    });

    it('without a score or a bar the server label (or the code) is used, as before', () => {
        expect(bandLabelFor('Baseline', 'Partial match (server wording)')).toBe('Partial match (server wording)');
        expect(bandLabelFor('Baseline', null, 0, null)).toBe('Partial match');
        expect(headlineScoreOf({ p0Score: 0, band: 'Baseline' }).bandLabel).toBe('Partial match');
    });

    it('the toast text, the ring name and the band colour all follow the label', () => {
        const h = headlineScoreOf({ p0Score: 0, band: 'Baseline', bandLabel: 'Partial match', p0Threshold: 72 });
        expect(headlineText(h)).toBe('ATS 0% · Low match');
        expect(headlineLabel(h)).toBe('ATS score 0%, Low match, threshold 72');
        expect(bandToneOf(h)).toBe('Reject');
        expect(bandToneOf(headlineScoreOf({ p0Score: 40, band: 'Baseline', p0Threshold: 72 }))).toBe('Baseline');
        expect(bandToneOf(headlineScoreOf({ p0Score: 90, band: 'P0', p0Threshold: 72 }))).toBe('P0');
    });
});
