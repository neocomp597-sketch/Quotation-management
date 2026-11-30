const express = require('express');
const router = express.Router();
const serialTransferController = require('../controllers/serialTransferController');
const { protect } = require('../middlewares/authMiddleware');

// MGR Asset Dashboard (Quotations): its own switch in Authorization, View only
// (config/apiPermissions.js checks it for every request that passes protect).
router.use(protect);

router.get('/mgr', serialTransferController.mgrAssetSummary);

module.exports = router;
