const VERSION = 'role-evidence-v2';
const aliases = { nodejs: 'node.js', 'node js': 'node.js', springboot: 'spring boot', js: 'javascript',
    'react.js': 'react', reactjs: 'react', postgres: 'postgresql', bengaluru: 'bangalore', gurugram: 'gurgaon' };
const clean = value => typeof value === 'string' ? value.toLowerCase().trim().replace(/\s+/g, ' ') : '';
const normalize = value => aliases[clean(value)] || clean(value);
function list(value) {
    if (value == null || value === '') return [];
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) throw new TypeError('Expected an array of requirements');
    return parsed;
}
function metadata(candidate) {
    try { const parsed = typeof candidate.metadata === 'string' ? JSON.parse(candidate.metadata) : candidate.metadata;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
}
const check = (status, label, detail, extra = {}) => ({ status, label, detail, ...extra });
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function roleTokens(value) {
    return [...new Set(clean(value).replace(/3d\s*experience/g, '3dexperience')
        .replace(/back[- ]end/g, 'backend').replace(/front[- ]end/g, 'frontend')
        .replace(/\bdeveloper\b/g, 'engineer').replace(/\b(sr|jr)\.?\b/g, '')
        .split(/[^a-z0-9+#.]+/).filter(token => token && !['senior', 'junior', 'software', 'and', 'or', 'the'].includes(token)))];
}
const generic = new Set(['engineer', 'consultant', 'analyst', 'specialist', 'manager', 'lead', 'architect', 'administrator']);
function roleCheck(wanted, original, classified) {
    const target = roleTokens(wanted);
    if (!target.length) return check('unknown', 'Role not specified', 'Add a job title to compare candidate roles.');
    const source = roleTokens(original);
    if (source.length && target.every(term => source.includes(term))) {
        if (/\b(senior|sr\.?|lead|principal)\b/i.test(wanted) && !/\b(senior|sr\.?|lead|principal)\b/i.test(original || '')) {
            return check('review', 'Role aligns · confirm seniority', `Resume title: ${original}. The requested seniority is not explicit.`);
        }
        return check('match', 'Title matches', `Resume title “${original}” matches the requested role after title normalization.`);
    }
    const specialization = target.filter(term => !generic.has(term));
    const inferred = roleTokens(classified);
    if (specialization.some(term => source.includes(term)) || (inferred.length && target.every(term => inferred.includes(term)))) {
        return check('review', 'Related role · verify duties', `Resume title: ${original || 'not available'}. Classified role: ${classified || 'not available'}. Confirm the requested function and specialization.`);
    }
    if (!source.length) return check('unknown', 'Title needs verification', 'The original resume title is unavailable; a skill mention alone cannot establish the role.');
    return check('gap', 'Different role', `Resume title “${original}” does not establish the requested role “${wanted}”.`);
}
function skillGroups(value) {
    return list(value).map(item => {
        const options = typeof item === 'string' ? [item] : item?.anyOf;
        if (!Array.isArray(options) || !options.length || options.some(option => !clean(option))) throw new TypeError('Invalid skill requirement');
        return [...new Set(options.map(normalize))];
    }).filter((group, index, all) => all.findIndex(other => [...other].sort().join('|') === [...group].sort().join('|')) === index);
}
const skillSynonyms = {
    monitoring: ['monitoring', 'splunk', 'grafana', 'dynatrace', 'datadog', 'appdynamics', 'zabbix', 'prometheus', 'cloudwatch', 'nagios', 'new relic', 'elk', 'kibana', 'sentinel', 'opentelemetry'],
    networking: ['networking', 'network', 'cisco', 'routing', 'switching', 'firewall', 'tcp/ip', 'dns', 'vpn', 'f5', 'lan', 'wan', '802.1x', 'ccna', 'ccnp', 'wireshark', 'network security', 'cisco ise', 'sd-wan'],
    operations: ['operations', 'devops', 'sre', 'sysadmin', 'infrastructure', 'itil', 'servicenow', 'production support', 'it operations', 'site reliability', 'system administrator'],
    'data mining': ['data mining', 'data analysis', 'data modeling', 'data pipeline', 'etl', 'data science', 'machine learning', 'data warehousing', 'analytics', 'pandas', 'sql', 'big data', 'power bi', 'tableau'],
    'computer science': ['computer science', 'information technology', 'software engineering', 'b.tech', 'b.e.', 'mca', 'bca', 'programming', 'software developer'],
    security: ['security', 'cybersecurity', 'network security', 'infosec', 'cissp', 'ceh', 'cisco ise', 'siem', 'sentinel', 'pki', 'authentication', 'mfa', 'iam', 'firewall'],
    cloud: ['cloud', 'aws', 'azure', 'gcp', 'google cloud', 'kubernetes', 'docker', 'terraform'],
    database: ['database', 'sql', 'mysql', 'postgresql', 'oracle', 'mongodb', 'redis', 'nosql', 'rdbms'],
    architecture: ['architecture', 'architect', 'system design', 'solution architecture', 'enterprise architecture', 'technical architecture'],
    plm: ['plm', 'enovia', '3dexperience', 'catia', 'teamcenter', 'windchill', 'delmia', 'simulia'],
};

function matchSingleSkill(req, candidateSkills, summaryText) {
    const cleanReq = clean(req);
    if (!cleanReq) return null;
    const syns = skillSynonyms[cleanReq] || [cleanReq];

    // 1. Exact match in candidate structured skills
    for (const s of candidateSkills) {
        const cleanS = clean(s);
        if (cleanS === cleanReq || cleanS === normalize(cleanReq)) {
            return s;
        }
    }

    // 2. Synonym match in candidate structured skills
    for (const s of candidateSkills) {
        const cleanS = clean(s);
        for (const syn of syns) {
            if (cleanS === syn || cleanS === normalize(syn)) return s;
            // Safe word boundary regex match (e.g. "GCP Cloud Monitoring" matches "monitoring")
            if (syn.length >= 4) {
                const escaped = syn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                if (new RegExp(`\\b${escaped}\\b`, 'i').test(cleanS)) return s;
            }
        }
    }

    // 3. Match in candidate work summary
    if (summaryText) {
        for (const syn of syns) {
            if (syn.length < 3) continue;
            const escaped = syn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`\\b${escaped}\\b`, 'i').test(summaryText)) {
                return `${syn} (summary)`;
            }
        }
    }

    return null;
}

// A project tool satisfies a skill when it is that skill, or names it as a whole word ("catia v5" for "catia").
const usesSkill = (tool, skill) => tool.key === skill || ` ${tool.key} `.includes(` ${skill} `);

// candidate.handsOn: [{ key, skill, projects, months }] from project work (services/handsOnExperience.js).
// A skill used on projects is stronger evidence than a skill list, so it is checked first.
function projectEvidence(group, handsOn) {
    const skills = group.flatMap(option => (skillSynonyms[clean(option)] || [option]).map(normalize));
    const used = handsOn.filter(tool => skills.some(skill => usesSkill(tool, skill)));
    if (!used.length) return null;
    return { matched: used[0].skill, source: 'projects',
        projects: used.reduce((sum, tool) => sum + tool.projects, 0), months: Math.max(...used.map(tool => tool.months)) };
}

function skillsCheck(required, preferred, meta, candidate) {
    const handsOn = Array.isArray(candidate?.handsOn) ? candidate.handsOn : [];
    const structuredSkills = [
        ...(Array.isArray(meta.primarySkills) ? meta.primarySkills : []),
        ...(Array.isArray(meta.technologies) ? meta.technologies : []),
        ...(Array.isArray(meta.domainKeywords) ? meta.domainKeywords : []),
    ];
    const summaryText = candidate?.workSummary || '';

    const evaluate = (group, type) => {
        const onProjects = projectEvidence(group, handsOn);
        if (onProjects) return { requirement: group.join(' or '), type, ...onProjects };
        let matched = null;
        for (const option of group) {
            matched = matchSingleSkill(option, structuredSkills, summaryText);
            if (matched) break;
        }
        return {
            requirement: group.join(' or '),
            type,
            matched: matched || null,
            source: matched ? 'skills' : null
        };
    };

    const evidence = [
        ...required.map(group => evaluate(group, 'required')),
        ...preferred.map(group => evaluate(group, 'preferred'))
    ];

    if (!evidence.length) {
        return check('not_required', 'No skills specified', 'Add required skills to the job for a meaningful skills check.', { evidence });
    }

    const requiredItems = evidence.filter(item => item.type === 'required');
    const onProjects = requiredItems.filter(item => item.source === 'projects');
    const handsOnNote = onProjects.length
        ? ` Used on projects: ${onProjects.map(item => `${item.requirement} (${item.projects} project${item.projects === 1 ? '' : 's'}${item.months ? `, ${item.months} mo` : ''})`).join('; ')}.`
        : '';
    const matchedRequired = requiredItems.filter(item => item.matched).length;

    if (requiredItems.length > 0) {
        if (matchedRequired === 0) {
            return check('gap', 'No required skills evidenced', 'None of the required skills are evidenced in this candidate profile.', { evidence });
        }
        if (matchedRequired < requiredItems.length) {
            return check('review', `${matchedRequired}/${requiredItems.length} skills evidenced`, `${matchedRequired} of ${requiredItems.length} required skills evidenced in parsed profile.${handsOnNote}`, { evidence });
        }
        return check('match', 'Required skills evidenced', `Every required skill group is supported by candidate skills or experience.${handsOnNote}`, { evidence });
    }

    // Preferred only
    const matchedPreferred = evidence.filter(item => item.matched).length;
    if (matchedPreferred > 0) {
        return check('match', 'Preferred skills evidenced', `${matchedPreferred} preferred skills evidenced.`, { evidence });
    }
    return check('review', 'Preferred skills checked', 'The job has no required skills; review the preferred-skill evidence.', { evidence });
}
function experienceCheck(job, meta) {
    const min = job.minExperience, max = job.maxExperience;
    if (min == null && max == null) return check('not_required', 'Experience not specified', 'No total-experience range was set for this job.');
    if (!numeric(meta.yearsOfExperience)) return check('unknown', 'Experience unknown', 'Total years were not reliably extracted from this resume.');
    const actual = meta.yearsOfExperience;
    if (min != null && actual < min) return check('gap', 'Below requested experience', `${actual} total years; the job requests at least ${min}.`);
    if (max != null && actual > max) return check('review', 'Above requested range', `${actual} total years; the job requests up to ${max}. Confirm fit with the recruiter.`);
    return check('match', 'Within experience range', `${actual} total years meets the requested range. Relevant tenure is not inferred from total years.`);
}
const cities = value => (Array.isArray(value) ? value : String(value || '').split(/\s*(?:\/|;|\bor\b)\s*/i))
    .map(city => normalize(String(city).split(',')[0])).filter(Boolean);
function cityCheck(job, candidate, meta) {
    const target = cities(job.acceptedCities || job.location);
    if (!target.length || (job.workMode === 'remote' && !job.locationRestricted)) return check('not_required', 'No city restriction', 'This job does not require a city match.');
    const actual = cities(candidate.location || meta.location);
    if (actual.some(city => target.includes(city))) return check('match', 'City matches', `Current location: ${candidate.location || meta.location}.`);
    if (cities(meta.preferredCities || []).some(city => target.includes(city))) return check('review', 'Preferred city matches', 'The candidate explicitly prefers this city; confirm relocation.');
    return check(actual.length ? 'review' : 'unknown', actual.length ? 'Confirm relocation' : 'City unknown', actual.length ? 'Current city differs. Relocation willingness is not established.' : 'Current city was not extracted.');
}

const isExplicitlyUnnamed = (name) => {
    if (!name || typeof name !== 'string') return false;
    const clean = name.trim().toLowerCase();
    return ['unnamed', 'unnamed candidate', 'unnamed profile', 'unknown', 'n/a', 'na', 'null', 'none'].includes(clean);
};

function matchPool(job, candidates) {
    for (const key of ['minExperience', 'maxExperience']) if (job[key] != null && !numeric(job[key])) throw new TypeError('Invalid experience range');
    if (job.minExperience != null && job.maxExperience != null && job.minExperience > job.maxExperience) throw new RangeError('Invalid experience range');
    const required = skillGroups(job.requiredSkills), preferred = skillGroups(job.preferredSkills);
    const seen = new Set();
    const results = candidates.filter(candidate => {
        if (!candidate) return false;
        const candidateName = candidate.candidateName || candidate.name;
        if (candidateName && isExplicitlyUnnamed(candidateName)) return false;
        if (seen.has(candidate.id)) return false;
        seen.add(candidate.id);
        return true;
    }).map(candidate => {
        const meta = metadata(candidate);
        const checks = {
            role: roleCheck(job.title, meta.originalJobTitle, meta.normalizedRole || candidate.role),
            skills: skillsCheck(required, preferred, meta, candidate),
            experience: experienceCheck(job, meta), city: cityCheck(job, candidate, meta),
        };
        const reviewRequired = Object.values(checks).some(item => !['match', 'not_required'].includes(item.status));
        const category = checks.role.status === 'gap' ? 'different_role' : checks.role.status === 'match' && !reviewRequired ? 'ready_to_review' : 'verify_details';
        return { candidateId: candidate.id, name: (candidate.candidateName || candidate.name || candidate.id || '').trim(),
            role: meta.originalJobTitle || candidate.role || null, location: candidate.location || meta.location || null,
            experience: numeric(meta.yearsOfExperience) ? meta.yearsOfExperience : null,
            summary: candidate.workSummary || '', checks, category };
    });
    // Lexicographic checks, not a weighted score: role always decides the first ordering.
    const order = { match: 0, review: 1, unknown: 2, gap: 3, not_required: 0 };
    return results.sort((a, b) => {
        for (const key of ['role', 'skills', 'experience', 'city']) {
            const difference = order[a.checks[key].status] - order[b.checks[key].status];
            if (difference) return difference;
        }
        return String(a.candidateId).localeCompare(String(b.candidateId));
    });
}
module.exports = { matchPool, normalize, VERSION };
