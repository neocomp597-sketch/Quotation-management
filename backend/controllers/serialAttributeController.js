const mongoose = require('mongoose');
const Asset = require('../models/Asset');
const Attribute = require('../models/Attribute');
const AuditLog = require('../models/AuditLog');
const { ANY_BRANCH, myBranchesScope } = require('../utils/customerBranchSerials');
const { mgrAccessCondition } = require('../utils/mgrAccess');
const { MGR_KEYS, formatMgrVal, productMgrPopulate } = require('../utils/productMgr');
const { listTools } = require('./serialTransferController');

const { cleanText, httpError, sendError, scopedSerial, loadProductsByCode, pickProduct, loadSerial } = listTools;

/*
 * The attributes of one serial number (client, 2026-12-30): Serial No Transfer > a serial >
 * Attribute. The fields are those of Attribute Master for the MGR values (any level, MGR1 to MGR5)
 * its product has in Product Master, e.g. Brand, CPU, HDD, RAM and Screen Size of the MGR4 Laptop.
 * The values are the serial's own (Asset.attributes): two laptops of one product can differ.
 */
const MAX_VALUE = 200;
const keyOf = (code) => cleanText(code).toLowerCase();

/**
 * The fields to fill, one per attribute code, in MGR order and then as they were added. A code entered
 * several times with different descriptions (Brand: HP, Brand: Dell) is one field with those as
 * suggestions. A value saved for a code no longer in Attribute Master stays as a field of its own.
 */
const fieldsOf = (attributes, mgrIds, saved = []) => {
    const order = new Map(mgrIds.map((id, index) => [String(id), index]));
    const fields = new Map();
    [...attributes]
        .sort((a, b) => (order.get(String(a.mgr3Id)) - order.get(String(b.mgr3Id))) || String(a._id).localeCompare(String(b._id)))
        .forEach((attribute) => {
            const key = keyOf(attribute.code);
            if (!key) return;
            if (!fields.has(key)) fields.set(key, { code: cleanText(attribute.code), descriptions: [] });
            const text = cleanText(attribute.description);
            const { descriptions } = fields.get(key);
            if (text && !descriptions.some((other) => keyOf(other) === keyOf(text))) descriptions.push(text);
        });
    const valueOf = new Map(saved.map((item) => [keyOf(item.code), item.value]));
    const list = [...fields].map(([key, { code, descriptions }]) => ({
        code,
        description: descriptions.length === 1 && keyOf(descriptions[0]) !== key ? descriptions[0] : '',
        options: descriptions.length > 1 ? descriptions : [],
        value: valueOf.get(key) || '',
        inMaster: true
    }));
    saved.filter((item) => !fields.has(keyOf(item.code))).forEach((item) => {
        list.push({ code: item.code, description: '', options: [], value: item.value, inMaster: false });
    });
    return list;
};

const loadFields = async (req) => {
    const { assetId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(assetId)) throw httpError(400, 'Invalid serial record');
    const [access, scope] = await Promise.all([mgrAccessCondition(req), myBranchesScope(req)]);
    const asset = await scopedSerial(scope, assetId, access)
        .select('serialNumber productId productCode attributes companyId')
        .populate(productMgrPopulate())
        .lean();
    if (!asset) throw httpError(404, 'Serial number not found');
    // A serial not linked to its product is matched by product code, as on the rest of the page.
    const product = pickProduct(asset, await loadProductsByCode([asset], asset.companyId, { withMgrs: true }));
    const mgrs = MGR_KEYS.map((key) => ({ level: key.toUpperCase(), mgr: product?.[key] })).filter(({ mgr }) => mgr?._id);
    const mgrIds = mgrs.map(({ mgr }) => mgr._id);
    const attributes = mgrIds.length
        ? await Attribute.find({ companyId: asset.companyId, mgr3Id: { $in: mgrIds }, status: 'Active' }).lean()
        : [];
    return {
        asset, access, scope,
        fields: fieldsOf(attributes, mgrIds, asset.attributes),
        mgrs: mgrs.map(({ level, mgr }) => `${level}: ${formatMgrVal(mgr)}`)
    };
};

exports.fieldsOf = fieldsOf; // also the attribute columns of the MGR Asset Dashboard

/** GET /serial-transfers/serials/:assetId/attributes: the fields of the pop-up with their values. */
exports.getSerialAttributes = async (req, res) => {
    try {
        const { fields, mgrs } = await loadFields(req);
        return res.json({ fields, mgrs });
    } catch (error) {
        return sendError(res, error, 'Failed to load the attributes');
    }
};

/** PUT the same, { attributes: [{ code, value }] }: a blank value clears it; a field not sent is kept. */
exports.saveSerialAttributes = async (req, res) => {
    try {
        if (!Array.isArray(req.body?.attributes)) throw httpError(400, 'No attributes were sent.');
        const { asset, access, scope, fields } = await loadFields(req);
        const sent = new Map(req.body.attributes.map((item) => [keyOf(item?.code), cleanText(item?.value)]));
        const known = new Set(fields.map((field) => keyOf(field.code)));
        for (const [key, value] of sent) {
            if (!known.has(key)) throw httpError(400, 'An attribute was changed in Attribute Master. Close this and open it again.');
            if (value.length > MAX_VALUE) throw httpError(400, `An attribute can have at most ${MAX_VALUE} characters.`);
        }
        const next = fields.map((field) => ({ ...field, next: sent.has(keyOf(field.code)) ? sent.get(keyOf(field.code)) : field.value }));
        const changed = next.filter((field) => field.next !== field.value);
        if (changed.length) {
            await Asset.updateOne(
                { _id: asset._id, companyId: asset.companyId },
                { $set: { attributes: next.filter((field) => field.next).map((field) => ({ code: field.code, value: field.next })) } }
            ).setOptions(ANY_BRANCH);
            try {
                // Shown in Serial No Transfer > User Log.
                await AuditLog.create({
                    action: 'ATTRIBUTES_UPDATED',
                    entityType: 'Asset',
                    entityId: asset._id,
                    userId: req.user.id,
                    userName: req.user.name,
                    oldValue: { attributes: changed.map(({ code, value }) => ({ code, value })) },
                    newValue: { attributes: changed.map((field) => ({ code: field.code, value: field.next })) },
                    reason: `Attributes of serial ${asset.serialNumber}`,
                    companyId: asset.companyId
                });
            } catch (auditError) {
                console.error('Attributes audit log error:', auditError);
            }
        }
        return res.json(await loadSerial(asset._id, access, scope));
    } catch (error) {
        return sendError(res, error, 'Failed to save the attributes');
    }
};
