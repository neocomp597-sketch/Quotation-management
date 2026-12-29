const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

const TicketTimelineSchema = new mongoose.Schema({
    activityType: { type: String, required: true },
    description: { type: String, required: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now }
}, { _id: false });

const ReassignmentHistorySchema = new mongoose.Schema({
    fromEngineerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Engineer' },
    fromEngineerName: { type: String, default: '' },
    toEngineerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Engineer', required: true },
    toEngineerName: { type: String, default: '' },
    reason: { type: String, enum: ['Leave', 'Sick', 'Emergency', 'Workload', 'Other'], required: true },
    notes: { type: String, default: '' },
    reassignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reassignedByName: { type: String, default: '' },
    reassignedAt: { type: Date, default: Date.now }
}, { _id: true });

const TicketCommentSchema = new mongoose.Schema({
    text: { type: String, required: true },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    authorName: { type: String, required: true },
    attachments: [{ type: String }],
    createdAt: { type: Date, default: Date.now }
}, { _id: false });

const TicketExpenseSchema = new mongoose.Schema({
    description: { type: String, required: true },
    quantity: { type: Number, default: 1 },
    rate: { type: Number, default: 0 },
    amount: { type: Number, required: true },
    isPartChange: { type: Boolean, default: false },
    mgr5Id: { type: mongoose.Schema.Types.ObjectId, default: null }
}, { _id: false });

const TicketSchema = new mongoose.Schema({
    ticketNo: { type: String, required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerContact' },
    contactName: { type: String, default: '' },
    contactDesignationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Designation' },
    contactDesignation: { type: String, default: '' },
    contactPhone: { type: String, default: '' },
    contactAlternatePhone: { type: String, default: '' },
    contactEmail: { type: String, default: '' },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    assetId: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset' },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Voucher' },
    issueTitle: { type: String, required: true },
    description: { type: String, default: '' },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'TicketCategory' },
    mgr4Category: { type: String, default: '' },
    problemId: { type: mongoose.Schema.Types.ObjectId, ref: 'Problem' },
    problemName: { type: String, default: '' },
    // CSM Config > Complaint Types. The texts are the ticket's own copy.
    complaintTypeId: { type: mongoose.Schema.Types.ObjectId, ref: 'ComplaintType', default: null },
    complaintType: { type: String, default: '' },
    complaintDetail: { type: String, default: '' },
    // Selected by the detail (config/complaintCategories.js); can be changed on the form (client, 2026-12-29).
    complaintCategory: { type: String, trim: true, default: '' },
    // CSM Config > Discom, Circle, Division, Sub Division (client, 2026-12-09), each under the one
    // before it. The names are the ticket's own copy, as for the complaint type.
    discomId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscomArea', default: null },
    discomName: { type: String, default: '' },
    circleId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscomArea', default: null },
    circleName: { type: String, default: '' },
    divisionId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscomArea', default: null },
    divisionName: { type: String, default: '' },
    subDivisionId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscomArea', default: null },
    subDivisionName: { type: String, default: '' },
    // The site as typed on the ticket (client, 2026-12-21); not one of the customer's sites (models/Site.js).
    siteName: { type: String, trim: true, default: '' },
    typeId: { type: mongoose.Schema.Types.ObjectId, ref: 'TicketType' },
    priorityId: { type: mongoose.Schema.Types.ObjectId, ref: 'Priority', required: true },
    // Required by the ticket forms, except for a ticket raised from Serial No Transfer (ticketController).
    pincode: { type: String, default: '' },
    assignedSalespersonId: { type: mongoose.Schema.Types.ObjectId, ref: 'Salesperson', default: null },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    isManual: { type: Boolean, default: false },
    manualInvoiceNo: { type: String, default: '' },
    manualInvoiceDate: { type: Date },
    manualProductName: { type: String, default: '' },
    source: { 
        type: String, 
        default: 'Web Portal' 
    },
    status: { 
        type: String, 
        enum: ['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Resolved', 'Closed', 'Escalated', 'Cancelled'], 
        default: 'Open' 
    },
    assignedTeamId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceTeam' },
    assignedEngineerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Engineer' },
    assignedEngineerIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Engineer' }],
    slaResponseDue: { type: Date },
    slaResolutionDue: { type: Date },
    firstResponseAt: { type: Date },
    resolvedAt: { type: Date },
    closedAt: { type: Date },
    escalationLevel: { type: Number, default: 0 },
    isSlaBreached: {
        response: { type: Boolean, default: false },
        resolution: { type: Boolean, default: false }
    },
    isFirstCallResolved: { type: Boolean, default: false },
    timeline: { type: [TicketTimelineSchema], default: [] },
    reassignmentHistory: { type: [ReassignmentHistorySchema], default: [] },
    comments: { type: [TicketCommentSchema], default: [] },
    feedback: {
        rating: { type: Number, min: 1, max: 5 },
        comment: { type: String, default: '' },
        submittedAt: { type: Date }
    },
    location: {
        latitude: { type: Number },
        longitude: { type: Number },
        address: { type: String, default: '' },
        updatedAt: { type: Date }
    },
    serialNumber: { type: String, default: '', index: true },
    productImage: { type: String, default: '' },
    customerSignature: { type: String, default: '' },
    resolutionNotes: { type: String, default: '' },
    closureExpenses: { type: [TicketExpenseSchema], default: [] },
    rcaReport: {
        problemDescription: { type: String, default: '' },
        rootCause: { type: String, default: '' },
        correctiveAction: { type: String, default: '' },
        preventiveAction: { type: String, default: '' },
        responsiblePerson: { type: String, default: '' },
        targetDate: { type: Date },
        rcaStatus: { type: String, enum: ['Draft', 'In Review', 'Approved', 'Closed'], default: 'Draft' },
        rcaImages: [{ type: String }],
        updatedAt: { type: Date }
    },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
});

TicketSchema.pre('save', function () {
    this.updatedAt = new Date();
});

TicketSchema.index({ ticketNo: 1 });
TicketSchema.index({ customerId: 1, ticketNo: 1 });
TicketSchema.index({ status: 1 });
TicketSchema.index({ assignedEngineerId: 1 });
TicketSchema.index({ assignedEngineerIds: 1 });
TicketSchema.index({ companyId: 1, ticketNo: 1 }, { unique: true });

// A ticket belongs to the branch it was raised in and is shown only there: tenantPlugin limits every
// read to the branch selected in the header. Checks that must see the whole company (one active
// ticket per serial, ticket numbers, masters in use) pass bypassBranch.
TicketSchema.plugin(tenantPlugin);

module.exports = mongoose.model('Ticket', TicketSchema);
