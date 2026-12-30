/**
 * City normalization dictionary and resolver.
 * Maps multiple spelling variations, regional names, and trailing suffixes
 * (e.g. "Bangalore", "Bengaluru", "Bangalore, India", "Bengaluru, India")
 * to single canonical City master entries.
 */

const CANONICAL_CITIES = [
    {
        name: 'Bengaluru',
        state: 'Karnataka',
        country: 'India',
        aliases: [
            'bangalore', 'bengaluru', 'banglore', 'bangalore, india', 'bengaluru, india',
            'bangalore south', 'bangalore north', 'bangalore urban', 'bangalore rural',
            'bengaluru south', 'bengaluru north', 'bengaluru, karnataka', 'bangalore, karnataka',
            'whitefield', 'electronic city', 'koramangala', 'indiranagar'
        ]
    },
    {
        name: 'Pune',
        state: 'Maharashtra',
        country: 'India',
        aliases: [
            'pune', 'poona', 'pune, india', 'pune, maharashtra',
            'pimpri chinchwad', 'pimpri-chinchwad', 'pimpri chinchwad, india',
            'pimpri-chinchwad, india', 'pimpri', 'chinchwad', 'hinjewadi', 'hadapsar', 'wakad'
        ]
    },
    {
        name: 'Chennai',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: [
            'chennai', 'madras', 'chennai, india', 'chennai, tamil nadu', 'chennai, tamilnadu',
            'ambattur', 'omr', 'guindy', 'sholinganallur'
        ]
    },
    {
        name: 'Hyderabad',
        state: 'Telangana',
        country: 'India',
        aliases: [
            'hyderabad', 'hyderabad, india', 'hyderabad, ts', 'hyderabad, telangana',
            'hyderabad, andhra pradesh', 'secunderabad', 'hitec city', 'gachibowli', 'madhapur',
            'cyberabad'
        ]
    },
    {
        name: 'Mumbai',
        state: 'Maharashtra',
        country: 'India',
        aliases: [
            'mumbai', 'bombay', 'mumbai, india', 'mumbai, maharashtra',
            'navi mumbai', 'navi mumbai, india', 'thane', 'thane, india', 'andheri', 'powai'
        ]
    },
    {
        name: 'New Delhi',
        state: 'Delhi',
        country: 'India',
        aliases: [
            'new delhi', 'delhi', 'new delhi, india', 'delhi, india', 'delhi ncr', 'ncr'
        ]
    },
    {
        name: 'Noida',
        state: 'Uttar Pradesh',
        country: 'India',
        aliases: [
            'noida', 'greater noida', 'noida, india', 'greater noida, india', 'noida, uttar pradesh'
        ]
    },
    {
        name: 'Gurugram',
        state: 'Haryana',
        country: 'India',
        aliases: [
            'gurugram', 'gurgaon', 'gurugram, india', 'gurgaon, india',
            'gurgaon, haryana', 'gurugram, haryana'
        ]
    },
    {
        name: 'Kolkata',
        state: 'West Bengal',
        country: 'India',
        aliases: [
            'kolkata', 'calcutta', 'kolkata, india', 'calcutta, india', 'kolkata, west bengal'
        ]
    },
    {
        name: 'Coimbatore',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['coimbatore', 'coimbatore, india', 'kovai']
    },
    {
        name: 'Indore',
        state: 'Madhya Pradesh',
        country: 'India',
        aliases: ['indore', 'indore, india', 'indore, madhya pradesh']
    },
    {
        name: 'Kochi',
        state: 'Kerala',
        country: 'India',
        aliases: ['kochi', 'cochin', 'kochi, india', 'ernakulam']
    },
    {
        name: 'Nagpur',
        state: 'Maharashtra',
        country: 'India',
        aliases: ['nagpur', 'nagpur, india']
    },
    {
        name: 'Mysuru',
        state: 'Karnataka',
        country: 'India',
        aliases: ['mysore', 'mysuru', 'mysore, india', 'mysuru, india']
    },
    {
        name: 'Visakhapatnam',
        state: 'Andhra Pradesh',
        country: 'India',
        aliases: ['visakhapatnam', 'visakhapatnam, india', 'vizag', 'waltair']
    },
    {
        name: 'Ahmedabad',
        state: 'Gujarat',
        country: 'India',
        aliases: ['ahmedabad', 'ahmadabad', 'ahmedabad, india', 'gandhinagar']
    },
    {
        name: 'Jaipur',
        state: 'Rajasthan',
        country: 'India',
        aliases: ['jaipur', 'jaipur, india']
    },
    {
        name: 'Thiruvananthapuram',
        state: 'Kerala',
        country: 'India',
        aliases: ['thiruvananthapuram', 'trivandrum', 'thiruvananthapuram, india']
    },
    {
        name: 'Hosur',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['hosur', 'hosur, india']
    },
    {
        name: 'Bidar',
        state: 'Karnataka',
        country: 'India',
        aliases: ['bidar', 'bidar, india']
    },
    {
        name: 'Chengalpattu',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['chengalpattu', 'chengalpattu, tamil nadu, india', 'chengalpet']
    },
    {
        name: 'Aurangabad',
        state: 'Maharashtra',
        country: 'India',
        aliases: ['aurangabad', 'chhatrapati sambhaji nagar', 'aurangabad, india']
    },
    {
        name: 'Bharuch',
        state: 'Gujarat',
        country: 'India',
        aliases: ['bharuch', 'bharuch, india']
    },
    {
        name: 'Bheemgal',
        state: 'Telangana',
        country: 'India',
        aliases: ['bheemgal', 'bheemgal, india']
    },
    {
        name: 'Chittoor',
        state: 'Andhra Pradesh',
        country: 'India',
        aliases: ['chittoor', 'chittoor, andhra pradesh, india']
    },
    {
        name: 'Dehradun',
        state: 'Uttarakhand',
        country: 'India',
        aliases: ['dehradun', 'dehradun, india']
    },
    {
        name: 'Dindigul',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['dindigul', 'dindigul, india']
    },
    {
        name: 'Eluru',
        state: 'Andhra Pradesh',
        country: 'India',
        aliases: ['eluru', 'eluru, india']
    },
    {
        name: 'Erode',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['erode', 'erode, india']
    },
    {
        name: 'Hathnoora',
        state: 'Telangana',
        country: 'India',
        aliases: ['hathnoora', 'hathnoora, india']
    },
    {
        name: 'Jaunpur',
        state: 'Uttar Pradesh',
        country: 'India',
        aliases: ['jaunpur', 'jaunpur, india']
    },
    {
        name: 'Kanyakumari',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['kanyakumari', 'kanyakumari, india']
    },
    {
        name: 'Kollam',
        state: 'Kerala',
        country: 'India',
        aliases: ['kollam', 'quilon', 'kollam, india']
    },
    {
        name: 'Mandya',
        state: 'Karnataka',
        country: 'India',
        aliases: ['mandya', 'mandya, india']
    },
    {
        name: 'Neyveli',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['neyveli', 'neyveli, tamilnadu, india', 'neyveli, tamil nadu, india']
    },
    {
        name: 'Pithampur',
        state: 'Madhya Pradesh',
        country: 'India',
        aliases: ['pithampur', 'pithampur, india']
    },
    {
        name: 'Pondicherry',
        state: 'Puducherry',
        country: 'India',
        aliases: ['pondicherry', 'puducherry', 'pondicherry, india']
    },
    {
        name: 'Ratnagiri',
        state: 'Maharashtra',
        country: 'India',
        aliases: ['ratnagiri', 'ratnagiri, india']
    },
    {
        name: 'Salem',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['salem', 'salem, tamil nadu, india']
    },
    {
        name: 'Tiruthuraipoondi',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['tiruthuraipoondi', 'tiruthuraipoondi, tamilnadu, india']
    },
    {
        name: 'Tiruvannamalai',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['tiruvannamalai', 'tiruvannamalai, india']
    },
    {
        name: 'Udupi',
        state: 'Karnataka',
        country: 'India',
        aliases: ['udupi', 'udupi, india']
    },
    {
        name: 'Vikarabad',
        state: 'Telangana',
        country: 'India',
        aliases: ['vikarabad', 'vikarabad, india']
    },
    {
        name: 'Virudhachalam',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['virudhachalam', 'virudhachalam, india']
    },
    {
        name: 'Anantapur',
        state: 'Andhra Pradesh',
        country: 'India',
        aliases: ['anantapur', 'anantapur, andhra pradesh, india']
    },
    // Global locations present in dataset
    {
        name: 'Doha',
        state: null,
        country: 'Qatar',
        aliases: ['doha', 'doha, qatar']
    },
    {
        name: 'Singapore',
        state: null,
        country: 'Singapore',
        aliases: ['singapore', 'singapore, singapore']
    },
    {
        name: 'Stockholm',
        state: null,
        country: 'Sweden',
        aliases: ['stockholm', 'stockholm, sweden']
    },
    {
        name: 'Paris',
        state: null,
        country: 'France',
        aliases: ['france', 'paris', 'paris, france']
    },
    {
        name: 'Berlin',
        state: null,
        country: 'Germany',
        aliases: ['germany', 'berlin', 'munich', 'frankfurt']
    },
    {
        name: 'Tokyo',
        state: null,
        country: 'Japan',
        aliases: ['japan', 'tokyo']
    },
    {
        name: 'Riyadh',
        state: null,
        country: 'Saudi Arabia',
        aliases: ['saudi arabia', 'riyadh', 'jeddah']
    },
    {
        name: 'Bhopal',
        state: 'Madhya Pradesh',
        country: 'India',
        aliases: ['bhopal', 'bhopal, india', 'bhopal, mp', 'bhopal, madhya pradesh']
    },
    {
        name: 'Alwar',
        state: 'Rajasthan',
        country: 'India',
        aliases: ['alwar', 'alwar, india', 'alwar, rajasthan', 'alwar, rajasthan, india']
    },
    {
        name: 'Belagavi',
        state: 'Karnataka',
        country: 'India',
        aliases: ['belagavi', 'belgaum', 'belagavi, india', 'belagavi, karnataka', 'belagavi, karnataka, india', 'belgaum, karnataka']
    },
    {
        name: 'Jamshedpur',
        state: 'Jharkhand',
        country: 'India',
        aliases: ['jamshedpur', 'adityapur', 'adityapur jamshedpur', 'jamshedpur, india', 'jamshedpur, jharkhand', 'adityapur jamshedpur, jharkhand, india']
    },
    {
        name: 'Ranchi',
        state: 'Jharkhand',
        country: 'India',
        aliases: ['ranchi', 'ranchi, india', 'ranchi, jharkhand']
    },
    {
        name: 'Mangalore',
        state: 'Karnataka',
        country: 'India',
        aliases: ['mangalore', 'mangaluru', 'mangalore, karnataka', 'mangaluru, karnataka', 'mangalore, india']
    },
    {
        name: 'Namakkal',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['namakkal', 'namakkal, tamil nadu', 'namakkal, tamilnadu', 'namakkal, india']
    },
    {
        name: 'Ariyalur',
        state: 'Tamil Nadu',
        country: 'India',
        aliases: ['ariyalur', 'ariyalur, india', 'ariyalur, tamil nadu', 'ariyalur, tamilnadu']
    },
    {
        name: 'Faridabad',
        state: 'Haryana',
        country: 'India',
        aliases: ['faridabad', 'faridabad, haryana', 'faridabad, india']
    },
    {
        name: 'Bhubaneswar',
        state: 'Odisha',
        country: 'India',
        aliases: ['bhubaneswar', 'bhubaneswar, india', 'bhubanewswar', 'bhubanewswar, india', 'bhubaneswar, odisha']
    },
    {
        name: 'Chhatrapati Sambhajinagar',
        state: 'Maharashtra',
        country: 'India',
        aliases: ['aurangabad', 'sambhajinagar', 'chhatrapati sambhajinagar', 'chh. sambhajinagar', 'c. sambhajinagar', 'aurangabad, maharashtra', 'aurangabad, india']
    }
];

// Precompute lowercase lookup table
const ALIAS_LOOKUP = new Map();
for (const city of CANONICAL_CITIES) {
    const canonicalKey = city.name.toLowerCase().trim();
    ALIAS_LOOKUP.set(canonicalKey, city);
    for (const alias of (city.aliases || [])) {
        ALIAS_LOOKUP.set(alias.toLowerCase().trim(), city);
    }
}

const SUFFIX_REGEX = /,\s*(india|uk|united kingdom|usa|germany|france|japan|china|england|ts|telangana|karnataka|maharashtra|tamil\s*nadu|tamilnadu|tn|andhra\s*pradesh|ap|delhi|new\s*delhi|haryana|hr|up|uttar\s*pradesh|u\.p\.|mp|madhya\s*pradesh|kerala|gujarat|gj|rajasthan|rj|west\s*bengal|wb|jharkhand|bihar|punjab|pb|odisha|orissa|uttarakhand|uk|himachal\s*pradesh|hp|chhattisgarh|cg|goa|assam)\s*$/i;

/**
 * Clean and resolve any raw location string to a canonical city object.
 * Returns { name, state, country, canonicalMatch }
 */
function resolveCanonicalCity(rawLocation) {
    if (!rawLocation || typeof rawLocation !== 'string') return null;
    let trimmed = rawLocation.trim();
    if (!trimmed || trimmed === '-' || trimmed === '...' || trimmed === 'N/A' || trimmed === 'na' || trimmed === 'none') return null;

    // Direct lookup
    const direct = ALIAS_LOOKUP.get(trimmed.toLowerCase());
    if (direct) {
        return { name: direct.name, state: direct.state, country: direct.country, canonicalMatch: true };
    }

    // Repeatedly strip country and state suffixes (e.g. ", Tamil Nadu, India" -> ", Tamil Nadu" -> "")
    let cleaned = trimmed;
    for (let i = 0; i < 4; i++) {
        const next = cleaned.replace(SUFFIX_REGEX, '').trim();
        if (next === cleaned || next.length < 2) break;
        cleaned = next;
    }

    const cleanedLookup = ALIAS_LOOKUP.get(cleaned.toLowerCase());
    if (cleanedLookup) {
        return { name: cleanedLookup.name, state: cleanedLookup.state, country: cleanedLookup.country, canonicalMatch: true };
    }

    // Split on comma or dash or slash and check each component
    const parts = cleaned.split(/[,-/]/).map(p => p.trim()).filter(Boolean);
    for (const part of parts) {
        const partLookup = ALIAS_LOOKUP.get(part.toLowerCase());
        if (partLookup) {
            return { name: partLookup.name, state: partLookup.state, country: partLookup.country, canonicalMatch: true };
        }
    }

    // Use the primary component if there are multiple parts (e.g. "Alwar, Rajasthan" -> "Alwar")
    const primary = parts[0] || cleaned;
    const titleCased = primary
        .toLowerCase()
        .split(' ')
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');

    return { name: titleCased, state: null, country: 'India', canonicalMatch: false };
}

module.exports = {
    CANONICAL_CITIES,
    resolveCanonicalCity
};

