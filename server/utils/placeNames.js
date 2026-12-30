/**
 * Is this text the name of a place (a city, state or country)?
 *
 * Used where a place and a person's name have the same shape: a resume header
 * that reads "Chandigarh" on a line of its own is one capitalised word, exactly
 * what a name looks like (resumeParser.js parseName). The answer has to come from
 * a list, because nothing about the SHAPE separates "Indore" from "Karthik".
 *
 * Built from what the repo already knows (utils/cityNormalizer.js, the city seed
 * in utils/jobOptions.js) plus the states, union territories, countries and
 * larger cities that are missing from those two lists.
 *
 * Deliberately NOT here: any place that is also a common given name or surname
 * (Anand, Salem, Paris, Austin, Jordan, Florence, Victoria, Sydney, Madison,
 * Dallas, Phoenix, Lincoln, Kerala-born "Kala"...). A false "this is a place"
 * costs a real name, which is a worse failure than reading a city as a name, and
 * the caller has a second line of defence (the candidate's email) for the latter.
 */
'use strict';

const { CANONICAL_CITIES } = require('./cityNormalizer');
const { DEFAULT_CITIES } = require('./jobOptions');

const INDIA_STATES = [
    'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
    'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
    'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Orissa', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu',
    'Tamilnadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Delhi', 'New Delhi',
    'Delhi NCR', 'NCR', 'Jammu and Kashmir', 'Jammu & Kashmir', 'Ladakh', 'Puducherry', 'Pondicherry',
    'Chandigarh', 'Andaman and Nicobar Islands', 'Lakshadweep', 'Dadra and Nagar Haveli', 'Daman and Diu',
];

// Indian cities the two repo lists do not carry. Common-name collisions left out on purpose.
const INDIA_CITIES = [
    'Chandigarh', 'Mohali', 'Panchkula', 'Zirakpur', 'Ghaziabad', 'Greater Noida', 'Gurgaon', 'Gurugram',
    'Thiruvananthapuram', 'Trivandrum', 'Kochi', 'Cochin', 'Kozhikode', 'Calicut', 'Thrissur', 'Kollam',
    'Vijayawada', 'Guntur', 'Tirupati', 'Warangal', 'Madurai', 'Tiruchirappalli', 'Trichy', 'Tirunelveli',
    'Vellore', 'Erode', 'Tiruppur', 'Pondicherry', 'Mysuru', 'Mysore', 'Mangaluru', 'Mangalore', 'Hubli',
    'Hubballi', 'Dharwad', 'Belagavi', 'Belgaum', 'Gulbarga', 'Kalaburagi', 'Ranchi', 'Jamshedpur', 'Raipur',
    'Bilaspur', 'Bhilai', 'Bhubaneswar', 'Cuttack', 'Rourkela', 'Guwahati', 'Shillong', 'Imphal', 'Itanagar',
    'Gangtok', 'Dehradun', 'Haridwar', 'Roorkee', 'Shimla', 'Jammu', 'Allahabad', 'Prayagraj', 'Gorakhpur',
    'Aligarh', 'Moradabad', 'Bareilly', 'Noida', 'Mathura', 'Ujjain', 'Jabalpur', 'Gwalior', 'Raigarh',
    'Solapur', 'Kolhapur', 'Thane', 'Vasai', 'Gandhinagar', 'Bhavnagar', 'Jamnagar', 'Udaipur', 'Jodhpur',
    'Kota', 'Ajmer', 'Bikaner', 'Jalandhar', 'Patiala', 'Bathinda', 'Ambala', 'Rohtak', 'Panipat', 'Karnal',
    'Sonipat', 'Hisar', 'Siliguri', 'Durgapur', 'Howrah', 'Kharagpur', 'Asansol', 'Visakhapatnam', 'Vizag',
    'Secunderabad', 'Nellore', 'Kakinada', 'Rajahmundry', 'Karimnagar', 'Nizamabad',
];

const WORLD_PLACES = [
    'India', 'USA', 'US', 'United States', 'United States of America', 'UK', 'United Kingdom', 'England',
    'Scotland', 'Wales', 'Ireland', 'UAE', 'United Arab Emirates', 'Canada', 'Australia', 'New Zealand',
    'Singapore', 'Germany', 'France', 'Netherlands', 'Spain', 'Italy', 'Sweden', 'Switzerland', 'Poland',
    'Japan', 'China', 'Hong Kong', 'South Korea', 'Malaysia', 'Indonesia', 'Philippines', 'Thailand',
    'Vietnam', 'Sri Lanka', 'Nepal', 'Bangladesh', 'Pakistan', 'Qatar', 'Saudi Arabia', 'Oman', 'Kuwait',
    'Bahrain', 'Brazil', 'Mexico', 'South Africa', 'Nigeria', 'Egypt', 'Turkey', 'Russia',
    'California', 'Texas', 'New York', 'New Jersey', 'Massachusetts', 'Illinois', 'Florida',
    'Ontario', 'British Columbia', 'Quebec', 'Alberta',
    'London', 'Manchester', 'Birmingham', 'Edinburgh', 'Glasgow', 'Dublin', 'Berlin', 'Munich', 'Frankfurt',
    'Hamburg', 'Amsterdam', 'Rotterdam', 'Brussels', 'Zurich', 'Geneva', 'Vienna', 'Stockholm', 'Copenhagen',
    'Oslo', 'Helsinki', 'Warsaw', 'Prague', 'Budapest', 'Lisbon', 'Madrid', 'Barcelona', 'Rome', 'Milan',
    'Dubai', 'Abu Dhabi', 'Sharjah', 'Doha', 'Riyadh', 'Jeddah', 'Muscat', 'Manama', 'Kuwait City',
    'Singapore City', 'Kuala Lumpur', 'Jakarta', 'Manila', 'Bangkok', 'Hanoi', 'Ho Chi Minh City', 'Tokyo',
    'Osaka', 'Seoul', 'Beijing', 'Shanghai', 'Shenzhen', 'Taipei', 'Melbourne', 'Brisbane',
    'Perth', 'Auckland', 'Toronto', 'Vancouver', 'Montreal', 'Ottawa', 'Calgary', 'San Francisco', 'San Jose',
    'San Diego', 'Los Angeles', 'Seattle', 'Boston', 'Chicago', 'Atlanta', 'Houston', 'New York City',
    'Washington DC', 'Las Vegas', 'Denver', 'Pittsburgh', 'Philadelphia', 'Mountain View',
    'Palo Alto', 'Sunnyvale', 'Cupertino', 'Redmond', 'Bellevue', 'Johannesburg', 'Cape Town', 'Nairobi',
    'Lagos', 'Cairo', 'Istanbul', 'Tel Aviv', 'Sao Paulo', 'Mexico City', 'Buenos Aires',
];

// Qualifiers a header line puts beside a place.
const QUALIFIERS = ['Remote', 'Hybrid', 'On-site', 'Onsite', 'Pan India', 'Anywhere in India', 'Open to relocate', 'Relocation'];

const key = (value) => String(value || '')
    .toLowerCase()
    .replace(/[.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const PLACES = new Set();
const add = (value) => { const k = key(value); if (k) PLACES.add(k); };

for (const city of CANONICAL_CITIES) {
    add(city.name);
    add(city.state);
    for (const alias of city.aliases || []) {
        // "bengaluru, india" style aliases are handled by the comma split below.
        if (!alias.includes(',')) add(alias);
    }
}
[...DEFAULT_CITIES, ...INDIA_STATES, ...INDIA_CITIES, ...WORLD_PLACES, ...QUALIFIERS].forEach(add);

// cityNormalizer.js carries a few cities that are also given names; see the header.
['salem', 'paris', 'jordan', 'austin', 'florence', 'victoria', 'sydney', 'madison', 'dallas', 'phoenix', 'lincoln', 'anand']
    .forEach((name) => PLACES.delete(name));

/** A single place name: "Indore", "Navi Mumbai", "Tamil Nadu", "UK". */
function isPlaceToken(text) {
    return PLACES.has(key(text));
}

/**
 * The whole of `text` is a place: one place name, or a comma / dash / slash /
 * bullet list of them ("Pune, Maharashtra, India", "Remote - Bengaluru").
 * A line with any other word in it is not a place.
 */
function isPlaceName(text) {
    const value = String(text || '').replace(/^[\s|·•,\-–—]+|[\s|·•,\-–—]+$/g, '').trim();
    if (!value) return false;
    if (isPlaceToken(value)) return true;
    const parts = value.split(/\s*(?:,|\/|\||·|•|\s[-–—]\s)\s*/).filter(Boolean);
    return parts.length > 1 && parts.every(isPlaceToken);
}

module.exports = { isPlaceName, isPlaceToken };
