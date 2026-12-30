const DEFAULT_CITIES = [
    'Mumbai',
    'Delhi',
    'Bengaluru',
    'Hyderabad',
    'Chennai',
    'Kolkata',
    'Pune',
    'Ahmedabad',
    'Jaipur',
    'Surat',
    'Lucknow',
    'Kanpur',
    'Nagpur',
    'Indore',
    'Bhopal',
    'Patna',
    'Vadodara',
    'Ludhiana',
    'Agra',
    'Nashik',
    'Faridabad',
    'Meerut',
    'Rajkot',
    'Varanasi',
    'Srinagar',
    'Aurangabad',
    'Dhanbad',
    'Amritsar',
    'Navi Mumbai',
    'Coimbatore'
];

const DEFAULT_DEPARTMENTS = [
    'Engineering',
    'IT',
    'Product Management',
    'Project Management',
    'Human Resources',
    'Finance',
    'Sales',
    'Marketing',
    'Operations',
    'Customer Support',
    'Design',
    'Quality Assurance',
    'Data Science',
    'DevOps',
    'Information Security'
];

const DEFAULT_SKILLS = [
    'JavaScript',
    'TypeScript',
    'React',
    'Node.js',
    'Express.js',
    'MongoDB',
    'SQL',
    'Python',
    'Java',
    'C#',
    'AWS',
    'Docker',
    'Kubernetes',
    'Git',
    'REST API',
    'GraphQL',
    'UI/UX Design',
    'Project Management',
    'Data Analysis',
    'Machine Learning',
    'Testing',
    'CI/CD',
    'Agile',
    'Figma',
    'Next.js',
    'HTML',
    'CSS',
    'Tailwind CSS',
    'PostgreSQL',
    'Communication'
];

const SPECIAL_LABELS = new Map([
    ['it', 'IT'],
    ['hr', 'HR'],
    ['qa', 'QA'],
    ['ui', 'UI'],
    ['ux', 'UX'],
    ['ci/cd', 'CI/CD'],
    ['aws', 'AWS'],
    ['sql', 'SQL'],
    ['nosql', 'NoSQL'],
    ['api', 'API'],
    ['apis', 'APIs'],
    ['devops', 'DevOps'],
    ['node.js', 'Node.js'],
    ['express.js', 'Express.js'],
    ['react.js', 'React.js'],
    ['next.js', 'Next.js'],
    ['ai/ml', 'AI/ML'],
    ['ml', 'ML']
]);

// ── Skill names ──────────────────────────────────────────────────────────────
// A skill is first looked up as a whole in a table of canonical display names and
// the spellings that mean the same thing; only an unknown skill falls back to the
// per-token formatting below, which lower-cases tokens apart from an acronym, a
// CamelCase name or a SPECIAL_LABELS entry. Per-token formatting alone would give
// "Nestjs", "Postgresql" and "Github Actions", and keep both "Go" and "Golang". The
// table's canonical forms are the ones the seed uses where there is one.
const { TECHNOLOGIES } = require('../services/ingestion/techLexicon');

// Display names that differ from the lexicon's canonical name because the seed
// (DEFAULT_SKILLS) or SPECIAL_LABELS stores them that way.
const DISPLAY_OVERRIDES = {
    Express: 'Express.js',
    'REST APIs': 'REST API',
    Rails: 'Ruby on Rails',
};

// Spellings that are too generic to fold in the resume-prose lexicon but are
// unambiguous as a whole skill typed into a job form: "Node", "Golang", "JS".
const WHOLE_LABEL_ALIASES = {
    Go: ['golang', 'go lang'],
    'Node.js': ['node'],
    JavaScript: ['js'],
    TypeScript: ['ts'],
    'Vue.js': ['vue'],
    Express: ['express'],
    'REST APIs': ['rest'],
    PostgreSQL: ['postgres', 'postgre sql', 'psql'],
    MongoDB: ['mongo'],
    Kubernetes: ['k8s'],
    'C++': ['cpp'],
};

// Skills the code lexicon has no entry for.
const EXTRA_SKILLS = {
    'CI/CD': ['cicd', 'ci cd', 'ci-cd'],
    'UI/UX Design': ['ui/ux', 'ui ux', 'ux/ui', 'ui ux design', 'ui/ux designer'],
    'REST API': ['restful', 'restful services'],
    NoSQL: ['no sql', 'nosql databases'],
    DevOps: ['dev ops'],
    Microservices: ['micro services', 'microservice', 'micro service'],
    'Machine Learning': ['machine-learning'],
    'AI/ML': ['ai ml', 'ai-ml'],
    AI: ['artificial intelligence'],
    'Data Analysis': ['data analytics'],
    'Project Management': [],
    Agile: ['agile methodology', 'agile methodologies'],
    Scrum: [],
    Linux: [],
    '.NET': ['dotnet', 'dot net'],
    GitHub: ['git hub'],
    GitLab: ['git lab'],
    Bitbucket: [],
    NLP: ['natural language processing'],
    LLM: ['llms', 'large language models'],
    'Deep Learning': [],
    'Computer Vision': [],
    'Data Science': [],
    'Power BI': ['powerbi', 'microsoft power bi'],
    Tableau: [],
    SAP: [],
    ETL: [],
    SEO: [],
    ERP: [],
    CRM: [],
    SaaS: ['software as a service'],
    Communication: ['communication skills'],
    Testing: [],
    'Unit Testing': ['unit tests'],
    'Tailwind CSS': [],
};

// Lexicon spellings that are also ordinary words or a different, larger thing.
const NO_FOLD = new Set(['spring', 'canvas', 'lambda', 'express', 'node', 'rest', 'net', 'rag', 'angularjs']);

// Spellings that are ordinary English words (or label-only shorthand) as well as a skill:
// safe as a whole typed label, never as a case-insensitive hit in free text. A layer that
// searches prose trusts them only capitalised or in capitals ("Node", "REST", "Rails").
const GENERIC_SPELLINGS = new Set([...NO_FOLD].filter((word) => word !== 'angularjs').concat('rails'));

// "node.js", "Node JS", "nodejs" and "NODE-JS" are one key: letters, digits, + and #.
const skillKey = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9+#]/g, '');

const SKILL_BY_KEY = new Map();
// canonical display name -> every spelling that folds to it (the reverse of the map above).
const SPELLINGS_BY_DISPLAY = new Map();
const registerSkill = (display, spellings) => {
    for (const spelling of [display, ...spellings]) {
        const key = skillKey(spelling);
        if (key && !SKILL_BY_KEY.has(key)) {
            SKILL_BY_KEY.set(key, display);
            if (!SPELLINGS_BY_DISPLAY.has(display)) SPELLINGS_BY_DISPLAY.set(display, []);
            SPELLINGS_BY_DISPLAY.get(display).push(String(spelling).trim());
        }
    }
};
// Order matters only for a spelling two entries share: the first registration wins,
// so the explicit tables go first and the lexicon fills in the rest.
for (const [name, spellings] of Object.entries(EXTRA_SKILLS)) registerSkill(name, spellings);
for (const [name, spellings] of Object.entries(WHOLE_LABEL_ALIASES)) registerSkill(DISPLAY_OVERRIDES[name] || name, spellings);
for (const [name, aliases] of Object.entries(TECHNOLOGIES)) {
    const display = DISPLAY_OVERRIDES[name] || name;
    // Only the lexicon's own name and its long-form aliases: its short, ambiguous
    // ones ("s3", "lambda", "spring", "canvas", "rag", ".net") stay out, because
    // here they would rename a skill the recruiter typed deliberately.
    registerSkill(display, aliases.filter((alias) => skillKey(alias).length > 3 && !NO_FOLD.has(skillKey(alias))));
}

/**
 * The canonical display name for a skill typed any common way, or null when it is
 * not one this table knows. "golang" and "Go" both give "Go"; "postgres" gives
 * "PostgreSQL"; "K8s" gives "Kubernetes".
 */
const canonicalSkill = (value) => SKILL_BY_KEY.get(skillKey(toWords(value))) || null;

/**
 * The canonical name plus every spelling registered for it ("Go" -> Go, golang), so a
 * layer that has to find a skill in free text can look for all of them. [] when the
 * name is not one this table knows.
 */
const skillSpellings = (value) => {
    const display = canonicalSkill(value);
    return display ? [display, ...(SPELLINGS_BY_DISPLAY.get(display) || [])] : [];
};

const toWords = (value) => String(value || '')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeOptionLabel = (value) => toWords(value).toLowerCase();

const formatToken = (token, { keepTyped = false } = {}) => {
    const clean = token.trim();
    if (!clean) return '';
    const special = SPECIAL_LABELS.get(clean.toLowerCase());
    if (special) return special;
    // A skill typed as an acronym ("ETL", "SAP") or a CamelCase name ("GitHub",
    // "iOS") was written that way on purpose; lower-casing it would give "Github"
    // and "Etl".
    if (keepTyped && (/^[A-Z0-9][A-Z0-9+#&/.-]{1,5}$/.test(clean) || /^[a-zA-Z]+[a-z][A-Z]/.test(clean) || /^[a-z][A-Z]/.test(clean))) return clean;
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
};

const formatLabel = (type, value) => {
    const cleaned = toWords(value);
    if (!cleaned) return '';

    if (type === 'city') {
        const base = cleaned.replace(/,\s*india$/i, '').split(',')[0].trim();
        return base
            .split(' ')
            .map(formatToken)
            .join(' ');
    }

    if (type === 'skill') {
        return canonicalSkill(cleaned) || cleaned
            .split(' ')
            .map((token) => formatToken(token, { keepTyped: true }))
            .join(' ');
    }

    return cleaned
        .split(' ')
        .map(formatToken)
        .join(' ');
};

const sanitizeOptionValue = (type, value) => {
    const formatted = formatLabel(type, value);
    const normalized = normalizeOptionLabel(formatted);
    return {
        label: formatted,
        normalizedLabel: normalized
    };
};

const sanitizeSkills = (skills = []) => {
    const unique = new Map();
    for (const skill of Array.isArray(skills) ? skills : []) {
        const sanitized = sanitizeOptionValue('skill', skill);
        if (sanitized.label && !unique.has(sanitized.normalizedLabel)) {
            unique.set(sanitized.normalizedLabel, sanitized.label);
        }
    }
    return [...unique.values()];
};

/**
 * The skill labels with synonyms folded into one: a stored catalog that holds
 * both "Golang" and "Go" shows one. Stored
 * rows are not rewritten; the first label seen for a canonical name is kept as is
 * when it IS the canonical name, otherwise the canonical name stands in for it.
 */
const uniqueSkillLabels = (labels = []) => {
    const out = new Map();
    for (const raw of Array.isArray(labels) ? labels : []) {
        const label = canonicalSkill(raw) || toWords(raw);
        if (label && !out.has(normalizeOptionLabel(label))) out.set(normalizeOptionLabel(label), label);
    }
    return [...out.values()];
};

const upsertJobOptions = async (prisma, type, values) => {
    const cleanValues = [];
    for (const rawValue of Array.isArray(values) ? values : [values]) {
        const sanitized = sanitizeOptionValue(type, rawValue);
        if (sanitized.label && !cleanValues.some((item) => item.normalizedLabel === sanitized.normalizedLabel)) {
            cleanValues.push(sanitized);
        }
    }

    if (!cleanValues.length) return;

    await Promise.all(cleanValues.map((option) => prisma.jobOption.upsert({
        where: {
            type_normalizedLabel: {
                type,
                normalizedLabel: option.normalizedLabel
            }
        },
        update: {
            label: option.label
        },
        create: {
            type,
            label: option.label,
            normalizedLabel: option.normalizedLabel
        }
    })));
};

const syncJobCatalogOptions = async (prisma, payload = {}) => {
    const city = payload.location ? sanitizeOptionValue('city', payload.location).label : '';
    const department = payload.department ? sanitizeOptionValue('department', payload.department).label : '';
    const requiredSkills = sanitizeSkills(payload.requiredSkills);
    const preferredSkills = sanitizeSkills(payload.preferredSkills);

    await Promise.all([
        city ? upsertJobOptions(prisma, 'city', [city]) : Promise.resolve(),
        department ? upsertJobOptions(prisma, 'department', [department]) : Promise.resolve(),
        upsertJobOptions(prisma, 'skill', [...requiredSkills, ...preferredSkills])
    ]);

    return {
        location: city || null,
        department: department || null,
        requiredSkills,
        preferredSkills
    };
};

const seedDefaultJobOptions = async (prisma) => {
    await Promise.all([
        upsertJobOptions(prisma, 'city', DEFAULT_CITIES),
        upsertJobOptions(prisma, 'department', DEFAULT_DEPARTMENTS),
        upsertJobOptions(prisma, 'skill', DEFAULT_SKILLS)
    ]);
};

module.exports = {
    DEFAULT_CITIES,
    DEFAULT_DEPARTMENTS,
    DEFAULT_SKILLS,
    formatLabel,
    canonicalSkill,
    skillSpellings,
    GENERIC_SPELLINGS,
    uniqueSkillLabels,
    normalizeOptionLabel,
    sanitizeOptionValue,
    sanitizeSkills,
    upsertJobOptions,
    syncJobCatalogOptions,
    seedDefaultJobOptions
};
