const mongoose = require('mongoose');
const Product = require('../models/Product');
const Asset = require('../models/Asset');
const Vendor = require('../models/Vendor');
const {
    sortVendorsByPriority,
    getBestVendorForProduct,
    deriveBasePriceFromVendors,
    isVendorActive
} = require('../utils/vendorSelection');
const { invalidateProductCaches, invalidateAssetCaches } = require('../utils/cacheInvalidation');
const { getCachedJson, makeCacheKey, setCachedJson } = require('../utils/apiCache');
const { assertProductUnique } = require('../utils/productUniqueness');

const PRODUCTS_CACHE_KEY = 'products:all';
const PRODUCTS_CACHE_TTL_SECONDS = 10 * 60;
const PRODUCTS_LIST_CACHE_TTL_SECONDS = Number(process.env.PRODUCTS_LIST_CACHE_TTL_SECONDS || 300);
const PRODUCTS_DETAIL_CACHE_TTL_SECONDS = Number(process.env.PRODUCTS_DETAIL_CACHE_TTL_SECONDS || 300);
// Product reads are cached in Redis only: an edit (e.g. a changed MGR) must be visible
// from every server instance at once, not after the in-process cache expires.
const PRODUCT_CACHE_OPTIONS = { memory: false };

const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getPagination = (query) => {
    const page = Math.max(1, Number(query.page || 1));
    // When exporting, allow up to 50,000 records; otherwise cap at 100
    const isExport = query.export === 'true';
    const limit = isExport
        ? Math.min(50000, Math.max(1, Number(query.limit || 10000)))
        : Math.min(100, Math.max(1, Number(query.limit || 25)));
    return { page, limit, skip: (page - 1) * limit };
};

const hasListParams = (query) => Boolean(query.page || query.limit || query.search || query.mgr1 || query.mgr2 || query.mgr3 || query.mgr4 || query.mgr5 || query.catalogType || query.typeTest);

// Names copied from other screens (e.g. Invoice Bulk Upload) can carry doubled or
// non-breaking spaces, so any run of whitespace in the term matches any run in the field.
const normalizeSearch = (value = '') => String(value).replace(/[\s ]+/g, ' ').trim();
// The NBSP is embedded as a literal character: MongoDB's PCRE2 rejects the \u escape.
const WS_CLASS = '[\\s ]';
const toWhitespaceTolerantPattern = (search) => search.split(' ').map(escapeRegex).join(`${WS_CLASS}+`);

// Product names are not unique (only productCode is), so an exact name/code match
// is ranked ahead of partial matches rather than replacing them.
const buildExactMatchClause = (search) => {
    const regex = new RegExp(`^${WS_CLASS}*${toWhitespaceTolerantPattern(search)}${WS_CLASS}*$`, 'i');
    return { $or: [{ productName: regex }, { productCode: regex }] };
};

// `searchIn` narrows the search to one field: the Type Test Register has separate
// product code and product name boxes.
const SEARCH_FIELDS = {
    code: ['productCode'],
    name: ['productName'],
};

const buildProductQuery = (queryParams = {}, user = null) => {
    const query = {};
    const search = normalizeSearch(queryParams.search);

    if (search) {
        const regex = new RegExp(toWhitespaceTolerantPattern(search), 'i');
        const fields = Object.hasOwn(SEARCH_FIELDS, queryParams.searchIn || '')
            ? SEARCH_FIELDS[queryParams.searchIn]
            : ['productName', 'productCode', 'hsnCode', 'uom'];
        query.$or = fields.map((field) => ({ [field]: regex }));
    }

    ['mgr1', 'mgr2', 'mgr3', 'mgr4', 'mgr5'].forEach((key) => {
        if (queryParams[key]) {
            query[key] = queryParams[key];
        }
    });

    // Type Test Register product picker: only products marked "Applicable for Test Type".
    if (queryParams.typeTest === 'true') {
        query.applicableForTypeTest = true;
    }

    if (queryParams.catalogType) {
        if (queryParams.catalogType === 'Product') {
            query.catalogType = { $in: ['Product', null] };
        } else {
            query.catalogType = queryParams.catalogType;
        }
    }

    const isVendor = user?.role === 'vendor' || String(user?.role || '').toLowerCase() === 'vendor';
    if (isVendor && user?.vendorId) {
        query.$and = query.$and || [];
        query.$and.push({
            $or: [
                { vendorId: user.vendorId },
                { 'vendors.vendorId': user.vendorId }
            ]
        });
    }

    return query;
};

const clearProductsCache = async () => {
    await invalidateProductCaches();
};

const DEFAULT_WARRANTY_MONTHS = 36;

// Warranty period in whole months (0-600); empty means the 3-year default. Throws a 400 error.
const parseWarrantyMonths = (value) => {
    if (value === undefined || value === null || value === '') return DEFAULT_WARRANTY_MONTHS;
    const months = Number(value);
    if (!Number.isFinite(months) || months < 0 || months > 600) {
        throw Object.assign(new Error('Warranty period must be between 0 and 50 years.'), { statusCode: 400 });
    }
    return Math.round(months);
};

const toBoolean = (value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return value.toLowerCase() === 'true';
    return Boolean(value);
};

const statusForProductError = (error) => {
    if (!error) return 500;
    if (error.statusCode) return error.statusCode;
    if (error.name === 'ValidationError') return 400;
    const message = String(error.message || '').toLowerCase();
    if (
        message.includes('vendor') ||
        message.includes('price') ||
        message.includes('stock') ||
        message.includes('primary') ||
        message.includes('required') ||
        message.includes('must')
    ) {
        return 400;
    }
    return 500;
};

const normalizeVendorEntries = (vendors = []) => {
    return (vendors || []).map((entry) => ({
        vendorId: entry.vendorId?._id || entry.vendorId,
        price: Number(entry.price),
        stock: Number(entry.stock),
        isPrimary: toBoolean(entry.isPrimary),
        lastUpdated: entry.lastUpdated ? new Date(entry.lastUpdated) : new Date()
    }));
};

const validateAndPrepareVendors = async (vendors = [], options = {}) => {
    const { allowEmpty = true } = options;
    if (!Array.isArray(vendors)) {
        throw new Error('Vendors must be an array');
    }

    if (!vendors.length) {
        if (!allowEmpty) {
            throw new Error('At least one vendor is required');
        }
        return [];
    }

    const normalized = normalizeVendorEntries(vendors);
    const uniqueIds = new Set();
    let primaryCount = 0;

    normalized.forEach((entry) => {
        if (!entry.vendorId) {
            throw new Error('Each vendor mapping must include vendorId');
        }
        const stringVendorId = String(entry.vendorId);
        if (uniqueIds.has(stringVendorId)) {
            throw new Error('Same vendor cannot be added more than once for a product');
        }
        uniqueIds.add(stringVendorId);

        if (!(entry.price > 0)) {
            throw new Error('Vendor price must be greater than zero');
        }
        if (entry.stock < 0) {
            throw new Error('Vendor stock cannot be negative');
        }
        if (entry.isPrimary) primaryCount += 1;
    });

    if (primaryCount > 1) {
        throw new Error('Only one vendor can be marked as primary');
    }

    const vendorIds = normalized.map((v) => v.vendorId);
    const vendorsInDb = await Vendor.find({ _id: { $in: vendorIds } }).select('_id isActive name').lean();
    const vendorMap = new Map(vendorsInDb.map((v) => [String(v._id), v]));

    normalized.forEach((entry) => {
        const vendor = vendorMap.get(String(entry.vendorId));
        if (!vendor) {
            throw new Error(`Vendor not found: ${entry.vendorId}`);
        }
        if (!vendor.isActive) {
            throw new Error(`Inactive vendor cannot be assigned: ${vendor.name}`);
        }
    });

    if (!normalized.some((entry) => entry.isPrimary)) {
        normalized[0].isPrimary = true;
    }

    return normalized;
};

const buildProductResponse = (productDoc) => {
    if (!productDoc) return null;
    const product = productDoc.toObject ? productDoc.toObject() : { ...productDoc };
    const sortedVendors = sortVendorsByPriority(product.vendors || []);
    const bestVendor = getBestVendorForProduct({ ...product, vendors: sortedVendors });
    const derivedBasePrice = deriveBasePriceFromVendors({ ...product, vendors: sortedVendors });

    product.vendors = sortedVendors;
    product.bestVendor = bestVendor;
    product.inStock = Boolean(bestVendor && Number(bestVendor.stock) > 0);
    if (derivedBasePrice > 0) {
        product.basePrice = derivedBasePrice;
    }
    return product;
};

const fetchProductByIdWithRelations = (id) => {
    return Product.findById(id)
        .select('productCode productName categoryId hsnCode gstPercentage basePrice mrp uom productImageUrl status mgr1 mgr2 mgr3 mgr4 mgr5 attributes vendors catalogType subscriptionDetails rentalDetails inventory pricing technicalSpecificationUrl operatingUserManualUrl repairTroubleshootingUrl warrantyMonths applicableForTypeTest createdAt updatedAt')
        .populate('categoryId', 'name status')
        .populate('mgr1', 'code description status')
        .populate('mgr2', 'code description status')
        .populate('mgr3', 'code description status')
        .populate('mgr4', 'code description status')
        .populate('mgr5', 'code description status')
        .populate('attributes', 'code description status')
        .populate('vendors.vendorId', 'name isActive')
        .lean();
};

// Create Product
const createProduct = async (req, res) => {
    try {
        const {
            productCode,
            productName,
            categoryId,
            hsnCode,
            gstPercentage,
            basePrice,
            mrp,
            uom,
            productImageUrl,
            status,
            mgr1,
            mgr2,
            mgr3,
            mgr4,
            mgr5,
            attributes,
            vendors,
            catalogType,
            subscriptionDetails,
            rentalDetails,
            inventory,
            pricing,
            technicalSpecificationUrl,
            operatingUserManualUrl,
            repairTroubleshootingUrl
        } = req.body;

        if (!productCode || !productName || !hsnCode) {
            return res.status(400).json({ message: 'Product code, name and HSN code are required' });
        }

        const cleanProductCode = String(productCode).trim();
        const cleanProductName = String(productName).trim();

        await assertProductUnique({
            productCode: cleanProductCode,
            productName: cleanProductName,
            companyId: req.user?.companyId
        });

        if (catalogType === 'Product' && Object.prototype.hasOwnProperty.call(req.body, 'vendors') && Array.isArray(vendors) && vendors.length === 0) {
            return res.status(400).json({ message: 'At least one vendor is required when vendor mapping is provided' });
        }

        const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
        if (isVendorUser && req.user?.vendorId) {
            const hasVendorInList = vendors && Array.isArray(vendors) && vendors.some(v => String(v.vendorId?._id || v.vendorId) === String(req.user.vendorId));
            if (!hasVendorInList) {
                vendors = vendors || [];
                vendors.push({
                    vendorId: req.user.vendorId,
                    price: Number(basePrice || mrp || 1),
                    stock: Number(inventory?.currentStock || 0),
                    isPrimary: true
                });
            }
        }

        const preparedVendors = await validateAndPrepareVendors(vendors || [], { allowEmpty: true });

        const newProduct = new Product({
            productCode: cleanProductCode,
            productName: cleanProductName,
            categoryId: categoryId || undefined,
            hsnCode,
            gstPercentage,
            basePrice,
            mrp,
            uom,
            productImageUrl,
            status: status || 'Active',
            mgr1: mgr1 || undefined,
            mgr2: mgr2 || undefined,
            mgr3: mgr3 || undefined,
            mgr4: mgr4 || undefined,
            mgr5: mgr5 || undefined,
            attributes: attributes || [],
            vendors: preparedVendors,
            vendorId: isVendorUser && req.user?.vendorId ? req.user.vendorId : (req.body.vendorId || null),
            catalogType: catalogType || 'Product',
            subscriptionDetails,
            rentalDetails,
            inventory,
            pricing,
            technicalSpecificationUrl: technicalSpecificationUrl || '',
            operatingUserManualUrl: operatingUserManualUrl || '',
            repairTroubleshootingUrl: repairTroubleshootingUrl || '',
            warrantyMonths: parseWarrantyMonths(req.body.warrantyMonths),
            applicableForTypeTest: toBoolean(req.body.applicableForTypeTest)
        });

        if (preparedVendors.length) {
            newProduct.basePrice = deriveBasePriceFromVendors(newProduct);
        }

        await newProduct.save();
        await clearProductsCache();
        const hydrated = await fetchProductByIdWithRelations(newProduct._id);
        res.status(201).json(buildProductResponse(hydrated));
    } catch (error) {
        console.error('createProduct error:', error);
        if (error.code === 11000 || String(error.message || '').includes('E11000') || String(error.message || '').includes('duplicate key')) {
            try {
                await Product.collection.dropIndex('productCode_1').catch(() => {});
            } catch (e) {}
            return res.status(400).json({
                message: `Product Code "${req.body.productCode || 'code'}" already exists. Please enter a unique Product Code.`
            });
        }
        res.status(statusForProductError(error)).json({ message: error.message || 'Error creating product' });
    }
};

// Get All Products
const getAllProducts = async (req, res) => {
    try {
        const listParams = hasListParams(req.query);
        const query = buildProductQuery(req.query, req.user);
        const cacheKey = listParams
            ? makeCacheKey('products:list', req)
            : makeCacheKey('products:all', req);
        const { redis, value: cachedProducts } = await getCachedJson(cacheKey, PRODUCT_CACHE_OPTIONS);
        if (cachedProducts) {
            return res.json(cachedProducts);
        }

        const findProducts = (filter) => Product.find(filter)
            .select('productCode productName description categoryId hsnCode gstPercentage basePrice mrp uom productImageUrl status mgr1 mgr2 mgr3 mgr4 mgr5 attributes vendors catalogType subscriptionDetails rentalDetails inventory pricing technicalSpecificationUrl operatingUserManualUrl repairTroubleshootingUrl warrantyMonths applicableForTypeTest updatedAt')
            .populate('categoryId', 'name status')
            .populate('mgr1', 'code description status')
            .populate('mgr2', 'code description status')
            .populate('mgr3', 'code description status')
            .populate('mgr4', 'code description status')
            .populate('mgr5', 'code description status')
            .populate('attributes', 'code description status')
            .populate('vendors.vendorId', 'name isActive')
            .sort({ updatedAt: -1 });
        let productsQuery = findProducts(query);

        const search = normalizeSearch(req.query.search);
        if (listParams && search) {
            // Exact name/code matches come first across all pages, then partial matches.
            const { page, limit, skip } = getPagination(req.query);
            const exactClause = buildExactMatchClause(search);
            const exactRegex = exactClause.$or[0].productName;
            const exactQuery = { $and: [query, exactClause] };
            const partialQuery = { $and: [query, { productName: { $not: exactRegex } }, { productCode: { $not: exactRegex } }] };

            const [exactTotal, total] = await Promise.all([
                Product.countDocuments(exactQuery),
                Product.countDocuments(query),
            ]);
            const exactOnPage = skip < exactTotal
                ? await findProducts(exactQuery).skip(skip).limit(limit).lean()
                : [];
            const remaining = limit - exactOnPage.length;
            const partialOnPage = remaining > 0
                ? await findProducts(partialQuery).skip(Math.max(0, skip - exactTotal)).limit(remaining).lean()
                : [];

            const response = {
                data: [
                    ...exactOnPage.map((p) => ({ ...buildProductResponse(p), isExactMatch: true })),
                    ...partialOnPage.map((p) => ({ ...buildProductResponse(p), isExactMatch: false })),
                ].filter((p) => p && p._id),
                pagination: {
                    page,
                    limit,
                    total,
                    exactTotal,
                    pages: Math.ceil(total / limit) || 1,
                },
            };
            await setCachedJson(redis, cacheKey, response, PRODUCTS_LIST_CACHE_TTL_SECONDS, PRODUCT_CACHE_OPTIONS);
            return res.json(response);
        }

        if (listParams) {
            const { page, limit, skip } = getPagination(req.query);
            const [products, total] = await Promise.all([
                productsQuery.skip(skip).limit(limit).lean(),
                Product.countDocuments(query),
            ]);
            const response = {
                data: products.map(buildProductResponse).filter(Boolean),
                pagination: {
                    page,
                    limit,
                    total,
                    pages: Math.ceil(total / limit) || 1,
                },
            };
            await setCachedJson(redis, cacheKey, response, PRODUCTS_LIST_CACHE_TTL_SECONDS, PRODUCT_CACHE_OPTIONS);
            return res.json(response);
        }

        const products = await productsQuery.lean();
        const response = products.map(buildProductResponse).filter(Boolean);
        await setCachedJson(redis, cacheKey, response, PRODUCTS_CACHE_TTL_SECONDS, PRODUCT_CACHE_OPTIONS);

        res.json(response);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error fetching products' });
    }
};

// Get Product by ID
const getProductById = async (req, res) => {
    try {
        const cacheKey = `products:detail:${req.user?.companyId || 'unknown'}:${req.params.id}`;
        const { redis, value: cachedProduct } = await getCachedJson(cacheKey, PRODUCT_CACHE_OPTIONS);
        if (cachedProduct) {
            return res.json(cachedProduct);
        }

        const product = await fetchProductByIdWithRelations(req.params.id);
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }
        const response = buildProductResponse(product);
        await setCachedJson(redis, cacheKey, response, PRODUCTS_DETAIL_CACHE_TTL_SECONDS, PRODUCT_CACHE_OPTIONS);
        res.json(response);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error fetching product' });
    }
};

// Get Product Vendors
const getProductVendors = async (req, res) => {
    try {
        const cacheKey = makeCacheKey(`products:vendors:${req.params.id}`, req);
        const { redis, value: cachedVendors } = await getCachedJson(cacheKey);
        if (cachedVendors) {
            return res.json(cachedVendors);
        }

        const product = await Product.findById(req.params.id)
            .select('vendors')
            .populate('vendors.vendorId', 'name isActive')
            .lean();
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        let vendors = sortVendorsByPriority(product.vendors || []);
        if (req.query.available === 'true') {
            vendors = vendors.filter((entry) => Number(entry.stock) > 0 && isVendorActive(entry));
        }

        await setCachedJson(redis, cacheKey, vendors, PRODUCTS_DETAIL_CACHE_TTL_SECONDS);
        res.json(vendors);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error fetching product vendors' });
    }
};

// Update Product
const updateProduct = async (req, res) => {
    try {
        const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
        if (isVendorUser && req.user?.vendorId) {
            const existing = await Product.findById(req.params.id).lean();
            if (!existing) {
                return res.status(404).json({ message: 'Product not found' });
            }
            const isOwner = String(existing.vendorId) === String(req.user.vendorId) ||
                (existing.vendors && existing.vendors.some(v => String(v.vendorId) === String(req.user.vendorId)));
            if (!isOwner) {
                return res.status(403).json({ message: 'Not authorized to modify this product' });
            }
        }

        const {
            productCode,
            productName,
            categoryId,
            hsnCode,
            gstPercentage,
            basePrice,
            mrp,
            uom,
            productImageUrl,
            status,
            mgr1,
            mgr2,
            mgr3,
            mgr4,
            mgr5,
            attributes,
            vendors,
            catalogType,
            subscriptionDetails,
            rentalDetails,
            inventory,
            pricing,
            technicalSpecificationUrl,
            operatingUserManualUrl,
            repairTroubleshootingUrl
        } = req.body;

        const updateData = {
            productCode,
            productName,
            categoryId: categoryId || undefined,
            hsnCode,
            gstPercentage,
            basePrice,
            mrp,
            uom,
            productImageUrl,
            status,
            attributes: attributes || [],
            catalogType,
            subscriptionDetails,
            rentalDetails,
            inventory,
            pricing,
            technicalSpecificationUrl: technicalSpecificationUrl ?? '',
            operatingUserManualUrl: operatingUserManualUrl ?? '',
            repairTroubleshootingUrl: repairTroubleshootingUrl ?? '',
            updatedAt: new Date()
        };
        // Left out of the body: the stored warranty period is kept.
        if (Object.prototype.hasOwnProperty.call(req.body, 'warrantyMonths')) {
            updateData.warrantyMonths = parseWarrantyMonths(req.body.warrantyMonths);
        }
        if (Object.prototype.hasOwnProperty.call(req.body, 'applicableForTypeTest')) {
            updateData.applicableForTypeTest = toBoolean(req.body.applicableForTypeTest);
        }

        // MGR 1-5: a key sent in the body is always written, so changing an MGR stores the
        // new id and choosing "Select MGR n" (empty) clears it. A key left out of the body
        // keeps the stored value.
        const mgrInput = { mgr1, mgr2, mgr3, mgr4, mgr5 };
        for (const key of Object.keys(mgrInput)) {
            if (!Object.prototype.hasOwnProperty.call(req.body, key)) continue;
            const raw = mgrInput[key];
            const id = raw && typeof raw === 'object' ? raw._id : raw;
            if (!id) {
                updateData[key] = null;
            } else if (mongoose.Types.ObjectId.isValid(String(id))) {
                updateData[key] = String(id);
            } else {
                return res.status(400).json({ message: `Invalid ${key.toUpperCase()} value` });
            }
        }

        if (Object.prototype.hasOwnProperty.call(req.body, 'vendors')) {
            const preparedVendors = await validateAndPrepareVendors(vendors || [], { allowEmpty: true });
            updateData.vendors = preparedVendors;

            if (preparedVendors.length) {
                updateData.basePrice = deriveBasePriceFromVendors({ vendors: preparedVendors, basePrice });
            }
        }

        const stored = await Product.findById(req.params.id).select('productCode productName').lean();
        if (!stored) {
            return res.status(404).json({ message: 'Product not found' });
        }
        if (typeof productCode === 'string') updateData.productCode = productCode.trim();
        if (typeof productName === 'string') updateData.productName = productName.trim();
        // Only what the edit changes is checked: older products may already share a name.
        await assertProductUnique({
            productCode: updateData.productCode,
            productName: updateData.productName,
            companyId: req.user?.companyId,
            excludeId: req.params.id,
            previous: stored
        });

        const updatedProduct = await Product.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true, runValidators: true }
        )
            .select('productCode productName categoryId hsnCode gstPercentage basePrice mrp uom productImageUrl status mgr1 mgr2 mgr3 mgr4 mgr5 attributes vendors catalogType subscriptionDetails rentalDetails inventory pricing technicalSpecificationUrl operatingUserManualUrl repairTroubleshootingUrl warrantyMonths applicableForTypeTest createdAt updatedAt')
            .populate('categoryId', 'name status')
            .populate('mgr1', 'code description status')
            .populate('mgr2', 'code description status')
            .populate('mgr3', 'code description status')
            .populate('mgr4', 'code description status')
            .populate('mgr5', 'code description status')
            .populate('attributes', 'code description status')
            .populate('vendors.vendorId', 'name isActive')
            .lean();

        if (!updatedProduct) {
            return res.status(404).json({ message: 'Product not found' });
        }

        await clearProductsCache();
        // MGR assignments on the product changed — asset/serial caches must be
        // flushed so Invoice Bulk Upload reflects the new values immediately.
        await invalidateAssetCaches(req.user?.companyId);
        res.json(buildProductResponse(updatedProduct));
    } catch (error) {
        console.error(error);
        if (error.code === 11000 || String(error.message || '').includes('E11000') || String(error.message || '').includes('duplicate key')) {
            return res.status(400).json({
                message: `Product Code "${req.body.productCode || 'code'}" already exists. Duplicate products are not allowed.`
            });
        }
        res.status(statusForProductError(error)).json({ message: error.message || 'Error updating product' });
    }
};

// Update Product Vendor Price/Stock
const updateProductVendor = async (req, res) => {
    try {
        const { id, vendorId } = req.params;
        const { price, stock, isPrimary } = req.body;

        const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
        if (isVendorUser && req.user?.vendorId && String(vendorId) !== String(req.user.vendorId)) {
            return res.status(403).json({ message: 'Not authorized to update price/stock for another vendor' });
        }

        if (typeof price !== 'undefined' && !(Number(price) > 0)) {
            return res.status(400).json({ message: 'Price must be greater than zero' });
        }
        if (typeof stock !== 'undefined' && Number(stock) < 0) {
            return res.status(400).json({ message: 'Stock cannot be negative' });
        }

        const product = await Product.findById(id)
            .select('productCode basePrice vendors updatedAt')
            .populate('vendors.vendorId', 'name isActive');
        if (!product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        const vendorIndex = (product.vendors || []).findIndex((entry) => String(entry.vendorId?._id || entry.vendorId) === vendorId);
        if (vendorIndex === -1) {
            return res.status(404).json({ message: 'Vendor mapping not found for this product' });
        }

        const target = product.vendors[vendorIndex];

        if (typeof price !== 'undefined') {
            target.price = Number(price);
        }
        if (typeof stock !== 'undefined') {
            target.stock = Number(stock);
        }
        if (typeof isPrimary !== 'undefined') {
            if (toBoolean(isPrimary)) {
                product.vendors.forEach((entry) => {
                    entry.isPrimary = false;
                });
                target.isPrimary = true;
            } else {
                target.isPrimary = false;
            }
        }

        target.lastUpdated = new Date();
        product.basePrice = deriveBasePriceFromVendors(product);
        product.updatedAt = new Date();
        await product.save();
        await clearProductsCache();

        const hydrated = await fetchProductByIdWithRelations(id);
        res.json(buildProductResponse(hydrated));
    } catch (error) {
        console.error(error);
        res.status(statusForProductError(error)).json({ message: error.message || 'Error updating product vendor' });
    }
};

// Delete Product
const deleteProduct = async (req, res) => {
    try {
        const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
        if (isVendorUser && req.user?.vendorId) {
            const existing = await Product.findById(req.params.id).lean();
            if (!existing) {
                return res.status(404).json({ message: 'Product not found' });
            }
            const isOwner = String(existing.vendorId) === String(req.user.vendorId) ||
                (existing.vendors && existing.vendors.some(v => String(v.vendorId) === String(req.user.vendorId)));
            if (!isOwner) {
                return res.status(403).json({ message: 'Not authorized to delete this product' });
            }
        }

        if (mongoose.Types.ObjectId.isValid(req.params.id)) {
            const serials = await Asset.countDocuments({ productId: req.params.id }).setOptions({ bypassTenant: true });
            if (serials) {
                const product = await Product.findById(req.params.id).select('productCode').lean();
                return res.status(409).json({ message: productInUseMessage([product?.productCode || 'This product'], serials) });
            }
        }

        const deletedProduct = await Product.findByIdAndDelete(req.params.id);

        if (!deletedProduct) {
            return res.status(404).json({ message: 'Product not found' });
        }

        await clearProductsCache();
        res.json({ message: 'Product deleted successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error deleting product' });
    }
};

/**
 * Why products with serial numbers in Invoice Bulk Upload are not deleted. Their serials would stay
 * on the screen for administrators but, with no product and so no MGR, could no longer be filed or
 * found by product; a product that is no longer sold is set to Inactive instead.
 */
const productInUseMessage = (codes, serials = 0) => {
    const listed = codes.slice(0, 5).join(', ') + (codes.length > 5 ? ` and ${codes.length - 5} more` : '');
    const count = serials ? `${serials} serial number${serials === 1 ? '' : 's'}` : 'serial numbers';
    return codes.length === 1
        ? `${listed} was not deleted: it has ${count} in Invoice Bulk Upload. Set its Status to Inactive instead.`
        : `${listed} were not deleted: they have serial numbers in Invoice Bulk Upload. Set their Status to Inactive instead.`;
};

// Bulk Delete Products
const bulkDeleteProducts = async (req, res) => {
    try {
        const { ids } = req.body;

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'Please provide an array of product IDs' });
        }

        const deleteQuery = { _id: { $in: ids } };
        const isVendorUser = req.user?.role === 'vendor' || String(req.user?.role || '').toLowerCase() === 'vendor';
        if (isVendorUser && req.user?.vendorId) {
            deleteQuery.$or = [
                { vendorId: req.user.vendorId },
                { 'vendors.vendorId': req.user.vendorId }
            ];
        }

        // Products that still have serial numbers in Invoice Bulk Upload are kept (see productInUseMessage).
        const validIds = ids.filter((id) => mongoose.Types.ObjectId.isValid(id));
        const inUseIds = await Asset.find({ productId: { $in: validIds } }).setOptions({ bypassTenant: true }).distinct('productId');
        const kept = inUseIds.length
            ? await Product.find({ _id: { $in: inUseIds } }).select('productCode').lean()
            : [];
        if (kept.length) deleteQuery._id = { $in: validIds, $nin: inUseIds };

        const result = await Product.deleteMany(deleteQuery);
        await clearProductsCache();

        const deleted = `${result.deletedCount} product${result.deletedCount === 1 ? '' : 's'} deleted.`;
        res.json({
            message: kept.length ? `${deleted} ${productInUseMessage(kept.map((p) => p.productCode))}` : `${result.deletedCount} products deleted successfully`,
            deletedCount: result.deletedCount,
            keptCodes: kept.map((p) => p.productCode)
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error deleting products' });
    }
};

// Bulk Update Products
const bulkUpdateProducts = async (req, res) => {
    try {
        const { ids, updateData } = req.body;

        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: 'Please provide an array of product IDs' });
        }

        if (!updateData || Object.keys(updateData).length === 0) {
            return res.status(400).json({ message: 'Please provide update data' });
        }

        const result = await Product.updateMany(
            { _id: { $in: ids } },
            { $set: { ...updateData, updatedAt: new Date() } }
        );
        await clearProductsCache();
        // Bulk MGR update: flush asset caches so Invoice Bulk Upload shows live values.
        await invalidateAssetCaches(req.user?.companyId);

        res.json({
            message: `${result.modifiedCount} products updated successfully`,
            modifiedCount: result.modifiedCount
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Error updating products' });
    }
};

/** Product Master > Pre-company Products (administrators): what would happen to each (services/preCompanyProducts.js). */
const getPreCompanyProducts = async (req, res) => {
    try {
        const { planPreCompanyProducts } = require('../services/preCompanyProducts');
        res.json({ data: await planPreCompanyProducts(req.user.companyId) });
    } catch (error) {
        console.error('getPreCompanyProducts error:', error);
        res.status(500).json({ message: error.message || 'Could not load the pre-company products' });
    }
};

/** Brings the chosen pre-company products (`ids`) into the company's Product Master. */
const adoptPreCompanyProducts = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id) => mongoose.Types.ObjectId.isValid(id)).map(String) : [];
        if (!ids.length) return res.status(400).json({ message: 'Select at least one product.' });
        const { adoptPreCompanyProducts: adopt } = require('../services/preCompanyProducts');
        const results = await adopt(req.user.companyId, ids, req.user);
        await clearProductsCache();
        await invalidateAssetCaches(req.user.companyId);
        const done = results.filter((row) => row.done).length;
        res.json({ message: `${done} of ${results.length} product${results.length === 1 ? '' : 's'} brought into Product Master.`, results });
    } catch (error) {
        console.error('adoptPreCompanyProducts error:', error);
        res.status(500).json({ message: error.message || 'Could not move the pre-company products' });
    }
};

module.exports = {
    getPreCompanyProducts,
    adoptPreCompanyProducts,
    createProduct,
    getAllProducts,
    getProductById,
    getProductVendors,
    updateProduct,
    updateProductVendor,
    deleteProduct,
    bulkDeleteProducts,
    bulkUpdateProducts,
};
