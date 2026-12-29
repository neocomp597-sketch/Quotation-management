const Salesperson = require('../models/Salesperson');
const User = require('../models/User');
const { deletedEmployeeCheck } = require('../utils/deletedEmployees');
const { getCachedJson, makeCacheKey, setCachedJson } = require('../utils/apiCache');
const { invalidateViaQueueOrNow } = require('../queues/cacheInvalidationQueue');

const SALESPERSON_CACHE_TTL_SECONDS = Number(process.env.SALESPERSON_CACHE_TTL_SECONDS || 600);

const getPagination = (query) => {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 20)));
    return { page, limit, skip: (page - 1) * limit };
};

const getAllSalespersons = async (req, res) => {
    try {
        const cacheKey = makeCacheKey('salespersons:list', req);
        const { redis, value: cachedSalespersons } = await getCachedJson(cacheKey);
        if (cachedSalespersons) {
            return res.json(cachedSalespersons);
        }

        // Fetch all Salespersons in the collection
        const salespersons = await Salesperson.find()
            .populate('territoryId', 'name')
            .sort({ name: 1 })
            .lean();

        // Fetch all active Users
        const userFilter = {
            status: { $ne: false },
            isActive: { $ne: false },
        };
        if (req.user?.companyId) {
            userFilter.companyId = req.user.companyId;
        }
        const users = await User.find(userFilter)
            .select('_id name email mobile role status isActive employeeProfileId createdAt updatedAt')
            .sort({ name: 1 })
            .lean();

        const userByEmail = new Map();
        const userByName = new Map();
        for (const user of users) {
            if (user.email) userByEmail.set(user.email.toLowerCase().trim(), user._id.toString());
            if (user.name) userByName.set(user.name.toLowerCase().trim(), user._id.toString());
        }

        const salespersonEmails = new Set(salespersons.map(s => s.email?.toLowerCase()).filter(Boolean));
        const salespersonNames = new Set(salespersons.map(s => s.name?.toLowerCase()).filter(Boolean));

        const merged = salespersons.map(s => {
            const sEmail = (s.email || '').toLowerCase().trim();
            const sName = (s.name || '').toLowerCase().trim();
            const matchedUserId = userByEmail.get(sEmail) || userByName.get(sName);
            return {
                ...s,
                _id: matchedUserId || s._id.toString(),
                salespersonId: s._id.toString()
            };
        });

        // A deleted employee's login is not offered as a salesperson.
        const isDeletedEmployee = await deletedEmployeeCheck(req.user?.companyId);
        for (const user of users) {
            if (isDeletedEmployee(user)) continue;
            const hasEmail = user.email && salespersonEmails.has(user.email.toLowerCase());
            const hasName = user.name && salespersonNames.has(user.name.toLowerCase());
            if (!hasEmail && !hasName) {
                merged.push({
                    _id: user._id.toString(),
                    name: user.name,
                    email: user.email,
                    mobile: user.mobile || '',
                    role: user.role || 'sales',
                    status: (user.status === false || user.isActive === false) ? 'Inactive' : 'Active',
                    territoryId: null,
                    isUser: true
                });
            }
        }

        merged.sort((a, b) => a.name.localeCompare(b.name));

        if (req.query.page || req.query.limit) {
            const { page, limit, skip } = getPagination(req.query);
            const paginatedData = merged.slice(skip, skip + limit);
            const response = {
                data: paginatedData,
                pagination: {
                    page,
                    limit,
                    total: merged.length,
                    pages: Math.ceil(merged.length / limit) || 1
                }
            };
            await setCachedJson(redis, cacheKey, response, SALESPERSON_CACHE_TTL_SECONDS);
            return res.json(response);
        }

        await setCachedJson(redis, cacheKey, merged, SALESPERSON_CACHE_TTL_SECONDS);
        res.json(merged);
    } catch (error) {
        console.error('Get salespersons error:', error);
        res.status(500).json({ message: 'Error fetching salespersons' });
    }
};

const createSalesperson = async (req, res) => {
    try {
        const { name, email, mobile, department, territoryId, status } = req.body;
        const newSalesperson = new Salesperson({ 
            name, 
            email, 
            mobile, 
            department: department || '',
            territoryId: territoryId || null, 
            status: status || 'Active' 
        });
        await newSalesperson.save();
        await invalidateViaQueueOrNow('salespersons:*');
        res.status(201).json(newSalesperson);
    } catch (error) {
        console.error('Create salesperson error:', error);
        res.status(500).json({ message: 'Error creating salesperson' });
    }
};

const updateSalesperson = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, email, mobile, department, territoryId, status } = req.body;
        const mongoose = require('mongoose');

        let salesperson = await Salesperson.findById(id);
        if (!salesperson && mongoose.Types.ObjectId.isValid(id)) {
            // Check if there is a salesperson with the same email or name case-insensitively
            const emailFilter = email ? { email: { $regex: new RegExp(`^${email}$`, 'i') } } : null;
            const nameFilter = name ? { name: { $regex: new RegExp(`^${name}$`, 'i') } } : null;
            const orConditions = [emailFilter, nameFilter].filter(Boolean);
            
            if (orConditions.length > 0) {
                salesperson = await Salesperson.findOne({ $or: orConditions });
            }
        }

        if (salesperson) {
            if (name !== undefined) salesperson.name = name;
            if (email !== undefined) salesperson.email = email;
            if (mobile !== undefined) salesperson.mobile = mobile;
            if (department !== undefined) salesperson.department = department;
            salesperson.territoryId = territoryId !== undefined ? (territoryId || null) : salesperson.territoryId;
            salesperson.status = status || salesperson.status;
            await salesperson.save();
        } else {
            // Create a new Salesperson document
            salesperson = new Salesperson({
                name,
                email,
                mobile,
                department: department || '',
                territoryId: territoryId || null,
                status: status || 'Active'
            });
            await salesperson.save();
        }

        await invalidateViaQueueOrNow('salespersons:*');
        res.json(salesperson);
    } catch (error) {
        console.error('Update salesperson error:', error);
        res.status(500).json({ message: 'Error updating salesperson' });
    }
};

module.exports = {
    getAllSalespersons,
    createSalesperson,
    updateSalesperson
};
