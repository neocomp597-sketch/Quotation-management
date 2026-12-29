import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MdConfirmationNumber, MdExpandMore } from 'react-icons/md';
import { serialTransferService } from '../services/api';
import usePermission from '../hooks/usePermission';
import { formatDateTime } from '../utils/helpers';
import { MobileCard, MobileCardHead, MobileCardList, MobileEmpty, MobileField, MobileFields } from './SerialMobileCards';

const COLUMNS = ['Raised On', 'Ticket No', 'Subject', 'Status', 'Priority', 'Assigned To', 'Raised By'];

const TicketNo = ({ ticket, canOpen }) => (canOpen
    ? <Link to={`/csm/tickets/${ticket._id}`} className="font-mono font-bold text-primary-600 hover:underline">{ticket.ticketNo}</Link>
    : <span className="font-mono font-bold">{ticket.ticketNo}</span>);

const Status = ({ status }) => (
    <span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-black uppercase ${['Closed', 'Resolved', 'Cancelled'].includes(status) ? 'bg-slate-100 text-slate-500' : 'bg-amber-50 text-amber-700'}`}>
        {status || '-'}
    </span>
);

/**
 * The tickets raised for a serial number, newest first: under the Customer Activity Log of its
 * Serial No Transfer page (client, 2026-12-29).
 */
const SerialTickets = ({ assetId }) => {
    const { canView } = usePermission('csm_tickets');
    const [open, setOpen] = useState(true);
    const [result, setResult] = useState({ id: null, rows: [], failed: false });

    useEffect(() => {
        let cancelled = false;
        serialTransferService.getSerialTickets(assetId)
            .then((res) => { if (!cancelled) setResult({ id: assetId, rows: res.data?.data || [], failed: false }); })
            .catch(() => { if (!cancelled) setResult({ id: assetId, rows: [], failed: true }); });
        return () => { cancelled = true; };
    }, [assetId]);

    const loading = result.id !== assetId;
    const rows = loading ? [] : result.rows;
    const emptyText = loading ? 'Loading tickets…' : result.failed ? 'The tickets could not be loaded.' : 'No ticket has been raised for this serial number.';

    return (
        <div className="overflow-hidden rounded-[2rem] border border-slate-200 bg-white shadow-sm">
            <button
                type="button"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                className={`flex w-full items-center gap-2 p-5 text-left text-xs font-black uppercase tracking-wider text-slate-700 ${open ? 'border-b border-slate-100' : ''}`}
            >
                <MdExpandMore size={20} className={`shrink-0 text-primary-600 transition-transform ${open ? '' : '-rotate-90'}`} />
                <MdConfirmationNumber size={18} className="text-primary-600" /> Tickets
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">{rows.length}</span>
                <span className="ml-auto text-[10px] tracking-widest text-slate-400">{open ? 'Collapse' : 'Expand'}</span>
            </button>
            {open && (
                <>
                    <div className="p-3 md:hidden">
                        <MobileCardList>
                            {rows.map((ticket) => (
                                <MobileCard key={ticket._id}>
                                    <MobileCardHead title={<TicketNo ticket={ticket} canOpen={canView} />} subtitle={formatDateTime(ticket.raisedAt)} aside={<Status status={ticket.status} />} />
                                    <MobileFields>
                                        <MobileField label="Subject" wide>{ticket.subject || '-'}</MobileField>
                                        <MobileField label="Priority">{ticket.priority || '-'}</MobileField>
                                        <MobileField label="Assigned To">{ticket.assignedTo || '-'}</MobileField>
                                        <MobileField label="Raised By" wide>{ticket.raisedBy || '-'}</MobileField>
                                    </MobileFields>
                                </MobileCard>
                            ))}
                            {!rows.length && <MobileEmpty>{emptyText}</MobileEmpty>}
                        </MobileCardList>
                    </div>
                    <div className="serial-desktop-table overflow-x-auto p-4">
                        <table className="w-full border-collapse text-left">
                            <thead>
                                <tr className="bg-slate-50 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                    {COLUMNS.map((text) => <th key={text} className="whitespace-nowrap p-3">{text}</th>)}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((ticket) => (
                                    <tr key={ticket._id} className="border-b border-slate-50 text-xs font-semibold text-slate-600 last:border-0">
                                        <td className="whitespace-nowrap p-3">{formatDateTime(ticket.raisedAt)}</td>
                                        <td className="whitespace-nowrap p-3"><TicketNo ticket={ticket} canOpen={canView} /></td>
                                        <td className="p-3">{ticket.subject || '-'}</td>
                                        <td className="p-3"><Status status={ticket.status} /></td>
                                        <td className="p-3">{ticket.priority || '-'}</td>
                                        <td className="p-3">{ticket.assignedTo || '-'}</td>
                                        <td className="p-3">{ticket.raisedBy || '-'}</td>
                                    </tr>
                                ))}
                                {!rows.length && <tr><td colSpan={COLUMNS.length} className="p-8 text-center text-sm font-medium text-slate-400">{emptyText}</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
};

export default SerialTickets;
