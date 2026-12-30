const { squash } = require('./handsOn');

// Names resumes use for a product the skills table knows under another name. Each target is
// tried in order and used only if it exists in the table.
const ALIASES = {
    ugnx: ['NX'], unigraphics: ['NX'], siemensnx: ['NX'], ugnxcad: ['NX'],
    '3dx': ['3DEXPERIENCE'], '3dexp': ['3DEXPERIENCE'],
    teamcentre: ['Teamcenter'],
    mssql: ['Microsoft SQL Server', 'SQL Server', 'MSSQL'], mssqlserver: ['Microsoft SQL Server', 'SQL Server'],
    sqlserver: ['Microsoft SQL Server', 'SQL Server'], ssms: ['SQL Server Management Studio', 'Microsoft SQL Server', 'SQL Server'],
    ssrs: ['SSRS', 'SQL Server Reporting Services'], 'c#net': ['C#'], vbnet: ['VB.NET'], restapi: ['REST API', 'REST APIs', 'REST'],
    restapis: ['REST API', 'REST APIs', 'REST'], js: ['JavaScript'], hpalm: ['HP ALM', 'ALM'],
};
// Qualifiers that name a version or packaging of a skill rather than a different skill.
const VERSION = /^(v\d+(\.\d+)*|\d*r\d{2,4}x?|\d{4}x?|\d+(\.\d+)*)$/i;
const GENERIC = new Set(['platform', 'software', 'tool', 'tools', 'suite', 'plm', 'framework', 'language', 'scripts', 'scripting',
    'programming', 'workbench', 'workbenches', 'module', 'modules', 'application', 'applications', 'environment']);

/**
 * Link a tool name as the resume wrote it ("CATIA V5", "Teamcenter PLM") to a row of
 * external_jobs.skills. Tries, in order: the name itself; without version qualifiers; without
 * generic words; a parenthesised abbreviation; a known alias; a plural. Returns null rather
 * than guessing, so an unmatched tool is kept by name and can be mapped later.
 */
function createSkillMatcher(skills) {
    const byKey = new Map();
    // Several rows can squash to the same key ("NX", "Nx"); the lowest id is the stable choice.
    for (const skill of [...skills].sort((a, b) => a.skill_id - b.skill_id)) {
        const key = squash(skill.skill_name);
        if (key && !byKey.has(key)) byKey.set(key, { skillId: skill.skill_id, skillName: skill.skill_name });
    }
    const lookup = (value, method) => {
        const hit = byKey.get(squash(value));
        return hit ? { ...hit, method } : null;
    };
    const cache = new Map();

    function match(name) {
        const key = squash(name);
        if (!key) return null;
        if (cache.has(key)) return cache.get(key);
        const exact = lookup(name, 'exact');
        if (exact) { cache.set(key, exact); return exact; }

        const found = (() => {
            const inner = String(name).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
            const variants = inner ? [inner[1], inner[2]] : [String(name)];
            for (const variant of variants) {
                if (inner) { const hit = lookup(variant, 'normalized'); if (hit) return hit; }
                const words = variant.split(/[^\p{L}\p{N}+#.]+/u).map(word => word.replace(/\.+$/, '')).filter(Boolean);
                const withoutVersions = words.filter(word => !VERSION.test(word));
                const core = withoutVersions.filter(word => !GENERIC.has(word.toLowerCase()));
                for (const candidate of [withoutVersions, core]) {
                    if (!candidate.length) continue;
                    const hit = lookup(candidate.join(' '), 'normalized');
                    if (hit) return hit;
                }
                for (const candidate of [core, withoutVersions]) {
                    for (const target of ALIASES[squash(candidate.join(' '))] || []) {
                        const hit = lookup(target, 'alias');
                        if (hit) return hit;
                    }
                }
                const plural = core.join(' ');
                if (/[^s]s$/i.test(plural)) { const hit = lookup(plural.slice(0, -1), 'normalized'); if (hit) return hit; }
                // A product-family name ("ENOVIA VPM", "CATIA Composer"): the longest leading name the
                // table knows. A single leading word must look like a brand (two capitals), so
                // "Program Central" never links to a generic "Program".
                for (let length = core.length - 1; length >= 1; length--) {
                    if (length === 1 && !/[A-Z].*[A-Z0-9]/.test(core[0])) continue;
                    const hit = lookup(core.slice(0, length).join(' '), 'family');
                    if (hit) return hit;
                }
            }
            return null;
        })();
        cache.set(key, found);
        return found;
    }
    return { match };
}

module.exports = { createSkillMatcher };
