const { matchPool } = require('./poolEvidenceMatcher');

// Selection percentages are internal. The API only returns profiles and counts.
function selectTopMatches(job, candidates) {
    const matches = matchPool(job, candidates);
    const targetFunction = /\b(developer|engineer|architect|programmer|consultant)\b/i.test(job.title || '');
    const descText = (job.description || '').toLowerCase();

    const ranked = matches.map(profile => {
        const { role, skills, experience, city } = profile.checks;
        const evidence = skills.evidence || [];
        const required = evidence.filter(item => item.type === 'required');
        const matched = required.filter(item => item.matched).length;
        // Project work outweighs a skill list: a required skill used on projects earns full credit (0.85 plus up to
        // 0.15 for five years of it), one only listed or mentioned earns 0.6.
        const credit = item => item.source === 'projects' ? 0.85 + 0.15 * Math.min(1, (item.months || 0) / 60)
            : item.matched ? 0.6 : 0;
        const skillFraction = required.length ? required.reduce((sum, item) => sum + credit(item), 0) / required.length : (evidence.length ? evidence.filter(i => i.matched).length / evidence.length : 0.5);

        // When required skills are present, a candidate must match at least one of them.
        if (required.length > 0 && matched === 0) {
            return { profile, score: 0, relevant: false, matchedSkills: 0 };
        }

        const roleValue = { match: 1, review: 0.65, unknown: 0.2, gap: 0 }[role.status] || 0;
        const value = part => part.status === 'match' ? 1 : part.status === 'review' ? 0.5 : 0;
        const weights = {
            skills: required.length ? 45 : 20,
            role: 30,
            experience: experience.status !== 'not_required' ? 15 : 0,
            city: city.status !== 'not_required' ? 10 : 0
        };
        const weight = Object.values(weights).reduce((sum, item) => sum + item, 0);
        let score = (weights.skills * skillFraction + weights.role * roleValue + weights.experience * value(experience) + weights.city * value(city)) / weight * 100;

        // Contextual bonus for JD keywords present in candidate summary/skills
        if (descText) {
            const candText = [profile.summary, profile.role, ...(profile.checks.skills.evidence || []).map(e => e.matched)].filter(Boolean).join(' ').toLowerCase();
            const keywords = ['security', 'cisco', 'splunk', 'python', 'aws', 'azure', 'docker', 'kubernetes', 'linux', 'api', 'etl', 'sql'];
            let bonus = 0;
            for (const kw of keywords) {
                if (descText.includes(kw) && candText.includes(kw)) {
                    bonus += 2;
                }
            }
            score = Math.min(100, score + Math.min(bonus, 10));
        }

        // Broaden to adjacent technical titles only with verified required-skill evidence
        const adjacent = matched > 0 && (role.status === 'unknown' || (targetFunction && /\b(developer|engineer|architect|programmer|consultant)\b/i.test(profile.role || '')));
        const relevant = (role.status === 'match' || role.status === 'review' || adjacent) && (required.length === 0 || matched > 0);
        return { profile, score: Math.round(score), relevant, matchedSkills: matched };
    }).filter(item => item.relevant && item.score >= 25)
      .sort((a, b) => b.score - a.score || b.matchedSkills - a.matchedSkills || String(a.profile.candidateId).localeCompare(String(b.profile.candidateId)));

    // Return verified matches, up to 50, without lowering the threshold to 0
    const topCandidates = ranked.slice(0, 50).map(item => item.profile);
    return { candidates: topCandidates, poolTotal: matches.length };
}

module.exports = { selectTopMatches };
