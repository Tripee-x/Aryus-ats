/**
 * Erasure — the two ways candidate data is removed on request.
 *
 *   DELETE /api/screening/candidates/:candidateId/data   admin (hr_admin, super_admin)
 *   DELETE /api/candidate/me/data                        the candidate, on their own account
 *
 * Both call services/compliance/retention.js in identity mode; both are logged
 * there. The scheduled retention sweep (scripts/retentionSweep.js) is the third
 * path and needs no request.
 */
const { getServices } = require('../services/screeningBridge');
const { REASONS } = require('../services/compliance/retention');

const retention = () => getServices().retention;

const eraseCandidateByAdmin = async (req, res) => {
    try {
        const actorId = req.user?.userId || req.user?.id || null;
        const result = await retention().purgeCandidateData({
            candidateId: req.params.candidateId,
            reason: REASONS.ADMIN,
            requestedBy: actorId,
        });
        if (!result) return res.status(404).json({ error: 'Candidate not found.' });
        res.json({ erased: true, ...result });
    } catch (err) {
        console.error('[eraseCandidateByAdmin] Error:', err);
        res.status(500).json({ error: 'Could not erase this candidate.' });
    }
};

const eraseOwnData = async (req, res) => {
    try {
        if (req.user?.role !== 'candidate' || !req.user?.userId) {
            return res.status(403).json({ error: 'Only a signed-in candidate can erase their own data.' });
        }
        const result = await retention().purgeCandidateData({
            candidateId: req.user.userId,
            reason: REASONS.CANDIDATE_REQUEST,
            requestedBy: 'self',
        });
        if (!result) return res.status(404).json({ error: 'Candidate not found.' });
        // 202: the account is now unusable; the client should sign out.
        res.status(202).json({ erased: true, mode: result.mode, applications: result.applications });
    } catch (err) {
        console.error('[eraseOwnData] Error:', err);
        res.status(500).json({ error: 'Could not erase your data.' });
    }
};

module.exports = { eraseCandidateByAdmin, eraseOwnData };
