'use strict';
/**
 * The company accounts that belong to one person.
 *
 * A contact who works for several groups of a company has one CompanySpoc row
 * per group. Two rows are the same person when company and email agree; stored
 * emails may differ in case or carry spaces, so they are compared normalised.
 */
const prisma = require('./prismaClient');

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

/** Every contact of the company with this email, deactivated ones included. */
const contactsByEmail = async (companyId, email) => {
    const wanted = normalizeEmail(email);
    if (!companyId || !wanted) return [];
    const contacts = await prisma.companySpoc.findMany({
        where: { companyId },
        include: { group: true, company: true },
        orderBy: { createdAt: 'asc' },
    });
    return contacts.filter((contact) => normalizeEmail(contact.email) === wanted);
};

/**
 * The active accounts a signed-in contact may open, their current one included.
 * Read from the caller's own row, so nothing in the request or the token decides
 * it. Empty when that row is missing or deactivated.
 */
const ownAccounts = async (contactId) => {
    const current = contactId ? await prisma.companySpoc.findUnique({ where: { id: contactId } }) : null;
    if (!current || current.isDeactivated) return [];
    return (await contactsByEmail(current.companyId, current.email)).filter((contact) => !contact.isDeactivated);
};

module.exports = { normalizeEmail, contactsByEmail, ownAccounts };
