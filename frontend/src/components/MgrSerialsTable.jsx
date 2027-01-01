import React, { Fragment, useEffect, useRef, useState } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import { assetDashboardService } from '../services/api';

/**
 * MGR Asset Dashboard > an opened MGR value (client, 2026-12-30): its serial numbers with Product Code,
 * Serial No., User Email ID, Branch and Attribute 1 to 3 (the first three attributes Attribute Master
 * has for the product, filled in Serial No Transfer > Attribute), 50 a page. The serials of a product
 * stand under a line with its name and count. `params` are the filters of the counts; the rows are
 * loaded once the table comes near the screen, so Expand all does not load every group at once.
 */
const PAGE_SIZE = 50;
const HEADINGS = ['Product Code', 'Serial No.', 'User Email ID', 'Branch', 'Attribute 1', 'Attribute 2', 'Attribute 3'];
const formatCount = (value) => Number(value || 0).toLocaleString('en-IN');
const Empty = () => <span className="text-slate-300">—</span>;

const MgrSerialsTable = ({ params, countOf, actions }) => {
    const box = useRef(null);
    const [near, setNear] = useState(false);
    const [page, setPage] = useState(1);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [attempt, setAttempt] = useState(0);
    const paramsKey = JSON.stringify(params);

    useEffect(() => {
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
        }, { rootMargin: '200px' });
        observer.observe(box.current);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!near) return undefined;
        let current = true;
        assetDashboardService.mgrSerials({ ...JSON.parse(paramsKey), page, limit: PAGE_SIZE })
            .then((res) => { if (current) setResult(res.data); })
            .catch((err) => { if (current) setError(err.response?.data?.message || 'Could not load the serial numbers'); })
            .finally(() => { if (current) setLoading(false); });
        return () => { current = false; };
    }, [near, paramsKey, page, attempt]);

    const rows = result?.rows || [];
    const retry = () => { setError(''); setLoading(true); setAttempt((n) => n + 1); };
    const turn = (next) => {
        setLoading(true);
        setPage(next);
        box.current?.scrollIntoView({ block: 'nearest' });
    };

    return (
        <div ref={box} className="border-t border-slate-100 bg-slate-50/60 px-2 py-3 sm:px-4">
            {actions && <div className="mb-2 flex justify-end">{actions}</div>}
            {error && (
                <p className="text-xs font-semibold text-rose-700">
                    {error} <button type="button" onClick={retry} className="ml-2 underline">Try again</button>
                </p>
            )}
            {!error && !result && <p className="p-2 text-sm text-slate-400">Loading...</p>}
            {!error && result && (
                <>
                    <div className={`overflow-x-auto rounded-xl border border-slate-200 bg-white transition-opacity ${loading ? 'opacity-50' : ''}`} aria-busy={loading}>
                        <table className="w-full min-w-[60rem] text-left text-sm">
                            <thead>
                                <tr className="bg-slate-50 text-[11px] font-black uppercase tracking-wider text-slate-500">
                                    {HEADINGS.map((heading) => <th key={heading} scope="col" className="whitespace-nowrap px-3 py-2.5">{heading}</th>)}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row, index) => (
                                    <Fragment key={row._id}>
                                        {row.productKey !== rows[index - 1]?.productKey && (
                                            <tr className="border-t border-slate-200 bg-primary-50/60">
                                                <th scope="colgroup" colSpan={HEADINGS.length} className="px-3 py-2 text-left text-sm font-bold text-slate-800">
                                                    {row.productName}
                                                    <span className="ml-2 rounded-full bg-primary-100 px-2 py-0.5 text-xs font-black tabular-nums text-primary-700">{formatCount(countOf(row.productKey))}</span>
                                                </th>
                                            </tr>
                                        )}
                                        <tr className="border-t border-slate-100 align-top hover:bg-slate-50">
                                            <td className="px-3 py-2 font-semibold text-slate-700">{row.productCode || <Empty />}</td>
                                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">{row.serialNumber || <Empty />}</td>
                                            <td className="px-3 py-2 text-slate-700 break-all">
                                                {row.userEmail || (row.userName
                                                    ? <span className="break-normal text-slate-500" title="No email ID is saved for this user">{row.userName} <span className="text-xs text-slate-400">(no email)</span></span>
                                                    : <Empty />)}
                                            </td>
                                            <td className="whitespace-nowrap px-3 py-2 text-slate-700">{row.branch || <Empty />}</td>
                                            {[0, 1, 2].map((slot) => {
                                                const attribute = row.attributes[slot];
                                                return (
                                                    <td key={slot} className="px-3 py-2 text-slate-800">
                                                        {attribute ? (
                                                            <>
                                                                <span className="mr-1.5 text-xs text-slate-500">{attribute.code}:</span>
                                                                {attribute.value || <Empty />}
                                                            </>
                                                        ) : <Empty />}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    </Fragment>
                                ))}
                                {!rows.length && <tr><td colSpan={HEADINGS.length} className="p-6 text-center text-slate-500">No serial numbers.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                    {result.pages > 1 && (
                        <div className="mt-2 flex items-center justify-end gap-2 text-xs font-semibold text-slate-500">
                            <span className="tabular-nums">
                                {formatCount((result.page - 1) * result.limit + 1)}–{formatCount(Math.min(result.page * result.limit, result.total))} of {formatCount(result.total)}
                            </span>
                            {[[page - 1, 'Previous page', <MdChevronLeft key="icon" size={18} />], [page + 1, 'Next page', <MdChevronRight key="icon" size={18} />]].map(([next, label, icon]) => (
                                <button key={label} type="button" title={label} aria-label={label} disabled={loading || next < 1 || next > result.pages} onClick={() => turn(next)}
                                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-primary-400 disabled:opacity-40">
                                    {icon}
                                </button>
                            ))}
                        </div>
                    )}
                </>
            )}
        </div>
    );
};

export default MgrSerialsTable;
