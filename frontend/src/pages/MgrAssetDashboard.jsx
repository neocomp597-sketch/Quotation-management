import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MdExpandLess, MdExpandMore, MdRefresh, MdSearch, MdUnfoldLess, MdUnfoldMore } from 'react-icons/md';
import { assetDashboardService } from '../services/api';
import { useAuth } from '../context/AuthContext';
import MgrAccessNotice from '../components/MgrAccessNotice';
import MgrSerialsTable from '../components/MgrSerialsTable';
import MgrExportButton from '../components/MgrExportButton';
import BranchChips from '../components/BranchChips';
import { FiltersButton } from '../components/FiltersFold';
import useFiltersOpen from '../hooks/useFiltersOpen';
import useViewBranches from '../hooks/useViewBranches';
import { pasteEmailList } from '../utils/emailSearch';

/**
 * MGR Asset Dashboard (Inventory; client 2026-11-30, moved from Quotations 2026-12-01): the Invoice Bulk Upload serial numbers of the
 * working branch, counted per product. MGR1 to MGR5 are the five levels of Product Master; choosing
 * one lists its values (e.g. the MGR1 "IT") as Code / Description rows like Product MGR Master, all
 * closed (client 2026-12-21); a click opens the serial numbers under a value, product by product
 * (client 2026-12-30, components/MgrSerialsTable). The server sends the counts once with every product's MGR 1-5 (serialTransferController
 * mgrAssetSummary), so switching level needs no new request. The MGR1-MGR5 dropdowns (client
 * 2026-12-23, as in Product Master) narrow everything to the products carrying the values picked and
 * show their asset count; each dropdown lists every value of its level in Product MGR Master (client
 * 2026-12-24, as Product Master now does), with the assets left by the other dropdowns, 0 for none.
 * Each dropdown sits in its level's card, so every MGR shows once (client 2026-12-23: a separate
 * row of dropdowns above the cards showed the MGRs twice). Products without a value of the level
 * are left out of its list (client 2026-12-24: no "No MGR1 in Product Master" row).
 * Filters holds the branch buttons of Serial No Transfer, and email IDs in the search box (one or
 * several at once) count only what those people hold (client 2026-12-26); the server does both.
 */
const LEVELS = ['mgr1', 'mgr2', 'mgr3', 'mgr4', 'mgr5'];
const levelLabel = (level) => level.toUpperCase();

const STATUSES = [
    { value: '', label: 'All statuses' },
    { value: 'IN_STOCK', label: 'In Stock' },
    { value: 'ALLOCATED', label: 'Allocated' },
    { value: 'SOLD', label: 'Sold' },
    { value: 'RETURN', label: 'Returned' },
    { value: 'SCRAPPED', label: 'Scrapped' },
];

const formatCount = (value) => Number(value || 0).toLocaleString('en-IN');
const matches = (values, text) => values.some((value) => String(value || '').toLowerCase().includes(text));
// Chevron, Code, Description, Assets: the heading and every row share these columns.
const ROW_COLUMNS = 'grid grid-cols-[1.25rem_minmax(0,5rem)_minmax(0,1fr)_auto] sm:grid-cols-[1.25rem_minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-3 px-4';
const errorText = (err, fallback) => err.response?.data?.message || fallback;

// The values of one level, each with its products and their total; products without a value of it are left out.
const groupsOf = (products, level, mgrById) => {
    const groups = new Map();
    products.forEach((product) => {
        const mgr = mgrById.get(product.mgr?.[level]);
        if (!mgr) return;
        if (!groups.has(mgr._id)) {
            groups.set(mgr._id, { key: mgr._id, code: mgr.code || mgr.description, description: mgr.description || '', count: 0, products: [] });
        }
        const group = groups.get(mgr._id);
        group.count += product.count;
        group.products.push(product);
    });
    return [...groups.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code, 'en', { sensitivity: 'base' }));
};

// Whether a product carries every MGR value picked (`except`: one level left out, for its own dropdown).
const fitsPicked = (product, picked, except) => LEVELS.every((key) => key === except || !picked[key] || product.mgr?.[key] === picked[key]);
const SELECT_CLASS = 'w-full px-3 py-2.5 rounded-xl border text-xs font-bold outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 disabled:opacity-60';

const CountPill = ({ value, strong = false }) => (
    <span className={`shrink-0 min-w-[3rem] rounded-full px-3 py-0.5 text-center text-sm font-black tabular-nums ${strong ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'}`}>
        {formatCount(value)}
    </span>
);

const MgrAssetDashboard = () => {
    const { activeBranch } = useAuth();
    const [params, setParams] = useSearchParams();
    const level = LEVELS.includes(params.get('level')) ? params.get('level') : 'mgr1';
    // The MGR values picked in the dropdowns, kept in the address like the level.
    const pickedKey = LEVELS.map((key) => params.get(key) || '').join('|');
    const picked = useMemo(() => Object.fromEntries(pickedKey.split('|').map((id, index) => [LEVELS[index], id])), [pickedKey]);
    const pickedLevels = LEVELS.filter((key) => picked[key]);
    const [status, setStatus] = useState('');
    const [search, setSearch] = useState('');
    const [filtersOpen, toggleFilters] = useFiltersOpen('mgrAssetDashboard.filtersOpen');
    const { param: branchIds, ...branchPicker } = useViewBranches('mgrDashboard:viewBranches');
    // Email IDs are looked up on the server, once typing pauses; other text filters the list here.
    const typedEmails = search.includes('@') ? search.trim() : '';
    const [emails, setEmails] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => setEmails(typedEmails), typedEmails ? 400 : 0);
        return () => clearTimeout(timer);
    }, [typedEmails]);
    const latestRequest = useRef(0);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    // Groups the user opened or closed, per view (a level, or one search in it): { [view]: { [group key]: open } }.
    const [toggled, setToggled] = useState({});

    const load = useCallback(async () => {
        // Only the newest request may fill the screen: an older one can answer later.
        latestRequest.current += 1;
        const request = latestRequest.current;
        const isLatest = () => request === latestRequest.current;
        setLoading(true);
        setError('');
        try {
            const res = await assetDashboardService.mgrSummary({ status: status || undefined, branchIds, emails: emails || undefined });
            if (isLatest()) setResult(res.data || null);
        } catch (err) {
            if (!isLatest()) return;
            setResult(null);
            setError(errorText(err, 'Could not load the asset counts'));
        } finally {
            if (isLatest()) setLoading(false);
        }
    }, [status, branchIds, emails]);

    useEffect(() => { load(); }, [load]);

    const products = useMemo(() => result?.products || [], [result]);
    const mgrById = useMemo(() => new Map((result?.mgrs || []).map((mgr) => [mgr._id, mgr])), [result]);
    const shownProducts = useMemo(() => products.filter((product) => fitsPicked(product, picked)), [products, picked]);
    const pickedAssets = shownProducts.reduce((sum, product) => sum + product.count, 0);

    // Each dropdown: every value of its level, with the assets of the products the other dropdowns leave.
    const mgrOptions = useMemo(() => Object.fromEntries(LEVELS.map((key) => {
        const counts = new Map((result?.mgrs || []).filter((mgr) => mgr.level === key).map((mgr) => [mgr._id, 0]));
        products.forEach((product) => {
            const id = product.mgr?.[key];
            if (id && fitsPicked(product, picked, key)) counts.set(id, (counts.get(id) || 0) + product.count);
        });
        if (picked[key] && !counts.has(picked[key])) counts.set(picked[key], 0);
        const options = [...counts].map(([id, count]) => {
            const mgr = mgrById.get(id);
            const code = mgr?.code || mgr?.description || 'Not in these assets';
            const description = mgr?.description && mgr.description !== code ? mgr.description : '';
            return { id, count, code, label: `${code}${description ? ` – ${description}` : ''} (${formatCount(count)})` };
        });
        return [key, options.sort((a, b) => a.code.localeCompare(b.code, 'en', { sensitivity: 'base', numeric: true }))];
    })), [result, products, picked, mgrById]);

    // Tab cards: how many values each level has and how many serials carry one of them.
    const levelTotals = useMemo(() => Object.fromEntries(LEVELS.map((key) => {
        const valueGroups = groupsOf(shownProducts, key, mgrById);
        return [key, { groups: valueGroups.length, assets: valueGroups.reduce((sum, group) => sum + group.count, 0) }];
    })), [shownProducts, mgrById]);

    const text = typedEmails ? '' : search.trim().toLowerCase();
    // `hit`: a product of the group matches the search, so the group opens to show it; `narrowed`: only
    // those products are left in it.
    const groups = useMemo(() => {
        const all = groupsOf(shownProducts, level, mgrById);
        if (!text) return all;
        return all
            .map((group) => {
                const matching = group.products.filter((product) => matches([product.productName, product.productCode], text));
                const hit = matching.length > 0;
                if (matches([group.code, group.description, `${group.code} - ${group.description}`], text)) return { ...group, hit };
                return hit ? { ...group, hit, narrowed: true, products: matching, count: matching.reduce((sum, product) => sum + product.count, 0) } : null;
            })
            .filter(Boolean);
    }, [shownProducts, level, mgrById, text]);

    // Every group starts closed; a search opens the ones with a matching product.
    const view = `${level} ${pickedKey} ${text}`;
    const isOpen = (group) => toggled[view]?.[group.key] ?? Boolean(group.hit);
    const toggle = (group) => setToggled((all) => ({ ...all, [view]: { ...all[view], [group.key]: !isOpen(group) } }));
    const allOpen = groups.every(isOpen);
    const setAll = (open) => setToggled((all) => ({ ...all, [view]: Object.fromEntries(groups.map((group) => [group.key, open])) }));
    const chooseLevel = (key) => setParams((current) => {
        const next = new URLSearchParams(current);
        next.set('level', key);
        return next;
    }, { replace: true });
    const pickMgr = (key, id) => setParams((current) => {
        const next = new URLSearchParams(current);
        if (id) next.set(key, id); else next.delete(key);
        return next;
    }, { replace: true });
    const clearPicked = () => setParams((current) => {
        const next = new URLSearchParams(current);
        LEVELS.forEach((key) => next.delete(key));
        return next;
    }, { replace: true });
    const statusLabel = STATUSES.find((option) => option.value === status)?.label;

    const shownTotal = groups.reduce((sum, group) => sum + group.count, 0);
    const branchName = branchIds
        ? `${branchPicker.selected.length} selected ${branchPicker.selected.length === 1 ? 'branch' : 'branches'}`
        : activeBranch?.name || activeBranch?.code || '';

    // The filters of the screen, as the serial numbers and their Excel export take them.
    const listParams = {
        level,
        ...Object.fromEntries(pickedLevels.map((key) => [key, picked[key]])),
        status: status || undefined,
        branchIds,
        emails: emails || undefined,
    };
    const groupParams = (group) => ({ ...listParams, group: group.key, search: group.narrowed ? text : undefined });
    const exportBranch = branchIds ? `${branchPicker.selected.length}_branches` : branchName;

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div className="min-w-0">
                    <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">MGR Asset Dashboard</h1>
                    <p className="mt-1 text-sm text-slate-500">
                        Invoice Bulk Upload serial numbers{branchName ? <> of <span className="font-bold text-slate-700">{branchName}</span></> : ''}, counted per product under the MGR that Product Master gives it.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={branchIds ? 1 : 0} />
                    <select
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                        aria-label="Status"
                        className="px-3 py-3 rounded-2xl border border-slate-200 bg-white text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                    >
                        {STATUSES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <button type="button" onClick={load} disabled={loading} className="inline-flex items-center gap-2 px-4 py-3 rounded-2xl border border-slate-200 bg-white text-slate-600 font-black uppercase text-[10px] tracking-widest hover:bg-slate-50 disabled:opacity-60" title="Reload">
                        <MdRefresh size={16} /> Reload
                    </button>
                </div>
            </div>

            {filtersOpen && (
                <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                    <BranchChips multiple selected={branchPicker.selected} onChange={branchPicker.onChange} />
                </div>
            )}

            <MgrAccessNotice mgrAccess={result?.mgrAccess} noun="serial numbers" />

            {/* One card per MGR level: the top opens its list below, the dropdown filters by one of its values. */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {LEVELS.map((key) => {
                    const active = key === level;
                    const totals = levelTotals[key];
                    return (
                        <div
                            key={key}
                            className={`rounded-2xl border p-3 sm:p-4 transition-colors ${active ? 'border-primary-500 bg-primary-50 ring-2 ring-primary-500/20' : 'border-slate-200 bg-white hover:border-primary-300'}`}
                        >
                            <button
                                type="button"
                                aria-pressed={active}
                                onClick={() => chooseLevel(key)}
                                title={`List the products by ${levelLabel(key)}`}
                                className="block w-full rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                            >
                                <span className={`block text-lg font-black ${active ? 'text-primary-700' : 'text-slate-900'}`}>{levelLabel(key)}</span>
                                <span className="block text-xs font-semibold text-slate-500">
                                    {loading && !result ? '...' : `${formatCount(totals.groups)} ${totals.groups === 1 ? 'group' : 'groups'} · ${formatCount(totals.assets)} assets`}
                                </span>
                            </button>
                            <select
                                value={picked[key]}
                                onChange={(e) => pickMgr(key, e.target.value)}
                                disabled={loading && !result}
                                aria-label={`Filter ${levelLabel(key)}`}
                                className={`mt-3 ${SELECT_CLASS} ${picked[key] ? 'border-primary-500 bg-white text-primary-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}
                            >
                                <option value="">All {levelLabel(key)}</option>
                                {mgrOptions[key].map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                            </select>
                        </div>
                    );
                })}
            </div>

            {pickedLevels.length > 0 && result && (
                <div className="rounded-2xl border border-primary-200 bg-primary-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3" aria-live="polite">
                    <div className="min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-widest text-primary-700">Assets with the MGR picked</p>
                        <p className="mt-2 flex flex-wrap items-center gap-1.5">
                            {pickedLevels.map((key) => (
                                <span key={key} className="rounded-full bg-white border border-primary-200 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                                    {levelLabel(key)}: {mgrOptions[key].find((option) => option.id === picked[key])?.code}
                                </span>
                            ))}
                            <button type="button" onClick={clearPicked} className="px-2.5 py-0.5 text-[10px] font-black text-rose-600 uppercase tracking-widest hover:bg-rose-50 rounded-full">
                                Clear all
                            </button>
                        </p>
                    </div>
                    <div className="sm:text-right shrink-0">
                        <p className="text-3xl font-black text-primary-700 tabular-nums leading-none">{formatCount(pickedAssets)}</p>
                        <p className="mt-1 text-xs font-semibold text-slate-500">
                            {pickedAssets === 1 ? 'asset' : 'assets'} in {formatCount(shownProducts.length)} {shownProducts.length === 1 ? 'product' : 'products'}{statusLabel && status ? ` · ${statusLabel}` : ''}
                        </p>
                    </div>
                </div>
            )}

            <div className="bg-white rounded-[2rem] shadow-sm border border-slate-100 overflow-hidden">
                <div className="p-4 sm:p-6 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <h2 className="text-lg font-black text-slate-900">{levelLabel(level)} – Products</h2>
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative w-full sm:w-72">
                                <MdSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    onPaste={pasteEmailList(setSearch)}
                                    title="Several email IDs can be searched at once: separate them with commas or spaces"
                                    placeholder={`Search ${levelLabel(level)}, product or email IDs...`}
                                    className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                                />
                            </div>
                            {groups.length > 0 && (
                                <MgrExportButton
                                    params={{ ...listParams, search: text || undefined }}
                                    name={[levelLabel(level), exportBranch]}
                                    count={shownTotal}
                                    disabled={loading || typedEmails !== emails}
                                />
                            )}
                            {groups.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => setAll(!allOpen)}
                                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-primary-400 hover:text-primary-600"
                                    title={allOpen ? 'Collapse all' : 'Expand all'}
                                    aria-label={allOpen ? 'Collapse all' : 'Expand all'}
                                >
                                    {allOpen ? <MdUnfoldLess size={18} /> : <MdUnfoldMore size={18} />}
                                </button>
                            )}
                        </div>
                    </div>

                    {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>}
                    {emails && !loading && !error && (
                        <p className="rounded-xl border border-primary-200 bg-primary-50 px-3 py-2 text-xs font-semibold text-primary-800 break-words">
                            Counting only the assets held by: {emails}
                        </p>
                    )}
                    {loading && <p className="text-sm text-slate-400">Loading...</p>}

                    {!loading && !error && groups.length === 0 && (
                        <p className="p-10 text-center text-sm text-slate-500">
                            {!products.length && emails ? 'No serial numbers are held by these email IDs.' : !products.length
                                ? `No serial numbers${branchName ? ` in ${branchName}` : ''}${status ? ' with this status' : ''}.`
                                : !shownProducts.length ? 'No serial numbers carry the MGR values picked.'
                                    : text ? 'Nothing matches this search.' : `No serial numbers carry a ${levelLabel(level)} value.`}
                        </p>
                    )}

                    {!loading && !error && groups.length > 0 && (
                        <div>
                            <div className={`${ROW_COLUMNS} rounded-xl bg-slate-50 py-3 text-xs font-black uppercase tracking-widest text-slate-400`}>
                                <span aria-hidden="true" />
                                <span>Code</span>
                                <span>Description</span>
                                <span className="min-w-[3rem] text-center">Assets</span>
                            </div>
                            <div className="divide-y divide-slate-100">
                                {groups.map((group) => {
                                    const open = isOpen(group);
                                    return (
                                        <div key={group.key}>
                                            <button
                                                type="button"
                                                onClick={() => toggle(group)}
                                                aria-expanded={open}
                                                className={`${ROW_COLUMNS} w-full py-4 text-left transition-colors hover:bg-slate-50`}
                                            >
                                                {open ? <MdExpandLess className="text-slate-400" size={20} /> : <MdExpandMore className="text-slate-400" size={20} />}
                                                <span className="text-sm font-bold text-slate-800 break-words">{group.code}</span>
                                                <span className="min-w-0 text-sm font-medium text-slate-600 break-words">
                                                    <span className="mr-2">{group.description}</span>
                                                    <span className="inline-block text-[11px] font-semibold text-slate-400">
                                                        {group.products.length} {group.products.length === 1 ? 'product' : 'products'}
                                                    </span>
                                                </span>
                                                <CountPill value={group.count} strong />
                                            </button>
                                            {open && (
                                                <MgrSerialsTable
                                                    key={`${view} ${status} ${branchIds || ''} ${emails}`}
                                                    params={groupParams(group)}
                                                    actions={<MgrExportButton params={groupParams(group)} name={[group.code, exportBranch]} count={group.count} label={`Export ${group.code} to Excel`} />}
                                                    countOf={(key) => group.products.find((product) => product.key === key)?.count}
                                                />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                            <div className="flex items-center justify-between border-t-2 border-slate-100 px-4 pt-3">
                                <span className="text-sm font-black text-slate-900">Total{text || emails ? ' (search)' : ''}</span>
                                <span className="text-sm font-black text-slate-900 tabular-nums">{formatCount(shownTotal)}</span>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default MgrAssetDashboard;
