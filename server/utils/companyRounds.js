'use strict';
/**
 * The company's interview rounds are stored twice, in companyRounds and in
 * interviewResults. After an AI interview is given again, interviewResults holds an
 * object with the earlier attempts instead; that archive is never read as rounds and
 * never overwritten by them.
 */
const parse = (raw) => {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw); } catch { return null; }
};

const companyRoundsOf = (application) => {
    const lists = [application.companyRounds, application.interviewResults].map(parse).filter(Array.isArray);
    return lists.find((rounds) => rounds.length > 0) || [];
};

/** The columns to write for `rounds`. */
const roundColumns = (application, rounds) => {
    const stored = JSON.stringify(rounds);
    const results = parse(application.interviewResults);
    const holdsArchive = Boolean(results) && typeof results === 'object' && !Array.isArray(results);
    return holdsArchive ? { companyRounds: stored } : { companyRounds: stored, interviewResults: stored };
};

module.exports = { companyRoundsOf, roundColumns };
