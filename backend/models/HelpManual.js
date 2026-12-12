const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

/**
 * Help (below Settings; client, 2026-12-12): the user manual PDFs of each module, uploaded by an
 * administrator and the same for every branch. The file is kept in the record rather than under
 * /uploads, which is served to anyone with the link: controllers/helpManualController.js checks who
 * may open it.
 */
const HelpManualSchema = new mongoose.Schema({
    // A key of MODULES in controllers/helpManualController.js.
    module: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    fileName: { type: String, required: true, trim: true, maxlength: 200 },
    size: { type: Number, required: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    uploadedByName: { type: String, default: '' },
    // Left out of reads unless asked for (+data): only opening the manual needs it.
    data: { type: Buffer, required: true, select: false },
}, { timestamps: true });

HelpManualSchema.plugin(tenantPlugin);
HelpManualSchema.index({ companyId: 1, module: 1, title: 1 });

module.exports = mongoose.model('HelpManual', HelpManualSchema);
