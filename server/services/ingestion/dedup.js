/**
 * Duplicate-applicant detection at submission.
 *
 * The same person applying to the same job twice under one account is already
 * refused (applicationController: "You have already applied"). This catches the
 * other shape — a second ACCOUNT: a different email, the same resume file, the
 * same phone. Advisory, never blocking: the application is created and marked
 * `duplicateOfId` pointing at the earlier one, and the applicants list says so.
 * Whether it is the same person is the recruiter's call; the engine only says
 * "these two look alike, here is why".
 *
 * Scoped to the same job on purpose. The same person applying to two different
 * jobs is normal and not a duplicate.
 */

'use strict';

// Indian numbers: the last ten digits are the subscriber number whatever the
// prefix (+91, 0, spaces, dashes). Fewer than ten digits is not a phone number
// we can compare.
const normalizePhone = (raw) => {
  const digits = String(raw === null || raw === undefined ? '' : raw).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
};

const normalizeEmail = (raw) => {
  const text = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
  return text || null;
};

/**
 * @param {object} deps
 * @param {object} deps.db  Prisma client (raw query for the phone comparison)
 */
function createDedup({ db }) {
  if (!db) throw new Error('createDedup: db is required');

  /**
   * Earliest OTHER application on this job that looks like the same person.
   * @returns {{ applicationId, candidateId, matchedOn: 'resumeHash'|'phone'|'email' } | null}
   */
  async function findDuplicate({ jobId, candidateId, resumeHash = null, phone = null, email = null }) {
    if (!jobId || !candidateId) return null;

    if (resumeHash) {
      const byHash = await db.application.findFirst({
        where: { jobId, resumeHash, candidateId: { not: candidateId } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, candidateId: true },
      });
      if (byHash) return { applicationId: byHash.id, candidateId: byHash.candidateId, matchedOn: 'resumeHash' };
    }

    const phoneKey = normalizePhone(phone);
    if (phoneKey) {
      const rows = await db.$queryRaw`
        SELECT a.id, a."candidateId"
        FROM "Application" a
        JOIN "Candidate" c ON c.id = a."candidateId"
        WHERE a."jobId" = ${jobId}
          AND a."candidateId" <> ${candidateId}
          AND c.phone IS NOT NULL
          AND right(regexp_replace(c.phone, '\D', '', 'g'), 10) = ${phoneKey}
        ORDER BY a."createdAt" ASC
        LIMIT 1`;
      if (rows && rows[0]) return { applicationId: rows[0].id, candidateId: rows[0].candidateId, matchedOn: 'phone' };
    }

    const emailKey = normalizeEmail(email);
    if (emailKey) {
      const byEmail = await db.application.findFirst({
        where: { jobId, candidateId: { not: candidateId }, candidate: { email: { equals: emailKey, mode: 'insensitive' } } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, candidateId: true },
      });
      if (byEmail) return { applicationId: byEmail.id, candidateId: byEmail.candidateId, matchedOn: 'email' };
    }

    return null;
  }

  return { findDuplicate };
}

module.exports = { createDedup, normalizePhone, normalizeEmail };
