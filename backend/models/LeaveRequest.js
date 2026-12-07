const mongoose = require('mongoose');

/**
 * A leave request from My Profile > Leaves (client, 2026-12-06). The employee applies, their
 * Reporting To manager (main or sub) approves or rejects it, and the employee may cancel it while it
 * is pending. Company-wide (not branch-scoped): every query names companyId itself.
 */
const LEAVE_TYPES = ['Casual Leave', 'Sick Leave', 'Privilege Leave', 'Comp-off'];
const LEAVE_STATUSES = ['Pending', 'Approved', 'Rejected', 'Cancelled'];

const LeaveRequestSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    employeeProfileId: { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeProfile', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    requestNo: { type: String, required: true },
    type: { type: String, enum: LEAVE_TYPES, required: true },
    // Calendar days as YYYY-MM-DD, so a leave is the same days whatever the time zone.
    from: { type: String, required: true },
    to: { type: String, required: true },
    year: { type: Number, required: true },
    half: { type: Boolean, default: false },
    days: { type: Number, required: true },
    reason: { type: String, trim: true, maxlength: 200, required: true },
    contact: { type: String, trim: true, maxlength: 20, default: '' },
    status: { type: String, enum: LEAVE_STATUSES, default: 'Pending', index: true },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, trim: true, maxlength: 200, default: '' },
}, { timestamps: true });

LeaveRequestSchema.index({ companyId: 1, employeeProfileId: 1, year: 1 });
LeaveRequestSchema.index({ companyId: 1, requestNo: 1 }, { unique: true });

module.exports = mongoose.model('LeaveRequest', LeaveRequestSchema);
module.exports.LEAVE_TYPES = LEAVE_TYPES;
module.exports.LEAVE_STATUSES = LEAVE_STATUSES;
