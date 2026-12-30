const test = require('node:test');
const assert = require('node:assert/strict');

const { enrichTimeline, mergedSpanMonths, monthsBetween } = require('./timeline');

// Fixed "now" so any 'present' math is deterministic: June 2024.
const NOW = new Date(2024, 5, 15);
const enrich = (facts) => enrichTimeline(facts, { now: NOW });

test('single role gets duration and total, no gaps', () => {
    const out = enrich({
        work_experience: [{ role: 'Engineer', company: 'Acme', start_date: '2020-01', end_date: '2022-01' }],
    });
    assert.equal(out.work_experience[0].duration_months, 24);
    assert.equal(out.total_experience_years, 2);
    assert.equal(out.career_gaps_months, undefined);
    assert.equal(out.timeline_ambiguities, undefined);
});

test('"present" resolves against injected now', () => {
    const out = enrich({
        work_experience: [{ role: 'Dev', company: 'X', start_date: '2023-06', end_date: 'present' }],
    });
    assert.equal(out.work_experience[0].duration_months, 12); // 2023-06 .. 2024-06
    assert.equal(out.total_experience_years, 1);
});

test('overlapping roles are merged, not double-counted', () => {
    const out = enrich({
        work_experience: [
            { role: 'A', company: 'C1', start_date: '2020-01', end_date: '2022-01' }, // 24mo
            { role: 'B', company: 'C2', start_date: '2021-01', end_date: '2023-01' }, // overlaps 12mo
        ],
    });
    // Union span 2020-01..2023-01 = 36 months = 3.0y, not 24+24=48.
    assert.equal(out.total_experience_years, 3);
});

test('career gap over threshold is reported with role labels', () => {
    const out = enrich({
        work_experience: [
            { role: 'Junior', company: 'First', start_date: '2019-01', end_date: '2020-01' },
            { role: 'Senior', company: 'Second', start_date: '2021-01', end_date: '2022-01' },
        ],
    });
    assert.equal(out.career_gaps_months.length, 1);
    assert.deepEqual(out.career_gaps_months[0], {
        after_role: 'Junior @ First',
        before_role: 'Senior @ Second',
        gap_months: 12,
        // January tokens are what a bare year parses to, so no month is taken as stated.
        month_precise: false,
    });
});

test('short overlap/adjacent roles produce no career gap', () => {
    const out = enrich({
        work_experience: [
            { role: 'A', company: 'C', start_date: '2020-01', end_date: '2021-01' },
            { role: 'B', company: 'C', start_date: '2021-02', end_date: '2022-01' }, // 1mo gap < 2
        ],
    });
    assert.equal(out.career_gaps_months, undefined);
});

test('missing dates emit null duration and a timeline ambiguity, never throw', () => {
    const out = enrich({
        work_experience: [{ role: 'Ghost', company: 'NoDates' }],
    });
    assert.equal(out.work_experience[0].duration_months, null);
    assert.ok(Array.isArray(out.timeline_ambiguities));
    assert.match(out.timeline_ambiguities[0], /Undated role/);
});

test('end-before-start is flagged, not counted', () => {
    const out = enrich({
        work_experience: [{ role: 'Rev', company: 'C', start_date: '2022-01', end_date: '2020-01' }],
    });
    assert.equal(out.work_experience[0].duration_months, null);
    assert.equal(out.total_experience_years, undefined);
    assert.match(out.timeline_ambiguities.join(' '), /ends before it starts/);
});

// An end date in the future (a typo, or an optimistic resume) must not count
// months that have not happened yet as of `now`: a min_years gate would read more
// years than the candidate has worked, with nothing in timeline_ambiguities to
// say so.
test('a stated end date in the future does not silently extend tenure', () => {
    const out = enrich({
        // NOW is 2024-06-15. 2022-10 .. 2025-09 is 35 months read literally, but
        // 2025-09 is 15 months past NOW — clamped, the role has run 20 months.
        work_experience: [{ role: 'Analyst', company: 'C', start_date: '2022-10', end_date: '2025-09' }],
    });
    assert.equal(out.work_experience[0].duration_months, 20);
    assert.equal(out.total_experience_years, 1.7);
    assert.match(out.timeline_ambiguities.join(' '), /future/i);
});

test('an end date equal to now is not treated as future', () => {
    // The boundary: NOW itself must not trip the guard meant for dates AFTER it.
    const out = enrich({
        work_experience: [{ role: 'Analyst', company: 'C', start_date: '2022-06', end_date: '2024-06' }],
    });
    assert.equal(out.work_experience[0].duration_months, 24);
    assert.equal(out.timeline_ambiguities, undefined);
});

// A stored total can be the UNCLAMPED span (35 months). Clamping duration_months
// alone is not enough — that stale 2.9-years figure has to be caught by the same
// "matches the naive per-role sum" check that handles overlapping roles, or a
// min_years gate keeps reading the pre-clamp number.
test('a stated total that resumeParser derived from a future-dated role is corrected too', () => {
    const out = enrich({
        total_experience_years: 2.9, // 35 months / 12, the naive sum
        work_experience: [{ role: 'Generative AI Engineer', company: 'Gladewell AI', start_date: '2022-10', end_date: '2025-09' }],
    });
    assert.equal(out.total_experience_years, 1.7);
    assert.ok(out.timeline_ambiguities.some((a) => /future/i.test(a)));
});

test('education-only resume: no career metrics, edu-to-career null', () => {
    const out = enrich({
        education: [{ degree: 'B.Tech', year: 2022 }],
    });
    assert.equal(out.education_to_career_gap_months, null);
    assert.equal(out.career_gaps_months, undefined);
    assert.equal(out.work_experience, undefined);
});

test('education-to-career gap: delayed entry is a positive signed value', () => {
    const out = enrich({
        education: [{ degree: 'B.Tech', year: 2020 }], // -> 2020-06
        work_experience: [{ role: 'Analyst', company: 'C', start_date: '2022-06', end_date: 'present' }],
    });
    // 2022-06 minus 2020-06 = 24 months delayed entry.
    assert.equal(out.education_to_career_gap_months, 24);
    assert.ok(out.timeline_ambiguities.some((a) => /year-granular/.test(a)));
});

test('worked before finishing study yields a negative edu-to-career gap', () => {
    const out = enrich({
        education: [{ degree: 'MBA', year: 2021 }], // -> 2021-06
        work_experience: [{ role: 'Founder', company: 'Startup', start_date: '2019-06', end_date: '2021-01' }],
    });
    assert.equal(out.education_to_career_gap_months, -24); // 2019-06 - 2021-06
});

test('education gap within study reported from ranges', () => {
    const out = enrich({
        education: [
            { degree: 'B.Sc', start_year: 2014, end_year: 2017 },
            { degree: 'M.Sc', start_year: 2020, end_year: 2022 }, // 3y gap after B.Sc
        ],
    });
    assert.equal(out.education_gap_months.length, 1);
    assert.equal(out.education_gap_months[0].gap_months, 36);
    assert.equal(out.education_gap_months[0].after, 'B.Sc');
});

// A total with no provenance that the dates do not reproduce is kept as the claim
// it is (stated_experience_years) and named, and a min_years gate reads the dates.
// Otherwise writing "8 years of experience" would clear a 7-year requirement with
// 3 dated years.
test('an unprovenanced total the dates do not reproduce is kept as a claim, not used as the total', () => {
    const out = enrich({
        total_experience_years: 7.5,
        work_experience: [{ role: 'A', company: 'C', start_date: '2023-01', end_date: '2024-01' }],
    });
    assert.equal(out.total_experience_years, 1);
    assert.equal(out.total_experience_source, 'role_dates');
    assert.equal(out.stated_experience_years, 7.5);
    assert.ok(out.timeline_ambiguities.some((a) => /states 7\.5 years.*role dates add up to 1\.0/.test(a)));
});

// Three overlapping jobs summed independently turn a 2.6-year union into a claimed
// 7.7. A min_years gate reads total_experience_years, so whichever figure survives
// here is what the candidate is actually judged against.
test('a stated total matching the unmerged sum of overlapping roles is replaced by the merged span', () => {
    const out = enrich({
        total_experience_years: 3, // == 12+12+12 months summed independently, unmerged
        work_experience: [
            { role: 'A', company: 'C1', start_date: '2020-01', end_date: '2021-01' },
            { role: 'B', company: 'C2', start_date: '2020-01', end_date: '2021-01' },
            { role: 'C', company: 'C3', start_date: '2020-01', end_date: '2021-01' },
        ],
    });
    // Union of three identical 12-month spans is 12 months = 1.0y, not 3.0.
    assert.equal(out.total_experience_years, 1);
    assert.ok(out.timeline_ambiguities.some((a) => /double-counts their overlap/.test(a)));
});

// The dates are what is scored, even though a higher stated figure might include
// unlisted older employment. The claim is shown to the recruiter beside the dated
// figure, where a person can ask about the unlisted years.
test('a stated total that does not match these roles is kept as a claim and named; the dates are the total', () => {
    const out = enrich({
        stated_experience_years: 10,
        work_experience: [
            { role: 'A', company: 'C1', start_date: '2020-01', end_date: '2020-07' },
            { role: 'B', company: 'C2', start_date: '2020-08', end_date: '2021-02' },
        ],
    });
    // 6 + 6 months, plus the seam month between them (Jul -> Aug 2020): 13 months.
    assert.equal(out.total_experience_years, 1.1);
    assert.equal(out.stated_experience_years, 10);
    assert.ok(out.timeline_ambiguities.some((a) => /states 10 years.*role dates add up to 1\.1/.test(a)));
});

// ── Years come from role dates, not the candidate's sentence ───────────────────
//
// Otherwise a claim is printed as "total time worked across every role", and a
// keyword stuffer can clear a 7-year hard filter by writing "8 years of experience"
// over three dated years.

test('the gaming case: a 10-year claim over one dated 3-year role scores 3.0 and is named', () => {
    const out = enrich({
        stated_experience_years: 10,
        work_experience: [{ role: 'Engineer', company: 'C', start_date: '2021-01', end_date: '2024-01' }],
    });
    assert.equal(out.total_experience_years, 3);
    assert.equal(out.total_experience_source, 'role_dates');
    assert.equal(out.stated_experience_years, 10);
    assert.ok(out.timeline_ambiguities.includes(
        'Resume states 10 years of experience; role dates add up to 3.0. The role dates are what is scored.'
    ));
});

test('a stated figure within a year of the dates is kept silently', () => {
    const out = enrich({
        stated_experience_years: 3,
        work_experience: [{ role: 'Engineer', company: 'C', start_date: '2020-01', end_date: '2024-01' }],
    });
    assert.equal(out.total_experience_years, 4);
    assert.equal(out.stated_experience_years, 3);
    assert.equal(out.timeline_ambiguities, undefined, 'exactly one year apart is rounding, not a discrepancy');
});

test('with no usable role dates the stated figure is the total, and its source says so', () => {
    const out = enrich({
        stated_experience_years: 6,
        work_experience: [{ role: 'Engineer', company: 'C' }],
    });
    assert.equal(out.total_experience_years, 6);
    assert.equal(out.total_experience_source, 'stated');
});

test('no dates and no statement leaves the total and its source absent', () => {
    const out = enrich({ work_experience: [{ role: 'Engineer', company: 'C' }] });
    assert.equal('total_experience_years' in out, false);
    assert.equal('total_experience_source' in out, false);
});

test('a total computed from dates is marked as such even with no statement', () => {
    const out = enrich({
        work_experience: [{ role: 'Engineer', company: 'C', start_date: '2020-01', end_date: '2022-01' }],
    });
    assert.equal(out.total_experience_source, 'role_dates');
    assert.equal('stated_experience_years' in out, false);
});

test('a structuring-model total is never relabelled as the candidate\'s claim', () => {
    // A figure marked as model-supplied may be the model's own arithmetic, so
    // "Resume states N years" would put words in the resume.
    const dated = enrich({
        total_experience_years: 8,
        total_experience_source: 'model',
        work_experience: [{ role: 'Engineer', company: 'C', start_date: '2020-01', end_date: '2022-01' }],
    });
    assert.equal(dated.total_experience_years, 2);
    assert.equal('stated_experience_years' in dated, false);
    assert.equal(dated.timeline_ambiguities, undefined);

    const undated = enrich({ total_experience_years: 8, total_experience_source: 'model' });
    assert.equal(undated.total_experience_years, 8);
    assert.equal(undated.total_experience_source, 'model');
});

test('enrichTimeline stays idempotent with a stated claim, and "present" moving on does not stack notes', () => {
    const facts = {
        stated_experience_years: 10,
        work_experience: [{ role: 'A', company: 'C', start_date: '2021-01', end_date: 'present' }],
    };
    const once = enrich(facts);
    assert.deepEqual(enrich(once), once);

    // A stored row re-enriched a year later: the dated figure moves, and the old
    // note (with last year's figure) must be replaced, not joined by a second one.
    const later = enrichTimeline(once, { now: new Date(2025, 5, 15) });
    const notes = later.timeline_ambiguities.filter((a) => /^Resume states/.test(a));
    assert.deepEqual(notes, ['Resume states 10 years of experience; role dates add up to 4.4. The role dates are what is scored.']);
});

test('enrichTimeline is idempotent', () => {
    const facts = {
        work_experience: [{ role: 'A', company: 'C', start_date: '2020-01', end_date: '2022-01' }],
        education: [{ degree: 'B.Tech', year: 2019 }],
    };
    const once = enrich(facts);
    const twice = enrich(once);
    assert.deepEqual(twice, once);
});

test('mergedSpanMonths and monthsBetween basics', () => {
    assert.equal(monthsBetween('2020-01', '2020-07'), 6);
    assert.equal(monthsBetween('bad', '2020-07'), null);
    assert.equal(mergedSpanMonths([{ start: 0, end: 12 }, { start: 6, end: 24 }]), 24);
});

// Month tokens name the month a role was still held. "Feb 2018" then "Mar 2018" is
// unbroken employment, but the interval arithmetic reads the end month as exclusive,
// so every such seam would silently drop a month: 10.0 years instead of 10.2 with two
// seams, and a stated 7 years as 6.8, failing a 7-year gate, with four. Career gaps
// treat a one-month seam as no gap (test above); the total agrees.
test('a one-month seam between roles is unbroken employment and is counted', () => {
    const out = enrich({
        work_experience: [
            { role: 'A', company: 'C', start_date: '2018-03', end_date: '2021-06' },
            { role: 'B', company: 'D', start_date: '2021-07', end_date: '2022-03' },
        ],
    });
    // 2018-03 .. 2022-03 is 48 months; the seam month (Jun -> Jul 2021) makes 4.0y.
    assert.equal(out.total_experience_years, 4);
    assert.equal(out.career_gaps_months, undefined);
});

test('a real gap (two or more months) is still not counted as worked', () => {
    const out = enrich({
        work_experience: [
            { role: 'A', company: 'C', start_date: '2023-01', end_date: '2023-06' },
            { role: 'B', company: 'D', start_date: '2023-09', end_date: '2023-12' },
        ],
    });
    // 5 + 3 months; the three-month distance between the roles is a gap, not a seam.
    assert.equal(out.total_experience_years, 0.7);
    assert.equal(out.career_gaps_months.length, 1);
});

test('mergedSpanMonths bridges an exactly one-month seam only', () => {
    assert.equal(mergedSpanMonths([{ start: 0, end: 12 }, { start: 13, end: 24 }]), 24);
    assert.equal(mergedSpanMonths([{ start: 0, end: 12 }, { start: 14, end: 24 }]), 22);
    assert.equal(mergedSpanMonths([{ start: 0, end: 12 }, { start: 13, end: 24 }, { start: 25, end: 30 }]), 30);
});


// ── Internships ──────────────────────────────────────────────────────────────
//
// An internship's dated months count in the total (the rubric compiler treats internship
// time as experience for junior roles, and the integrity scan deliberately does not
// exclude it). But a "5 years" total that includes 8 months of internships reads as 5
// years of employment, so the months that ONLY internships account for are recorded and
// the report can say so.

test('internship_months is the part of the total that only internships account for', () => {
    const out = enrich({
        work_experience: [
            { role: 'Web Development Intern', company: 'A', start_date: '2019-01', end_date: '2019-07', type: 'internship' },
            { role: 'Software Developer', company: 'B', start_date: '2019-09', end_date: '2021-09' },
        ],
    });
    assert.equal(out.internship_months, 6);
    assert.equal(out.total_experience_years, 2.5, 'the internship is still counted in the total (existing decision)');
});

test('an internship recognised by its title alone, and one a full-time role overlaps, add nothing more than they should', () => {
    const byTitle = enrich({
        work_experience: [
            { role: 'Data Intern', company: 'A', start_date: '2020-01', end_date: '2020-04' },
            { role: 'Analyst', company: 'B', start_date: '2020-06', end_date: '2022-06' },
        ],
    });
    assert.equal(byTitle.internship_months, 3);
    const overlapped = enrich({
        work_experience: [
            { role: 'Engineer', company: 'B', start_date: '2020-01', end_date: '2022-01' },
            { role: 'Intern', company: 'A', start_date: '2020-03', end_date: '2020-06', type: 'internship' },
        ],
    });
    assert.equal('internship_months' in overlapped, false, 'the months are covered by paid employment anyway');
});

test('no internship, no field; and enrichment stays idempotent with it', () => {
    const none = enrich({ work_experience: [{ role: 'Engineer', company: 'A', start_date: '2020-01', end_date: '2022-01' }] });
    assert.equal('internship_months' in none, false);
    const facts = { work_experience: [{ role: 'Intern', company: 'A', start_date: '2020-01', end_date: '2020-07', type: 'internship' }, { role: 'Dev', company: 'B', start_date: '2020-09', end_date: '2022-09' }] };
    const once = enrich(facts);
    assert.deepEqual(enrich(once), once);
});
