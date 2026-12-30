/**
 * Company Normalizer
 * Provides canonical employer naming, alias mapping, and deduplication for candidate profiles.
 */

const normalizeForMatch = (str) => {
    if (!str) return '';
    return String(str)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // strip diacritics / accents: è -> e, etc.
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
};

const isGarbageCompany = (raw) => {
    if (!raw) return true;
    const clean = String(raw).trim().toLowerCase();
    return (
        clean === '' ||
        clean.length < 2 ||
        [
            '...', '-', '--', '---', 'none', 'n/a', 'na', 'null', 'undefined',
            'confidential', 'career confidential', 'aerospace industry', 'automotive industry', 'it industry', 'other'
        ].includes(clean) ||
        /^[^a-z0-9]+$/i.test(clean)
    );
};

const CANONICAL_COMPANIES = [
    {
        name: 'L&T Technology Services (LTTS)',
        aliases: [
            'l&t technology services',
            'l&t technology services ltd',
            'l&t technology services ltd.',
            'l&t technology services limited',
            'l&t technology services (ltts)',
            'l&t technology service',
            'l & t technology service',
            'l & t technology services',
            'l&t tech services',
            'larsen & toubro technology services',
            'larsen and toubro technology services',
            'larsen and toubro infotech',
            'ltts',
        ],
        industry: 'Engineering & R&D Services',
    },
    {
        name: 'Renault Nissan (RNTBCI)',
        aliases: [
            'renault nissan',
            'renault nissan technology & business centre india',
            'renault nissan technology and business centre india',
            'renault nissan technology and business centre india (rntbci)',
            'renault nissan technology & business centre india (rntbci)',
            'renault nissan technology & business center india',
            'renault nissan technology and business center india',
            'renault nissan technology & business centre',
            'renault and nissan technology business centre india',
            'renault group technology and business centre',
            'renault-nissan technical business center india',
            'renault & nissan technologies business center',
            'renault & nissan technology & business centre india',
            'renault india / nissan india',
            'renault group',
            'renault groups',
            'renault',
            'rntbci',
        ],
        industry: 'Automotive & Mobility Engineering',
    },
    {
        name: 'Mahindra & Mahindra',
        aliases: [
            'mahindra & mahindra',
            'mahindra & mahindra limited',
            'mahindra & mahindra ltd',
            'mahindra and mahindra',
            'mahindra and mahindra limited',
            'mahindra and mahindra ltd',
            'mahindra automotive',
            'mahindra automotives',
            'mahindra group',
            'mahindra',
            'mahindra research valley',
            'mahindra research valley (gsquare technology pvt ltd)',
            'mahindra research valley gsquare technology',
            'mahindra defence systems',
            'mahindra defense system',
            'mahindra integrated business solutions (mibs)',
            'mahindra last mile mobility',
            'mahindra trucks and buses division',
            'mahindra trucks & buses',
        ],
        industry: 'Automotive & Industrial Manufacturing',
    },
    {
        name: 'Mercedes-Benz R&D India (MBRDI)',
        aliases: [
            'mercedes-benz r&d india (mbrdi)',
            'mercedes benz r&d india (mbrdi)',
            'mercedes benz r and d india',
            'mercedes benz r and d india mbrdi',
            'mercedes - benz research and development india',
            'mercedes benz research & development',
            'mercedes-benz',
            'mercedes benz',
            'mercedes benz india',
            'mbrdi',
            'daimler',
            'daimler india commercial vehicles',
            'daimler trucks (extern xpheno pvt.ltd)',
        ],
        industry: 'Automotive Engineering & R&D',
    },
    {
        name: 'Tata Consultancy Services (TCS)',
        aliases: [
            'tcs',
            'tata consultancy services',
            'tata consultancy services (tcs)',
            'tata consultancy services(tcs)',
            'tata consultancy services ltd',
            'tata consultancy services limited',
            'tcs ltd',
            'tcs limited',
            'tcs e-serve',
            'tata consultancy',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Tata Technologies',
        aliases: [
            'tata technologies',
            'tata technologies ltd',
            'tata technologies ltd.',
            'tata technologies limited',
            'tata tech',
        ],
        industry: 'Engineering & Technology Services',
    },
    {
        name: 'Tata Motors',
        aliases: [
            'tata motors',
            'tata motors ltd',
            'tata motors limited',
            'tata motors body solution',
            'tata motors digital.ai labs',
        ],
        industry: 'Automotive',
    },
    {
        name: 'Tata Elxsi',
        aliases: [
            'tata elxsi',
            'tata elxsi ltd',
            'tata elxsi limited',
        ],
        industry: 'Design & Technology Services',
    },
    {
        name: 'Tata Advanced Systems',
        aliases: [
            'tata advanced systems',
            'tata advanced systems limited',
            'tasl',
        ],
        industry: 'Aerospace & Defense',
    },
    {
        name: 'Tata Electronics',
        aliases: [
            'tata electronics',
            'apple operations / npi manufacturing ecosystem (tata electronics)',
        ],
        industry: 'Electronics Manufacturing',
    },
    {
        name: 'Actalent',
        aliases: [
            'actalent',
            'actalent (allegis group)',
            'actalent allegis group',
            'actalent india',
            'actalent services',
        ],
        industry: 'Engineering & Sciences Services',
    },
    {
        name: 'Actualize Consulting Engineers',
        aliases: [
            'actualize',
            'actualize consulting engineers',
            'actualize consulting engineers (india)',
            'actualize consulting engineers india',
        ],
        industry: 'Engineering Consulting',
    },
    {
        name: 'Addnode (Technia)',
        aliases: [
            'addnode india',
            'addnode india pvt ltd (for technia uk)',
            'addnode india pvt ltd for technia uk',
            'addnode',
            'technia',
        ],
        industry: 'PLM Software & Consulting',
    },
    {
        name: 'Affordable Robotics & Automation',
        aliases: [
            'affordable robotic & automation',
            'affordable robotics & automation',
            'affordable robotic and automation',
            'affordable robotics and automation',
        ],
        industry: 'Industrial Automation',
    },
    {
        name: 'Alphabets Digital Labs',
        aliases: [
            'alphabets digital labs',
            'alphaabets digital labs',
        ],
        industry: 'Digital Engineering',
    },
    {
        name: 'Applied Materials',
        aliases: [
            'applied materials',
            'applied material',
        ],
        industry: 'Semiconductor & Materials Engineering',
    },
    {
        name: 'Aptiv',
        aliases: [
            'aptiv',
            'aptiv connection systems india',
            'aptiv connection systems',
        ],
        industry: 'Automotive Technology',
    },
    {
        name: 'Ashok Leyland',
        aliases: [
            'ashok leyland',
            'ashokleyland technical centre',
            'ashok leyland technical centre',
            'ashok leyland technical center',
            'ashok leyland-switch mobility',
            'ashok leyland switch mobility',
            'ashok leyland r&d',
            'ashok leyland r and d',
        ],
        industry: 'Automotive & Commercial Vehicles',
    },
    {
        name: 'Best Engineering Aids & Consultancies (BEACON)',
        aliases: [
            'best engineering aids & consultancies',
            'best engineering aids & consultancies (beacon)',
            'best engineering aids and consultancies',
            'beacon india',
            'beacon',
        ],
        industry: 'Engineering CAD/PLM Services',
    },
    {
        name: 'Cummins',
        aliases: [
            'cummins',
            'cummins india',
            'cummins technologies india',
        ],
        industry: 'Power Solutions & Engines',
    },
    {
        name: 'EDAG Production Solutions',
        aliases: [
            'edag',
            'edag group',
            'edag production solutions',
            'edag production solutions india',
            'edag production solution india',
        ],
        industry: 'Automotive Engineering',
    },
    {
        name: 'Faurecia (Forvia)',
        aliases: [
            'faurecia',
            'forvia',
            'faurecia seating systems india',
            'faurecia india',
            'forvia india',
        ],
        industry: 'Automotive Components',
    },
    {
        name: 'Goken America',
        aliases: [
            'goken america',
            'goken global technology',
            'goken technology india',
            'goken india',
            'goken',
        ],
        industry: 'Engineering Consulting',
    },
    {
        name: 'Grupo Antolin',
        aliases: [
            'antolin',
            'antolin dbs',
            'grupo antolin',
        ],
        industry: 'Automotive Interiors',
    },
    {
        name: 'Hero MotoCorp',
        aliases: [
            'hero moto',
            'hero motocorp',
        ],
        industry: 'Two-Wheeler Automotive',
    },
    {
        name: 'International Tractors (Solis)',
        aliases: [
            'international tractor',
            'international tractor ltd (solis export)',
            'international tractor ltd solis export',
            'international tractors',
        ],
        industry: 'Agricultural Machinery',
    },
    {
        name: 'Isuzu Motors',
        aliases: [
            'isuzu motor india',
            'isuzu motor india pvt',
            'isuzu motors',
            'isuzu',
        ],
        industry: 'Automotive & Commercial Vehicles',
    },
    {
        name: 'Jindal Stainless',
        aliases: [
            'jindal stainless',
            'jindal stainless (jsl)',
            'jindal stainless jsl',
            'jindal stainless steel',
            'jsl',
        ],
        industry: 'Steel & Manufacturing',
    },
    {
        name: 'John Deere',
        aliases: [
            'john deere',
            'john deere india',
            'john deere technology center india',
        ],
        industry: 'Agricultural & Construction Equipment',
    },
    {
        name: 'KK Wind Solutions',
        aliases: [
            'k k wind soluation',
            'k k wind soluation india',
            'kk wind solutions',
        ],
        industry: 'Wind & Renewable Energy',
    },
    {
        name: 'Lam Research',
        aliases: [
            'lam research',
            'lam research india',
        ],
        industry: 'Semiconductors & Materials',
    },
    {
        name: 'MAN Truck & Bus',
        aliases: [
            'man truck & bus',
            'man truck & bus india',
            'man truck & bus india pvt',
        ],
        industry: 'Commercial Vehicles',
    },
    {
        name: 'Mold-Tek Technologies',
        aliases: [
            'moldtek',
            'moldtek technologies',
            'mold tek technologies',
            'mold-tek technologies',
        ],
        industry: 'Engineering Design Services',
    },
    {
        name: 'National Engineering Industries (NBC Bearings)',
        aliases: [
            'national engineering industries',
            'national engineering industries ltd. (nbc bearings)',
            'national engineering industries ltd nbc bearings',
            'nbc bearings',
        ],
        industry: 'Bearings & Manufacturing',
    },
    {
        name: 'Neel Metal Products (JBM Group)',
        aliases: [
            'neel metal products',
            'neel metal products ltd. (jbm group)',
            'neel metal products ltd jbm group',
            'jbm group',
        ],
        industry: 'Automotive Sheet Metal',
    },
    {
        name: 'Neurealm',
        aliases: [
            'neurealm',
            'neurealm (gavs technologies pvt ltd)',
            'neurealm gavs technologies pvt ltd',
        ],
        industry: 'IT & Digital Services',
    },
    {
        name: 'OLCI Engineering',
        aliases: [
            'olci engineering',
            'olci engineering india',
            'o. l.c.i. engineering india',
            'o.l.c.i engineering india',
            'o l c i engineering india',
        ],
        industry: 'Tooling & BIW Engineering',
    },
    {
        name: 'Quest Global',
        aliases: [
            'quest global',
            'quest global engineering',
        ],
        industry: 'Engineering Services',
    },
    {
        name: 'RGBSI',
        aliases: [
            'rgbsi',
            'rgbsi india',
        ],
        industry: 'Engineering & Workforce Solutions',
    },
    {
        name: 'SACHA Engineering',
        aliases: [
            'sacha engineering',
            'sacha engineering india',
            'sacha.engineering india',
        ],
        industry: 'Mechanical Engineering',
    },
    {
        name: 'Safran',
        aliases: [
            'safran',
            'safran india',
            'safran aircraft engines',
            'safran data systems',
            'safran digit india',
            'safran electrical and power india',
            'safran engineering',
        ],
        industry: 'Aerospace & Defense',
    },
    {
        name: 'Schneider Electric',
        aliases: [
            'schneider electric',
            'schneider electric india',
        ],
        industry: 'Energy Management & Automation',
    },
    {
        name: 'Skyron Software',
        aliases: [
            'skyron software',
            'skyron software solutions',
        ],
        industry: 'Software Solutions',
    },
    {
        name: 'Textron',
        aliases: [
            'textron',
            'textron india',
            'textron india pvt ltd (kautex)',
            'textron india pvt ltd kautex',
        ],
        industry: 'Aerospace & Industrial',
    },
    {
        name: 'ThyssenKrupp Automotive',
        aliases: [
            'thyssenkrupp automotive body solutions',
            'thyssenkrupp automotive body',
            'thyssenkrupp',
            'thyssen krupp',
        ],
        industry: 'Automotive Engineering',
    },
    {
        name: 'Vestas Wind Systems',
        aliases: [
            'vestas',
            'vestas wind systems',
            'vestas wind technology',
            'vestas wind technology (india)',
            'vestas wind technology india',
        ],
        industry: 'Wind & Renewable Energy',
    },
    {
        name: 'Volvo Group',
        aliases: [
            'volvo',
            'volvo group',
            'volvo trucks',
            'volvo india',
        ],
        industry: 'Automotive & Commercial Vehicles',
    },
    {
        name: 'Volkswagen Group',
        aliases: [
            'volkswagen',
            'volkswagen group',
            'volkswagen india',
            'vw',
        ],
        industry: 'Automotive',
    },
    {
        name: 'WePLM',
        aliases: [
            'weplm',
            'we plm',
            'we plm india',
            'we. plm india',
            'damen - weplm',
        ],
        industry: 'PLM Consulting',
    },
    {
        name: 'Accenture',
        aliases: [
            'accenture',
            'accenture solutions',
            'accenture solutions pvt ltd',
            'accenture solutions pvt. ltd.',
            'accenture solutions india private limited',
            'accenture solutions india private limited.',
            'accenture strategy & consulting',
            'accenture strategy',
            'accenture pvt ltd',
            'accenture consulting',
            'accenture technology solutions',
        ],
        industry: 'IT Services & Management Consulting',
    },
    {
        name: 'Capgemini',
        aliases: [
            'capgemini',
            'capgemini engineering',
            'capgemini india',
            'capgemini technology services india limited',
            'capgemini technology services',
            'capgemini solutions',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Infosys',
        aliases: [
            'infosys',
            'infosys limited',
            'infosys ltd',
            'infosys technologies',
            'infosys bpm',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'HCLTech',
        aliases: [
            'hcl',
            'hcltech',
            'hcl tech',
            'hcl technologies',
            'hcl technologies limited',
            'hcl technologies ltd',
            'hcl technologies ltd.',
            'hcl tech pvt ltd.',
            'hcl tech pvt ltd',
            'hcltech pvt. ltd.',
            'hcl technologies pvt ltd',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Cognizant',
        aliases: [
            'cognizant',
            'cognizant technology solutions',
            'cognizant technology solutions india pvt ltd',
            'cts',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Tech Mahindra',
        aliases: [
            'tech mahindra',
            'tech mahindra limited',
            'tech mahindra ltd',
            'techm',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Alstom',
        aliases: [
            'alstom',
            'alstom transport',
            'alstom transportation',
            'alstom transport india limited',
            'alstom transport india ltd',
        ],
        industry: 'Rail & Transportation Engineering',
    },
    {
        name: 'Valeo',
        aliases: [
            'valeo',
            'valeo india',
            'valeo india private limited',
            'valeo india pvt ltd',
        ],
        industry: 'Automotive Components & Systems',
    },
    {
        name: 'Sopra Steria',
        aliases: [
            'sopra steria',
            'sopra steria india',
            'sopra steria india limited',
        ],
        industry: 'IT Services & Digital Transformation',
    },
    {
        name: 'Wipro',
        aliases: [
            'wipro',
            'wipro limited',
            'wipro ltd',
            'wipro technologies',
        ],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Segula Technologies',
        aliases: [
            'segula',
            'segula technologies',
            'segula technologies india',
        ],
        industry: 'Engineering Consulting',
    },
    {
        name: 'Alten India',
        aliases: [
            'alten',
            'alten india',
            'alten india private limited',
            'alten india pvt ltd',
        ],
        industry: 'Engineering & Technology Consulting',
    },
    {
        name: 'Boeing',
        aliases: [
            'boeing',
            'boeing india',
            'boeing india pvt limited',
            'boeing india pvt. ltd. (bipl)',
            'boeing company',
        ],
        industry: 'Aerospace & Defense',
    },
    {
        name: 'Atlas Copco',
        aliases: [
            'atlas copco',
            'atlas copco group',
            'atlas copco india ltd.',
            'atlas copco ltd.',
        ],
        industry: 'Industrial Equipment',
    },
    {
        name: 'Airbus',
        aliases: [
            'airbus',
            'airbus group',
            'airbus group india pvt ltd',
        ],
        industry: 'Aerospace & Aviation',
    },
    {
        name: 'Brose India Automotive Systems',
        aliases: ['brose india automotive systems', 'brose india', 'brose'],
        industry: 'Automotive Components',
    },
    {
        name: 'ITC Infotech',
        aliases: ['itc infotech', 'itc infotech india'],
        industry: 'IT Services & Consulting',
    },
    {
        name: 'Creative Synergies Consulting',
        aliases: ['creative synergies consulting india', 'creative synergies', 'creative synergies group'],
        industry: 'Engineering & Digital Solutions',
    },
    {
        name: 'Intelizign Lifecycle',
        aliases: ['intelizign lifecycle', 'intelizign life-cycle', 'intelizign'],
        industry: 'PLM Consulting',
    }
];

/**
 * Strips legal entity suffixes, punctuation, and cleans company string.
 */
function cleanCompanyString(raw) {
    if (!raw) return '';
    let s = String(raw).trim();
    // Normalize unicode spaces / quotes
    s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');

    // Remove common trailing legal suffixes
    const suffixRegex = /\s*(?:private\s+limited|pvt\.?\s*ltd\.?|private\s+ltd\.?|\(p\)\s*ltd\.?|pvt\.?|ltd\.?|limited|inc\.?|llc|gmbh|corp\.?|corporation)\.?\s*$/i;

    // Apply regex multiple times in case of compound endings
    for (let i = 0; i < 3; i++) {
        const next = s.replace(suffixRegex, '').trim();
        if (next === s || next.length < 2) break;
        s = next;
    }

    // Remove trailing dashes, dots, commas
    s = s.replace(/[,\-–.]\s*$/, '').trim();
    s = s.replace(/^[,\-–.]\s*/, '').trim();

    // Standard title casing for fallback words if all uppercase or lowercase
    if (s === s.toUpperCase() || s === s.toLowerCase()) {
        s = s.split(/\s+/).map(word => {
            if (['and', '&', 'of', 'in', 'the'].includes(word.toLowerCase())) return word.toLowerCase();
            return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        }).join(' ');
    }

    return s;
}

/**
 * Resolves raw employer string to canonical company name and aliases.
 */
function resolveCanonicalCompany(raw) {
    if (isGarbageCompany(raw)) return null;

    const norm = normalizeForMatch(raw);
    if (!norm || norm.length < 2) return null;

    // 1. Direct exact match on canonical name or aliases
    for (const c of CANONICAL_COMPANIES) {
        if (normalizeForMatch(c.name) === norm) return c;
        for (const alias of c.aliases) {
            if (normalizeForMatch(alias) === norm) return c;
        }
    }

    // 2. Word-boundary partial match on aliases (min 4 chars)
    for (const c of CANONICAL_COMPANIES) {
        for (const alias of c.aliases) {
            const aNorm = normalizeForMatch(alias);
            if (aNorm.length >= 4) {
                const regex = new RegExp(`(^|\\s)${aNorm}(\\s|$)`, 'i');
                if (regex.test(norm)) {
                    return c;
                }
            }
        }
    }

    // 3. Fallback: clean company string & proper format
    let cleaned = cleanCompanyString(raw);
    cleaned = cleaned.replace(/\s+(?:India|Pvt|Ltd|Limited)\s*$/i, '').trim();
    if (isGarbageCompany(cleaned)) return null;

    return {
        name: cleaned.length >= 2 ? cleaned : raw.trim(),
        aliases: [raw.trim().toLowerCase(), cleaned.toLowerCase()],
        industry: null,
    };
}

module.exports = {
    CANONICAL_COMPANIES,
    resolveCanonicalCompany,
    cleanCompanyString,
    isGarbageCompany,
    normalizeForMatch,
};
