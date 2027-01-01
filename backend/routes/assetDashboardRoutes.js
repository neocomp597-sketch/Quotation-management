const express = require('express');
const router = express.Router();
const serialTransferController = require('../controllers/serialTransferController');
const { listMgrSerials, exportMgrSerials } = require('../controllers/mgrAssetSerialsController');
const { protect } = require('../middlewares/authMiddleware');

// MGR Asset Dashboard (Quotations): its own switch in Authorization, View only
// (config/apiPermissions.js checks it for every request that passes protect).
router.use(protect);

router.get('/mgr', serialTransferController.mgrAssetSummary);
router.get('/mgr/serials', listMgrSerials);
router.get('/mgr/serials/export', exportMgrSerials);

module.exports = router;
