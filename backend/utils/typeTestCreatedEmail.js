const sendEmail = require('./sendEmail');
const { formatDate } = require('./dateFormat');
const { clean, appUrl, noticeHtml, noticeText } = require('./noticeEmail');

const mgrText = (mgr) => clean(mgr?.description || mgr?.code) || '-';

/**
 * Emails the person a new type test record names under "Test conducted by" (client, 2026-12-26), at
 * the Email ID on the record. `record` has its product (with mgr2 / mgr3) and ownerId populated.
 * Never throws, so callers need not wait for it: a mail problem must not fail the saved record.
 */
const sendTypeTestCreatedEmail = async ({ record, createdBy }) => {
    try {
        const to = clean(record.conductedByEmail || record.ownerId?.email).toLowerCase();
        if (!to) {
            console.warn(`[Type Test Email] ${record._id}: the person who conducted the test has no email address.`);
            return null;
        }
        const product = record.productId || {};
        const name = clean(record.ownerId?.name) || to;
        const url = appUrl(`/type-tests?open=${record._id}`);
        const values = {
            product_name: clean([product.productCode, product.productName].filter(Boolean).join(' - ')) || '-',
            category: mgrText(product.mgr2),
            sub_category: mgrText(product.mgr3),
            model: clean(record.modelName) || '-',
            test_name: clean(record.testName) || '-',
            standard: clean(record.testStandard) || '-',
            laboratory: clean(record.testingAgency) || '-',
            test_status: clean(record.status) || '-',
            certificate_no: clean(record.currentCertificate?.certificateNo) || '-',
            valid_until: record.currentCertificate?.validUntil ? formatDate(record.currentCertificate.validUntil) : '-',
            created_by: clean(createdBy) || 'ARCRM'
        };
        const rows = [
            ['Product Category', values.category], ['Sub Category', values.sub_category], ['Product', values.product_name],
            ['Model', values.model], ['Test', values.test_name], ['Standard', values.standard], ['Laboratory', values.laboratory],
            ['Test status', values.test_status], ['Certificate', values.certificate_no], ['Valid until', values.valid_until],
            ['Recorded by', values.created_by]
        ];
        const notice = { heading: 'Type test record created', name, intro: 'The type test record below has been created with you as the person who conducted the test.', rows, url, button: 'Open record' };

        // The template id is always given: without one, sendEmail's MSG91 route uses the OTP template.
        const result = await sendEmail({
            to,
            name,
            subject: `Type test record created: ${values.test_name} - ${clean(product.productName) || values.product_name}`,
            html: noticeHtml(notice),
            text: noticeText(notice),
            template_id: process.env.MSG91_TYPE_TEST_TEMPLATE_ID || 'type_test_created',
            variables: { employee_name: name, ...values, record_url: url }
        });
        if (!result?.success) console.warn(`[Type Test Email] ${record._id} to ${to} failed:`, result?.error || 'Unknown error');
        return result;
    } catch (err) {
        console.warn(`[Type Test Email] ${record?._id || ''} failed:`, err.message);
        return null;
    }
};

module.exports = { sendTypeTestCreatedEmail };
