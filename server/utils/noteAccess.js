/**
 * Who may read an application's discussion notes.
 *
 * One rule for both doors: the REST notes routes
 * (roleGuard(NOTE_ROLES) + requireApplicationJobAccess) and the real-time
 * socket (join-candidate-chat, chat-notification). A caller must hold a note
 * role and pass assertJobAccess on the application's job. Keeping NOTE_ROLES
 * here means the socket cannot drift from the route.
 */

'use strict';

const { rolesOf } = require('../middleware/roleGuard');

const NOTE_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager', 'spoc', 'company_hr', 'company_admin'];

// Internal (staff-only) notes: NOTE_ROLES without the company portal. The REST
// routes and the socket fan-out both read this list.
const INTERNAL_NOTE_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'];

function hasInternalNoteRole(user) {
    return rolesOf(user).some((r) => INTERNAL_NOTE_ROLES.includes(r));
}

function hasNoteRole(user) {
    return rolesOf(user).some((r) => NOTE_ROLES.includes(r));
}

// jobAccess is the object createJobAccess returns (assertJobAccess,
// jobIdOfApplication); injectable so tests run without a database.
async function canReadJobNotes(user, jobId, jobAccess) {
    if (!user || !jobId || !hasNoteRole(user)) return false;
    return (await jobAccess.assertJobAccess(user, jobId)) === null;
}

async function canReadApplicationNotes(user, applicationId, jobAccess) {
    if (!user || !applicationId || typeof applicationId !== 'string' || !hasNoteRole(user)) return false;
    const jobId = await jobAccess.jobIdOfApplication(applicationId);
    return canReadJobNotes(user, jobId, jobAccess);
}

module.exports = { NOTE_ROLES, INTERNAL_NOTE_ROLES, hasNoteRole, hasInternalNoteRole, canReadJobNotes, canReadApplicationNotes };
