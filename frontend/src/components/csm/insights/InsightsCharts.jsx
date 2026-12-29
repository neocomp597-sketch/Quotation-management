import React, { useState } from 'react';
import {
    ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area, BarChart, Bar, LabelList,
    XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts';
import {
    MdArrowUpward, MdArrowDownward, MdCheck, MdCheckCircle, MdSchedule, MdErrorOutline, MdWarningAmber,
    MdChevronRight, MdExpandLess, MdExpandMore, MdTableRows, MdShowChart, MdBarChart, MdInfoOutline,
} from 'react-icons/md';
import { fmtBucket, fmtCount, fmtHours, fmtPct, share } from './insightsKit';

// ─── Building blocks ────────────────────────────────────────────────────────
const CARD_CLASS = 'bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700/60 shadow-sm p-4 sm:p-5 min-w-0';

const CardHeading = ({ title, subtitle }) => (
    <div className="min-w-0">
        <h2 className="text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-tight">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{subtitle}</p>}
    </div>
);

export const Card = ({ title, subtitle, action, className = '', children }) => (
    <section className={`${CARD_CLASS} ${className}`}>
        <div className="flex items-start justify-between gap-3 mb-4">
            <CardHeading title={title} subtitle={subtitle} />
            {action}
        </div>
        {children}
    </section>
);

/** A card that shows only its heading until it is tapped open. */
export const CollapsibleCard = ({ title, subtitle, children }) => {
    const [open, setOpen] = useState(false);
    const Icon = open ? MdExpandLess : MdExpandMore;
    return (
        <section className={`${CARD_CLASS} self-start`}>
            <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                className="w-full flex items-center justify-between gap-3 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            >
                <CardHeading title={title} subtitle={subtitle} />
                <Icon className="shrink-0 text-slate-400" size={22} aria-hidden="true" />
            </button>
            {open && <div className="mt-4">{children}</div>}
        </section>
    );
};

export const Empty = ({ children = 'No tickets for these filters.' }) => (
    <div className="flex flex-col items-center justify-center gap-2 text-center py-8 px-4">
        <MdInfoOutline className="text-slate-400" size={22} />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400 max-w-xs">{children}</p>
    </div>
);

const ToggleButton = ({ active, onClick, children, label }) => (
    <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        title={label}
        className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-semibold border transition-colors ${active
            ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-600 dark:hover:bg-slate-700'}`}
    >
        {children}
    </button>
);

const ChartTooltip = ({ title, rows }) => (
    <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg px-3 py-2 text-xs min-w-[140px]">
        {title && <p className="font-bold text-slate-900 dark:text-slate-100 mb-1">{title}</p>}
        {rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-4 py-0.5">
                <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    {row.color && <span className="w-2.5 h-2.5 rounded-sm" style={{ background: row.color }} />}
                    {row.label}
                </span>
                <span className="font-bold tabular-nums text-slate-900 dark:text-slate-100">{row.value}</span>
            </div>
        ))}
    </div>
);

const ShowAll = ({ expanded, total, onToggle }) => (
    <button type="button" onClick={onToggle} className="mt-2 ml-2.5 text-xs font-semibold text-primary-700 dark:text-primary-400 hover:underline">
        {expanded ? 'Show fewer' : `Show all ${total}`}
    </button>
);

const Swatch = ({ color, className = '' }) => (
    <span className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${className}`} style={{ background: color }} />
);

const selectableRow = (selected, clickable) => `w-full text-left rounded-xl transition-colors ${clickable ? 'hover:bg-slate-50 dark:hover:bg-slate-700/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500' : 'cursor-default'} ${selected ? 'bg-primary-50 ring-1 ring-primary-200 dark:bg-primary-900/30 dark:ring-primary-700' : ''}`;

// ─── Cards at the top ───────────────────────────────────────────────────────
const TONES = {
    good: 'text-emerald-700 dark:text-emerald-400',
    bad: 'text-rose-600 dark:text-rose-400',
    neutral: 'text-slate-500 dark:text-slate-400',
};

export const KpiCard = ({ label, value, sub, change, icon: Icon, iconClass, onClick, active, meter, meterColor }) => {
    const Tag = onClick ? 'button' : 'div';
    return (
        <Tag
            type={onClick ? 'button' : undefined}
            onClick={onClick}
            aria-pressed={onClick ? Boolean(active) : undefined}
            className={`relative text-left bg-white dark:bg-slate-800 rounded-2xl border p-3.5 sm:p-4 shadow-sm transition-all min-w-0 ${active
                ? 'border-primary-400 ring-2 ring-primary-200 dark:border-primary-500 dark:ring-primary-800'
                : 'border-slate-200/80 dark:border-slate-700/60'} ${onClick ? 'hover:shadow-md hover:-translate-y-0.5 active:translate-y-0' : ''}`}
        >
            <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 truncate">{label}</p>
                {Icon && (
                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${iconClass || 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
                        <Icon size={16} />
                    </span>
                )}
            </div>
            <p className="mt-1.5 text-2xl sm:text-[28px] leading-none font-extrabold text-slate-900 dark:text-white">{value}</p>
            {meter !== undefined && meter !== null && (
                <div className="mt-2 h-1.5 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden" aria-hidden="true">
                    <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, meter))}%`, background: meterColor }} />
                </div>
            )}
            {sub && <p className="mt-1.5 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate">{sub}</p>}
            {change && (
                <p className={`mt-1 flex items-center gap-0.5 text-[11px] font-semibold ${TONES[change.tone]}`}>
                    {change.direction === 'up' && <MdArrowUpward size={12} aria-hidden="true" />}
                    {change.direction === 'down' && <MdArrowDownward size={12} aria-hidden="true" />}
                    <span className="truncate">{change.text}</span>
                </p>
            )}
        </Tag>
    );
};

// ─── Donut with its legend ──────────────────────────────────────────────────
/**
 * A donut of a few fixed parts (at most six), the total in the middle and a legend with each part's
 * count and share; a legend row or a slice is tapped to filter by it.
 */
export const DonutChart = ({ rows, centerLabel, surface, onSelect, isSelected }) => {
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    const slices = rows.filter((row) => row.value > 0);
    if (!total) return <Empty />;
    return (
        <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-5">
            <div className="relative w-40 h-40 sm:w-44 sm:h-44 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                        <Pie
                            data={slices}
                            dataKey="value"
                            nameKey="name"
                            innerRadius="66%"
                            outerRadius="100%"
                            startAngle={90}
                            endAngle={-270}
                            stroke={surface}
                            strokeWidth={2}
                            onClick={onSelect ? (_, index) => onSelect(slices[index]) : undefined}
                            className={onSelect ? 'cursor-pointer' : ''}
                        >
                            {slices.map((row) => <Cell key={row.id} fill={row.color} />)}
                        </Pie>
                        <Tooltip
                            content={({ active, payload }) => (active && payload?.length ? (
                                <ChartTooltip
                                    title={payload[0].name}
                                    rows={[{ label: 'Tickets', value: `${fmtCount(payload[0].value)} · ${share(payload[0].value, total)}%` }]}
                                />
                            ) : null)}
                        />
                    </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <span className="text-2xl font-extrabold text-slate-900 dark:text-white leading-none">{fmtCount(total)}</span>
                    <span className="mt-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">{centerLabel}</span>
                </div>
            </div>
            <ul className="w-full flex-1 space-y-1 min-w-0">
                {rows.map((row) => {
                    const selected = isSelected?.(row);
                    return (
                        <li key={row.id}>
                            <button
                                type="button"
                                disabled={!onSelect}
                                onClick={() => onSelect?.(row)}
                                aria-pressed={onSelect ? Boolean(selected) : undefined}
                                className={`${selectableRow(selected, Boolean(onSelect))} flex items-center gap-3 px-2.5 py-2 ${row.value ? '' : 'opacity-50'}`}
                            >
                                <Swatch color={row.color} />
                                <span className="flex-1 min-w-0">
                                    <span className="block text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate">{row.name}</span>
                                    {row.detail && <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">{row.detail}</span>}
                                </span>
                                <span className="text-[13px] font-bold tabular-nums text-slate-900 dark:text-white">{fmtCount(row.value)}</span>
                                <span className="w-11 text-right text-[11px] tabular-nums text-slate-500 dark:text-slate-400">{share(row.value, total)}%</span>
                                {selected && <MdCheck className="text-primary-600 dark:text-primary-400 shrink-0" size={16} aria-label="Filtered" />}
                            </button>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
};

// ─── Ranked bars (meter list) ───────────────────────────────────────────────
/**
 * Ranked rows with a name, a bar and the count: for lists too long for a donut (sources, complaint
 * types, MGR 1). Shows `limit` rows, then "Show all".
 */
export const MeterList = ({ rows, color, onSelect, isSelected, limit = 6, emptyText, subOf }) => {
    const [expanded, setExpanded] = useState(false);
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    const max = Math.max(...rows.map((row) => row.value), 0);
    if (!total) return <Empty>{emptyText}</Empty>;
    const shown = expanded ? rows : rows.slice(0, limit);
    return (
        <div>
            <ul className="space-y-0.5">
                {shown.map((row) => {
                    const clickable = Boolean(onSelect) && row.id !== null && row.id !== undefined && !row.others;
                    const selected = clickable && isSelected?.(row);
                    const sub = subOf?.(row);
                    return (
                        <li key={row.id ?? row.name}>
                            <button
                                type="button"
                                disabled={!clickable}
                                onClick={() => clickable && onSelect(row)}
                                aria-pressed={clickable ? Boolean(selected) : undefined}
                                className={`${selectableRow(selected, clickable)} px-2.5 py-2`}
                            >
                                <span className="flex items-baseline justify-between gap-3">
                                    <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-200 truncate">
                                        {selected && <MdCheck className="inline -mt-0.5 mr-1 text-primary-600 dark:text-primary-400" size={14} aria-label="Filtered" />}
                                        {row.name}
                                    </span>
                                    <span className="shrink-0 text-[13px] font-bold tabular-nums text-slate-900 dark:text-white">
                                        {fmtCount(row.value)}
                                        <span className="ml-1.5 text-[11px] font-medium text-slate-400 dark:text-slate-500">{share(row.value, total)}%</span>
                                    </span>
                                </span>
                                {sub && <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{sub}</span>}
                                <span className="mt-1.5 block h-2 rounded-full bg-slate-100 dark:bg-slate-700/70 overflow-hidden" aria-hidden="true">
                                    <span className="block h-full rounded-full" style={{ width: `${max ? Math.max(2, (row.value / max) * 100) : 0}%`, background: row.color || color }} />
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {rows.length > limit && <ShowAll expanded={expanded} total={rows.length} onToggle={() => setExpanded((value) => !value)} />}
        </div>
    );
};

// ─── Raised vs closed over time ─────────────────────────────────────────────
export const TrendCard = ({ trend, granularity, colors, totals }) => {
    // Bars first (client, 2026-12-28); the line is still a tap away.
    const [view, setView] = useState('bars');
    const series = [
        { key: 'created', label: 'Raised', color: colors.notStarted, total: totals.created },
        { key: 'closed', label: 'Resolved / closed', color: colors.closed, total: totals.closed },
    ];
    const hasData = trend.some((row) => row.created || row.closed);
    const step = { day: 'per day', week: 'per week', month: 'per month' }[granularity];
    const tooltip = ({ active, payload, label }) => (active && payload?.length ? (
        <ChartTooltip
            title={fmtBucket(label, granularity, false)}
            rows={series.map((item) => ({ label: item.label, color: item.color, value: fmtCount(payload[0].payload[item.key]) }))}
        />
    ) : null);
    return (
        <Card
            title="Raised vs closed"
            subtitle={`Tickets ${step}. Closed counts every ticket resolved or closed in the period.`}
            className="lg:col-span-2"
            action={(
                <div className="flex gap-1.5 shrink-0">
                    {[['bars', 'Bar', <MdBarChart size={15} />], ['line', 'Line', <MdShowChart size={15} />], ['table', 'Table', <MdTableRows size={15} />]].map(([id, label, icon]) => (
                        <ToggleButton key={id} active={view === id} onClick={() => setView(id)} label={label}>{icon}<span className="hidden sm:inline">{label}</span></ToggleButton>
                    ))}
                </div>
            )}
        >
            <div className="flex flex-wrap gap-x-5 gap-y-1 mb-3">
                {series.map((item) => (
                    <span key={item.key} className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                        <span className="w-4 h-[3px] rounded-full" style={{ background: item.color }} />
                        {item.label}
                        <span className="font-bold text-slate-900 dark:text-white tabular-nums">{fmtCount(item.total)}</span>
                    </span>
                ))}
            </div>
            {!hasData && <Empty>No tickets raised or closed in this period.</Empty>}
            {hasData && view !== 'table' && (
                <div className="h-56 sm:h-72 -ml-2">
                    <ResponsiveContainer width="100%" height="100%">
                        {view === 'bars' ? (
                            <BarChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={1} barCategoryGap="20%">
                                <CartesianGrid vertical={false} stroke={colors.grid} />
                                <XAxis
                                    dataKey="key"
                                    tickFormatter={(key) => fmtBucket(key, granularity)}
                                    tick={{ fill: colors.axis, fontSize: 11 }}
                                    tickLine={false}
                                    axisLine={{ stroke: colors.grid }}
                                    minTickGap={28}
                                    interval="preserveStartEnd"
                                />
                                <YAxis allowDecimals={false} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={32} />
                                <Tooltip cursor={{ fill: colors.grid, opacity: 0.5 }} content={tooltip} />
                                {series.map((item) => (
                                    <Bar key={item.key} dataKey={item.key} name={item.label} fill={item.color} radius={[3, 3, 0, 0]} maxBarSize={28} />
                                ))}
                            </BarChart>
                        ) : (
                            <AreaChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                                <defs>
                                    {series.map((item) => (
                                        <linearGradient key={item.key} id={`insights-${item.key}`} x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="0%" stopColor={item.color} stopOpacity={0.22} />
                                            <stop offset="100%" stopColor={item.color} stopOpacity={0} />
                                        </linearGradient>
                                    ))}
                                </defs>
                                <CartesianGrid vertical={false} stroke={colors.grid} />
                                <XAxis
                                    dataKey="key"
                                    tickFormatter={(key) => fmtBucket(key, granularity)}
                                    tick={{ fill: colors.axis, fontSize: 11 }}
                                    tickLine={false}
                                    axisLine={{ stroke: colors.grid }}
                                    minTickGap={28}
                                    interval="preserveStartEnd"
                                />
                                <YAxis allowDecimals={false} tick={{ fill: colors.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={32} />
                                <Tooltip
                                    cursor={{ stroke: colors.axis, strokeWidth: 1 }}
                                    content={tooltip}
                                />
                                {series.map((item) => (
                                    <Area
                                        key={item.key}
                                        type="monotone"
                                        dataKey={item.key}
                                        name={item.label}
                                        stroke={item.color}
                                        strokeWidth={2}
                                        fill={`url(#insights-${item.key})`}
                                        dot={false}
                                        activeDot={{ r: 4, strokeWidth: 2, stroke: colors.surface }}
                                    />
                                ))}
                            </AreaChart>
                        )}
                    </ResponsiveContainer>
                </div>
            )}
            {hasData && view === 'table' && (
                <div className="max-h-72 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
                    <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400">
                            <tr>
                                <th className="text-left font-semibold px-3 py-2">{granularity === 'month' ? 'Month' : granularity === 'week' ? 'Week' : 'Day'}</th>
                                {series.map((item) => <th key={item.key} className="text-right font-semibold px-3 py-2">{item.label}</th>)}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                            {[...trend].reverse().map((row) => (
                                <tr key={row.key} className="text-slate-700 dark:text-slate-200">
                                    <td className="px-3 py-1.5">{fmtBucket(row.key, granularity, false)}</td>
                                    {series.map((item) => <td key={item.key} className="px-3 py-1.5 text-right tabular-nums">{fmtCount(row[item.key])}</td>)}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </Card>
    );
};

// ─── Columns (ageing, time to resolve) ──────────────────────────────────────
export const ColumnChart = ({ rows, colors, emptyText, valueLabel = 'Tickets' }) => {
    if (!rows.some((row) => row.value)) return <Empty>{emptyText}</Empty>;
    return (
        <div className="h-52 sm:h-56">
            <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} margin={{ top: 20, right: 4, left: 4, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke={colors.grid} />
                    <XAxis dataKey="name" tick={{ fill: colors.axis, fontSize: 10.5 }} tickLine={false} axisLine={{ stroke: colors.grid }} interval={0} />
                    <YAxis hide allowDecimals={false} />
                    <Tooltip
                        cursor={{ fill: colors.grid, opacity: 0.5 }}
                        content={({ active, payload }) => (active && payload?.length ? (
                            <ChartTooltip title={payload[0].payload.name} rows={[{ label: valueLabel, value: fmtCount(payload[0].value) }]} />
                        ) : null)}
                    />
                    <Bar dataKey="value" fill={colors.bar} radius={[4, 4, 0, 0]} maxBarSize={40}>
                        <LabelList dataKey="value" position="top" fill={colors.ink} fontSize={11} fontWeight={700} formatter={(value) => (value ? value : '')} />
                    </Bar>
                </BarChart>
            </ResponsiveContainer>
        </div>
    );
};

// ─── Branches: stacked by status group ──────────────────────────────────────
const GROUPS = [
    { key: 'notStarted', label: 'Not started' },
    { key: 'inProgress', label: 'In progress' },
    { key: 'closed', label: 'Closed' },
    { key: 'cancelled', label: 'Cancelled' },
];

export const BranchBars = ({ rows, colors, onSelect, isSelected, limit = 8 }) => {
    const [expanded, setExpanded] = useState(false);
    if (!rows.length) return <Empty />;
    const max = Math.max(...rows.map((row) => row.total));
    const shown = expanded ? rows : rows.slice(0, limit);
    return (
        <div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3">
                {GROUPS.map((group) => (
                    <span key={group.key} className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                        <span className="w-2.5 h-2.5 rounded-sm" style={{ background: colors[group.key] }} />{group.label}
                    </span>
                ))}
            </div>
            <ul className="space-y-0.5">
                {shown.map((row) => {
                    const clickable = Boolean(onSelect) && row.id !== 'none';
                    const selected = clickable && isSelected?.(row);
                    return (
                        <li key={row.id}>
                            <button
                                type="button"
                                disabled={!clickable}
                                onClick={() => clickable && onSelect(row)}
                                aria-pressed={clickable ? Boolean(selected) : undefined}
                                title={GROUPS.map((group) => `${group.label}: ${row[group.key]}`).join(' · ')}
                                className={`${selectableRow(selected, clickable)} px-2.5 py-2`}
                            >
                                <span className="flex items-baseline justify-between gap-3">
                                    <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-200 truncate">
                                        {selected && <MdCheck className="inline -mt-0.5 mr-1 text-primary-600 dark:text-primary-400" size={14} aria-label="Filtered" />}
                                        {row.name}
                                    </span>
                                    <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                        <span className="text-[13px] font-bold text-slate-900 dark:text-white">{fmtCount(row.total)}</span>
                                        <span className="ml-1.5">{fmtCount(row.open)} open</span>
                                    </span>
                                </span>
                                <span className="mt-1.5 flex h-2.5 gap-[2px]" style={{ width: `${Math.max(3, (row.total / max) * 100)}%` }} aria-hidden="true">
                                    {GROUPS.filter((group) => row[group.key] > 0).map((group, index, list) => (
                                        <span
                                            key={group.key}
                                            className={`h-full ${index === 0 ? 'rounded-l-full' : ''} ${index === list.length - 1 ? 'rounded-r-full' : ''}`}
                                            style={{ flexGrow: row[group.key], flexBasis: 0, background: colors[group.key] }}
                                        />
                                    ))}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {rows.length > limit && <ShowAll expanded={expanded} total={rows.length} onToggle={() => setExpanded((value) => !value)} />}
        </div>
    );
};

// ─── SLA ────────────────────────────────────────────────────────────────────
const SLA_STATES = [
    { id: 'met', label: 'Met', note: 'Closed within SLA', icon: MdCheckCircle, filter: 'met' },
    { id: 'onTrack', label: 'On track', note: 'Open, not yet due', icon: MdSchedule, filter: 'met' },
    { id: 'breached', label: 'Breached', note: 'Closed after the due time', icon: MdErrorOutline, filter: 'breached' },
    { id: 'overdue', label: 'Overdue', note: 'Open past the due time', icon: MdWarningAmber, filter: 'breached' },
];

export const SlaPanel = ({ sla, noSla, metPct, colors, activeSla, onSelect }) => {
    const counts = Object.fromEntries(sla.map((row) => [row.id, row.value]));
    const total = SLA_STATES.reduce((sum, state) => sum + (counts[state.id] || 0), 0);
    if (!total) return <Empty>No ticket in view has a resolution SLA.</Empty>;
    return (
        <div>
            <div className="flex items-end gap-2">
                <span className="text-4xl font-extrabold leading-none text-slate-900 dark:text-white">{fmtPct(metPct)}</span>
                <span className="pb-1 text-xs text-slate-500 dark:text-slate-400">of closed tickets met the SLA</span>
            </div>
            <div className="mt-4 flex h-3 gap-[2px]" role="img" aria-label={SLA_STATES.map((state) => `${state.label} ${counts[state.id] || 0}`).join(', ')}>
                {SLA_STATES.filter((state) => counts[state.id] > 0).map((state, index, list) => (
                    <span
                        key={state.id}
                        className={`h-full ${index === 0 ? 'rounded-l-full' : ''} ${index === list.length - 1 ? 'rounded-r-full' : ''}`}
                        style={{ flexGrow: counts[state.id], flexBasis: 0, background: colors.sla[state.id] }}
                    />
                ))}
            </div>
            <ul className="mt-4 grid grid-cols-2 gap-2">
                {SLA_STATES.map((state) => {
                    const Icon = state.icon;
                    const selected = activeSla === state.filter;
                    return (
                        <li key={state.id}>
                            <button
                                type="button"
                                onClick={() => onSelect(state.filter)}
                                aria-pressed={selected}
                                className={`w-full text-left rounded-xl border px-3 py-2.5 transition-colors ${selected
                                    ? 'border-primary-300 bg-primary-50 dark:border-primary-700 dark:bg-primary-900/30'
                                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/50'}`}
                            >
                                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                                    <Icon size={15} style={{ color: colors.sla[state.id] }} aria-hidden="true" />
                                    {state.label}
                                </span>
                                <span className="mt-1 block text-lg font-extrabold leading-none text-slate-900 dark:text-white">{fmtCount(counts[state.id] || 0)}</span>
                                <span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400 truncate">{state.note}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {noSla > 0 && <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">{fmtCount(noSla)} cancelled or without a due time are left out.</p>}
        </div>
    );
};

// ─── Engineers ──────────────────────────────────────────────────────────────
export const EngineerBoard = ({ engineers, unassigned, onSelect, isSelected }) => {
    const [expanded, setExpanded] = useState(false);
    if (!engineers.length) return <Empty>No ticket in view is assigned to an engineer.</Empty>;
    const cards = expanded ? engineers : engineers.slice(0, 5);
    const tableRows = expanded ? engineers : engineers.slice(0, 10);
    return (
        <div>
            {/* Phone: one card per engineer */}
            <ul className="md:hidden space-y-2">
                {cards.map((row, index) => {
                    const selected = isSelected(row);
                    return (
                        <li key={row.id}>
                            <button type="button" onClick={() => onSelect(row)} aria-pressed={selected}
                                className={`w-full text-left rounded-xl border px-3 py-2.5 ${selected ? 'border-primary-300 bg-primary-50 dark:border-primary-700 dark:bg-primary-900/30' : 'border-slate-200 dark:border-slate-700'}`}>
                                <span className="flex items-center gap-2">
                                    <span className="w-6 h-6 rounded-full bg-slate-100 dark:bg-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">{index + 1}</span>
                                    <span className="flex-1 min-w-0 text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate">{row.name}</span>
                                    <span className="text-[13px] font-bold text-slate-900 dark:text-white tabular-nums">{fmtCount(row.closed)}<span className="ml-1 text-[11px] font-medium text-slate-500">closed</span></span>
                                </span>
                                <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 pl-8 text-[11px] text-slate-500 dark:text-slate-400">
                                    <span>{fmtCount(row.assigned)} assigned</span>
                                    <span>{fmtCount(row.open)} open</span>
                                    <span>{fmtCount(row.pending)} pending</span>
                                    <span>{fmtCount(row.cancelled)} cancelled</span>
                                    <span>Avg {fmtHours(row.avgResolutionHours)}</span>
                                    <span>SLA {fmtPct(row.slaMetPct)}</span>
                                    {row.avgRating !== null && <span>{row.avgRating}★</span>}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {/* Wider screens: a table */}
            <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                    <thead>
                        <tr className="text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                            <th className="text-left font-semibold py-2 pr-3">Engineer</th>
                            <th className="text-right font-semibold py-2 px-3">Assigned</th>
                            <th className="text-right font-semibold py-2 px-3">Open</th>
                            <th className="text-right font-semibold py-2 px-3" title="Waiting for the customer; also counted in Open">Pending</th>
                            <th className="text-right font-semibold py-2 px-3">Cancelled</th>
                            <th className="text-right font-semibold py-2 px-3">Closed</th>
                            <th className="text-right font-semibold py-2 px-3">Avg time</th>
                            <th className="text-right font-semibold py-2 px-3">SLA met</th>
                            <th className="text-right font-semibold py-2 pl-3">Rating</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                        {tableRows.map((row) => {
                            const selected = isSelected(row);
                            return (
                                <tr
                                    key={row.id}
                                    onClick={() => onSelect(row)}
                                    className={`cursor-pointer text-slate-700 dark:text-slate-200 ${selected ? 'bg-primary-50 dark:bg-primary-900/30' : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'}`}
                                >
                                    <td className="py-2 pr-3 font-semibold truncate max-w-[220px]">
                                        <button type="button" onClick={(event) => { event.stopPropagation(); onSelect(row); }} aria-pressed={selected} className="text-left hover:underline">
                                            {selected && <MdCheck className="inline -mt-0.5 mr-1 text-primary-600" size={14} aria-label="Filtered" />}
                                            {row.name}
                                        </button>
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtCount(row.assigned)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtCount(row.open)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtCount(row.pending)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtCount(row.cancelled)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums font-bold text-slate-900 dark:text-white">{fmtCount(row.closed)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtHours(row.avgResolutionHours)}</td>
                                    <td className="py-2 px-3 text-right tabular-nums">{fmtPct(row.slaMetPct)}</td>
                                    <td className="py-2 pl-3 text-right tabular-nums">{row.avgRating !== null ? `${row.avgRating}★` : '—'}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {engineers.length > 5 && (
                <span className={engineers.length > 10 ? '' : 'md:hidden'}>
                    <ShowAll expanded={expanded} total={engineers.length} onToggle={() => setExpanded((value) => !value)} />
                </span>
            )}
            {unassigned > 0 && (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                    Plus <span className="font-semibold text-slate-700 dark:text-slate-200">{fmtCount(unassigned)}</span> open tickets with no engineer yet.
                </p>
            )}
        </div>
    );
};

// ─── Open tickets that need a look ──────────────────────────────────────────
export const AttentionList = ({ rows, onOpen, limit = 5 }) => {
    const [expanded, setExpanded] = useState(false);
    if (!rows.length) return <Empty>No open tickets. Nothing waiting.</Empty>;
    return (
        <div>
        <ul className="divide-y divide-slate-100 dark:divide-slate-700/60 -mx-1">
            {(expanded ? rows : rows.slice(0, limit)).map((row) => (
                <li key={row.id}>
                    <button
                        type="button"
                        onClick={() => onOpen(row)}
                        className="w-full text-left flex items-center gap-3 px-1 py-3 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-700/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                    >
                        <span className="flex flex-col items-center justify-center w-12 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-700 py-1.5">
                            <span className="text-base font-extrabold leading-none text-slate-900 dark:text-white">{row.ageDays}</span>
                            <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{row.ageDays === 1 ? 'day' : 'days'}</span>
                        </span>
                        <span className="flex-1 min-w-0">
                            <span className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-bold text-slate-900 dark:text-white">{row.ticketNo}</span>
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                                    {row.priorityColor && <Swatch color={row.priorityColor} className="w-2 h-2" />}
                                    {row.priority}
                                </span>
                                {row.overdue && (
                                    <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 px-1.5 py-0.5 text-[10px] font-bold">
                                        <MdWarningAmber size={11} aria-hidden="true" /> Overdue
                                    </span>
                                )}
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">{row.status}</span>
                            </span>
                            <span className="block text-[13px] font-medium text-slate-800 dark:text-slate-100 truncate mt-0.5">{row.title || 'No subject'}</span>
                            <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {[row.customer, row.engineer ? `Engineer: ${row.engineer}` : 'No engineer', row.branch].filter(Boolean).join(' · ')}
                            </span>
                        </span>
                        <MdChevronRight className="text-slate-400 shrink-0" size={20} aria-hidden="true" />
                    </button>
                </li>
            ))}
        </ul>
        {rows.length > limit && <ShowAll expanded={expanded} total={rows.length} onToggle={() => setExpanded((value) => !value)} />}
        </div>
    );
};
