import React, { useEffect, useMemo, useState } from 'react';
import { BarChart, Bar, CartesianGrid, Cell, LabelList, Tooltip, XAxis, YAxis } from 'recharts';
import { MdAutoGraph, MdCancel, MdCheckCircle, MdInfo, MdWarning } from 'react-icons/md';
import { toast } from 'react-toastify';
import ChartCard, { NoData } from '../components/ChartCard';
import SearchableSelect from '../components/SearchableSelect';
import { customerService, pricingAnalyticsService, productService } from '../services/api';
import { formatDate } from '../utils/helpers';
import { AXIS, CHART_COLORS, COLUMN, GRID } from '../utils/chartStyle';
import { formatMoney, formatPercent } from '../utils/formatters';

// The rules a new quotation is checked against (backend/controllers/quotationController.js)
const APPROVAL_MARGIN = 10;
const APPROVAL_TOTAL = 1000000;

const LIST_SIZE = 50;
const SEARCH_DELAY_MS = 300;
const OTHER_COLOR = '#94a3b8';
const FIELD = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-bold focus:ring-4 focus:ring-primary-500/10 focus:border-primary-500 outline-none transition-all';
const PICKER = `${FIELD} flex items-center justify-between gap-2 text-left`;

const BASIS = {
    customer: 'with this customer',
    product: 'for this product',
    state: 'in this state',
    all: 'of all customers and products'
};

const listOf = (res) => (Array.isArray(res.data) ? res.data : res.data?.data || []);
const round1 = (value) => Math.round(value * 10) / 10;

/** A picker's records: the first ones at once, the matching ones as the user types. */
const useSearchList = (fetchList, failText) => {
    const [records, setRecords] = useState([]);
    const [text, setText] = useState('');

    useEffect(() => {
        let current = true;
        const timer = setTimeout(() => {
            fetchList({ page: 1, limit: LIST_SIZE, search: text.trim() || undefined })
                .then((res) => { if (current) setRecords(listOf(res)); })
                .catch((err) => {
                    console.error(failText, err);
                    if (current) toast.error(failText);
                });
        }, text ? SEARCH_DELAY_MS : 0);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [fetchList, failText, text]);

    return [records, setText];
};

const fetchCustomers = (params) => customerService.getAll({ ...params, excludeEmployees: true });
const fetchProducts = (params) => productService.getAll(params);

/** The chosen record stays in the list while the user searches for another one. */
const optionsOf = (records, chosen, label) => [
    ...(chosen && !records.some((record) => record._id === chosen._id) ? [chosen] : []),
    ...records
].map((record) => ({ value: record._id, label: label(record) }));

const customerName = (customer) => customer.companyName || customer.customerName;
const productName = (product) => `${product.productName}${product.productCode ? ` (${product.productCode})` : ''}`;

/** What the typed price comes to. The margin is null without a cost price. */
const workOut = ({ price, cost, quantity, discount, gst }) => {
    const net = price * (1 - discount / 100);
    const total = net * quantity;
    const known = price > 0 && cost > 0;
    return {
        net,
        total,
        totalWithGst: total * (1 + gst / 100),
        margin: known && net > 0 ? round1(((net - cost) / net) * 100) : null,
        // A quotation is checked on its price before the discount
        marginBeforeDiscount: known ? ((price - cost) / price) * 100 : null,
        belowCost: known && net < cost
    };
};

const adviceOf = ({ price, cost, discount }, result, insights) => {
    if (!(price > 0)) return [{ type: 'info', text: 'Choose a product or type a unit price to see the result.' }];
    const advice = [];
    if (result.marginBeforeDiscount === null) {
        advice.push({ type: 'info', text: 'No cost price is saved for this product. Type one to see the margin.' });
    } else if (result.marginBeforeDiscount < 0) {
        advice.push({ type: 'error', text: 'The unit price is below the cost price. A quotation with this price is not accepted.' });
    } else if (result.belowCost) {
        advice.push({ type: 'error', text: `With this discount you sell below cost. The highest discount without a loss is ${Math.floor((1 - cost / price) * 1000) / 10}%.` });
    } else if (result.marginBeforeDiscount < APPROVAL_MARGIN) {
        advice.push({ type: 'warn', text: `The margin before discount is below ${APPROVAL_MARGIN}%, so the quotation needs approval.` });
    } else if (result.margin < APPROVAL_MARGIN) {
        advice.push({ type: 'warn', text: `The discount brings the margin down to ${result.margin}%. A discount of up to ${Math.max(0, Math.floor((1 - cost / (price * (1 - APPROVAL_MARGIN / 100))) * 1000) / 10)}% keeps it at ${APPROVAL_MARGIN}% or more.` });
    } else {
        advice.push({ type: 'success', text: `The margin after discount is ${result.margin}%.` });
    }
    if (result.totalWithGst > APPROVAL_TOTAL) {
        advice.push({ type: 'warn', text: `The total with GST is ${formatMoney(result.totalWithGst)}. A quotation above ${formatMoney(APPROVAL_TOTAL)} needs approval.` });
    }
    const usual = insights?.averageDiscount;
    const compared = usual && [['product', 'for this product'], ['customer', 'for this customer'], ['all', 'on all quotations']]
        .find(([key]) => usual[key] !== null);
    if (compared) {
        const difference = round1(discount - usual[compared[0]]);
        if (difference !== 0) {
            advice.push({
                type: 'info',
                text: `Your discount is ${Math.abs(difference)} ${Math.abs(difference) === 1 ? 'point' : 'points'} ${difference > 0 ? 'higher' : 'lower'} than your average ${compared[1]} (${usual[compared[0]]}%).`
            });
        }
    }
    return advice;
};

const ADVICE_ICONS = {
    error: <MdCancel className="text-rose-500" size={18} />,
    warn: <MdWarning className="text-amber-500" size={18} />,
    success: <MdCheckCircle className="text-emerald-500" size={18} />,
    info: <MdInfo className="text-primary-500" size={18} />
};

const Field = ({ label, children }) => (
    <label className="block space-y-1">
        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">{label}</span>
        {children}
    </label>
);

const numberIn = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));

const AIPricingInsights = () => {
    const [customers, searchCustomers] = useSearchList(fetchCustomers, 'Could not load the customers');
    const [products, searchProducts] = useSearchList(fetchProducts, 'Could not load the products');
    const [customer, setCustomer] = useState(null);
    const [product, setProduct] = useState(null);
    const [form, setForm] = useState({ price: '', cost: '', quantity: '1', discount: '0', state: '' });
    const [insights, setInsights] = useState(null);
    const [failed, setFailed] = useState(false);

    const change = (field) => (event) => setForm((previous) => ({ ...previous, [field]: event.target.value }));

    const chooseProduct = (id) => {
        const chosen = [product, ...products].find((record) => record?._id === id) || null;
        setProduct(chosen);
        setForm((previous) => ({ ...previous, price: chosen?.basePrice || '', cost: chosen?.pricing?.baseCost || '' }));
    };
    const chooseCustomer = (id) => {
        const chosen = [customer, ...customers].find((record) => record?._id === id) || null;
        setCustomer(chosen);
        setForm((previous) => ({ ...previous, state: chosen?.billingAddress?.state || '' }));
    };

    useEffect(() => {
        let current = true;
        pricingAnalyticsService.getPricingInsights({
            productId: product?._id,
            customerId: customer?._id,
            state: form.state || undefined
        }).then((res) => {
            if (!current) return;
            setInsights(res.data);
            setFailed(false);
        }).catch((err) => {
            if (!current) return;
            console.error('Error loading pricing insights:', err);
            setInsights(null);
            setFailed(true);
        });
        return () => { current = false; };
    }, [product, customer, form.state]);

    const values = useMemo(() => ({
        price: numberIn(form.price, 0, Infinity),
        cost: numberIn(form.cost, 0, Infinity),
        quantity: numberIn(form.quantity, 0, Infinity),
        discount: numberIn(form.discount, 0, 100),
        gst: product?.gstPercentage || 0
    }), [form, product]);
    const result = workOut(values);
    const needsApproval = (result.marginBeforeDiscount !== null && result.marginBeforeDiscount < APPROVAL_MARGIN)
        || result.totalWithGst > APPROVAL_TOTAL;

    const state = insights?.state || form.state;
    const stateNames = [...new Set([...(insights?.states || []).map((row) => row.state), state].filter(Boolean))].sort();
    const winRate = insights?.winRate;
    const average = insights?.averageDiscount;
    const comparison = average
        ? [
            { name: 'This price', discount: values.discount },
            { name: 'Product', discount: average.product },
            { name: 'Customer', discount: average.customer },
            { name: 'State', discount: average.state },
            { name: 'All', discount: average.all }
        ].filter((row) => row.discount !== null)
        : [];
    const states = (insights?.states || []).filter((row) => row.averageDiscount !== null).slice(0, 8);
    const closedText = insights && !insights.closedQuotations
        ? 'No quotation has become an order or been rejected yet.'
        : '';
    const loadingText = failed ? 'The past quotations could not be loaded. Open the page again to retry.' : 'Loading...';

    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-3xl font-black text-slate-900 tracking-tight font-outfit uppercase flex items-center gap-3">
                    <MdAutoGraph className="text-primary-600" />
                    AI Pricing & Win Insights
                </h1>
                <p className="text-slate-500 font-medium">Check a price before you quote it, next to your own past quotations.</p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="bg-white p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm space-y-4 lg:col-span-1">
                    <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">The price to check</h3>
                    <div className="space-y-1">
                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Customer</span>
                        <SearchableSelect
                            options={optionsOf(customers, customer, customerName)}
                            value={customer?._id || ''}
                            onChange={chooseCustomer}
                            onSearchChange={searchCustomers}
                            placeholder="Select customer"
                            noResultsText="No customer found"
                            inputClass={PICKER}
                        />
                    </div>
                    <div className="space-y-1">
                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Product</span>
                        <SearchableSelect
                            options={optionsOf(products, product, productName)}
                            value={product?._id || ''}
                            onChange={chooseProduct}
                            onSearchChange={searchProducts}
                            placeholder="Select product"
                            noResultsText="No product found"
                            inputClass={PICKER}
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <Field label="Unit price (₹)">
                            <input type="number" min="0" value={form.price} onChange={change('price')} className={FIELD} />
                        </Field>
                        <Field label="Cost price (₹)">
                            <input type="number" min="0" value={form.cost} onChange={change('cost')} placeholder="Not saved" className={FIELD} />
                        </Field>
                        <Field label="Quantity">
                            <input type="number" min="1" value={form.quantity} onChange={change('quantity')} className={FIELD} />
                        </Field>
                        <Field label="Discount (%)">
                            <input type="number" min="0" max="100" value={form.discount} onChange={change('discount')} className={FIELD} />
                        </Field>
                    </div>
                    <Field label="State">
                        <select value={state} onChange={change('state')} className={FIELD}>
                            <option value="">All states</option>
                            {stateNames.map((name) => <option key={name} value={name}>{name}</option>)}
                        </select>
                    </Field>
                </div>

                <div className="lg:col-span-2 space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div className="bg-white p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
                            <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">Past win rate</h3>
                            {!insights && <NoData className="py-6">{loadingText}</NoData>}
                            {insights && !winRate && (
                                <NoData className="py-6">
                                    {`Not enough quotations yet: ${insights.closedQuotations} closed so far, at least ${insights.minimumClosed} are needed.`}
                                </NoData>
                            )}
                            {winRate && (
                                <div>
                                    <div className="text-5xl font-black text-slate-900">{winRate.rate}%</div>
                                    <p className="text-sm font-medium text-slate-500 mt-2">
                                        {`${winRate.won} of ${winRate.closed} closed quotations ${BASIS[winRate.basis]} became an order.`}
                                    </p>
                                    <p className="text-xs font-medium text-slate-500 mt-2">
                                        This is your history, not a forecast for this price.
                                    </p>
                                </div>
                            )}
                            <dl className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                                {[
                                    ['Price after discount', values.price > 0 ? formatMoney(result.net) : '-'],
                                    ['Total with GST', values.price > 0 ? formatMoney(result.totalWithGst) : '-'],
                                    ['Margin after discount', formatPercent(result.margin)],
                                    ['Approval', values.price > 0 ? (needsApproval ? 'Needed' : 'Not needed') : '-']
                                ].map(([label, value]) => (
                                    <div key={label}>
                                        <dt className="text-[10px] font-black text-slate-500 uppercase tracking-widest">{label}</dt>
                                        <dd className="text-sm font-black text-slate-900 mt-0.5">{value}</dd>
                                    </div>
                                ))}
                            </dl>
                        </div>

                        <ChartCard
                            title="Your discount and your average"
                            note="Average discount on closed quotations, in %"
                            height="h-60"
                            empty={!insights ? loadingText : closedText}
                        >
                            <BarChart data={comparison} margin={{ top: 20 }}>
                                <CartesianGrid {...GRID} />
                                <XAxis dataKey="name" {...AXIS} fontSize={10} interval={0} />
                                <YAxis {...AXIS} width={40} unit="%" />
                                <Tooltip cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} formatter={formatPercent} />
                                <Bar dataKey="discount" name="Discount" {...COLUMN}>
                                    <LabelList dataKey="discount" position="top" formatter={formatPercent} fill="#64748b" fontSize={11} fontWeight={700} />
                                    {comparison.map((row) => (
                                        <Cell key={row.name} fill={row.name === 'This price' ? CHART_COLORS.second : CHART_COLORS.main} />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ChartCard>
                    </div>

                    <div className="bg-white p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
                        <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">What to check</h3>
                        <ul className="space-y-3">
                            {adviceOf(values, result, insights).map((advice) => (
                                <li key={advice.text} className="flex gap-3 items-start text-sm font-medium text-slate-700">
                                    <span className="mt-0.5 flex-shrink-0">{ADVICE_ICONS[advice.type]}</span>
                                    <span>{advice.text}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                <div className="bg-white p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm space-y-4 lg:col-span-3">
                    <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">Past quotations of this product</h3>
                    {insights?.history.length ? (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs whitespace-nowrap">
                                <thead className="bg-slate-50 text-slate-500 uppercase font-black tracking-widest">
                                    <tr>
                                        <th className="px-3 py-3">Customer</th>
                                        <th className="px-3 py-3 text-right">Qty</th>
                                        <th className="px-3 py-3 text-right">Rate</th>
                                        <th className="px-3 py-3 text-right">Discount</th>
                                        <th className="px-3 py-3">Result</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                                    {insights.history.map((row, index) => (
                                        <tr key={`${row.quotationNo}-${index}`}>
                                            <td className="px-3 py-3">
                                                <div className="font-bold text-slate-900 max-w-[14rem] truncate" title={row.customer}>{row.customer || '-'}</div>
                                                <div className="text-slate-500">{row.quotationNo} • {formatDate(row.date)}</div>
                                            </td>
                                            <td className="px-3 py-3 text-right">{row.quantity}</td>
                                            <td className="px-3 py-3 text-right">{formatMoney(row.rate)}</td>
                                            <td className="px-3 py-3 text-right">{formatPercent(row.discount)}</td>
                                            <td className="px-3 py-3">
                                                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-black ${row.won ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                                    {row.won ? 'Won' : 'Not won'}
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <NoData className="h-64">
                            {!insights && loadingText}
                            {insights && (product ? 'This product has no closed quotation yet.' : 'Choose a product to see its past quotations.')}
                        </NoData>
                    )}
                </div>

                <ChartCard
                    className="lg:col-span-2"
                    title="Average discount by state"
                    note="Closed quotations, by the customer's state"
                    empty={!insights ? loadingText : closedText || (states.length ? '' : 'The customers of the closed quotations have no state saved.')}
                >
                    <BarChart data={states}>
                        <CartesianGrid {...GRID} />
                        <XAxis dataKey="state" {...AXIS} />
                        <YAxis {...AXIS} width={40} unit="%" />
                        <Tooltip
                            cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                            formatter={(value, name, { payload }) => [`${value}% (${payload.won} of ${payload.closed} quotations won)`, name]}
                        />
                        <Bar dataKey="averageDiscount" name="Average discount" {...COLUMN}>
                            {states.map((row) => (
                                <Cell key={row.state} fill={!state || row.state === state ? CHART_COLORS.main : OTHER_COLOR} />
                            ))}
                        </Bar>
                    </BarChart>
                </ChartCard>
            </div>
        </div>
    );
};

export default AIPricingInsights;
