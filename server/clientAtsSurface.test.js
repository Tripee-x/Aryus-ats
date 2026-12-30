/**
 * Locks on the recruiter-facing ATS screens in client/, run from the server suite.
 *
 * The client has its own vitest suite (client/src) for how components
 * render. These checks live here because they follow the server's own output through to
 * the client code that reads it, or are about the client source as a whole.
 *
 * There are two kinds of assertion, and the difference matters when one fails:
 *
 *   Behaviour: components/ats/atsDisplay.js is pure ESM with no imports, so it is
 *   loaded and called for real. That covers the server builder, the stored JSON and
 *   the client reader that the cards are drawn from.
 *
 *   Structure: the .jsx cannot be rendered here, because the server CI job installs
 *   neither React nor client/node_modules. The JSX is read as source and checked for a
 *   property: a slot that must not exist, a module that must be the only one of its
 *   kind, a column spec that must add up. These do not prove a pixel, but they fail
 *   when a component is copied or a layout rule is reverted.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');

const CLIENT = path.join(__dirname, '..', 'client', 'src');
const read = (...parts) => fs.readFileSync(path.join(CLIENT, ...parts), 'utf8');

// Every structural claim below is about code, so comments are removed first: a comment
// that quotes a class name or a sentence must not count as the component using it.
const codeOnly = (source) => source
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join('\n');

// One declaration or one JSX block, from its opening to its matching brace.
// Anchoring on whatever declaration happens to follow would make these tests
// fail on a reordering, which is not what any of them are about.
const bodyOf = (source, anchor) => {
    const start = source.indexOf(anchor);
    assert.notEqual(start, -1, `could not find ${JSON.stringify(anchor)}`);
    // The brace the block hangs off: the last one in the anchor, or — when the
    // anchor is a condition partway into a JSX expression — the nearest one
    // before it.
    const local = anchor.lastIndexOf('{');
    const open = local === -1 ? source.lastIndexOf('{', start) : start + local;
    assert.notEqual(open, -1, `no opening brace for ${JSON.stringify(anchor)}`);
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}' && (depth -= 1) === 0) return source.slice(open, i + 1);
    }
    assert.fail(`${JSON.stringify(anchor)} is never closed`);
};

const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (
    entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
));
const clientSources = () => filesUnder(CLIENT).filter((f) => /\.jsx?$/.test(f));

// ── A card that shows a finding never claims there is nothing to show ────────
//
// An empty Pros list would fall back to FindingList's default, "No verified strengths
// recorded.", even beneath a real flagged concern. The server contract is locked in
// utils/advancedAtsDisplay.test.js; these two are the rest of the path.

test('the breakdown the server writes for a flagged candidate reaches the cards whole, with no strengths list invented for the risk card', async () => {
    const { buildAdvancedAtsBreakdown } = require('./utils/advancedAtsDisplay');
    const atsDisplay = await import(url.pathToFileURL(path.join(CLIENT, 'components', 'ats', 'atsDisplay.js')).href);

    const breakdown = buildAdvancedAtsBreakdown(
        {
            id: 'score-1', p0Score: 71, mustHaveCredit: 0.5,
            summaryJson: {
                reason: 'Held for a human read.', whyStrong: ['Owned the settlement service.'], whyCautious: [],
                redFlags: [{ note: 'Total experience is 1.7 years across three roles.', quote: 'Product Manager, 2023 - 2024' }], mustHaves: [], keyPoints: [],
            },
            resumeQualityJson: { ambiguities: [] }, lensJson: null,
        },
        [],
        { career_gaps_months: [{ after_role: 'PM @ A', before_role: 'PM @ B', gap_months: 9 }], education_gap_months: [] },
    );

    // The row stores the breakdown as a JSON string; the page reads it back.
    const stored = atsDisplay.parseStoredJSON(JSON.stringify(breakdown), {});
    const display = atsDisplay.buildATSReviewDisplay(stored, [], [], [], 71);

    // A true here renders "This score was created before detailed HR and
    // Technical findings were enabled" over a breakdown that has them.
    assert.equal(display.needsDetailedReview, false);
    assert.deepEqual(stored.hr.flags, ['Total experience is 1.7 years across three roles.']);
    assert.deepEqual(stored.hr.timeline.careerGaps, ['9-month gap between PM @ A and PM @ B']);
    assert.deepEqual(display.hr.pros, [], 'no strengths are synthesised for a risk card on the way through');
    assert.equal(display.hr, stored.hr, 'a complete advanced breakdown is passed through, not re-derived from skill lists');
});

test('the risk card has no strengths slot at all — the sentence cannot render because there is nothing to render it', () => {
    const source = codeOnly(read('components', 'ats', 'AtsAssessment.jsx'));

    const riskCard = bodyOf(source, 'export function RiskChecksCard({ hr }) {');
    assert.doesNotMatch(riskCard, /FindingList/, 'a Pros/Concerns FindingList pair on this card is the defect itself');
    assert.doesNotMatch(riskCard, /Pros/);
    assert.doesNotMatch(riskCard, /\bpros\b/, 'the card must not read hr.pros — that list could only say "no red flags"');
    assert.match(riskCard, /v\.flags\.length \?/, 'it renders what was found');
    assert.match(riskCard, /timeline\.length \?/);

    // The one sentence on this card that asserts an absence is its badge, and it
    // is derived from the findings rather than from anything the score says, so
    // "Nothing flagged" cannot sit above a flag or a gap.
    assert.match(riskCard, /const total = v\.flags\.length \+ timeline\.length;/);
    assert.match(riskCard, /total === 0 \? 'Nothing flagged' : `\$\{total\} flagged`/);
    assert.match(riskCard, /\.\.\.v\.ambiguities\.map[\s\S]*\.\.\.v\.careerGaps\.map[\s\S]*\.\.\.v\.educationGaps\.map/,
        'every finding the timeline holds has to be in the count, or the badge under-reports it');

    // The advanced branch draws the risk card, not a second review card whose
    // empty Pros list is the sentence.
    const advanced = bodyOf(source, "atsBreakdown?.engine === 'advanced' && (");
    assert.match(advanced, /<RiskChecksCard hr=\{atsBreakdown\.hr\} \/>/);
    assert.equal(advanced.match(/<ATSReviewCard/g).length, 1, 'one review card on the advanced path; the second one is the risk card');
    // The sentence is the server's (technical.prosEmptyText says why the list is empty); this one is only the fallback for a payload
    // that carries none.
    assert.match(advanced, /prosEmptyText=\{[^}]*Nothing the engine could verify as a strength\./,
        'and the one review card left says what an empty strengths list means, in its own words');
    // If the server puts a sentence inside technical.pros rather than leaving the list
    // empty, FindingList takes the non-empty branch and prints it as a green bullet. Pinned
    // here is the contract the card is written to; the array is the server's to fill.

    // The sentence is right for legacy scores, whose Technical/HR split genuinely
    // is skill-match / consistency-check. It could reach the advanced path only
    // through a caller that forgot prosEmptyText, so its one permitted home is
    // pinned: the default of an overridable prop.
    const occurrences = source.match(/No verified strengths recorded\./g) || [];
    assert.equal(occurrences.length, 1, 'exactly one home for this sentence');
    assert.match(source, /emptyText=\{prosEmptyText \|\| 'No verified strengths recorded\.'\}/);
});

// ── One rubric screen and one assessment, mounted twice ──────────────────────
//
// The admin and company portals share one rubric screen and one set of assessment
// cards. A copy per portal drifts, so what is locked is that there is only one of each.

test('both portals mount the same rubric screen, from one module', () => {
    // The route table is in App.jsx, or in AppShell.jsx once the marketing pages load apart from it.
    const shell = ['AppShell.jsx', 'App.jsx'].find((f) => fs.existsSync(path.join(CLIENT, f)));
    const app = codeOnly(read(shell));

    const routeFor = (routePath) => {
        const line = app.split('\n').find((l) => l.includes(`path="${routePath}"`));
        assert.ok(line, `no route for ${routePath}`);
        return line;
    };
    const componentIn = (line) => {
        const m = line.match(/<(\w+) \/>/);
        assert.ok(m, `no leaf component in: ${line.trim()}`);
        return m[1];
    };

    const admin = componentIn(routeFor('/admin/jobs/:id/rubric'));
    const company = componentIn(routeFor('/company/jobs/:id/rubric'));
    assert.equal(company, admin, 'a second component here is a second rubric screen to keep in step');

    // One import, therefore one module — a copy would need its own.
    // Imported directly, or on first visit.
    const imports = [...app.matchAll(new RegExp(`^(?:import ${admin} from |const ${admin} = .*import\\()'([^']+)'`, 'gm'))].map((m) => m[1]);
    assert.equal(imports.length, 1, `${admin} is imported from ${imports.length} places`);
    const screen = path.join(CLIENT, `${imports[0].replace(/^\.\//, '')}.jsx`);
    assert.ok(fs.existsSync(screen), `${imports[0]} does not resolve under client/src`);
    assert.match(fs.readFileSync(screen, 'utf8'), new RegExp(`export default function ${admin}\\(`));

    // Same screen, both portals: the sidebar and the back-link are chosen from
    // the path, so there is nothing per-portal left to fork over.
    const page = codeOnly(fs.readFileSync(screen, 'utf8'));
    assert.match(page, /pathname\.startsWith\('\/company'\)/);
});

test('both candidate pages render the one assessment component, and neither keeps a copy of its cards', () => {
    const SHARED = 'components/ats/AtsAssessment';
    const CARDS = ['ATSFirstRoundScoresSection', 'ATSReviewCard', 'RiskChecksCard', 'FindingList'];

    for (const card of CARDS) {
        const declaring = clientSources().filter((f) => (
            new RegExp(`^(export )?function ${card}\\(`, 'm').test(fs.readFileSync(f, 'utf8'))
        ));
        assert.deepEqual(
            declaring.map((f) => path.relative(CLIENT, f).replace(/\\/g, '/')),
            [`${SHARED}.jsx`],
            `${card} is declared in more than one place — that is the drift this commit removed`,
        );
    }

    for (const page of ['pages/admin/CandidateDetailPage.jsx', 'pages/company/CompanyCandidateDetailPage.jsx']) {
        const source = read(...page.split('/'));
        const imported = source.match(new RegExp(`^import \\{([^}]+)\\} from '[./]*${SHARED}';$`, 'm'));
        assert.ok(imported, `${page} does not import the shared assessment`);
        assert.ok(imported[1].includes('ATSFirstRoundScoresSection'), `${page} must render the shared section`);
        assert.match(source, new RegExp(`^import \\{[^}]+\\} from '[./]*components/ats/atsDisplay';$`, 'm'),
            `${page} must read a stored breakdown through the shared helpers, not its own`);
    }
});

// ── The applicants table fits a laptop ──────────────────────────────────────
//
// Beside the sidebar a 1366px screen leaves about 1060px, so pixel minimums on every
// column would push the last ones off the edge.
//
// Whether a table overflows is a measurement, and this suite has no browser to make
// one. A snapshot of the markup would assert the markup, not the fit. What is locked
// instead is the property that makes it fit: column shares that sum to the container,
// and no pixel minimum anywhere below the table element.

test('the applicants table is laid out in shares of its container, with no pixel minimum on any cell', () => {
    const source = codeOnly(read('components', 'ats', 'ApplicantsTable.jsx'));

    const cols = source.match(/const COLS = \[([\s\S]*?)\];/);
    assert.ok(cols, 'no COLS share table');
    const shares = [...cols[1].matchAll(/\['(\w+)',\s*(\d+)\]/g)].map((m) => [m[1], Number(m[2])]);
    assert.equal(
        shares.reduce((sum, [, pct]) => sum + pct, 0), 100,
        `column shares sum to ${shares.reduce((s, [, p]) => s + p, 0)}%, so the row is not exactly as wide as its container`,
    );

    const tableTag = source.match(/<table className="([^"]+)"/);
    assert.ok(tableTag, 'no table element');
    assert.match(tableTag[1], /\btable-fixed\b/, 'without table-fixed the browser widens the row to fit the content');
    assert.match(tableTag[1], /\bw-full\b/);

    // Every column needs a share for table-fixed to place it; a header added
    // without one falls back to auto width and the fit goes with it.
    const colElements = [...source.matchAll(/<col key=/g)].length;
    assert.equal(colElements, 1, 'the <col> elements are generated from COLS, one per share');
    assert.equal([...source.matchAll(/<th /g)].length, shares.length,
        `${shares.length} shares for ${[...source.matchAll(/<th /g)].length} header cells`);

    // The one pixel minimum left is the table's own scroll floor. Ten columns
    // cannot honestly fit a tablet; every laptop is above this.
    const minimums = [...source.matchAll(/min-w-\[(\d+)px\]|minWidth/g)];
    assert.equal(minimums.length, 1, `${minimums.length} pixel minimums — per-column minimums are what pushed the row wider than the screen`);
    assert.ok(Number(minimums[0][1]) <= 900, `the table floor is ${minimums[0][1]}px; a 1366px laptop leaves about 1060px beside the sidebar`);
    assert.ok(source.slice(0, minimums[0].index).endsWith('<table className="w-full '),
        'the surviving minimum belongs to the table, not to a cell');
});

test('one applicants table serves both portals — neither page carries a table of its own', () => {
    const declaring = clientSources().filter((f) => /^export default function ApplicantsTable\(/m.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(declaring.map((f) => path.relative(CLIENT, f).replace(/\\/g, '/')), ['components/ats/ApplicantsTable.jsx']);

    for (const page of ['pages/admin/ApplicantsPage.jsx', 'pages/company/CompanyApplicantsPage.jsx']) {
        const source = read(...page.split('/'));
        assert.match(source, /^import ApplicantsTable from '[./]*components\/ats\/ApplicantsTable';$/m, `${page} must use the shared table`);
        assert.doesNotMatch(codeOnly(source), /<table/, `${page} has a table of its own, which is how the two drifted apart`);
    }
});

// ── Re-score says it is running, then says what happened ────────────────────
//
// Re-scoring is a 10-25s model call, and a rerun can land on the same number. Without a
// loading state and a result message it looks like a click that did nothing. The server
// half of this is locked in controllers/atsRescoreOutcome.test.js; these are the two
// things a user sees.

test('the re-score button shows it is running and cannot be clicked twice', () => {
    const source = codeOnly(read('components', 'ats', 'AtsAssessment.jsx'));
    const button = bodyOf(source, '{canRescoreAts && (');

    assert.match(button, /disabled=\{rescoring\}/);
    assert.match(button, /aria-busy=\{rescoring\}/);
    assert.match(button, /\{rescoring\s*\n?\s*\?/, 'the label has to change while it runs, or a 25s call reads as a dead button');
    assert.match(button, /icon=\{faSpinner\} spin/);
});

test('both portals report the outcome of a re-score — the number on success, the reason on refusal', () => {
    for (const [page, rubricRoute] of [
        ['pages/admin/CandidateDetailPage.jsx', '/admin/jobs/'],
        ['pages/company/CompanyCandidateDetailPage.jsx', '/company/jobs/'],
    ]) {
        const handler = bodyOf(codeOnly(read(...page.split('/'))), 'const handleRescore = async () => {');

        assert.match(handler, /setRescoring\(true\)/, `${page}: nothing tells the user it started`);
        assert.match(handler, /\} finally \{\s*\n\s*setRescoring\(false\);/, `${page}: a thrown request would leave the button spinning forever`);

        // Success: the three fields controllers/atsRescoreOutcome.test.js pins on
        // the 200 body. "Re-scored." alone would make a stable rerun look like a
        // no-op. Both portals build that message in one shared helper
        // (client/src/utils/rescore.js, which also says when nothing changed and
        // asks before a forced read); the handler has to use it.
        assert.match(handler, /rescoreApplication\(/, `${page}: the re-score must go through the shared helper`);
        const helper = codeOnly(read('utils', 'rescore.js'));
        assert.match(helper, /scored\.status === 'scored'/, 'the success toast has to distinguish a score from a non-score');
        assert.match(helper, /scored\.overallScore/);
        assert.match(helper, /scored\.classification/);

        // Refusal: the reason, and the screen that fixes it.
        assert.match(handler, /body\.code === 'RUBRIC_NOT_FROZEN'/, `${page}: an unfrozen rubric must be refused out loud`);
        assert.match(handler, /body\.hasDraft \?/, `${page}: "finalise the draft" and "set one up" are different instructions`);
        assert.match(handler, new RegExp(`navigate\\(\`${rubricRoute}`), `${page}: the refusal must open this portal's own rubric screen`);

        // Both outcomes, not just the happy one.
        const toasts = handler.match(/\btoast\(/g) || [];
        assert.ok(toasts.length >= 3, `${page}: ${toasts.length} toasts — success, refusal and failure all have to say something`);
    }
});
