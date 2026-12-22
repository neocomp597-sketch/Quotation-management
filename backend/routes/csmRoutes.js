const express = require('express');
const router = express.Router();
const { protect, admin } = require('../middlewares/authMiddleware');
const { withBranchView } = require('../middlewares/branchView');
const { onlyCsmInsightsUsers } = require('../config/csmInsightsAccess');

const csmDashboardController = require('../controllers/csmDashboardController');
const csmInsightsController = require('../controllers/csmInsightsController');
const ticketController = require('../controllers/ticketController');
const serviceVisitController = require('../controllers/serviceVisitController');
const fieldAttendanceController = require('../controllers/fieldAttendanceController');
const warrantyAmcController = require('../controllers/warrantyAmcController');
const kbController = require('../controllers/kbController');
const csmMasterController = require('../controllers/csmMasterController');
const complaintTypeController = require('../controllers/complaintTypeController');
const discomAreaController = require('../controllers/discomAreaController');
const customerContactController = require('../controllers/customerContactController');
const rcaReportController = require('../controllers/rcaReportController');

// ─── CSM DASHBOARD ──────────────────────────────────────────────────────────
router.get('/dashboard/filters', protect, csmDashboardController.getFilterOptions);
router.get('/dashboard/branch-summary', protect, withBranchView, csmDashboardController.getBranchSummary);
router.get('/dashboard', protect, withBranchView, csmDashboardController.getStats);
router.get('/reports', protect, csmDashboardController.getReportData);

// ─── CSM INSIGHTS (named logins only, config/csmInsightsAccess.js) ──────────
router.get('/insights/filters', protect, onlyCsmInsightsUsers, withBranchView, csmInsightsController.getInsightFilters);
router.get('/insights', protect, onlyCsmInsightsUsers, withBranchView, csmInsightsController.getInsights);

// ─── TICKET MANAGEMENT ──────────────────────────────────────────────────────
router.post('/tickets', protect, ticketController.createTicket);
router.get('/tickets/customers', protect, withBranchView, ticketController.getTicketCustomers);
router.post('/tickets/customers', protect, ticketController.createTicketCustomer);
router.get('/tickets/customer-options', protect, ticketController.getTicketCustomerOptions);
router.get('/tickets/branch-options', protect, ticketController.getTicketBranchOptions);
router.get('/tickets/team-members', protect, ticketController.getTeamMembers);
router.get('/tickets', protect, withBranchView, ticketController.getTickets);
router.get('/tickets/:id', protect, ticketController.getTicketById);
router.put('/tickets/:id', protect, ticketController.updateTicket);
router.patch('/tickets/:id/assign', protect, ticketController.assignTicket);
router.patch('/tickets/:id/status', protect, ticketController.updateStatus);
router.post('/tickets/:id/comments', protect, ticketController.addComment);
router.post('/tickets/:id/reassign', protect, ticketController.reassignTicket);
router.patch('/tickets/:id/escalate', protect, ticketController.escalateTicket);
router.post('/tickets/:id/feedback', protect, ticketController.submitFeedback);
router.patch('/tickets/:id/location', protect, ticketController.updateTicketLocation);
router.patch('/tickets/:id/rca', protect, ticketController.updateRca);
router.patch('/tickets/:id/close', protect, ticketController.closeTicket);

// Customer contacts for ticket auto-fill
router.post('/customer-contacts', protect, customerContactController.create);
router.get('/customer-contacts', protect, customerContactController.getAll);
router.put('/customer-contacts/:id', protect, customerContactController.update);
router.delete('/customer-contacts/:id', protect, customerContactController.delete);

// ─── SERVICE VISITS ─────────────────────────────────────────────────────────
router.post('/visits', protect, serviceVisitController.createVisit);
router.get('/visits', protect, serviceVisitController.getVisits);
router.get('/visits/:id', protect, serviceVisitController.getVisitById);
router.post('/visits/:id/check-in', protect, serviceVisitController.checkIn);
router.post('/visits/:id/check-out', protect, serviceVisitController.checkOut);
router.patch('/visits/:id/reschedule', protect, serviceVisitController.rescheduleVisit);

// ─── FIELD ENGINEER ATTENDANCE ───────────────────────────────────────────────
router.post('/attendance/check-in', protect, fieldAttendanceController.checkIn);
router.post('/attendance/check-out', protect, fieldAttendanceController.checkOut);
router.get('/attendance', protect, fieldAttendanceController.getAttendance);
router.get('/attendance/active', protect, fieldAttendanceController.getActiveStatus);

// ─── ENTITLEMENTS (WARRANTY / AMC / ASSETS) ─────────────────────────────────
router.get('/entitlements/verify', protect, warrantyAmcController.verifyEntitlements);
router.get('/assets/summary', protect, warrantyAmcController.getAssetSummary);
router.get('/assets/activity', protect, warrantyAmcController.getAssetActivity);
router.get('/assets/search-serials', protect, warrantyAmcController.searchSerialNumbers);
router.get('/assets/customer-lookup', protect, warrantyAmcController.lookupEntryCustomer);
router.get('/assets/return-history', protect, warrantyAmcController.getReturnHistory);
router.get('/assets/upload-history', protect, admin, warrantyAmcController.getUploadHistory);
router.get('/assets/export', protect, warrantyAmcController.exportAssets);
router.get('/warranties/serial-lookup', protect, warrantyAmcController.lookupWarrantySerial);
router.post('/warranties', protect, warrantyAmcController.createWarranty);
router.get('/warranties', protect, warrantyAmcController.getWarranties);
router.post('/amcs', protect, warrantyAmcController.createAmc);
router.get('/amcs', protect, warrantyAmcController.getAmcs);
router.post('/assets/single', protect, warrantyAmcController.createSingleAsset);
router.post('/assets/:id/return', protect, warrantyAmcController.returnAsset);
// Invoice Bulk Upload entries are edited with PUT (Edit permission); they cannot be deleted.
router.put('/assets/:id', protect, warrantyAmcController.updateAsset);
router.patch('/assets/:id', protect, warrantyAmcController.rejectEntryChange);
router.delete('/assets/:id', protect, warrantyAmcController.rejectEntryChange);
router.post('/assets', protect, warrantyAmcController.createAsset);
router.get('/assets', protect, warrantyAmcController.getAssets);

// ─── KNOWLEDGE BASE ──────────────────────────────────────────────────────────
router.post('/kb', protect, kbController.createArticle);
router.get('/kb', protect, kbController.getArticles);
router.get('/kb/:id', protect, kbController.getArticleById);
router.put('/kb/:id', protect, kbController.updateArticle);
router.delete('/kb/:id', protect, kbController.deleteArticle);

// ─── CONFIGURATION MASTERS ──────────────────────────────────────────────────
router.post('/masters/seed', protect, csmMasterController.seedDefaults);
router.post('/masters/seed-mh', protect, csmMasterController.seedMhData);
router.post('/masters/seed-kb', protect, csmMasterController.seedKbData);

// Categories
router.post('/masters/categories', protect, csmMasterController.categories.create);
router.get('/masters/categories', protect, csmMasterController.categories.getAll);
router.put('/masters/categories/:id', protect, csmMasterController.categories.update);
router.delete('/masters/categories/:id', protect, csmMasterController.categories.delete);

// Types
router.post('/masters/types', protect, csmMasterController.types.create);
router.get('/masters/types', protect, csmMasterController.types.getAll);
router.put('/masters/types/:id', protect, csmMasterController.types.update);
router.delete('/masters/types/:id', protect, csmMasterController.types.delete);

// Priorities
router.post('/masters/priorities', protect, csmMasterController.priorities.create);
router.get('/masters/priorities', protect, csmMasterController.priorities.getAll);
router.put('/masters/priorities/:id', protect, csmMasterController.priorities.update);
router.delete('/masters/priorities/:id', protect, csmMasterController.priorities.delete);

// Sources
router.post('/masters/sources', protect, csmMasterController.sources.create);
router.get('/masters/sources', protect, csmMasterController.sources.getAll);
router.put('/masters/sources/:id', protect, csmMasterController.sources.update);
router.delete('/masters/sources/:id', protect, csmMasterController.sources.delete);

// Designations
router.post('/masters/designations', protect, csmMasterController.designations.create);
router.get('/masters/designations', protect, csmMasterController.designations.getAll);
router.put('/masters/designations/:id', protect, csmMasterController.designations.update);
router.delete('/masters/designations/:id', protect, csmMasterController.designations.delete);

// Problems
router.post('/masters/problems', protect, csmMasterController.problems.create);
router.get('/masters/problems', protect, csmMasterController.problems.getAll);
router.put('/masters/problems/:id', protect, csmMasterController.problems.update);
router.delete('/masters/problems/:id', protect, csmMasterController.problems.delete);

// Type of Complaint / Details of Complaint (permissions: csm_masters, lists open to the ticket forms)
router.get('/masters/complaint-types', protect, complaintTypeController.getAll);
router.post('/masters/complaint-types', protect, complaintTypeController.create);
router.put('/masters/complaint-types/:id', protect, complaintTypeController.update);
router.delete('/masters/complaint-types/:id', protect, complaintTypeController.remove);
router.post('/masters/complaint-types/:id/details', protect, complaintTypeController.addDetail);
router.put('/masters/complaint-types/:id/details', protect, complaintTypeController.updateDetail);
router.delete('/masters/complaint-types/:id/details', protect, complaintTypeController.removeDetail);

// Discom, Circle, Division, Sub Division, Section (permissions: csm_masters, lists open to the ticket forms)
router.get('/masters/discom-areas/template', protect, discomAreaController.template);
router.get('/masters/discom-areas', protect, discomAreaController.getAll);
router.post('/masters/discom-areas', protect, discomAreaController.create);
router.put('/masters/discom-areas/:id', protect, discomAreaController.update);
router.delete('/masters/discom-areas/:id', protect, discomAreaController.remove);

// SLA Policies
router.post('/masters/sla-policies', protect, csmMasterController.slaPolicies.create);
router.get('/masters/sla-policies', protect, csmMasterController.slaPolicies.getAll);
router.put('/masters/sla-policies/:id', protect, csmMasterController.slaPolicies.update);
router.delete('/masters/sla-policies/:id', protect, csmMasterController.slaPolicies.delete);

// Teams
router.post('/masters/teams', protect, csmMasterController.serviceTeams.create);
router.get('/masters/teams', protect, csmMasterController.serviceTeams.getAll);
router.put('/masters/teams/:id', protect, csmMasterController.serviceTeams.update);
router.delete('/masters/teams/:id', protect, csmMasterController.serviceTeams.delete);

// Engineers
router.get('/masters/engineer-settings', protect, csmMasterController.engineerSettings.get);
router.put('/masters/engineer-settings', protect, admin, csmMasterController.engineerSettings.update);
router.post('/masters/engineers', protect, csmMasterController.engineers.create);
router.get('/masters/engineers', protect, csmMasterController.engineers.getAll);
router.put('/masters/engineers/:id', protect, csmMasterController.engineers.update);
router.delete('/masters/engineers/:id', protect, csmMasterController.engineers.delete);

// ─── RCA REPORTS ─────────────────────────────────────────────────────────────
router.get('/rca-reports', protect, rcaReportController.getReports);
router.get('/rca-reports/:id/sheet.xlsx', protect, rcaReportController.exportReportSheet);
router.get('/rca-reports/:id', protect, rcaReportController.getReportById);
router.post('/rca-reports', protect, rcaReportController.createReport);
router.put('/rca-reports/:id', protect, rcaReportController.updateReport);
router.delete('/rca-reports/:id', protect, rcaReportController.deleteReport);

module.exports = router;
