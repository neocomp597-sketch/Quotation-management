const DiscomArea = require('../../../models/DiscomArea');

// CSM Config > Discom … Section import (client, 2026-12-09). One row is one chain, Discom first:
//   Discom | Zone | Circle | Division | Sub Division | Section   (+ an optional code per level)
// Every entry of the chain that is not there yet is added under the one before it; entries that
// exist are left as they are, except that a code or zone given in the file fills in theirs. The
// row's own record is its last entry (a Sub Division row: the Sub Division).

const matchKey = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const MAX_NAME_LENGTH = 120;
const MAX_CODE_LENGTH = 40;

const CHAIN = [
    { level: 'discom', field: 'discom', codeField: 'discomCode', label: 'Discom' },
    { level: 'circle', field: 'circle', codeField: 'circleCode', label: 'Circle' },
    { level: 'division', field: 'division', codeField: 'divisionCode', label: 'Division' },
    { level: 'subDivision', field: 'subDivision', codeField: 'subDivisionCode', label: 'Sub Division' },
    { level: 'section', field: 'section', codeField: 'sectionCode', label: 'Section' },
];

const FIELDS = [
    {
        key: 'discom', label: 'Discom', required: true, aliases: ['Discom', 'DISCOM'],
        requiredMessage: 'Discom is missing.', requiredHint: 'Fill in the Discom of this row.'
    },
    { key: 'discomCode', label: 'Discom Code', aliases: ['Discom Code'] },
    { key: 'zone', label: 'Zone', aliases: ['Zone'], description: 'Kept on the Circle (some Discoms group circles in zones).' },
    { key: 'circle', label: 'Circle', aliases: ['Circle', 'Circle Office', 'Circle Name'] },
    { key: 'circleCode', label: 'Circle Code', aliases: ['Circle Code'] },
    { key: 'division', label: 'Division', aliases: ['Division'] },
    { key: 'divisionCode', label: 'Division Code', aliases: ['Division Code'] },
    { key: 'subDivision', label: 'Sub Division', aliases: ['Sub Division', 'Subdivision', 'S/D'] },
    { key: 'subDivisionCode', label: 'Sub Division Code', aliases: ['Sub Division Code', 'Subdivision Code'] },
    { key: 'section', label: 'Section', aliases: ['Section'] },
    { key: 'sectionCode', label: 'Section Code', aliases: ['Section Code'] },
];

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const areaKey = (level, parentId, name) => `${level}|${parentId ? String(parentId) : ''}|${matchKey(name)}`;

/** The levels the row names, Discom first, each with its code (and the zone, for the Circle). */
const chainOf = (data) => CHAIN
    .filter((step) => text(data[step.field]))
    .map((step) => ({
        ...step,
        name: text(data[step.field]),
        code: text(data[step.codeField]),
        zone: step.level === 'circle' ? text(data.zone) : '',
    }));

/** The existing entry for each level of the row, as far as they exist. */
const findChain = (data, byKey) => {
    const found = [];
    let parentId = null;
    for (const step of chainOf(data)) {
        const area = byKey.get(areaKey(step.level, parentId, step.name));
        if (!area) break;
        found.push(area);
        parentId = area._id;
    }
    return found;
};

module.exports = {
    key: 'discom-areas',
    label: 'Discom, Circle, Division, Sub Division, Section',
    recordLabel: 'entry',
    recordLabelPlural: 'entries',
    permissionKey: 'csm_masters',
    permissions: [['csm_masters', 'create']],
    model: DiscomArea,
    fields: FIELDS,

    validate(data, { issues }) {
        const found = [];
        const hasIssue = (field) => issues.some((issue) => issue.field === field);
        // A level needs every level above it (Zone is optional).
        let missingAbove = null;
        CHAIN.forEach((step) => {
            const name = text(data[step.field]);
            if (!name) {
                if (!missingAbove) missingAbove = step;
                if (text(data[step.codeField]) && !hasIssue(step.codeField)) {
                    found.push({ field: step.codeField, code: 'MISSING_NAME', message: `${step.label} Code is given without the ${step.label}.`, hint: `Fill in the ${step.label}, or clear the code.` });
                }
                return;
            }
            if (missingAbove && !hasIssue(step.field)) {
                found.push({
                    field: step.field, code: 'MISSING_PARENT',
                    message: `${step.label} "${name}" has no ${missingAbove.label}.`,
                    hint: `Fill in the ${missingAbove.label} it belongs to.`
                });
            }
            if (name.length > MAX_NAME_LENGTH && !hasIssue(step.field)) {
                found.push({ field: step.field, code: 'TOO_LONG', message: `${step.label} is longer than ${MAX_NAME_LENGTH} characters.`, hint: 'Shorten it.' });
            }
            if (text(data[step.codeField]).length > MAX_CODE_LENGTH && !hasIssue(step.codeField)) {
                found.push({ field: step.codeField, code: 'TOO_LONG', message: `${step.label} Code is longer than ${MAX_CODE_LENGTH} characters.`, hint: 'Shorten it.' });
            }
        });
        if (text(data.zone) && !text(data.circle) && !hasIssue('zone')) {
            found.push({ field: 'zone', code: 'MISSING_NAME', message: 'Zone is given without a Circle.', hint: 'The zone is kept on the Circle: fill in the Circle, or clear the zone.' });
        }
        return found;
    },

    identityKeys(data) {
        const chain = chainOf(data);
        if (!chain.length) return [];
        return [{ key: `chain:${chain.map((step) => matchKey(step.name)).join('>')}`, field: chain[chain.length - 1].field, label: 'chain' }];
    },

    async loadContext() {
        // The company's entries (tenantPlugin; they carry no branch).
        const areas = await DiscomArea.find({}).select('level name parentId code zone').lean();
        return { byKey: new Map(areas.map((area) => [areaKey(area.level, area.parentId, area.name), area])) };
    },

    /** The row's last entry when the whole chain is there already. */
    match(data, context) {
        const chain = chainOf(data);
        const found = findChain(data, context.byKey);
        if (!chain.length || found.length !== chain.length) return null;
        return { record: found[found.length - 1], by: 'chain', field: chain[chain.length - 1].field };
    },

    describe(record) {
        return record.name || '';
    },

    /**
     * Walks each row's chain, adding the entries that are missing (the last one with the row's
     * record id) and filling in codes and zones the file gives. Rows of the batch share what the
     * rows before them added.
     */
    async write(plans, { companyId }) {
        const errors = new Map();
        const areas = await DiscomArea.find({ companyId }).select('level name parentId code zone').lean();
        const byKey = new Map(areas.map((area) => [areaKey(area.level, area.parentId, area.name), area]));
        const inserts = [];
        const changes = new Map();
        plans.forEach((plan) => {
            const chain = chainOf(plan.data);
            let parentId = null;
            chain.forEach((step, index) => {
                const key = areaKey(step.level, parentId, step.name);
                let area = byKey.get(key);
                if (!area) {
                    const last = index === chain.length - 1;
                    area = {
                        _id: last && plan.action === 'create' ? plan.recordId : new DiscomArea()._id,
                        companyId,
                        level: step.level,
                        name: step.name,
                        nameKey: matchKey(step.name),
                        code: step.code,
                        zone: step.zone,
                        parentId,
                        status: 'Active',
                        createdAt: new Date(),
                    };
                    byKey.set(key, area);
                    inserts.push({ plan, doc: area });
                } else {
                    const set = {};
                    if (step.code && step.code !== area.code) set.code = step.code;
                    if (step.zone && step.zone !== area.zone) set.zone = step.zone;
                    if (Object.keys(set).length) {
                        Object.assign(area, set);
                        changes.set(String(area._id), { plan, id: area._id, set: { ...(changes.get(String(area._id))?.set || {}), ...set } });
                    }
                }
                parentId = area._id;
            });
        });

        if (inserts.length) {
            try {
                await DiscomArea.insertMany(inserts.map(({ doc }) => doc), { ordered: false });
            } catch (error) {
                (error.writeErrors || []).forEach((writeError) => {
                    const failed = inserts[writeError.index];
                    if (failed) errors.set(failed.plan.rowId, writeError.code === 11000 ? `${failed.doc.name} was added by someone else at the same time. Import this row again.` : 'This row could not be saved.');
                });
                if (!error.writeErrors) throw error;
            }
        }
        if (changes.size) {
            await DiscomArea.bulkWrite([...changes.values()].map(({ id, set }) => ({
                updateOne: { filter: { _id: id, companyId }, update: { $set: set } }
            })), { ordered: false });
        }
        return errors;
    },
};
