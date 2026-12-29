import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
    MdTune, MdRefresh, MdClose, MdDonutLarge, MdInbox, MdDoneAll, MdWarningAmber, MdTimer,
    MdVerified, MdPendingActions, MdTrendingUp, MdThumbUp, MdStar, MdBlock,
} from 'react-icons/md';
import { csmService } from '../services/api';
import { useTheme } from '../context/ThemeContext';
import InsightsFilterSheet from '../components/csm/insights/InsightsFilterSheet';
import {
    Card, CollapsibleCard, KpiCard, DonutChart, MeterList, TrendCard, ColumnChart, BranchBars, SlaPanel, EngineerBoard, AttentionList,
} from '../components/csm/insights/InsightsCharts';
import {
    chartColors, OPEN_STATUSES, STATUS_GROUP_STATUSES, NONE, PRESETS, LIST_FILTERS, EMPTY_FILTERS,
    filtersFromParams, paramsFromFilters, requestParams, activeFilterCount, periodLabel, changeOf, periodOf,
    fmtCount, fmtPct, fmtHours, fmtDay, ymd,
} from '../components/csm/insights/insightsKit';

const FILTER_LABELS = {
    branches: 'Branch', statuses: 'Status', priorities: 'Priority', sources: 'Source',
    complaintTypes: 'Complaint', categories: 'Category', departments: 'Department', engineers: 'Engineer', mgr1Ids: 'MGR 1',
};
const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));

const Skeleton = () => (
    <div className="space-y-4 animate-pulse" aria-hidden="true">
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
            {Array.from({ length: 6 }, (_, index) => <div key={index} className="h-28 rounded-2xl bg-slate-200/70 dark:bg-slate-800" />)}
        </div>
        <div className="h-80 rounded-2xl bg-slate-200/70 dark:bg-slate-800" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="h-64 rounded-2xl bg-slate-200/70 dark:bg-slate-800" />
            <div className="h-64 rounded-2xl bg-slate-200/70 dark:bg-slate-800" />
        </div>
    </div>
);

const MiniStat = ({ icon, label, value, note }) => {
    const Icon = icon;
    return (
    <div className="flex items-center gap-3 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700/60 px-3.5 py-3 min-w-0">
        <span className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0"><Icon size={17} /></span>
        <span className="min-w-0">
            <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">{label}</span>
            <span className="block text-base font-extrabold text-slate-900 dark:text-white leading-tight">
                {value}
                {note && <span className="ml-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">{note}</span>}
            </span>
        </span>
    </div>
    );
};

/** From and To of the Custom period, under the period buttons; they apply together on Apply. */
const CustomDates = ({ from, to, onApply }) => {
    const [draft, setDraft] = useState({ from, to });
    const error = draft.from && draft.to && draft.from > draft.to ? 'From date cannot be later than To date.' : '';
    const changed = draft.from !== from || draft.to !== to;
    return (
        <form
            onSubmit={(event) => { event.preventDefault(); if (!error && changed) onApply(draft.from, draft.to); }}
            className="grid grid-cols-2 sm:flex sm:flex-wrap items-end gap-3"
        >
            {[['from', 'From'], ['to', 'To']].map(([key, label]) => (
                <label key={key} className="block min-w-0">
                    <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">{label}</span>
                    <input
                        type="date"
                        value={draft[key]}
                        onChange={(event) => { const { value } = event.target; setDraft((current) => ({ ...current, [key]: value })); }}
                        className="w-full sm:w-44 h-10 px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:bg-slate-900 dark:border-slate-600 dark:text-slate-100 dark:[color-scheme:dark]"
                    />
                </label>
            ))}
            <button type="submit" disabled={Boolean(error) || !changed} className="col-span-2 h-10 px-5 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 disabled:opacity-50">
                Apply
            </button>
            {error && <p className="col-span-2 sm:w-full text-xs font-semibold text-rose-600">{error}</p>}
        </form>
    );
};

/**
 * CSM Insights (Customer Service), for Ashok Advani's login only: the CSM tickets in charts, on a
 * phone first. Every chart follows one set of filters kept in the URL; tapping a part of a chart
 * filters by it, and a ticket in "Needs attention" opens it.
 */
const CSMInsights = () => {
    const navigate = useNavigate();
    const { isDarkMode } = useTheme();
    const colors = useMemo(() => chartColors(isDarkMode), [isDarkMode]);
    const [searchParams, setSearchParams] = useSearchParams();
    const filters = useMemo(() => filtersFromParams(searchParams), [searchParams]);

    const [options, setOptions] = useState(null);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [reloads, setReloads] = useState(0);
    // The last answer, for the request it answered: while a newer request runs, the old figures stay
    // on screen, dimmed, instead of a blank page.
    const [result, setResult] = useState({ key: null, data: null, error: '' });

    const paramsKey = JSON.stringify(requestParams(filters));
    const requestKey = `${paramsKey}#${reloads}`;
    const loading = result.key !== requestKey;
    const { data } = result;
    const error = loading ? '' : result.error;

    useEffect(() => {
        csmService.getInsightFilters({ branchView: 'all' })
            .then((response) => setOptions(response.data))
            .catch(() => setOptions({}));
    }, []);

    useEffect(() => {
        // Only the latest request fills the screen: an older, slower answer is dropped.
        let stale = false;
        csmService.getInsights(JSON.parse(paramsKey))
            .then((response) => { if (!stale) setResult({ key: requestKey, data: response.data, error: '' }); })
            .catch((err) => {
                if (!stale) {
                    setResult((previous) => ({
                        key: requestKey,
                        data: previous.data,
                        error: err.response?.data?.message || 'CSM Insights could not be loaded.',
                    }));
                }
            });
        return () => { stale = true; };
    }, [paramsKey, requestKey]);

    const apply = useCallback((next) => {
        setSearchParams(paramsFromFilters(next), { replace: true });
        setSheetOpen(false);
    }, [setSearchParams]);
    const update = (patch) => apply({ ...filters, ...patch });
    const toggleIn = (key, id) => update({ [key]: filters[key].includes(id) ? filters[key].filter((item) => item !== id) : [...filters[key], id] });
    const toggleStatuses = (statuses) => update({ statuses: sameSet(filters.statuses, statuses) ? [] : statuses });
    // Custom starts from the period shown, so the dates are filled in and the figures stay the same.
    const openCustom = () => {
        if (filters.preset === 'custom') return;
        const [from, to] = periodOf(filters);
        update({ preset: 'custom', from, to });
    };
    const closeSheet = useCallback(() => setSheetOpen(false), []);

    // ─── Active filter chips ────────────────────────────────────────────────
    const nameOf = (key, id) => {
        if (id === NONE) return { engineers: 'No engineer', departments: 'No department set' }[key] || 'Not set';
        const list = { branches: options?.branches, priorities: options?.priorities, categories: options?.categories, engineers: options?.engineers, departments: options?.departments, mgr1Ids: options?.mgr1 }[key];
        return list ? list.find((item) => String(item.id) === String(id))?.name || '…' : id;
    };
    const chips = [
        ...(filters.sla ? [{ key: 'sla', label: filters.sla === 'met' ? 'Within SLA' : 'SLA breached', remove: () => update({ sla: '' }) }] : []),
        ...LIST_FILTERS.flatMap((key) => {
            const ids = filters[key];
            if (!ids.length) return [];
            if (key === 'statuses') {
                const group = Object.entries({ Open: OPEN_STATUSES, Closed: STATUS_GROUP_STATUSES.closed, 'Not started': STATUS_GROUP_STATUSES.notStarted, 'In progress': STATUS_GROUP_STATUSES.inProgress })
                    .find(([, statuses]) => sameSet(ids, statuses));
                if (group) return [{ key, label: `Status: ${group[0]}`, remove: () => update({ statuses: [] }) }];
            }
            if (ids.length > 2) return [{ key, label: `${FILTER_LABELS[key]}: ${ids.length} selected`, remove: () => update({ [key]: [] }) }];
            return ids.map((id) => ({ key: `${key}-${id}`, label: `${FILTER_LABELS[key]}: ${nameOf(key, id)}`, remove: () => toggleIn(key, id) }));
        }),
    ];
    const filterCount = activeFilterCount(filters);

    const k = data?.kpis;
    const previous = data?.previous;
    // The period before, as long as this one, that the cards' arrows compare with.
    const previousLabel = (() => {
        if (!previous) return '';
        const day = (key, shift) => { const date = new Date(`${key}T00:00:00`); date.setDate(date.getDate() + shift); return ymd(date); };
        const from = day(data.range.from, -data.range.days);
        const to = day(data.range.from, -1);
        return from === to ? fmtDay(from) : `${fmtDay(from, { year: false })} – ${fmtDay(to)}`;
    })();
    const branchScope = filters.branches.length
        ? `${filters.branches.length} ${filters.branches.length === 1 ? 'branch' : 'branches'}`
        : 'all your branches';
    const overdueActive = sameSet(filters.statuses, OPEN_STATUSES) && filters.sla === 'breached';

    const statusRows = (data?.statusGroups || []).map((group) => ({
        ...group,
        color: colors[group.id],
        detail: group.detail.length > 1 ? group.detail.map((row) => `${row.name} ${fmtCount(row.value)}`).join(' · ') : '',
    }));
    const priorityRows = (data?.priority || []).map((row) => ({ ...row, color: row.color || colors.cancelled }));

    return (
        <div className="max-w-[1400px] mx-auto pb-28 md:pb-12 space-y-4">
            {/* Title */}
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-primary-700 dark:text-primary-400">
                        <MdDonutLarge size={14} aria-hidden="true" /> Customer Service
                    </p>
                    <h1 className="mt-1 text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">CSM Insights</h1>
                    <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                        {periodLabel(filters)} · {branchScope}
                        {k && <> · {fmtCount(k.total)} tickets raised</>}
                        {data?.generatedAt && <> · updated {new Date(data.generatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</>}
                    </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <button
                        type="button"
                        onClick={() => setReloads((value) => value + 1)}
                        aria-label="Refresh"
                        title="Refresh"
                        className="w-10 h-10 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300 flex items-center justify-center"
                    >
                        <MdRefresh size={20} className={loading ? 'animate-spin' : ''} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setSheetOpen(true)}
                        className="hidden md:inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 shadow-sm"
                    >
                        <MdTune size={18} /> Filters
                        {filterCount > 0 && <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-white text-primary-700 text-[11px] flex items-center justify-center">{filterCount}</span>}
                    </button>
                </div>
            </div>

            {/* Period */}
            <div className="-mx-4 px-4 md:mx-0 md:px-0 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="Period">
                {PRESETS.map((preset) => {
                    const selected = filters.preset === preset.id;
                    return (
                        <button
                            key={preset.id}
                            type="button"
                            onClick={() => update({ preset: preset.id })}
                            aria-pressed={selected}
                            className={`shrink-0 h-9 px-3.5 rounded-full text-[13px] font-semibold border transition-colors ${selected
                                ? 'bg-slate-900 border-slate-900 text-white dark:bg-white dark:border-white dark:text-slate-900'
                                : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'}`}
                        >
                            {preset.label}
                        </button>
                    );
                })}
                <button
                    type="button"
                    onClick={openCustom}
                    aria-pressed={filters.preset === 'custom'}
                    className={`shrink-0 h-9 px-3.5 rounded-full text-[13px] font-semibold border transition-colors ${filters.preset === 'custom'
                        ? 'bg-slate-900 border-slate-900 text-white dark:bg-white dark:border-white dark:text-slate-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'}`}
                >
                    {filters.preset === 'custom' ? periodLabel(filters) : 'Custom…'}
                </button>
            </div>

            {filters.preset === 'custom' && (
                <CustomDates key={`${filters.from}|${filters.to}`} from={filters.from} to={filters.to} onApply={(from, to) => update({ from, to })} />
            )}

            {/* Filters in use */}
            {chips.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    {chips.map((chip) => (
                        <span key={chip.key} className="inline-flex items-center gap-1 h-8 pl-3 pr-1 rounded-full bg-primary-50 text-primary-800 border border-primary-200 text-xs font-semibold dark:bg-primary-900/30 dark:text-primary-200 dark:border-primary-800">
                            <span className="max-w-[220px] truncate">{chip.label}</span>
                            <button type="button" onClick={chip.remove} aria-label={`Remove ${chip.label}`} className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-primary-100 dark:hover:bg-primary-800/60">
                                <MdClose size={14} />
                            </button>
                        </span>
                    ))}
                    <button type="button" onClick={() => apply({ ...EMPTY_FILTERS, preset: filters.preset, from: filters.from, to: filters.to })} className="h-8 px-2 text-xs font-bold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
                        Clear all
                    </button>
                </div>
            )}

            {error && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 px-4 py-3 text-sm dark:bg-rose-950/40 dark:border-rose-900 dark:text-rose-200">
                    <span>{error}</span>
                    <button type="button" onClick={() => setReloads((value) => value + 1)} className="font-bold underline shrink-0">Try again</button>
                </div>
            )}

            {!data && loading && <Skeleton />}

            {data && (
                <div className={`space-y-4 transition-opacity duration-200 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
                    {/* Cards */}
                    {previousLabel && (
                        <p className="-mb-1 text-[11px] text-slate-500 dark:text-slate-400">
                            Arrows compare with the {data.range.days} {data.range.days === 1 ? 'day' : 'days'} before: {previousLabel}.
                        </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                        <KpiCard
                            label="Raised" value={fmtCount(k.total)} icon={MdInbox}
                            iconClass="bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"
                            sub={`${fmtCount(k.closedInPeriod)} closed in the period`}
                            change={changeOf(k.total, previous?.total)}
                        />
                        <KpiCard
                            label="Open" value={fmtCount(k.open)} icon={MdPendingActions}
                            iconClass="bg-orange-50 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                            sub={`${fmtCount(k.unassigned)} with no engineer`}
                            change={changeOf(k.open, previous?.open, { better: 'down' })}
                            onClick={() => toggleStatuses(OPEN_STATUSES)} active={sameSet(filters.statuses, OPEN_STATUSES) && !filters.sla}
                        />
                        <KpiCard
                            label="Closed" value={fmtCount(k.closed)} icon={MdDoneAll}
                            iconClass="bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                            sub={`${fmtPct(k.closureRate)} of tickets raised`}
                            change={changeOf(k.closureRate, previous?.closureRate, { kind: 'pct', better: 'up' })}
                            onClick={() => toggleStatuses(STATUS_GROUP_STATUSES.closed)} active={sameSet(filters.statuses, STATUS_GROUP_STATUSES.closed)}
                        />
                        <KpiCard
                            label="Overdue" value={fmtCount(k.overdue)} icon={MdWarningAmber}
                            iconClass={k.overdue ? 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' : undefined}
                            sub="Open past the SLA due time"
                            change={changeOf(k.overdue, previous?.overdue, { better: 'down' })}
                            onClick={() => (overdueActive ? update({ statuses: [], sla: '' }) : update({ statuses: OPEN_STATUSES, sla: 'breached' }))}
                            active={overdueActive}
                        />
                        <KpiCard
                            label="SLA met" value={fmtPct(k.slaMetPct)} icon={MdVerified}
                            meter={k.slaMetPct} meterColor={colors.sla.met}
                            sub="Closed tickets within SLA"
                            change={changeOf(k.slaMetPct, previous?.slaMetPct, { kind: 'pct', better: 'up' })}
                        />
                        <KpiCard
                            label="Avg time to close" value={fmtHours(k.avgResolutionHours)} icon={MdTimer}
                            sub={`Median ${fmtHours(k.medianResolutionHours)}`}
                            change={changeOf(k.avgResolutionHours, previous?.avgResolutionHours, { better: 'down' })}
                        />
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                        <MiniStat icon={MdTrendingUp} label="Escalated" value={fmtCount(k.escalated)} />
                        <MiniStat icon={MdThumbUp} label="Fixed on first visit" value={fmtPct(k.fcrPct)} />
                        <MiniStat icon={MdStar} label="Customer rating" value={k.avgRating !== null ? `${k.avgRating}★` : '—'} note={k.ratedCount ? `${fmtCount(k.ratedCount)} rated` : 'none yet'} />
                        <MiniStat icon={MdBlock} label="Cancelled" value={fmtCount(k.cancelled)} />
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                        <Card title="Engineers" subtitle="By tickets closed. Pending = waiting for the customer, also counted in Open. Tap an engineer to see only the tickets assigned to them." className="lg:col-span-2">
                            <EngineerBoard
                                engineers={data.engineers}
                                unassigned={k.unassigned}
                                onSelect={(row) => toggleIn('engineers', row.id)}
                                isSelected={(row) => filters.engineers.includes(row.id)}
                            />
                        </Card>

                        <TrendCard
                            trend={data.trend}
                            granularity={data.range.granularity}
                            colors={colors}
                            totals={{ created: k.total, closed: k.closedInPeriod }}
                        />

                        <Card title="Status" subtitle="Tap a part to see only those tickets.">
                            <DonutChart
                                rows={statusRows}
                                centerLabel="tickets"
                                surface={colors.surface}
                                onSelect={(row) => toggleStatuses(row.statuses)}
                                isSelected={(row) => sameSet(filters.statuses, row.statuses)}
                            />
                        </Card>

                        <Card title="Resolution SLA" subtitle="Against each ticket's due time from its priority.">
                            <SlaPanel
                                sla={data.sla}
                                noSla={data.noSla}
                                metPct={k.slaMetPct}
                                colors={colors}
                                activeSla={filters.sla}
                                onSelect={(sla) => update({ sla: filters.sla === sla ? '' : sla })}
                            />
                        </Card>

                        <Card title="Priority">
                            <DonutChart
                                rows={priorityRows}
                                centerLabel="tickets"
                                surface={colors.surface}
                                onSelect={(row) => toggleIn('priorities', row.id)}
                                isSelected={(row) => filters.priorities.includes(row.id)}
                            />
                        </Card>

                        <Card title="Open tickets by age" subtitle="Days since raised, for tickets not yet closed.">
                            <ColumnChart rows={data.ageing} colors={colors} emptyText="No open tickets." />
                        </Card>

                        <Card title="Branches" subtitle="Tickets raised per branch, by status.">
                            <BranchBars
                                rows={data.branch}
                                colors={colors}
                                onSelect={(row) => toggleIn('branches', row.id)}
                                isSelected={(row) => filters.branches.includes(row.id)}
                            />
                        </Card>

                        <Card title="Needs attention" subtitle="Open tickets: overdue first, then the oldest. Tap to open.">
                            <AttentionList rows={data.attention} onOpen={(row) => navigate(`/csm/tickets/${row.id}`)} />
                        </Card>

                        <CollapsibleCard title="Product group (MGR 1)" subtitle="From the ticket's product.">
                            <MeterList
                                rows={data.mgr1}
                                color={colors.bar}
                                onSelect={(row) => toggleIn('mgr1Ids', row.id)}
                                isSelected={(row) => filters.mgr1Ids.includes(row.id)}
                            />
                        </CollapsibleCard>

                        <CollapsibleCard title="Complaint type">
                            <MeterList
                                rows={data.complaintType}
                                color={colors.bar}
                                onSelect={(row) => toggleIn('complaintTypes', row.id)}
                                isSelected={(row) => filters.complaintTypes.includes(row.id)}
                            />
                        </CollapsibleCard>

                        <CollapsibleCard title="Source" subtitle="How the ticket came in.">
                            <MeterList
                                rows={data.source}
                                color={colors.bar}
                                onSelect={(row) => toggleIn('sources', row.id)}
                                isSelected={(row) => filters.sources.includes(row.id)}
                            />
                        </CollapsibleCard>

                        <CollapsibleCard title="Time to close" subtitle="From raised to resolved or closed.">
                            <ColumnChart rows={data.resolutionTime} colors={colors} emptyText="No closed tickets." />
                        </CollapsibleCard>

                        <CollapsibleCard title="Top customers" subtitle="Most tickets raised.">
                            <MeterList rows={data.customers} color={colors.bar} subOf={(row) => (row.open ? `${fmtCount(row.open)} still open` : '')} limit={8} />
                        </CollapsibleCard>

                        <CollapsibleCard title="Customer rating" subtitle={k.ratedCount ? `Average ${k.avgRating}★ from ${fmtCount(k.ratedCount)} ratings.` : 'No feedback yet.'}>
                            <MeterList rows={data.rating.map((row) => ({ ...row, id: null }))} color={colors.bar} emptyText="No feedback in this period." limit={5} />
                        </CollapsibleCard>

                        {data.category.length > 1 && (
                            <CollapsibleCard title="Category">
                                <MeterList
                                    rows={data.category}
                                    color={colors.bar}
                                    onSelect={(row) => toggleIn('categories', row.id)}
                                    isSelected={(row) => filters.categories.includes(row.id)}
                                />
                            </CollapsibleCard>
                        )}
                    </div>
                </div>
            )}

            {/* Phone: the Filters button stays at hand */}
            <button
                type="button"
                onClick={() => setSheetOpen(true)}
                className="md:hidden fixed z-40 right-4 bottom-[max(1.25rem,env(safe-area-inset-bottom))] inline-flex items-center gap-2 h-12 pl-4 pr-5 rounded-full bg-primary-600 text-white text-sm font-bold shadow-xl shadow-primary-900/20 active:scale-95 transition-transform"
            >
                <MdTune size={20} /> Filters
                {filterCount > 0 && <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-white text-primary-700 text-[11px] flex items-center justify-center">{filterCount}</span>}
            </button>

            {sheetOpen && <InsightsFilterSheet onClose={closeSheet} options={options} value={filters} onApply={apply} />}
        </div>
    );
};

export default CSMInsights;
