const express = require('express');
const router = express.Router();
const serialTransferController = require('../controllers/serialTransferController');
const serialUserLogController = require('../controllers/serialUserLogController');
const serialAttributeController = require('../controllers/serialAttributeController');
const { protect } = require('../middlewares/authMiddleware');
const { requirePermission } = require('../middlewares/permissionMiddleware');
const { acrossBranches } = require('../utils/serialBranchAccess');

// Serial No Transfer has its own switch in Authorization; transfers and past entries need its
// Modify (config/apiPermissions.js).
const canViewSerialTransfers = requirePermission('master_serial_transfer');

router.use(protect, canViewSerialTransfers);

router.get('/serials', serialTransferController.listSerials);
// Serial No Transfer's customer picker: employees of every branch (a serial is given to their customer).
router.get('/employee-customers', serialTransferController.searchEmployeeCustomers);
router.get('/serials/export', serialTransferController.exportSerials);
router.get('/serials/:assetId', serialTransferController.getSerial);
router.get('/serials/:assetId/tickets', serialTransferController.listSerialTickets);
router.get('/serials/:assetId/attributes', serialAttributeController.getSerialAttributes);
router.put('/serials/:assetId/attributes', serialAttributeController.saveSerialAttributes);
router.put('/serials/:assetId/asset-no', serialTransferController.updateAssetNo);
router.put('/serials/:assetId/warranty-end', serialTransferController.updateWarrantyEnd);
router.post('/serials/:assetId/transfer', serialTransferController.transferSerial);
router.post('/serials/:assetId/past-entry', serialTransferController.addPastEntry);
router.get('/history', serialTransferController.listHistory);
router.get('/activity', serialTransferController.listActivity);
router.get('/activity/export', serialTransferController.exportActivity);
// User Log: who did what to which serial number.
router.get('/user-log', serialUserLogController.listUserLog);
router.get('/user-log/export', serialUserLogController.exportUserLog);

// Employee Master > Assign Asset / Asset Transfer (company items given to employees).
router.get('/employees/assignable-assets', serialTransferController.searchAssignableAssets);
router.get('/employees/:employeeId/assets', serialTransferController.listEmployeeAssets);
router.post('/employees/:employeeId/assets', serialTransferController.assignEmployeeAssets);
router.post('/employees/:employeeId/assets/:assetId/transfer', serialTransferController.transferEmployeeAsset);
router.get('/employees/:employeeId/assets/:assetId/log', serialTransferController.employeeAssetLog);
router.post('/employees/:employeeId/assets/move-home', acrossBranches, serialTransferController.moveEmployeeAssetsHome);

// Branch Transfer works across branches; utils/serialBranchAccess.js holds its access rules.
router.get('/branch-transfers', acrossBranches, serialTransferController.listBranchTransfers);
router.post('/branch-transfers', acrossBranches, serialTransferController.createBranchTransfer);
router.get('/branch-transfers/branches', acrossBranches, serialTransferController.listTransferBranches);
router.get('/branch-transfers/serials', acrossBranches, serialTransferController.searchBranchSerials);
router.get('/branch-transfers/serials/:assetId', acrossBranches, serialTransferController.getSerialBranchHistory);

module.exports = router;
