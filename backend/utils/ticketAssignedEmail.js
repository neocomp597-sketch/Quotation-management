const sendEmail = require('./sendEmail');
const { formatDateTime } = require('./dateFormat');

const CROSS_BRANCH = { bypassBranch: true };

const idOf = (value) => String(value?._id || value || '');
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ticketUrl = (ticket) => {
    const base = clean(process.env.FRONTEND_URL).replace(/\/+$/, '');
    return `${base && !base.includes('localhost') ? base : 'https://arcrm.co.in'}/csm/tickets/${idOf(ticket)}`;
};

const emailBody = ({ name, rows, url }) => `
<div style="background:#f8fafc;padding:32px 16px;font-family:Arial,sans-serif;color:#0f172a">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:28px">
    <h1 style="font-size:20px;margin:0 0 16px">Complaint assigned to you</h1>
    <p style="font-size:14px;line-height:1.6;margin:0 0 16px">Dear ${escapeHtml(name)},<br>The complaint below has been assigned to you.</p>
    <table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
      ${rows.map(([label, value]) => `<tr><td style="padding:8px 12px 8px 0;color:#64748b;vertical-align:top;white-space:nowrap">${label}</td><td style="padding:8px 0;font-weight:bold">${escapeHtml(value)}</td></tr>`).join('\n      ')}
    </table>
    <p style="margin:24px 0 0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;padding:12px 20px;border-radius:8px">Open ticket</a></p>
  </div>
</div>`;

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
    const url = ticketUrl(ticket);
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

    // The template id is always given: without one, sendEmail's MSG91 route uses the OTP template.
    const result = await sendEmail({
        to,
        name,
        subject: `Complaint ${values.ticket_no} has been assigned to you`,
        html: emailBody({ name, rows, url }),
        text: `Dear ${name},\n\nThe complaint below has been assigned to you.\n\n${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\nOpen ticket: ${url}`,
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
