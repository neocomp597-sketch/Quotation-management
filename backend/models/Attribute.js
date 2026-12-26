const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

const AttributeSchema = new mongoose.Schema({
    // The MGR value (any level, MGR1 to MGR5) the attribute belongs to; the name is from when only MGR3 had them.
    mgr3Id: { type: mongoose.Schema.Types.ObjectId, ref: 'MGR', required: true },
    code: { type: String, required: true },
    description: { type: String, required: true },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
    createdAt: { type: Date, default: Date.now }
});

// Combination of mgr3Id, code, and description should be unique
AttributeSchema.index({ companyId: 1, mgr3Id: 1, code: 1, description: 1 }, { unique: true });

AttributeSchema.plugin(tenantPlugin);

module.exports = mongoose.model('Attribute', AttributeSchema);
