const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const Branch = require('../models/Branch');
const AuditLog = require('../models/AuditLog');
const Asset = require('../models/Asset');
const SerialTransfer = require('../models/SerialTransfer');
const Ticket = require('../models/Ticket');
const { canUseBranch, normalizeBranchId } = require('../utils/branchScope');
const { invalidateCustomerCaches } = require('../utils/cacheInvalidation');
const { getCachedJson, makeCacheKey, setCachedJson } = require('../utils/apiCache');
const { territoryLimit } = require('../utils/territoryScope');

const CUSTOMERS_LIST_CACHE_TTL_SECONDS = Number(process.env.CUSTOMERS_LIST_CACHE_TTL_SECONDS || 300);
const CUSTOMERS_DETAIL_CACHE_TTL_SECONDS = Number(process.env.CUSTOMERS_DETAIL_CACHE_TTL_SECONDS || 300);

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getPagination = (query) => {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
    return { page, limit, skip: (page - 1) * limit };
};

const hasListParams = (query) => Boolean(query.page || query.limit || query.search);

const normalizeCustomerName = (value = '') => String(value || '').trim();

const buildExactMatch = (value = '') => new RegExp(`^${escapeRegex(String(value).trim())}$`, 'i');

// Whether customerName is a copy of the Company Trade Name (with the "-2" style suffix
// getUniqueCustomerName adds when another customer has that name), not a name saved on its own.
const followsCompanyName = (customer) => {
    const name = normalizeCustomerName(customer?.customerName).toLowerCase();
    const company = normalizeCustomerName(customer?.companyName).toLowerCase();
    return !name || name === company || name.replace(/-\d+$/, '') === company;
};

const getUniqueCustomerName = async (customerName, excludeId) => {
    const baseName = normalizeCustomerName(customerName);
    if (!baseName) return baseName;

    const query = { customerName: buildExactMatch(baseName) };
    if (excludeId) {
        query._id = { $ne: excludeId };
    }

    const existing = await Customer.findOne(query).select('_id').lean();
    if (!existing) return baseName;

    for (let suffix = 2; suffix < 10000; suffix += 1) {
        const candidate = `${baseName}-${suffix}`;
        const candidateQuery = { customerName: buildExactMatch(candidate) };
        if (excludeId) {
            candidateQuery._id = { $ne: excludeId };
        }
        const match = await Customer.findOne(candidateQuery).select('_id').lean();
        if (!match) return candidate;
    }

    return `${baseName}-${Date.now().toString(36).toUpperCase()}`;
};

// Customer search (every customer picker and Customer Master): each word typed must appear in the
// name, code, contact person, GSTIN, mobile or email, in any order, ignoring - / . and spaces; the
// name written without its separators matches too. "E waste" and "ewaste" find "E-waste/ Scrap",
// "Pradip Mandal" finds "Pradip Kumar Mandal" (client, 2026-11-17: a name showed only when pasted
// exactly as saved).
const CUSTOMER_SEARCH_FIELDS = ['customerName', 'companyName', 'externalCode', 'contactPerson', 'gstin', 'mobile', 'email'];
const searchWords = (search) => String(search || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
const compactNamePattern = (search) => {
    const letters = [...String(search || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')];
    if (letters.length < 3 || letters.length > 40) return null;
    return new RegExp(letters.map(escapeRegex).join('[^\\p{L}\\p{N}]*'), 'iu');
};
const customerSearchCondition = (search) => {
    const words = searchWords(search);
    const anyField = (regex) => ({ $or: CUSTOMER_SEARCH_FIELDS.map((field) => ({ [field]: regex })) });
    const alternatives = words.length
        ? [{ $and: words.map((word) => anyField(new RegExp(escapeRegex(word), 'i'))) }]
        : [anyField(new RegExp(escapeRegex(search), 'i'))];
    const compact = compactNamePattern(search);
    if (compact) alternatives.push({ customerName: compact }, { companyName: compact });
    return alternatives.length === 1 ? alternatives[0] : { $or: alternatives };
};

// How close a customer is to the search, for the short lists of pickers: 0 the same name, 1 the
// name starts with it, 2 every word starts a word of the name, 3 the name contains it, 4 other.
const plainName = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const searchRank = (customer, search) => {
    const typed = plainName(search);
    const typedCompact = typed.replace(/ /g, '');
    const words = typed.split(' ').filter(Boolean);
    return Math.min(...[customer.companyName, customer.customerName, customer.externalCode].map((value) => {
        const name = plainName(value);
        if (!name || !typed) return 5;
        const compact = name.replace(/ /g, '');
        if (name === typed || compact === typedCompact) return 0;
        if (name.startsWith(typed) || compact.startsWith(typedCompact)) return 1;
        const parts = name.split(' ');
        if (words.every((word) => parts.some((part) => part.startsWith(word)))) return 2;
        if (name.includes(typed) || compact.includes(typedCompact)) return 3;
        return 4;
    }));
};
const RANKED_SEARCH_MAX_LIMIT = 20;
const RANKED_SEARCH_POOL = 200;

const buildCustomerQuery = async (req) => {
    const query = {};
    // Customers belong to the selected branch; shared Product and MGR masters are unaffected.
    if (req.user?.activeBranchId) query.branchId = req.user.activeBranchId;
    const limit = await territoryLimit(req, 'master_customers', { includeUnassigned: true });
    if (limit) query.$or = limit;

    if (req.query.territory) {
        query.territory = req.query.territory;
    }

    // Customer Master's own list and export leave out employees' records (client, 2026-12-02:
    // "remove the employees from Customer Master"). Those records stay, since they hold the
    // employees' assets (services/employeeCustomerService.js); other screens' customer pickers
    // still find them.
    if (String(req.query.excludeEmployees) === 'true') {
        query.employeeProfileId = null;
    }

    const search = String(req.query.search || '').trim();
    if (search) {
        const condition = customerSearchCondition(search);
        if (query.$or) {
            query.$and = [{ $or: query.$or }, condition];
            delete query.$or;
        } else {
            query.$and = [condition];
        }
    }

    // Serial No Transfer's customer picker: a deleted employee's record is never offered (client,
    // 2026-12-04). The record stays for their tickets and transfer history, but nothing can be
    // given to a person who is no longer an employee.
    if (String(req.query.excludeDeletedEmployees) === 'true') {
        const EmployeeProfile = require('../models/EmployeeProfile');
        const employeeIds = await EmployeeProfile.find({ companyId: req.user?.companyId })
            .setOptions({ bypassBranch: true })
            .distinct('_id');
        query.$and = [...(query.$and || []), { $or: [{ employeeProfileId: null }, { employeeProfileId: { $in: employeeIds } }] }];
    }

    return query;
};

const findDuplicateCustomer = async (payload, excludeId) => {
    const checks = [];
    if (payload.gstin?.trim()) checks.push({ gstin: payload.gstin.trim().toUpperCase() });
    if (payload.mobile?.trim()) checks.push({ mobile: payload.mobile.trim() });
    if (payload.email?.trim()) checks.push({ email: payload.email.trim().toLowerCase() });
    if (payload.customerName?.trim()) checks.push({ customerName: buildExactMatch(payload.customerName) });
    if (!checks.length) return null;

    const query = { $or: checks };
    if (excludeId) {
        query._id = { $ne: excludeId };
    }

    return Customer.findOne(query).select('companyName customerName gstin mobile email').lean();
};

/**
 * The customer that already uses this code. Codes are unique in the whole company, ignoring
 * case (models/Customer.js), so customers of other branches count too.
 */
const findCustomerWithCode = (code, excludeId) => {
    const value = String(code || '').trim();
    if (!value) return null;
    const query = { externalCode: value };
    if (excludeId) query._id = { $ne: excludeId };
    return Customer.findOne(query)
        .collation(Customer.CUSTOMER_CODE_COLLATION)
        .setOptions({ bypassBranch: true })
        .select('externalCode companyName customerName')
        .lean();
};

const duplicateCodeResponse = (res, code, existing) => res.status(409).json({
    code: 'DUPLICATE_CUSTOMER_CODE',
    message: existing
        ? `Customer code ${existing.externalCode || code} is already used by ${existing.companyName || existing.customerName}. Each customer needs its own code.`
        : `Customer code ${code} is already used by another customer. Each customer needs its own code.`,
    duplicate: existing || undefined
});

// Two people saving the same new code at once: the second save is refused by the unique index.
const isDuplicateCodeError = (error) => error?.code === 11000 && Boolean(error?.keyPattern?.externalCode);

// Create Customer
const createCustomer = async (req, res) => {
    let cleanExternalCode = '';
    try {
        const { externalCode, customerCode, code, customerName, companyName, contactPerson, gstin, billingAddress, shippingAddress, mobile, email, logoUrl, defaultDiscount, territory } = req.body;

        cleanExternalCode = String(externalCode || customerCode || code || '').trim();

        // Pincode validation helper
        const validatePincode = (addressObj, typeName) => {
            const raw = addressObj?.pincode;
            if (raw && String(raw).trim()) {
                const clean = String(raw).trim().replace(/\D/g, '');
                if (clean.length !== 6) {
                    return `${typeName} Pincode must be exactly 6 numeric digits (e.g. 400001). Got: "${raw}"`;
                }
            }
            return null;
        };

        const billPinErr = validatePincode(billingAddress, 'Billing');
        if (billPinErr) return res.status(400).json({ message: billPinErr });
        const shipPinErr = validatePincode(shippingAddress, 'Shipping');
        if (shipPinErr) return res.status(400).json({ message: shipPinErr });

        const duplicate = await findDuplicateCustomer({ gstin, mobile, email });
        if (duplicate) {
            return res.status(409).json({
                message: 'Customer already exists with same GSTIN, mobile, or email',
                duplicate
            });
        }
        const sameCode = await findCustomerWithCode(cleanExternalCode);
        if (sameCode) return duplicateCodeResponse(res, cleanExternalCode, sameCode);
        const targetCustName = customerName?.trim() || companyName?.trim() || cleanExternalCode;
        const uniqueCustomerName = await getUniqueCustomerName(targetCustName);

        const companyId = req.user?.companyId || req.headers['x-company-id'] || req.body.companyId;

        let assignedTerritory = territory;
        if (!assignedTerritory) {
            const { getAutoAssignedTerritory } = require('./territoryController');
            assignedTerritory = await getAutoAssignedTerritory(billingAddress, shippingAddress, companyId);
        }

        const newCustomer = new Customer({
            companyId,
            externalCode: cleanExternalCode,
            customerName: uniqueCustomerName,
            companyName: companyName?.trim() || uniqueCustomerName,
            contactPerson: normalizeCustomerName(contactPerson),
            gstin: gstin?.trim().toUpperCase(),
            billingAddress,
            shippingAddress,
            mobile: mobile?.trim(),
            email: email?.trim().toLowerCase(),
            logoUrl,
            defaultDiscount,
            territory: assignedTerritory || null,
            createdBy: req.user ? req.user.id : null
        });

        await newCustomer.save();
        invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));
        res.status(201).json(newCustomer);
    } catch (error) {
        if (isDuplicateCodeError(error)) return duplicateCodeResponse(res, cleanExternalCode);
        console.error("Error in createCustomer:", error);
        res.status(500).json({
            message: `Error creating customer: ${error.message}`,
            error: error.message
        });
    }
};

// Get All Customers
const getAllCustomers = async (req, res) => {
    try {
        const query = await buildCustomerQuery(req);

        const cacheKey = makeCacheKey('customers:list', req);
        const { redis, value: cachedCustomers } = await getCachedJson(cacheKey);
        if (cachedCustomers) {
            return res.json(cachedCustomers);
        }

        if (!hasListParams(req.query) && req.query.all !== 'false') {
            const customers = await Customer.find(query)
                .select('externalCode customerName companyName contactPerson gstin billingAddress mobile email logoUrl defaultDiscount territory branchId createdAt')
                .populate('territory', 'name type')
                .sort({ createdAt: -1 })
                .lean();
            await setCachedJson(redis, cacheKey, customers, CUSTOMERS_LIST_CACHE_TTL_SECONDS);
            return res.json(customers);
        }

        const { page, limit, skip } = getPagination(req.query);
        // A picker's short first page of a search lists the closest names first
        const search = String(req.query.search || '').trim();
        const ranked = Boolean(search) && page === 1 && limit <= RANKED_SEARCH_MAX_LIMIT;
        const [found, total] = await Promise.all([
            Customer.find(query)
                // shippingAddress is for the Customer Master export, which reads these pages
                .select('externalCode customerName companyName contactPerson gstin billingAddress shippingAddress mobile email logoUrl defaultDiscount territory branchId createdAt')
                .populate('territory', 'name type')
                .sort({ createdAt: -1 })
                .skip(ranked ? 0 : skip)
                .limit(ranked ? RANKED_SEARCH_POOL : limit)
                .lean(),
            Customer.countDocuments(query),
        ]);
        const customers = ranked
            ? found.map((customer, index) => ({ customer, index, rank: searchRank(customer, search) }))
                .sort((a, b) => a.rank - b.rank || a.index - b.index)
                .slice(0, limit)
                .map((row) => row.customer)
            : found;

        const response = {
            data: customers,
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit) || 1,
            },
        };
        await setCachedJson(redis, cacheKey, response, CUSTOMERS_LIST_CACHE_TTL_SECONDS);
        res.json(response);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error fetching customers' });
    }
};

// Get Customer by ID
const getCustomerById = async (req, res) => {
    try {
        const cacheKey = `customers:detail:${req.user?.companyId || 'unknown'}:${req.params.id}`;
        const { redis, value: cachedCustomer } = await getCachedJson(cacheKey);
        if (cachedCustomer) {
            return res.json(cachedCustomer);
        }

        const customer = await Customer.findById(req.params.id)
            .select('externalCode customerName companyName contactPerson gstin billingAddress shippingAddress mobile email logoUrl defaultDiscount territory branchId createdAt')
            .populate('territory', 'name type')
            .lean();
        if (!customer) {
            return res.status(404).json({ message: 'Customer not found' });
        }
        await setCachedJson(redis, cacheKey, customer, CUSTOMERS_DETAIL_CACHE_TTL_SECONDS);
        res.json(customer);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error fetching customer' });
    }
};

// Update Customer
const updateCustomer = async (req, res) => {
    let cleanExternalCode;
    try {
        const { externalCode, customerCode, code, customerName, companyName, contactPerson, gstin, billingAddress, shippingAddress, mobile, email, logoUrl, defaultDiscount, territory } = req.body;

        cleanExternalCode = externalCode !== undefined || customerCode !== undefined || code !== undefined
            ? String(externalCode || customerCode || code || '').trim()
            : undefined;

        const validatePincode = (addressObj, typeName) => {
            const raw = addressObj?.pincode;
            if (raw && String(raw).trim()) {
                const clean = String(raw).trim().replace(/\D/g, '');
                if (clean.length !== 6) {
                    return `${typeName} Pincode must be exactly 6 numeric digits (e.g. 400001). Got: "${raw}"`;
                }
            }
            return null;
        };

        const billPinErr = validatePincode(billingAddress, 'Billing');
        if (billPinErr) return res.status(400).json({ message: billPinErr });
        const shipPinErr = validatePincode(shippingAddress, 'Shipping');
        if (shipPinErr) return res.status(400).json({ message: shipPinErr });

        const duplicate = await findDuplicateCustomer({ gstin, mobile, email }, req.params.id);
        if (duplicate) {
            return res.status(409).json({
                message: 'Customer already exists with same GSTIN, mobile, or email',
                duplicate
            });
        }
        const sameCode = await findCustomerWithCode(cleanExternalCode, req.params.id);
        if (sameCode) return duplicateCodeResponse(res, cleanExternalCode, sameCode);

        const existing = await Customer.findById(req.params.id).select('customerName companyName').lean();
        if (!existing) return res.status(404).json({ message: 'Customer not found' });
        // The Customer form does not send customerName: a copy of the Company Trade Name follows the
        // new company name, and a different name saved earlier (an import's Customer Name) is kept.
        const newCompanyName = companyName?.trim() || existing.companyName;
        const targetCustName = customerName?.trim()
            || (followsCompanyName(existing) ? newCompanyName : existing.customerName)
            || cleanExternalCode || 'Customer';
        const uniqueCustomerName = await getUniqueCustomerName(targetCustName, req.params.id);

        let assignedTerritory = territory;
        if (assignedTerritory === undefined) {
            const { getAutoAssignedTerritory } = require('./territoryController');
            const companyId = req.user?.companyId || req.headers['x-company-id'] || req.body.companyId;
            assignedTerritory = await getAutoAssignedTerritory(billingAddress, shippingAddress, companyId);
        }

        const updatePayload = {
            customerName: uniqueCustomerName,
            companyName: newCompanyName || uniqueCustomerName,
            gstin: gstin?.trim().toUpperCase(),
            billingAddress,
            shippingAddress,
            mobile: mobile?.trim(),
            email: email?.trim().toLowerCase(),
            logoUrl,
            defaultDiscount,
            territory: assignedTerritory !== undefined ? (assignedTerritory || null) : undefined,
        };
        if (cleanExternalCode !== undefined) {
            updatePayload.externalCode = cleanExternalCode;
        }
        if (contactPerson !== undefined) {
            updatePayload.contactPerson = normalizeCustomerName(contactPerson);
        }

        const updatedCustomer = await Customer.findByIdAndUpdate(req.params.id, updatePayload, { new: true }).populate('territory', 'name type').lean();

        if (!updatedCustomer) {
            return res.status(404).json({ message: 'Customer not found' });
        }

        invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));
        res.json(updatedCustomer);
    } catch (error) {
        if (isDuplicateCodeError(error)) return duplicateCodeResponse(res, cleanExternalCode);
        console.error("Error in updateCustomer:", error);
        res.status(500).json({ 
            message: `Error updating customer: ${error.message}`,
            error: error.message
        });
    }
};

const branchLabel = (branch) => (branch ? branch.name || branch.code || 'Branch' : 'No branch');

/**
 * PATCH /customers/:id/branch - moves a customer to another branch (Customer Edit > Transfer to
 * Branch). Changes only Customer.branchId: invoices, quotations, payments, serial numbers, tickets
 * and every other record that names the customer keep the branch they were made in. The new branch
 * must be one the user may work in (the header branch list, utils/branchScope canUseBranch).
 * Permission: Customers Modify, enforced for every PATCH /api/customers by config/apiPermissions.js.
 * Each move is recorded in AuditLog (CUSTOMER_BRANCH_TRANSFER).
 */
const transferCustomerBranch = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'This customer could not be found. Open it again from Customer Master.' });
        }
        const branchId = normalizeBranchId(req.body?.branchId);
        if (!branchId || !mongoose.Types.ObjectId.isValid(branchId)) {
            return res.status(400).json({ message: 'Choose the branch to move this customer to.' });
        }

        // Branch-scoped read: only a customer the user can see in the current branch can be moved.
        const customer = await Customer.findById(id).select('companyName customerName externalCode branchId').lean();
        if (!customer) return res.status(404).json({ message: 'Customer not found' });

        if (String(customer.branchId || '') === branchId) {
            return res.status(400).json({ message: 'The customer is already in this branch.' });
        }

        const companyId = req.user?.companyId ? String(req.user.companyId) : null;
        if (!(await canUseBranch(req.user, branchId, companyId))) {
            return res.status(403).json({
                code: 'BRANCH_NOT_ALLOWED',
                message: 'You can only move a customer to a branch you have access to.'
            });
        }

        const branchQuery = { _id: branchId };
        if (companyId && mongoose.Types.ObjectId.isValid(companyId)) branchQuery.companyId = companyId;
        const [target, source] = await Promise.all([
            Branch.findOne(branchQuery).select('name code status').setOptions({ bypassTenant: true }).lean(),
            customer.branchId
                ? Branch.findById(customer.branchId).select('name code').setOptions({ bypassTenant: true }).lean()
                : null
        ]);
        if (!target) {
            return res.status(403).json({
                code: 'BRANCH_NOT_ALLOWED',
                message: 'You can only move a customer to a branch you have access to.'
            });
        }
        if (target.status === 'Inactive') {
            return res.status(400).json({ message: `Branch ${branchLabel(target)} is inactive. Choose an active branch.` });
        }

        const updated = await Customer.findOneAndUpdate(
            { _id: id, branchId: customer.branchId ?? null },
            { $set: { branchId: target._id } },
            { new: true }
        ).select('externalCode customerName companyName branchId').lean();
        if (!updated) {
            return res.status(409).json({ message: 'The customer was changed by someone else meanwhile. Open it again and retry.' });
        }

        const reason = String(req.body?.reason || '').trim().slice(0, 500);
        try {
            await AuditLog.create({
                action: 'CUSTOMER_BRANCH_TRANSFER',
                entityType: 'Customer',
                entityId: customer._id,
                userId: req.user.id,
                userName: req.user.name || req.user.email || '',
                oldValue: { branchId: customer.branchId || null, branchName: source ? branchLabel(source) : 'No branch' },
                newValue: { branchId: target._id, branchName: branchLabel(target) },
                ...(reason ? { reason } : {})
            });
        } catch (auditError) {
            // The move itself is saved; a missing history line must not undo it.
            console.error('Customer branch transfer: audit entry not recorded:', auditError.message);
        }

        invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));
        const name = customer.companyName || customer.customerName || customer.externalCode || 'Customer';
        res.json({
            message: `${name} moved to ${branchLabel(target)}. Switch to ${branchLabel(target)} at the top of the screen to see it.`,
            customer: updated,
            fromBranch: { _id: customer.branchId || null, name: source ? branchLabel(source) : 'No branch' },
            toBranch: { _id: target._id, name: branchLabel(target) }
        });
    } catch (error) {
        console.error('Error in transferCustomerBranch:', error);
        res.status(500).json({ message: `Error moving customer: ${error.message}` });
    }
};

/*
 * Deleting customers (client, 2026-12-01: a bulk delete in ULARIA removed 64 employees' own
 * customer records and 16 utilities that still had serial numbers and tickets, so those employees'
 * laptops vanished from My Assets and could not be assigned again). A customer is kept when it is
 * an employee's own record (it follows Employee Master, services/employeeCustomerService.js) or
 * when serial numbers, their transfer records or tickets still name it, since deleting it would
 * leave them pointing at nothing. Every delete is first recorded in AuditLog (CUSTOMER_DELETED)
 * with the whole record, so a deleted customer can be put back.
 */
const ANY_BRANCH = { bypassBranch: true };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const customerLabel = (customer) => customer.companyName || customer.customerName || customer.externalCode || 'Customer';

// How many records of `Model` name each customer in `field`, in every branch: Map(id -> count).
const countByCustomer = async (Model, field, ids) => {
    const rows = await Model.aggregate([
        { $match: { [field]: { $in: ids } } },
        { $group: { _id: `$${field}`, count: { $sum: 1 } } }
    ]).option(ANY_BRANCH);
    return new Map(rows.map((row) => [String(row._id), row.count]));
};

/** Why each of these customers must be kept, as Map(id -> reason); the others may be deleted. */
const deleteBlockers = async (customers) => {
    const reasons = new Map();
    const others = [];
    customers.forEach((customer) => {
        if (customer.employeeProfileId) {
            reasons.set(String(customer._id), "it is an employee's own record, which follows Employee Master");
        } else {
            others.push(customer._id);
        }
    });
    if (!others.length) return reasons;

    const [assets, transfers, previousHolders, tickets] = await Promise.all([
        countByCustomer(Asset, 'customerId', others),
        countByCustomer(SerialTransfer, 'customerId', others),
        countByCustomer(SerialTransfer, 'previousCustomerId', others),
        countByCustomer(Ticket, 'customerId', others)
    ]);
    others.forEach((id) => {
        const key = String(id);
        const transferCount = (transfers.get(key) || 0) + (previousHolders.get(key) || 0);
        const named = [
            assets.get(key) ? plural(assets.get(key), 'serial number') : '',
            transferCount ? plural(transferCount, 'Serial No Transfer record') : '',
            tickets.get(key) ? plural(tickets.get(key), 'ticket') : ''
        ].filter(Boolean);
        if (named.length) reasons.set(key, `it still has ${named.slice(0, -1).join(', ')}${named.length > 1 ? ' and ' : ''}${named[named.length - 1]}`);
    });
    return reasons;
};

// The whole record of each customer about to be deleted, in the audit log. Throws if it cannot be
// recorded, so nothing is deleted without a copy.
const recordDeletes = (req, customers) => AuditLog.create(customers.map((customer) => ({
    action: 'CUSTOMER_DELETED',
    entityType: 'Customer',
    entityId: customer._id,
    userId: req.user.id,
    userName: req.user.name || req.user.email || '',
    oldValue: customer
})));

// Delete Customer
const deleteCustomer = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ message: 'Customer not found' });
        }
        const customer = await Customer.findById(req.params.id).lean();
        if (!customer) {
            return res.status(404).json({ message: 'Customer not found' });
        }
        const reason = (await deleteBlockers([customer])).get(String(customer._id));
        if (reason) {
            return res.status(400).json({ message: `${customerLabel(customer)} cannot be deleted: ${reason}.` });
        }

        await recordDeletes(req, [customer]);
        await Customer.deleteOne({ _id: customer._id });
        invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));
        res.json({ message: 'Customer deleted successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error deleting customer' });
    }
};

/**
 * POST /customers/bulk-delete { ids }: deletes the customers that may be deleted and keeps the
 * others (see deleteBlockers). Answers { message, deletedCount, kept: [{ _id, name, reason }] }.
 */
const bulkDeleteCustomers = async (req, res) => {
    try {
        const { ids } = req.body;

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'Please provide an array of customer IDs' });
        }

        const validIds = [...new Set(ids.map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id));
        const customers = validIds.length ? await Customer.find({ _id: { $in: validIds } }).lean() : [];
        const reasons = await deleteBlockers(customers);
        const deletable = customers.filter((customer) => !reasons.has(String(customer._id)));
        const kept = customers
            .filter((customer) => reasons.has(String(customer._id)))
            .map((customer) => ({ _id: customer._id, name: customerLabel(customer), reason: reasons.get(String(customer._id)) }));

        let deletedCount = 0;
        if (deletable.length) {
            await recordDeletes(req, deletable);
            const result = await Customer.deleteMany({ _id: { $in: deletable.map((customer) => customer._id) } });
            deletedCount = result.deletedCount;
            invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));
        }

        const message = [
            deletedCount ? `${plural(deletedCount, 'customer')} deleted.` : 'No customers were deleted.',
            kept.length ? `${plural(kept.length, 'customer')} kept, because ${kept.length === 1 ? "it is an employee's own record or still has" : "they are employees' own records or still have"} serial numbers or tickets.` : ''
        ].filter(Boolean).join(' ');
        res.json({ message, deletedCount, kept });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error deleting customers' });
    }
};

// Bulk Update Customers
const bulkUpdateCustomers = async (req, res) => {
    try {
        const { ids, updateData } = req.body;

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'Please provide an array of customer IDs' });
        }

        if (!updateData || Object.keys(updateData).length === 0) {
            return res.status(400).json({ message: 'Please provide update data' });
        }
        // A branch move is checked and recorded (PATCH /customers/:id/branch); the owner company never changes.
        const lockedKeys = ['branchId', 'companyId', '_id'].filter((key) => Object.prototype.hasOwnProperty.call(updateData, key));
        if (lockedKeys.length) {
            return res.status(400).json({
                message: lockedKeys.includes('branchId')
                    ? 'Branch cannot be changed in a bulk update. Use Transfer to Branch on each customer\'s edit screen.'
                    : `${lockedKeys.join(', ')} cannot be changed.`
            });
        }

        const result = await Customer.updateMany(
            { _id: { $in: ids } },
            { $set: updateData }
        );
        invalidateCustomerCaches().catch(err => console.error("Cache invalidation error:", err));

        res.json({
            message: `${result.modifiedCount} customers updated successfully`,
            modifiedCount: result.modifiedCount
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error updating customers' });
    }
};

// Check Duplicate Customer
const checkDuplicateCustomer = async (req, res) => {
    try {
        const { gstin, mobile, email, customerName, excludeId } = req.query;
        if (!gstin && !mobile && !email && !customerName) {
            return res.json({ isDuplicate: false });
        }
        const duplicate = await findDuplicateCustomer({ gstin, mobile, email, customerName }, excludeId);
        if (duplicate) {
            const suggestedCustomerName = customerName
                ? await getUniqueCustomerName(customerName, excludeId)
                : undefined;
            return res.json({ isDuplicate: true, duplicate, suggestedCustomerName });
        }
        res.json({ isDuplicate: false });
    } catch (error) {
        console.error('Error checking duplicate customer:', error);
        res.status(500).json({ message: 'Error checking duplicate customer' });
    }
};

module.exports = {
    createCustomer,
    getAllCustomers,
    getCustomerById,
    updateCustomer,
    deleteCustomer,
    bulkDeleteCustomers,
    bulkUpdateCustomers,
    checkDuplicateCustomer,
    transferCustomerBranch,
};
