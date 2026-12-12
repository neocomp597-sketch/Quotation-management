const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

/**
 * A manual supplied with ARCRM (backend/assets/help-manuals) that an administrator deleted from
 * Help: hidden for their company only, until they bring the supplied manuals back.
 */
const HiddenHelpManualSchema = new mongoose.Schema({
    // A key of MODULES in controllers/helpManualController.js.
    module: { type: String, required: true, trim: true },
    hiddenByName: { type: String, default: '' },
}, { timestamps: true });

HiddenHelpManualSchema.plugin(tenantPlugin);
HiddenHelpManualSchema.index({ companyId: 1, module: 1 }, { unique: true });

module.exports = mongoose.model('HiddenHelpManual', HiddenHelpManualSchema);
