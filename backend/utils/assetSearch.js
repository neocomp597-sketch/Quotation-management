const Customer = require('../models/Customer');
const EmployeeProfile = require('../models/EmployeeProfile');
const Product = require('../models/Product');

/**
 * Searching serial numbers by customer or product. The screens show these from their masters, while
 * a serial only keeps a copy of the names: blank on serials saved by invoices and the warranty and
 * ticket imports, and old after a rename. So the masters are searched as well, in the whole company
 * as the screens' own lookups are, because a serial's customer can be of another branch. The rest of
 * each list's filter still limits the rows to the user's branch and MGR access.
 */

const MAX_EMAILS = 50;
const escapePattern = (text) => text.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

/**
 * The email IDs of a search holding several (client, 2026-12-26), separated by commas, semicolons or
 * spaces; empty when the text is anything else. The last one may still be half typed.
 */
const searchedEmails = (text) => {
    const typed = String(text ?? '').trim();
    if (!/[\s,;]/.test(typed)) return [];
    const parts = typed.split(/[\s,;]+/).filter(Boolean);
    const isList = parts.every((part, index) => part.includes('@') || (index > 0 && index === parts.length - 1));
    if (!isList) return [];
    return [...new Set(parts.filter((part) => part.includes('@')).map((part) => part.toLowerCase()))].slice(0, MAX_EMAILS);
};

// What was typed, as a pattern: regex characters are plain text, and a space matches any run of
// spaces because the screen shows double and non-breaking spaces as one. Several email IDs match
// any one of them, each in full (ram@ must not bring sriram@ too).
const searchPattern = (text) => {
    const emails = searchedEmails(text);
    if (emails.length) return new RegExp(`^\\s*(?:${emails.map(escapePattern).join('|')})\\s*$`, 'i');
    return new RegExp(escapePattern(String(text ?? '').trim()).replace(/\s+/g, '[\\s\\xA0]+'), 'i');
};

/**
 * The customers and products whose name or code matches `pattern`. An employee's customer also
 * matches on the External Employee ID and email, which Serial No Transfer shows for them; any
 * customer matches on their own email once an email ID (with its @) is searched.
 */
const matchingMasterIds = async (companyId, pattern) => {
    const employeeIds = await EmployeeProfile.find({ companyId, $or: [{ externalEmployeeCode: pattern }, { email: pattern }] }).distinct('_id');
    const [customerIds, productIds] = await Promise.all([
        Customer.find({
            companyId,
            $or: [{ companyName: pattern }, { customerName: pattern }, { externalCode: pattern }, { employeeProfileId: { $in: employeeIds } }, ...(pattern.source.includes('@') ? [{ email: pattern }] : [])]
        }).distinct('_id'),
        Product.find({ companyId, $or: [{ productName: pattern }, { productCode: pattern }] }).distinct('_id')
    ]);
    return { customerIds, productIds };
};

/** Conditions for searching serials on every column of Invoice Bulk Upload. */
const assetSearchConditions = async (companyId, text) => {
    const pattern = searchPattern(text);
    const { customerIds, productIds } = await matchingMasterIds(companyId, pattern);
    return [
        { serialNumber: pattern },
        { productCode: pattern },
        { productName: pattern },
        { invoiceNumber: pattern },
        { customerNameStr: pattern },
        { customerCode: pattern },
        { customerId: { $in: customerIds } },
        { productId: { $in: productIds } }
    ];
};

module.exports = { searchPattern, matchingMasterIds, assetSearchConditions };
