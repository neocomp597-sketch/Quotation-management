const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const HelpManual = require('../models/HelpManual');
const HiddenHelpManual = require('../models/HiddenHelpManual');
const { MENU_GROUPS, hasPermission } = require('../config/authorization');
const { getEffectivePermissions } = require('../middlewares/permissionMiddleware');

/**
 * Help > user manuals (client, 2026-12-12). Every signed-in user sees the manuals of the modules
 * they can open, plus the general ones; administrators see all of them, upload and delete.
 * One manual of each module comes with ARCRM; the uploaded ones are listed after it.
 */

// A Mongo record holds 16 MB at most, the file included.
const MAX_MANUAL_BYTES = 15 * 1024 * 1024;
// The modules as the menu names and orders them (frontend components/Sidebar.jsx), each with the
// permission groups of config/authorization.js whose screens it holds. No groups: everyone.
const MODULES = [
    { key: 'general', label: 'General (whole ARCRM)' },
    { key: 'dashboard', label: 'Dashboard', groups: ['dashboard'] },
    { key: 'master', label: 'Master', groups: ['master', 'payroll', 'flowchart'] },
    { key: 'enquiry', label: 'Enquiry', groups: ['enquiry'] },
    { key: 'sales_pipeline', label: 'Sales Pipeline', groups: ['sales_pipeline'] },
    { key: 'meetings', label: 'Appointments', groups: ['meetings'] },
    { key: 'cpq_masters', label: 'Catalog', groups: ['cpq_masters'] },
    { key: 'quotation', label: 'Quotations', groups: ['quotation'] },
    { key: 'clm', label: 'Contracts', groups: ['clm'] },
    { key: 'inventory', label: 'Inventory', groups: ['inventory', 'purchase'] },
    { key: 'own_assets', label: 'Own Assets (My, Manager and Team Assets)', groups: ['own_assets'] },
    { key: 'planning', label: 'Planning', groups: ['planning'] },
    { key: 'csm', label: 'Customer Service', groups: ['csm'] },
    { key: 'tender', label: 'Tenders', groups: ['tender'] },
    { key: 'reports', label: 'Reports', groups: ['reports'] },
    { key: 'admin', label: 'Admin', groups: ['admin'] },
];

// The manuals that come with ARCRM: assets/help-manuals/<module key>.pdf, the same for every company.
// Change the date when the files are replaced.
const SUPPLIED_FOLDER = path.join(__dirname, '../assets/help-manuals');
const SUPPLIED_ON = new Date('2026-12-12T06:30:00Z');
const SUPPLIED_PREFIX = 'supplied-';
const SUPPLIED_MANUALS = MODULES.flatMap(({ key, label }) => {
    const file = path.join(SUPPLIED_FOLDER, `${key}.pdf`);
    if (!fs.existsSync(file)) return [];
    const title = `${label.replace(/ \(.*\)$/, '')} - User Manual`;
    return [{ _id: `${SUPPLIED_PREFIX}${key}`, module: key, title, fileName: `ARCRM ${title}.pdf`, size: fs.statSync(file).size, createdAt: SUPPLIED_ON, supplied: true }];
});

const httpError = (status, message) => Object.assign(new Error(message), { status });
const send = (res, error, fallback) => {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error(fallback, error);
    return res.status(500).json({ message: fallback });
};
const clean = (value, max) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const isAdmin = (user) => ['admin', 'super_admin', 'superadmin'].includes(String(user?.role || '').toLowerCase());

/** The modules whose manuals this user sees: those with a screen they can open. */
const visibleModules = async (req) => {
    if (isAdmin(req.user)) return MODULES;
    const permissions = await getEffectivePermissions(req);
    const open = new Set(MENU_GROUPS
        .filter((group) => (group.children || []).some((child) => hasPermission(permissions, child.key, 'view')))
        .map((group) => group.key));
    return MODULES.filter((module) => !module.groups || module.groups.some((group) => open.has(group)));
};

/** The modules whose supplied manual this company deleted. */
const hiddenModules = async (req) => {
    const hidden = await HiddenHelpManual.find({ companyId: req.user.companyId }).select('module').lean();
    return new Set(hidden.map((item) => item.module));
};

const requireAdmin = (req) => {
    if (!isAdmin(req.user)) throw httpError(403, 'Only an administrator can upload or delete manuals.');
};

exports.list = async (req, res) => {
    try {
        const modules = await visibleModules(req);
        const keys = modules.map((module) => module.key);
        const [uploaded, hidden] = await Promise.all([
            HelpManual.find({ companyId: req.user.companyId, module: { $in: keys } })
                .select('module title fileName size createdAt uploadedByName')
                .sort({ title: 1 })
                .lean(),
            hiddenModules(req),
        ]);
        const supplied = SUPPLIED_MANUALS.filter((manual) => keys.includes(manual.module));
        const shown = supplied.filter((manual) => !hidden.has(manual.module));
        const canManage = isAdmin(req.user);
        res.json({
            modules: modules.map(({ key, label }) => ({ key, label })),
            manuals: [...shown, ...uploaded],
            maxBytes: MAX_MANUAL_BYTES,
            canManage,
            hiddenSupplied: canManage ? supplied.length - shown.length : 0,
        });
    } catch (error) {
        send(res, error, 'Could not load the manuals');
    }
};

/** POST multipart { module, title, file } */
exports.upload = async (req, res) => {
    try {
        requireAdmin(req);
        if (!req.user.companyId) throw httpError(400, 'Select a company first.');
        const module = MODULES.find((item) => item.key === req.body?.module);
        if (!module) throw httpError(400, 'Select the module this manual is for.');
        if (!req.file?.buffer?.length) throw httpError(400, 'Choose the PDF file first.');
        if (!req.file.buffer.subarray(0, 1024).includes('%PDF-')) throw httpError(400, 'This file is not a PDF. Save the manual as PDF and upload it again.');
        // Multer reads the name as Latin-1; a name in another script was sent as UTF-8.
        const sentName = Buffer.from(String(req.file.originalname || ''), 'latin1').toString('utf8');
        const fileName = clean(sentName.includes('�') ? req.file.originalname : sentName, 200).replace(/[\\/]/g, '_') || 'manual.pdf';
        const title = clean(req.body?.title, 120) || clean(fileName.replace(/\.pdf$/i, ''), 120);
        const saved = await HelpManual.create({
            companyId: req.user.companyId,
            module: module.key,
            title,
            fileName,
            size: req.file.size,
            uploadedBy: req.user.id,
            uploadedByName: req.user.name || req.user.email || '',
            data: req.file.buffer,
        });
        const { data: _data, ...manual } = saved.toObject();
        res.status(201).json({ manual, message: `${title} was added to ${module.label}.` });
    } catch (error) {
        send(res, error, 'Could not save the manual');
    }
};

const findManual = async (req, withData = false) => {
    const modules = await visibleModules(req);
    const supplied = SUPPLIED_MANUALS.find((manual) => manual._id === req.params.id);
    if (supplied) {
        const open = modules.some((module) => module.key === supplied.module) && !(await hiddenModules(req)).has(supplied.module);
        if (!open) throw httpError(404, 'Manual not found.');
        return withData ? { ...supplied, data: await fs.promises.readFile(path.join(SUPPLIED_FOLDER, `${supplied.module}.pdf`)) } : supplied;
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw httpError(404, 'Manual not found.');
    const query = HelpManual.findOne({ _id: req.params.id, companyId: req.user.companyId, module: { $in: modules.map((module) => module.key) } });
    const manual = await (withData ? query.select('+data') : query).lean();
    if (!manual) throw httpError(404, 'Manual not found.');
    return manual;
};

exports.openFile = async (req, res) => {
    try {
        const manual = await findManual(req, true);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(manual.fileName)}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        // A lean read gives the uploaded file as a BSON Binary, the supplied one is a Buffer already
        res.send(Buffer.isBuffer(manual.data) ? manual.data : Buffer.from(manual.data.buffer));
    } catch (error) {
        send(res, error, 'Could not open the manual');
    }
};

exports.remove = async (req, res) => {
    try {
        requireAdmin(req);
        const manual = await findManual(req);
        if (manual.supplied) {
            await HiddenHelpManual.updateOne(
                { companyId: req.user.companyId, module: manual.module },
                { $set: { hiddenByName: req.user.name || req.user.email || '' } },
                { upsert: true }
            );
        } else {
            await HelpManual.deleteOne({ _id: manual._id, companyId: req.user.companyId });
        }
        res.json({ message: `${manual.title} was deleted.` });
    } catch (error) {
        send(res, error, 'Could not delete the manual');
    }
};

/** POST /restore-supplied: the deleted manuals of ARCRM are shown again. */
exports.restoreSupplied = async (req, res) => {
    try {
        requireAdmin(req);
        await HiddenHelpManual.deleteMany({ companyId: req.user.companyId });
        res.json({ message: 'The ARCRM manuals are shown again.' });
    } catch (error) {
        send(res, error, 'Could not bring the manuals back');
    }
};

exports.requireManualAdmin = (req, res, next) => {
    try {
        requireAdmin(req);
        next();
    } catch (error) {
        send(res, error, 'Could not save the manual');
    }
};
exports.MAX_MANUAL_BYTES = MAX_MANUAL_BYTES;
exports.MODULES = MODULES;
exports.SUPPLIED_MANUALS = SUPPLIED_MANUALS;
