'use strict';
/**
 * Who may run a live interview room: create its links, end it, see whom it is for.
 *
 * A room for an application follows the access rules of that application's job. A
 * room without one belongs to the person who created it and to super admins.
 */
const { rolesOf } = require('../middleware/roleGuard');

const ROOM_STAFF_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager'];

async function mayRunRoom(user, room, jobAccess = require('./jobAccess')) {
    const roles = rolesOf(user);
    if (!room || !roles.some((role) => ROOM_STAFF_ROLES.includes(role))) return false;
    if (roles.includes('super_admin')) return true;
    const jobId = await jobAccess.jobIdOfApplication(room.applicationId);
    if (jobId) return (await jobAccess.assertJobAccess(user, jobId)) === null;
    return Boolean(room.createdById) && room.createdById === user.userId;
}

module.exports = { mayRunRoom };
