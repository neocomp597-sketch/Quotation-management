import React, { useCallback, useEffect, useState } from 'react';
import { BarChart, Bar, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from 'recharts';
import { MdCurrencyRupee, MdHourglassEmpty, MdOutlinePriceCheck, MdRefresh, MdTrendingDown } from 'react-icons/md';
import { toast } from 'react-toastify';
import ChartCard from '../components/ChartCard';
import { pricingAnalyticsService } from '../services/api';
import { AXIS, CHART_COLORS, COLUMN, GRID } from '../utils/chartStyle';
import { formatMoney, formatMoneyShort, formatPercent } from '../utils/formatters';

const count = (number, one, many = `${one}s`) => `${number.toLocaleString('en-IN')} ${number === 1 ? one : many}`;

/** The change on last month; there is none to show when last month had no invoice. */
const monthChange = ({ thisMonth, lastMonth }) => {
    if (!lastMonth) return `This month ${formatMoney(thisMonth)}`;
    const change = Math.round(((thisMonth - lastMonth) / lastMonth) * 100);
    return `This month ${formatMoney(thisMonth)} (${change > 0 ? '+' : ''}${change}% on last month)`;
};

const cardsOf = ({ revenue, discount, margin, approval }) => [
    {
        title: 'Invoiced Revenue',
        value: formatMoney(revenue.total),
        note: revenue.invoices ? `${count(revenue.invoices, 'invoice')}, with GST. ${monthChange(revenue)}` : 'No invoice in the last 12 months',
        icon: <MdCurrencyRupee size={24} />
    },
    {
        title: 'Discount Given',
        value: discount.orders ? formatMoney(discount.given) : '-',
        note: discount.orders
            ? `${formatPercent(discount.percent)} of the price, on ${count(discount.orders, 'quotation')} that became an order`
            : 'No quotation became an order in the last 12 months',
        icon: <MdTrendingDown size={24} />
    },
    {
        title: 'Average Quotation Margin',
        value: formatPercent(margin.percent),
        note: margin.percent === null
            ? 'No cost price is saved for the quoted products'
            : `From ${margin.itemsWithCost} of ${count(margin.items, 'quoted item')}; the others have no cost price`,
        icon: <MdOutlinePriceCheck size={24} />
    },
    {
        title: 'Waiting for Approval',
        value: formatPercent(approval.percent),
        note: approval.quotations ? `${approval.pending} of ${count(approval.quotations, 'quotation')}` : 'No quotation in the last 12 months',
        icon: <MdHourglassEmpty size={24} />
    }
];

const RevenueAnalytics = () => {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            setData((await pricingAnalyticsService.getRevenueAnalytics()).data);
        } catch (err) {
            console.error('Error loading revenue analytics:', err);
            toast.error(err.response?.data?.message || 'Could not load the revenue figures');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    return (
        <div className="space-y-6">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-black text-slate-900 tracking-tight font-outfit uppercase">Revenue & Pricing Analytics</h1>
                    <p className="text-slate-500 font-medium">Your own invoices and quotations of the last 12 months. Drafts are not counted.</p>
                </div>
                <button
                    type="button"
                    onClick={load}
                    disabled={loading}
                    title="Refresh"
                    aria-label="Refresh"
                    className="p-3 bg-white border border-slate-200 rounded-2xl text-slate-600 hover:text-primary-600 transition-colors disabled:opacity-50"
                >
                    <MdRefresh size={20} className={loading ? 'animate-spin' : ''} />
                </button>
            </div>

            {!data && (
                <p className="py-20 text-center text-sm font-bold text-slate-500">
                    {loading ? 'Loading the figures...' : 'The figures could not be loaded. Press Refresh to try again.'}
                </p>
            )}

            {data && (
                <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
                        {cardsOf(data).map((card) => (
                            <div key={card.title} className="p-6 bg-white rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
                                <div className="flex justify-between items-center gap-3 text-slate-500">
                                    <span className="text-[10px] font-black uppercase tracking-widest">{card.title}</span>
                                    <div className="p-2 bg-slate-50 rounded-xl text-slate-600">{card.icon}</div>
                                </div>
                                <h2 className="text-2xl font-black text-slate-900">{card.value}</h2>
                                <p className="text-xs font-medium text-slate-500">{card.note}</p>
                            </div>
                        ))}
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        <ChartCard
                            title="Invoiced Revenue by Month"
                            note="Invoice totals, with GST"
                            empty={data.revenue.invoices ? '' : 'No invoice in the last 12 months. The chart fills as invoices are created.'}
                        >
                            <BarChart data={data.months}>
                                <CartesianGrid {...GRID} />
                                <XAxis dataKey="month" {...AXIS} />
                                <YAxis {...AXIS} width={56} tickFormatter={formatMoneyShort} />
                                <Tooltip cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} formatter={formatMoney} />
                                <Bar dataKey="revenue" name="Invoiced" fill={CHART_COLORS.main} {...COLUMN} />
                            </BarChart>
                        </ChartCard>

                        <ChartCard
                            title="Discounts by Month"
                            note="By quotation date"
                            empty={data.months.some((month) => month.offered > 0) ? '' : 'No discount on any quotation of the last 12 months.'}
                        >
                            <BarChart data={data.months} barGap={2}>
                                <CartesianGrid {...GRID} />
                                <XAxis dataKey="month" {...AXIS} />
                                <YAxis {...AXIS} width={56} tickFormatter={formatMoneyShort} />
                                <Tooltip cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} formatter={formatMoney} />
                                <Legend itemSorter={null} formatter={(value) => <span className="text-xs font-bold text-slate-600">{value}</span>} />
                                <Bar dataKey="offered" name="Offered in all quotations" fill={CHART_COLORS.second} {...COLUMN} />
                                <Bar dataKey="given" name="Given in orders" fill={CHART_COLORS.main} {...COLUMN} />
                            </BarChart>
                        </ChartCard>
                    </div>
                </>
            )}
        </div>
    );
};

export default RevenueAnalytics;
