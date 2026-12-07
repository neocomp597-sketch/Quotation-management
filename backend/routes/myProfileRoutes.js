const express = require('express');
const router = express.Router();
const myProfile = require('../controllers/myProfileController');
const { protect } = require('../middlewares/authMiddleware');

// My Profile: the signed-in user's own record only, so no screen permission (config/apiPermissions.js
// has no rule for /api/my-profile); every handler reads the user's own employee record.
router.use(protect);

router.get('/', myProfile.getProfile);
router.put('/photo', myProfile.setPhoto);

router.get('/leaves', myProfile.getLeaves);
router.post('/leaves', myProfile.applyLeave);
router.post('/leaves/:id/cancel', myProfile.cancelLeave);
router.get('/team-leaves', myProfile.getTeamLeaves);
router.post('/team-leaves/:id/decision', myProfile.decideTeamLeave);

router.get('/documents', myProfile.listDocuments);
router.post('/documents', myProfile.uploadDocument);
router.get('/documents/:id/download', myProfile.downloadDocument);
router.delete('/documents/:id', myProfile.deleteDocument);

module.exports = router;
