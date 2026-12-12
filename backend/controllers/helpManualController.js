const mongoose = require('mongoose');
const HelpManual = require('../models/HelpManual');
const { MENU_GROUPS, hasPermission } = require('../config/authorization');
const { getEffectivePermissions } = require('../middlewares/permissionMiddleware');

/**
 * Help > user manuals (client, 2026-12-12). Every signed-in user sees the manuals of the modules
 * they can open, plus the general ones; administrators see all of them, upload and delete.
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

const requireAdmin = (req) => {
    if (!isAdmin(req.user)) throw httpError(403, 'Only an administrator can upload or delete manuals.');
};

exports.list = async (req, res) => {
    try {
        const modules = await visibleModules(req);
        const manuals = await HelpManual.find({ companyId: req.user.companyId, module: { $in: modules.map((module) => module.key) } })
            .select('module title fileName size createdAt uploadedByName')
            .sort({ title: 1 })
            .lean();
        res.json({ modules: modules.map(({ key, label }) => ({ key, label })), manuals, maxBytes: MAX_MANUAL_BYTES, canManage: isAdmin(req.user) });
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
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw httpError(404, 'Manual not found.');
    const modules = await visibleModules(req);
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
        res.send(Buffer.from(manual.data.buffer || manual.data));
    } catch (error) {
        send(res, error, 'Could not open the manual');
    }
};

exports.remove = async (req, res) => {
    try {
        requireAdmin(req);
        const manual = await findManual(req);
        await HelpManual.deleteOne({ _id: manual._id, companyId: req.user.companyId });
        res.json({ message: `${manual.title} was deleted.` });
    } catch (error) {
        send(res, error, 'Could not delete the manual');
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
