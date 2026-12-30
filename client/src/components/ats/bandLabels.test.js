/* global process */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
    BAND_LABELS, VERDICT_STATE_LABELS, REQUIREMENT_NOT_MET_TEXT, bandLabelFor, readReviewNote, reviewNoteText,
    requirementReasonsOf, verdictStateOf, secondOpinionReasonText, headlineScoreOf, headlineText, headlineLabel, atsTabBadge,
    TIER_LABELS, tierOfRule, tierLabelOfRule, INTERVIEW_PROBE_PREFIX, probeText, probeQuestionOf,
    isYearsRule, isYearsCriterion, withoutPartialClause, yearsCriterionText, riskVerdictOf,
} from './atsDisplay';

// The ATS recommends and HR decides, so no screen prints "Reject" (docs/ATS_SCORING_STRATEGY.md §1-2).
// The server sends `bandLabel` with every headline; this file pins the client's fallback for an old
// payload that lacks it, and the drift guard that keeps that fallback the same words as the server's.

// vitest runs from client/ (npm test); the repo root also works.
const serverPath = (relative) => {
    const tail = ['server', 'services', 'screening', relative];
    const found = [resolve(process.cwd(), '..', ...tail), resolve(process.cwd(), ...tail)].find(existsSync);
    if (!found) throw new Error(`server/services/screening/${relative} not found from ${process.cwd()}`);
    return found;
};
const serverFile = (relative) => readFileSync(serverPath(relative), 'utf8');
// displayVocabulary.js is the server's one vocabulary module (dependency-free apart from
// headlineScore.js), so it is loaded for real rather than parsed: the mirror is compared with
// the values the server actually prints.
const serverVocabulary = () => createRequire(import.meta.url)(serverPath('displayVocabulary.js'));

describe('the client mirror of the server band labels', () => {
    // displayVocabulary.js is where the server's display words live; it re-exports headlineScore's
    // BAND_LABELS by reference.
    it('is word for word the server displayVocabulary BAND_LABELS', () => {
        expect(BAND_LABELS).toEqual({ ...serverVocabulary().BAND_LABELS });
    });

    it('carries the server displayVocabulary verdict-state words, and no others', () => {
        expect(VERDICT_STATE_LABELS).toEqual({ ...serverVocabulary().VERDICT_STATE_LABELS });
        const shown = new Set(Object.values(VERDICT_STATE_LABELS));
        for (const word of ['pass', 'partial', 'fail', 'needs_review', 'Needs checking', 'Not checked', null]) {
            expect(shown.has(verdictStateOf(word).label), String(word)).toBe(true);
        }
    });

    it('is word for word the server BAND_LABELS (headlineScore.js read as text)', () => {
        const source = serverFile('headlineScore.js');
        const block = source.match(/const BAND_LABELS = Object\.freeze\(\{([\s\S]*?)\}\);/);
        expect(block, 'BAND_LABELS block not found in headlineScore.js').not.toBeNull();
        const server = Object.fromEntries([...block[1].matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
        expect(Object.keys(server).sort()).toEqual(['Baseline', 'P0', 'Reject']);
        expect(BAND_LABELS).toEqual(server);
    });

    it('says "Low match" for the stored Reject code, never the code itself', () => {
        expect(BAND_LABELS).toEqual({ P0: 'Strong match', Baseline: 'Partial match', Reject: 'Low match' });
    });

    it('carries the same requirement-not-met words as the server reason label (reviewReasons.js)', () => {
        const source = serverFile('reviewReasons.js');
        const label = source.match(/\[REVIEW_REASON\.REQUIREMENT_NOT_MET\]:\s*'([^']+)'/);
        expect(label, 'REQUIREMENT_NOT_MET label not found in reviewReasons.js').not.toBeNull();
        // "a hard requirement was not met; score lowered, the recruiter decides"
        const words = (s) => s.toLowerCase().replace(/^requirement not met:\s*/, '').replace(/[.;,]/g, '').trim();
        expect(words(REQUIREMENT_NOT_MET_TEXT)).toBe(words(label[1]));
    });
});

describe('bandLabelFor', () => {
    it('prefers the label the server sent over the code', () => {
        expect(bandLabelFor('Reject', 'Low match')).toBe('Low match');
        expect(bandLabelFor('P0', 'Strong match')).toBe('Strong match');
        // The server's word wins even when the mirror would say something else.
        expect(bandLabelFor('Baseline', 'Partial match (server wording)')).toBe('Partial match (server wording)');
    });

    it('falls back to the mirror when an old payload has no bandLabel', () => {
        expect(bandLabelFor('P0')).toBe('Strong match');
        expect(bandLabelFor('Baseline', null)).toBe('Partial match');
        expect(bandLabelFor('Reject', '')).toBe('Low match');
    });

    it('never prints a Reject word, even if a stale label carries one', () => {
        expect(bandLabelFor('Reject', 'Rejected')).toBe('Low match');
        expect(bandLabelFor('Reject', 'Reject')).toBe('Low match');
    });

    it('is null for an unknown or missing band with no label', () => {
        expect(bandLabelFor(null)).toBeNull();
        expect(bandLabelFor('Mystery')).toBeNull();
    });
});

describe('headlineScoreOf carries the label and the pre-requirement score', () => {
    it('reads bandLabel from the payload, falling back to the mirror', () => {
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject', bandLabel: 'Low match' }).bandLabel).toBe('Low match');
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject' }).bandLabel).toBe('Low match');
        expect(headlineScoreOf({ p0Score: 80, band: 'P0' }).bandLabel).toBe('Strong match');
    });

    it('finds the rubric score before the requirement wherever the payload keeps it', () => {
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject', realizedScore: 7 }).realizedScore).toBe(7);
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject', recruiterSummary: { scoreBasis: { realized: 6.6 } } }).realizedScore).toBe(6.6);
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject', scoreMetricsJson: { realized_score: 8 } }).realizedScore).toBe(8);
        expect(headlineScoreOf({ p0Score: 2, band: 'Reject' }).realizedScore).toBeNull();
    });

    it('the headline number is p0Score, on every helper', () => {
        const source = { engine: 'advanced', p0Score: 23, band: 'Reject', p0Threshold: 75 };
        const h = headlineScoreOf(source, 41);
        expect(h.p0Score).toBe(23);
        expect(headlineText(h)).toBe('ATS 23% · Low match');
        expect(atsTabBadge(source, 41)).toBe('23%');
        expect(headlineLabel(h)).toBe('ATS score 23%, Low match, threshold 75');
    });
});

describe('reading stored review notes in today\'s words', () => {
    it('rewrites the older machine-rejection sentences', () => {
        expect(readReviewNote('This is a machine-generated rejection; a human must confirm it before it stands.')).toBe(REQUIREMENT_NOT_MET_TEXT);
        expect(readReviewNote('Automatically rejected: a computed requirement failed (for example years of experience), full coverage.')).toBe(REQUIREMENT_NOT_MET_TEXT);
    });

    it('leaves current wording alone', () => {
        const note = 'Requirement not met: 7+ years of experience (5.1 vs 7). Score lowered; the recruiter decides.';
        expect(readReviewNote(note)).toBe(note);
        expect(readReviewNote('Evidence quote for Docker was not found in the resume.')).toBe('Evidence quote for Docker was not found in the resume.');
    });

    it('maps the legacy machine_reject code record to the requirement wording', () => {
        expect(reviewNoteText({ code: 'machine_reject', detail: 'Automatic rejection: a computed requirement failed' })).toBe(REQUIREMENT_NOT_MET_TEXT);
        expect(reviewNoteText({ code: 'requirement_not_met' })).toBe(REQUIREMENT_NOT_MET_TEXT);
        expect(reviewNoteText({ code: 'weak_quote_trace', detail: 'Loosely traced.' })).toBe('Loosely traced.');
        expect(reviewNoteText('plain string')).toBe('plain string');
        expect(reviewNoteText(null)).toBe('');
    });
});

describe('requirementReasonsOf', () => {
    const lowMatch = { p0Score: 2, band: 'Reject' };

    it('is empty for a band that did not miss a requirement', () => {
        expect(requirementReasonsOf({ p0Score: 80, band: 'P0', mustHaves: [{ label: 'x', status: 'Not met' }] })).toEqual([]);
        expect(requirementReasonsOf({ p0Score: 60, band: 'Baseline' })).toEqual([]);
    });

    it('uses the pipeline note (observed vs required) when the payload carries it', () => {
        const note = 'Requirement not met: 7+ years of experience (role dates show 5.1). Score lowered; the recruiter decides.';
        expect(requirementReasonsOf({ ...lowMatch, reviewNeeded: [note, 'Something else'] })).toEqual([note]);
        expect(requirementReasonsOf({ ...lowMatch, recruiterSummary: { reviewNeeded: [note] } })).toEqual([note]);
    });

    it('prefers requirementNotes (the card states the sentence once, not in the review notes) and keeps the why-queued note apart', () => {
        const note = 'Requirement not met: 7+ years of experience (5.2 years vs 7 required). Score lowered; the recruiter decides.';
        expect(requirementReasonsOf({ ...lowMatch, requirementNotes: [note], reviewNeeded: ['Sent for review: the shortfall is narrow.'] })).toEqual([note]);
        expect(requirementReasonsOf({ ...lowMatch, recruiterSummary: { requirementNotes: [note], reviewNeeded: [] } })).toEqual([note]);
        // Nothing more specific stored: still names the miss.
        expect(requirementReasonsOf({ ...lowMatch, requirementNotes: [], reviewNeeded: ['Sent for review: the shortfall is narrow.'] })).toEqual([REQUIREMENT_NOT_MET_TEXT]);
    });

    it('reads an old stored note in the new words', () => {
        expect(requirementReasonsOf({ ...lowMatch, recruiterSummary: { reviewNeeded: ['This is a machine-generated rejection; a human must confirm it before it stands.'] } }))
            .toEqual([REQUIREMENT_NOT_MET_TEXT]);
    });

    it('falls back to the mandatory checks that were not met', () => {
        expect(requirementReasonsOf({ ...lowMatch, mustHaves: [
            { label: '7+ years of experience', status: 'Not met' },
            { label: 'Has a degree', status: 'Met' },
        ] })).toEqual(['Requirement not met: 7+ years of experience']);
    });

    it('still names the miss when the payload has nothing more specific', () => {
        expect(requirementReasonsOf(lowMatch)).toEqual([REQUIREMENT_NOT_MET_TEXT]);
    });
});

describe('secondOpinionReasonText', () => {
    // The pipeline stores its near-threshold trigger as "computed P0 score N sits within M points of the T
    // threshold" (secondOpinionRates.js matches that prefix, so the stored text stays). The screen must
    // not print it as stored: "P0" is a rubric tier name, never an outcome word
    // (docs/ATS_SCORING_STRATEGY.md §2).
    it('reads the stored near-threshold reason in display words', () => {
        expect(secondOpinionReasonText('computed P0 score 71 sits within 12 points of the 75 threshold'))
            .toBe('computed match score 71 sits within 12 points of the 75 strong-match threshold');
    });
    it('leaves every other reason as it was', () => {
        expect(secondOpinionReasonText('first pass was low confidence')).toBe('first pass was low confidence');
        expect(secondOpinionReasonText(null)).toBe('');
    });
});

describe('verdictStateOf: three states, plus undecided', () => {
    it.each([
        ['pass', 'met', 'Met'],
        ['Met', 'met', 'Met'],
        ['partial', 'partial', 'Partly met'],
        ['Partial', 'partial', 'Partly met'],
        ['Partly met', 'partial', 'Partly met'],
        ['fail', 'not_met', 'Not met'],
        ['Not met', 'not_met', 'Not met'],
        // A verdict nobody decided reads "Not assessed", as on the PDF and the recruiter card
        // (displayVocabulary.stateOfVerdict; docs/ATS_SCORING_STRATEGY.md §3 lists the words).
        ['needs_review', 'not_assessed', 'Not assessed'],
        ['Needs checking', 'not_assessed', 'Not assessed'],
        ['Not assessed', 'not_assessed', 'Not assessed'],
        ['Not checked', 'not_assessed', 'Not assessed'],
        [null, 'not_assessed', 'Not assessed'],
        ['', 'not_assessed', 'Not assessed'],
    ])('%s -> %s (%s)', (input, key, label) => {
        expect(verdictStateOf(input)).toEqual({ key, label });
    });
});

// The rule tiers a recruiter reads are displayVocabulary.js TIER_LABELS, the same words the PDF uses.
describe('the client mirror of the server rule-tier words', () => {
    it('is word for word the server displayVocabulary TIER_LABELS', () => {
        expect(TIER_LABELS).toEqual({ ...serverVocabulary().TIER_LABELS });
    });

    it('tierOfRule and tierLabelOfRule agree with the server for every rule shape', () => {
        const server = serverVocabulary();
        const shapes = [
            { type: 'p0' }, { type: 'baseline' }, { type: 'baseline', hard_filter: true }, { type: 'baseline', hardFilter: true },
            { type: 'baseline', hardFilter: false }, { type: 'red_flag' }, { type: 'interview_probe' }, { type: 'INTERVIEW_PROBE' },
            { type: 'mystery' }, {}, null, undefined,
        ];
        for (const rule of shapes) {
            expect(tierOfRule(rule), JSON.stringify(rule)).toBe(server.tierOfRule(rule));
            expect(tierLabelOfRule(rule), JSON.stringify(rule)).toBe(server.tierLabelOfRule(rule));
        }
    });

    it('never prints the retired tier words', () => {
        const words = Object.values(TIER_LABELS).join(' | ');
        expect(words).not.toMatch(/critical signal|must-have|mandatory|\bP0\b/i);
    });
});

describe('the client mirror of the server interview-probe line', () => {
    it('carries the same prefix', () => {
        expect(INTERVIEW_PROBE_PREFIX).toBe(serverVocabulary().INTERVIEW_PROBE_PREFIX);
    });

    it('builds the same line and question as the server for the shapes a rule row can have', () => {
        const server = serverVocabulary();
        const questions = [
            'What tradeoffs did you make when you adopted Kafka?',
            'Probe in interview: What broke and what did you try?',
            '  probe in the interview - Why Postgres?  ',
            '', null, undefined,
        ];
        for (const q of questions) expect(probeText(q), String(q)).toBe(server.probeText(q));
        const rules = [
            { question: 'What did you try first?', description: 'ignored' },
            { description: 'Ask what failed. PARTIAL if: they name one attempt. FAILS if: none.' },
            { label: 'Only a label' },
            { description: '' }, {}, null,
        ];
        for (const rule of rules) expect(probeQuestionOf(rule), JSON.stringify(rule)).toBe(server.probeQuestionOf(rule));
    });
});

// A years-of-experience requirement is Met or Not met. Nothing on screen offers partial credit for
// years, so the PARTIAL clause a compiled rule may still carry in older stored text is never shown for
// a years rule.
describe('years requirements are shown without a partial state', () => {
    const description = 'work_experience shows 5-7 years of backend engineering. PASSES: 5 to 7 years. PARTIAL if: 4 to 5 years. FAILS if: under 4 years.';

    it('strips the PARTIAL clause and keeps the pass and fail anchors', () => {
        const out = withoutPartialClause(description);
        expect(out).not.toMatch(/partial/i);
        expect(out).toMatch(/PASSES: 5 to 7 years/);
        expect(out).toMatch(/FAILS if: under 4 years/);
    });

    it('strips an inline parenthesised partial and a trailing one', () => {
        expect(withoutPartialClause('7+ years of experience (PARTIAL if 5-7 years)')).toBe('7+ years of experience');
        expect(withoutPartialClause('7+ years of experience. PARTIAL if 5-7 years.')).not.toMatch(/partial/i);
        expect(withoutPartialClause('No such clause here.')).toBe('No such clause here.');
        expect(withoutPartialClause(null)).toBe('');
    });

    it('knows a years rule from its predicate', () => {
        expect(isYearsRule({ predicate: { type: 'min_years', value: 7 } })).toBe(true);
        expect(isYearsRule({ predicate: { type: 'min_years', field: 'total_experience_years', value: 7 } })).toBe(true);
        expect(isYearsRule({ predicate: { type: 'range', field: 'total_experience_years', min: 5, max: 7 } })).toBe(true);
        expect(isYearsRule({ predicate: { type: 'range', field: 'education_to_career_gap_months', max: 12 } })).toBe(false);
        expect(isYearsRule({ predicate: { type: 'recency', field: 'x' } })).toBe(false);
        expect(isYearsRule({ predicate: null })).toBe(false);
        expect(isYearsRule(null)).toBe(false);
    });

    it('knows a computed years criterion from its text when no predicate is available (the audit table)', () => {
        expect(isYearsCriterion('7+ years of experience', 'deterministic')).toBe(true);
        expect(isYearsCriterion('Hands-on backend engineering career, 5-7 years', 'deterministic')).toBe(true);
        // A model-read rule that mentions years is graded by the scorer; its text is not touched.
        expect(isYearsCriterion('Shows 3 years of Docker', 'llm')).toBe(false);
        expect(isYearsCriterion('Has a degree', 'deterministic')).toBe(false);
    });

    it('yearsCriterionText only rewrites a years rule', () => {
        expect(yearsCriterionText(description, true)).not.toMatch(/partial/i);
        expect(yearsCriterionText(description, false)).toBe(description);
    });
});

// A risk check that did not fire is never a concern. On a risk check's audit row the stored verdict
// means "the pattern was found" (pass) or "was not found" (fail), so Met / Not met would read the
// wrong way round.
describe('riskVerdictOf: a risk check verdict reads the right way round', () => {
    it.each([
        ['pass', 'found', 'Found'],
        ['fail', 'clear', 'Not found'],
        ['partial', 'possible', 'Partly found'],
        ['needs_review', 'not_assessed', 'Not assessed'],
        [null, 'not_assessed', 'Not assessed'],
    ])('%s -> %s (%s)', (verdict, key, label) => {
        expect(riskVerdictOf(verdict)).toEqual({ key, label });
    });
});
