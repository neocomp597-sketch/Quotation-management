/*
 * ULARIA (client, 2026-12-31): a ticket of the manual register is raised there only with all of these
 * filled in. Other branches, and tickets of the standard form, keep them optional. The form checks the
 * same list first (frontend/src/utils/requiredTicketFields.js). Tickets raised by the IT department keep
 * them optional in ULARIA too (client, 2026-12-31).
 */
const STRICT_BRANCHES = ['ularia'];

const needsAllTicketFields = (branch) => STRICT_BRANCHES.includes(String(branch?.name || '').trim().toLowerCase());

// Employee Master writes the department as "IT", "Information Technology (IT)" or "EDP & IT, SGCC".
const isItDepartment = ({ role, department }) => (
    role === 'it_infra' || /\bIT\b/.test(String(department || '')) || /information technology/i.test(String(department || ''))
);

const REQUIRED = [
    ['Product Serial No.', (ticket) => ticket.assetId || ticket.serialNumber || ticket.productSerialNo],
    ['Product Name', (ticket) => ticket.productId || ticket.manualProductName],
    ['Type of Complaint', (ticket) => ticket.complaintTypeId],
    ['Details of Complaint', (ticket) => ticket.complaintDetail],
    ['Discom', (ticket) => ticket.discomId],
    ['Circle', (ticket) => ticket.circleId],
    ['Division', (ticket) => ticket.divisionId],
    ['Sub Division', (ticket) => ticket.subDivisionId],
    ['Site Name', (ticket) => ticket.siteName],
];

/** The labels of the fields still empty on a manual ticket of such a branch. */
const missingTicketFields = (ticket) => REQUIRED.filter(([, read]) => !String(read(ticket) || '').trim()).map(([label]) => label);

module.exports = { isItDepartment, needsAllTicketFields, missingTicketFields };
