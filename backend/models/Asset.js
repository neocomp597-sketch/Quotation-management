const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

const AssetSchema = new mongoose.Schema({
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    customerCode: { type: String, default: '' },
    customerNameStr: { type: String, default: '' },
    customerPostalCode: { type: String, default: '' },
    customerMobile: { type: String, default: '' },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productCode: { type: String, default: '' },
    productName: { type: String, default: '' },
    serialNumber: { type: String, required: true },
    // Trimmed, case-insensitive key used to enforce one current record per serial/company.
    serialNumberKey: { type: String, default: '' },
    // The client's own asset number, typed on Serial No Transfer: free text, nothing checks it.
    assetNo: { type: String, default: '' },
    // The serial's own values of its product's Attribute Master fields (serialAttributeController).
    attributes: { type: [{ _id: false, code: { type: String, required: true }, value: { type: String, required: true } }], default: undefined },
    status: {
        type: String,
        enum: ['IN_STOCK', 'ALLOCATED', 'SOLD', 'RETURNED', 'RETURN', 'SCRAPPED'],
        default: 'IN_STOCK'
    },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Voucher' },
    invoiceNumber: { type: String, default: '' },
    invoiceDate: { type: Date },
    saleDate: { type: Date },
    warrantyStart: { type: Date },
    warrantyEnd: { type: Date },
    // Bumped by every warranty registration; the write makes simultaneous registrations for one
    // serial conflict so the duplicate check in createWarranty cannot be raced.
    warrantyRegistrations: { type: Number, default: 0 },
    assignedAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    installationDate: { type: Date, default: Date.now },
    location: { type: String, default: '' },
    // Legacy: MGR 1-5 are no longer written here. The Product Master is the source of
    // truth and every read derives these from `productId` (see utils/productMgr.js).
    // The fields remain only so documents saved before that change still load.
    mgr1: { type: String, default: '' },
    mgr2: { type: String, default: '' },
    mgr3: { type: String, default: '' },
    mgr4: { type: String, default: '' },
    mgr5: { type: String, default: '' },
    indicatorField: { type: String, default: '' },
    // Division / Segment Master references; Excel import/export uses their codes.
    divisionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Division', default: null },
    segmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Segment', default: null },
    projectCode: { type: String, default: '' },
    projectName: { type: String, default: '' },
    returnReason: { type: String, default: '' },
    returnedAt: { type: Date },
    createdAt: { type: Date, default: Date.now }
});

AssetSchema.index({ customerId: 1, serialNumber: 1 });
AssetSchema.index({ companyId: 1, createdAt: -1, _id: -1 });
AssetSchema.index({ companyId: 1, branchId: 1, createdAt: -1, _id: -1 });
AssetSchema.index({ companyId: 1, status: 1, createdAt: -1, _id: -1 });
// Invoice Bulk Upload's status cards count a branch's serials by status (a busy branch holds 40,000+).
AssetSchema.index({ companyId: 1, branchId: 1, status: 1 });
// Serial No List's order (newest sale first). Its filter is "held by the branch OR sold to one of
// its customers", which no branch index can return in date order, so every page sorted the whole
// branch (43,000+ serials); walking the company's serials in this order stops after one page.
AssetSchema.index({ companyId: 1, saleDate: -1, createdAt: -1 });
AssetSchema.index(
    { companyId: 1, serialNumberKey: 1 },
    { unique: true, partialFilterExpression: { serialNumberKey: { $type: 'string', $gt: '' } } }
);

AssetSchema.pre('validate', function () {
    this.serialNumber = String(this.serialNumber || '').trim();
    this.serialNumberKey = this.serialNumber.toUpperCase();
});
// Branch that owns this record; filled from the active branch on create and used for branch scoping (see tenantPlugin).
AssetSchema.add({ branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null, index: true } });
AssetSchema.plugin(tenantPlugin);

module.exports = mongoose.model('Asset', AssetSchema);
