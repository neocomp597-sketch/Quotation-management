const Warranty = require('../models/Warranty');
const AMC = require('../models/AMC');
const Asset = require('../models/Asset');
const AssetHistory = require('../models/AssetHistory');
const Product = require('../models/Product');
const { findDuplicate, normalizeProductKey, exactKeyRegex } = require('../utils/productUniqueness');
const Customer = require('../models/Customer');
const SerialTransfer = require('../models/SerialTransfer');
const { formatDate } = require('../utils/dateFormat');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
require('../models/MGR');
const { MGR_KEYS, productMgrPopulate, applyProductMgrs, applyProductMgrsToAll, stripMgrFields } = require('../utils/productMgr');
const { customerPostalCodeOf, applyCustomerPostalCode } = require('../utils/customerPostalCode');
const { loadDivisionSegmentLookup, resolveDivisionSegment } = require('../utils/divisionSegment');
const { getMgrAccess, describeMgrAccess, accessCondition, mgrAccessCondition, accessAllowsProduct, canSeeProduct, MGR_ACCESS_DENIED } = require('../utils/mgrAccess');
const { assetSearchConditions } = require('../utils/assetSearch');
const { ANY_BRANCH, serialBranchScope, myBranchesScope, inScope } = require('../utils/customerBranchSerials');
const { canUseBranch } = require('../utils/branchScope');

// Division / Segment of an Invoice Bulk Upload record, shown as code + description.
const DIVISION_POPULATE = { path: 'divisionId', select: 'code description status' };
const SEGMENT_POPULATE = { path: 'segmentId', select: 'code description status divisionId' };

// Utility for regex matching
const buildExactRegex = (str) => {
    if (!str) return null;
    const clean = String(str).trim();
    const escaped = clean.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
    return new RegExp(`^${escaped}$`, 'i');
};

const isValidObjectId = (id) => {
    if (!id) return false;
    const str = String(id);
    return mongoose.Types.ObjectId.isValid(str) && /^[0-9a-fA-F]{24}$/.test(str);
};

/**
 * Warranties and AMCs belong to the branch of their customer; when the customer has
 * none they belong to the branch the user is working in.
 */
const resolveEntitlementBranch = async (customerId, req) => {
    if (isValidObjectId(customerId)) {
        const customer = await Customer.findById(customerId).select('branchId').setOptions({ bypassTenant: true }).lean();
        if (customer?.branchId) return customer.branchId;
    }
    return req.user?.activeBranchId || null;
};

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, extra });

const ownerName = (customer, fallback = '') => customer?.companyName || customer?.customerName || fallback;

// Product warranty period in months; products saved before Product Master had it count as 3 years.
const DEFAULT_WARRANTY_MONTHS = 36;
const warrantyMonthsOf = (product) => (Number.isFinite(product?.warrantyMonths) ? product.warrantyMonths : DEFAULT_WARRANTY_MONTHS);

// Same day `months` later (UTC calendar, as date inputs are read); 31 Jan + 1 month is 28/29 Feb.
const addMonths = (date, months) => {
    const result = new Date(date);
    const day = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(day, lastDay));
    return result;
};

/**
 * The sold serial number a warranty is registered against, with its product and current customer.
 * The current customer is the Active owner in Serial No Transfer (the asset's customer is moved
 * with every transfer), so a warranty can never be registered for an earlier owner.
 */
const findSoldSerial = async (companyId, serialNumber, assetId) => {
    const serial = String(serialNumber || '').trim();
    if (!serial) throw httpError(400, 'Enter the serial number.');

    const assets = await Asset.find({ companyId, serialNumber: buildExactRegex(serial) })
        .populate({ path: 'customerId', select: 'customerName companyName externalCode', options: { bypassTenant: true } })
        .populate({ path: 'productId', select: 'productName productCode warrantyMonths', options: { bypassTenant: true } })
        .lean();
    if (!assets.length) throw httpError(404, `Serial number ${serial} was not found in Invoice Bulk Upload.`);

    const sold = assets.filter((asset) => asset.status === 'SOLD');
    if (!sold.length) {
        throw httpError(422, `Serial number ${serial} has no current customer (status ${assets[0].status}). A warranty can be registered only for a sold serial number.`);
    }
    const chosen = assetId ? sold.find((asset) => String(asset._id) === String(assetId)) : sold.length === 1 ? sold[0] : null;
    if (!chosen) {
        throw httpError(409, `Serial number ${serial} is on more than one sold entry. Choose the product.`, {
            choices: sold.map((asset) => ({
                assetId: asset._id,
                productCode: asset.productId?.productCode || asset.productCode,
                productName: asset.productId?.productName || asset.productName,
                customerName: ownerName(asset.customerId, asset.customerNameStr)
            }))
        });
    }

    // Populate leaves customerId null when the customer was deleted, so read the stored id too.
    const assetCustomer = chosen.customerId || null;
    const [current, stored] = await Promise.all([
        SerialTransfer.findOne({ assetId: chosen._id, isActive: true }).select('customerId').lean(),
        assetCustomer ? null : Asset.findById(chosen._id).select('customerId').lean()
    ]);
    const customerId = current?.customerId || assetCustomer?._id || stored?.customerId || null;
    if (!customerId) throw httpError(422, `Serial number ${serial} is not linked to a customer. Link the customer in Invoice Bulk Upload first.`);
    const customer = String(customerId) === String(assetCustomer?._id)
        ? assetCustomer
        : await Customer.findById(customerId).select('customerName companyName externalCode').setOptions({ bypassTenant: true }).lean();
    if (!customer) {
        throw httpError(422, `The customer of serial number ${serial}${chosen.customerNameStr ? ` (${chosen.customerNameStr})` : ''} no longer exists in Customer Master. Restore the customer or transfer the serial to an existing customer first.`);
    }
    if (!chosen.productId?._id) throw httpError(422, `The product of serial number ${serial} is missing from Product Master.`);

    return {
        asset: chosen,
        product: {
            _id: chosen.productId._id,
            productCode: chosen.productId.productCode,
            productName: chosen.productId.productName,
            warrantyMonths: warrantyMonthsOf(chosen.productId)
        },
        customer: { _id: customerId, name: ownerName(customer, chosen.customerNameStr), code: customer?.externalCode || chosen.customerCode || '' }
    };
};

// Warranties of the same serial (by entry or by serial number text, for imported warranties).
const sameSerialFilter = (companyId, asset) => ({
    companyId,
    $or: [{ assetId: asset._id }, { serialNumber: buildExactRegex(asset.serialNumber) }]
});

const warrantySummary = (warranty) => warranty && ({
    _id: warranty._id,
    serialNumber: warranty.serialNumber,
    purchaseDate: warranty.purchaseDate,
    expiryDate: warranty.expiryDate,
    status: warranty.status,
    customerName: ownerName(warranty.customerId),
    productName: warranty.productId?.productName || ''
});

const sendWarrantyError = (res, error, fallback) => {
    if (error.status) return res.status(error.status).json({ message: error.message, ...error.extra });
    console.error(fallback, error);
    return res.status(500).json({ message: error.message || fallback });
};

/** Add Warranty: serial number lookup that fills Customer and Product (?serialNumber&assetId). */
exports.lookupWarrantySerial = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const { asset, product, customer } = await findSoldSerial(companyId, req.query.serialNumber, req.query.assetId);
        const warranties = await Warranty.find(sameSerialFilter(companyId, asset))
            .populate('customerId', 'customerName companyName')
            .populate('productId', 'productName')
            .sort({ expiryDate: -1 })
            .lean();
        res.json({
            assetId: asset._id,
            serialNumber: asset.serialNumber,
            invoiceNumber: asset.invoiceNumber || '',
            saleDate: asset.saleDate || asset.invoiceDate || null,
            product,
            customer,
            warranties: warranties.map(warrantySummary)
        });
    } catch (error) {
        sendWarrantyError(res, error, 'Serial number lookup failed');
    }
};

const toDate = (value) => {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
};

/**
 * Registers a warranty for a sold serial number. Customer and product come from the serial (its
 * current owner), not from the request. A serial cannot have two warranties whose periods overlap;
 * a renewal starting after the earlier warranty's expiry is allowed. The check and the insert run
 * in one transaction that also writes the asset, so two simultaneous requests for the same serial
 * conflict: one commits and the other is retried, finds that warranty and is refused.
 */
exports.createWarranty = async (req, res) => {
    let session;
    try {
        const companyId = req.user?.companyId;
        const purchaseDate = toDate(req.body.purchaseDate);
        if (!purchaseDate) throw httpError(400, 'Enter a valid purchase date.');
        if (req.body.expiryDate && !toDate(req.body.expiryDate)) throw httpError(400, 'Enter a valid expiry date.');

        const { asset, product, customer } = await findSoldSerial(companyId, req.body.serialNumber, req.body.assetId);
        // No expiry date given: the product's warranty period (Product Master) from the purchase date.
        const expiryDate = toDate(req.body.expiryDate)
            || (product.warrantyMonths > 0 ? addMonths(purchaseDate, product.warrantyMonths) : null);
        if (!expiryDate) throw httpError(400, `${product.productCode} has no warranty period in Product Master. Enter the expiry date.`);
        if (expiryDate <= purchaseDate) throw httpError(400, 'Expiry date must be after the purchase date.');
        const branchId = await resolveEntitlementBranch(customer._id, req);

        let created;
        session = await mongoose.startSession();
        await session.withTransaction(async () => {
            await Asset.updateOne({ _id: asset._id }, { $inc: { warrantyRegistrations: 1 } }, { session });
            const overlapping = await Warranty.findOne({
                ...sameSerialFilter(companyId, asset),
                purchaseDate: { $lte: expiryDate },
                expiryDate: { $gte: purchaseDate }
            })
                .populate('customerId', 'customerName companyName')
                .populate('productId', 'productName')
                .session(session)
                .lean();
            if (overlapping) {
                const until = formatDate(overlapping.expiryDate);
                throw httpError(409, `Serial number ${asset.serialNumber} already has a warranty valid until ${until}. A renewal must start after that date.`, {
                    existing: warrantySummary(overlapping)
                });
            }
            [created] = await Warranty.create([{
                customerId: customer._id,
                productId: product._id,
                assetId: asset._id,
                invoiceId: asset.invoiceId || undefined,
                serialNumber: asset.serialNumber,
                purchaseDate,
                expiryDate,
                status: expiryDate > new Date() ? 'Active' : 'Expired',
                branchId,
                companyId
            }], { session });
        });
        res.status(201).json(created);
    } catch (error) {
        sendWarrantyError(res, error, 'Warranty registration failed');
    } finally {
        if (session) await session.endSession();
    }
};

exports.getWarranties = async (req, res) => {
    try {
        const docs = await Warranty.find({ companyId: req.user?.companyId })
            .populate('customerId', 'customerName companyName')
            .populate('productId', 'productName productCode')
            .populate('assetId')
            .sort({ createdAt: -1 })
            .lean();
        res.json(docs);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// AMC CRUD
exports.createAmc = async (req, res) => {
    try {
        const branchId = req.body.branchId || await resolveEntitlementBranch(req.body.customerId, req);
        const doc = await AMC.create({ ...req.body, branchId, companyId: req.user?.companyId });
        res.status(201).json(doc);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

exports.getAmcs = async (req, res) => {
    try {
        const docs = await AMC.find({ companyId: req.user?.companyId })
            .populate('customerId', 'customerName companyName')
            .sort({ createdAt: -1 })
            .lean();
        res.json(docs);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Entitlement Verification
exports.verifyEntitlements = async (req, res) => {
    try {
        const { customerId, productId, assetId } = req.query;
        const companyId = req.user?.companyId;

        if (!customerId) {
            return res.status(400).json({ message: 'customerId is required' });
        }

        const now = new Date();
        const verification = {
            warranty: { isActive: false, expiryDate: null },
            amc: { isActive: false, contractNo: null, remainingVisits: 0 },
            recommendedBillingType: 'Paid'
        };

        const warrantyFilter = { customerId, status: 'Active', companyId };
        if (productId) warrantyFilter.productId = productId;
        if (assetId) warrantyFilter.assetId = assetId;

        const activeWarranty = await Warranty.findOne(warrantyFilter)
            .populate('productId', 'productName')
            .lean();

        if (activeWarranty) {
            if (activeWarranty.expiryDate > now) {
                verification.warranty.isActive = true;
                verification.warranty.expiryDate = activeWarranty.expiryDate;
                verification.recommendedBillingType = 'Under Warranty';
            } else {
                await Warranty.findByIdAndUpdate(activeWarranty._id, { status: 'Expired' });
            }
        }

        if (!verification.warranty.isActive) {
            const activeAmc = await AMC.findOne({
                customerId,
                status: 'Active',
                companyId,
                startDate: { $lte: now },
                endDate: { $gte: now }
            }).lean();

            if (activeAmc) {
                const remainingVisits = activeAmc.visitsAllowed - activeAmc.visitsUsed;
                if (remainingVisits > 0) {
                    verification.amc.isActive = true;
                    verification.amc.contractNo = activeAmc.contractNo;
                    verification.amc.remainingVisits = remainingVisits;
                    verification.recommendedBillingType = 'Under AMC';
                } else {
                    await AMC.findByIdAndUpdate(activeAmc._id, { status: 'Expired' });
                }
            }
        }

        res.json(verification);
    } catch (error) {
        console.error('Verify entitlements error:', error);
        res.status(500).json({ message: error.message || 'Error verifying entitlements' });
    }
};

// Asset CRUD
exports.createAsset = async (req, res) => {
    try {
        const { serialNumber } = req.body;
        if (serialNumber && String(serialNumber).trim()) {
            const cleanSN = String(serialNumber).trim();
            const existingAssets = await Asset.find({
                serialNumber: buildExactRegex(cleanSN)
            }).setOptions({ bypassTenant: true });

            const matchedActiveAsset = existingAssets.find(a => a.status !== 'RETURN' && a.status !== 'RETURNED');
            if (matchedActiveAsset) {
                return res.status(400).json({ message: `Duplicate entry: Serial Number (${cleanSN}) already exists in the system. Serial Numbers must be unique.` });
            }
        }
        if (!(await canSeeProduct(req, req.body.productId))) {
            return res.status(403).json({ message: MGR_ACCESS_DENIED });
        }
        const branchId = req.body.branchId || await resolveEntitlementBranch(req.body.customerId, req);
        const doc = await Asset.create({ ...stripMgrFields(req.body), branchId, companyId: req.user?.companyId });
        res.status(201).json(doc);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

const entryValidationError = (message) => Object.assign(new Error(message), { statusCode: 400 });

// Product of an Invoice Bulk Upload entry (Add Single Entry and Edit): found by code in this
// company, then in any company; else created. The code and name must name one Product Master
// record, as in Excel bulk upload: a known code with another name, or a new code with the name
// of an existing product, is refused instead of being saved under a product it does not name.
// `mgrAccess` (utils/mgrAccess.js) refuses a product outside the user's MGR access, and a new
// one: a limited user cannot add products to the Product Master.
const resolveEntryProduct = async (companyId, cleanProductCode, productName, mgrAccess = null) => {
    const product = await findOrCreateEntryProduct(companyId, cleanProductCode, productName, !mgrAccess);
    if (!(await accessAllowsProduct(mgrAccess, product))) {
        throw Object.assign(new Error(product
            ? `Product ${product.productCode} is outside your MGR access. Ask an administrator to give you access to its MGR, or use a product of your MGR.`
            : `Product Code "${cleanProductCode}" is not in the Product Master. Ask an administrator to add it with its MGR first: your MGR access does not allow new products.`
        ), { statusCode: 403 });
    }
    return product;
};

const findOrCreateEntryProduct = async (companyId, cleanProductCode, productName, canCreate) => {
    const cleanName = String(productName || '').trim();
    let product = await Product.findOne({
        companyId,
        productCode: buildExactRegex(cleanProductCode)
    });

    if (product && cleanName && normalizeProductKey(cleanName) !== normalizeProductKey(product.productName)) {
        throw entryValidationError(`Product Code "${product.productCode}" is "${product.productName}" in Product Master, not "${cleanName}". Use the Product Master name, or correct the Product Code.`);
    }
    if (!product && cleanName) {
        const namedProduct = await findDuplicate('productName', cleanName, { companyId });
        if (namedProduct) {
            throw entryValidationError(`"${cleanName}" belongs to Product Code "${namedProduct.productCode}" in Product Master. Use code ${namedProduct.productCode}, or give the new product a different name.`);
        }
    }

    if (!product && cleanProductCode) {
        product = await Product.findOne({ productCode: buildExactRegex(cleanProductCode) })
            .setOptions({ bypassTenant: true });
    }
    if (!product && productName) {
        product = await Product.findOne({ productName: buildExactRegex(productName) })
            .setOptions({ bypassTenant: true });
    }

    if (!product) {
        // Names are unique: reuse a product whose name differs only in case / spacing.
        const sameName = await findDuplicate('productName', productName || cleanProductCode, { companyId });
        if (sameName) product = await Product.findById(sameName._id);
    }

    if (!product && canCreate) {
        try {
            product = await Product.create({
                companyId,
                productCode: cleanProductCode,
                productName: productName || cleanProductCode,
                hsnCode: 'N/A',
                gstPercentage: 18,
                basePrice: 0,
                mrp: 0,
                uom: 'Nos',
                status: 'Active'
            });
        } catch (createErr) {
            product = await Product.findOne({ productCode: buildExactRegex(cleanProductCode) })
                .setOptions({ bypassTenant: true });
            if (!product) {
                throw createErr;
            }
        }
    }
    return product;
};

// The existing Customer Master record whose code (else name) is `searchTarget`, or null.
const findEntryCustomer = async (companyId, searchTarget) => {
    const customer = await Customer.findOne({
        companyId,
        $or: [
            { externalCode: buildExactRegex(searchTarget) },
            { customerName: buildExactRegex(searchTarget) },
            { companyName: buildExactRegex(searchTarget) }
        ]
    });
    if (customer) return customer;
    // Customer codes are unique in the whole company: a customer of another branch
    // with this code is the same customer (creating it again would be refused).
    return Customer.findOne({ companyId, externalCode: searchTarget })
        .collation(Customer.CUSTOMER_CODE_COLLATION)
        .setOptions({ bypassBranch: true });
};

// Postal Code is strictly derived from Customer Master with 6-digit validation
const entryPostalCode = (customer) => {
    const rawPin = customer.billingAddress?.pincode || customer.pincode || '';
    const cleanPin = String(rawPin).trim().replace(/\D/g, '');
    return cleanPin.length === 6 ? cleanPin : String(rawPin).trim();
};

// Customer of an Invoice Bulk Upload entry (Add Single Entry and Edit), from the Customer
// Master by Customer Code, else Customer Name; created when missing. Returns the customer
// and the code, postal code and mobile the entry stores.
const resolveEntryCustomer = async (req, { companyId, customerCode, customerInput, mobile = '' }) => {
    let customer = null;
    let cleanMobile = mobile;
    let finalCustomerCode = String(customerCode || '').trim();
    let finalCustomerPostalCode = '';
    const searchTarget = finalCustomerCode || (customerInput ? String(customerInput).trim() : '');

    if (searchTarget) {
        customer = await findEntryCustomer(companyId, searchTarget);

        // An entry for an employee (by code or name) goes to that employee's customer, never a new one.
        if (!customer) {
            const { customerForEmployeeMatch } = require('../services/employeeCustomerService');
            customer = await customerForEmployeeMatch({ companyId, code: finalCustomerCode, name: customerInput || (finalCustomerCode ? '' : searchTarget) });
        }

        if (!customer) {
            customer = await Customer.create({
                companyId,
                externalCode: searchTarget,
                customerName: customerInput || searchTarget,
                companyName: customerInput || searchTarget,
                mobile: cleanMobile,
                createdBy: req.user?.id || null
            });
        } else if (cleanMobile && !customer.mobile) {
            customer.mobile = cleanMobile;
            await customer.save();
        }

        if (customer) {
            if (!cleanMobile && customer.mobile) cleanMobile = String(customer.mobile).trim();
            if (!customer.externalCode && finalCustomerCode) {
                customer.externalCode = finalCustomerCode;
                await customer.save();
            }
            finalCustomerCode = customer.externalCode || searchTarget;
            finalCustomerPostalCode = entryPostalCode(customer);
        }
    }
    return { customer, finalCustomerCode, finalCustomerPostalCode, cleanMobile };
};

// Add Single Entry fills the Customer Name from the typed Customer Code, using the same match
// as the save, so the name shown is the customer the entry will be saved under.
exports.lookupEntryCustomer = async (req, res) => {
    try {
        const code = String(req.query.code || '').trim();
        const customer = code ? await findEntryCustomer(req.user?.companyId, code) : null;
        if (!customer) return res.json({ customer: null });
        return res.json({
            customer: {
                _id: customer._id,
                customerCode: customer.externalCode || code,
                customerName: customer.companyName || customer.customerName || '',
                postalCode: entryPostalCode(customer),
                city: String(customer.billingAddress?.city || '').trim()
            }
        });
    } catch (error) {
        console.error('Customer lookup error:', error);
        return res.status(500).json({ message: 'Failed to look up the customer' });
    }
};

// Single Entry Creation (Requirement #15, #3, #4, #8, #17)
exports.createSingleAsset = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const {
            serialNumber,
            productCode,
            productName,
            status = 'IN_STOCK',
            customerCode = '',
            customer: customerInput,
            customerMobile = '',
            customerPhone = '',
            mobileNumber = '',
            invoiceNumber = '',
            saleDate,
            location = '',
            indicatorField = '',
            divisionId,
            segmentId
        } = req.body;

        if (!serialNumber || !String(serialNumber).trim()) {
            return res.status(400).json({ message: 'Serial Number is required' });
        }
        if (!productCode || !String(productCode).trim()) {
            return res.status(400).json({ message: 'Product Code is required' });
        }
        // Mobile is optional (the single entry form has no mobile field); a blank value is
        // filled from the Customer Master below when the customer has one.
        const rawMobile = customerMobile || customerPhone || mobileNumber || '';
        let cleanMobile = String(rawMobile).trim();

        // Division and Segment are mandatory on a single entry; the segment must belong to
        // the division.
        let divisionSegment;
        try {
            const lookup = await loadDivisionSegmentLookup(companyId);
            divisionSegment = resolveDivisionSegment(lookup, { divisionId, segmentId }, { required: true });
        } catch (err) {
            return res.status(err.statusCode || 400).json({ message: err.message });
        }
        const divisionSegmentFields = {
            divisionId: divisionSegment.division._id,
            segmentId: divisionSegment.segment._id
        };

        const cleanSN = String(serialNumber).trim();
        const cleanProductCode = String(productCode).trim();
        const cleanIndicator = String(indicatorField || '').trim().slice(0, 20);

        const mgrAccess = await getMgrAccess(req);
        const product = await resolveEntryProduct(companyId, cleanProductCode, productName, mgrAccess);
        // MGR 1-5 are not stored on the asset: every read derives them from the Product Master.

        const resolvedCustomer = await resolveEntryCustomer(req, { companyId, customerCode, customerInput, mobile: cleanMobile });
        const { customer, finalCustomerCode, finalCustomerPostalCode } = resolvedCustomer;
        cleanMobile = resolvedCustomer.cleanMobile;

        // Unique Identifier Check: Serial Number (System-wide uniqueness)
        let existingAssets = await Asset.find({
            companyId,
            serialNumber: buildExactRegex(cleanSN)
        }).populate('productId');

        if (!existingAssets || existingAssets.length === 0) {
            existingAssets = await Asset.find({
                serialNumber: buildExactRegex(cleanSN)
            }).setOptions({ bypassTenant: true }).populate('productId');
        }

        // 1. Search for active asset match (any active asset with this serial number)
        let matchedActiveAsset = existingAssets.find(a => a.status !== 'RETURN' && a.status !== 'RETURNED');

        if (matchedActiveAsset) {
            return res.status(400).json({
                message: `Duplicate entry: Serial Number (${cleanSN}) already exists in the system. Duplicate Serial Numbers are not allowed.`
            });
        }

        // 2. Search for returned asset match (to re-activate)
        const matchedReturnedAsset = existingAssets.find(a => a.status === 'RETURN' || a.status === 'RETURNED');

        // A returned serial of a product outside the user's MGR access stays with that MGR.
        if (matchedReturnedAsset && !(await accessAllowsProduct(mgrAccess, matchedReturnedAsset.productId))) {
            return res.status(403).json({
                message: `Serial Number (${cleanSN}) is a returned serial of a product outside your MGR access. Ask an administrator to re-sell it.`
            });
        }

        if (matchedReturnedAsset) {
            const updatePayload = {
                productId: product._id,
                status: status === 'RETURN' ? 'SOLD' : status,
                customerId: customer ? customer._id : null,
                customerCode: finalCustomerCode,
                customerNameStr: customer ? (customer.companyName || customer.customerName) : (customerInput || ''),
                customerPostalCode: finalCustomerPostalCode,
                customerMobile: cleanMobile,
                invoiceNumber,
                saleDate: saleDate ? new Date(saleDate) : (status === 'SOLD' ? new Date() : null),
                location,
                indicatorField: cleanIndicator,
                ...divisionSegmentFields,
                returnReason: '',
                returnedAt: null,
                // A re-sold serial moves to the new customer's branch (else the active branch).
                branchId: customer?.branchId || matchedReturnedAsset.branchId || req.user?.activeBranchId || null
            };

            await Asset.findByIdAndUpdate(matchedReturnedAsset._id, updatePayload);

            await AssetHistory.create({
                companyId,
                branchId: updatePayload.branchId,
                assetId: matchedReturnedAsset._id,
                serialNumber: cleanSN,
                productCode: product.productCode,
                productName: product.productName,
                productId: product._id,
                customerId: customer ? customer._id : null,
                customerCode: finalCustomerCode,
                customerName: customer ? (customer.companyName || customer.customerName) : (customerInput || ''),
                customerPostalCode: finalCustomerPostalCode,
                customerMobile: cleanMobile,
                invoiceNumber,
                saleDate: saleDate ? new Date(saleDate) : (status === 'SOLD' ? new Date() : null),
                location,
                indicatorField: cleanIndicator,
                transactionType: 'SINGLE_ENTRY_RESELL',
                status: status === 'RETURN' ? 'SOLD' : status,
                createdBy: req.user?.id || null
            });

            const updatedDoc = applyProductMgrs(
                await Asset.findById(matchedReturnedAsset._id).populate('customerId').populate(productMgrPopulate()).populate(DIVISION_POPULATE).populate(SEGMENT_POPULATE).lean()
            );
            return res.status(200).json({
                message: 'Serial asset entry updated successfully (Re-use of returned serial)',
                data: updatedDoc
            });
        }

        // Case 1 / Case 3: Create new asset entry
        const newAsset = await Asset.create({
            companyId,
            // An asset belongs to its customer's branch, else to the branch being worked in.
            branchId: customer?.branchId || req.user?.activeBranchId || null,
            productId: product._id,
            productCode: product.productCode || cleanProductCode || '',
            productName: product.productName || productName || cleanProductCode || '',
            serialNumber: cleanSN,
            status,
            customerId: customer ? customer._id : null,
            customerCode: finalCustomerCode,
            customerNameStr: customer ? (customer.companyName || customer.customerName) : (customerInput || ''),
            customerPostalCode: finalCustomerPostalCode,
            customerMobile: cleanMobile,
            invoiceNumber,
            saleDate: saleDate ? new Date(saleDate) : (status === 'SOLD' ? new Date() : null),
            location,
            indicatorField: cleanIndicator,
            ...divisionSegmentFields,
            createdBy: req.user?.id || null
        });

        await AssetHistory.create({
            companyId,
            branchId: newAsset.branchId || null,
            assetId: newAsset._id,
            serialNumber: cleanSN,
            productCode: product.productCode,
            productName: product.productName,
            productId: product._id,
            customerId: customer ? customer._id : null,
            customerCode: finalCustomerCode,
            customerName: customer ? (customer.companyName || customer.customerName) : (customerInput || ''),
            customerPostalCode: finalCustomerPostalCode,
            customerMobile: cleanMobile,
            invoiceNumber,
            saleDate: saleDate ? new Date(saleDate) : (status === 'SOLD' ? new Date() : null),
            location,
            indicatorField: cleanIndicator,
            transactionType: 'SINGLE_ENTRY',
            status,
            createdBy: req.user?.id || null
        });

        const createdDoc = applyProductMgrs(
            await Asset.findById(newAsset._id).populate('customerId').populate(productMgrPopulate()).populate(DIVISION_POPULATE).populate(SEGMENT_POPULATE).lean()
        );
        res.status(201).json({ message: 'Single entry added successfully', data: createdDoc });
    } catch (error) {
        if (!error.statusCode) console.error('createSingleAsset error:', error);
        res.status(error.statusCode || 500).json({ message: error.message || 'Error creating single entry' });
    }
};

const RETURNED_STATUSES = ['RETURN', 'RETURNED'];
const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Edit a saved Invoice Bulk Upload entry (PUT /assets/:id, Edit permission). Same rules as Add
// Single Entry, and changes that have a flow of their own are refused here:
//  - the Serial Number is the entry's identity (history and transfers follow it) and stays;
//  - returning goes through Sales Return, re-selling a returned serial through Add Single Entry;
//  - a transferred serial changes owner (customer, status) through Serial No Transfer.
// Product and customer are looked up again only when their fields were changed, so saving an
// entry without touching them keeps exactly what it had. `saleDate` left out keeps the date.
exports.updateAsset = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid entry' });
        }

        const asset = await Asset.findOne({ _id: id, companyId })
            .setOptions(VIEW_BRANCH_OPTIONS)
            .populate({ path: 'productId', select: 'productCode productName', options: { bypassTenant: true } })
            .populate({ path: 'customerId', options: { bypassTenant: true } });
        if (!asset) {
            return res.status(404).json({ message: 'Invoice Bulk Upload entry not found' });
        }
        const mgrAccess = await getMgrAccess(req);
        if (!(await entryInMyBranches(req, asset)) || !(await accessAllowsProduct(mgrAccess, asset.productId))) {
            return res.status(404).json({ message: 'Invoice Bulk Upload entry not found' });
        }

        const {
            serialNumber,
            productCode,
            productName,
            status = asset.status,
            customerCode = '',
            customer: customerInput = '',
            invoiceNumber = '',
            saleDate,
            location = '',
            indicatorField = '',
            divisionId,
            segmentId
        } = req.body;

        if (serialNumber !== undefined && !sameText(serialNumber, asset.serialNumber)) {
            return res.status(400).json({ message: 'Serial Number cannot be changed. Add a new entry for a different serial number.' });
        }
        if (!productCode || !String(productCode).trim()) {
            return res.status(400).json({ message: 'Product Code is required' });
        }
        if (!Asset.schema.path('status').enumValues.includes(status)) {
            return res.status(400).json({ message: `Invalid status: ${status}` });
        }
        const statusChanged = status !== asset.status;
        if (statusChanged && RETURNED_STATUSES.includes(asset.status)) {
            return res.status(400).json({ message: 'A returned serial number is re-sold with Add Single Entry, not by editing its status.' });
        }
        if (statusChanged && RETURNED_STATUSES.includes(status)) {
            return res.status(400).json({ message: 'Use Sales Return to return a sold serial number.' });
        }

        let finalSaleDate = asset.saleDate || null;
        if (saleDate !== undefined) {
            finalSaleDate = saleDate ? new Date(saleDate) : null;
            if (finalSaleDate && Number.isNaN(finalSaleDate.getTime())) {
                return res.status(400).json({ message: 'Sale Date is not a valid date' });
            }
        }
        // Same as a new entry: a serial marked sold without any date was sold now.
        if (statusChanged && status === 'SOLD' && !finalSaleDate && !asset.invoiceDate) {
            finalSaleDate = new Date();
        }

        let divisionSegment;
        try {
            const lookup = await loadDivisionSegmentLookup(companyId);
            divisionSegment = resolveDivisionSegment(lookup, { divisionId, segmentId }, { required: true });
        } catch (err) {
            return res.status(err.statusCode || 400).json({ message: err.message });
        }

        const currentCustomer = asset.customerId && typeof asset.customerId === 'object' ? asset.customerId : null;
        const customerChanged = !sameText(customerCode, asset.customerCode || currentCustomer?.externalCode)
            || !sameText(customerInput, currentCustomer?.companyName || currentCustomer?.customerName || asset.customerNameStr);

        if (customerChanged || statusChanged) {
            const transferred = await SerialTransfer.exists({ companyId, assetId: asset._id, isActive: true })
                .setOptions({ bypassTenant: true });
            if (transferred) {
                return res.status(400).json({
                    message: 'This serial number has been transferred. Change its owner with Serial No Transfer; its customer and status cannot be edited here.'
                });
            }
        }

        const cleanProductCode = String(productCode).trim();
        const currentProductCode = asset.productId?.productCode || asset.productCode;
        if (!sameText(cleanProductCode, currentProductCode)) {
            const product = await resolveEntryProduct(companyId, cleanProductCode, productName, mgrAccess);
            asset.set({
                productId: product._id,
                productCode: product.productCode || cleanProductCode,
                productName: product.productName || productName || cleanProductCode
            });
        }

        if (customerChanged) {
            const { customer, finalCustomerCode, finalCustomerPostalCode, cleanMobile } =
                await resolveEntryCustomer(req, { companyId, customerCode, customerInput });
            asset.set({
                customerId: customer ? customer._id : null,
                customerCode: finalCustomerCode,
                customerNameStr: customer ? (customer.companyName || customer.customerName) : String(customerInput || '').trim(),
                customerPostalCode: finalCustomerPostalCode,
                customerMobile: cleanMobile
            });
        }

        asset.set({
            status,
            invoiceNumber: String(invoiceNumber || '').trim(),
            saleDate: finalSaleDate,
            location: String(location || '').trim(),
            indicatorField: String(indicatorField || '').trim().slice(0, 20),
            divisionId: divisionSegment.division._id,
            segmentId: divisionSegment.segment._id
        });
        await asset.save();

        const updatedDoc = applyCustomerPostalCode(applyProductMgrs(
            await Asset.findById(asset._id).setOptions(VIEW_BRANCH_OPTIONS)
                .populate({ path: 'customerId', options: { bypassTenant: true } })
                .populate(productMgrPopulate()).populate(DIVISION_POPULATE).populate(SEGMENT_POPULATE)
                .lean()
        ));

        // Shown as "Entry edited" in the serial's Activity Log.
        await AssetHistory.create({
            companyId,
            branchId: asset.branchId || null,
            assetId: asset._id,
            serialNumber: asset.serialNumber,
            productId: updatedDoc.productId?._id || null,
            productCode: updatedDoc.productId?.productCode || updatedDoc.productCode || '',
            productName: updatedDoc.productId?.productName || updatedDoc.productName || '',
            customerId: updatedDoc.customerId?._id || null,
            customerCode: updatedDoc.customerCode || '',
            customerName: updatedDoc.customerId?.companyName || updatedDoc.customerId?.customerName || updatedDoc.customerNameStr || '',
            customerPostalCode: updatedDoc.customerPostalCode || '',
            customerMobile: updatedDoc.customerMobile || '',
            invoiceNumber: updatedDoc.invoiceNumber || '',
            saleDate: updatedDoc.saleDate || null,
            location: updatedDoc.location || '',
            indicatorField: updatedDoc.indicatorField || '',
            transactionType: 'UPDATE',
            status: updatedDoc.status,
            createdBy: req.user?.id || null
        });

        res.json({ message: 'Entry updated successfully', data: updatedDoc });
    } catch (error) {
        if (!error.statusCode) console.error('updateAsset error:', error);
        res.status(error.statusCode || 500).json({ message: error.message || 'Error updating entry' });
    }
};

// Invoice Bulk Upload entries cannot be deleted or partially updated (they are changed with Edit,
// PUT /assets/:id). The PATCH/DELETE routes answer with this so a direct API call gets a clear
// refusal instead of a 404.
exports.rejectEntryChange = (req, res) => res.status(405).json({
    message: 'Invoice Bulk Upload entries cannot be deleted. Use Edit to change an entry.'
});

// Process Sales Return (Requirement #6, #7, #8)
exports.returnAsset = async (req, res) => {
    try {
        const { id } = req.params;
        const { returnReason } = req.body;
        const companyId = req.user?.companyId;

        if (!returnReason || !String(returnReason).trim()) {
            return res.status(400).json({ message: 'Return reason is required' });
        }

        // The customer may belong to another branch; load it by id like the other asset reads do.
        const asset = await Asset.findOne({ _id: id, companyId })
            .setOptions(VIEW_BRANCH_OPTIONS)
            .populate('productId')
            .populate({ path: 'customerId', options: { bypassTenant: true } });
        if (!(await entryInMyBranches(req, asset)) || !(await canSeeProduct(req, asset.productId))) {
            return res.status(404).json({ message: 'Asset entry not found' });
        }

        const now = new Date();
        const cleanReason = String(returnReason).trim();

        // Update active asset status to RETURN
        asset.status = 'RETURN';
        asset.returnReason = cleanReason;
        asset.returnedAt = now;
        await asset.save();

        // Create transaction history record for RETURN
        await AssetHistory.create({
            companyId,
            branchId: asset.branchId || null,
            assetId: asset._id,
            serialNumber: asset.serialNumber,
            productCode: asset.productId?.productCode || '',
            productName: asset.productId?.productName || '',
            productId: asset.productId?._id,
            customerId: asset.customerId?._id,
            customerName: asset.customerId?.companyName || asset.customerId?.customerName || asset.customerNameStr || '',
            customerPostalCode: customerPostalCodeOf(asset),
            invoiceNumber: asset.invoiceNumber || '',
            saleDate: asset.saleDate || asset.invoiceDate || null,
            returnDate: now,
            returnReason: cleanReason,
            location: asset.location || '',
            indicatorField: asset.indicatorField || '',
            transactionType: 'RETURN',
            status: 'RETURN',
            createdBy: req.user?.id || null
        });

        res.json({ message: 'Sales return processed successfully', data: asset });
    } catch (error) {
        console.error('returnAsset error:', error);
        res.status(500).json({ message: error.message || 'Error processing sales return' });
    }
};

const UPLOAD_HISTORY_TYPES = { IMPORT: 'Excel upload', IMPORT_RESELL: 'Excel upload (resold)', SINGLE_ENTRY: 'Single entry', SINGLE_ENTRY_RESELL: 'Single entry (resold)' };

/**
 * Upload History (administrators): who added Invoice Bulk Upload data, when and to which branch,
 * in every branch of the company. `uploads` are the Excel uploads kept by the import screen (one row
 * per run; import jobs are kept 30 days) with file name and counts; `daily` counts the serial entries
 * added per day, branch, person and way (Excel upload or single entry) over the last `days` (90).
 * Reads only.
 */
exports.getUploadHistory = async (req, res) => {
    try {
        const ImportJob = require('../models/ImportJob');
        const User = require('../models/User');
        const Branch = require('../models/Branch');
        const companyId = new mongoose.Types.ObjectId(String(req.user.companyId));
        const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 90));
        const since = new Date(Date.now() - days * 86400000);

        const [jobs, daily, branches] = await Promise.all([
            ImportJob.find({ companyId, module: 'assets', 'runs.0': { $exists: true }, createdAt: { $gte: since } })
                .select('file runs createdBy branchId createdAt')
                .sort({ createdAt: -1 })
                .limit(300)
                .lean(),
            AssetHistory.aggregate([
                { $match: { companyId, createdAt: { $gte: since }, transactionType: { $in: Object.keys(UPLOAD_HISTORY_TYPES) } } },
                {
                    $group: {
                        _id: {
                            day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Kolkata' } },
                            branchId: '$branchId',
                            userId: '$createdBy',
                            type: '$transactionType'
                        },
                        entries: { $sum: 1 },
                        first: { $min: '$createdAt' },
                        last: { $max: '$createdAt' }
                    }
                },
                { $sort: { last: -1 } },
                { $limit: 1000 }
            ]).option({ bypassBranch: true }),
            Branch.find({ companyId }).select('name code').lean()
        ]);

        const userIds = [
            ...jobs.flatMap((job) => [job.createdBy?.userId, ...(job.runs || []).map((run) => run.userId)]),
            ...daily.map((row) => row._id.userId)
        ].filter(Boolean).map(String);
        const users = await User.find({ _id: { $in: [...new Set(userIds)] } }).select('name email').setOptions({ bypassTenant: true }).lean();
        const userName = new Map(users.map((user) => [String(user._id), user.name || user.email || '']));
        const branchName = new Map(branches.map((branch) => [String(branch._id), branch.code || branch.name]));

        const uploads = jobs.flatMap((job) => (job.runs || []).map((run) => ({
            at: run.startedAt,
            finishedAt: run.finishedAt,
            by: userName.get(String(run.userId || job.createdBy?.userId)) || job.createdBy?.name || '',
            branch: branchName.get(String(job.branchId)) || '',
            file: job.file?.name || '',
            created: run.created || 0,
            updated: run.updated || 0,
            failed: run.failed || 0
        }))).sort((a, b) => new Date(b.at) - new Date(a.at));

        res.json({
            days,
            jobRetentionDays: ImportJob.JOB_RETENTION_DAYS,
            uploads,
            daily: daily.map((row) => ({
                day: row._id.day,
                branch: branchName.get(String(row._id.branchId)) || '',
                by: userName.get(String(row._id.userId)) || '',
                how: UPLOAD_HISTORY_TYPES[row._id.type] || row._id.type,
                entries: row.entries,
                first: row.first,
                last: row.last
            }))
        });
    } catch (error) {
        console.error('getUploadHistory error:', error);
        res.status(500).json({ message: error.message || 'Could not load the upload history' });
    }
};

// Return History List (Requirement #9)
exports.getReturnHistory = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const accessFilter = await mgrAccessCondition(req);
        const viewBranches = await requestedViewBranches(req);
        const historyDocs = await AssetHistory.find({
            companyId,
            ...(viewBranches ? viewBranchCondition(viewBranches) : {}),
            ...(accessFilter || {}),
            $or: [
                { transactionType: 'RETURN' },
                { status: 'RETURN' },
                { status: 'RETURNED' }
            ]
        })
        .populate({ path: 'customerId', select: 'customerName companyName externalCode pincode mobile', options: { bypassTenant: true } })
        .populate(productMgrPopulate())
        .sort({ returnDate: -1, createdAt: -1 })
        .setOptions(viewBranches ? VIEW_BRANCH_OPTIONS : {})
        .allowDiskUse(true)
        .lean();

        res.json(applyProductMgrsToAll(historyDocs).map(withBranchNames(viewBranches)));
    } catch (error) {
        if (error instanceof ExportRequestError) return res.status(error.status).json(error.body);
        console.error('getReturnHistory error:', error);
        res.status(500).json({ message: error.message || 'Error fetching return history' });
    }
};

// List Assets with Customer Name search support (Requirement #10)
exports.getAssets = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        if (!companyId) return res.status(401).json({ message: 'Authentication required: no company context found.' });
        // ?branchIds shows several of the user's branches at once (the branch buttons); else the active branch.
        const viewBranches = await requestedViewBranches(req);
        const branchId = viewBranches ? viewBranchCondition(viewBranches).branchId : req.user?.activeBranchId;
        if (!branchId) return res.status(400).json({ message: 'Select an active branch before viewing invoice bulk upload data.' });
        const queryOptions = viewBranches ? VIEW_BRANCH_OPTIONS : {};

        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const isExport = req.query.export === 'true';
        const limit = isExport
            ? Math.min(50000, Math.max(1, Number.parseInt(req.query.limit, 10) || 50000))
            : Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 15));
        // A user limited to some MGR values sees only those serials, in the cards as well
        // (utils/mgrAccess.js). The screen gets the values to offer only them in its MGR filters.
        const mgrAccess = await getMgrAccess(req);
        const accessFilter = await accessCondition(mgrAccess);
        const scope = accessFilter ? { companyId, branchId, $and: [accessFilter] } : { companyId, branchId };
        const accessValues = await describeMgrAccess(mgrAccess);

        const filter = { ...scope };
        if (req.query.customerId) filter.customerId = req.query.customerId;
        if (req.query.productId) filter.productId = req.query.productId;
        if (req.query.status && req.query.status !== 'ALL') filter.status = req.query.status;

        const mgrFilters = ['mgr1', 'mgr2', 'mgr3', 'mgr4', 'mgr5']
            .filter((field) => req.query[field] && mongoose.Types.ObjectId.isValid(req.query[field]));
        if (mgrFilters.length) {
            const productIds = await Product.find({ companyId, $and: mgrFilters.map((field) => ({ [field]: req.query[field] })) }).distinct('_id');
            if (!productIds.length) return res.json({ data: [], pagination: { page, limit, total: 0, pages: 1 }, summary: { total: 0, inStock: 0, sold: 0, returned: 0 }, mgrAccess: accessValues });
            filter.productId = { $in: productIds };
        }

        if (req.query.q && String(req.query.q).trim()) {
            filter.$or = await assetSearchConditions(companyId, req.query.q);
        }

        const [docs, total, allAssets, inStock, sold, returned] = await Promise.all([
            Asset.find(filter).setOptions(queryOptions).select('-serialNumberKey')
                .populate({ path: 'customerId', select: 'customerName companyName externalCode billingAddress pincode mobile', options: { bypassTenant: true } })
                .populate(productMgrPopulate()).populate(DIVISION_POPULATE).populate(SEGMENT_POPULATE)
                .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)
                .allowDiskUse(true).maxTimeMS(12000).lean(),
            Asset.countDocuments(filter).setOptions(queryOptions),
            Asset.countDocuments(scope).setOptions(queryOptions),
            Asset.countDocuments({ ...scope, status: 'IN_STOCK' }).setOptions(queryOptions),
            Asset.countDocuments({ ...scope, status: 'SOLD' }).setOptions(queryOptions),
            Asset.countDocuments({ ...scope, status: { $in: ['RETURN', 'RETURNED'] } }).setOptions(queryOptions)
        ]);

        res.json({
            data: applyProductMgrsToAll(docs).map(applyCustomerPostalCode).map(withBranchNames(viewBranches)),
            pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
            summary: { total: allAssets, inStock, sold, returned },
            mgrAccess: accessValues
        });
    } catch (error) {
        if (error instanceof ExportRequestError) return res.status(error.status).json(error.body);
        console.error('getAssets error:', error);
        res.status(500).json({ message: error.message || 'Error fetching assets' });
    }
};

// ── Excel export ──────────────────────────────────────────────────────────────

// The columns of the Invoice Bulk Upload Excel export, in the order the screen and the import use.
const ASSET_EXPORT_COLUMNS = [
    { header: 'Serial Number', key: 'serialNumber', width: 22 },
    { header: 'Product Name', key: 'productName', width: 35 },
    { header: 'Product Code', key: 'productCode', width: 18 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Customer Name', key: 'customer', width: 32 },
    { header: 'Customer Code', key: 'customerCode', width: 16 },
    { header: 'Division_Code', key: 'divisionCode', width: 16 },
    { header: 'Division_Desc', key: 'divisionDesc', width: 22 },
    { header: 'Segment_Code', key: 'segmentCode', width: 16 },
    { header: 'Segment_Desc', key: 'segmentDesc', width: 22 },
    { header: 'Customer Postal Code', key: 'customerPostalCode', width: 16 },
    { header: 'Invoice Ref', key: 'invoiceNumber', width: 20 },
    { header: 'Sale Date', key: 'saleDate', width: 15 },
    { header: 'Location', key: 'location', width: 18 },
    { header: 'Mgr 1', key: 'mgr1', width: 20 },
    { header: 'Mgr 2', key: 'mgr2', width: 20 },
    { header: 'Mgr 3', key: 'mgr3', width: 20 },
    { header: 'Mgr 4', key: 'mgr4', width: 20 },
    { header: 'Mgr 5', key: 'mgr5', width: 20 },
    { header: 'Indicator_Field', key: 'indicatorField', width: 18 },
    { header: 'Project Code', key: 'projectCode', width: 18 },
    { header: 'Project Name', key: 'projectName', width: 25 }
];

// First column of an export that names its branches: the branch each entry belongs to. The import
// does not read it (Location stays the branch field there), so the file can still be uploaded again.
const BRANCH_NAME_COLUMN = { header: 'Branch Name', key: 'branchName', width: 20 };

// Rows one export may hold. More is refused with a message rather than cut short. The screen's own
// export stopped at 50,000 before it moved here.
const ASSET_EXPORT_MAX_ROWS = Math.max(1, Number.parseInt(process.env.IBU_EXPORT_MAX_ROWS, 10) || 50000);
const ASSET_EXPORT_MAX_BRANCHES = 100;
const ASSET_EXPORT_SELECT = 'serialNumber productName productCode status customerCode customerNameStr customerPostalCode invoiceNumber saleDate invoiceDate location divisionId segmentId indicatorField projectCode projectName mgr1 mgr2 mgr3 mgr4 mgr5 productId customerId branchId';

class ExportRequestError extends Error {
    constructor(status, body) {
        super(body.message);
        this.status = status;
        this.body = body;
    }
}

/**
 * The branch ids an export asks for, or null when it names none (the active branch is exported, as
 * before). Accepts `branchIds` repeated, `branchIds[]`, or one comma-separated value; duplicates
 * (in any letter case) count once.
 */
const requestedExportBranchIds = (query = {}, purpose = 'export') => {
    const raw = query.branchIds !== undefined ? query.branchIds : query['branchIds[]'];
    if (raw === undefined) return null;
    const values = (Array.isArray(raw) ? raw : [raw])
        .flatMap((value) => String(value ?? '').split(','))
        .map((value) => value.trim())
        .filter(Boolean);
    if (!values.length) {
        throw new ExportRequestError(400, { code: 'NO_BRANCH', message: purpose === 'export' ? 'Select at least one branch to export.' : 'Select at least one branch.' });
    }
    const malformed = values.filter((value) => !/^[a-f\d]{24}$/i.test(value));
    if (malformed.length) {
        throw new ExportRequestError(400, { code: 'INVALID_BRANCH', message: `Not a branch id: ${malformed.slice(0, 5).join(', ')}.` });
    }
    const ids = [...new Set(values.map((value) => value.toLowerCase()))];
    if (ids.length > ASSET_EXPORT_MAX_BRANCHES) {
        throw new ExportRequestError(400, { code: 'TOO_MANY_BRANCHES', message: `Select at most ${ASSET_EXPORT_MAX_BRANCHES} branches.` });
    }
    return ids;
};

/**
 * Checks every requested branch against the branches this user may use (the same rule as the
 * branch switcher: utils/branchScope canUseBranch) and returns their documents in the order asked.
 * One branch outside the user's access refuses the whole export: nothing is left out silently.
 */
const authorizeExportBranches = async (req, companyId, ids, verb = 'exported') => {
    const Branch = require('../models/Branch');
    const { canUseBranch } = require('../utils/branchScope');
    const branches = await Branch.find({ _id: { $in: ids }, companyId })
        .select('name code')
        .setOptions({ bypassTenant: true })
        .lean();
    const byId = new Map(branches.map((branch) => [String(branch._id), branch]));
    const allowed = await Promise.all(ids.map((id) => canUseBranch(req.user, id, companyId)));
    const refused = ids.filter((id, index) => !allowed[index] || !byId.has(id));
    if (refused.length) {
        const names = refused.map((id) => byId.get(id)?.name || id);
        throw new ExportRequestError(403, {
            code: 'BRANCH_NOT_ALLOWED',
            message: `You do not have access to ${refused.length === 1 ? 'branch' : 'branches'} ${names.join(', ')}. Nothing was ${verb}.`,
            branchIds: refused
        });
    }
    return ids.map((id) => byId.get(id));
};

/**
 * The branches an Invoice Bulk Upload screen asks to show (?branchIds: the branch buttons, several
 * at a time), each one a branch this user may use, checked like an export; null when the request
 * names none, so the active branch applies as before. Queries using it pass VIEW_BRANCH_OPTIONS,
 * since tenantPlugin would otherwise keep only the active branch.
 */
const requestedViewBranches = async (req) => {
    const ids = requestedExportBranchIds(req.query, 'view');
    return ids ? authorizeExportBranches(req, req.user?.companyId, ids, 'shown') : null;
};
const VIEW_BRANCH_OPTIONS = { bypassBranch: true };
const viewBranchCondition = (branches) => ({ branchId: { $in: branches.map((branch) => branch._id) } });
// Each row's branch name, when several branches are shown.
const withBranchNames = (branches) => {
    if (!branches) return (row) => row;
    const names = new Map(branches.map((branch) => [String(branch._id), branch.name || branch.code || '']));
    return (row) => ({ ...row, branchName: names.get(String(row.branchId?._id || row.branchId)) || '' });
};

// An entry can be changed from any branch this user may use (the screen can show several branches
// at once); an entry of another branch is "not found". Entries without a branch stay reachable.
const entryInMyBranches = async (req, asset) => {
    if (!asset) return false;
    const branchId = asset.branchId?._id || asset.branchId;
    if (!branchId) return true;
    const { canUseBranch } = require('../utils/branchScope');
    return canUseBranch(req.user, String(branchId), req.user?.companyId);
};

// Invoice_Export_USGOAN_EPC_14-11-2026.xlsx; more than three branches: Invoice_Export_5_branches_14-11-2026.xlsx.
const exportFileName = (branches, now = new Date()) => {
    const ist = new Date(now.getTime() + 330 * 60000);
    const date = [ist.getUTCDate(), ist.getUTCMonth() + 1].map((part) => String(part).padStart(2, '0')).join('-') + `-${ist.getUTCFullYear()}`;
    const safe = (text) => String(text || '').trim().replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '') || 'Branch';
    const label = branches.length > 3 ? `${branches.length}_branches` : branches.map((branch) => safe(branch.name || branch.code)).join('_');
    return `Invoice_Export_${label}_${date}.xlsx`;
};

const resolveProductDescription = (product, fallbackDesc = '') => {
    const pDesc = String(product?.description || '').trim();
    if (pDesc) return pDesc;
    const pName = String(product?.productName || '').trim();
    const pCode = String(product?.productCode || '').trim();
    if (pName && (!pCode || pName.toLowerCase() !== pCode.toLowerCase())) {
        return pName;
    }
    const fallback = String(fallbackDesc || '').trim();
    if (fallback) return fallback;
    return pName || pCode || '';
};

const assetExportRow = (asset, branchNames) => {
    const prodName = resolveProductDescription(asset.productId, asset.productName);
    const prodCode = asset.productId?.productCode || asset.productCode || '';
    // Blank when the entry has no customer, so the file can be filled in and uploaded again
    // without creating a customer named after a placeholder.
    const custName = asset.customerId?.companyName || asset.customerId?.customerName || asset.customerNameStr || asset.customerName || (asset.customerId ? 'Customer' : '');
    const sDate = asset.saleDate || asset.invoiceDate;
    return {
        branchName: branchNames ? branchNames.get(String(asset.branchId)) || '' : undefined,
        serialNumber: asset.serialNumber || '',
        productName: prodName,
        productCode: prodCode,
        status: asset.status || 'IN_STOCK',
        customerCode: asset.customerCode || asset.customerId?.externalCode || '',
        customer: custName,
        customerPostalCode: customerPostalCodeOf(asset),
        invoiceNumber: asset.invoiceNumber || '',
        saleDate: sDate ? formatDate(sDate, '') : '',
        location: asset.location || '',
        divisionCode: asset.divisionId?.code || '',
        divisionDesc: asset.divisionId?.description || '',
        segmentCode: asset.segmentId?.code || '',
        segmentDesc: asset.segmentId?.description || '',
        mgr1: asset.mgr1 || '',
        mgr2: asset.mgr2 || '',
        mgr3: asset.mgr3 || '',
        mgr4: asset.mgr4 || '',
        mgr5: asset.mgr5 || '',
        indicatorField: asset.indicatorField || '',
        projectCode: asset.projectCode || '',
        projectName: asset.projectName || ''
    };
};

/**
 * GET /csm/assets/export - Invoice Bulk Upload entries as one Excel file.
 *
 * `branchIds` (repeated or comma-separated) exports those branches together, with a Branch Name
 * column first; every id must be a branch this user may use, else nothing is exported (403).
 * Without it the active branch is exported as before. The screen's filters apply to all of them:
 * q (search), status, mgr1..mgr5, customerId, productId; so does the user's MGR access. The file
 * is written row by row while the entries are read, so a large export does not sit in memory.
 */
exports.exportAssets = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        if (!companyId) return res.status(401).json({ message: 'Authentication required: no company context found.' });

        const requestedIds = requestedExportBranchIds(req.query);
        const branches = requestedIds ? await authorizeExportBranches(req, companyId, requestedIds) : null;

        const filter = { companyId };
        if (branches) {
            filter.branchId = { $in: branches.map((branch) => branch._id) };
        } else {
            const branchId = req.user?.activeBranchId || req.user?.branchId;
            if (branchId) filter.branchId = branchId;
        }
        const accessFilter = await mgrAccessCondition(req);
        if (accessFilter) filter.$and = [accessFilter];
        if (req.query.customerId) filter.customerId = req.query.customerId;
        if (req.query.productId) filter.productId = req.query.productId;
        if (req.query.status && req.query.status !== 'ALL') filter.status = req.query.status;

        const mgrFilters = ['mgr1', 'mgr2', 'mgr3', 'mgr4', 'mgr5']
            .filter((field) => req.query[field] && mongoose.Types.ObjectId.isValid(req.query[field]));
        if (mgrFilters.length) {
            const productIds = await Product.find({ companyId, $and: mgrFilters.map((field) => ({ [field]: req.query[field] })) }).distinct('_id');
            // No product has those MGR values: the file holds the headings only.
            filter.productId = { $in: productIds };
        }

        if (req.query.q && String(req.query.q).trim()) {
            filter.$or = await assetSearchConditions(companyId, req.query.q);
        }

        // The branches were checked above; the tenant filter would otherwise narrow them to the
        // active branch.
        const queryOptions = branches ? { bypassBranch: true } : {};
        const total = await Asset.countDocuments(filter).setOptions(queryOptions);
        if (total > ASSET_EXPORT_MAX_ROWS) {
            return res.status(413).json({
                code: 'EXPORT_TOO_LARGE',
                message: `${total.toLocaleString('en-IN')} entries match. One export can hold up to ${ASSET_EXPORT_MAX_ROWS.toLocaleString('en-IN')}: select fewer branches or narrow the filters.`,
                total
            });
        }

        const branchNames = branches ? new Map(branches.map((branch) => [String(branch._id), branch.name || branch.code || ''])) : null;
        const filename = branches ? exportFileName(branches) : `Invoice_Bulk_Upload_${new Date().toISOString().slice(0, 10)}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('x-total-count', String(total));
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, x-total-count');

        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
        const sheet = workbook.addWorksheet('Invoice Bulk Upload', { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = branches ? [BRANCH_NAME_COLUMN, ...ASSET_EXPORT_COLUMNS] : ASSET_EXPORT_COLUMNS;
        sheet.getRow(1).font = { bold: true };
        sheet.getRow(1).commit();

        const cursor = Asset.find(filter)
            .setOptions(queryOptions)
            .select(ASSET_EXPORT_SELECT)
            .populate({ path: 'customerId', select: 'customerName companyName externalCode billingAddress pincode mobile', options: { bypassTenant: true } })
            .populate(productMgrPopulate())
            .populate(DIVISION_POPULATE)
            .populate(SEGMENT_POPULATE)
            .sort({ createdAt: -1, _id: -1 })
            .allowDiskUse(true)
            .lean()
            .cursor({ batchSize: 500 });

        // Each entry once, however the read is batched.
        const written = new Set();
        try {
            for await (const asset of cursor) {
                const id = String(asset._id);
                if (written.has(id)) continue;
                written.add(id);
                const row = assetExportRow(applyProductMgrs(asset), branchNames);
                if (!branchNames) delete row.branchName;
                sheet.addRow(row).commit();
            }
            sheet.commit();
            await workbook.commit();
        } catch (error) {
            // Part of the file is already sent: break the download instead of ending it, so a
            // failed read never reaches the user as a complete-looking file.
            console.error('exportAssets stream error:', error);
            res.destroy(error);
        }
    } catch (error) {
        if (error instanceof ExportRequestError) return res.status(error.status).json(error.body);
        console.error('exportAssets error:', error);
        if (res.headersSent) return res.destroy(error);
        res.status(500).json({ message: error.message || 'Error exporting assets' });
    }
};

exports.exportAssets.requestedExportBranchIds = requestedExportBranchIds;
exports.exportAssets.exportFileName = exportFileName;

/**
 * The branch a ticket is raised in for a serial found among the user's other branches (client,
 * 2026-12-10): the branch the serial is saved in, else its customer's branch by the rule of
 * utils/customerBranchSerials (an employee's home branch, then the Customer Master branch), the
 * first one the user works in. Null when there is none.
 */
const serialTicketBranch = async (user, asset) => {
    const EmployeeProfile = require('../models/EmployeeProfile');
    const Branch = require('../models/Branch');
    const customerId = asset.customerId?._id || asset.customerId;
    const customer = isValidObjectId(customerId)
        ? await Customer.findById(customerId).select('branchId employeeProfileId').setOptions(ANY_BRANCH).lean()
        : null;
    const employee = customer?.employeeProfileId
        ? await EmployeeProfile.findById(customer.employeeProfileId).select('branchId').setOptions(ANY_BRANCH).lean()
        : null;
    const companyId = user?.companyId ? String(user.companyId) : undefined;
    for (const id of [asset.branchId, employee?.branchId, customer?.branchId].filter(Boolean).map(String)) {
        if (await canUseBranch(user, id, companyId)) {
            return Branch.findOne({ _id: id, companyId: user.companyId }).select('name code').setOptions({ bypassTenant: true }).lean();
        }
    }
    return null;
};

exports.getAssetSummary = async (req, res) => {
    try {
        const { assetId, serialNumber } = req.query;
        const companyId = req.user?.companyId;

        const Ticket = require('../models/Ticket');
        const ServiceVisit = require('../models/ServiceVisit');
        // A serial outside the user's MGR access is "not found" (utils/mgrAccess.js).
        const access = (await mgrAccessCondition(req)) || {};

        // The serials of the selected branch and of its own customers (utils/customerBranchSerials):
        // a serial of another branch or company is "not found", and the ticket form continues with
        // manual entry. ?branchIds (details of a row of another branch the screen shows): those branches.
        const viewBranches = await requestedViewBranches(req);
        const scope = viewBranches
            ? { condition: viewBranchCondition(viewBranches), options: VIEW_BRANCH_OPTIONS }
            : await serialBranchScope();
        // The Asset records of `query` within `rule` (a scope from utils/customerBranchSerials).
        const loadAssets = (query, rule) => Asset.find(inScope(query, rule))
            .setOptions(rule.options)
            .populate({ path: 'customerId', select: 'customerName companyName externalCode gstin billingAddress mobile email', options: { bypassTenant: true } })
            .populate(productMgrPopulate('basePrice mrp catalogType'))
            .populate('invoiceId', 'voucherNumber date')
            .populate(DIVISION_POPULATE)
            .populate(SEGMENT_POPULATE)
            .lean();
        // Not among the selected branch's serials: a serial of another branch the user works in
        // (client, 2026-12-10: a serial they can see in Invoice Bulk Upload is found when raising a
        // ticket too, and the ticket is raised in the serial's branch, `ticketBranch` below).
        let otherBranch = false;
        const findAssets = async (query) => {
            const found = await loadAssets(query, scope);
            if (found.length || viewBranches) return found;
            const mine = await loadAssets(query, await myBranchesScope(req));
            otherBranch = mine.length > 0;
            return mine;
        };
        let asset = null;
        if (assetId && isValidObjectId(assetId)) {
            asset = (await findAssets({ _id: assetId, companyId, ...access }))[0] || null;
        } else if (serialNumber) {
            const cleanSN = String(serialNumber).trim();
            const escapedSN = cleanSN.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
            const assetQuery = { serialNumber: { $regex: new RegExp("^" + escapedSN + "$", "i") }, ...access };
            if (companyId) assetQuery.companyId = companyId;

            const matches = await findAssets(assetQuery);

            if (matches.length > 0) {
                const statusPriority = { 'SOLD': 1, 'ALLOCATED': 2, 'RETURNED': 3, 'RETURN': 3, 'IN_STOCK': 4, 'SCRAPPED': 5 };
                matches.sort((a, b) => {
                    const pA = statusPriority[a.status] || (a.customerId ? 1 : 4);
                    const pB = statusPriority[b.status] || (b.customerId ? 1 : 4);
                    if (pA !== pB) return pA - pB;
                    if (a.customerId && !b.customerId) return -1;
                    if (!a.customerId && b.customerId) return 1;
                    return 0;
                });
                asset = matches[0];

                // Ensure customerId object fallback if unpopulated
                if (!asset.customerId && (asset.customerNameStr || asset.customerCode || asset.customerMobile)) {
                    asset.customerId = {
                        _id: 'cust_' + asset._id,
                        companyName: asset.customerNameStr || asset.customerCode || 'Customer',
                        customerName: asset.customerNameStr || asset.customerCode || 'Customer',
                        externalCode: asset.customerCode || '',
                        mobile: asset.customerMobile || '',
                        billingAddress: { pincode: asset.customerPostalCode || '' }
                    };
                }

                // Ensure productId object fallback if unpopulated
                if (!asset.productId && (asset.productName || asset.productCode)) {
                    asset.productId = {
                        _id: 'prod_' + asset._id,
                        productName: asset.productName || asset.productCode || 'Product',
                        productCode: asset.productCode || ''
                    };
                }
            } else {
                // FALLBACK: Search AssetHistory (Transaction Data) if not found in Asset Master
                const historyQuery = { serialNumber: { $regex: new RegExp("^" + escapedSN + "$", "i") }, ...access };
                if (companyId) historyQuery.companyId = companyId;

                const historyDoc = await AssetHistory.findOne(historyQuery)
                .sort({ createdAt: -1 })
                .populate('customerId', 'customerName companyName externalCode gstin billingAddress mobile email')
                .populate(productMgrPopulate('basePrice mrp catalogType'))
                .lean();

                if (historyDoc) {
                    asset = {
                        _id: historyDoc.assetId || historyDoc._id,
                        serialNumber: historyDoc.serialNumber,
                        productId: historyDoc.productId || { _id: 'prod_' + historyDoc._id, productName: historyDoc.productName || 'Product', productCode: historyDoc.productCode || '' },
                        productName: historyDoc.productName || historyDoc.productId?.productName || '',
                        productCode: historyDoc.productCode || historyDoc.productId?.productCode || '',
                        customerId: historyDoc.customerId || {
                            _id: 'cust_' + historyDoc._id,
                            companyName: historyDoc.customerName || 'Customer',
                            customerName: historyDoc.customerName || 'Customer',
                            mobile: historyDoc.customerMobile || '',
                            billingAddress: { pincode: historyDoc.customerPostalCode || '' }
                        },
                        customerNameStr: historyDoc.customerName || '',
                        customerPostalCode: historyDoc.customerPostalCode || '',
                        invoiceNumber: historyDoc.invoiceNumber || '',
                        saleDate: historyDoc.saleDate || historyDoc.createdAt,
                        status: historyDoc.transactionType || 'HISTORICAL',
                        location: historyDoc.location || ''
                    };
                }
            }
        } else {
            return res.status(400).json({ message: 'assetId or serialNumber is required' });
        }

        if (!asset) {
            return res.status(404).json({ message: 'Asset not found' });
        }
        // A serial whose product link is broken: the Product Master product of its code, as the Serial No
        // Transfer list shows it, so the ticket form has the same product (client, 2026-12-29).
        if ((!asset.productId || !isValidObjectId(asset.productId._id || asset.productId)) && asset.productCode) {
            const byCode = await Product.findOne({ companyId, productCode: exactKeyRegex(asset.productCode) })
                .setOptions({ bypassTenant: true })
                .select(`productName productCode description basePrice mrp catalogType ${MGR_KEYS.join(' ')}`)
                .populate(MGR_KEYS.map((key) => ({ path: key, select: 'code description', options: { bypassTenant: true } })))
                .lean();
            if (byCode) asset.productId = byCode;
        }
        const ticketBranch = otherBranch ? await serialTicketBranch(req.user, asset) : null;
        // The serial's own records, wherever they are, for a serial of another branch.
        const related = otherBranch ? ANY_BRANCH : {};

        const now = new Date();
        
        const custIdVal = typeof asset.customerId === 'object' && asset.customerId !== null ? asset.customerId._id : asset.customerId;
        const prodIdVal = typeof asset.productId === 'object' && asset.productId !== null ? asset.productId._id : asset.productId;
        const assetIdVal = asset._id;

        const validCustId = isValidObjectId(custIdVal) ? custIdVal : null;
        const validProdId = isValidObjectId(prodIdVal) ? prodIdVal : null;
        const validAssetId = isValidObjectId(assetIdVal) ? assetIdVal : null;

        let warranty = null;
        if (validCustId && validProdId) {
            // The serial's own warranty, wherever it was registered (the serial may be of another branch).
            warranty = await Warranty.findOne({
                customerId: validCustId,
                productId: validProdId,
                serialNumber: asset.serialNumber,
                companyId
            }).setOptions(ANY_BRANCH).lean();
        }

        if (!warranty && asset.warrantyEnd) {
            warranty = {
                status: new Date(asset.warrantyEnd) > now ? 'Active' : 'Expired',
                expiryDate: asset.warrantyEnd,
                startDate: asset.warrantyStart
            };
        }

        let amc = null;
        if (validCustId) {
            amc = await AMC.findOne({
                customerId: validCustId,
                status: 'Active',
                companyId,
                startDate: { $lte: now },
                endDate: { $gte: now }
            }).setOptions(related).lean();
        }

        let openTicketsCount = 0;
        let closedTicketsCount = 0;
        let lastServiceDate = null;

        if (validAssetId) {
            openTicketsCount = await Ticket.countDocuments({
                assetId: validAssetId,
                status: { $in: ['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Escalated'] },
                companyId
            }).setOptions(related);

            closedTicketsCount = await Ticket.countDocuments({
                assetId: validAssetId,
                status: { $in: ['Resolved', 'Closed'] },
                companyId
            }).setOptions(related);

            const tickets = await Ticket.find({ assetId: validAssetId, companyId }).select('_id').setOptions(related).lean();
            const ticketIds = tickets.map(t => t._id);
            
            if (ticketIds.length > 0) {
                const lastVisit = await ServiceVisit.findOne({
                    ticketId: { $in: ticketIds },
                    status: 'Completed',
                    companyId
                })
                .setOptions(related)
                .sort({ scheduledDate: -1 })
                .select('scheduledDate')
                .lean();
                if (lastVisit) {
                    lastServiceDate = lastVisit.scheduledDate;
                }
            }
        }

        // Fetch transaction history
        const history = await AssetHistory.find({
            companyId,
            serialNumber: buildExactRegex(asset.serialNumber),
            ...access
        }).setOptions(related).sort({ createdAt: -1 }).lean();

        // MGR 1-5 always reflect the current Product Master assignment, and the
        // postal code the current Customer Master pincode.
        applyProductMgrs(asset);
        applyCustomerPostalCode(asset);

        res.json({
            asset,
            warranty,
            amc,
            lastServiceDate,
            history,
            ticketCounts: {
                open: openTicketsCount,
                closed: closedTicketsCount
            },
            // Set only for a serial of another of the user's branches: the branch its ticket is raised in.
            ticketBranch
        });
    } catch (error) {
        if (error instanceof ExportRequestError) return res.status(error.status).json(error.body);
        console.error('getAssetSummary error:', error);
        res.status(500).json({ message: error.message || 'Error fetching asset summary' });
    }
};

const LIFECYCLE_LABELS = {
    IMPORT: 'Imported (Excel)',
    IMPORT_RESELL: 'Re-sold (Excel import)',
    SINGLE_ENTRY: 'Added (Single Entry)',
    SINGLE_ENTRY_RESELL: 'Re-sold (Single Entry)',
    UPDATE: 'Entry edited',
    RETURN: 'Sales return',
    SALE: 'Sale'
};

const customerText = (name, code) => [name, code ? `(${code})` : ''].filter(Boolean).join(' ');

/**
 * Customer entries of the activity log, from the Serial No Transfer history (SerialTransfer):
 * "Customer Added" for the first customer, "Customer Transferred" / "Customer Assigned" for every
 * change after it and "Customer Returned" for a return. A serial with no history shows the
 * customer on its invoice row as the one added (sold, or allocated when the serial is not sold).
 */
const customerActivity = async (assetDocs, serialNumber) => {
    const SerialTransfer = require('../models/SerialTransfer');
    const records = assetDocs.length
        ? await SerialTransfer.find({ assetId: { $in: assetDocs.map((a) => a._id) } })
            .setOptions({ bypassBranch: true })
            .sort({ transferDate: 1, createdAt: 1 })
            .lean()
        : [];

    const entries = records.length ? records : assetDocs
        .filter((a) => a.customerId || a.customerNameStr)
        .map((a) => ({
            serialNumber: a.serialNumber,
            entryType: ['ALLOCATED', 'IN_STOCK'].includes(a.status || 'IN_STOCK') ? 'Allocated' : 'Sold',
            transferDate: a.saleDate || a.invoiceDate || a.createdAt,
            companyName: a.customerId?.companyName || a.customerId?.customerName || a.customerNameStr || '',
            customerCode: a.customerId?.externalCode || a.customerCode || '',
            invoiceNumber: a.invoiceNumber || '',
            isActive: true,
            createdByName: 'Invoice Bulk Upload'
        }));

    return entries.map((r, index) => {
        const before = entries[index - 1];
        const first = index === 0;
        const returned = r.entryType === 'Returned';
        const holder = customerText(r.companyName || r.customerName, r.customerCode);
        // A return moves the serial from the customer who returned it to no one.
        const newCustomer = returned ? 'None (returned)' : holder;
        const previousCustomer = returned ? holder : first ? '' : customerText(before.companyName || before.customerName, before.customerCode);
        const suffix = { 'Past Entry': ' (Past Entry)', Sold: first ? '' : ' (Invoice Sale)', Allocated: first ? '' : ' (Invoice Allocation)' }[r.entryType] || '';
        const action = returned ? 'Customer Returned'
            : `${first ? 'Customer Added' : r.entryType === 'Assigned' ? 'Customer Assigned' : 'Customer Transferred'}${suffix}`;
        return {
            date: r.transferDate,
            category: 'Customer',
            action,
            reference: r.invoiceNumber ? `Invoice ${r.invoiceNumber}` : '',
            customer: r.companyName || r.customerName || '',
            status: r.entryType === 'Transferred' ? 'Transferred' : r.entryType,
            flag: r.isActive ? 'Active' : 'Inactive',
            serialNumber: r.serialNumber || serialNumber,
            previousCustomer,
            newCustomer,
            remarks: r.remarks || '',
            details: [
                previousCustomer ? `From: ${previousCustomer}` : '',
                `To: ${newCustomer || '-'}`,
                r.remarks ? `Remarks: ${r.remarks}` : '',
                r.isActive ? 'Current customer' : ''
            ].filter(Boolean).join(' | '),
            by: r.createdByName || ''
        };
    });
};

/**
 * Activity log of one serial number, newest first: its Invoice Bulk Upload lifecycle
 * (import, single entry, edits, returns, re-sales), the support tickets raised for it
 * and the service visits of those tickets, all of the branch selected in the header. A serial
 * moved to another branch takes its records with it, so nothing of it is left behind here.
 */
exports.getAssetActivity = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const cleanSN = String(req.query.serialNumber || '').trim();
        if (!cleanSN) {
            return res.status(400).json({ message: 'serialNumber is required' });
        }
        const snRegex = buildExactRegex(cleanSN);
        const Ticket = require('../models/Ticket');
        const ServiceVisit = require('../models/ServiceVisit');
        // Models referenced by the populates below.
        require('../models/User');
        require('../models/Engineer');
        require('../models/Branch');
        const CROSS_BRANCH = { bypassBranch: true };
        const accessFilter = await mgrAccessCondition(req);
        // ?branchIds: the details of a row of another branch the Invoice Bulk Upload screen shows.
        const viewBranches = await requestedViewBranches(req);
        const access = { ...(accessFilter || {}), ...(viewBranches ? viewBranchCondition(viewBranches) : {}) };
        const viewOptions = viewBranches ? VIEW_BRANCH_OPTIONS : {};

        const [assets, history] = await Promise.all([
            Asset.find({ companyId, serialNumber: snRegex, ...access }).setOptions(viewOptions)
                .select('_id serialNumber status customerId customerCode customerNameStr invoiceNumber saleDate invoiceDate createdAt')
                .populate({ path: 'customerId', select: 'companyName customerName externalCode', options: { bypassTenant: true } })
                .lean(),
            AssetHistory.find({ companyId, serialNumber: snRegex, ...access }).setOptions(viewOptions)
                .populate({ path: 'createdBy', select: 'name email', options: CROSS_BRANCH })
                .lean()
        ]);
        // Nothing of this serial within the user's MGR access: it is not shown at all.
        if (accessFilter && !assets.length && !history.length) {
            return res.status(404).json({ message: 'Serial number not found' });
        }
        const assetIds = assets.map(a => a._id);

        const tickets = await Ticket.find({
            companyId,
            $or: [{ serialNumber: snRegex }, ...(assetIds.length ? [{ assetId: { $in: assetIds } }] : [])]
        })
            .select('ticketNo issueTitle status createdAt resolvedAt closedAt createdBy assignedEngineerId branchId')
            .populate({ path: 'createdBy', select: 'name', options: CROSS_BRANCH })
            .populate('assignedEngineerId', 'name')
            .populate('branchId', 'name')
            .lean();

        const visits = tickets.length
            ? await ServiceVisit.find({ companyId, ticketId: { $in: tickets.map(t => t._id) } })
                .select('visitNo ticketId scheduledDate status engineerId')
                .populate('engineerId', 'name')
                .lean()
            : [];
        const ticketNoById = new Map(tickets.map(t => [String(t._id), t.ticketNo]));

        const activity = await customerActivity(assets, cleanSN);
        history.forEach((h) => {
            const details = [
                h.returnReason ? `Reason: ${h.returnReason}` : '',
                h.location ? `Location: ${h.location}` : '',
                h.projectCode || h.projectName ? `Project: ${[h.projectCode, h.projectName].filter(Boolean).join(' - ')}` : ''
            ].filter(Boolean).join(' | ');
            activity.push({
                date: h.returnDate || h.createdAt,
                category: 'Lifecycle',
                action: LIFECYCLE_LABELS[h.transactionType] || h.transactionType || 'Lifecycle',
                reference: h.invoiceNumber ? `Invoice ${h.invoiceNumber}` : '',
                customer: h.customerName || '',
                status: h.status || '',
                details,
                by: h.createdBy?.name || ''
            });
        });
        tickets.forEach((t) => {
            const base = {
                category: 'Ticket',
                reference: t.ticketNo,
                customer: '',
                by: ''
            };
            activity.push({
                ...base,
                date: t.createdAt,
                action: 'Ticket raised',
                status: t.status,
                details: [t.issueTitle, t.branchId?.name ? `Branch: ${t.branchId.name}` : '', t.assignedEngineerId?.name ? `Engineer: ${t.assignedEngineerId.name}` : ''].filter(Boolean).join(' | '),
                by: t.createdBy?.name || ''
            });
            if (t.resolvedAt) activity.push({ ...base, date: t.resolvedAt, action: 'Ticket resolved', status: 'Resolved', details: t.issueTitle || '' });
            if (t.closedAt) activity.push({ ...base, date: t.closedAt, action: 'Ticket closed', status: 'Closed', details: t.issueTitle || '' });
        });
        visits.forEach((v) => {
            activity.push({
                date: v.scheduledDate,
                category: 'Service Visit',
                action: 'Service visit',
                reference: [v.visitNo, ticketNoById.get(String(v.ticketId))].filter(Boolean).join(' / '),
                customer: '',
                status: v.status || '',
                details: v.engineerId?.name ? `Engineer: ${v.engineerId.name}` : '',
                by: ''
            });
        });

        activity.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
        res.json({ serialNumber: cleanSN, activity });
    } catch (error) {
        if (error instanceof ExportRequestError) return res.status(error.status).json(error.body);
        console.error('getAssetActivity error:', error);
        res.status(500).json({ message: error.message || 'Error fetching serial activity' });
    }
};

// Search Serial Numbers for Complaint Registration & Customer Service (Requirement: Invoice Bulk Upload source of truth)
exports.searchSerialNumbers = async (req, res) => {
    try {
        const { q } = req.query;
        const companyId = req.user?.companyId;

        if (!q || !String(q).trim()) {
            return res.json([]);
        }

        const queryStr = String(q).trim();
        const escapedQuery = queryStr.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');

        // Search ALL registered assets in Invoice Bulk Upload for this company (within the
        // user's MGR access, utils/mgrAccess.js)
        const access = (await mgrAccessCondition(req)) || {};
        // The serials of the selected branch and of its own customers (utils/customerBranchSerials);
        // when none match, those of the user's other branches (client, 2026-12-10), as getAssetSummary.
        const findAssets = (scope) => Asset.find(inScope({
            companyId,
            serialNumber: { $regex: escapedQuery, $options: 'i' },
            ...access
        }, scope))
        .setOptions(scope.options)
        .sort({ createdAt: -1, serialNumber: 1 })
        .limit(100)
        .populate({ path: 'customerId', select: 'customerName companyName billingAddress mobile email gstin', options: { bypassTenant: true } })
        .populate(productMgrPopulate('basePrice mrp'))
        .populate('invoiceId', 'voucherNumber date')
        .lean();
        let assets = await findAssets(await serialBranchScope());
        if (!assets.length) assets = await findAssets(await myBranchesScope(req));

        // Also search transaction history for historical serials registered in Invoice Bulk Upload
        const historyDocs = await AssetHistory.find({
            companyId,
            serialNumber: { $regex: escapedQuery, $options: 'i' },
            ...access
        })
        .sort({ createdAt: -1 })
        .limit(100)
        .populate({ path: 'customerId', select: 'customerName companyName billingAddress mobile email gstin', options: { bypassTenant: true } })
        .populate(productMgrPopulate('basePrice mrp'))
        .lean();

        const combinedResults = [];
        const seenSerials = new Set();

        const buildSNKey = (sn, cust, prod) => {
            const cleanSN = String(sn || '').trim().toLowerCase();
            const custStr = String(
                typeof cust === 'object' && cust !== null
                    ? (cust.companyName || cust.customerName || cust._id || '')
                    : (cust || '')
            ).trim().toLowerCase();
            const prodStr = String(
                typeof prod === 'object' && prod !== null
                    ? (prod.productName || prod.productCode || prod._id || '')
                    : (prod || '')
            ).trim().toLowerCase();
            return `${cleanSN}|${custStr}|${prodStr}`;
        };

        // Add active assets from Invoice Bulk Upload
        for (const a of assets) {
            applyProductMgrs(a);
            const cleanSN = String(a.serialNumber || '').trim().toLowerCase();
            const snKey = buildSNKey(
                a.serialNumber,
                a.customerId || a.customerNameStr,
                a.productId || a.productName || a.productCode
            );
            if (seenSerials.has(snKey) || (cleanSN && seenSerials.has(cleanSN))) continue;
            seenSerials.add(snKey);
            if (cleanSN) seenSerials.add(cleanSN);

            combinedResults.push({
                _id: a._id,
                serialNumber: a.serialNumber,
                productId: a.productId,
                productCode: a.productId?.productCode || a.productCode || '',
                productName: a.productId?.productName || a.productName || '',
                customerId: a.customerId,
                customerName: a.customerId?.companyName || a.customerId?.customerName || a.customerNameStr || '',
                customerPostalCode: customerPostalCodeOf(a),
                customerMobile: a.customerMobile || a.customerId?.mobile || '',
                invoiceNumber: a.invoiceNumber || (a.invoiceId?.voucherNumber || ''),
                saleDate: a.saleDate || a.invoiceDate || null,
                status: a.status || 'IN_STOCK',
                location: a.location || '',
                mgr1: a.mgr1 || '',
                mgr2: a.mgr2 || '',
                mgr3: a.mgr3 || '',
                mgr4: a.mgr4 || '',
                mgr5: a.mgr5 || '',
                indicatorField: a.indicatorField || ''
            });
        }

        // Add historical records if not already in active list
        for (const h of historyDocs) {
            applyProductMgrs(h);
            const cleanSN = String(h.serialNumber || '').trim().toLowerCase();
            const snKey = buildSNKey(
                h.serialNumber,
                h.customerId || h.customerName,
                h.productId || h.productName || h.productCode
            );
            if (!seenSerials.has(snKey) && (!cleanSN || !seenSerials.has(cleanSN))) {
                seenSerials.add(snKey);
                if (cleanSN) seenSerials.add(cleanSN);
                combinedResults.push({
                    _id: h.assetId || h._id,
                    serialNumber: h.serialNumber,
                    productId: h.productId || { productName: h.productName, productCode: h.productCode },
                    productCode: h.productCode || '',
                    productName: h.productName || '',
                    customerId: h.customerId || (h.customerName ? { customerName: h.customerName, companyName: h.customerName } : null),
                    customerName: h.customerName || '',
                    customerPostalCode: h.customerPostalCode || '',
                    customerMobile: h.customerMobile || h.customerId?.mobile || '',
                    invoiceNumber: h.invoiceNumber || '',
                    saleDate: h.saleDate || null,
                    status: h.status || 'HISTORICAL',
                    location: h.location || '',
                    mgr1: h.mgr1 || '',
                    mgr2: h.mgr2 || '',
                    mgr3: h.mgr3 || '',
                    mgr4: h.mgr4 || '',
                    mgr5: h.mgr5 || '',
                    indicatorField: h.indicatorField || ''
                });
            }
        }

        res.json(combinedResults.slice(0, 30));
    } catch (error) {
        console.error('searchSerialNumbers error:', error);
        res.status(500).json({ message: error.message || 'Error searching serial numbers' });
    }
};
