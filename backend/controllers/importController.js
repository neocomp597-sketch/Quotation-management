const XLSX = require('xlsx');
const RolePermission = require('../models/RolePermission');
const { resolvePermissions } = require('../config/authorization');

const normalizeFinancialYear = (fy) => {
    if (!fy) return fy;
    let clean = String(fy).trim().replace(/[\s\-\/]+/g, '-');
    const match = clean.match(/^(\d{2,4})-(\d{2,4})$/);
    if (match) {
        let start = match[1];
        let end = match[2];
        if (start.length === 2) {
            start = '20' + start;
        }
        if (end.length === 4) {
            end = end.slice(-2);
        }
        return `${start}-${end}`;
    }
    return fy;
};

const isPreviousYear = (financialYear) => {
    if (!financialYear) return false;
    const normalizedFY = normalizeFinancialYear(financialYear);
    const startYear = parseInt(normalizedFY.split('-')[0], 10);
    if (isNaN(startYear)) return false;
    
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentFYStartYear = currentMonth >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    
    return startYear < currentFYStartYear;
};

const getRolePermissions = async (role, companyId = null) => {
    const { DEFAULT_ROLE_PERMISSIONS } = require('../config/authorization');
    if (role === 'admin') {
        return { ...DEFAULT_ROLE_PERMISSIONS.admin };
    }
    const query = { role, ...(companyId ? { companyId } : {}) };
    const document = await RolePermission.findOne(query).select('menuVisibility').lean();
    return resolvePermissions(role, document?.menuVisibility || {});
};

const checkPrevYearEditPermission = async (user, financialYear) => {
    if (!financialYear) return true;
    if (!user) return true;
    if (user.role === 'admin') return true;
    
    if (isPreviousYear(financialYear)) {
        const permissions = await getRolePermissions(user.role, user.companyId);
        if (!permissions.planning_edit_prev_year) {
            return false;
        }
    }
    return true;
};
const Product = require('../models/Product');
const Customer = require('../models/Customer');
const ProductAttribute = require('../models/ProductAttribute');
const Attribute = require('../models/Attribute');
const MGR = require('../models/MGR');
const { parseDateText } = require('../utils/dateFormat');
const Vendor = require('../models/Vendor');
const Planning = require('../models/Planning');
const PriceBook = require('../models/PriceBook');
const PriceBookItem = require('../models/PriceBookItem');
const EmployeeProfile = require('../models/EmployeeProfile');
const Branch = require('../models/Branch');
const Contact = require('../models/Contact');
const Contract = require('../models/Contract');
const Asset = require('../models/Asset');
const { deriveBasePriceFromVendors } = require('../utils/vendorSelection');
const { invalidateCustomerCaches, invalidateProductCaches, invalidateAssetCaches } = require('../utils/cacheInvalidation');
const { assertProductUnique, findDuplicate, createBatchTracker, loadProductIndex } = require('../utils/productUniqueness');
const mongoose = require('mongoose');
const {
    getImportBatchSize,
    chunk,
    readUploadedSheet,
    yieldToEventLoop,
    insertRows,
    writeRows,
    describeWriteError,
    reserveSequence
} = require('../utils/importBatch');
const { reportImportProgress } = require('../utils/importProgress');

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const toBoolean = (value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1;
    if (typeof value === 'string') return ['1', 'true', 'yes', 'y'].includes(value.toLowerCase().trim());
    return false;
};

const cleanCellValue = (value = '') => String(value ?? '').trim().replace(/\s+/g, ' ');
const normalizeKey = (value = '') => cleanCellValue(value).toUpperCase();
const buildExactRegex = (value = '') => new RegExp(`^${escapeRegex(cleanCellValue(value))}$`, 'i');

const FY_MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
const PLANNING_STATUS_OPTIONS = ['Budget', 'Firm', 'MFC', 'B & B', 'Others', 'Order Received', 'Invoice', 'Lost', 'Parked'];
const pickFirstNonEmpty = (...values) => {
    for (const value of values) {
        const cleaned = cleanCellValue(value);
        if (cleaned) {
            return cleaned;
        }
    }

    return '';
};

const getFlexibleRowValue = (row, ...candidateKeys) => {
    if (!row || typeof row !== 'object') return '';
    for (const key of candidateKeys) {
        if (row[key] !== undefined && row[key] !== null) {
            const val = cleanCellValue(row[key]);
            if (val) return val;
        }
    }
    const normalizedCandidates = candidateKeys.map(k => String(k).toLowerCase().replace(/[\s\-_]+/g, ''));
    for (const key of Object.keys(row)) {
        const normKey = String(key).toLowerCase().replace(/[\s\-_]+/g, '');
        if (normalizedCandidates.includes(normKey)) {
            const val = cleanCellValue(row[key]);
            if (val) return val;
        }
    }
    return '';
};

const toSafeNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};
const buildNormalizedLookupMap = (docs, fields, requestedValues) => {
    const requestedSet = new Set(requestedValues.map(normalizeKey));
    const map = new Map();

    docs.forEach((doc) => {
        fields.forEach((field) => {
            const rawValue = doc[field];
            const key = normalizeKey(rawValue);
            if (key && requestedSet.has(key) && !map.has(key)) {
                map.set(key, doc);
            }
        });
    });

    return map;
};

const loadPlanningCustomers = async (lookupValues) => {
    if (!lookupValues.length) {
        return new Map();
    }

    const docs = await Customer.find({
        $or: [
            { externalCode: { $in: lookupValues } },
            { customerName: { $in: lookupValues } },
            { companyName: { $in: lookupValues } }
        ]
    })
        .select('externalCode customerName companyName')
        .collation({ locale: 'en', strength: 2 })
        .lean();

    return buildNormalizedLookupMap(docs, ['externalCode', 'customerName', 'companyName'], lookupValues);
};

const loadPlanningProducts = async (lookupValues) => {
    if (!lookupValues.length) {
        return new Map();
    }

    const docs = await Product.find({
        $or: [
            { productCode: { $in: lookupValues } },
            { productName: { $in: lookupValues } }
        ]
    })
        .select('productCode productName')
        .collation({ locale: 'en', strength: 2 })
        .lean();

    return buildNormalizedLookupMap(docs, ['productCode', 'productName'], lookupValues);
};

const loadPlanningMgrs = async (lookupValues, mgrType) => {
    if (!lookupValues.length) {
        return new Map();
    }

    const docs = await MGR.find({
        mgrType,
        code: { $in: lookupValues }
    })
        .select('code mgrType')
        .collation({ locale: 'en', strength: 2 })
        .lean();

    return buildNormalizedLookupMap(docs, ['code'], lookupValues);
};

const getPlanningMonthLabels = (financialYear) => {
    const normalizedFY = normalizeFinancialYear(financialYear);
    if (!/^\d{4}-\d{2}$/.test(normalizedFY)) {
        throw new Error('Financial Year must be in the format 2025-26');
    }

    const startYear = parseInt(normalizedFY.split('-')[0], 10);
    return FY_MONTHS.map((month, idx) => {
        const year = idx < 9 ? startYear : startYear + 1;
        return `${month}-${year.toString().slice(-2)}`;
    });
};

const excelSerialDateToDate = (serial) => {
    const utcDays = Math.floor(serial - 25569);
    const utcValue = utcDays * 86400;
    return new Date(utcValue * 1000);
};

const resolvePlanningMonthInfo = (financialYear, monthYear) => {
    const rawMonthYear = monthYear;
    const cleanedMonthYear = cleanCellValue(rawMonthYear);
    const validMonthLabels = getPlanningMonthLabels(financialYear);
    const normalizedInput = normalizeKey(cleanedMonthYear).replace(/\s+/g, '-');
    let monthIndex = validMonthLabels.findIndex((label) => normalizeKey(label) === normalizedInput);

    if (monthIndex === -1 && normalizedInput) {
        const parts = normalizedInput.split('-');
        if (parts.length === 2) {
            const inputMonthPrefix = parts[0].substring(0, 3);
            const inputYearSuffix = parts[1];
            monthIndex = validMonthLabels.findIndex((label) => {
                const labelParts = normalizeKey(label).split('-');
                return labelParts[0].substring(0, 3) === inputMonthPrefix && labelParts[1] === inputYearSuffix;
            });
        }
    }

    if (monthIndex === -1 && typeof rawMonthYear === 'number' && Number.isFinite(rawMonthYear)) {
        const date = excelSerialDateToDate(rawMonthYear);
        if (!Number.isNaN(date.getTime())) {
            const month = FY_MONTHS[date.getUTCMonth()];
            const label = `${month}-${String(date.getUTCFullYear()).slice(-2)}`;
            monthIndex = validMonthLabels.findIndex((validLabel) => normalizeKey(validLabel) === normalizeKey(label));
        }
    }

    if (monthIndex === -1 && rawMonthYear instanceof Date && !Number.isNaN(rawMonthYear.getTime())) {
        const month = FY_MONTHS[rawMonthYear.getMonth()];
        const label = `${month}-${String(rawMonthYear.getFullYear()).slice(-2)}`;
        monthIndex = validMonthLabels.findIndex((validLabel) => normalizeKey(validLabel) === normalizeKey(label));
    }

    if (monthIndex === -1 && cleanedMonthYear) {
        const parsedDate = new Date(cleanedMonthYear);
        if (!Number.isNaN(parsedDate.getTime())) {
            const month = FY_MONTHS[parsedDate.getMonth()];
            const label = `${month}-${String(parsedDate.getFullYear()).slice(-2)}`;
            monthIndex = validMonthLabels.findIndex((validLabel) => normalizeKey(validLabel) === normalizeKey(label));
        }
    }

    if (monthIndex === -1) {
        throw new Error(`Month & Year must match FY ${financialYear} (example: ${validMonthLabels[0]})`);
    }

    return {
        month: monthIndex + 1,
        monthYear: validMonthLabels[monthIndex]
    };
};

const resolvePlanningStatus = (value = '') => {
    const cleaned = cleanCellValue(value);
    return PLANNING_STATUS_OPTIONS.find((status) => normalizeKey(status) === normalizeKey(cleaned)) || '';
};

const findCustomerByLookup = async (value = '') => {
    const cleaned = cleanCellValue(value);
    if (!cleaned) {
        return null;
    }

    const exactMatch = buildExactRegex(cleaned);
    return Customer.findOne({
        $or: [
            { externalCode: exactMatch },
            { customerName: exactMatch },
            { companyName: exactMatch }
        ]
    });
};

const getCurrentFinancialYear = () => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const startYear = currentMonth >= 3 ? currentYear : currentYear - 1;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
};

// Customers whose code, customer name or company name equals one of `values` - the match
// findCustomerByLookup makes (exact, ignoring case) - for many values in one query, in the
// tenant and branch scope of the request. Map: value in capitals -> the first such customer in
// collection order, which is the one findOne would return.
const CUSTOMER_LOOKUP_FIELDS = ['externalCode', 'customerName', 'companyName'];
const loadCustomersByLookup = async (values, { filter = {}, select = '' } = {}) => {
    const lookups = [...new Set(values.map((value) => cleanCellValue(value)).filter(Boolean))];
    const found = new Map();
    for (const part of chunk(lookups, 1000)) {
        const wanted = new Set(part.map((value) => value.toUpperCase()));
        const docs = await Customer.find({
            ...filter,
            $or: CUSTOMER_LOOKUP_FIELDS.map((field) => ({ [field]: { $in: part } }))
        })
            .collation({ locale: 'en', strength: 2 })
            .select(select ? `${select} ${CUSTOMER_LOOKUP_FIELDS.join(' ')}` : '')
            .lean();
        docs.forEach((doc) => {
            CUSTOMER_LOOKUP_FIELDS.forEach((field) => {
                const key = String(doc[field] ?? '').toUpperCase();
                if (wanted.has(key) && !found.has(key)) found.set(key, doc);
            });
        });
    }
    return found;
};

// Products saved before tenancy carry no companyId and may be reused by an import (see
// importAssets). Each value is looked up once (prefetch, per batch) and kept for the import.
const createLegacyProductLookup = (companyId) => {
    const cache = new Map();
    const legacy = new Set();
    const keyOf = (field, value) => `${field}:${cleanCellValue(value).toUpperCase()}`;
    return {
        has: (product) => legacy.has(product),
        get: (field, value) => (companyId ? cache.get(keyOf(field, value)) || null : null),
        async prefetch(pairs) {
            if (!companyId) return;
            const missing = { productCode: new Set(), productName: new Set() };
            pairs.forEach(([field, value]) => {
                const cleaned = cleanCellValue(value);
                if (cleaned && !cache.has(keyOf(field, cleaned))) missing[field].add(cleaned);
            });
            for (const field of Object.keys(missing)) {
                const fieldValues = [...missing[field]];
                fieldValues.forEach((value) => cache.set(keyOf(field, value), null));
                for (const part of chunk(fieldValues, 1000)) {
                    const docs = await Product.find({ $or: [{ companyId: null }, { companyId: { $exists: false } }], [field]: { $in: part } })
                        .collation({ locale: 'en', strength: 2 })
                        .setOptions({ bypassTenant: true })
                        .lean();
                    docs.forEach((doc) => {
                        const key = keyOf(field, doc[field]);
                        if (cache.get(key) === null) {
                            cache.set(key, doc);
                            legacy.add(doc);
                        }
                    });
                }
            }
        }
    };
};

const importProducts = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasProductCode = cleanHeaders.some(h => ['product code', 'productcode', 'code'].includes(h));
        const hasProductName = cleanHeaders.some(h => ['product name', 'productname', 'name'].includes(h));
        
        if (!hasProductCode && !hasProductName) {
            return res.status(400).json({
                message: `Missing required column headers: The sheet must contain at least 'Product Code' or 'Product Name'.`,
                errors: [`The sheet must contain at least 'Product Code' or 'Product Name' column.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const importBatch = createBatchTracker();
        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                let productCode = pickFirstNonEmpty(row['Product Code'], row.productCode, row.code, row.Code);
                let productName = pickFirstNonEmpty(row['Product Name'], row.productName, row.name, row.Name);
                const hsnCode = pickFirstNonEmpty(row['HSN Code'], row.hsnCode, row.hsn, row.Hsn) || 'N/A';
                const gstPercentage = toSafeNumber(row['GST %'] ?? row['GST Percentage'] ?? row.gstPercentage ?? row.gst, 18);
                const basePrice = toSafeNumber(row['Base Price'] ?? row.basePrice ?? row.price, 0);
                const mrp = toSafeNumber(row.MRP ?? row.mrp ?? row['M.R.P.'], basePrice);
                const uom = pickFirstNonEmpty(row.UOM ?? row.uom ?? row.Unit ?? row.unit, 'Nos');
                const productImageUrl = pickFirstNonEmpty(row['Image URL'] ?? row.productImageUrl ?? row.imageUrl ?? row.image, '');
                const status = pickFirstNonEmpty(row.Status ?? row.status, 'Active');
                const vendorName = pickFirstNonEmpty(row['Vendor Name'] ?? row.vendorName);
                const vendorPrice = toSafeNumber(row['Vendor Price'] ?? row.vendorPrice);
                const vendorStock = toSafeNumber(row['Vendor Stock'] ?? row.vendorStock ?? row.stock);
                const isPrimary = toBoolean(row['Is Primary'] ?? row.isPrimary ?? true);
                // Test Type (Yes/No) lists the product in the Type Test product dropdown.
                // A blank cell keeps the stored setting; a new product defaults to No.
                const testTypeRaw = String(pickFirstNonEmpty(row['Test Type'], row['Applicable for Test Type'], row.testType) ?? '').trim().toLowerCase();
                if (testTypeRaw && !['yes', 'y', 'no', 'n', 'true', 'false'].includes(testTypeRaw)) {
                    throw new Error(`Test Type must be Yes or No (got "${testTypeRaw}")`);
                }

                if (!productName && productCode) {
                    productName = productCode;
                }

                const codeSupplied = Boolean(productCode);
                if (!productCode) {
                    if (productName) {
                        productCode = productName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30);
                    } else {
                        results.skipped++;
                        continue;
                    }
                }

                const batchError = importBatch.check({ productCode, productName });
                if (batchError) throw new Error(batchError);
                importBatch.add({ productCode, productName }, i + 2);

                let existing = null;
                if (cleanCode) {
                    existing = await Product.findOne({ ...companyFilter, productCode: buildExactRegex(cleanCode) });
                }

                // A row without a code updates the product with that name. A row with a code
                // that is new but a name that is taken is a duplicate: updating the named
                // product would silently change its code under existing invoices.
                if (!existing && productName) {
                    const sameName = await findDuplicate('productName', productName, { companyId: req.user?.companyId });
                    if (sameName && codeSupplied) {
                        throw new Error(`Product Name "${productName}" already exists under code ${sameName.productCode}. Product names must be unique.`);
                    }
                    if (sameName) {
                        existing = sameName;
                        productCode = sameName.productCode;
                    }
                }

                await assertProductUnique({
                    productCode,
                    productName,
                    companyId: req.user?.companyId,
                    excludeId: existing?._id,
                    previous: existing
                });

                const productData = {
                    productCode,
                    productName,
                    hsnCode,
                    gstPercentage,
                    basePrice,
                    mrp,
                    uom,
                    productImageUrl,
                    status,
                    companyId: req.user?.companyId
                };
                if (testTypeRaw) {
                    productData.applicableForTypeTest = ['yes', 'y', 'true'].includes(testTypeRaw);
                }

                const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
                if (isVendorUser && req.user?.vendorId) {
                    productData.vendorId = req.user.vendorId;
                    productData.vendors = [{
                        vendorId: req.user.vendorId,
                        price: vendorPrice || basePrice || mrp || 1,
                        stock: vendorStock,
                        isPrimary: true
                    }];
                } else if (vendorName) {
                    const vendorObj = await Vendor.findOne({ $or: [{ name: buildExactRegex(vendorName) }, { vendorName: buildExactRegex(vendorName) }] });
                    if (vendorObj) {
                        productData.vendors = [{
                            vendorId: vendorObj._id,
                            price: vendorPrice || basePrice,
                            stock: vendorStock,
                            isPrimary
                        }];
                        productData.vendorId = vendorObj._id;
                    }
                }

                if (existing) {
                    await Product.findByIdAndUpdate(existing._id, productData);
                    results.updated++;
                } else {
                    await Product.create(productData);
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        await invalidateProductCaches();

        const successCount = results.created + results.updated;

        if (successCount > 0) {
            const { createCompanyNotifications } = require('../utils/notificationHelper');
            await createCompanyNotifications({
                companyId: req.user?.companyId,
                title: 'Products Master Imported',
                message: `Successfully imported/updated ${successCount} products (created: ${results.created}, updated: ${results.updated}, skipped: ${results.skipped}, failed: ${results.failed}).`,
                type: 'Reminder',
                excludeUserId: req.user?.id
            });
        }

        if (successCount === 0 && results.failed > 0) {
            return res.status(400).json({
                message: 'All rows failed to import',
                errors: results.errors,
                success: 0,
                ...results
            });
        }

        res.status(200).json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Skipped: ${results.skipped}, Failed: ${results.failed}.`,
            success: successCount,
            ...results
        });
    } catch (error) {
        console.error('Import error:', error);
        res.status(500).json({ message: error.message || 'Error importing products', errors: [error.message] });
    }
};

const importCustomers = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasCustomerName = cleanHeaders.some(h => [
            'customer name', 'customername', 'name', 'contact person', 'bp name', 'company name', 'companyname', 'company trade name', 'company'
        ].includes(h));
        
        if (!hasCustomerName) {
            return res.status(400).json({
                message: `Missing required column headers. Customer Name or Company Name is required.`,
                errors: [`The sheet must contain a column for Customer Name or Company Name.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        // Fetch all existing customers of the company for in-memory matching
        const existingCustomers = await Customer.find({ companyId }).lean();
        
        const externalCodeMap = new Map();
        const gstinMap = new Map();
        const nameMap = new Map();

        existingCustomers.forEach(cust => {
            if (cust.externalCode) {
                externalCodeMap.set(cust.externalCode.trim().toLowerCase(), cust);
            }
            if (cust.gstin) {
                gstinMap.set(cust.gstin.trim().toLowerCase(), cust);
            }
            if (cust.companyName && cust.customerName) {
                const key = `${cust.companyName.trim().toLowerCase()}|${cust.customerName.trim().toLowerCase()}`;
                nameMap.set(key, cust);
            }
        });

        const bulkOps = [];
        const opRows = [];

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const customerData = {
                    externalCode: pickFirstNonEmpty(row['Customer Code'], row.customerCode, row['Code'], row['BP Code']),
                    // The customer's own name; a Contact Person column is used only when the sheet
                    // has no name or company column.
                    customerName: pickFirstNonEmpty(
                        row['Customer Name'],
                        row.customerName,
                        row['Name'],
                        row['BP Name'],
                        row['Company Name'],
                        row.companyName,
                        row['Company Trade Name'],
                        row['Company'],
                        row['Contact Person']
                    ),
                    companyName: pickFirstNonEmpty(
                        row['Company Name'],
                        row.companyName,
                        row['Company Trade Name'],
                        row['Company'],
                        row['BP Name'],
                        row['Customer Name'],
                        row.customerName,
                        row['Name']
                    ),
                    contactPerson: pickFirstNonEmpty(row['Contact Person'], row.contactPerson),
                    gstin: pickFirstNonEmpty(row['GSTIN'], row.gstin, row['GST No'], row['Federal Tax ID'], row['Unified Federal Tax ID'], row['VAT Reg. Number'], row['Registration No.']),
                    mobile: pickFirstNonEmpty(row['Mobile'], row.mobile, row['Phone'], row['Mobile Phone'], row['Telephone 1'], row['Telephone 2']),
                    email: pickFirstNonEmpty(row['Email'], row.email, row['E-Mail'], row.EmailCC),
                    logoUrl: pickFirstNonEmpty(row['Logo URL'], row.logoUrl, row.Picture),
                    defaultDiscount: toSafeNumber(row['Default Discount'] ?? row.defaultDiscount ?? row['Discount'] ?? row['Discount %'], 0),
                    billingAddress: {
                        line1: pickFirstNonEmpty(row['Billing Address Line 1'], row['Address Line 1'], row['Bill-to Street']),
                        line2: pickFirstNonEmpty(row['Billing Address Line 2'], row['Address Line 2'], row['Bill-to County'], row['Bill-to Country']),
                        city: pickFirstNonEmpty(row['City'], row['Billing City'], row['Bill-to City'], row['City/Town/Village']),
                        state: pickFirstNonEmpty(row['State'], row['Billing State'], row['Bill-to State'], row['BP State']),
                        pincode: pickFirstNonEmpty(row['Pincode'], row['Billing Pincode'], row['Bill-to Zip Code'], row['Zip Code'])
                    },
                    shippingAddress: {
                        line1: pickFirstNonEmpty(row['Shipping Address Line 1'], row['Billing Address Line 1'], row['Address Line 1'], row['Ship-to Street']),
                        line2: pickFirstNonEmpty(row['Shipping Address Line 2'], row['Billing Address Line 2'], row['Address Line 2'], row['Ship-to County'], row['Ship-to Country']),
                        city: pickFirstNonEmpty(row['Shipping City'], row['City'], row['Ship-to City'], row['City/Town/Village']),
                        state: pickFirstNonEmpty(row['Shipping State'], row['State'], row['Ship-to State'], row['BP State']),
                        pincode: pickFirstNonEmpty(row['Shipping Pincode'], row['Pincode'], row['Ship-to Zip Code'], row['Zip Code'])
                    },
                    companyId: companyId,
                    createdBy: req.user ? req.user.id : null
                };

                if (!customerData.customerName || !customerData.companyName) {
                    throw new Error('Missing required fields: Customer Name or Company Name');
                }
                // A sheet without a contact person keeps the one already saved.
                if (!customerData.contactPerson) delete customerData.contactPerson;

                if (customerData.billingAddress.pincode) {
                    const cleanPin = String(customerData.billingAddress.pincode).trim().replace(/\D/g, '');
                    if (cleanPin.length !== 6) {
                        throw new Error(`Billing Pincode must be exactly 6 numeric digits (Got: "${customerData.billingAddress.pincode}")`);
                    }
                    customerData.billingAddress.pincode = cleanPin;
                }

                if (customerData.shippingAddress.pincode) {
                    const cleanPin = String(customerData.shippingAddress.pincode).trim().replace(/\D/g, '');
                    if (cleanPin.length !== 6) {
                        throw new Error(`Shipping Pincode must be exactly 6 numeric digits (Got: "${customerData.shippingAddress.pincode}")`);
                    }
                    customerData.shippingAddress.pincode = cleanPin;
                }

                // Check for matches in memory
                let existing = null;
                if (customerData.externalCode) {
                    existing = externalCodeMap.get(customerData.externalCode.trim().toLowerCase());
                }

                if (!existing && customerData.gstin) {
                    existing = gstinMap.get(customerData.gstin.trim().toLowerCase());
                }

                if (!existing && customerData.companyName && customerData.customerName) {
                    const key = `${customerData.companyName.trim().toLowerCase()}|${customerData.customerName.trim().toLowerCase()}`;
                    existing = nameMap.get(key);
                }

                if (existing) {
                    bulkOps.push({
                        updateOne: {
                            filter: { _id: existing._id },
                            update: {
                                $set: {
                                    ...customerData,
                                    createdBy: req.user?.id || existing.createdBy || null
                                }
                            }
                        }
                    });
                    opRows.push({ rowNumber: i + 2, action: 'updated' });
                    results.updated++;
                } else {
                    bulkOps.push({
                        insertOne: {
                            // A new customer belongs to the branch selected in the header: Customer
                            // Master lists a branch's customers by exact branchId (customerController).
                            document: { ...customerData, branchId: req.user?.activeBranchId || null }
                        }
                    });
                    opRows.push({ rowNumber: i + 2, action: 'created' });
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        // A row the database refuses (e.g. a customer code another customer has) is reported on
        // its own; the other rows are saved.
        const writeFailures = await writeRows(Customer, bulkOps);
        writeFailures.forEach((error, index) => {
            const { rowNumber, action } = opRows[index];
            results[action]--;
            results.failed++;
            results.errors.push(`Row ${rowNumber}: ${describeWriteError(error, 'customer')}`);
        });

        await invalidateCustomerCaches();

        const successCount = results.created + results.updated;

        if (successCount > 0) {
            const { createCompanyNotifications } = require('../utils/notificationHelper');
            await createCompanyNotifications({
                companyId: req.user?.companyId,
                title: 'Customers Master Imported',
                message: `Successfully imported/updated ${successCount} customers (created: ${results.created}, updated: ${results.updated}, skipped: ${results.skipped}, failed: ${results.failed}).`,
                type: 'Reminder',
                excludeUserId: req.user?.id
            });
        }

        if (successCount === 0 && results.failed > 0) {
            return res.status(400).json({
                message: 'All rows failed to import',
                errors: results.errors,
                success: 0,
                ...results
            });
        }

        res.status(200).json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Skipped: ${results.skipped}, Failed: ${results.failed}.`,
            success: successCount,
            ...results
        });
    } catch (error) {
        console.error('Import error:', error);
        res.status(500).json({ message: error.message || 'Error importing customers', errors: [error.message] });
    }
};

// Import Planning entries from Excel/CSV - OPTIMIZED with batch lookups and bulkWrite
const importPlanning = async (req, res) => {
    const fs = require('fs');
    const path = require('path');
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const selectedFinancialYear = normalizeFinancialYear(cleanCellValue(req.body.financialYear || req.query.financialYear));

        // Pre-validate headers for Planning sheet
        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasMonthYear = cleanHeaders.some(h => ['month & year', 'monthyear', 'month', 'year'].includes(h));
        const hasCustomer = cleanHeaders.some(h => ['customer code', 'customercode', 'customer name', 'customername', 'company name', 'companyname'].includes(h));
        const hasProduct = cleanHeaders.some(h => ['product code', 'productcode', 'product name', 'productname'].includes(h));
        const hasMgr1 = cleanHeaders.some(h => ['mgr 1', 'mgr1', 'mgrcode', 'mgrcode1'].includes(h));
        const hasStatus = cleanHeaders.some(h => ['status'].includes(h));
        
        const missingHeaders = [];
        if (!hasMonthYear) missingHeaders.push('Month & Year');
        if (!hasCustomer) missingHeaders.push('Customer Code');
        if (!hasProduct) missingHeaders.push('Product Code');
        if (!hasMgr1) missingHeaders.push('MGR 1');
        if (!hasStatus) missingHeaders.push('Status');
        
        if (missingHeaders.length > 0) {
            return res.status(400).json({
                message: `Missing required column headers: ${missingHeaders.join(', ')}`,
                errors: [`The sheet must contain these column headers: ${missingHeaders.join(', ')}`]
            });
        }

        // PHASE 1: Collect all unique lookups
        const uniqueCustomerCodes = new Set();
        const uniqueProductCodes = new Set();
        const uniqueMgr1Codes = new Set();
        const uniqueMgr2Codes = new Set();

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            const customerLookup = cleanCellValue(
                row['Customer Code'] || row['customerCode'] || row['Customer Name'] || row.customerName || row['Company Name'] || row.companyName
            );
            const productLookup = cleanCellValue(
                row['Product Code'] || row['productCode'] || row['Product Name'] || row.productName
            );
            const mgrCodeInput = cleanCellValue(
                row['MGR 1'] || row.MGR1 || row.mgrCode || row.mgrCode1
            );
            const mgrCode2Input = cleanCellValue(
                row['MGR 2'] || row.MGR2 || row.mgrCode2
            );
            
            if (customerLookup) uniqueCustomerCodes.add(customerLookup);
            if (productLookup) uniqueProductCodes.add(productLookup);
            if (mgrCodeInput) uniqueMgr1Codes.add(mgrCodeInput);
            if (mgrCode2Input) uniqueMgr2Codes.add(mgrCode2Input);
        }

        // PHASE 2: Batch load all entities
        const customerLookups = Array.from(uniqueCustomerCodes);
        const productLookups = Array.from(uniqueProductCodes);
        const mgr1Lookups = Array.from(uniqueMgr1Codes);
        const mgr2Lookups = Array.from(uniqueMgr2Codes);

        const [customerMap, productMap, mgr1Map, mgr2Map] = await Promise.all([
            loadPlanningCustomers(customerLookups),
            loadPlanningProducts(productLookups),
            loadPlanningMgrs(mgr1Lookups, 'MGR1'),
            loadPlanningMgrs(mgr2Lookups, 'MGR2')
        ]);

        const missingCustomerCodes = customerLookups.filter(code => !customerMap.has(normalizeKey(code)));
        const missingProductCodes = productLookups.filter(code => !productMap.has(normalizeKey(code)));
        const missingMgr1Codes = mgr1Lookups.filter(code => !mgr1Map.has(normalizeKey(code)));
        const missingMgr2Codes = mgr2Lookups.filter(code => !mgr2Map.has(normalizeKey(code)));
        // Entries belong to the branch selected in the header, as on the Planning screen.
        const activeBranchId = req.user?.activeBranchId || null;

        // Dynamically create missing master records on the fly
        if (missingCustomerCodes.length > 0) {
            for (const code of missingCustomerCodes) {
                const newCustomer = new Customer({
                    companyId: req.user?.companyId,
                    customerName: code,
                    companyName: code,
                    externalCode: code,
                    createdBy: req.user?.id || null
                });
                await newCustomer.save();
                customerMap.set(normalizeKey(code), newCustomer);
            }
        }

        if (missingProductCodes.length > 0) {
            for (const code of missingProductCodes) {
                // Reuse a product whose code or name only differs in case / spacing.
                const dup = await findDuplicate('productCode', code, { companyId: req.user?.companyId })
                    || await findDuplicate('productName', code, { companyId: req.user?.companyId });
                if (dup) {
                    productMap.set(normalizeKey(code), await Product.findById(dup._id));
                    continue;
                }
                const newProduct = new Product({
                    companyId: req.user?.companyId,
                    productCode: code,
                    productName: code,
                    hsnCode: 'N/A',
                    gstPercentage: 18,
                    basePrice: 0,
                    mrp: 0,
                    uom: 'Nos',
                    status: 'Active'
                });
                await newProduct.save();
                productMap.set(normalizeKey(code), newProduct);
            }
        }

        if (missingMgr1Codes.length > 0) {
            for (const code of missingMgr1Codes) {
                const newMgr = new MGR({
                    companyId: req.user?.companyId,
                    code,
                    mgrType: 'MGR1',
                    description: code,
                    status: 'Active'
                });
                await newMgr.save();
                mgr1Map.set(normalizeKey(code), newMgr);
            }
        }

        if (missingMgr2Codes.length > 0) {
            for (const code of missingMgr2Codes) {
                const newMgr = new MGR({
                    companyId: req.user?.companyId,
                    code,
                    mgrType: 'MGR2',
                    description: code,
                    status: 'Active'
                });
                await newMgr.save();
                mgr2Map.set(normalizeKey(code), newMgr);
            }
        }

        // PHASE 3: Parse and prepare bulk operations
        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: [],
            processed: 0,
            total: data.length,
            success: 0
        };

        const bulkOps = [];
        const BATCH_SIZE = 1000;
        // The previous-year permission depends only on the year: checked once per year, not per row.
        const yearPermissions = new Map();
        const canEditYear = (financialYear) => {
            if (!yearPermissions.has(financialYear)) {
                yearPermissions.set(financialYear, checkPrevYearEditPermission(req.user, financialYear));
            }
            return yearPermissions.get(financialYear);
        };

        const executeBatch = async () => {
            if (bulkOps.length === 0) return;
            const writeResult = await Planning.bulkWrite(bulkOps, { ordered: false });
            results.created += writeResult?.upsertedCount || 0;
            results.updated += writeResult?.modifiedCount || 0;
            const matched = writeResult?.matchedCount || 0;
            const modified = writeResult?.modifiedCount || 0;
            results.skipped += (matched - modified);
            bulkOps.length = 0;
        };

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            results.processed = i + 1;

            try {
                const financialYear = normalizeFinancialYear(cleanCellValue(
                    row['Financial Year'] || row.financialYear || row.FY || selectedFinancialYear
                ));
                const canEdit = await canEditYear(financialYear);
                if (!canEdit) {
                    throw new Error(`You do not have permission to import entries for previous financial year (${financialYear})`);
                }
                const rawMonthYear = row['Month & Year'] ?? row.monthYear ?? row.Month ?? row.month;
                const monthYear = cleanCellValue(rawMonthYear);
                const customerLookup = cleanCellValue(
                    row['Customer Code'] || row['customerCode'] || row['Customer Name'] || row.customerName || row['Company Name'] || row.companyName
                );
                const productLookup = cleanCellValue(
                    row['Product Code'] || row['productCode'] || row['Product Name'] || row.productName
                );
                const qty = Number(row.Qty ?? row.qty);
                const value = Number(row.Value ?? row.value);
                const mgrCodeInput = cleanCellValue(
                    row['MGR 1'] || row.MGR1 || row.mgrCode || row.mgrCode1
                );
                const mgrCode2Input = cleanCellValue(
                    row['MGR 2'] || row.MGR2 || row.mgrCode2
                );
                const status = resolvePlanningStatus(row.Status || row.status);

                if (!financialYear || !monthYear || !customerLookup || !productLookup || !mgrCodeInput || !status) {
                    throw new Error('Missing required fields: Financial Year, Month & Year, Customer Code, Product Code, MGR 1, or Status');
                }

                if (!Number.isFinite(qty) || qty < 0) {
                    throw new Error('Qty must be a number greater than or equal to zero');
                }

                if (!Number.isFinite(value) || value < 0) {
                    throw new Error('Value must be a number greater than or equal to zero');
                }

                const monthInfo = resolvePlanningMonthInfo(financialYear, rawMonthYear);

                const customer = customerMap.get(normalizeKey(customerLookup));
                if (!customer) {
                    throw new Error(`Customer code not found: ${customerLookup}`);
                }

                const product = productMap.get(normalizeKey(productLookup));
                if (!product) {
                    throw new Error(`Product code not found: ${productLookup}`);
                }

                const mgr1 = mgr1Map.get(normalizeKey(mgrCodeInput));
                if (!mgr1) {
                    throw new Error(`MGR 1 not found: ${mgrCodeInput}`);
                }

                const mgr2 = mgrCode2Input ? mgr2Map.get(normalizeKey(mgrCode2Input)) : null;
                if (mgrCode2Input && !mgr2) {
                    throw new Error(`MGR 2 not found: ${mgrCode2Input}`);
                }

                bulkOps.push({
                    updateOne: {
                        filter: {
                            companyId: req.user?.companyId,
                            customerId: customer._id,
                            branchId: activeBranchId,
                            productId: product._id,
                            monthYear: monthInfo.monthYear,
                            mgrCode: mgr1.code
                        },
                        update: {
                            $set: {
                                financialYear,
                                customerName: customer.companyName || customer.customerName,
                                productName: product.productName,
                                qty,
                                value,
                                totalValue: qty * value,
                                mgrCode2: mgr2?.code || '',
                                status
                            },
                            $setOnInsert: {
                                createdBy: req.user?.id || null
                            }
                        },
                        upsert: true
                    }
                });

                if (bulkOps.length >= BATCH_SIZE || i === data.length - 1) {
                    await executeBatch();
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
                
                if (bulkOps.length >= BATCH_SIZE || i === data.length - 1) {
                    await executeBatch();
                }
            }
        }

        results.success = results.created + results.updated;

        // Trigger notification
        if (results.success > 0) {
            const { createCompanyNotifications } = require('../utils/notificationHelper');
            await createCompanyNotifications({
                companyId: req.user?.companyId,
                title: 'Planning Entries Imported',
                message: `Successfully imported/updated ${results.success} planning entries (created: ${results.created}, updated: ${results.updated}, skipped: ${results.skipped}, failed: ${results.failed}).`,
                type: 'Planning',
                excludeUserId: req.user?.id
            });
        }

        if (results.success === 0 && results.failed > 0) {
            return res.status(400).json({
                message: 'All rows failed to import',
                errors: results.errors,
                success: 0,
                ...results
            });
        }

        res.status(200).json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Skipped: ${results.skipped}, Failed: ${results.failed}.`,
            ...results
        });
    } catch (error) {
        console.error('Import error:', error);
        res.status(500).json({ message: error.message || 'Error importing planning entries', errors: [error.message] });
    }
};

// Generate Planning Template
const getPlanningTemplate = async (req, res) => {
    try {
        const financialYear = normalizeFinancialYear(cleanCellValue(req.query.financialYear)) || getCurrentFinancialYear();
        const monthLabels = getPlanningMonthLabels(financialYear);
        const [customer, product, mgr1, mgr2] = await Promise.all([
            Customer.findOne().sort({ createdAt: 1 }),
            Product.findOne().sort({ createdAt: 1 }),
            MGR.findOne({ mgrType: 'MGR1', status: 'Active' }).sort({ code: 1 }),
            MGR.findOne({ mgrType: 'MGR2', status: 'Active' }).sort({ code: 1 })
        ]);

const templateData = [
            {
                'Financial Year': financialYear,
                'Month & Year': monthLabels[0],
                'Customer Code': customer?.externalCode || customer?.customerName || 'CUST001',
                'Product Code': product?.productCode || 'PROD001',
                Qty: 10,
                Value: 2500,
                'MGR 1': mgr1?.code || 'SBU 3',
                'MGR 2': mgr2?.code || '',
                Status: 'Firm'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Planning');

worksheet['!cols'] = [
            { wch: 16 },
            { wch: 14 },
            { wch: 16 },
            { wch: 16 },
            { wch: 10 },
            { wch: 12 },
            { wch: 14 },
            { wch: 14 },
            { wch: 18 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=planning_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Generate Product Template
const getProductTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Product Code': 'PROD001',
                'Product Name': 'Sample Product Name',
                'HSN Code': '84818020',
                'GST %': 18,
                'Base Price': 1000,
                'MRP': 1180,
                'UOM': 'Nos',
                'Vendor Name': 'Vendor A',
                'Vendor Price': 1000,
                'Vendor Stock': 25,
                'Is Primary': true,
                'Image URL': '',
                'Status': 'Active',
                'Test Type': 'Yes'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Products');

        // Set column widths
        worksheet['!cols'] = [
            { wch: 15 }, { wch: 30 }, { wch: 12 }, { wch: 8 },
            { wch: 12 }, { wch: 12 }, { wch: 8 }, { wch: 24 },
            { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 40 }, { wch: 10 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=product_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Generate Customer Template
const getCustomerTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Customer Code': 'CUST-001',
                'Company Name': 'ABC Enterprises Pvt Ltd',
                'Contact Person': 'John Doe',
                'GSTIN': '27AABCU9603R1ZM',
                'Mobile': '9876543210',
                'Email': 'john@abc.com',
                'Billing Address Line 1': '123 Main Street',
                'Billing Address Line 2': 'Near Park',
                'City': 'Mumbai',
                'State': 'Maharashtra',
                'Pincode': '400001',
                'Shipping Address Line 1': 'Warehouse 12, Industrial Estate',
                'Shipping Address Line 2': 'Phase 2',
                'Shipping City': 'Mumbai',
                'Shipping State': 'Maharashtra',
                'Shipping Pincode': '400001',
                'Default Discount': 5,
                'Logo URL': ''
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Customers');

        const notesSheet = XLSX.utils.aoa_to_sheet([
            ['Customer Import Notes'],
            ['Required columns', 'Customer Code, Company Name'],
            ['Meaning', 'Customer Code = external customer code, Company Name = trade name/company, Contact Person = the person to contact (optional)'],
            ['Optional columns', 'GSTIN, Mobile, Email, Billing/Shipping address columns, Default Discount, Logo URL'],
            ['Accepted source formats', 'This importer also accepts Customer Name, Company Trade Name, BP Code, BP Name and related SAP-style columns']
        ]);
        XLSX.utils.book_append_sheet(workbook, notesSheet, 'Instructions');

        // Set column widths
        worksheet['!cols'] = [
            { wch: 15 }, { wch: 28 }, { wch: 20 }, { wch: 20 }, { wch: 15 }, { wch: 25 },
            { wch: 25 }, { wch: 20 }, { wch: 15 }, { wch: 15 }, { wch: 10 },
            { wch: 28 }, { wch: 20 }, { wch: 15 }, { wch: 15 }, { wch: 10 },
            { wch: 15 }, { wch: 40 }
        ];
        notesSheet['!cols'] = [{ wch: 24 }, { wch: 120 }];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=customer_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Import Product Attributes from Excel/CSV
const importAttributes = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            success: 0,
            failed: 0,
            errors: []
        };

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                // Map columns
                const attrData = {
                    productCode: row['Product Code'] || row['productCode'],
                    attributeCode: row['Attribute Code'] || row['attributeCode'],
                    attributeValue: row['Attribute Value'] || row['attributeValue']
                };

                // Validate required fields
                if (!attrData.productCode || !attrData.attributeCode || !attrData.attributeValue) {
                    throw new Error('Missing required fields: Product Code, Attribute Code, or Attribute Value');
                }

                // Upsert logic: Update if (productCode + attributeCode) match, otherwise create
                await ProductAttribute.findOneAndUpdate(
                    { productCode: attrData.productCode, attributeCode: attrData.attributeCode },
                    { attributeValue: attrData.attributeValue },
                    { upsert: true, new: true }
                );

                results.success++;
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.status(200).json({
            message: `Import completed. ${results.success} attributes imported, ${results.failed} failed.`,
            ...results
        });
    } catch (error) {
        console.error('Import error:', error);
        res.status(500).json({ message: error.message || 'Error importing attributes' });
    }
};

// Import Attribute Master Definitions
const importAttributeMaster = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const { mgr3Id } = req.body;
        const results = {
            success: 0,
            failed: 0,
            errors: []
        };

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                // Map columns
                const attrData = {
                    code: row['Attribute Code'] || row['attributeCode'] || row['Code'],
                    description: row['Description'] || row['description'],
                    status: row['Status'] || row['status'] || 'Active'
                };

                // Validate required fields
                if (!attrData.code || !attrData.description) {
                    throw new Error('Missing required fields: Attribute Code or Description');
                }

                let targetMgr3Id = mgr3Id;

                // An MGR code in the row (MGR1 to MGR5) names the MGR the attribute belongs to
                const level = [1, 2, 3, 4, 5].find((n) => row[`MGR${n} Code`] || row[`mgr${n}Code`]);
                if (level) {
                    const mgrCode = row[`MGR${level} Code`] || row[`mgr${level}Code`];
                    const mgr = await MGR.findOne({ code: mgrCode, mgrType: `MGR${level}` });
                    if (!mgr) throw new Error(`MGR${level} code "${mgrCode}" was not found`);
                    targetMgr3Id = mgr._id;
                }

                if (!targetMgr3Id) {
                    throw new Error('Missing MGR. Choose one on the screen or fill in one of the MGR1 Code to MGR5 Code columns.');
                }

                // Upsert logic: Update if (mgr3Id + code) match, otherwise create
                await Attribute.findOneAndUpdate(
                    { mgr3Id: targetMgr3Id, code: attrData.code },
                    { description: attrData.description, status: attrData.status },
                    { upsert: true, new: true }
                );

                results.success++;
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.status(200).json({
            message: `Import completed. ${results.success} attributes imported, ${results.failed} failed.`,
            ...results
        });
    } catch (error) {
        console.error('Import error:', error);
        res.status(500).json({ message: error.message || 'Error importing attribute definitions' });
    }
};

// Generate Attribute Template
const getAttributeTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Product Code': 'PROD001',
                'Attribute Code': 'COLOR',
                'Attribute Value': 'Red'
            },
            {
                'Product Code': 'PROD001',
                'Attribute Code': 'SIZE',
                'Attribute Value': 'XL'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Attributes');

        // Set column widths
        worksheet['!cols'] = [
            { wch: 15 }, { wch: 20 }, { wch: 30 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=attribute_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Generate Attribute Master Template
const getAttributeMasterTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'MGR1 Code': 'MGR-001',
                'MGR2 Code': '',
                'MGR3 Code': '',
                'MGR4 Code': '',
                'MGR5 Code': '',
                'Attribute Code': 'COLOR',
                'Description': 'Product Color',
                'Status': 'Active'
            },
            {
                'MGR1 Code': '',
                'MGR2 Code': '',
                'MGR3 Code': 'MGR-003',
                'MGR4 Code': '',
                'MGR5 Code': '',
                'Attribute Code': 'SIZE',
                'Description': 'Product Size',
                'Status': 'Active'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Attribute Master');

        // Set column widths
        worksheet['!cols'] = [
            { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 20 }, { wch: 30 }, { wch: 12 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=attribute_master_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

const parseDateValue = (val) => {
    if (!val) return null;
    if (typeof val === 'number' && Number.isFinite(val)) {
        return excelSerialDateToDate(val);
    }
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    return parseDateText(val);
};

const importWarranties = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const Asset = require('../models/Asset');
        const Warranty = require('../models/Warranty');
        const Product = require('../models/Product');

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            imported: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;
        // New assets and warranties belong to the branch selected in the header.
        const activeBranchId = req.user?.activeBranchId || null;

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const customerLookup = cleanCellValue(row['Customer Code'] || row['Customer Name'] || row.customerId || row.customer);
                const productLookup = cleanCellValue(row['Product Code'] || row['Product Name'] || row.productId || row.product);
                const serialNumber = cleanCellValue(row['Serial Number'] || row.serialNumber || row.serial);
                const purchaseDateVal = row['Purchase Date'] || row.purchaseDate;
                const expiryDateVal = row['Expiry Date'] || row.expiryDate;
                const status = cleanCellValue(row.Status || row.status || 'Active');

                if (!customerLookup || !productLookup || !serialNumber || !purchaseDateVal || !expiryDateVal) {
                    throw new Error('Missing required fields: Customer Code/Name, Product Code/Name, Serial Number, Purchase Date, or Expiry Date');
                }

                // 1. Resolve Customer
                const customer = await findCustomerByLookup(customerLookup);
                if (!customer) {
                    throw new Error(`Customer not found for: "${customerLookup}"`);
                }

                // 2. Resolve Product
                const exactProd = buildExactRegex(productLookup);
                const product = await Product.findOne({
                    companyId,
                    $or: [
                        { productCode: exactProd },
                        { productName: exactProd }
                    ]
                });
                if (!product) {
                    throw new Error(`Product not found for: "${productLookup}"`);
                }

                const purchaseDate = parseDateValue(purchaseDateVal);
                const expiryDate = parseDateValue(expiryDateVal);
                if (!purchaseDate) throw new Error(`Invalid Purchase Date: "${purchaseDateVal}"`);
                if (!expiryDate) throw new Error(`Invalid Expiry Date: "${expiryDateVal}"`);

                // 3. Asset Handling (duplicate serial number -> reuse/update)
                let asset = await Asset.findOne({ companyId, serialNumber: buildExactRegex(serialNumber) });
                if (asset) {
                    // Update asset relations if they changed
                    asset.customerId = customer._id;
                    asset.productId = product._id;
                    asset.installationDate = purchaseDate;
                    await asset.save();
                } else {
                    asset = await Asset.create({
                        companyId,
                        customerId: customer._id,
                        branchId: activeBranchId,
                        productId: product._id,
                        serialNumber,
                        installationDate: purchaseDate
                    });
                }

                // 4. Warranty Handling (duplicate serial number -> update warranty)
                let warranty = await Warranty.findOne({ companyId, serialNumber: buildExactRegex(serialNumber) });
                if (warranty) {
                    warranty.customerId = customer._id;
                    warranty.productId = product._id;
                    warranty.assetId = asset._id;
                    warranty.purchaseDate = purchaseDate;
                    warranty.expiryDate = expiryDate;
                    warranty.status = status;
                    await warranty.save();
                    results.updated++;
                } else {
                    await Warranty.create({
                        companyId,
                        customerId: customer._id,
                        branchId: activeBranchId,
                        productId: product._id,
                        assetId: asset._id,
                        serialNumber,
                        purchaseDate,
                        expiryDate,
                        status
                    });
                    results.imported++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            success: results.failed === 0,
            ...results
        });
    } catch (error) {
        console.error('Import warranties error:', error);
        res.status(500).json({ message: error.message || 'Error importing warranties', errors: [error.message] });
    }
};

const importAmcs = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const AMC = require('../models/AMC');

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            imported: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const customerLookup = cleanCellValue(row['Customer Code'] || row['Customer Name'] || row.customerId || row.customer);
                const contractNo = cleanCellValue(row['Contract Number'] || row['Contract No'] || row.contractNo || row.contractNumber);
                const startDateVal = row['Start Date'] || row.startDate;
                const endDateVal = row['End Date'] || row.endDate;
                const visitsAllowed = toSafeNumber(row['Allowed Visits'] || row['Visits Allowed'] || row.visitsAllowed, 4);
                const amount = toSafeNumber(row['Amount'] || row.amount || row.price, 0);
                const status = cleanCellValue(row.Status || row.status || 'Active');

                if (!customerLookup || !contractNo || !startDateVal || !endDateVal) {
                    throw new Error('Missing required fields: Customer Code/Name, Contract Number, Start Date, or End Date');
                }

                // 1. Resolve Customer
                const customer = await findCustomerByLookup(customerLookup);
                if (!customer) {
                    throw new Error(`Customer not found for: "${customerLookup}"`);
                }

                const startDate = parseDateValue(startDateVal);
                const endDate = parseDateValue(endDateVal);
                if (!startDate) throw new Error(`Invalid Start Date: "${startDateVal}"`);
                if (!endDate) throw new Error(`Invalid End Date: "${endDateVal}"`);

                // 2. AMC Handling (duplicate contract No -> update existing)
                let amc = await AMC.findOne({ companyId, contractNo: buildExactRegex(contractNo) });
                if (amc) {
                    amc.customerId = customer._id;
                    amc.startDate = startDate;
                    amc.endDate = endDate;
                    amc.visitsAllowed = visitsAllowed;
                    amc.amount = amount;
                    amc.status = status;
                    await amc.save();
                    results.updated++;
                } else {
                    await AMC.create({
                        companyId,
                        customerId: customer._id,
                        contractNo,
                        startDate,
                        endDate,
                        visitsAllowed,
                        visitsUsed: 0,
                        amount,
                        status
                    });
                    results.imported++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            success: results.failed === 0,
            ...results
        });
    } catch (error) {
        console.error('Import amcs error:', error);
        res.status(500).json({ message: error.message || 'Error importing AMCs', errors: [error.message] });
    }
};

const getWarrantyTemplate = async (req, res) => {
    try {
        const Customer = require('../models/Customer');
        const Product = require('../models/Product');
        const [customer, product] = await Promise.all([
            Customer.findOne().sort({ createdAt: 1 }),
            Product.findOne().sort({ createdAt: 1 })
        ]);

        const templateData = [
            {
                'Customer Code': customer?.externalCode || customer?.customerName || 'CUST001',
                'Product Code': product?.productCode || 'PROD001',
                'Serial Number': 'SN-GEN-908123',
                'Purchase Date': '2025-04-01',
                'Expiry Date': '2027-03-31',
                'Status': 'Active'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Warranties');

        worksheet['!cols'] = [
            { wch: 18 }, { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=warranty_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

const getAmcTemplate = async (req, res) => {
    try {
        const Customer = require('../models/Customer');
        const customer = await Customer.findOne().sort({ createdAt: 1 });

        const templateData = [
            {
                'Customer Code': customer?.externalCode || customer?.customerName || 'CUST001',
                'Contract Number': 'AMC-2025-9012',
                'Start Date': '2025-04-01',
                'End Date': '2026-03-31',
                'Allowed Visits': 4,
                'Amount': 15000,
                'Status': 'Active'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'AMCs');

        worksheet['!cols'] = [
            { wch: 18 }, { wch: 18 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 12 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=amc_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

const generateTicketNumberForImport = async (companyId) => {
    const Counter = require('../models/Counter');
    const year = new Date().getFullYear();
    const prefix = 'CSM';
    const counter = await Counter.findOneAndUpdate(
        { type: 'ticket', companyId: companyId || null, prefix, year },
        { $inc: { seq: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    const seqStr = counter.seq.toString().padStart(4, '0');
    return `${prefix}-${year}-${seqStr}`;
};

const importTickets = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const Ticket = require('../models/Ticket');
        const TicketCategory = require('../models/TicketCategory');
        const TicketType = require('../models/TicketType');
        const Priority = require('../models/Priority');
        const Asset = require('../models/Asset');
        const Product = require('../models/Product');

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            imported: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;
        // Assets registered from a ticket row belong to the branch selected in the header.
        const activeBranchId = req.user?.activeBranchId || null;

        // Pre-fetch/create default categories, types, priorities to speed things up
        const defaultCategory = await TicketCategory.findOne({ companyId }) || await TicketCategory.create({ companyId, name: 'General', description: 'General Tickets' });
        const defaultType = await TicketType.findOne({ companyId }) || await TicketType.create({ companyId, name: 'Incident', description: 'Incident Reports' });
        const defaultPriority = await Priority.findOne({ companyId }) || await Priority.create({ companyId, name: 'Medium', responseSlaHours: 4, resolutionSlaHours: 24, color: '#3b82f6' });

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const ticketNoInput = cleanCellValue(row['Ticket No'] || row['Ticket Number'] || row.ticketNo || row.ticketNumber);
                const customerLookup = cleanCellValue(row['Customer Code'] || row['Customer Name'] || row.customerId || row.customer);
                const productLookup = cleanCellValue(row['Product Code'] || row['Product Name'] || row.productId || row.product);
                const serialNumber = cleanCellValue(row['Product Serial No.'] || row['Product Serial No'] || row['Serial Number'] || row.serialNumber || row.serial);
                const issueTitle = cleanCellValue(row['Issue Title'] || row.issueTitle || row.title || row.subject || row['Subject']);
                const description = cleanCellValue(row['Description'] || row.description || '');
                const priorityName = cleanCellValue(row['Priority'] || row.priority);
                const categoryName = cleanCellValue(row['Category'] || row.category);
                const typeName = cleanCellValue(row['Ticket Type'] || row['Type'] || row.type);
                const status = cleanCellValue(row['Status'] || row.status || 'Open');
                const issueDateVal = row['Issue Date'] || row['Created At'] || row.issueDate || row.createdAt;

                if (!customerLookup || !issueTitle) {
                    throw new Error('Missing required fields: Customer Code/Name or Issue Title');
                }
                // A ticket is closed only from its Service Visit (ticketController CLOSE_VIA_SERVICE_VISIT).
                if (String(status).toLowerCase() === 'closed') {
                    throw new Error('A ticket cannot be imported as Closed: tickets are closed only from their Service Visit. Import it as Resolved or Open.');
                }

                // 1. Resolve Customer
                const customer = await findCustomerByLookup(customerLookup);
                if (!customer) {
                    throw new Error(`Customer not found for: "${customerLookup}"`);
                }

                // 2. Resolve Product (optional)
                let product = null;
                if (productLookup) {
                    const exactProd = buildExactRegex(productLookup);
                    product = await Product.findOne({
                        companyId,
                        $or: [
                            { productCode: exactProd },
                            { productName: exactProd }
                        ]
                    });
                    if (!product) {
                        throw new Error(`Product not found for: "${productLookup}"`);
                    }
                }

                // 3. Resolve or Create Asset (optional)
                let asset = null;
                if (serialNumber) {
                    const exactSerial = buildExactRegex(serialNumber);
                    asset = await Asset.findOne({ companyId, serialNumber: exactSerial });
                    if (!asset) {
                        // Create asset dynamically
                        if (!product) {
                            throw new Error(`Product Code/Name is required to register new Serial Number: "${serialNumber}"`);
                        }
                        asset = await Asset.create({
                            companyId,
                            customerId: customer._id,
                            branchId: activeBranchId,
                            productId: product._id,
                            serialNumber,
                            installationDate: parseDateValue(issueDateVal) || new Date()
                        });
                    } else {
                        // If product/customer are not specified, autofill from the existing asset
                        if (!product) {
                            product = await Product.findById(asset.productId);
                        }
                    }
                }

                // 4. Resolve Priority
                let priorityObj = defaultPriority;
                if (priorityName) {
                    priorityObj = await Priority.findOne({ companyId, name: buildExactRegex(priorityName) });
                    if (!priorityObj) {
                        priorityObj = await Priority.create({
                            companyId,
                            name: priorityName,
                            responseSlaHours: 4,
                            resolutionSlaHours: 24,
                            color: '#3b82f6'
                        });
                    }
                }

                // 5. Resolve Category
                let categoryObj = defaultCategory;
                if (categoryName) {
                    categoryObj = await TicketCategory.findOne({ companyId, name: buildExactRegex(categoryName) });
                    if (!categoryObj) {
                        categoryObj = await TicketCategory.create({
                            companyId,
                            name: categoryName,
                            description: `Created during tickets import`
                        });
                    }
                }

                // 6. Resolve Type
                let typeObj = defaultType;
                if (typeName) {
                    typeObj = await TicketType.findOne({ companyId, name: buildExactRegex(typeName) });
                    if (!typeObj) {
                        typeObj = await TicketType.create({
                            companyId,
                            name: typeName,
                            description: `Created during tickets import`
                        });
                    }
                }

                // 7. Resolve Issue Date
                const createdAt = parseDateValue(issueDateVal) || new Date();

                // Calculate SLAs
                const responseDue = new Date(createdAt.getTime() + priorityObj.responseSlaHours * 60 * 60 * 1000);
                const resolutionDue = new Date(createdAt.getTime() + priorityObj.resolutionSlaHours * 60 * 60 * 1000);

                // 8. Generate Ticket No
                let ticketNo = ticketNoInput;
                if (!ticketNo) {
                    ticketNo = await generateTicketNumberForImport(companyId);
                } else {
                    // Check if ticket number is unique for this company
                    const existingTicket = await Ticket.findOne({ companyId, ticketNo: buildExactRegex(ticketNo) }).setOptions({ bypassBranch: true });
                    if (existingTicket) {
                        throw new Error(`Ticket No "${ticketNo}" already exists`);
                    }
                }

                const contactPhone = cleanCellValue(row['Contact Phone *'] || row['Contact Phone'] || row['Mobile Number'] || row['Mobile No'] || row.contactPhone || row.mobileNumber || row.mobile || customer?.mobile || '');
                const contactAlternatePhone = cleanCellValue(row['Alternate Mobile Number'] || row['Alternate Phone'] || row.contactAlternatePhone || row.alternateMobile || '');

                if (!contactPhone || !/^\d{10}$/.test(String(contactPhone).trim())) {
                    throw new Error(`Contact Phone / Mobile Number is mandatory and must be a valid 10-digit number. (Got: "${contactPhone || 'blank'}")`);
                }

                // Pincode is mandatory on a ticket (as on the ticket form): the sheet's Pincode
                // column, else the pincode of the customer in Customer Master.
                const pincode = cleanCellValue(row['Pincode'] || row['Pin Code'] || row['PIN Code'] || row['Postal Code'] || row.pincode || row.pinCode || customer?.billingAddress?.pincode || customer?.pincode || '');
                if (!pincode) {
                    throw new Error('Pincode is mandatory: fill the Pincode column, or the pincode of this customer in Customer Master.');
                }

                // Create the ticket
                const ticketData = {
                    companyId,
                    ticketNo,
                    customerId: customer._id,
                    contactPhone,
                    contactAlternatePhone,
                    pincode,
                    productId: product ? product._id : null,
                    assetId: asset ? asset._id : null,
                    issueTitle,
                    description,
                    categoryId: categoryObj ? categoryObj._id : null,
                    typeId: typeObj ? typeObj._id : null,
                    priorityId: priorityObj._id,
                    status,
                    source: 'Excel Import',
                    createdAt,
                    updatedAt: createdAt,
                    slaResponseDue: responseDue,
                    slaResolutionDue: resolutionDue,
                    timeline: [{
                        activityType: 'Created',
                        description: 'Ticket imported from Excel',
                        performedBy: req.user?.id,
                        createdAt
                    }]
                };

                await Ticket.create(ticketData);
                results.imported++;
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            success: results.failed === 0,
            ...results
        });
    } catch (error) {
        console.error('Import tickets error:', error);
        res.status(500).json({ message: error.message || 'Error importing tickets', errors: [error.message] });
    }
};

const getTicketTemplate = async (req, res) => {
    try {
        const Customer = require('../models/Customer');
        const Product = require('../models/Product');
        const [customer, product] = await Promise.all([
            Customer.findOne().sort({ createdAt: 1 }),
            Product.findOne().sort({ createdAt: 1 })
        ]);

        const templateData = [
            {
                'Ticket No': 'CSM-2026-0001',
                'Customer Code': customer?.externalCode || customer?.customerName || 'CUST001',
                'Contact Phone *': customer?.mobile || '9876543210',
                'Alternate Mobile Number': '9876543211',
                'Pincode': customer?.billingAddress?.pincode || customer?.pincode || '403001',
                'Product Code': product?.productCode || 'PROD001',
                'Product Serial No.': 'SN-GEN-908123',
                'Issue Title': 'Hose leakage at joint',
                'Description': 'Customer reported heavy leakage in the Brass Hose Connector after 10 days of use.',
                'Priority': 'Medium',
                'Status': 'Open',
                'Issue Date': '2026-06-30'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Tickets');

        worksheet['!cols'] = [
            { wch: 15 }, { wch: 18 }, { wch: 15 }, { wch: 22 }, { wch: 10 }, { wch: 15 }, { wch: 18 },
            { wch: 25 }, { wch: 45 }, { wch: 10 }, { wch: 10 }, { wch: 12 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=ticket_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Vendor Imports
const importVendors = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const existingVendors = await Vendor.find({ companyId }).lean();
        const vendorNameMap = new Map();
        existingVendors.forEach(v => {
            if (v.name) {
                vendorNameMap.set(v.name.trim().toLowerCase(), v);
            }
        });

        const bulkOps = [];

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const rawName = pickFirstNonEmpty(row['Vendor Name'], row.vendorName, row['Name'], row['Company Name'], row.name);
                const name = rawName ? String(rawName).trim() : '';

                const vendorData = {
                    name: name,
                    contactPerson: pickFirstNonEmpty(row['Contact Person'], row.contactPerson, row['Contact'], row['Person']) || '',
                    phone: pickFirstNonEmpty(row['Phone'], row.phone, row['Mobile'], row['Mobile Phone'], row['Telephone']) || '',
                    email: pickFirstNonEmpty(row['Email'], row.email, row['E-Mail']) || '',
                    address: pickFirstNonEmpty(row['Address'], row.address, row['Street'], row['Location']) || '',
                    gstin: pickFirstNonEmpty(row['GSTIN'], row.gstin, row['GST No'], row['GST Number']) || '',
                    isActive: typeof row['Active'] !== 'undefined' ? toBoolean(row['Active']) : (typeof row['IsActive'] !== 'undefined' ? toBoolean(row['IsActive']) : true),
                    companyId: companyId
                };

                const existing = name ? vendorNameMap.get(name.toLowerCase()) : null;
                if (existing) {
                    bulkOps.push({
                        updateOne: {
                            filter: { _id: existing._id },
                            update: { $set: vendorData }
                        }
                    });
                    results.updated++;
                } else {
                    bulkOps.push({
                        insertOne: {
                            document: vendorData
                        }
                    });
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        if (bulkOps.length > 0) {
            await Vendor.bulkWrite(bulkOps, { ordered: false });
        }

        res.json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            success: results.created + results.updated,
            created: results.created,
            updated: results.updated,
            failed: results.failed,
            skipped: results.skipped,
            errors: results.errors
        });
    } catch (error) {
        console.error('Import vendors error:', error);
        res.status(500).json({ message: error.message || 'Error importing vendors', errors: [error.message] });
    }
};

const getVendorTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Vendor Name': 'Acme Corporation',
                'Contact Person': 'Jane Smith',
                'Phone': '9876543210',
                'Email': 'jane@acme.com',
                'Address': '456 Industrial Road, Phase 1, Mumbai',
                'GSTIN': '27AABCU9603R1ZM',
                'Active': 'TRUE'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Vendors');

        worksheet['!cols'] = [
            { wch: 25 }, { wch: 20 }, { wch: 15 }, { wch: 25 }, { wch: 40 }, { wch: 20 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=vendors_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Price Book Imports
const importPriceBooks = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasBookName = cleanHeaders.some(h => [
            'book name', 'bookname', 'name', 'pricebook name', 'pricebookname'
        ].includes(h));
        
        if (!hasBookName) {
            return res.status(400).json({
                message: `Missing required column headers. Book Name is required.`,
                errors: [`The sheet must contain a column for Book Name.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const existingBooks = await PriceBook.find({ companyId }).lean();
        const priceBookMap = new Map();
        existingBooks.forEach(pb => {
            if (pb.name) {
                priceBookMap.set(pb.name.trim().toLowerCase(), pb);
            }
        });

        const bulkOps = [];

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const name = pickFirstNonEmpty(row['Book Name'], row.bookName, row['Name'], row['PriceBook Name'], row.name);
                
                if (!name) {
                    throw new Error('Book Name is required');
                }

                const rawType = pickFirstNonEmpty(row['Book Type'], row.bookType, row['Type'], row.type) || 'Standard';
                let type = 'Standard';
                const validTypes = ['Standard', 'Customer', 'Region', 'Dealer', 'Project', 'Contract', 'Promotional', 'Opportunity'];
                const matchedType = validTypes.find(t => t.toLowerCase() === rawType.toLowerCase());
                if (matchedType) {
                    type = matchedType;
                } else {
                    throw new Error(`Invalid Book Type: '${rawType}'. Must be one of: ${validTypes.join(', ')}`);
                }

                const priceBookData = {
                    name: name.trim(),
                    description: pickFirstNonEmpty(row['Description'], row.description) || '',
                    type: type,
                    targetId: pickFirstNonEmpty(row['Target ID'], row.targetId, row['TargetValue'], row.target) || '',
                    currency: pickFirstNonEmpty(row['Currency'], row.currency) || 'INR',
                    isActive: typeof row['Active'] !== 'undefined' ? toBoolean(row['Active']) : (typeof row['IsActive'] !== 'undefined' ? toBoolean(row['IsActive']) : true),
                    validFrom: parseDateValue(row['Valid From'] || row.validFrom),
                    validTo: parseDateValue(row['Valid To'] || row.validTo),
                    companyId: companyId
                };

                const existing = priceBookMap.get(priceBookData.name.toLowerCase());
                if (existing) {
                    bulkOps.push({
                        updateOne: {
                            filter: { _id: existing._id },
                            update: { $set: priceBookData }
                        }
                    });
                    results.updated++;
                } else {
                    bulkOps.push({
                        insertOne: {
                            document: priceBookData
                        }
                    });
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        if (bulkOps.length > 0) {
            await PriceBook.bulkWrite(bulkOps, { ordered: false });
        }

        res.json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            success: results.created + results.updated,
            created: results.created,
            updated: results.updated,
            failed: results.failed,
            skipped: results.skipped,
            errors: results.errors
        });
    } catch (error) {
        console.error('Import price books error:', error);
        res.status(500).json({ message: error.message || 'Error importing price books', errors: [error.message] });
    }
};

const getPriceBookTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Book Name': 'Standard Retail Price Book',
                'Description': 'Base retail price book for all customers',
                'Book Type': 'Standard',
                'Target ID': '',
                'Currency': 'INR',
                'Valid From': '2026-04-01',
                'Valid To': '2027-03-31',
                'Active': 'TRUE'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'PriceBooks');

        worksheet['!cols'] = [
            { wch: 30 }, { wch: 35 }, { wch: 15 }, { wch: 15 }, { wch: 10 }, { wch: 15 }, { wch: 15 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=pricebook_import_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

// Price Book Items Imports
const importPriceBookItems = async (req, res) => {
    try {
        const { priceBookId } = req.params;
        if (!priceBookId) {
            return res.status(400).json({ message: 'Price Book ID is required' });
        }

        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const priceBook = await PriceBook.findById(priceBookId);
        if (!priceBook) {
            return res.status(404).json({ message: 'Price Book not found' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasProductCode = cleanHeaders.some(h => [
            'product code', 'productcode', 'code'
        ].includes(h));
        
        const hasPrice = cleanHeaders.some(h => [
            'price', 'custom price', 'rate', 'customprice'
        ].includes(h));

        if (!hasProductCode || !hasPrice) {
            return res.status(400).json({
                message: `Missing required column headers. Product Code and Price are required.`,
                errors: [`The sheet must contain columns for Product Code and Price.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const allProducts = await Product.find({ companyId }).select('productCode productName').lean();
        const productCodeMap = new Map();
        allProducts.forEach(p => {
            if (p.productCode) {
                productCodeMap.set(p.productCode.trim().toLowerCase(), p);
            }
        });

        const existingItems = await PriceBookItem.find({ priceBookId }).lean();
        const existingItemsMap = new Map();
        existingItems.forEach(item => {
            existingItemsMap.set(item.productId.toString(), item);
        });

        const bulkOps = [];

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const productCode = pickFirstNonEmpty(row['Product Code'], row.productCode, row['Code']);
                const priceVal = row['Price'] ?? row.price ?? row['Custom Price'] ?? row.rate ?? row.customPrice;

                if (!productCode) {
                    throw new Error('Product Code is required');
                }

                if (typeof priceVal === 'undefined' || priceVal === '') {
                    throw new Error('Price is required');
                }

                const parsedPrice = toSafeNumber(priceVal, -1);
                if (parsedPrice < 0) {
                    throw new Error(`Invalid price value: '${priceVal}'`);
                }

                const productObj = productCodeMap.get(productCode.trim().toLowerCase());
                if (!productObj) {
                    throw new Error(`Product with Code '${productCode}' not found`);
                }

                const itemData = {
                    priceBookId: priceBookId,
                    productId: productObj._id,
                    price: parsedPrice,
                    currency: pickFirstNonEmpty(row['Currency'], row.currency) || priceBook.currency || 'INR',
                    companyId: companyId
                };

                const existing = existingItemsMap.get(itemData.productId.toString());
                if (existing) {
                    bulkOps.push({
                        updateOne: {
                            filter: { _id: existing._id },
                            update: { $set: itemData }
                        }
                    });
                    results.updated++;
                } else {
                    bulkOps.push({
                        insertOne: {
                            document: itemData
                        }
                    });
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        if (bulkOps.length > 0) {
            await PriceBookItem.bulkWrite(bulkOps, { ordered: false });
        }

        res.json({
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            success: results.created + results.updated,
            created: results.created,
            updated: results.updated,
            failed: results.failed,
            skipped: results.skipped,
            errors: results.errors
        });
    } catch (error) {
        console.error('Import price book items error:', error);
        res.status(500).json({ message: error.message || 'Error importing price book items', errors: [error.message] });
    }
};

const getPriceBookItemTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Product Code': 'PROD-001',
                'Product Name': 'Example Product (Info Only)',
                'Price': 1500,
                'Currency': 'INR'
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Rates');

        worksheet['!cols'] = [
            { wch: 15 }, { wch: 30 }, { wch: 15 }, { wch: 10 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=pricebook_items_template.xlsx');
        res.send(buffer);
    } catch (error) {
        console.error('Template error:', error);
        res.status(500).json({ message: 'Error generating template' });
    }
};

const importEmployees = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasEmployeeName = cleanHeaders.some(h => ['employee name', 'employeename', 'name'].includes(h));
        if (!hasEmployeeName) {
            return res.status(400).json({
                message: `Missing required column headers. Employee Name is required.`,
                errors: [`The sheet must contain a column for Employee Name.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        // Fetch existing branches for company to perform Location -> Branch matching
        const existingBranches = await Branch.find({ companyId }).lean();
        const norm = (s) => s ? String(s).trim().toLowerCase().replace(/[^a-z0-9]/g, '') : '';

        const otherBranchObj = existingBranches.find(b => norm(b.name) === 'other' || norm(b.code) === 'oth' || norm(b.code) === 'other') || null;

        const findMatchingBranch = (locationStr) => {
            if (!locationStr) return otherBranchObj;
            const normLoc = norm(locationStr);
            if (!normLoc) return otherBranchObj;

            for (const b of existingBranches) {
                const normName = norm(b.name);
                const normCode = norm(b.code);
                const normPrefix = norm(b.branchPrefix);
                const normCity = norm(b.city);

                if (normLoc === normName || normLoc === normCode || normLoc === normPrefix || (normCity && normLoc === normCity)) {
                    return b;
                }
                if (
                    (normLoc === 'usgaon' && normName === 'usgoan') ||
                    (normLoc === 'usgoan' && normName === 'usgaon') ||
                    (normLoc === 'ullaria' && normName === 'ularia') ||
                    (normLoc === 'ularia' && normName === 'ullaria')
                ) {
                    return b;
                }
            }
            return otherBranchObj;
        };

        const existingEmployees = await EmployeeProfile.find({ companyId }).lean();
        const employeeNameMap = new Map();
        existingEmployees.forEach(e => {
            if (e.name) {
                employeeNameMap.set(e.name.trim().toLowerCase(), e);
            }
        });

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const name = pickFirstNonEmpty(row['Employee Name'], row.employeeName, row['Name'], row.name);
                if (!name) {
                    throw new Error('Employee Name is required');
                }

                const empCode = pickFirstNonEmpty(row['Employee code'], row['Employee Code'], row.employeeCode, row['EMP Code'], row.empCode, row['Emp Code']);
                const email = pickFirstNonEmpty(row['Email'], row['EMAIL'], row['Email ID'], row['EMAIL ID'], row['Email Id'], row['Official Email'], row['Personal Email'], row.email);
                const mobile = pickFirstNonEmpty(row['Mobile'], row['MOBILE'], row['Mobile Number'], row['MOBILE NO'], row['Mobile No.'], row['Phone'], row['PHONE'], row['Phone Number'], row['Contact'], row['CONTACT NO'], row['Contact No.'], row['Cell'], row['CONTACT'], row.mobile, row.phone);
                const locationRaw = pickFirstNonEmpty(row['Location'], row['LOCATION'], row.location, row['Branch Location'], row['Branch']);
                const pan = pickFirstNonEmpty(row['PAN'], row.pan);
                const aadhaar = pickFirstNonEmpty(row['Aadhaar'], row.aadhaar);
                const uan = pickFirstNonEmpty(row['UAN'], row.uan);
                const pfNumber = pickFirstNonEmpty(row['PF Number'], row.pfNumber);
                const esiNumber = pickFirstNonEmpty(row['ESI Number'], row.esiNumber);
                const bankName = pickFirstNonEmpty(row['Bank Name'], row.bank);
                const accountNumber = pickFirstNonEmpty(row['Account Number'], row.account);
                const ifscCode = pickFirstNonEmpty(row['IFSC Code'], row.ifsc);
                const joiningDateStr = pickFirstNonEmpty(row['Joining Date'], row.joiningDate);
                const dobStr = pickFirstNonEmpty(row['DOB'], row.dob);
                const department = pickFirstNonEmpty(row['Department'], row.dept);
                const designation = pickFirstNonEmpty(row['Designation'], row.desig);
                const workerType = pickFirstNonEmpty(row['Worker Type'], row.workerType) || 'PERMANENT WORKER';
                const employeeType = pickFirstNonEmpty(row['Employee Type'], row.employeeType) || 'ONSITE';
                const status = pickFirstNonEmpty(row['Status'], row.status) || 'Active';

                // DD.MMM.YY (as exported), DD.MM.YYYY, ISO text or an Excel date.
                const joiningDate = parseDateValue(joiningDateStr) || new Date();
                const dob = parseDateValue(dobStr);

                const basic = toSafeNumber(row['Basic Salary'] || row.basic, 0);
                const hra = toSafeNumber(row['HRA'] || row.hra, 0);
                const da = toSafeNumber(row['DA'] || row.da, 0);
                const specialAllowance = toSafeNumber(row['Special Allowance'] || row.specialAllowance, 0);

                const matchedBranch = findMatchingBranch(locationRaw);
                const locationStr = locationRaw ? String(locationRaw).trim() : '';

                const empData = {
                    employeeId: empCode || undefined,
                    externalEmployeeCode: empCode || '',
                    name,
                    email,
                    mobile,
                    phone: mobile,
                    contactNumber: mobile,
                    location: locationStr,
                    branchId: matchedBranch ? matchedBranch._id : null,
                    assignedBranches: matchedBranch ? [matchedBranch._id] : [],
                    branchPrefix: matchedBranch ? matchedBranch.branchPrefix : null,
                    pan,
                    aadhaar,
                    uan,
                    pfNumber,
                    esiNumber,
                    bankName,
                    accountNumber,
                    ifscCode,
                    joiningDate,
                    dob,
                    department,
                    designation,
                    workerType,
                    employeeType,
                    status,
                    salaryStructure: {
                        basic, hra, da, specialAllowance
                    },
                    companyId
                };

                const normalizedName = name.trim().toLowerCase();
                const matched = employeeNameMap.get(normalizedName);

                if (matched) {
                    // Moving an existing employee follows the rule of Branch Transfer: a branch the user
                    // works in, recorded in the audit log (services/employeeBranchService.js). A refused
                    // row fails with the reason.
                    const { checkEmployeeBranchChange, recordEmployeeBranchChange } = require('../services/employeeBranchService');
                    const branchChange = await checkEmployeeBranchChange({
                        user: req.user,
                        companyId,
                        current: matched,
                        next: { branchId: empData.branchId, assignedBranches: empData.assignedBranches }
                    });
                    await EmployeeProfile.findByIdAndUpdate(matched._id, empData);
                    if (branchChange.changed) {
                        await recordEmployeeBranchChange({ user: req.user, companyId, employee: matched, change: branchChange, via: 'Employee import (API)' });
                    }
                    results.updated++;
                } else {
                    await EmployeeProfile.create(empData);
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        // Auto-sync imported employees with designation "Service Engineer" to Engineers Master
        try {
            const { syncAllEngineers } = require('../services/engineerSyncService');
            await syncAllEngineers(companyId);
        } catch (syncErr) {
            console.error('Error auto-syncing engineers during import:', syncErr);
        }

        // Auto-sync user accounts for imported employees
        try {
            const { syncUsersForExistingEmployees } = require('../services/employeeUserService');
            await syncUsersForExistingEmployees(companyId);
        } catch (userSyncErr) {
            console.error('Error auto-syncing users during employee import:', userSyncErr);
        }

        // Every employee is also a customer in Customer Master
        try {
            const { syncCustomersForExistingEmployees } = require('../services/employeeCustomerService');
            await syncCustomersForExistingEmployees(companyId);
        } catch (customerSyncErr) {
            console.error('Error creating customers for imported employees:', customerSyncErr);
        }

        res.json({
            message: `Import processed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            results
        });
    } catch (err) {
        console.error('Import employees error:', err);
        res.status(500).json({ message: 'Error processing employee import' });
    }
};

const getEmployeeTemplate = async (req, res) => {
    try {
        const XLSX = require('xlsx');

        const templateData = [
            {
                'EMP Code': 'EMP1001',
                'Employee Name': 'John Doe',
                'Email': 'john.doe@example.com',
                'Mobile': '9876543210',
                'PAN': 'ABCDE1234F',
                'Aadhaar': '123456789012',
                'UAN': '100123456789',
                'PF Number': 'MH/BAN/0012345/000/0001234',
                'ESI Number': '31000000000000001',
                'Bank Name': 'HDFC Bank',
                'Account Number': '50100123456789',
                'IFSC Code': 'HDFC0001234',
                'Joining Date': '2025-01-15',
                'DOB': '1990-05-20',
                'Department': 'Sales',
                'Designation': 'Sales Executive',
                'Worker Type': 'PERMANENT WORKER',
                'Employee Type': 'ONSITE',
                'Status': 'Active',
                'Basic Salary': 25000,
                'HRA': 10000,
                'DA': 5000,
                'Special Allowance': 5000
            }
        ];

        const worksheet = XLSX.utils.json_to_sheet(templateData);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Employees');

        worksheet['!cols'] = [
            { wch: 15 }, { wch: 25 }, { wch: 25 }, { wch: 15 },
            { wch: 15 }, { wch: 16 }, { wch: 16 }, { wch: 25 },
            { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 15 },
            { wch: 15 }, { wch: 15 }, { wch: 20 }, { wch: 20 },
            { wch: 20 }, { wch: 15 }, { wch: 10 }, { wch: 15 },
            { wch: 12 }, { wch: 12 }, { wch: 18 }
        ];

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=employee_import_template.xlsx');
        res.send(buffer);
    } catch (err) {
        console.error('Error in getEmployeeTemplate:', err);
        res.status(500).json({ success: false, message: 'Error generating employee import template', error: err.message });
    }
};


const importContacts = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasContactName = cleanHeaders.some(h => ['contact name', 'contactname', 'name'].includes(h));
        if (!hasContactName) {
            return res.status(400).json({
                message: `Missing required column headers. Contact Name is required.`,
                errors: [`The sheet must contain a column for Contact Name.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const existingContacts = await Contact.find({ companyId }).lean();
        const contactNameMap = new Map();
        existingContacts.forEach(c => {
            if (c.contactName) {
                contactNameMap.set(c.contactName.trim().toLowerCase(), c);
            }
        });

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const contactName = pickFirstNonEmpty(row['Contact Name'], row.contactName, row['Name'], row.name);
                if (!contactName) {
                    throw new Error('Contact Name is required');
                }

                const contactIdVal = pickFirstNonEmpty(row['Contact ID'], row.contactId) || '';
                const company = pickFirstNonEmpty(row['Company'], row.company) || '';
                const email = pickFirstNonEmpty(row['Email'], row.email) || '';
                const phone = pickFirstNonEmpty(row['Phone'], row.phone) || '';
                const designation = pickFirstNonEmpty(row['Designation'], row.designation) || '';
                const customerType = pickFirstNonEmpty(row['Customer Type'], row.customerType) || '';
                const notes = pickFirstNonEmpty(row['Notes'], row.notes) || '';

                const contactData = {
                    contactId: contactIdVal,
                    contactName,
                    company,
                    email,
                    phone,
                    designation,
                    customerType,
                    notes,
                    companyId
                };

                const normalizedName = contactName.trim().toLowerCase();
                const matched = contactNameMap.get(normalizedName);

                if (matched) {
                    await Contact.findByIdAndUpdate(matched._id, contactData);
                    results.updated++;
                } else {
                    await Contact.create(contactData);
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            message: `Import processed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            results
        });
    } catch (err) {
        console.error('Import contacts error:', err);
        res.status(500).json({ message: 'Error processing contact import' });
    }
};

const getContactTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Contact Name': 'Alice Smith',
                'Contact ID': 'CON-001',
                'Company': 'Acme Corporation',
                'Email': 'alice@example.com',
                'Phone': '9876543210',
                'Designation': 'Procurement Head',
                'Customer Type': 'Prospect',
                'Notes': 'Interested in cloud migrations'
            }
        ];

        const ws = XLSX.utils.json_to_sheet(templateData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Contacts Template');

        const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Contacts_Import_Template.xlsx');
        res.send(buffer);
    } catch (err) {
        res.status(500).json({ message: 'Error generating contact import template' });
    }
};

const importContracts = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());
        
        const hasContractNumber = cleanHeaders.some(h => ['contract number', 'contractnumber', 'contract no', 'contractno'].includes(h));
        if (!hasContractNumber) {
            return res.status(400).json({
                message: `Missing required column headers. Contract Number is required.`,
                errors: [`The sheet must contain a column for Contract Number.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const existingContracts = await Contract.find({ companyId }).lean();
        const contractNumberMap = new Map();
        existingContracts.forEach(c => {
            if (c.contractNumber) {
                contractNumberMap.set(c.contractNumber.trim().toLowerCase(), c);
            }
        });

        const existingCustomers = await Customer.find({ companyId }).lean();
        const customerNameMap = new Map();
        existingCustomers.forEach(c => {
            if (c.companyName) {
                customerNameMap.set(c.companyName.trim().toLowerCase(), c);
            }
            if (c.customerName) {
                customerNameMap.set(c.customerName.trim().toLowerCase(), c);
            }
        });

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const contractNumber = pickFirstNonEmpty(row['Contract Number'], row.contractNumber, row['Contract No'], row.contractNo);
                if (!contractNumber) {
                    throw new Error('Contract Number is required');
                }

                const title = pickFirstNonEmpty(row['Title'], row.title, row['Name'], row.name) || `Contract ${contractNumber}`;
                const customerName = pickFirstNonEmpty(row['Customer'], row.customer, row['Company'], row.company);
                if (!customerName) {
                    throw new Error('Customer Name is required');
                }

                const customerMatched = customerNameMap.get(customerName.trim().toLowerCase());
                if (!customerMatched) {
                    throw new Error(`Customer "${customerName}" not found in database`);
                }

                const startDateStr = pickFirstNonEmpty(row['Start Date'], row.startDate);
                const endDateStr = pickFirstNonEmpty(row['End Date'], row.endDate);
                if (!startDateStr || !endDateStr) {
                    throw new Error('Start Date and End Date are required');
                }

                const value = toSafeNumber(row['Value'] || row.value, 0);
                const status = pickFirstNonEmpty(row['Status'], row.status) || 'Draft';
                const category = pickFirstNonEmpty(row['Category'], row.category) || 'Sales Agreement';
                const renewalRules = pickFirstNonEmpty(row['Renewal Rules'], row.renewalRules) || 'Auto-Renew annually';

                const contractData = {
                    contractNumber,
                    title,
                    customerId: customerMatched._id,
                    startDate: new Date(startDateStr),
                    endDate: new Date(endDateStr),
                    value,
                    status,
                    category,
                    renewalRules,
                    companyId
                };

                const normalizedNo = contractNumber.trim().toLowerCase();
                const matched = contractNumberMap.get(normalizedNo);

                if (matched) {
                    await Contract.findByIdAndUpdate(matched._id, contractData);
                    results.updated++;
                } else {
                    await Contract.create(contractData);
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            message: `Import processed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            results
        });
    } catch (err) {
        console.error('Import contracts error:', err);
        res.status(500).json({ message: 'Error processing contract import' });
    }
};

const getContractTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Contract Number': 'CON-2026-101',
                'Title': 'Annual Service Agreement',
                'Customer': 'Acme Corporation',
                'Start Date': '2026-01-01',
                'End Date': '2026-12-31',
                'Value': 500000,
                'Category': 'Sales Agreement',
                'Status': 'Draft',
                'Renewal Rules': 'Auto-Renew annually'
            }
        ];

        const ws = XLSX.utils.json_to_sheet(templateData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Contracts Template');

        const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Contracts_Import_Template.xlsx');
        res.send(buffer);
    } catch (err) {
        res.status(500).json({ message: 'Error generating contract import template' });
    }
};

const importTenders = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;

        const results = {
            created: 0,
            updated: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;

        const Tender = require('../models/Tender');
        const Department = require('../models/Department');
        const User = require('../models/User');

        const existingTenders = await Tender.find({ companyId }).lean();
        const tenderNoMap = new Map();
        existingTenders.forEach(t => {
            if (t.tenderNo) {
                tenderNoMap.set(t.tenderNo.trim().toLowerCase(), t);
            }
        });

        const existingCustomers = await Customer.find({ companyId }).lean();
        const customerNameMap = new Map();
        existingCustomers.forEach(c => {
            if (c.companyName) {
                customerNameMap.set(c.companyName.trim().toLowerCase(), c);
            }
            if (c.customerName) {
                customerNameMap.set(c.customerName.trim().toLowerCase(), c);
            }
        });

        const existingDepts = await Department.find({ companyId }).lean();
        const deptNameMap = new Map();
        existingDepts.forEach(d => {
            if (d.name) {
                deptNameMap.set(d.name.trim().toLowerCase(), d);
            }
        });

        const existingUsers = await User.find({ companyId }).lean();
        const userNameMap = new Map();
        const userEmailMap = new Map();
        existingUsers.forEach(u => {
            if (u.name) userNameMap.set(u.name.trim().toLowerCase(), u);
            if (u.email) userEmailMap.set(u.email.trim().toLowerCase(), u);
        });

        const generateTenderNumber = async (companyId) => {
            const Counter = require('../models/Counter');
            const year = new Date().getFullYear();
            const prefix = 'TND';
            const counter = await Counter.findOneAndUpdate(
                { type: 'tender', companyId: companyId || null, prefix, year },
                { $inc: { seq: 1 } },
                { new: true, upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
            );
            const seqStr = counter.seq.toString().padStart(4, '0');
            return `${prefix}/${year}/${seqStr}`;
        };

        for (let i = 0; i < data.length; i++) {
            const row = data[i];
            try {
                const title = pickFirstNonEmpty(row['Tender Title'], row.title, row['Title'], row.name);
                if (!title) {
                    throw new Error('Tender Title is required');
                }

                const customerName = pickFirstNonEmpty(row['Client'], row.client, row['Customer'], row.customer, row['Company'], row.company);
                if (!customerName) {
                    throw new Error('Client / Customer Name is required');
                }

                const customerMatched = customerNameMap.get(customerName.trim().toLowerCase());
                if (!customerMatched) {
                    throw new Error(`Client "${customerName}" not found in database`);
                }

                const value = toSafeNumber(row['Value'] || row.value, 0);

                const deadlineDateStr = pickFirstNonEmpty(row['Deadline Date'], row.deadlineDate, row['Deadline'], row.deadline_date);
                if (!deadlineDateStr) {
                    throw new Error('Deadline Date is required');
                }
                const deadlineDate = new Date(deadlineDateStr);
                if (isNaN(deadlineDate.getTime())) {
                    throw new Error('Invalid Deadline Date format');
                }

                const submissionDateStr = pickFirstNonEmpty(row['Submission Date'], row.submissionDate, row['Submission'], row.submission_date);
                const submissionDate = submissionDateStr ? new Date(submissionDateStr) : undefined;
                if (submissionDate && isNaN(submissionDate.getTime())) {
                    throw new Error('Invalid Submission Date format');
                }

                const status = pickFirstNonEmpty(row['Status'], row.status) || 'Active';
                const description = pickFirstNonEmpty(row['Description'], row.description, row['Scope'], row.scope) || '';

                const deptName = pickFirstNonEmpty(row['Department'], row.department);
                let departmentId = undefined;
                if (deptName) {
                    const matchedDept = deptNameMap.get(deptName.trim().toLowerCase());
                    if (matchedDept) {
                        departmentId = matchedDept._id;
                    }
                }

                const ownerName = pickFirstNonEmpty(row['Owner'], row.owner, row['Assignee'], row.assignee);
                let ownerId = req.user?.id;
                if (ownerName) {
                    const matchedUser = userNameMap.get(ownerName.trim().toLowerCase()) || userEmailMap.get(ownerName.trim().toLowerCase());
                    if (matchedUser) {
                        ownerId = matchedUser._id;
                    }
                }

                let tenderNo = pickFirstNonEmpty(row['Tender Number'], row.tenderNo, row['Tender No'], row.tenderNo);
                
                const tenderData = {
                    title,
                    customerId: customerMatched._id,
                    value,
                    deadlineDate,
                    submissionDate,
                    status,
                    description,
                    departmentId,
                    ownerId,
                    companyId
                };

                let matchedTender = null;
                if (tenderNo) {
                    matchedTender = tenderNoMap.get(tenderNo.trim().toLowerCase());
                }

                if (matchedTender) {
                    const updatedActivities = [...(matchedTender.activities || []), {
                        userId: req.user?.id,
                        userName: req.user?.name || 'System',
                        action: 'Tender imported/updated via excel'
                    }];
                    await Tender.findByIdAndUpdate(matchedTender._id, {
                        ...tenderData,
                        activities: updatedActivities
                    });
                    results.updated++;
                } else {
                    if (!tenderNo) {
                        tenderNo = await generateTenderNumber(companyId);
                    }
                    await Tender.create({
                        ...tenderData,
                        tenderNo,
                        activities: [{
                            userId: req.user?.id,
                            userName: req.user?.name || 'System',
                            action: 'Tender imported/created via excel'
                        }]
                    });
                    results.created++;
                }
            } catch (err) {
                results.failed++;
                results.errors.push(`Row ${i + 2}: ${err.message}`);
            }
        }

        res.json({
            message: `Import processed. Created: ${results.created}, Updated: ${results.updated}, Failed: ${results.failed}`,
            results
        });
    } catch (err) {
        console.error('Import tenders error:', err);
        res.status(500).json({ message: 'Error processing tender import' });
    }
};

const getTenderTemplate = async (req, res) => {
    try {
        const templateData = [
            {
                'Tender Number': 'TND/2026/0001',
                'Tender Title': 'Gov ACC Smart Grid Upgrade',
                'Client': 'ACC Enterprises Pvt Ltd',
                'Value': 1500000,
                'Deadline Date': '2026-08-30',
                'Submission Date': '',
                'Status': 'Active',
                'Department': 'Accounts',
                'Owner': 'A Dixit',
                'Description': 'Tender for implementing smart grid sensors and control system updates.'
            }
        ];

        const ws = XLSX.utils.json_to_sheet(templateData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Tenders Template');

        const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Tenders_Import_Template.xlsx');
        res.send(buffer);
    } catch (err) {
        res.status(500).json({ message: 'Error generating tender import template' });
    }
};

const AssetHistory = require('../models/AssetHistory');
const ExcelJS = require('exceljs');
const {
    loadDivisionSegmentLookup,
    resolveDivisionSegment,
    addDivisionSegmentDropdowns
} = require('../utils/divisionSegment');

const importAssets = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const sheet = readUploadedSheet(req);
        const data = sheet.rows;


        const headers = sheet.headerRow;
        const cleanHeaders = headers.map(h => String(h || '').trim().toLowerCase());

        const hasSerial = cleanHeaders.some(h => ['serial number', 'serialnumber', 'serial', 'serial no', 'serialno', 'sn'].includes(h));

        if (!hasSerial) {
            return res.status(400).json({
                message: `Missing required column headers: The sheet must contain a 'Serial Number' column.`,
                errors: [`The sheet must contain a 'Serial Number' column.`]
            });
        }

        if (data.length === 0) {
            return res.status(400).json({ message: 'No data found in file' });
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: 0,
            failed: 0,
            errors: []
        };

        const companyId = req.user?.companyId;
        const companyFilter = companyId ? { companyId } : {};

        // Every Invoice Bulk Upload belongs to the branch selected in the header.
        // Products and MGRs remain company-wide masters; assets/customers are branch-owned.
        const activeBranchId = String(req.user?.activeBranchId || req.activeBranchId || '').trim();
        if (!/^[a-f\d]{24}$/i.test(activeBranchId)) {
            return res.status(400).json({ message: 'Select an active branch before importing invoice bulk upload data.' });
        }
        const activeBranch = await Branch.findOne({ _id: activeBranchId, ...companyFilter })
            .select('name')
            .setOptions({ bypassBranch: true })
            .lean();
        if (!activeBranch) {
            return res.status(400).json({ message: 'The selected active branch is not valid for this company.' });
        }
        const defaultLocation = String(activeBranch.name || '').trim();
        const seenSerialsInFile = new Set();

        // Division / Segment Master, loaded once for the whole file.
        const divisionSegmentLookup = await loadDivisionSegmentLookup(companyId);

        // The rows are saved in batches: the products, customers and serials a batch refers to are
        // looked up together, then the batch is written with one bulk write per collection. Each
        // row still gets the outcome it would get on its own, and a product or customer created
        // by one row is the one the rows after it use.
        const productIndex = await loadProductIndex({ companyId });
        const legacyProducts = createLegacyProductLookup(companyId);
        const customerSelect = '_id externalCode customerName companyName mobile pincode billingAddress.pincode';

        const parseAssetRow = (row) => {
            // Priority 1 Validation: Serial Number
            const rawSerial = pickFirstNonEmpty(
                row['Serial Number'], row.serialNumber, row['Serial No'], row.serialNo, row.Serial, row.serial, row.SN, row.sn, row['Serial Num'], row['Serial num']
            );

            if (!rawSerial || !String(rawSerial).trim()) {
                throw new Error('Serial Number is mandatory and missing.');
            }

            const serialNumber = String(rawSerial).trim();
            const normSerial = serialNumber.toLowerCase();

            // Check for duplicate Serial Number within the uploaded file
            if (seenSerialsInFile.has(normSerial)) {
                // Duplicate rows in a source workbook are ignored; the serial is imported once.
                return { duplicateSerial: serialNumber };
            }
            seenSerialsInFile.add(normSerial);

            // Priority 2 Validation: Product Code / Product Name
            const productCode = getFlexibleRowValue(row, 'Product Code', 'productCode', 'code', 'Code', 'ProductCode', 'Item Code', 'ItemCode');
            const productName = getFlexibleRowValue(row, 'Product Name', 'productName', 'name', 'Name', 'ProductName', 'Item Name', 'ItemName', 'Description', 'Product Description');

            if (!productCode && !productName) {
                throw new Error('Product Code or Product Name is mandatory and missing.');
            }
            const rawStatus = pickFirstNonEmpty(row.Status, row.status, 'IN_STOCK');
            const customerCodeInput = pickFirstNonEmpty(
                row['Customer Code'], row.customerCode, row['Customer External Code'], row.externalCode
            );
            const customerLookup = pickFirstNonEmpty(
                row['Customer Code'], row.customerCode, row['Customer Name'], row.customerName, row['Company Name'], row.companyName, row['Customer']
            );
            const customerNameInput = pickFirstNonEmpty(
                row['Customer Name'], row.customerName, row['Company Name'], row.companyName, row['Customer']
            );
            // Mobile is optional on the sheet: a blank value falls back to the Customer
            // Master further down. A value that is present must be a 10-digit number.
            const customerMobile = pickFirstNonEmpty(
                row['Mobile Number *'], row['Mobile Number'], row.mobileNumber, row['Mobile No'], row.mobileNo, row['Phone Number'], row.phoneNumber, row['Mobile'], row.mobile, row['Phone'], row.phone, ''
            );
            if (customerMobile && !/^\d{10}$/.test(String(customerMobile).trim())) {
                throw new Error(`Mobile Number must be a valid 10-digit number when provided. (Got: "${customerMobile}")`);
            }
            const invoiceNumber = getFlexibleRowValue(
                row, 'Invoice Ref', 'invoiceRef', 'Invoice Ref No', 'Invoice Number', 'invoiceNumber', 'Invoice No', 'Invoice'
            );
            const rawSaleDate = row['Sale Date'] || row.saleDate || row['Invoice Date'] || row.invoiceDate;
            const location = pickFirstNonEmpty(row.Location, row.location, row.Branch, row.branch, defaultLocation);
            const projectCode = getFlexibleRowValue(row, 'Project Code', 'ProjectCode', 'projectCode');
            const projectName = getFlexibleRowValue(row, 'Project Name', 'ProjectName', 'projectName');
            const rawIndicator = pickFirstNonEmpty(
                row['Indicator_Field'], row.indicator_field, row.indicatorField, row.Indicator, row.indicator, ''
            );
            const indicatorField = String(rawIndicator).trim().slice(0, 20);

            // Division_Code / Segment_Code are optional on a row, but when given they must
            // exist and the segment must belong to the division (whatever the Excel
            // dropdowns allowed).
            const divisionCodeInput = getFlexibleRowValue(row, 'Division_Code', 'Division Code', 'DivisionCode', 'Division');
            const segmentCodeInput = getFlexibleRowValue(row, 'Segment_Code', 'Segment Code', 'SegmentCode', 'Segment');
            const { division, segment } = resolveDivisionSegment(divisionSegmentLookup, {
                divisionCode: divisionCodeInput,
                segmentCode: segmentCodeInput
            });
            const divisionSegmentFields = (division || segment)
                ? { divisionId: division ? division._id : null, segmentId: segment ? segment._id : null }
                : {};

            // Map status
            let status = 'IN_STOCK';
            const normStatus = String(rawStatus).toUpperCase().replace(/[\s\-_]+/g, '');
            if (normStatus.includes('STOCK')) status = 'IN_STOCK';
            else if (normStatus.includes('ALLOCAT')) status = 'ALLOCATED';
            else if (normStatus.includes('SOLD')) status = 'SOLD';
            else if (normStatus.includes('RETURN')) status = 'RETURN';
            else if (normStatus.includes('SCRAP')) status = 'SCRAPPED';

            // Parse saleDate
            let saleDate = null;
            if (rawSaleDate) {
                if (typeof rawSaleDate === 'number' && Number.isFinite(rawSaleDate)) {
                    saleDate = excelSerialDateToDate(rawSaleDate);
                } else {
                    saleDate = parseDateValue(rawSaleDate);
                }
            }

            return {
                serialNumber, productCode, productName, status, customerCodeInput, customerLookup, customerNameInput,
                customerMobile, invoiceNumber, saleDate, location, projectCode, projectName, indicatorField, divisionSegmentFields
            };
        };

        // Resolve product. The Product Code is the identifier: when the sheet gives one
        // we match on it alone and create the product if it is new. Falling back to the
        // name would merge different codes that share one description (common in
        // switchgear registers). Name matching is used only when no code is given.
        // Products saved before tenancy carry no companyId and may be reused; another
        // company's product is never borrowed just because the code matches.
        const findProductBy = (field, value) => (
            (field === 'productCode' ? productIndex.findByCode(value) : productIndex.findByName(value))
            || legacyProducts.get(field, value)
        );

        const resolveProduct = (plan, writes) => {
            let { productCode, productName } = plan;
            let product = null;
            if (productCode) {
                product = findProductBy('productCode', productCode);
            } else if (productName) {
                product = findProductBy('productName', productName);
            }

            if (!product) {
                // Product names are unique: a new code whose description already belongs
                // to another code is rejected instead of creating a same-name product.
                const newName = productName || productCode;
                const sameName = newName ? productIndex.findDuplicate('productName', newName) : null;
                if (sameName) {
                    throw new Error(`Product Code "${productCode}" is not in Product Master and its name "${newName}" already belongs to code ${sameName.productCode}. Product names must be unique - use code ${sameName.productCode} or add the product with a distinct name first.`);
                }
                const code = productCode || 'PROD-001';
                // (companyId, productCode) is unique: a product that already has this exact code
                // is the one a create would collide with, so it is reused.
                const sameCode = productIndex.findByCode(code);
                if (sameCode && sameCode.productCode === code) {
                    product = sameCode;
                } else {
                    product = productIndex.add({
                        _id: new mongoose.Types.ObjectId(),
                        ...companyFilter,
                        productCode: code,
                        productName: productName || productCode || 'General Product',
                        hsnCode: 'N/A',
                        gstPercentage: 18,
                        basePrice: 0,
                        mrp: 0,
                        uom: 'Nos',
                        status: 'Active',
                        updatedAt: new Date()
                    });
                    writes.newProducts.push(product);
                }
            }

            if (product) {
                if (productName && productName.trim() !== '') {
                    if (!product.productName || product.productName === product.productCode || product.productName === 'General Product' || product.productName.trim().toLowerCase() !== productName.trim().toLowerCase()) {
                        // Keep the stored name when the sheet's name is already used by another product.
                        const nameTaken = productIndex.findDuplicate('productName', productName, product._id);
                        if (!nameTaken) {
                            if (legacyProducts.has(product)) product.productName = productName;
                            else productIndex.update(product, { productName });
                            if (!writes.newProducts.includes(product)) writes.renamedProducts.set(String(product._id), product);
                        }
                    }
                } else {
                    productName = product.productName || product.productCode || '';
                }
                productCode = product.productCode || productCode;
                if (!productName || productName === productCode) {
                    productName = product.productName || productName || productCode;
                }
            }
            // MGR 1-5 are never copied onto the record. The Product Master is the source of
            // truth and every read of an asset derives them from the linked product, so an
            // MGR assigned or changed later shows on this record without re-uploading.
            return { product, productCode, productName };
        };

        // Resolve customer from Customer Master using Customer Code or Customer Name.
        // `found` holds what the database had for this batch's values; `created` the customers
        // created by earlier rows of the batch (they are in the database for later batches).
        const resolveCustomer = (plan, found, created, writes) => {
            const { customerCodeInput, customerLookup, customerNameInput } = plan;
            let { customerMobile } = plan;
            let customer = null;
            let customerCodeVal = customerCodeInput || '';
            let customerPostalCode = '';

            if (customerCodeInput || customerLookup) {
                const searchTarget = customerCodeInput || customerLookup;
                const targetKey = searchTarget.toUpperCase();
                customer = found.get(targetKey) || created.get(targetKey) || null;

                if (!customer) {
                    // A customer missing from the master is created from the sheet: the
                    // code becomes its external code and the sheet's name becomes its name.
                    customer = {
                        _id: new mongoose.Types.ObjectId(),
                        ...companyFilter,
                        branchId: activeBranchId,
                        externalCode: searchTarget,
                        customerName: customerNameInput || customerLookup || searchTarget,
                        companyName: customerNameInput || customerLookup || searchTarget,
                        mobile: customerMobile || '',
                        createdBy: req.user?.id || null
                    };
                    writes.newCustomers.push(customer);
                    [customer.externalCode, customer.customerName, customer.companyName].forEach((value) => {
                        const key = String(value || '').toUpperCase();
                        if (key && !created.has(key)) created.set(key, customer);
                    });
                } else if (customerMobile && !customer.mobile) {
                    customer.mobile = customerMobile;
                    writes.customerChanges(customer).mobile = customerMobile;
                }

                if (customer) {
                    if (!customerMobile && customer.mobile) {
                        customerMobile = String(customer.mobile).trim();
                    }
                    if (!customer.externalCode && customerCodeInput) {
                        customer.externalCode = String(customerCodeInput).trim();
                        writes.customerChanges(customer).externalCode = customer.externalCode;
                        const key = customer.externalCode.toUpperCase();
                        if (!found.has(key) && !created.has(key)) created.set(key, customer);
                    }
                    customerCodeVal = customer.externalCode || customerCodeInput || searchTarget;
                    // Postal Code is strictly derived/fetched from Customer Master
                    customerPostalCode = customer.billingAddress?.pincode || customer.pincode || '';
                }
            }
            return { customer, customerCodeVal, customerPostalCode, customerMobile };
        };

        const failedSerialOf = (row) => pickFirstNonEmpty(
            row['Serial Number'], row.serialNumber, row['Serial No'], row.serialNo, row.Serial, row.serial, row.SN, row.sn, ''
        );

        const importBatch = async (batch) => {
            const plans = batch.map(({ row, rowNumber }) => {
                const plan = { row, rowNumber };
                try {
                    const parsed = parseAssetRow(row);
                    if (parsed.duplicateSerial) {
                        plan.outcome = 'skipped';
                        plan.error = { row: rowNumber, serialNo: parsed.duplicateSerial, reason: 'Duplicate Serial Number within the uploaded file — only the first occurrence is imported.' };
                    } else {
                        Object.assign(plan, parsed);
                    }
                } catch (err) {
                    plan.outcome = 'failed';
                    plan.reason = err.message;
                }
                return plan;
            });
            const pending = () => plans.filter((plan) => !plan.outcome);
            const failPlan = (plan, reason) => {
                plan.outcome = 'failed';
                plan.reason = reason;
            };

            const writes = {
                newProducts: [],
                renamedProducts: new Map(),
                newCustomers: [],
                customerUpdates: new Map(),
                customerChanges(customer) {
                    const id = String(customer._id);
                    if (!this.customerUpdates.has(id)) this.customerUpdates.set(id, { customer, set: {} });
                    return this.customerUpdates.get(id).set;
                }
            };

            // Products: legacy (pre-tenancy) products are only looked up for values the company
            // catalog does not have.
            await legacyProducts.prefetch(pending().flatMap((plan) => (
                plan.productCode
                    ? (productIndex.findByCode(plan.productCode) ? [] : [['productCode', plan.productCode]])
                    : (productIndex.findByName(plan.productName) ? [] : [['productName', plan.productName]])
            )));
            pending().forEach((plan) => {
                try {
                    Object.assign(plan, resolveProduct(plan, writes));
                } catch (err) {
                    failPlan(plan, err.message);
                }
            });

            const productFailures = new Map();
            const insertFailures = await insertRows(Product, writes.newProducts);
            insertFailures.forEach((error, index) => {
                const product = writes.newProducts[index];
                productIndex.remove(product);
                productFailures.set(product, error.message || describeWriteError(error, 'product'));
            });
            const renames = [...writes.renamedProducts.values()];
            const renameFailures = await writeRows(Product, renames.map((product) => ({
                updateOne: { filter: { _id: product._id }, update: { $set: { productName: product.productName } } }
            })));
            renameFailures.forEach((error, index) => productFailures.set(renames[index], describeWriteError(error, 'product')));
            pending().forEach((plan) => {
                if (productFailures.has(plan.product)) failPlan(plan, productFailures.get(plan.product));
            });

            // Customers of this batch, in one query.
            const targets = pending()
                .filter((plan) => plan.customerCodeInput || plan.customerLookup)
                .map((plan) => plan.customerCodeInput || plan.customerLookup);
            const found = await loadCustomersByLookup(targets, {
                filter: { ...companyFilter, branchId: activeBranchId },
                select: customerSelect
            });
            const created = new Map();
            pending().forEach((plan) => {
                Object.assign(plan, resolveCustomer(plan, found, created, writes));
            });

            const customerFailures = new Map();
            (await insertRows(Customer, writes.newCustomers)).forEach((error, index) => {
                customerFailures.set(writes.newCustomers[index], error.message || describeWriteError(error, 'customer'));
            });
            const customerUpdates = [...writes.customerUpdates.values()];
            (await writeRows(Customer, customerUpdates.map(({ customer, set }) => ({
                updateOne: { filter: { _id: customer._id, ...companyFilter }, update: { $set: set } }
            })))).forEach((error, index) => {
                customerFailures.set(customerUpdates[index].customer, describeWriteError(error, 'customer'));
            });
            pending().forEach((plan) => {
                if (plan.customer && customerFailures.has(plan.customer)) failPlan(plan, customerFailures.get(plan.customer));
            });

            // A serial is unique within the company. Query across branches so a user cannot
            // accidentally create the same serial in another branch.
            const serialKeys = [...new Set(pending().map((plan) => plan.serialNumber.toUpperCase()))];
            const existingAssets = serialKeys.length
                ? await Asset.find({ ...companyFilter, serialNumberKey: { $in: serialKeys } })
                    .select('_id status branchId serialNumberKey')
                    .setOptions({ bypassBranch: true })
                    .lean()
                : [];
            const assetsByKey = new Map();
            existingAssets.forEach((asset) => {
                const list = assetsByKey.get(asset.serialNumberKey) || [];
                list.push(asset);
                assetsByKey.set(asset.serialNumberKey, list);
            });

            const assetUpdates = [];
            const assetInserts = [];
            pending().forEach((plan) => {
                const {
                    serialNumber, product, productCode, productName, status, customer, customerCodeVal, customerPostalCode,
                    customerMobile, customerLookup, invoiceNumber, saleDate, location, indicatorField, divisionSegmentFields,
                    projectCode, projectName
                } = plan;
                const existing = assetsByKey.get(serialNumber.toUpperCase()) || [];
                const matchedActiveAsset = existing.find((asset) => asset.status !== 'RETURN' && asset.status !== 'RETURNED');
                const assetPayload = {
                    branchId: activeBranchId,
                    productId: product._id,
                    productCode: product.productCode || productCode || '',
                    productName: product.productName || productName || '',
                    status,
                    customerId: customer ? customer._id : null,
                    customerCode: customerCodeVal,
                    customerNameStr: customer ? (customer.companyName || customer.customerName) : (customerLookup || ''),
                    customerPostalCode,
                    customerMobile: customerMobile || '',
                    invoiceNumber: invoiceNumber || '',
                    saleDate: saleDate || (status === 'SOLD' ? new Date() : null),
                    location: location || '',
                    indicatorField,
                    ...divisionSegmentFields,
                    projectCode,
                    projectName
                };

                // Re-uploading the same Excel is idempotent: update the record in its own branch
                // and do not create a second asset or history row.
                if (matchedActiveAsset) {
                    if (String(matchedActiveAsset.branchId || '') !== activeBranchId) {
                        failPlan(plan, `Serial Number (${serialNumber}) already belongs to another branch.`);
                        return;
                    }
                    plan.action = 'updated';
                    assetUpdates.push({ plan, op: { updateOne: { filter: { _id: matchedActiveAsset._id, ...companyFilter }, update: { $set: assetPayload } } } });
                    return;
                }
                const matchedReturnedAsset = existing.find(a => {
                    const isReturn = a.status === 'RETURN' || a.status === 'RETURNED';
                    return isReturn;
                });

                if (matchedReturnedAsset) {
                    if (String(matchedReturnedAsset.branchId || '') !== activeBranchId) {
                        failPlan(plan, `Serial Number (${serialNumber}) already belongs to another branch.`);
                        return;
                    }
                    const updatePayload = {
                        branchId: activeBranchId,
                        productId: product._id,
                        productCode: productCode || product.productCode || '',
                        productName: productName || product.productName || '',
                        status: status === 'RETURN' ? 'SOLD' : status,
                        customerId: customer ? customer._id : null,
                        customerCode: customerCodeVal,
                        customerNameStr: customer ? (customer.companyName || customer.customerName) : (customerLookup || ''),
                        customerPostalCode,
                        customerMobile: customerMobile || '',
                        invoiceNumber: invoiceNumber || '',
                        saleDate: saleDate || new Date(),
                        location: location || '',
                        indicatorField,
                        ...divisionSegmentFields,
                        projectCode,
                        projectName,
                        returnReason: '',
                        returnedAt: null
                    };

                    plan.action = 'updated';
                    assetUpdates.push({ plan, op: { updateOne: { filter: { _id: matchedReturnedAsset._id, ...companyFilter }, update: { $set: updatePayload } } } });

                    // Add history record for the resold asset
                    plan.history = {
                        ...(companyId ? { companyId } : {}),
                        assetId: matchedReturnedAsset._id,
                        serialNumber,
                        productCode: product.productCode,
                        productName: product.productName,
                        branchId: activeBranchId,
                        productId: product._id,
                        customerId: customer ? customer._id : null,
                        customerCode: customerCodeVal,
                        customerName: customer ? (customer.companyName || customer.customerName) : customerLookup,
                        customerPostalCode,
                        customerMobile: customerMobile || '',
                        invoiceNumber: invoiceNumber || '',
                        saleDate: saleDate || new Date(),
                        location: location || '',
                        indicatorField,
                        projectCode,
                        projectName,
                        transactionType: 'IMPORT_RESELL',
                        status: status === 'RETURN' ? 'SOLD' : status,
                        createdBy: req.user?.id || null
                    };
                } else {
                    // Case 1 / Case 3: Completely new combination or different product
                    const newAssetId = new mongoose.Types.ObjectId();
                    plan.action = 'created';
                    assetInserts.push({
                        plan,
                        doc: {
                            _id: newAssetId,
                            ...(companyId ? { companyId } : {}),
                            branchId: activeBranchId,
                            productId: product._id,
                            productCode: product.productCode || productCode || '',
                            productName: product.productName || productName || '',
                            serialNumber,
                            status,
                            customerId: customer ? customer._id : null,
                            customerCode: customerCodeVal,
                            customerNameStr: customer ? (customer.companyName || customer.customerName) : (customerLookup || ''),
                            customerPostalCode,
                            customerMobile: customerMobile || '',
                            invoiceNumber: invoiceNumber || '',
                            saleDate: saleDate || (status === 'SOLD' ? new Date() : null),
                            location: location || '',
                            indicatorField,
                            ...divisionSegmentFields,
                            projectCode,
                            projectName,
                            createdBy: req.user?.id || null
                        }
                    });

                    plan.history = {
                        ...(companyId ? { companyId } : {}),
                        assetId: newAssetId,
                        serialNumber,
                        productCode,
                        productName,
                        branchId: activeBranchId,
                        productId: product._id,
                        customerId: customer ? customer._id : null,
                        customerCode: customerCodeVal,
                        customerName: customer ? (customer.companyName || customer.customerName) : customerLookup,
                        customerPostalCode,
                        customerMobile: customerMobile || '',
                        invoiceNumber: invoiceNumber || '',
                        saleDate: saleDate || (status === 'SOLD' ? new Date() : null),
                        location,
                        indicatorField,
                        projectCode,
                        projectName,
                        transactionType: 'IMPORT',
                        status,
                        createdBy: req.user?.id || null
                    };
                }
            });

            (await writeRows(Asset, assetUpdates.map(({ op }) => op))).forEach((error, index) => {
                failPlan(assetUpdates[index].plan, describeWriteError(error, 'serial'));
            });
            (await insertRows(Asset, assetInserts.map(({ doc }) => doc))).forEach((error, index) => {
                failPlan(assetInserts[index].plan, describeWriteError(error, 'serial'));
            });

            const saved = plans.filter((plan) => !plan.outcome && plan.action);
            saved.forEach((plan) => { plan.outcome = plan.action; });
            const withHistory = saved.filter((plan) => plan.history);
            (await insertRows(AssetHistory, withHistory.map((plan) => plan.history))).forEach((error, index) => {
                const plan = withHistory[index];
                plan.historyError = `Saved, but its history entry could not be recorded: ${describeWriteError(error, 'history entry')}`;
            });

            return plans;
        };

        const batchSize = getImportBatchSize('assets');
        let processed = 0;
        for (const batch of chunk(data.map((row, index) => ({ row, rowNumber: index + 2 })), batchSize)) {
            let plans;
            try {
                plans = await importBatch(batch);
            } catch (err) {
                // The database did not answer: the rows of this batch are reported, the next batch is tried.
                console.error('Import assets batch error:', err);
                plans = batch.map(({ row, rowNumber }) => ({ row, rowNumber, outcome: 'failed', reason: `The batch could not be saved: ${err.message}. Import the file again; rows already saved are updated, not duplicated.` }));
            }
            plans.forEach((plan) => {
                if (plan.outcome === 'created') results.created++;
                else if (plan.outcome === 'updated') results.updated++;
                else if (plan.outcome === 'skipped') {
                    results.skipped++;
                    results.errors.push(plan.error);
                } else {
                    results.failed++;
                    results.errors.push({ row: plan.rowNumber, serialNo: String(failedSerialOf(plan.row) || '').trim() || '—', reason: plan.reason });
                }
                if (plan.historyError) {
                    results.errors.push({ row: plan.rowNumber, serialNo: plan.serialNumber, reason: plan.historyError });
                }
            });
            processed += batch.length;
            reportImportProgress(req, { total: data.length, processed, created: results.created, updated: results.updated, skipped: results.skipped, failed: results.failed });
            await yieldToEventLoop();
        }

        const successCount = results.created + results.updated;

        if (successCount > 0) {
            await Promise.all([
                invalidateCustomerCaches(),
                invalidateProductCaches(),
                invalidateAssetCaches(req.user?.companyId)
            ]);
        }

        if (successCount > 0) {
            const { createCompanyNotifications } = require('../utils/notificationHelper');
            await createCompanyNotifications({
                companyId: req.user?.companyId,
                title: 'Invoice Bulk Upload Complete',
                message: `Successfully imported ${successCount} serial asset records (created: ${results.created}, updated: ${results.updated}, skipped: ${results.skipped}, failed: ${results.failed}).`,
                type: 'Reminder',
                excludeUserId: req.user?.id
            });
        }

        if (successCount === 0 && results.failed > 0) {
            return res.status(400).json({
                message: 'All rows failed to import',
                errors: results.errors,
                success: 0,
                ...results
            });
        }

        res.status(200).json({
            status: successCount === results.failed + successCount && results.failed === 0 ? 'completed' : (successCount === 0 ? 'failed' : 'partial'),
            message: `Import completed. Created: ${results.created}, Updated: ${results.updated}, Skipped: ${results.skipped}, Failed: ${results.failed}.`,
            success: successCount,
            ...results
        });
    } catch (error) {
        console.error('Import assets error:', error);
        res.status(500).json({ message: error.message || 'Error importing invoice bulk assets', errors: [error.message] });
    }
};

const getAssetTemplate = async (req, res) => {
    try {
        const columns = [
            { header: 'Serial Number', key: 'serialNumber', width: 18 },
            { header: 'Product Name', key: 'productName', width: 32 },
            { header: 'Product Code', key: 'productCode', width: 16 },
            { header: 'Status', key: 'status', width: 12 },
            { header: 'Customer Code', key: 'customerCode', width: 16 },
            { header: 'Customer Name', key: 'customerName', width: 30 },
            { header: 'Mobile Number', key: 'mobile', width: 15 },
            { header: 'Invoice Ref', key: 'invoiceRef', width: 16 },
            { header: 'Sale Date', key: 'saleDate', width: 12 },
            { header: 'Location', key: 'location', width: 16 },
            { header: 'Division_Code', key: 'divisionCode', width: 15 },
            { header: 'Segment_Code', key: 'segmentCode', width: 15 },
            { header: 'Project Code', key: 'projectCode', width: 14 },
            { header: 'Project Name', key: 'projectName', width: 22 },
            { header: 'Indicator_Field', key: 'indicatorField', width: 15 }
        ];

        // Dropdown values come from the Division and Segment Masters, never from code.
        const lookup = await loadDivisionSegmentLookup(req.user?.companyId);
        const activeDivisions = lookup.divisions.filter((d) => d.status === 'Active');
        const sampleSegment = lookup.segments.find((seg) => seg.status === 'Active');
        const sampleDivision = sampleSegment
            ? lookup.divisionById.get(String(sampleSegment.divisionId))
            : activeDivisions[0];

        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Invoice Bulk Upload Template');
        sheet.columns = columns;
        sheet.addRow({
            serialNumber: 'SN-100201', productName: '10KVA Transformer', productCode: 'PROD-001', status: 'IN_STOCK',
            divisionCode: sampleDivision?.code || '', segmentCode: sampleSegment?.code || '', indicatorField: 'SALE'
        });
        sheet.addRow({
            serialNumber: 'SN-100202', productName: '10KVA Transformer', productCode: 'PROD-001', status: 'SOLD',
            customerCode: 'CUST-101', customerName: 'Apex Industrial Solutions', mobile: '9823012345', invoiceRef: 'INV-2026-001',
            saleDate: '2026-03-15', location: 'Main Branch',
            divisionCode: sampleDivision?.code || '', segmentCode: sampleSegment?.code || '',
            projectCode: 'PRJ-2026-01', projectName: 'Substation Upgrade', indicatorField: 'SALE'
        });
        const header = sheet.getRow(1);
        header.font = { bold: true };
        header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2F3EF' } };
        sheet.views = [{ state: 'frozen', ySplit: 1 }];

        const columnIndex = (key) => columns.findIndex((c) => c.key === key) + 1;
        addDivisionSegmentDropdowns(workbook, sheet, {
            divisions: lookup.divisions,
            segments: lookup.segments,
            divisionColumn: columnIndex('divisionCode'),
            segmentColumn: columnIndex('segmentCode'),
            firstRow: 2,
            lastRow: 5000
        });

        const buffer = await workbook.xlsx.writeBuffer();
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Invoice_Bulk_Upload_Template.xlsx');
        res.send(Buffer.from(buffer));
    } catch (err) {
        console.error('getAssetTemplate error:', err);
        res.status(500).json({ message: 'Error generating invoice bulk upload template' });
    }
};

module.exports = {
    importProducts,
    importCustomers,
    importPlanning,
    importAttributes,
    importAttributeMaster,
    getProductTemplate,
    getCustomerTemplate,
    getPlanningTemplate,
    getAttributeTemplate,
    getAttributeMasterTemplate,
    importWarranties,
    importAmcs,
    getWarrantyTemplate,
    getAmcTemplate,
    importTickets,
    getTicketTemplate,
    importVendors,
    getVendorTemplate,
    importPriceBooks,
    getPriceBookTemplate,
    importPriceBookItems,
    getPriceBookItemTemplate,
    importEmployees,
    getEmployeeTemplate,
    importContacts,
    getContactTemplate,
    importContracts,
    getContractTemplate,
    importTenders,
    getTenderTemplate,
    importAssets,
    getAssetTemplate
};
