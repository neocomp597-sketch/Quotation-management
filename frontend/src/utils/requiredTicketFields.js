/*
 * ULARIA (client, 2026-12-31): the manual ticket form is submitted there only with all of these filled
 * in. The server checks the same list (backend/config/requiredTicketFields.js).
 */
const STRICT_BRANCHES = ['ularia'];

export const needsAllTicketFields = (branch) => STRICT_BRANCHES.includes(String(branch?.name || '').trim().toLowerCase());

/** The labels of the fields still empty; `typedProduct`: the product name is entered by hand. */
export const missingTicketFields = (form, { typedProduct = false } = {}) => [
    ['Product Serial No.', form.serialNumber],
    ['Product Name', typedProduct ? form.customProductName : form.productId],
    ['Type of Complaint', form.complaintTypeId],
    ['Details of Complaint', form.complaintDetail],
    ['Discom', form.discomId],
    ['Circle', form.circleId],
    ['Division', form.divisionId],
    ['Sub Division', form.subDivisionId],
    ['Site Name', form.siteName],
].filter(([, value]) => !String(value || '').trim()).map(([label]) => label);
