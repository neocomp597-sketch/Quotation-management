import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdKeyboardArrowDown, MdSearch } from 'react-icons/md';
import PortalDropdown from './PortalDropdown';

// On a phone the row is a card that Enter opens; Enter in here must not.
const keepEnter = (e) => { if (e.key === 'Enter') e.stopPropagation(); };
const isActive = (engineer) => (engineer.status || 'Active') === 'Active';
const detailsOf = (engineer) => [
    engineer.employeeId?.employeeId || engineer.employeeId?.externalEmployeeCode,
    engineer.mobile,
    engineer.employeeId?.designation
].filter(Boolean).join(' · ');

/**
 * Assigned To in the Tickets Register: the names on the ticket and, for a user who may assign it, a
 * searchable list to pick from. `loadEngineers()` resolves to those who can be assigned, and
 * `onAssign(engineer)` saves the pick; both report their own errors and resolve to a falsy value then.
 */
const TicketAssigneePicker = ({ ticketNo, names, currentId, editable, loadEngineers, onAssign }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [engineers, setEngineers] = useState(null);
    const [search, setSearch] = useState('');
    const [saving, setSaving] = useState(false);
    const buttonRef = useRef(null);
    const panelRef = useRef(null);
    const searchRef = useRef(null);

    useEffect(() => {
        if (!isOpen) return undefined;
        // Without preventScroll the page jumps to the top: the list is placed only after it is shown.
        searchRef.current?.focus({ preventScroll: true });
        const closeOutside = (e) => {
            if (!buttonRef.current?.contains(e.target) && !panelRef.current?.contains(e.target)) setIsOpen(false);
        };
        const closeOnEscape = (e) => { if (e.key === 'Escape') setIsOpen(false); };
        document.addEventListener('mousedown', closeOutside);
        document.addEventListener('keydown', closeOnEscape);
        return () => {
            document.removeEventListener('mousedown', closeOutside);
            document.removeEventListener('keydown', closeOnEscape);
        };
    }, [isOpen]);

    const shown = useMemo(() => {
        const typed = search.trim().toLowerCase();
        return (engineers || [])
            .filter((e) => isActive(e) && `${e.name} ${detailsOf(e)}`.toLowerCase().includes(typed))
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    }, [engineers, search]);

    const label = names.length ? names.join(', ') : 'Unassigned';
    if (!editable) return names.length ? label : <span className="text-slate-400">{label}</span>;

    const toggle = async (e) => {
        e.stopPropagation();
        if (isOpen) { setIsOpen(false); return; }
        setSearch('');
        setIsOpen(true);
        const list = await loadEngineers();
        if (list) setEngineers(list);
        else setIsOpen(false);
    };
    const pick = async (engineer) => {
        setIsOpen(false);
        if (String(engineer._id) === String(currentId || '')) return;
        setSaving(true);
        try { await onAssign(engineer); } finally { setSaving(false); }
    };

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={toggle}
                onKeyDown={keepEnter}
                disabled={saving}
                aria-expanded={isOpen}
                aria-label={`${ticketNo}: ${label}. ${names.length ? 'Change who it is assigned to' : 'Assign'}`}
                title={names.length ? 'Change who it is assigned to' : 'Assign this ticket'}
                className="inline-flex max-w-full items-center gap-0.5 -mx-1.5 px-1.5 py-1 rounded-lg text-left hover:bg-primary-50 hover:text-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 disabled:opacity-60 transition-colors"
            >
                <span className={`min-w-0 break-words ${names.length ? '' : 'text-slate-400'}`}>{saving ? 'Assigning...' : label}</span>
                <MdKeyboardArrowDown size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
            </button>
            <PortalDropdown isOpen={isOpen} anchorRef={buttonRef}>
                <div ref={panelRef} onKeyDown={keepEnter} className="bg-white border border-slate-200 rounded-2xl shadow-2xl p-2 max-h-72 flex flex-col">
                    <div className="relative mb-2 shrink-0">
                        <MdSearch className="absolute left-3 top-2 text-slate-400" size={18} />
                        <input
                            ref={searchRef}
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search name, code or mobile..."
                            aria-label={`Search who to assign ${ticketNo} to`}
                            className="w-full pl-9 pr-4 py-1.5 bg-slate-50 border border-slate-100 rounded-xl outline-none focus:ring-2 focus:ring-primary-500 font-semibold text-slate-700 text-xs"
                        />
                    </div>
                    <div className="overflow-y-auto flex-1 space-y-0.5">
                        {shown.map((engineer) => {
                            const isCurrent = String(engineer._id) === String(currentId || '');
                            return (
                                <button
                                    key={engineer._id}
                                    type="button"
                                    onClick={() => pick(engineer)}
                                    className={`w-full text-left px-3 py-2 rounded-xl text-xs ${isCurrent ? 'bg-primary-50 text-primary-700' : 'text-slate-700 hover:bg-slate-50'}`}
                                >
                                    <span className="block font-bold">{engineer.name}</span>
                                    <span className="block text-[11px] text-slate-500">{detailsOf(engineer)}</span>
                                </button>
                            );
                        })}
                        {!shown.length && (
                            <p className="py-4 text-center text-xs font-bold text-slate-400">{engineers ? 'No one found' : 'Loading...'}</p>
                        )}
                    </div>
                </div>
            </PortalDropdown>
        </>
    );
};

export default TicketAssigneePicker;
