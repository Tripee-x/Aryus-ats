/**
 * The company a job description is about, so the job form can say when it is not the one
 * selected. Read from the text itself: only a plain statement counts, and with none the
 * answer is null.
 */
'use strict';

const NAME = "[A-Z0-9][\\w&.'’-]*(?:[ \\t]+(?:&|and|of|[A-Z0-9(][\\w&.'’()-]*)){0,5}";
const STATEMENTS = [
    /^[ \t>*#-]*(?:hiring |client )?(?:company|organi[sz]ation|employer|client)(?: name)?[ \t*]*[:–—][ \t*]*(\S[^\n|]{1,79})$/im,
    new RegExp(`^[ \\t*#]*(?:About|ABOUT)[ \\t]+(${NAME})[ \\t*:]*$`, 'm'),
    new RegExp(`(?:^|[.!\\n][ \\t]*)(${NAME})[ \\t]+is[ \\t]+(?:currently[ \\t]+|now[ \\t]+|actively[ \\t]+)?(?:hiring|looking for|seeking|recruiting)\\b`, 'm'),
    new RegExp(`\\b[Jj]oin[ \\t]+(${NAME})[ \\t]+as\\b`),
];
// "About the role", "Our client is hiring", "Confidential".
const NOT_A_NAME = /^(?:the|this|our|your|us|you|we|a|an|it|role|job|position|team|company|client|organi[sz]ation|who|what|confidential|undisclosed|n\/?a)\b/i;

const plain = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function statedCompany(text) {
    for (const statement of STATEMENTS) {
        const name = statement.exec(text)?.[1].replace(/[\s*,;:.]+$/, '').trim();
        if (name && !NOT_A_NAME.test(name)) return name;
    }
    return null;
}

/**
 * @param {string} text
 * @param {{ id: string, name: string }[]} companies  those the user may post for
 * @returns {{ companyName: string|null, companyId: string|null }}
 */
function companyInDescription(text, companies) {
    const source = String(text || '');
    const stated = statedCompany(source);
    if (stated) {
        const same = companies.filter((c) => plain(c.name) === plain(stated));
        return { companyName: stated, companyId: same.length === 1 ? same[0].id : null };
    }
    // Not introduced, but one of the user's own companies is named in full.
    const named = companies.filter((c) => plain(c.name).length > 3 && ` ${plain(source)} `.includes(` ${plain(c.name)} `) && source.includes(c.name.trim()));
    return named.length === 1 ? { companyName: named[0].name, companyId: named[0].id } : { companyName: null, companyId: null };
}

module.exports = { companyInDescription };
