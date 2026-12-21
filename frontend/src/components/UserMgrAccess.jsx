import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { MdSave, MdFilterAlt, MdSearch, MdWarningAmber, MdVisibilityOff } from 'react-icons/md';
import { userService } from '../services/api';
import { MGR_LEVELS, mgrAccessSummary, removedMgrIds, usesAllowedList } from '../utils/mgrAccess';

// A level with more values than this gets a search box.
const SEARCH_FROM = 12;

const mgrLabel = (mgr) => [mgr.code, mgr.description].filter(Boolean).join(' - ');

const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

const isMgrUnrestrictedRole = (role) => ['admin', 'super_admin', 'superadmin'].includes(String(role || '').toLowerCase());

/**
 * MGR Access of one user (Authorization > Team Users), for their Invoice Bulk Upload, Serial No
 * Transfer and Customer Service data (one setting for all), on any of MGR 1-5. Every value is ticked
 * until a manager unticks it (client, 2026-12-21): only products carrying an unticked value are
 * hidden, so a value added to the MGR master later is seen. Admins always see everything; the server
 * applies the limit (backend/utils/mgrAccess.js), so it holds for exports and direct API calls too.
 *
 * `options` is every value of the Product MGR Master (all five types).
 */
const UserMgrAccess = ({ user, options, params, disabled, onSaved }) => {
    // Saved before 2026-12-21 as a list of allowed values: shown as ticks, and followed as it was until
    // it is saved here.
    const isAllowedList = usesAllowedList(user);
    const saved = useMemo(() => removedMgrIds(user, options), [user, options]);
    // Such a list whose values were all deleted from the MGR Master since: the user sees nothing.
    const seesNothing = isAllowedList && options.length > 0
        && !options.some((mgr) => user.mgrAccess.some((id) => String(id) === String(mgr._id)));

    const [removed, setRemoved] = useState(saved);
    const [level, setLevel] = useState('MGR1');
    const [search, setSearch] = useState('');
    const [saving, setSaving] = useState(false);
    const [check, setCheck] = useState(null);
    const [checking, setChecking] = useState(false);
    useEffect(() => setRemoved(saved), [saved]);
    // A result belongs to the access it was checked with.
    useEffect(() => setCheck(null), [user.mgrRemoved, user.mgrAccess]);

    const byLevel = useMemo(() => Object.fromEntries(MGR_LEVELS.map(({ type }) => [
        type,
        options.filter((mgr) => mgr.mgrType === type)
    ])), [options]);
    const removedOn = (type) => byLevel[type].filter((mgr) => removed.includes(String(mgr._id))).length;

    const isAdminUser = isMgrUnrestrictedRole(user.role);
    const changed = !sameIds(removed, saved);
    const dirty = changed || isAllowedList;
    const locked = disabled || saving || isAdminUser;

    const term = search.trim().toLowerCase();
    const levelValues = byLevel[level] || [];
    const shown = term ? levelValues.filter((mgr) => mgrLabel(mgr).toLowerCase().includes(term)) : levelValues;

    const toggle = (id) => setRemoved((prev) => (prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]));
    // Ticks or unticks every value listed now (the ones found, while searching).
    const setShown = (ticked) => setRemoved((prev) => {
        const ids = shown.map((mgr) => String(mgr._id));
        const others = prev.filter((id) => !ids.includes(id));
        return ticked ? others : [...others, ...ids];
    });
    const shownRemoved = shown.filter((mgr) => removed.includes(String(mgr._id))).length;

    const save = async () => {
        setSaving(true);
        try {
            const res = await userService.updateMgrAccess(user._id, removed, params);
            onSaved(res.data?.mgrRemoved || removed);
            toast.success(`MGR access of ${user.name} saved`);
        } catch (err) {
            toast.error(err?.response?.data?.message || 'Failed to save MGR access');
        } finally {
            setSaving(false);
        }
    };

    // Which serial numbers of the branch selected at the top the saved access hides, and why.
    const runCheck = async () => {
        setChecking(true);
        try {
            const res = await userService.getMgrHiddenSerials(user._id, params);
            setCheck(res.data);
        } catch (err) {
            toast.error(err?.response?.data?.message || 'Could not check the MGR access');
        } finally {
            setChecking(false);
        }
    };

    const hint = isAdminUser
        ? 'Admins see every MGR value; MGR access does not apply to them.'
        : removed.length
            ? `Sees ${mgrAccessSummary(removed, options)}. Serial numbers of products with an unticked value are hidden in Invoice Bulk Upload and Serial No Transfer (lists, search, filters, exports, history, details, transfers), and so are the service tickets of those products in Customer Service, except their own tickets and those of the people reporting to them. Products with no MGR are shown to everyone${isAllowedList ? '' : ', and so are MGR values added later'}.`
            : `Everything ticked: ${seesNothing ? 'once saved, ' : ''}sees every MGR value, also those added later. Untick a value to remove it from this user.`;

    return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <MdFilterAlt className="text-primary-600 dark:text-primary-400" size={16} />
                        <h5 className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider">
                            MGR Access · Invoice Bulk Upload, Serial No Transfer & Customer Service
                        </h5>
                    </div>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{hint}</p>
                </div>
                {dirty && !isAdminUser && (
                    <div className="flex shrink-0 gap-2">
                        {changed && (
                            <button
                                type="button"
                                onClick={() => setRemoved(saved)}
                                disabled={saving}
                                className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-bold hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
                            >
                                Discard
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={save}
                            disabled={locked}
                            className="px-3 py-1.5 bg-primary-600 text-white rounded-xl text-xs font-bold hover:bg-primary-700 disabled:opacity-60 transition-colors flex items-center gap-1.5"
                        >
                            <MdSave size={14} /> {saving ? 'Saving...' : 'Save MGR Access'}
                        </button>
                    </div>
                )}
            </div>

            {isAllowedList && !isAdminUser && options.length > 0 && (
                <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                    <MdWarningAmber size={16} className="shrink-0 mt-px" />
                    <span>
                        {seesNothing
                            ? 'The MGR values this user was given were all deleted from the Product MGR Master. Until you save, this user sees no Invoice Bulk Upload or Serial No Transfer data, and only their own service tickets. Save to give the values ticked below.'
                            : 'This access was saved the earlier way: MGR values added later stay hidden from this user. Save it once and only the unticked values are hidden; new values, and products left blank on these MGRs, are then shown.'}
                    </span>
                </div>
            )}

            {options.length ? (
                <>
                    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="MGR level">
                        {MGR_LEVELS.map(({ type, label }) => {
                            const count = isAdminUser ? 0 : removedOn(type);
                            const active = level === type;
                            return (
                                <button
                                    key={type}
                                    type="button"
                                    role="tab"
                                    aria-selected={active}
                                    onClick={() => { setLevel(type); setSearch(''); }}
                                    className={`px-3 py-1 rounded-lg text-[11px] font-black uppercase tracking-wider border transition-colors flex items-center gap-1.5 ${active
                                        ? 'bg-primary-600 border-primary-600 text-white'
                                        : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-primary-300'}`}
                                >
                                    {label}
                                    {count > 0 && (
                                        <span title={`${count} removed`} className={`px-1.5 rounded-full text-[10px] ${active ? 'bg-white/25 text-white' : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'}`}>-{count}</span>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {levelValues.length > SEARCH_FROM && (
                        <div className="relative max-w-xs">
                            <MdSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder={`Search ${MGR_LEVELS.find((item) => item.type === level)?.label} values...`}
                                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 outline-none focus:border-primary-500"
                            />
                        </div>
                    )}

                    {shown.length > 1 && !isAdminUser && (
                        <div className="flex gap-3 text-[11px] font-bold text-primary-600 dark:text-primary-400">
                            <button type="button" onClick={() => setShown(true)} disabled={locked || !shownRemoved} className="hover:underline disabled:opacity-40 disabled:no-underline">
                                {term ? 'Tick all found' : 'Tick all'}
                            </button>
                            <button type="button" onClick={() => setShown(false)} disabled={locked || shownRemoved === shown.length} className="hover:underline disabled:opacity-40 disabled:no-underline">
                                {term ? 'Untick all found' : 'Untick all'}
                            </button>
                        </div>
                    )}

                    {shown.length ? (
                        <div className="flex flex-wrap gap-2 max-h-56 overflow-y-auto">
                            {shown.map((mgr) => {
                                const id = String(mgr._id);
                                const checked = isAdminUser || !removed.includes(id);
                                return (
                                    <label
                                        key={id}
                                        className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors ${locked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${checked
                                            ? 'bg-primary-50 dark:bg-primary-950/60 border-primary-300 dark:border-primary-700 text-primary-700 dark:text-primary-300'
                                            : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={locked}
                                            onChange={() => toggle(id)}
                                            className="accent-primary-600"
                                        />
                                        {mgrLabel(mgr)}
                                        {mgr.status === 'Inactive' && <span className="text-[10px] font-semibold text-slate-400">(inactive)</span>}
                                    </label>
                                );
                            })}
                        </div>
                    ) : (
                        <p className="text-xs text-slate-400">
                            {levelValues.length ? 'No value matches the search.' : `No ${MGR_LEVELS.find((item) => item.type === level)?.label} values in the Product MGR Master yet.`}
                        </p>
                    )}
                </>
            ) : (
                <p className="text-xs text-slate-400">No values in the Product MGR Master yet.</p>
            )}

            {!isAdminUser && (saved.length > 0 || isAllowedList) && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-700 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={runCheck}
                            disabled={checking}
                            className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-primary-300 dark:border-primary-700 text-primary-700 dark:text-primary-300 rounded-xl text-xs font-bold hover:bg-primary-50 dark:hover:bg-primary-950/60 disabled:opacity-60 transition-colors flex items-center gap-1.5"
                        >
                            <MdVisibilityOff size={14} /> {checking ? 'Checking...' : 'Check hidden serials'}
                        </button>
                        <span className="text-[11px] text-slate-400 dark:text-slate-500">
                            Invoice Bulk Upload serial numbers of the branch selected at the top that the saved access hides{changed ? ' (save first to check your new ticks)' : ''}.
                        </span>
                    </div>
                    {check && (
                        <div className="space-y-2">
                            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                {check.allValuesDeleted
                                    ? `${check.user} sees none of the ${check.total} serial numbers in ${check.branch}: all their MGR values were deleted.`
                                    : `${check.user} sees ${check.total - check.hidden} of the ${check.total} serial numbers in ${check.branch}${check.hidden ? `; ${check.hidden} hidden:` : '. Nothing is hidden.'}`}
                            </p>
                            {check.products.length > 0 && (
                                <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
                                    <table className="w-full text-[11px]">
                                        <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[10px]">
                                            <tr>
                                                <th className="text-left px-2.5 py-2 font-black">Product</th>
                                                <th className="text-right px-2.5 py-2 font-black">Serials</th>
                                                <th className="text-left px-2.5 py-2 font-black">MGR 1-5 on the product</th>
                                                <th className="text-left px-2.5 py-2 font-black">Why hidden</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100 dark:divide-slate-700 text-slate-700 dark:text-slate-200">
                                            {check.products.map((row) => (
                                                <tr key={row.productCode + row.productName}>
                                                    <td className="px-2.5 py-1.5 font-bold">
                                                        {row.productCode}
                                                        {row.productName && row.productName !== row.productCode && <span className="block font-semibold text-slate-400">{row.productName}</span>}
                                                    </td>
                                                    <td className="px-2.5 py-1.5 text-right font-black">{row.serials}</td>
                                                    <td className="px-2.5 py-1.5 whitespace-nowrap">{Object.values(row.mgr).map((code) => code || '-').join(' / ')}</td>
                                                    <td className="px-2.5 py-1.5">{row.reasons.join('; ')}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {check.hidden > 0 && (
                                <p className="text-[11px] text-slate-400 dark:text-slate-500">
                                    To show them: tick the missing value for this user, or change the product's MGR in Product Master.
                                </p>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default UserMgrAccess;
