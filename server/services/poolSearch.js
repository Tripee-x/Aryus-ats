const { matchPool, normalize } = require('./poolEvidenceMatcher');

// Ranks the recruiter directory against a spec from poolQueryParser.js. The
// explanations are poolEvidenceMatcher's own checks, so a search result and a job
// recommendation describe a candidate in the same words. As in topPoolMatches.js,
// the internal score orders results and is never returned.

const MAX_RESULTS = 200;
// How many alternative spellings the interpretation SHOWS. Matching always uses all of them.
const SHOWN_VARIANTS = 8;
const JUNK = new Set(['...', '-', '--', 'n/a', 'na', 'none', 'null', 'undefined', 'other', 'etc',
    'unknown', 'not specified', 'confidential', 'career confidential']);
const ROLE_WORD = /^(?:senior |sr\.? |junior |jr\.? |lead )?(?:developers?|engineers?|consultants?|architects?|analysts?|managers?|leads?|testers?|designers?)$/i;

// Spellings the pool mixes for the same city. poolEvidenceMatcher already treats
// Bengaluru/Bangalore and Gurugram/Gurgaon as one; the rest are added here, in both
// directions, so a search for either name finds people stored under the other.
const CITY_ALIASES = [['bangalore', 'bengaluru'], ['gurgaon', 'gurugram'], ['mumbai', 'bombay'], ['chennai', 'madras'],
    ['kolkata', 'calcutta'], ['mysore', 'mysuru'], ['thiruvananthapuram', 'trivandrum'], ['visakhapatnam', 'vizag'],
    ['puducherry', 'pondicherry'], ['vadodara', 'baroda']];

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEPARATORS = /[\s.\-_/]+/g;
const loose = value => String(value).toLowerCase().replace(SEPARATORS, '');
// "3DEXPERIENCE" as a whole word in "ENOVIA 3D Experience" or "3D-Experience (CATIA V6)":
// any separator may sit between two characters, none may sit at either edge.
const loosePattern = value => new RegExp(`(?<![a-z0-9])${[...loose(value)].map(escapeRegex).join('[\\s.\\-_/]?')}(?![a-z0-9])`, 'i');
const containsWord = (haystack, needle) => loosePattern(needle).test(haystack);

function cityAliases(city) {
    const key = String(city).split(',')[0].trim().toLowerCase();
    return CITY_ALIASES.filter(pair => pair.includes(key)).flat().filter(name => name !== key);
}

function list(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return [];
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
const text = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

function yearsOf(row) {
    const stated = text(String(row.experience ?? ''));
    if (/^\d+(\.\d+)?$/.test(stated)) return Number(stated);
    const fromExcel = String(row.workExp || '').match(/\d+(?:\.\d+)?/);
    return fromExcel ? Number(fromExcel[0]) : null;
}

/**
 * The words the pool itself uses. The model says "Kafka"; resumes say "Apache
 * Kafka". Matching the query against what is actually stored is what makes a
 * search find the people who are there.
 */
function buildVocabulary(rows) {
    const tally = () => new Map();
    const add = (map, raw, maxLength) => {
        const value = text(raw);
        const key = value.toLowerCase();
        if (value.length < 2 || value.length > maxLength || JUNK.has(key)) return;
        const entry = map.get(key);
        if (entry) entry.count += 1; else map.set(key, { value, count: 1 });
    };
    const skills = tally(), locations = tally(), employers = tally();
    for (const row of rows) {
        for (const skill of [...list(row.skills), ...list(row.technologies)]) add(skills, skill, 40);
        add(locations, row.location, 40);
        // "Pune, Maharashtra" is also "Pune" — the part a recruiter types.
        if (text(row.location).includes(',')) add(locations, text(row.location).split(',')[0], 40);
        add(employers, row.employer, 60);
    }
    for (const [a, b] of CITY_ALIASES) {
        if (locations.has(a) && !locations.has(b)) add(locations, b[0].toUpperCase() + b.slice(1), 40);
        if (locations.has(b) && !locations.has(a)) add(locations, a[0].toUpperCase() + a.slice(1), 40);
    }
    const byCount = map => [...map.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    const skillEntries = byCount(skills).filter(({ value }) =>
        value.split(' ').length <= 4 && !locations.has(value.toLowerCase()) && !ROLE_WORD.test(value));
    return {
        // What the rules fallback looks for in a query: names at least two people
        // share. A one-off phrase from a single resume is noise there (and ten
        // thousand patterns per search); expansion below still sees every entry.
        skills: skillEntries.filter(entry => entry.count >= 2).map(entry => entry.value),
        skillEntries,
        locations: byCount(locations).map(entry => entry.value),
        employers: byCount(employers).map(entry => entry.value),
    };
}

/** Every stored spelling of a searched skill: exact, alias, or the skill as a whole word inside a longer name. */
function expandSkill(label, vocabulary) {
    const wanted = normalize(label);
    const wantedLoose = loose(label);
    const pattern = loosePattern(label);
    const exact = [], containing = [];
    for (const { value } of vocabulary.skillEntries || []) {
        if (normalize(value) === wanted || loose(value) === wantedLoose) exact.push(value);
        else if (pattern.test(value)) containing.push(value);
    }
    const variants = [...exact, ...containing];
    return { label, variants, inPool: variants.length > 0, options: variants.length ? variants : [label] };
}

// matchPool drops a group whose normalised options repeat an earlier one. Dropping
// it here first, with the same normalisation, keeps each evidence row lined up with
// the label the recruiter typed.
function skillGroups(labels, vocabulary, exclude = new Set()) {
    const groups = [];
    for (const label of labels) {
        const group = expandSkill(label, vocabulary);
        const key = [...new Set(group.options.map(normalize))].sort().join('|');
        if (exclude.has(key) || groups.some(existing => existing.key === key)) continue;
        groups.push({ ...group, key });
    }
    return groups;
}

const ROLE_VALUE = { match: 1, review: 0.6, unknown: 0.3, gap: 0 };
const EXPERIENCE_VALUE = { match: 1, review: 0.6, unknown: 0.3, gap: 0 };
const EMPLOYER_VALUE = { match: 1, unknown: 0.2, gap: 0 };
// matchPool says 'review' both for "prefers this city" and for "lives elsewhere";
// only the first is close to what the recruiter asked for.
const cityValue = check => check.status === 'match' ? 1
    : check.label === 'Preferred city matches' ? 0.6
        : check.status === 'unknown' ? 0.2 : check.status === 'review' ? 0.1 : 0;

function employerCheck(wanted, employer) {
    if (!wanted.length) return { status: 'not_required', label: 'Any employer', detail: 'The search did not name an employer.' };
    const current = text(employer);
    if (!current) return { status: 'unknown', label: 'Employer unknown', detail: 'The current employer was not extracted.' };
    const hit = wanted.find(name => containsWord(current, name) || normalize(current) === normalize(name));
    return hit
        ? { status: 'match', label: 'Employer matches', detail: `Current employer: ${current}.` }
        : { status: 'gap', label: 'Different employer', detail: `Current employer: ${current}. The search asked for ${wanted.join(' or ')}.` };
}

// matchPool words its checks for a job; a search that simply did not ask about a
// dimension should say so in its own terms.
const NOT_ASKED = {
    role: { status: 'not_required', label: 'Any role', detail: 'The search did not name a role.' },
    skills: { status: 'not_required', label: 'No skills named', detail: 'The search did not name a skill.' },
    experience: { status: 'not_required', label: 'Any experience', detail: 'The search did not ask for a number of years.' },
    city: { status: 'not_required', label: 'Any location', detail: 'The search did not name a location.' },
};

/**
 * @param {object} spec        normalised spec from poolQueryParser.js
 * @param {object[]} rows      recruiter directory rows (recruiterTalentPool.loadDirectory)
 * @param {object} [vocabulary] buildVocabulary(rows), when the caller already built it
 */
function searchPool(spec, rows, vocabulary = buildVocabulary(rows)) {
    const required = skillGroups(spec.skills, vocabulary);
    const preferred = skillGroups(spec.preferredSkills, vocabulary, new Set(required.map(group => group.key)));
    const labels = [...required, ...preferred].map(group => group.label);
    const displayName = new Map((vocabulary.skillEntries || []).map(({ value }) => [normalize(value), value]));

    const byKey = new Map(rows.map(row => [`${row.origin}:${row.id}`, row]));
    const job = {
        title: spec.role || '',
        requiredSkills: required.map(group => ({ anyOf: group.options })),
        preferredSkills: preferred.map(group => ({ anyOf: group.options })),
        minExperience: spec.minExperience, maxExperience: spec.maxExperience,
        acceptedCities: [...spec.locations, ...spec.locations.flatMap(cityAliases)],
    };
    const candidates = [...byKey].map(([key, row]) => ({
        id: key, name: row.name, location: row.location,
        metadata: {
            primarySkills: list(row.skills), technologies: list(row.technologies),
            yearsOfExperience: yearsOf(row), originalJobTitle: row.designation || null, normalizedRole: row.role || null,
            // Naukri's "Preferred location" is a comma-separated list; the matcher splits on / ; or.
            preferredCities: text(row.preferredLocation).split(/\s*,\s*/).filter(Boolean),
        },
    }));

    // Weighted by what a recruiter means. Skills, city, years and employer are the
    // concrete asks; the function word ("developers", "consultants") mostly restates
    // the skills, so it separates close candidates rather than outranking a city. With a
    // weightier role, "Java developers in Pune" would put an engineer in Chennai above
    // leads in Pune who have the same skills.
    const weights = {
        skills: required.length ? 45 : 0, preferred: preferred.length ? 10 : 0, role: spec.role ? 10 : 0,
        experience: spec.minExperience != null || spec.maxExperience != null ? 15 : 0,
        city: spec.locations.length ? 20 : 0, employer: spec.employers.length ? 15 : 0,
    };
    const totalWeight = Object.values(weights).reduce((sum, weight) => sum + weight, 0) || 1;

    const ranked = [];
    for (const match of matchPool(job, candidates)) {
        const row = byKey.get(match.candidateId);
        const checks = { ...match.checks };
        for (const key of ['role', 'experience', 'city']) if (checks[key].status === 'not_required' || (key === 'role' && !spec.role)) checks[key] = NOT_ASKED[key];
        if (!labels.length) checks.skills = NOT_ASKED.skills;
        else checks.skills = { ...checks.skills, evidence: checks.skills.evidence.map((item, index) => ({
            ...item, requirement: labels[index], matched: item.matched ? displayName.get(item.matched) || item.matched : null,
        })) };
        checks.employer = employerCheck(spec.employers, row.employer);

        const evidence = checks.skills.evidence || [];
        const matchedRequired = evidence.filter(item => item.type === 'required' && item.matched).length;
        const matchedPreferred = evidence.filter(item => item.type === 'preferred' && item.matched).length;

        // Something the recruiter actually asked for has to be there. Years or a city
        // alone never pull a candidate into a search that named skills or a role.
        const relevant = required.length ? matchedRequired > 0
            : preferred.length ? matchedPreferred > 0 || ['match', 'review'].includes(checks.role.status)
                : spec.role ? ['match', 'review'].includes(checks.role.status)
                    : spec.employers.length ? checks.employer.status === 'match'
                        : spec.locations.length ? checks.city.status === 'match'
                            : checks.experience.status === 'match';
        if (!relevant) continue;

        const score = (weights.skills * (required.length ? matchedRequired / required.length : 0)
            + weights.preferred * (preferred.length ? matchedPreferred / preferred.length : 0)
            + weights.role * (ROLE_VALUE[checks.role.status] ?? 0)
            + weights.experience * (EXPERIENCE_VALUE[checks.experience.status] ?? 0)
            + weights.city * (spec.locations.length ? cityValue(checks.city) : 0)
            + weights.employer * (EMPLOYER_VALUE[checks.employer.status] ?? 0)) / totalWeight;

        ranked.push({ score, candidate: {
            ...row, checks,
            searchMatch: {
                matched: evidence.filter(item => item.matched).map(item => item.requirement),
                missing: evidence.filter(item => item.type === 'required' && !item.matched).map(item => item.requirement),
            },
        } });
    }
    ranked.sort((a, b) => b.score - a.score
        || String(a.candidate.name).localeCompare(String(b.candidate.name))
        || `${a.candidate.origin}:${a.candidate.id}`.localeCompare(`${b.candidate.origin}:${b.candidate.id}`));

    const describe = group => ({ label: group.label, inPool: group.inPool,
        variants: group.variants.filter(variant => variant.toLowerCase() !== group.label.toLowerCase()).slice(0, SHOWN_VARIANTS) });
    return {
        interpretation: {
            role: spec.role, skills: required.map(describe), preferredSkills: preferred.map(describe),
            minExperience: spec.minExperience, maxExperience: spec.maxExperience,
            locations: spec.locations, employers: spec.employers,
        },
        total: ranked.length,
        poolTotal: rows.length,
        candidates: ranked.slice(0, MAX_RESULTS).map(item => item.candidate),
    };
}

module.exports = { searchPool, buildVocabulary, expandSkill, MAX_RESULTS };
