'use strict';
const { guardJob, jobIdOfApplication } = require('../utils/jobAccess');

module.exports = async function requireApplicationJobAccess(req, res, next) {
    const jobId = await jobIdOfApplication(req.params.id);
    if (!jobId) return res.status(404).json({ error: 'Application not found' });
    if (!(await guardJob(req, res, jobId))) return undefined;
    return next();
};
