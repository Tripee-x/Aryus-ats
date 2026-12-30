'use strict';
const prisma = require('./prismaClient');
const { normalizeEmail } = require('./companyAccounts');

/**
 * Whether an assigned interview is for this candidate. One that belongs to an
 * application is for the candidate of that application, whatever address it was sent
 * to; one assigned by email alone is for the account with that address.
 */
async function isInvited(candidate, assignment) {
    if (!candidate) return false;
    if (!assignment.applicationId) return normalizeEmail(candidate.email) === normalizeEmail(assignment.candidateEmail);
    const application = await prisma.application.findUnique({ where: { id: assignment.applicationId }, select: { candidateId: true } });
    return Boolean(application) && application.candidateId === candidate.id;
}

/** Takes a candidate's open interviews along to their new address. */
async function moveInvitations({ candidateId, from, to }) {
    const applications = await prisma.application.findMany({ where: { candidateId }, select: { id: true } });
    await prisma.interviewAssignment.updateMany({
        where: {
            status: { notIn: ['COMPLETED', 'EXPIRED', 'REASSIGNED'] },
            OR: [
                { applicationId: { in: applications.map((application) => application.id) } },
                { applicationId: null, candidateEmail: { equals: normalizeEmail(from), mode: 'insensitive' } },
            ],
        },
        data: { candidateEmail: to },
    });
}

module.exports = { isInvited, moveInvitations };
