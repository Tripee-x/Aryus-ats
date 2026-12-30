'use strict';
// Every stored file belongs to an application or a candidate (storage.put is only
// called with prefix 'resumes' by applicationController and atsController). A key
// that belongs to neither is denied.
const { isStaffUser } = require('./publicJob');

function createFileAccess({ prisma, assertJobAccess }) {
    async function canReadFile(user, key) {
        if (!user) return false;
        const url = `/api/files/${key}`;
        const me = user.userId || user.id;
        const app = await prisma.application.findFirst({ where: { resumeUrl: url }, select: { jobId: true, candidateId: true } });
        if (app) return isStaffUser(user) ? !(await assertJobAccess(user, app.jobId)) : app.candidateId === me;
        const cand = await prisma.candidate.findFirst({ where: { resumeUrl: url }, select: { id: true } });
        if (!cand) return false;
        if (!isStaffUser(user)) return cand.id === me;
        const apps = await prisma.application.findMany({ where: { candidateId: cand.id }, select: { jobId: true } });
        for (const a of apps) if (!(await assertJobAccess(user, a.jobId))) return true;
        return false;
    }
    return { canReadFile };
}

module.exports = { createFileAccess };
