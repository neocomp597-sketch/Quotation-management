import React from 'react';
import { ResponsiveContainer } from 'recharts';
import { MdInfoOutline } from 'react-icons/md';

/** What a figure or chart shows when there is no record to work it out from. */
export const NoData = ({ children, className = 'h-full' }) => (
    <div className={`flex flex-col items-center justify-center gap-2 text-center px-6 ${className}`}>
        <MdInfoOutline className="text-slate-400" size={24} />
        <p className="text-sm font-bold text-slate-500 dark:text-slate-400 max-w-xs">{children}</p>
    </div>
);

/** A titled card with one chart, or the reason there is none (`empty`). */
const ChartCard = ({ title, note, empty, height = 'h-72', className = '', children }) => (
    <div className={`bg-white p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm space-y-4 ${className}`}>
        <div>
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">{title}</h3>
            {note && <p className="text-xs font-medium text-slate-500 mt-1">{note}</p>}
        </div>
        <div className={height}>
            {empty
                ? <NoData>{empty}</NoData>
                : <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>}
        </div>
    </div>
);

export default ChartCard;
