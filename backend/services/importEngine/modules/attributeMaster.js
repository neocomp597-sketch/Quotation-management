const mongoose = require('mongoose');
const Attribute = require('../../../models/Attribute');
const MGR = require('../../../models/MGR');
const { getTenantId } = require('../../../middlewares/tenantContext');
const { ImportJobError } = require('../errors');

// Attribute Master import (was importController.importAttributeMaster): attribute definitions
// (code + description) of an MGR value of any level, MGR1 to MGR5. The screen sends the MGR that
// is selected there (params.mgr3Id, named so from when only MGR3 had attributes); a code in one of
// the "MGR1 Code" ... "MGR5 Code" columns puts that row under that MGR instead.
// An attribute with the same code under the same MGR is updated, otherwise one is added.
// Only code + description must be unique, so one code can have several entries under an MGR;
// a row for such a code updates the entry with its exact description, or asks which one.

const LEVELS = [1, 2, 3, 4, 5].map((n) => ({ type: `MGR${n}`, field: `mgr${n}Code` }));

const FIELDS = [
    ...LEVELS.map(({ type, field }) => ({
        key: field, label: `${type} Code`, aliases: [`${type} Code`, field],
        description: `Code of an ${type} value. Fill in one MGR column per row; all empty: the MGR chosen on the screen.`
    })),
    {
        key: 'code', label: 'Attribute Code', required: true, aliases: ['Attribute Code', 'attributeCode', 'Code'],
        description: 'An attribute with this code under the same MGR is updated.'
    },
    { key: 'description', label: 'Description', required: true, aliases: ['Description', 'description'] },
    { key: 'status', label: 'Status', type: 'option', options: ['Active', 'Inactive'], default: 'Active', aliases: ['Status', 'status'] }
];

const upper = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

const mgrKey = (type, code) => `${type}\u0000${upper(code)}`;

// Imports started before the other levels were added have no type: they are of an MGR3.
const typeOf = (params) => params.mgrType || 'MGR3';

const recordKey = (mgr3Id, code) => `${mgr3Id}\u0000${String(code ?? '').trim()}`;

const companyOf = (user) => getTenantId() || user?.companyId || null;

const invalidMgr = () => new ImportJobError(
    'INVALID_MGR',
    'The MGR selected on the screen was not found.',
    'Choose the MGR again, or fill in one of the MGR1 Code to MGR5 Code columns.',
    400
);

module.exports = {
    key: 'attribute-master',
    label: 'Attribute Master',
    recordLabel: 'attribute',
    recordLabelPlural: 'attributes',
    permissionKey: 'master_attributes',
    permissions: [['master_attributes', 'create']],
    model: Attribute,
    fields: FIELDS,

    /** The MGR selected on the screen (optional): it must be an MGR of this company. */
    async resolveParams(raw, { user }) {
        const id = String(raw?.mgr3Id ?? '').trim();
        if (!id) return {};
        if (!mongoose.isValidObjectId(id)) throw invalidMgr();
        const companyId = companyOf(user);
        if (!companyId) throw invalidMgr();
        const mgr = await MGR.findOne({ _id: id, companyId }).select('_id mgrType code').lean();
        if (!mgr) throw invalidMgr();
        return { mgr3Id: String(mgr._id), mgrType: mgr.mgrType, mgr3Code: mgr.code };
    },

    describeParams(params) {
        return params?.mgr3Code ? `${typeOf(params)}: ${params.mgr3Code}` : '';
    },

    /** The MGR codes of the file and the attributes of every MGR a row can go to. */
    async loadContext({ params, user, rows }) {
        const companyId = companyOf(user);
        if (!companyId) throw new Error('Attribute import needs a company context');

        const wanted = LEVELS
            .map(({ type, field }) => ({ mgrType: type, code: { $in: [...new Set(rows.map((row) => row[field]).filter(Boolean))] } }))
            .filter((level) => level.code.$in.length);
        const mgrsByCode = new Map();
        if (wanted.length) {
            const mgrs = await MGR.find({ companyId, $or: wanted })
                .collation({ locale: 'en', strength: 2 })
                .select('_id mgrType code')
                .sort({ _id: 1 })
                .lean();
            mgrs.forEach((mgr) => {
                const key = mgrKey(mgr.mgrType, mgr.code);
                if (!mgrsByCode.has(key)) mgrsByCode.set(key, []);
                mgrsByCode.get(key).push(mgr);
            });
        }

        const mgrIds = [...new Set([
            ...(params.mgr3Id ? [params.mgr3Id] : []),
            ...[...mgrsByCode.values()].flat().map((mgr) => String(mgr._id))
        ])];
        const attributesByKey = new Map();
        const byId = new Map();
        if (mgrIds.length) {
            const attributes = await Attribute.find({ companyId, mgr3Id: { $in: mgrIds } })
                .select('_id mgr3Id code description status')
                .sort({ _id: 1 })
                .lean();
            attributes.forEach((attribute) => {
                const key = recordKey(attribute.mgr3Id, attribute.code);
                if (!attributesByKey.has(key)) attributesByKey.set(key, []);
                attributesByKey.get(key).push(attribute);
                byId.set(String(attribute._id), attribute);
            });
        }
        return { mgrsByCode, attributesByKey, byId };
    },

    validate(data, { context, params }) {
        const filled = LEVELS.filter(({ field }) => data[field] !== undefined);
        if (filled.length > 1) {
            return [{
                field: filled[1].field, code: 'MORE_THAN_ONE_MGR',
                message: `This row has a code in ${filled.map(({ type }) => type).join(' and ')}, but an attribute belongs to one MGR.`,
                hint: 'Keep one MGR code, and add another row for the other MGR.'
            }];
        }
        if (filled.length) {
            const [{ type, field }] = filled;
            const candidates = context.mgrsByCode.get(mgrKey(type, data[field])) || [];
            // Codes that differ only in capitals: the one written exactly like the file wins.
            const mgr = candidates.find((candidate) => candidate.code === data[field])
                || (candidates.length === 1 ? candidates[0] : null);
            if (!candidates.length) {
                return [{
                    field, code: 'NOT_FOUND',
                    message: `${type} code "${data[field]}" was not found.`,
                    hint: params.mgr3Id
                        ? `Check the code in the MGR Master (type ${type}), or empty the cell to use ${typeOf(params)} ${params.mgr3Code}.`
                        : `Check the code in the MGR Master (type ${type}).`
                }];
            }
            if (!mgr) {
                return [{
                    field, code: 'AMBIGUOUS_CODE',
                    message: `More than one ${type} has the code "${data[field]}" in different capitals.`,
                    hint: `Write the code exactly as the ${type} has it.`
                }];
            }
            data.mgr3Id = String(mgr._id);
            data[field] = mgr.code;
            data.mgrLabel = `${type} ${mgr.code}`;
        } else if (params.mgr3Id) {
            data.mgr3Id = params.mgr3Id;
            data[LEVELS.find(({ type }) => type === typeOf(params)).field] = params.mgr3Code;
            data.mgrLabel = `${typeOf(params)} ${params.mgr3Code}`;
        } else {
            return [{
                field: 'mgr1Code', code: 'REQUIRED',
                message: 'MGR is missing.',
                hint: 'Choose an MGR on the screen, or fill in one of the MGR1 Code to MGR5 Code columns.'
            }];
        }
        if (data.code === undefined) return [];

        // The attribute this row updates. Code + description is what must be unique, so an
        // MGR can hold one code several times with other descriptions: then the row must name
        // one of them by its exact description (it can only change its status).
        const candidates = context.attributesByKey.get(recordKey(data.mgr3Id, data.code)) || [];
        let record = candidates.length === 1 ? candidates[0] : null;
        if (candidates.length > 1 && data.description !== undefined) {
            record = candidates.find((candidate) => String(candidate.description ?? '').trim() === data.description) || null;
            if (!record) {
                return [{
                    field: 'description', code: 'AMBIGUOUS_ATTRIBUTE',
                    message: `Attribute ${data.code} of ${data.mgrLabel} has ${candidates.length} entries (${candidates.slice(0, 3).map((candidate) => candidate.description).join(', ')}), so this row cannot tell which one to change.`,
                    hint: 'Use the description of one of them to update its status, or change the descriptions on the Attributes screen.'
                }];
            }
        }
        if (record) data.attributeId = String(record._id);
        return [];
    },

    /** Two rows for the same attribute (or adding the same new code): the first one is imported. */
    identityKeys(data) {
        if (!data.mgr3Id || !data.code) return [];
        const key = data.attributeId ? `id:${data.attributeId}` : `new:${recordKey(data.mgr3Id, data.code)}`;
        return [{ key, field: 'code', label: 'MGR and attribute code' }];
    },

    match(data, context) {
        const record = data.attributeId ? context.byId.get(data.attributeId) : null;
        return record ? { record, by: 'MGR and attribute code', field: 'code' } : null;
    },

    describe(record) {
        return [record.code, record.description].filter(Boolean).join(' · ');
    },

    toCreate(data) {
        return { mgr3Id: data.mgr3Id, code: data.code, description: data.description, status: data.status };
    },

    /** Only the values the row supplies: an empty Status keeps the current status. */
    toUpdate(data) {
        const set = {};
        ['description', 'status'].forEach((field) => {
            if (data[field] !== undefined) set[field] = data[field];
        });
        return set;
    }
};
