const ServiceVisit = require('../models/ServiceVisit');
const { formatDateTime } = require('../utils/dateFormat');
const { sendTicketAssignedEmail } = require('../utils/ticketAssignedEmail');
const Ticket = require('../models/Ticket');
const Counter = require('../models/Counter');
const AMC = require('../models/AMC');
const { getTicketMgrCondition, getVisibleTicketsFilter, getVisibleVisitsCondition, getOwnVisitsCondition } = require('./ticketController');

// A ticket's customer and serial can belong to another branch than the visit list's.
const CROSS_BRANCH = { bypassBranch: true };

// The product photo and customer signature are stored inline as base64 images (a photo whose upload
// failed is several MB), and every re-open keeps a copy of both. Sent for every visit, they made the
// list too large to load in time. The list leaves them out; GET /visits/:id returns them for one visit.
const VISIT_LIST_EXCLUDE = '-productPhoto -customerSignature -completionHistory';

/**
 * `filter` limited to the visits the user may see: by hierarchy (getVisibleVisitsCondition) and, for
 * a user limited by MGR access, to the visits of the tickets of their access.
 */
const visibleVisitsFilter = async (req, filter) => {
    const companyId = req.user?.companyId;
    const [visible, mgrCondition] = await Promise.all([
        getVisibleVisitsCondition(req.user),
        getTicketMgrCondition(req)
    ]);
    const and = [];
    if (visible) and.push(visible);
    if (mgrCondition) {
        const allowedTicketIds = await Ticket.find({ companyId, ...mgrCondition }).distinct('_id');
        and.push({ ticketId: { $in: allowedTicketIds } });
    }
    return and.length ? { ...filter, $and: [...(filter.$and || []), ...and] } : filter;
};

// A visit outside the user's hierarchy is answered as not found, as the list leaves it out.
const findVisibleVisit = async (req) => ServiceVisit.findOne(
    await visibleVisitsFilter(req, { _id: req.params.id, companyId: req.user?.companyId })
);

const generateVisitNumber = async (companyId) => {
    const year = new Date().getFullYear();
    const prefix = 'VST';
    const counter = await Counter.findOneAndUpdate(
        { type: 'visit', companyId: companyId || null, prefix, year },
        { $inc: { seq: 1 } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
    const seqStr = counter.seq.toString().padStart(4, '0');
    return `${prefix}-${year}-${seqStr}`;
};

exports.createVisit = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const { assignTicketIfUnassigned, ...visitFields } = req.body || {};

        // A visit is scheduled only for a ticket the user sees in the register.
        const visibleTickets = await getVisibleTicketsFilter(req.user);
        const ticket = await Ticket.findOne({ _id: visitFields.ticketId, companyId, ...(visibleTickets || {}) });
        if (!ticket) {
            return res.status(404).json({ message: 'Ticket not found' });
        }

        // Only one active service visit allowed per ticket
        const activeVisit = await ServiceVisit.findOne({
            ticketId: ticket._id,
            status: { $in: ['Scheduled', 'In Transit', 'Started'] },
            companyId
        }).lean();

        if (activeVisit) {
            return res.status(400).json({ 
                message: 'A service visit is already scheduled for this ticket. Please use the Reschedule option instead of creating a new service visit.' 
            });
        }

        const visitNo = await generateVisitNumber(companyId);
        const visitData = {
            ...visitFields,
            visitNo,
            companyId,
            status: 'Scheduled',
            // A visit belongs to its ticket's branch, so it is only visible where the ticket is.
            branchId: ticket.branchId || req.user?.activeBranchId || null
        };

        const visit = await ServiceVisit.create(visitData);

        // Update ticket timeline
        ticket.timeline.push({
            activityType: 'StatusChange',
            description: `Field Service Visit scheduled (${visitNo})`,
            performedBy: req.user?.id
        });

        const previousEngineerId = ticket.assignedEngineerId;
        // Scheduling from the ticket screen hands a ticket nobody is assigned to over
        // to the visit's engineer. Done here, as part of scheduling, so it needs only
        // the permission to schedule visits.
        if (assignTicketIfUnassigned && !ticket.assignedEngineerId && visit.engineerId) {
            const Engineer = require('../models/Engineer');
            const engineer = await Engineer.findById(visit.engineerId).select('name').lean();
            const engineerName = engineer?.name || 'Assigned Engineer';
            ticket.assignedEngineerId = visit.engineerId;
            ticket.assignedEngineerIds = [visit.engineerId];
            if (ticket.status === 'Open') ticket.status = 'Assigned';
            ticket.reassignmentHistory.push({
                fromEngineerId: null,
                fromEngineerName: 'Unassigned',
                toEngineerId: visit.engineerId,
                toEngineerName: engineerName,
                reason: 'Workload',
                notes: `Assigned with service visit ${visitNo}`,
                reassignedBy: req.user?.id,
                reassignedByName: req.user?.name || 'System User',
                reassignedAt: new Date()
            });
            ticket.timeline.push({
                activityType: 'Assigned',
                description: `Ticket assigned to engineer(s): ${engineerName}`,
                performedBy: req.user?.id
            });
        }
        await ticket.save({ validateBeforeSave: false });
        sendTicketAssignedEmail({ ticket, previousEngineerId, assignedBy: req.user?.name });

        res.status(201).json(visit);
    } catch (error) {
        console.error('Create service visit error:', error);
        res.status(500).json({ message: error.message || 'Error scheduling service visit' });
    }
};

exports.getVisits = async (req, res) => {
    try {
        const companyId = req.user?.companyId;
        const filter = { companyId };

        if (req.query.ticketId) filter.ticketId = req.query.ticketId;
        if (req.query.engineerId) filter.engineerId = req.query.engineerId;
        if (req.query.status) filter.status = req.query.status;
        // The Service Visits screen: only the visits the user is the engineer of, whatever the role.
        if (req.query.scope === 'self') filter.$and = [await getOwnVisitsCondition(req.user)];

        if (req.query.customerId) {
            const customerTickets = await Ticket.find({ customerId: req.query.customerId, companyId }).select('_id').lean();
            filter.ticketId = { $in: customerTickets.map(t => t._id) };
        }

        // Admins and managers see every visit; anyone else those of their own and their team's
        // tickets and engineers. A user limited by MGR access sees the visits of the tickets they may see.
        const visibleFilter = await visibleVisitsFilter(req, filter);

        // A visit lives in its ticket's branch: the list holds the visits of the branch selected
        // in the header (tenantPlugin). When querying visits for a specific ticket, bypass branch
        // scoping so the ticket's complete visit history is always visible.
        const visitQuery = ServiceVisit.find(visibleFilter)
            .select(VISIT_LIST_EXCLUDE);
        if (req.query.ticketId) {
            visitQuery.setOptions({ bypassBranch: true });
        }
        const visits = await visitQuery
            .populate({
                path: 'ticketId',
                select: 'ticketNo issueTitle customerId status invoiceId manualInvoiceNo assetId pincode',
                options: CROSS_BRANCH,
                populate: [
                    { path: 'customerId', select: 'customerName companyName', options: CROSS_BRANCH },
                    { path: 'invoiceId', select: 'voucherNumber invoiceNumber' },
                    { path: 'assetId', select: 'serialNumber', options: CROSS_BRANCH }
                ]
            })
            .populate('engineerId', 'name email')
            .populate({ path: 'branchId', select: 'name code', options: { bypassTenant: true } })
            .sort({ scheduledDate: -1 })
            .lean();

        res.json(visits);
    } catch (error) {
        console.error('Get service visits error:', error);
        res.status(500).json({ message: error.message || 'Error fetching service visits' });
    }
};

exports.getVisitById = async (req, res) => {
    try {
        const visit = await ServiceVisit.findOne(await visibleVisitsFilter(req, { _id: req.params.id, companyId: req.user?.companyId }))
            .populate({
                path: 'ticketId',
                populate: [
                    { path: 'customerId' },
                    { path: 'productId' }
                ]
            })
            .populate('engineerId', 'name email')
            .lean();

        if (!visit) {
            return res.status(404).json({ message: 'Service visit not found' });
        }

        res.json(visit);
    } catch (error) {
        console.error('Get service visit by ID error:', error);
        res.status(500).json({ message: error.message || 'Error fetching service visit' });
    }
};

exports.checkIn = async (req, res) => {
    try {
        const { latitude, longitude, address } = req.body;
        const companyId = req.user?.companyId;

        const visit = await findVisibleVisit(req);
        if (!visit) return res.status(404).json({ message: 'Service visit not found' });

        visit.checkIn = {
            time: new Date(),
            location: {
                lat: latitude,
                lng: longitude,
                address: address || ''
            }
        };
        visit.status = 'Started';

        await visit.save();

        const ticket = await Ticket.findOne({ _id: visit.ticketId, companyId });
        if (ticket) {
            ticket.status = 'In Progress';
            
            const now = new Date();
            const day = String(now.getDate()).padStart(2, '0');
            const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
            const month = monthNames[now.getMonth()];
            const year = now.getFullYear();
            let hours = now.getHours();
            const minutes = String(now.getMinutes()).padStart(2, '0');
            const seconds = String(now.getSeconds()).padStart(2, '0');
            const ampm = hours >= 12 ? 'PM' : 'AM';
            hours = hours % 12 || 12;
            const timeStr = `${day}/${month}/${year}, ${hours}:${minutes}:${seconds} ${ampm}`;

            const locParts = [];
            if (latitude != null && longitude != null && String(latitude).trim() !== '' && String(longitude).trim() !== '') {
                locParts.push(`Lat: ${latitude}, Lng: ${longitude}`);
            }
            if (address && address.trim()) {
                locParts.push(`(${address.trim()})`);
            }
            const locStr = locParts.length > 0 ? locParts.join(' ') : '';

            ticket.timeline.push({
                activityType: 'StatusChange',
                description: `Engineer checked-in (${visit.visitNo})${locStr ? ' ' + locStr : ''} ${timeStr}`,
                performedBy: req.user?.id
            });
            await ticket.save({ validateBeforeSave: false });
        }

        res.json(visit);
    } catch (error) {
        console.error('Check-in service visit error:', error);
        res.status(500).json({ message: error.message || 'Error checking in' });
    }
};

// Check-out ends a started visit either way: Close Visit (more work needed, the ticket stays open)
// or Close Ticket, the only way a ticket is closed (Ticket Details and the ticket APIs refuse it).
// It is open to the users who see the visit (findVisibleVisit), not only its engineer.
const CHECKOUT_ACTIONS = ['close_visit', 'close_ticket'];

exports.checkOut = async (req, res) => {
    try {
        const { latitude, longitude, address, visitReport, nextAction, customerSignature, productPhoto, billingStatus, expenses, actionType } = req.body;
        const companyId = req.user?.companyId;

        const visit = await findVisibleVisit(req);
        if (!visit) return res.status(404).json({ message: 'Service visit not found' });

        // Who may check out and close the complaint: the user who raised it, the engineer, someone
        // above them in the reporting tree, or an admin or manager (client, 2026-12-16; before, any
        // user of the visit's branch). The visit is found only in the user's active branch
        // (tenantPlugin), and the Service Visits screen permission is checked for the route.

        // The screen's checks, made here too so a direct call cannot complete a visit (and close its
        // ticket) without a check-in, a visit report and a product photo. Nothing is saved on refusal.
        if (!CHECKOUT_ACTIONS.includes(actionType)) {
            return res.status(400).json({ message: 'Choose Close Visit or Close Ticket to check out of the visit.' });
        }
        if (visit.status !== 'Started') {
            return res.status(400).json({
                message: visit.status === 'Completed'
                    ? 'This visit is already completed. Re-open or reschedule it to visit again.'
                    : 'Check in to the visit (Stamp Check-In Location) before checking out.'
            });
        }
        if (!String(visitReport || '').trim()) {
            return res.status(400).json({ message: 'Visit Report / Actions Taken is required' });
        }
        if (!productPhoto) {
            return res.status(400).json({ message: 'Product photo is mandatory to close visit or close ticket' });
        }
        if (actionType === 'close_visit' && !String(nextAction || '').trim()) {
            return res.status(400).json({ message: 'Please specify mandatory "Next Action / Next Step" to Close Visit' });
        }

        visit.checkOut = {
            time: new Date(),
            location: {
                lat: latitude,
                lng: longitude,
                address: address || ''
            }
        };
        visit.status = 'Completed';
        visit.visitReport = visitReport || '';
        if (nextAction) {
            visit.nextAction = nextAction;
        }
        visit.customerSignature = customerSignature || '';
        visit.productPhoto = productPhoto || '';
        visit.billingStatus = billingStatus || 'Paid';
        visit.expenses = expenses || [];

        await visit.save();

        // Increment AMC consumed visit if AMC is chosen
        if (billingStatus === 'Under AMC') {
            const ticket = await Ticket.findById(visit.ticketId).select('customerId').lean();
            if (ticket && ticket.customerId) {
                const activeAmc = await AMC.findOne({ 
                    customerId: ticket.customerId, 
                    status: 'Active', 
                    companyId 
                });
                if (activeAmc) {
                    activeAmc.visitsUsed += 1;
                    if (activeAmc.visitsUsed >= activeAmc.visitsAllowed) {
                        activeAmc.status = 'Expired';
                    }
                    await activeAmc.save();
                }
            }
        }

        const ticket = await Ticket.findOne({ _id: visit.ticketId, companyId });
        if (ticket) {
            const partChanges = (expenses || []).filter(ex => ex.isPartChange || ex.mgr5Id);
            if (partChanges.length > 0) {
                const partsSummary = partChanges.map(p => `${p.description} (Qty: ${p.quantity || 1})`).join(', ');
                ticket.timeline.push({
                    activityType: 'Part Change',
                    description: `Spare Parts Changed during Visit (${visit.visitNo}): ${partsSummary}`,
                    performedBy: req.user?.id
                });
            }

            if (actionType === 'close_visit') {
                // Only current visit is closed, ticket remains OPEN
                ticket.status = 'Open';
                ticket.timeline.push({
                    activityType: 'Visit Closed',
                    description: `Service Visit (${visit.visitNo}) closed. Next Action: ${nextAction || 'Next visit required'}`,
                    performedBy: req.user?.id
                });
            } else {
                // close_ticket: the ticket is closed permanently as resolved
                ticket.status = 'Closed';
                ticket.resolvedAt = new Date();
                ticket.closedAt = new Date();
                if (ticket.slaResolutionDue && new Date() > ticket.slaResolutionDue) {
                    ticket.isSlaBreached.resolution = true;
                }
                ticket.timeline.push({
                    activityType: 'Ticket Closed',
                    description: `Service Visit (${visit.visitNo}) completed and Ticket permanently closed as resolved.`,
                    performedBy: req.user?.id
                });
            }
            await ticket.save({ validateBeforeSave: false });
        }

        res.json(visit);
    } catch (error) {
        console.error('Check-out service visit error:', error);
        res.status(500).json({ message: error.message || 'Error checking out' });
    }
};

exports.rescheduleVisit = async (req, res) => {
    try {
        const { scheduledDate, engineerId, ticketType } = req.body;
        const companyId = req.user?.companyId;

        const visit = await findVisibleVisit(req);
        if (!visit) {
            return res.status(404).json({ message: 'Service visit not found' });
        }

        const isReopen = ['Completed', 'Cancelled'].includes(visit.status);

        if (isReopen) {
            // Re-opening makes this visit active again: keep the one-active-visit-per-ticket rule
            const otherActiveVisit = await ServiceVisit.findOne({
                _id: { $ne: visit._id },
                ticketId: visit.ticketId,
                status: { $in: ['Scheduled', 'In Transit', 'Started'] },
                companyId
            }).select('visitNo').lean();
            if (otherActiveVisit) {
                return res.status(400).json({
                    message: `Another service visit (${otherActiveVisit.visitNo}) is already active for this ticket. Please reschedule that visit instead.`
                });
            }

            // Preserve the completed visit's report, photo, signature and expenses before resetting it
            if (visit.status === 'Completed') {
                visit.completionHistory.push({
                    checkIn: visit.checkIn,
                    checkOut: visit.checkOut,
                    visitReport: visit.visitReport,
                    nextAction: visit.nextAction,
                    customerSignature: visit.customerSignature,
                    productPhoto: visit.productPhoto,
                    billingStatus: visit.billingStatus,
                    expenses: visit.expenses,
                    reopenedAt: new Date(),
                    reopenedBy: req.user?.id
                });
                visit.visitReport = '';
                visit.nextAction = '';
                visit.customerSignature = '';
                visit.productPhoto = '';
                visit.expenses = [];
            }
        }

        if (scheduledDate) visit.scheduledDate = new Date(scheduledDate);
        if (engineerId) visit.engineerId = engineerId;
        if (ticketType !== undefined) visit.ticketType = ticketType;
        
        // Reset status to Scheduled and clear any check-in logs so the visit can be started anew
        visit.status = 'Scheduled';
        visit.checkIn = null;
        visit.checkOut = null;

        if (!visit.rescheduleHistory) visit.rescheduleHistory = [];
        visit.rescheduleHistory.push({
            rescheduledDate: visit.scheduledDate,
            engineerId: visit.engineerId,
            ticketType: visit.ticketType || '',
            rescheduledAt: new Date()
        });

        await visit.save();

        // Update ticket timeline
        const ticket = await Ticket.findOne({ _id: visit.ticketId, companyId });
        if (ticket) {
            let engineerName = 'Unassigned';
            if (visit.engineerId) {
                const Engineer = require('../models/Engineer');
                const eng = await Engineer.findById(visit.engineerId).select('name').lean();
                if (eng) engineerName = eng.name;
            }
            
            const typeText = visit.ticketType ? ` [Type of Ticket: ${visit.ticketType}]` : '';

            ticket.timeline.push({
                activityType: 'StatusChange',
                description: `Field Service Visit ${isReopen ? 're-opened and rescheduled' : 'rescheduled'} (${visit.visitNo}) to ${formatDateTime(visit.scheduledDate)} with engineer ${engineerName}${typeText}`,
                performedBy: req.user?.id
            });

            // A visit that closed the ticket is being re-opened, so the ticket is no longer resolved
            if (isReopen && ['Closed', 'Resolved'].includes(ticket.status)) {
                ticket.status = 'Assigned';
                ticket.resolvedAt = undefined;
                ticket.closedAt = undefined;
                ticket.timeline.push({
                    activityType: 'StatusChange',
                    description: `Ticket re-opened because Service Visit (${visit.visitNo}) was re-opened`,
                    performedBy: req.user?.id
                });
            }
            await ticket.save({ validateBeforeSave: false });
        }

        res.json(visit);
    } catch (error) {
        console.error('Reschedule service visit error:', error);
        res.status(500).json({ message: error.message || 'Error rescheduling service visit' });
    }
};
