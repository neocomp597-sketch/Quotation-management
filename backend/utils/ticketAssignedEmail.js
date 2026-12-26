const sendEmail = require('./sendEmail');
const { formatDateTime } = require('./dateFormat');
const { clean, appUrl, noticeHtml, noticeText } = require('./noticeEmail');

const CROSS_BRANCH = { bypassBranch: true };

const idOf = (value) => String(value?._id || value || '');

const send = async ({ ticket, previousEngineerId, assignedBy }) => {
    const engineerId = idOf(ticket?.assignedEngineerId);
    if (!engineerId || engineerId === idOf(previousEngineerId)) return null;

    const Engineer = require('../models/Engineer');
    const Customer = require('../models/Customer');
    const Product = require('../models/Product');
    const Priority = require('../models/Priority');
    const { companyId } = ticket;
    const read = (Model, ref, fields) => (ref
        ? Model.findOne({ _id: idOf(ref), companyId }).select(fields).setOptions(CROSS_BRANCH).lean()
        : null);
    // Engineers Master carries the email of Employee Master (services/engineerSyncService.js).
    const engineer = await read(Engineer, engineerId, 'name email');
    const to = clean(engineer?.email).toLowerCase();
    if (!to) {
        console.warn(`[Ticket Assigned Email] ${ticket.ticketNo}: ${engineer?.name || 'the engineer'} has no email address.`);
        return null;
    }
    const [customer, product, priority] = await Promise.all([
        read(Customer, ticket.customerId, 'customerName companyName'),
        read(Product, ticket.productId, 'productName'),
        read(Priority, ticket.priorityId, 'name')
    ]);

    const name = clean(engineer.name) || to;
    const url = appUrl(`/csm/tickets/${idOf(ticket)}`);
    const values = {
        ticket_no: clean(ticket.ticketNo),
        subject: clean(ticket.issueTitle) || '-',
        customer_name: clean(customer?.customerName || customer?.companyName) || '-',
        contact_phone: clean(ticket.contactPhone) || '-',
        product_name: clean(product?.productName) || '-',
        priority: clean(priority?.name) || '-',
        raised_on: formatDateTime(ticket.createdAt),
        assigned_by: clean(assignedBy) || 'ARCRM'
    };
    const rows = [
        ['Ticket No', values.ticket_no], ['Subject', values.subject], ['Customer', values.customer_name],
        ['Contact', values.contact_phone], ['Product', values.product_name], ['Priority', values.priority],
        ['Raised on', values.raised_on], ['Assigned by', values.assigned_by]
    ];

    const notice = { heading: 'Complaint assigned to you', name, intro: 'The complaint below has been assigned to you.', rows, url, button: 'Open ticket' };

    // The template id is always given: without one, sendEmail's MSG91 route uses the OTP template.
    const result = await sendEmail({
        to,
        name,
        subject: `Complaint ${values.ticket_no} has been assigned to you`,
        html: noticeHtml(notice),
        text: noticeText(notice),
        template_id: process.env.MSG91_TICKET_ASSIGNED_TEMPLATE_ID || 'ticket_assigned',
        variables: { employee_name: name, ...values, ticket_url: url }
    });
    if (!result?.success) console.warn(`[Ticket Assigned Email] ${ticket.ticketNo} to ${to} failed:`, result?.error || 'Unknown error');
    return result;
};

/**
 * Emails the engineer a saved ticket is now assigned to, unless it was already theirs
 * (`previousEngineerId`). Never throws, so callers need not wait for it: a mail problem must not
 * fail or slow down the assignment.
 */
const sendTicketAssignedEmail = async (details) => {
    try {
        return await send(details);
    } catch (err) {
        console.warn(`[Ticket Assigned Email] ${details?.ticket?.ticketNo || ''} failed:`, err.message);
        return null;
    }
};

module.exports = { sendTicketAssignedEmail };
