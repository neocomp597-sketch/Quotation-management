const mongoose = require('mongoose');

/**
 * A document an employee keeps in My Profile > My Documents (ID proof, certificates, ...; client,
 * 2026-12-06). The file is kept in the record rather than under /uploads, which is served to anyone
 * with the link: only its owner can list, download or delete it (controllers/myProfileController).
 */
const DOCUMENT_CATEGORIES = ['ID Proof', 'Address Proof', 'Education', 'Resume', 'Offer / Experience Letter', 'Other'];

const EmployeeDocumentSchema = new mongoose.Schema({
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
    employeeProfileId: { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeProfile', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    category: { type: String, enum: DOCUMENT_CATEGORIES, required: true },
    label: { type: String, trim: true, maxlength: 60, default: '' },
    fileName: { type: String, trim: true, maxlength: 200, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    // Left out of reads unless asked for (+data): only the download needs it.
    data: { type: Buffer, required: true, select: false },
}, { timestamps: true });

module.exports = mongoose.model('EmployeeDocument', EmployeeDocumentSchema);
module.exports.DOCUMENT_CATEGORIES = DOCUMENT_CATEGORIES;
