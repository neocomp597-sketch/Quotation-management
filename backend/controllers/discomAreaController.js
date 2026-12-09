const mongoose = require('mongoose');
const XLSX = require('xlsx');
const DiscomArea = require('../models/DiscomArea');

// CSM Config > Discom, Circle, Division, Sub Division, Section (client, 2026-12-09). One list per
// level; every entry below Discom is added under an entry of the level above.

const LEVELS = {
    discom: { label: 'Discom', plural: 'Discoms', parent: null, child: 'circle' },
    circle: { label: 'Circle', plural: 'Circles', parent: 'discom', child: 'division' },
    division: { label: 'Division', plural: 'Divisions', parent: 'circle', child: 'subDivision' },
    subDivision: { label: 'Sub Division', plural: 'Sub Divisions', parent: 'division', child: 'section' },
    section: { label: 'Section', plural: 'Sections', parent: 'subDivision', child: null },
};
const MAX_NAME_LENGTH = 120;
const MAX_CODE_LENGTH = 40;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
const statusOf = (value) => (value === 'Inactive' ? 'Inactive' : 'Active');

const levelOf = (value) => {
    const level = String(value || '').trim();
    if (!LEVELS[level]) throw httpError(400, 'Unknown level. Use discom, circle, division, subDivision or section.');
    return level;
};

const cleanName = (value, level) => {
    const name = clean(value);
    if (!name) throw httpError(400, `${LEVELS[level].label} name is required.`);
    if (name.length > MAX_NAME_LENGTH) throw httpError(400, `${LEVELS[level].label} name can be at most ${MAX_NAME_LENGTH} characters.`);
    return name;
};

const cleanCode = (value) => {
    const code = clean(value);
    if (code.length > MAX_CODE_LENGTH) throw httpError(400, `Code can be at most ${MAX_CODE_LENGTH} characters.`);
    return code;
};

const idOf = (value, notFound) => {
    const id = String(value || '').trim();
    if (!mongoose.Types.ObjectId.isValid(id)) throw httpError(404, notFound);
    return id;
};

/** The parent an entry of `level` is placed under: an entry of the level above, of the same company. */
const parentFor = async (level, rawParentId, companyId) => {
    const parentLevel = LEVELS[level].parent;
    if (!parentLevel) return null;
    if (!rawParentId) throw httpError(400, `Select the ${LEVELS[parentLevel].label}.`);
    const parent = await DiscomArea.findOne({ _id: idOf(rawParentId, `${LEVELS[parentLevel].label} not found.`), companyId, level: parentLevel })
        .select('name').lean();
    if (!parent) throw httpError(400, `${LEVELS[parentLevel].label} not found.`);
    return parent;
};

const duplicateMessage = (level, name, parent) => `${LEVELS[level].label} "${name}" already exists${parent ? ` under ${parent.name}` : ''}.`;

const fail = (res, error, fallback) => {
    if (error.code === 11000) return res.status(409).json({ message: 'An entry with this name already exists under the same parent.' });
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error(`${fallback}:`, error);
    return res.status(500).json({ message: fallback });
};

/**
 * GET ?level=circle[&parentId=<id>][&active=true]: the entries of one level, A to Z, each with
 * `path` (the names of the levels above, Discom first) and `children` (how many are under it).
 * active=true: only Active entries (the ticket form's dropdowns).
 */
exports.getAll = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const level = levelOf(req.query.level);
        const filter = { companyId, level };
        if (req.query.parentId) filter.parentId = idOf(req.query.parentId, 'Parent not found.');
        if (req.query.active === 'true') filter.status = 'Active';

        const items = await DiscomArea.find(filter)
            .select('level name code zone parentId status')
            .collation({ locale: 'en', strength: 2 })
            .sort({ name: 1 })
            .lean();

        // The names of the levels above, for each entry's path.
        const upperLevels = [];
        for (let up = LEVELS[level].parent; up; up = LEVELS[up].parent) upperLevels.push(up);
        const upper = upperLevels.length
            ? await DiscomArea.find({ companyId, level: { $in: upperLevels } }).select('name parentId').lean()
            : [];
        const byId = new Map(upper.map((entry) => [String(entry._id), entry]));
        const pathOf = (entry) => {
            const names = [];
            for (let parent = byId.get(String(entry.parentId)); parent; parent = byId.get(String(parent.parentId))) names.unshift(parent.name);
            return names;
        };

        const childLevel = LEVELS[level].child;
        const counts = new Map();
        if (childLevel && items.length) {
            const children = await DiscomArea.find({ companyId, level: childLevel, parentId: { $in: items.map((item) => item._id) } })
                .select('parentId').lean();
            children.forEach((child) => counts.set(String(child.parentId), (counts.get(String(child.parentId)) || 0) + 1));
        }

        return res.json(items.map((item) => ({ ...item, path: pathOf(item), children: counts.get(String(item._id)) || 0 })));
    } catch (error) {
        return fail(res, error, 'Failed to load the list');
    }
};

exports.create = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const level = levelOf(req.body?.level);
        const name = cleanName(req.body?.name, level);
        const parent = await parentFor(level, req.body?.parentId, companyId);
        const parentId = parent?._id || null;
        if (await DiscomArea.exists({ companyId, level, parentId, nameKey: name.toLowerCase() })) {
            throw httpError(409, duplicateMessage(level, name, parent));
        }
        const entry = await DiscomArea.create({
            companyId, level, name, nameKey: name.toLowerCase(), code: cleanCode(req.body?.code), parentId, status: statusOf(req.body?.status),
            zone: level === 'circle' ? cleanCode(req.body?.zone) : '',
        });
        return res.status(201).json(entry);
    } catch (error) {
        return fail(res, error, 'Failed to add the entry');
    }
};

/** Name, code, status and the parent (another entry of the level above). */
exports.update = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const entry = await DiscomArea.findOne({ _id: idOf(req.params.id, 'Entry not found.'), companyId });
        if (!entry) throw httpError(404, 'Entry not found.');
        const { level } = entry;
        const name = req.body?.name !== undefined ? cleanName(req.body.name, level) : entry.name;
        const parent = LEVELS[level].parent
            ? await parentFor(level, req.body?.parentId !== undefined ? req.body.parentId : entry.parentId, companyId)
            : null;
        const parentId = parent?._id || null;
        const clash = await DiscomArea.exists({ companyId, level, parentId, nameKey: name.toLowerCase(), _id: { $ne: entry._id } });
        if (clash) throw httpError(409, duplicateMessage(level, name, parent));

        entry.name = name;
        entry.nameKey = name.toLowerCase();
        entry.parentId = parentId;
        if (req.body?.code !== undefined) entry.code = cleanCode(req.body.code);
        if (req.body?.status !== undefined) entry.status = statusOf(req.body.status);
        if (level === 'circle' && req.body?.zone !== undefined) entry.zone = cleanCode(req.body.zone);
        await entry.save();
        return res.json(entry);
    } catch (error) {
        return fail(res, error, 'Failed to save the entry');
    }
};

/** Only an entry with nothing under it is deleted, so no Circle, Division, … is left without its parent. */
exports.remove = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const entry = await DiscomArea.findOne({ _id: idOf(req.params.id, 'Entry not found.'), companyId }).select('level name').lean();
        if (!entry) throw httpError(404, 'Entry not found.');
        const childLevel = LEVELS[entry.level].child;
        const children = childLevel ? await DiscomArea.countDocuments({ companyId, level: childLevel, parentId: entry._id }) : 0;
        if (children) {
            const what = children === 1 ? LEVELS[childLevel].label : LEVELS[childLevel].plural;
            throw httpError(409, `${entry.name} has ${children} ${what} under it. Delete or move ${children === 1 ? 'it' : 'them'} first.`);
        }
        await DiscomArea.deleteOne({ _id: entry._id, companyId });
        return res.json({ message: `${LEVELS[entry.level].label} deleted` });
    } catch (error) {
        return fail(res, error, 'Failed to delete the entry');
    }
};

/** The import template (services/importEngine/modules/discomAreas.js): one row per chain. */
exports.template = (req, res) => {
    const rows = [
        { Discom: 'TPCODL', 'Discom Code': '', Zone: '', Circle: 'BHUBANESWAR', 'Circle Code': '', Division: 'Bhubaneswar Electrical Division', 'Division Code': 'BED', 'Sub Division': '', 'Sub Division Code': '', Section: '', 'Section Code': '' },
        { Discom: 'UPCL', 'Discom Code': '', Zone: 'Garhwal Zone', Circle: 'EUDC Dehradun', 'Circle Code': '', Division: 'Dehradun(Center)', 'Division Code': '', 'Sub Division': 'Araghar', 'Sub Division Code': '', Section: '', 'Section Code': '' },
    ];
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet['!cols'] = [18, 12, 16, 26, 12, 34, 14, 26, 16, 20, 14].map((wch) => ({ wch }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Discom areas');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Discom_Circle_Division_Template.xlsx"');
    return res.send(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
};

exports._test = { LEVELS };
