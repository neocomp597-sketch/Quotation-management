const mongoose = require('mongoose');
const tenantPlugin = require('./plugins/tenantPlugin');

/**
 * CSM Config > Discom, Circle, Division, Sub Division and Section (client, 2026-12-09): the
 * electricity distribution areas, each one under an entry of the level above (a Circle under its
 * Discom, a Division under its Circle, and so on). Company-wide, like the other CSM masters.
 */
const DISCOM_AREA_LEVELS = ['discom', 'circle', 'division', 'subDivision', 'section'];

const DiscomAreaSchema = new mongoose.Schema({
    level: { type: String, enum: DISCOM_AREA_LEVELS, required: true },
    name: { type: String, required: true, trim: true },
    // The name in lower case: one entry per name under the same parent, however it is typed.
    nameKey: { type: String, required: true },
    code: { type: String, default: '', trim: true },
    // Circles only: the zone some Discoms group their circles in (PuVVNL, UPCL).
    zone: { type: String, default: '', trim: true },
    // The entry of the level above; none for a Discom.
    parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscomArea', default: null },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' },
    createdAt: { type: Date, default: Date.now }
});

DiscomAreaSchema.plugin(tenantPlugin);
DiscomAreaSchema.index({ companyId: 1, level: 1, parentId: 1, nameKey: 1 }, { unique: true });
DiscomAreaSchema.index({ companyId: 1, parentId: 1 });

module.exports = mongoose.model('DiscomArea', DiscomAreaSchema);
module.exports.DISCOM_AREA_LEVELS = DISCOM_AREA_LEVELS;
