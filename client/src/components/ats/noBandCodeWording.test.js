/* global process */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The ATS recommends and HR decides, so no screen prints the stored band code (P0 / Baseline / Reject)
// or tells a recruiter a candidate is "out", "below the bar" or "automatically rejected"
// (docs/ATS_SCORING_STRATEGY.md §1-2). Words for a band come from atsDisplay.js bandLabelFor; the code
// only picks a colour. A person's own Reject button/status is a different thing and is not matched
// here. This scans every non-test source file in the client, so a new screen that prints the code
// fails here rather than in front of a recruiter.
const SRC = resolve(process.cwd(), 'src');

const sourceFiles = (dir) => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name) ? [full] : [];
});

const FORBIDDEN = [
    [/Below the bar|Meets the bar/, 'an outcome phrase the server no longer sends'],
    [/candidate is out\b/i, 'a mandatory miss does not put anyone out; it lowers the score'],
    [/rule (?:someone|anyone) out|ruled out automatically|no candidate can be ruled out/i, 'the ATS never rules anyone out'],
    [/machine[- ]generated rejection|automatically rejected/i, 'the ATS never rejects'],
    // The rule-tier words are displayVocabulary.js TIER_LABELS (Hard requirement / Essential / Core signal
    // / Risk check / Interview probe). "Must-have" is not one of them: it could mean a graded Essential or
    // a hard requirement. A job-form question's own "Must-have for the role" is a different thing and is
    // not matched.
    [/Critical signal|Mandatory for this role|Must-haves(?:\s+evidenced)?\s*:|>\s*Mandatory\s*</, 'a rule tier printed in words the report and the recruiter card retired; use TIER_LABELS'],
    [/computed from dates/, 'a rule the engine calculates is not always computed from dates; say "calculated by rule"'],
    // A band or classification code rendered as JSX text: {h.band}, {row.classification}, {x.band || '...'}
    [/>\s*\{[\w.?]*\b(?:band|classification)\b\s*(?:\|\|[^}]*)?\}\s*</, 'a band code printed as text; use bandLabelFor'],
    [/\{[\w.?]*\bclassification\}\s*·/, 'a band code printed as text; use bandLabelFor'],
];

describe('no client screen prints a band code or an auto-reject outcome', () => {
    const files = sourceFiles(SRC);

    it('finds the client sources', () => {
        expect(files.length).toBeGreaterThan(20);
    });

    it.each(FORBIDDEN)('%s (%s)', (pattern, why) => {
        const hits = files
            .map((file) => [file, readFileSync(file, 'utf8').split('\n').findIndex((line) => pattern.test(line))])
            .filter(([, index]) => index >= 0)
            .map(([file, index]) => `${file.slice(SRC.length + 1)}:${index + 1}`);
        expect(hits, why).toEqual([]);
    });
});
