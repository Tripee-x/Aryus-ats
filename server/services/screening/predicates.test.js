const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluatePredicate, validatePredicate, isMetaPredicate } = require('./predicates');

// Fixed clock so nothing here depends on the day it runs.
const NOW = new Date(Date.UTC(2026, 7, 15)); // 2026-08

const FACTS = {
    total_experience_years: 7.2,
    skills: ['Go', 'Java', 'PostgreSQL', 'Kafka', 'Pulsar'],
    work_experience: [
        {
            company: 'Harbour Payments',
            role: 'Backend Engineer',
            start_date: '2021-02',
            end_date: 'present',
            description: 'Rewrote the matching engine in Go to handle partial settlement files.',
        },
        {
            company: 'Coastal Financial',
            role: 'Backend Engineer',
            start_date: '2018-08',
            end_date: '2021-01',
            description: 'Built the general-ledger posting service in Java, carrying the pager.',
        },
    ],
    projects: [],
};

const evalIt = (predicate, facts = FACTS, verdictByRule = new Map(), extra = {}) => (
    evaluatePredicate(predicate, facts, { now: NOW, verdictByRule, ...extra })
);

// ── min_years ─────────────────────────────────────────────────────────────────

test('min_years is arithmetic, not an opinion', () => {
    assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 4 }).verdict, 'pass');
    assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 8 }).verdict, 'fail');
    // Exactly at the floor clears it.
    assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 7.2 }).verdict, 'pass');
});

test('a field the parser could not establish is needs_review, NEVER fail', () => {
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 4 }, { ...FACTS, total_experience_years: null });
    assert.equal(out.verdict, 'needs_review');
    assert.match(out.detail, /could not be established/);
});

test('min_years reports the number it compared, so the verdict is auditable', () => {
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 4 });
    assert.equal(out.observed, 7.2);
    assert.match(out.detail, /7\.2/);
    assert.match(out.detail, /4/);
});

// ── range ─────────────────────────────────────────────────────────────────────

test('range catches under-qualification as a fail', () => {
    const out = evalIt({ type: 'range', field: 'total_experience_years', min: 4, max: 8 }, { ...FACTS, total_experience_years: 1.5 });
    assert.equal(out.verdict, 'fail');
});

test('range over the band is MET, with the excess said plainly', () => {
    // A years requirement is a floor: Met or Not met, never partial credit. Being over the band
    // top is not a missed requirement (and a machine must not treat "too experienced" as a miss),
    // so the rule is met and the detail says the candidate is above the band, for the recruiter.
    const out = evalIt({ type: 'range', field: 'total_experience_years', min: 4, max: 8 }, { ...FACTS, total_experience_years: 16 });
    assert.equal(out.verdict, 'pass');
    assert.match(out.detail, /above the 4–8 band/);
    assert.match(out.detail, /minimum is what is required/);
});

test('a range with only a maximum treats the maximum as the requirement', () => {
    const over = evalIt({ type: 'range', field: 'total_experience_years', max: 3 }, { ...FACTS, total_experience_years: 5 });
    assert.equal(over.verdict, 'fail');
    assert.equal(evalIt({ type: 'range', field: 'total_experience_years', max: 3 }, { ...FACTS, total_experience_years: 2 }).verdict, 'pass');
});

test('range never softens a near miss under the minimum, on a graded rule either', () => {
    // 5.2 dated years against a 7-10 band is Not met. So is 6.9 against 7.
    const band = { type: 'range', field: 'total_experience_years', min: 7, max: 10 };
    for (const years of [5.2, 6.9, 6.99, 4.9]) {
        const out = evalIt(band, { ...FACTS, total_experience_years: years }, new Map(), { graded: true });
        assert.equal(out.verdict, 'fail', `${years} years is below 7`);
    }
    assert.equal(evalIt(band, { ...FACTS, total_experience_years: 7 }, new Map(), { graded: true }).verdict, 'pass');
});

test('range passes inside the band', () => {
    assert.equal(evalIt({ type: 'range', field: 'total_experience_years', min: 4, max: 8 }).verdict, 'pass');
});

// ── The detail says where the years came from ─────────────────────────────────
//
// Years come from the role dates when there are any; the detail names which source
// it read, so a recruiter can tell a measurement from a claim.

const DATED = { ...FACTS, total_experience_years: 10.2, total_experience_source: 'role_dates', stated_experience_years: 9 };
const STATED_ONLY = { total_experience_years: 9, total_experience_source: 'stated', stated_experience_years: 9 };

test('min_years detail says the figure is from role dates', () => {
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 7 }, DATED);
    assert.equal(out.verdict, 'pass');
    assert.equal(out.observed, 10.2);
    assert.equal(
        out.detail,
        'total time worked across every role = 10.2 from role dates (all roles, not one discipline), at or above the required 7.'
    );
});

test('min_years detail says the figure is the resume\'s own statement when no role is dated', () => {
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 10 }, STATED_ONLY);
    assert.equal(out.verdict, 'fail');
    assert.equal(
        out.detail,
        'total time worked across every role = 9 as stated in the resume (no role dates), below the required 10.'
    );
});

test('range detail names the source in every branch, and over-band is met', () => {
    const band = { type: 'range', field: 'total_experience_years', min: 7, max: 10 };
    const over = evalIt(band, DATED);
    assert.equal(over.verdict, 'pass');
    assert.equal(
        over.detail,
        'total time worked across every role = 10.2 from role dates (all roles, not one discipline), above the 7–10 band (the minimum is what is required, so this is met).'
    );
    const inside = evalIt(band, STATED_ONLY);
    assert.equal(inside.verdict, 'pass');
    assert.match(inside.detail, /= 9 as stated in the resume \(no role dates\), inside the 7–10 band\.$/);
    const under = evalIt(band, { ...DATED, total_experience_years: 3 });
    assert.equal(under.verdict, 'fail');
    assert.match(under.detail, /= 3 from role dates \(all roles, not one discipline\), below the 7–10 band\.$/);
});

test('a near miss on years is Not met, graded rule or hard filter alike', () => {
    const facts = { ...DATED, total_experience_years: 5.1 };
    for (const graded of [true, false]) {
        const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 7 }, facts, new Map(), { graded });
        assert.equal(out.verdict, 'fail');
        assert.match(out.detail, /= 5\.1 from role dates .*below the required 7\.$/);
    }
    // The synthetic edge: 6.9 against a floor of 7 is a miss, never partial credit.
    assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 7 }, { ...DATED, total_experience_years: 6.9 }, new Map(), { graded: true }).verdict, 'fail');
});

test('fixture resumes, through the production parse path, read their dates at the gate', () => {
    // screeningRunner: toEngineFacts(parseResume(text)) then enrichTimeline.
    const { parseResume } = require('../ingestion/resumeParser');
    const { toEngineFacts } = require('./factsAdapter');
    const { enrichTimeline } = require('../ingestion/timeline');
    const AUDIT = require('../ingestion/__fixtures__/auditResumes20260929');
    const now = new Date(2026, 8, 29);
    const factsOf = (key) => enrichTimeline(toEngineFacts(parseResume(AUDIT[key], { now })), { now });
    const hf7 = { type: 'min_years', field: 'total_experience_years', value: 7 };

    // The summary states 9 years; the 7–10 band reads the dates.
    const rohan = evaluatePredicate({ type: 'range', field: 'total_experience_years', min: 7, max: 10 }, factsOf('rohan'), { now });
    assert.match(rohan.detail, /^total time worked across every role = 10\.2 from role dates/);

    // Two that miss a 7-year requirement on their dates, not their words.
    assert.match(evaluatePredicate(hf7, factsOf('ananya'), { now }).detail, /= 5\.2 from role dates .*below the required 7\.$/);
    assert.match(evaluatePredicate(hf7, factsOf('karan'), { now }).detail, /= 3\.4 from role dates .*below the required 7\.$/);
    // 7 stated, 9 dated: the claim is shown to the recruiter, the dates are scored.
    const sneha = factsOf('sneha');
    assert.equal(sneha.stated_experience_years, 7);
    assert.ok(sneha.timeline_ambiguities.includes(
        'Resume states 7 years of experience; role dates add up to 9.2. The role dates are what is scored.'
    ));
});

test('facts with no recorded source keep the old caveat wording', () => {
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 4 });
    assert.match(out.detail, /this counts every role, not time in any particular discipline/);
});

// ── recency ───────────────────────────────────────────────────────────────────

test('recency separates "uses it now" from "used it once, years ago"', () => {
    // Go is in the current role.
    assert.equal(evalIt({ type: 'recency', evidence: 'Go', within_months: 24 }).verdict, 'pass');
    // Java was last used in a role that ended 2021-01 — 67 months before the clock.
    assert.equal(evalIt({ type: 'recency', evidence: 'Java', within_months: 24 }).verdict, 'fail');
    assert.equal(evalIt({ type: 'recency', evidence: 'Java', within_months: 120 }).verdict, 'pass');
});

test('a term nobody mentions fails; a term nobody dates is needs_review', () => {
    assert.equal(evalIt({ type: 'recency', evidence: 'Rust', within_months: 24 }).verdict, 'fail');

    const undated = {
        ...FACTS,
        work_experience: [{ company: 'X', role: 'Engineer', description: 'Wrote Rust services.' }],
    };
    const out = evalIt({ type: 'recency', evidence: 'Rust', within_months: 24 }, undated);
    assert.equal(out.verdict, 'needs_review');
});

test('recency matches on whole tokens, so "Go" does not match "Google"', () => {
    const facts = {
        ...FACTS,
        work_experience: [{ company: 'Google', role: 'Engineer', end_date: 'present', description: 'Worked at Google.' }],
    };
    assert.equal(evalIt({ type: 'recency', evidence: 'Go', within_months: 24 }, facts).verdict, 'fail');
});

// ── corroborated ──────────────────────────────────────────────────────────────

test('a skill only in the skills list is not corroborated', () => {
    // Pulsar is listed and described nowhere — exactly the keyword-stuffer pattern.
    const out = evalIt({ type: 'corroborated', skill: 'Pulsar', in: 'work_experience' });
    assert.equal(out.verdict, 'fail');
    assert.match(out.detail, /appears only in the skills list/);
});

test('a skill listed AND described in a role passes', () => {
    assert.equal(evalIt({ type: 'corroborated', skill: 'Go', in: 'work_experience' }).verdict, 'pass');
    assert.equal(evalIt({ type: 'corroborated', skill: 'Java', in: 'work_experience' }).verdict, 'pass');
});

test('a skill the candidate never claimed and never described fails on absence', () => {
    const out = evalIt({ type: 'corroborated', skill: 'Rust', in: 'work_experience' });
    assert.equal(out.verdict, 'fail');
    assert.match(out.detail, /No work_experience entry describes Rust/);
});

test('no skills section at all still passes when a role describes the skill', () => {
    // The skills list is not a precondition: the role text is the evidence, so
    // demonstrated-but-undeclared counts.
    const out = evalIt({ type: 'corroborated', skill: 'Go' }, { ...FACTS, skills: [] });
    assert.equal(out.verdict, 'pass');
});

// ── n_of_m ────────────────────────────────────────────────────────────────────

test('n_of_m counts other rules verdicts', () => {
    const verdicts = new Map([['P1', 'pass'], ['P2', 'pass'], ['P3', 'fail']]);
    assert.equal(evalIt({ type: 'n_of_m', n: 2, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, verdicts).verdict, 'pass');
    assert.equal(evalIt({ type: 'n_of_m', n: 3, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, verdicts).verdict, 'fail');
});

test('n_of_m counts a partial as half', () => {
    const verdicts = new Map([['P1', 'pass'], ['P2', 'partial'], ['P3', 'partial']]);
    assert.equal(evalIt({ type: 'n_of_m', n: 2, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, verdicts).verdict, 'pass');
});

test('n_of_m is settled when the undecided rules cannot change the answer', () => {
    const settled = new Map([['P1', 'pass'], ['P2', 'pass']]);
    // P3 unknown, but two passes already satisfy "at least 2".
    assert.equal(evalIt({ type: 'n_of_m', n: 2, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, settled).verdict, 'pass');

    const open = new Map([['P1', 'pass'], ['P2', 'fail']]);
    // P3 unknown and it decides the outcome — that is genuinely undecided.
    assert.equal(evalIt({ type: 'n_of_m', n: 2, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, open).verdict, 'needs_review');

    const hopeless = new Map([['P1', 'fail'], ['P2', 'fail'], ['P3', 'fail']]);
    assert.equal(evalIt({ type: 'n_of_m', n: 2, rule_ids: ['P1', 'P2', 'P3'] }, FACTS, hopeless).verdict, 'fail');
});

test('n_of_m is a meta predicate and is declared as one', () => {
    assert.equal(isMetaPredicate({ type: 'n_of_m' }), true);
    assert.equal(isMetaPredicate({ type: 'min_years' }), false);
});

// ── validation and robustness ─────────────────────────────────────────────────

test('validatePredicate rejects what this engine cannot execute', () => {
    assert.equal(validatePredicate({ type: 'min_years', field: 'total_experience_years', value: 4 }), null);
    assert.match(validatePredicate({ type: 'wishful_thinking' }), /unknown predicate type/);
    assert.match(validatePredicate({ type: 'min_years', field: 'vibes', value: 4 }), /not a computed numeric field/);
    assert.match(validatePredicate({ type: 'min_years', field: 'total_experience_years' }), /no numeric threshold/);
    assert.match(validatePredicate({ type: 'range', field: 'total_experience_years' }), /at least one of min\/max/);
    assert.match(validatePredicate({ type: 'recency', evidence: 'Go' }), /within_months/);
    assert.match(validatePredicate({ type: 'corroborated', skill: 'Go', in: 'education' }), /work_experience or projects/);
    assert.equal(validatePredicate({ type: 'corroborated', any_of: ['Go', 'Java'], in: 'work_experience' }), null);
    assert.match(validatePredicate({ type: 'corroborated', any_of: ['', ' '], in: 'work_experience' }), /no skill/);
    assert.match(validatePredicate({ type: 'n_of_m', n: 2 }), /no rule_ids/);
});

test('an unknown predicate evaluates to needs_review rather than throwing', () => {
    assert.equal(evalIt({ type: 'nonsense' }).verdict, 'needs_review');
    assert.equal(evalIt(null).verdict, 'needs_review');
    assert.equal(evaluatePredicate({ type: 'min_years', value: 4 }, null, { now: NOW }).verdict, 'needs_review');
});

// ── min_years is binary on every kind of rule ────────────────────────────────
//
// The predicate never answers `partial`, however near the miss. What a shortfall
// costs is decided separately (yearsGap.js).

test('min_years on a weighted rule gives NO partial credit for a near miss', () => {
    // FACTS total ~7.2 years against 9 is 80 % of the way, and is still Not met.
    const out = evalIt({ type: 'min_years', field: 'total_experience_years', value: 9 }, FACTS, new Map(), { graded: true });
    assert.equal(out.verdict, 'fail');
    assert.match(out.detail, /below the required 9/);
    assert.doesNotMatch(out.detail, /close to/);
});

test('min_years fails a wide miss and a HARD FILTER alike', () => {
    for (const graded of [true, false]) {
        assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 12 }, FACTS, new Map(), { graded }).verdict, 'fail');
        assert.equal(evalIt({ type: 'min_years', field: 'total_experience_years', value: 9 }, FACTS, new Map(), { graded }).verdict, 'fail');
    }
});

// ── corroborated: alternatives, skill families, demonstrated use ──────────────

const { evaluatePredicate: evalP } = require('./predicates');
const WE = (d) => ({ work_experience: [{ description: d }] });

test('corroborated any_of passes on any listed alternative', () => {
    const r = evalP({ type: 'corroborated', any_of: ['Go', 'Java', 'Node.js'], in: 'work_experience' }, { skills: ['Node.js', 'TypeScript'], ...WE('Built Node.js and TypeScript services') });
    assert.equal(r.verdict, 'pass');
});
test('demonstrated in a role counts even when absent from the skills list', () => {
    const r = evalP({ type: 'corroborated', skill: 'Kafka', in: 'work_experience' }, { skills: ['Java'], ...WE('Built Kafka consumers in production') });
    assert.equal(r.verdict, 'pass');
});
test('AWS is evidenced by its services', () => {
    const r = evalP({ type: 'corroborated', skill: 'AWS', in: 'work_experience' }, { skills: ['AWS'], ...WE('Moved cron jobs to SQS consumers on ECS') });
    assert.equal(r.verdict, 'pass');
});
test('declared but never demonstrated still fails', () => {
    const r = evalP({ type: 'corroborated', skill: 'Kafka', in: 'work_experience' }, { skills: ['Kafka'], ...WE('Built Java services') });
    assert.equal(r.verdict, 'fail');
});
test('JavaScript still does not satisfy Java', () => {
    const r = evalP({ type: 'corroborated', skill: 'Java', in: 'work_experience' }, { skills: ['JavaScript'], ...WE('JavaScript frontends') });
    assert.equal(r.verdict, 'fail');
});
test('no role data at all is needs_review, never fail', () => {
    const r = evalP({ type: 'corroborated', any_of: ['Go'], in: 'work_experience' }, { skills: ['Go'] });
    assert.equal(r.verdict, 'needs_review');
});

// ── corroborated: ambiguous terms need the claim or an exact spelling ─────────
//
// Without the skills-list anchor, a lossy fold ("C#" -> "c") or an English word in
// the family table ("helm", "express") turns ordinary prose into evidence. The
// skills list below claims none of these terms.

const UNCLAIMED = ['Excel', 'SAP'];
const corr = (skill, description, skills = UNCLAIMED) => evaluatePredicate(
    { type: 'corroborated', skill, in: 'work_experience' },
    { skills, work_experience: [{ description }] }
);

for (const [skill, description] of [
    ['Go', 'Led the go-live of the SAP O2C rollout'],
    ['Go', 'Owned go-to-market analytics'],
    ['C#', 'Presented the roadmap to C-level executives'],
    ['C++', 'Joined a Series C fintech'],
    ['.NET', 'Grew net revenue retention'],
    ['R', 'Ran R&D budget reviews'],
    ['Kubernetes', 'Was at the helm of the payments migration'],
    ['Node.js', 'Built fraud models for American Express'],
    ['Node.js', 'graph node traversal'],
    ['AWS', 'Used Java lambda expressions'],
    ['AWS', 'Built the Aurora design system'],
    ['TypeScript', 'TS'],
]) {
    test(`unclaimed ${skill} is not evidenced by "${description}"`, () => {
        const r = corr(skill, description);
        assert.equal(r.verdict, 'fail', r.detail);
        assert.match(r.detail, /No work_experience entry describes/);
    });
}

test('an ERP go-live and a C-level audience do not satisfy a typed-backend any_of', () => {
    const r = evaluatePredicate(
        { type: 'corroborated', any_of: ['Go', 'Java', 'Kotlin', 'C#', 'Node.js'], in: 'work_experience' },
        { skills: UNCLAIMED, work_experience: [{ description: 'Led the go-live of the SAP O2C rollout and presented to C-level stakeholders' }] }
    );
    assert.equal(r.verdict, 'fail', r.detail);
});

test('an exact spelling of an ambiguous term still counts without the claim', () => {
    for (const [skill, description, as] of [
        ['Go', 'Built payment services in Go', null],
        ['C#', 'Built C# services for settlements', null],
        ['C++', 'Wrote the matching engine in C++', null],
        ['.NET', 'Migrated ASP.NET apps to .NET 8', null],
        ['R', 'Built churn models in Python and R', null],
        ['Node.js', 'Wrote Node services for checkout', 'Node'],
        ['Node.js', 'Built REST APIs with Express.js', 'Express.js'],
        ['Kubernetes', 'Packaged every service as Helm charts', 'Helm'],
        ['AWS', 'Moved batch jobs to Lambda functions', 'Lambda functions'],
        ['AWS', 'Ran reporting on Amazon Aurora', 'Amazon Aurora'],
        ['Azure', 'Deployed the portal to App Service', 'App Service'],
    ]) {
        const r = corr(skill, description);
        assert.equal(r.verdict, 'pass', `${skill} on "${description}": ${r.detail}`);
        if (as) assert.match(r.detail, new RegExp(`\\(as "${as.replace(/\./g, '\\.')}"\\)`));
    }
});

test('a claimed ambiguous term keeps the base folded match', () => {
    assert.equal(corr('Go', 'Built payment services in go', ['Go']).verdict, 'pass');
    assert.equal(corr('Kubernetes', 'Deployed everything with helm', ['Kubernetes', 'Helm']).verdict, 'pass');
    assert.equal(corr('TypeScript', 'Wrote TS services', ['TS']).verdict, 'pass');
});

test('the claim is punctuation-aware: C does not claim C#, and AWS does not claim lambda', () => {
    assert.equal(corr('C#', 'Presented the roadmap to C-level executives', ['C']).verdict, 'fail');
    assert.equal(corr('AWS', 'Used Java lambda expressions', ['AWS']).verdict, 'fail');
});

test('an unambiguous term still passes on a folded match without the claim', () => {
    const r = corr('Kafka', 'Built kafka consumers in production');
    assert.equal(r.verdict, 'pass');
    assert.equal(corr('Node.js', 'Built node.js services').verdict, 'pass');
});

test('every ambiguous family member has an exact-spelling entry', () => {
    // A member added later that is short, loses punctuation or is an English word
    // must say how it may be spelled, or it silently becomes claim-only.
    const { FAMILIES, EXACT_SPELLINGS, isAmbiguous } = require('./skillFamilies');
    const missing = Object.values(FAMILIES).flat().filter(isAmbiguous).filter((m) => !(m in EXACT_SPELLINGS));
    assert.deepEqual(missing, []);
});

// ── corroborated: no skills list leaves an ambiguous folded hit to a human ────
//
// The claim is the anchor that tells "go" the language from "go" the verb. A resume
// with no skills list has no anchor to check, so a folded hit on an ambiguous term
// is the engine's blind spot, not the candidate's failure: needs_review, never fail
// (a missing field is never a failure).

test('no skills list and a lowercase ambiguous hit is needs_review, not fail', () => {
    for (const [skill, description] of [
        ['Go', 'Built payment services in go'],
        ['Node.js', 'Built the checkout backend in node and express'],
        ['Kubernetes', 'Deployed everything with helm'],
        ['C#', 'Built c# services for settlements'],
    ]) {
        const r = corr(skill, description, []);
        assert.equal(r.verdict, 'needs_review', `${skill} on "${description}": ${r.detail}`);
        assert.match(r.detail, /^skills could not be established/);
    }
});

test('no skills list and no mention at all still fails', () => {
    const r = corr('Go', 'Built payment services in Java', []);
    assert.equal(r.verdict, 'fail', r.detail);
    assert.match(r.detail, /No work_experience entry describes Go/);
});

test('no skills list and an exact spelling of an ambiguous term passes', () => {
    const r = corr('Go', 'Built payment services in Go', []);
    assert.equal(r.verdict, 'pass', r.detail);
    assert.equal(corr('Node.js', 'Wrote Node services for checkout', []).verdict, 'pass');
});

test('no skills list: any alternative that passes outright beats an unanchored hit', () => {
    const r = evaluatePredicate(
        { type: 'corroborated', any_of: ['Go', 'Java'], in: 'work_experience' },
        { skills: [], work_experience: [{ description: 'Led the go-live, then built Java settlement services' }] }
    );
    assert.equal(r.verdict, 'pass', r.detail);
});

test('a skills list that claims nothing still fails an unanchored hit', () => {
    // The anchor is present and says no; only its absence defers to a human. A list
    // of blank entries is no list.
    assert.equal(corr('Go', 'Built payment services in go', ['Excel']).verdict, 'fail');
    assert.equal(corr('Go', 'Built payment services in go', ['', '  ']).verdict, 'needs_review');
});
