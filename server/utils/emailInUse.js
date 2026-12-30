'use strict';
const prisma = require('./prismaClient');

/**
 * Whether any login has this email: staff, candidate or company contact, whatever the
 * case. Asked before an account moves to a new address, so it never becomes the same
 * login as somebody else's.
 */
async function emailInUse(email) {
    const sameEmail = { where: { email: { equals: email, mode: 'insensitive' } } };
    return Boolean(await prisma.staff.findFirst(sameEmail)
        || await prisma.candidate.findFirst(sameEmail)
        || await prisma.companySpoc.findFirst(sameEmail));
}

module.exports = { emailInUse };
