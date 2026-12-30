const express = require('express');
const router  = express.Router();
const authMiddleware = require('../middleware/auth');
const optionalAuth   = require('../middleware/optionalAuth');
const roleGuard      = require('../middleware/roleGuard');
const ctrl = require('../controllers/videoRoomController');

const STAFF = ['hr_admin', 'super_admin', 'recruitment_manager'];
const CANDIDATE = ['candidate'];

// Staff creates a room
router.post('/', authMiddleware, roleGuard(STAFF), ctrl.createRoom);

// Staff lists their rooms
router.get('/', authMiddleware, roleGuard(STAFF), ctrl.listRooms);

// Staff only: get guest invite link (guestToken kept server-side)
router.get('/:roomCode/guest-link', authMiddleware, roleGuard(STAFF), ctrl.getGuestLink);

// Public: the state of a room; names only for the people of the interview
router.get('/:roomCode', optionalAuth, ctrl.getRoom);

// Public: ICE server config (STUN + TURN creds served from env, not bundled in frontend)
router.get('/:roomCode/ice-servers', ctrl.getIceServers);

// Public: candidate verifies their guest token before joining
router.post('/:roomCode/verify-guest', ctrl.verifyGuest);

// Staff ends a room
router.patch('/:roomCode/end', authMiddleware, roleGuard(STAFF), ctrl.endRoom);

// Candidate: get scheduled video room for their application
router.get('/my-room/:applicationId', authMiddleware, roleGuard([...STAFF, ...CANDIDATE]), ctrl.getCandidateRoom);

module.exports = router;
