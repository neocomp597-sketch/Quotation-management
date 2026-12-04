import React from 'react';

/**
 * Prev / Next for a paged list. With `onPageSizeChange` it also offers how many rows a page shows
 * (`pageSizeOptions`), and stays visible while the list is longer than the smallest choice.
 */
const PaginationControls = ({ pagination, onPageChange, className = '', pageSizeOptions = [50, 100, 200], onPageSizeChange }) => {
    if (!pagination) return null;
    const offersPageSize = Boolean(onPageSizeChange) && pagination.total > Math.min(...pageSizeOptions);
    if (pagination.pages <= 1 && !offersPageSize) return null;

    const start = pagination.total === 0 ? 0 : ((pagination.page - 1) * pagination.limit) + 1;
    const end = Math.min(pagination.total, pagination.page * pagination.limit);

    return (
        <div className={`master-pagination ${className}`}>
            <div className="flex flex-wrap items-center gap-3">
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                    Showing {start.toLocaleString('en-IN')}-{end.toLocaleString('en-IN')} of {pagination.total.toLocaleString('en-IN')}
                </div>
                {offersPageSize && (
                    <label className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">
                        Rows per page
                        <select
                            value={pagination.limit}
                            onChange={(e) => onPageSizeChange(Number(e.target.value))}
                            className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-black text-slate-700 cursor-pointer"
                        >
                            {pageSizeOptions.map((size) => <option key={size} value={size}>{size}</option>)}
                        </select>
                    </label>
                )}
            </div>
            {pagination.pages > 1 && <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => onPageChange(Math.max(1, pagination.page - 1))}
                    disabled={pagination.page <= 1}
                    className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-black uppercase tracking-widest text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
                >
                    Prev
                </button>
                <span className="min-w-20 text-center text-xs font-black text-slate-700">
                    {pagination.page} / {pagination.pages}
                </span>
                <button
                    type="button"
                    onClick={() => onPageChange(Math.min(pagination.pages, pagination.page + 1))}
                    disabled={pagination.page >= pagination.pages}
                    className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-black uppercase tracking-widest text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50"
                >
                    Next
                </button>
            </div>}
        </div>
    );
};

export default PaginationControls;
