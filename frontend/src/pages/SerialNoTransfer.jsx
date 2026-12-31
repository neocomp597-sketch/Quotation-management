import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MdSearch, MdSwapHoriz, MdVisibility, MdArrowBack, MdPersonAdd, MdHistory, MdCheckCircle, MdFileDownload, MdAdd, MdClose, MdArrowForward, MdStore, MdExpandMore, MdFilterList, MdSync, MdConfirmationNumber } from 'react-icons/md';
import { toast } from 'react-toastify';
import { serialTransferService, customerService, csmService, mgrService } from '../services/api';
import AssetActivityLog from '../components/AssetActivityLog';
import SerialTickets from '../components/SerialTickets';
import SerialAttributes from '../components/SerialAttributes';
import MgrAccessNotice from '../components/MgrAccessNotice';
import PaginationControls from '../components/PaginationControls';
import Modal from '../components/Modal';
import Customers from './Customers';
import { formatDate, formatDateTime, contactPersonOf } from '../utils/helpers';
import DateInput from '../components/DateInput';
import usePermission from '../hooks/usePermission';
import { useAuth } from '../context/AuthContext';
import { MobileCard, MobileCardActions, MobileCardHead, MobileCardList, MobileEmpty, MobileField, MobileFields } from '../components/SerialMobileCards';
import BranchChips from '../components/BranchChips';
import useStoredViewBranches from '../hooks/useViewBranches';
import { pasteEmailList } from '../utils/emailSearch';
import { FiltersButton } from '../components/FiltersFold';
import useFiltersOpenAt from '../hooks/useFiltersOpen';

const PAGE_SIZE = 20;
// Serial No List, History and Activity: the user picks 50, 100 or 200 rows a page (client, 2026-12-04).
const PAGE_SIZE_OPTIONS = [50, 100, 200];
const LIST_PAGE_SIZE = PAGE_SIZE_OPTIONS[0];
const TABS = [
    { key: 'serials', label: 'Serial No List' },
    { key: 'history', label: 'Transfer History' },
    { key: 'activity', label: 'Customer Activity Log' },
    { key: 'branch', label: 'Branch Transfer' },
    { key: 'userlog', label: 'User Log' },
];

// Invoice Bulk Upload statuses, as its own list shows them. The Return filter also finds RETURNED.
const SERIAL_STATUSES = [
    { value: 'SOLD', label: 'Sold' },
    { value: 'IN_STOCK', label: 'In Stock' },
    { value: 'ALLOCATED', label: 'Allocated' },
    { value: 'RETURN', label: 'Return' },
    { value: 'SCRAPPED', label: 'Scrapped' },
];

const STATUS_STYLES = {
    SOLD: 'bg-primary-50 text-primary-600 border-primary-200',
    IN_STOCK: 'bg-emerald-50 text-emerald-600 border-emerald-200',
    RETURN: 'bg-amber-50 text-amber-600 border-amber-200',
    RETURNED: 'bg-amber-50 text-amber-600 border-amber-200',
};

const StatusBadge = ({ status }) => (
    <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border whitespace-nowrap ${STATUS_STYLES[status] || 'bg-slate-50 text-slate-600 border-slate-200'}`}>
        {status || 'IN_STOCK'}
    </span>
);

// A new customer for a serial: Transfer sells it to them (a sold serial stays sold, an allocated or
// in-stock one becomes sold); Assign records them as Assigned and leaves the status as it is
// (allocated, in-stock and returned serials). Scrapped serials keep their history but take no new
// customer; a returned serial is re-sold with Add Single Entry in Invoice Bulk Upload.
const isSold = (status) => status === 'SOLD';
const canTakeCustomer = (status) => status !== 'SCRAPPED';
const canSell = (status) => ['ALLOCATED', 'IN_STOCK'].includes(status || 'IN_STOCK');
const canTransfer = (status) => isSold(status) || canSell(status);
const canAssign = (status) => canTakeCustomer(status) && !isSold(status);
const statusText = (status) => SERIAL_STATUSES.find((option) => option.value === (status === 'RETURNED' ? 'RETURN' : status || 'IN_STOCK'))?.label || status;

const StatusFilter = ({ value, onChange }) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Filter by status" className={selectClass}>
        <option value="">All statuses</option>
        {SERIAL_STATUSES.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
    </select>
);

const todayInput = () => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const customerTitle = (customer) => customer?.companyName || customer?.customerName || '';

// An employee in the customer picker (any branch): their codes, home branch, status and email.
const employeeDetails = (employee) => [
    employee.externalCode || employee.employeeId,
    employee.branchName,
    employee.status && employee.status !== 'Active' ? employee.status : '',
    employee.email,
];
const EmployeeTag = ({ employee }) => (
    <span className="ml-2 inline-block rounded-full border border-primary-200 bg-primary-50 px-2 py-0.5 align-middle text-[10px] font-black uppercase tracking-wider text-primary-700">
        Employee{employee.branchName ? ` · ${employee.branchName}` : ''}
    </span>
);

// Field look without a width; inputs take the full width, filter dropdowns only their content's.
const fieldClass = 'px-4 py-3 bg-white border border-slate-200 rounded-2xl focus:ring-4 focus:ring-primary-500/10 focus:border-primary-500 outline-none text-sm font-medium';
const inputClass = `w-full ${fieldClass}`;
const selectClass = `w-auto max-w-[16rem] ${fieldClass} font-semibold`;
const thClass = 'p-4 text-xs font-black text-slate-400 uppercase tracking-widest whitespace-nowrap';

const FlagBadge = ({ active }) => (
    <span className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest ${active ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
        {active ? 'Active' : 'Inactive'}
    </span>
);

const TYPE_STYLES = {
    Transferred: 'bg-amber-50 text-amber-600',
    Assigned: 'bg-teal-50 text-teal-600',
    Allocated: 'bg-primary-50 text-primary-600',
    Returned: 'bg-rose-50 text-rose-600',
    'Past Entry': 'bg-violet-50 text-violet-600',
};
// How a customer came to hold the serial. "Sold" is the invoice sale and "Allocated" the invoice
// row's customer of a serial that is not sold; the ownership status itself is the Active/Inactive flag.
const TYPE_LABELS = { Sold: 'Original Sale' };
const ENTRY_OPTIONS = [
    ['Sold', 'Original Sale'],
    ['Allocated', 'Allocated'],
    ['Transferred', 'Transferred'],
    ['Assigned', 'Assigned'],
    ['Returned', 'Returned'],
    ['Past Entry', 'Past Entry'],
];

const TypeBadge = ({ type }) => (
    <span className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest whitespace-nowrap ${TYPE_STYLES[type] || 'bg-primary-50 text-primary-600'}`}>
        {TYPE_LABELS[type] || type}
    </span>
);

const CustomerCell = ({ entry }) => (
    <div>
        <p className="font-bold text-slate-800">{entry.companyName || entry.customerName || '-'}</p>
        <p className="text-xs text-slate-500">
            {[entry.customerCode, entry.customerMobile, [entry.customerCity, entry.customerState].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
        </p>
    </div>
);

// The invoice of a history record; a transfer carries the invoice over from the sale.
const InvoiceCell = ({ entry }) => (
    entry.invoiceNumber ? (
        <div>
            <p className="font-bold text-slate-700 whitespace-nowrap">{entry.invoiceNumber}</p>
            {entry.invoiceDate && <p className="text-xs text-slate-500">{formatDate(entry.invoiceDate)}</p>}
        </div>
    ) : '-'
);

const EMPTY_PAGINATION = { page: 1, limit: PAGE_SIZE, total: 0, pages: 1 };

// The branches the lists show (the branch buttons, several at a time) as the ?branchIds value, or
// undefined when only the working branch is shown. Branch Transfer and one serial's page ignore it.
const ViewBranchesContext = createContext(undefined);
const useViewBranches = () => useContext(ViewBranchesContext);
// The branch buttons that choose them ({ selected, onChange }), shown inside each tab's Filters
// (client, 2026-11-19: off the screen, into the Filters fold).
const ViewBranchPickerContext = createContext(null);
const ViewBranchFilter = () => {
    const picker = useContext(ViewBranchPickerContext);
    if (!picker) return null;
    return (
        <BranchChips
            className="serial-filter-wide w-full flex flex-wrap items-center gap-2"
            multiple
            selected={picker.selected}
            onChange={picker.onChange}
        />
    );
};
// Back to page 1 when the shown branches change (not on the first render, so a page kept while
// visiting a serial is restored).
const useFirstPageOnChange = (value, setPage) => {
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        setPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);
};

// Debounced list loader shared by the tabs: rows are "loading" until they belong to the current
// request. Nothing is requested while `enabled` is false (e.g. an invalid date range). `mgrAccess`
// is what the user's MGR access limits them to, when the list says (Serial No List).
const useList = (load, params, enabled = true) => {
    const requestKey = JSON.stringify(params);
    const [state, setState] = useState({ key: null, rows: [], pagination: EMPTY_PAGINATION, mgrAccess: null });

    useEffect(() => {
        if (!enabled) return undefined;
        let cancelled = false;
        load(JSON.parse(requestKey))
            .then((res) => {
                if (!cancelled) {
                    setState({
                        key: requestKey,
                        rows: res.data?.data || [],
                        pagination: res.data?.pagination || state.pagination,
                        mgrAccess: res.data?.mgrAccess || null
                    });
                }
            })
            .catch((err) => {
                if (cancelled) return;
                toast.error(err.response?.data?.message || 'Failed to load');
                setState((prev) => ({ ...prev, key: requestKey }));
            });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [requestKey, enabled]);

    if (!enabled) return { rows: [], pagination: EMPTY_PAGINATION, mgrAccess: state.mgrAccess, loading: false };
    return { ...state, loading: state.key !== requestKey };
};

// Search and filters survive opening a serial and coming back (per browser tab only).
const useStoredState = (key, initial) => {
    const [value, setValue] = useState(() => {
        try {
            const stored = sessionStorage.getItem(`serialTransfer.${key}`);
            return stored === null ? initial : JSON.parse(stored);
        } catch {
            return initial;
        }
    });
    const update = (next) => {
        setValue(next);
        try { sessionStorage.setItem(`serialTransfer.${key}`, JSON.stringify(next)); } catch { /* storage unavailable */ }
    };
    return [value, update];
};

const EMAIL_SEARCH_HINT = 'Several email IDs can be searched at once: separate them with commas or spaces';

const useDebounced = (value, delay = 300) => {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return debounced;
};

// From Date / To Date filter of one tab (both inclusive, either may be left empty). `params` is
// what the request sends; an inverted range is reported and not sent.
const useDateRange = (prefix) => {
    const [fromDate, setFromDate] = useStoredState(`${prefix}.fromDate`, '');
    const [toDate, setToDate] = useStoredState(`${prefix}.toDate`, '');
    const invalid = Boolean(fromDate && toDate && fromDate > toDate);
    return {
        fromDate, toDate, setFromDate, setToDate, invalid,
        params: { fromDate: fromDate || undefined, toDate: toDate || undefined },
    };
};

// Values of one MGR level from MGR Master, loaded once per page visit and shared by the tabs.
const mgrRequests = {};
const useMgrOptions = (type) => {
    const [options, setOptions] = useState([]);
    useEffect(() => {
        let cancelled = false;
        mgrRequests[type] = mgrRequests[type] || mgrService.getAll(type)
            .then((res) => {
                const list = Array.isArray(res.data) ? res.data : res.data?.data || [];
                return list.sort((a, b) => String(a.code).localeCompare(String(b.code)));
            })
            .catch(() => { mgrRequests[type] = null; return []; });
        mgrRequests[type].then((list) => { if (!cancelled) setOptions(list); });
        return () => { cancelled = true; };
    }, [type]);
    return options;
};

const mgrLabel = (mgr) => (mgr.description && mgr.description !== mgr.code ? `${mgr.code} - ${mgr.description}` : mgr.code);

// MGR filter of one level (Product Master MGR of the serial's product); value is the MGR id.
// `allowed`: the user's MGR access on this level ([{ _id }], from the list); when given, only those
// values are offered, as on Invoice Bulk Upload (any other value would show nothing).
const MgrFilter = ({ level, value, onChange, allowed }) => {
    const all = useMgrOptions(`MGR${level}`);
    const allowedIds = allowed ? new Set(allowed.map((mgr) => String(mgr._id))) : null;
    const options = allowedIds ? all.filter((mgr) => allowedIds.has(String(mgr._id))) : all;
    return (
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Filter by MGR ${level}`} className={selectClass}>
            <option value="">All MGR {level}</option>
            {options.map((mgr) => <option key={mgr._id} value={mgr._id}>{mgrLabel(mgr)}</option>)}
        </select>
    );
};

// MGR 1-5 filters of a list (client, 2026-11-26: Serial No List showed none), kept in this browser
// tab with its other filters under `${prefix}.mgr1` .. `${prefix}.mgr5`.
const useMgrFilters = (prefix) => {
    const [mgr1, setMgr1] = useStoredState(`${prefix}.mgr1`, '');
    const [mgr2, setMgr2] = useStoredState(`${prefix}.mgr2`, '');
    const [mgr3, setMgr3] = useStoredState(`${prefix}.mgr3`, '');
    const [mgr4, setMgr4] = useStoredState(`${prefix}.mgr4`, '');
    const [mgr5, setMgr5] = useStoredState(`${prefix}.mgr5`, '');
    const values = [mgr1, mgr2, mgr3, mgr4, mgr5];
    const setters = [setMgr1, setMgr2, setMgr3, setMgr4, setMgr5];
    return {
        values,
        set: (index, value) => setters[index](value),
        // The ?mgr1..?mgr5 request parameters (only those chosen).
        params: Object.fromEntries(values.map((value, index) => [`mgr${index + 1}`, value || undefined])),
        inUse: values.filter(Boolean).length
    };
};

// The MGR 1-5 dropdowns of `mgrs` (useMgrFilters); `mgrAccess` trims each level to the user's access.
const MgrFilters = ({ mgrs, mgrAccess, onChange }) => mgrs.values.map((value, index) => (
    <MgrFilter
        key={index + 1}
        level={index + 1}
        value={value}
        allowed={mgrAccess?.[`mgr${index + 1}`]}
        onChange={(next) => { mgrs.set(index, next); onChange(); }}
    />
));

const DateRangeFilter = ({ range, field, onChange }) => {
    const set = (setter) => (e) => { setter(e.target.value); onChange(); };
    const dateClass = `${fieldClass} w-auto py-2.5 serial-date-input`;
    return (
        <div className="serial-date-range flex flex-wrap items-end gap-2">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                From Date <span className="normal-case tracking-normal font-semibold">({field})</span>
                <DateInput type="date" value={range.fromDate} onChange={set(range.setFromDate)} className={`${dateClass} mt-1 block`} />
            </label>
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                To Date
                <DateInput type="date" value={range.toDate} min={range.fromDate || undefined} onChange={set(range.setToDate)} className={`${dateClass} mt-1 block`} />
            </label>
            {(range.fromDate || range.toDate) && (
                <button
                    type="button"
                    onClick={() => { range.setFromDate(''); range.setToDate(''); onChange(); }}
                    className="px-4 py-2.5 rounded-2xl border border-slate-200 bg-white text-slate-500 font-black uppercase text-[10px] tracking-widest hover:bg-slate-50"
                >
                    Clear Dates
                </button>
            )}
            {range.invalid && (
                <p className="w-full text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>
            )}
        </div>
    );
};

// The filters beside a tab's search fold away behind a Filters button (client, 2026-11-17: they took
// too much room); open or folded is remembered in this browser for every tab.
const useFiltersOpen = () => useFiltersOpenAt('serialTransfer.filtersOpen');
const datesInUse = (range) => (range.fromDate || range.toDate ? 1 : 0);

// Total Count of a list: every record matching its search and filters (the server's count), apart
// from the rows on this page, as on Invoice Bulk Upload.
const TotalCountBar = ({ pagination, shown, noun, filtered }) => {
    const from = shown ? (pagination.page - 1) * pagination.limit + 1 : 0;
    const to = shown ? from + shown - 1 : 0;
    // Serial No List (client, 2026-11-19): Asset count and User count, the different current users
    // of those serials, both for the search and filters in use.
    if (pagination.userCount !== undefined) {
        const figure = (label, value) => (
            <p className="text-sm font-bold text-slate-700">
                {label}:{' '}<span className="text-lg font-black text-primary-700">{(value || 0).toLocaleString('en-IN')}</span>
            </p>
        );
        return (
            <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-1 rounded-2xl border border-primary-100 bg-primary-50/60 px-4 py-3">
                {figure('Asset count', pagination.total)}
                {figure('User count', pagination.userCount)}
            </div>
        );
    }
    return (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl border border-primary-100 bg-primary-50/60 px-4 py-3">
            <p className="text-sm font-bold text-slate-700">
                Total Count:{' '}
                <span className="text-lg font-black text-primary-700">{(pagination.total || 0).toLocaleString('en-IN')}</span>{' '}
                <span className="text-xs font-semibold text-slate-500">{noun}{filtered ? ' matching the search and filters' : ''}</span>
            </p>
            <p className="text-xs font-bold text-slate-500">
                {to ? `Showing ${from.toLocaleString('en-IN')}–${to.toLocaleString('en-IN')} on this page` : 'No records on this page'}
            </p>
        </div>
    );
};

// Who holds a serial: an employee as "<External Employee ID> - Name" over their email, anyone else
// as the customer's name over its code.
const CurrentUser = ({ row, nameClassName }) => {
    const below = row.currentUser ? row.currentUser.subtitle : row.customerCode;
    return (
        <>
            <span className={nameClassName}>{row.currentUser?.title || row.customerName || '-'}</span>
            {below && <span className="block text-xs text-slate-500 break-words">{below}</span>}
        </>
    );
};

const idOf = (value) => {
    if (!value) return '';
    return typeof value === 'object' ? String(value._id || value.id || '') : String(value);
};

const branchExportFileName = (branches, now = new Date()) => {
    const ist = new Date(now.getTime() + 330 * 60000);
    const date = [ist.getUTCDate(), ist.getUTCMonth() + 1].map((part) => String(part).padStart(2, '0')).join('-') + `-${ist.getUTCFullYear()}`;
    const safe = (text) => String(text || '').trim().replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '') || 'Branch';
    const label = branches.length > 3 ? `${branches.length}_branches` : branches.map((branch) => safe(branch.name || branch.code)).join('_');
    return `Serial_No_Transfer_${label}_${date}.xlsx`;
};

const saveBlob = (blob, fileName) => {
    const url = window.URL.createObjectURL(new Blob([blob]));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', fileName);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
};

const downloadErrorMessage = async (err, fallback) => {
    try {
        if (err.response?.data instanceof Blob) {
            const text = await err.response.data.text();
            const parsed = JSON.parse(text);
            return parsed.message || fallback;
        }
        return err.response?.data?.message || fallback;
    } catch {
        return fallback;
    }
};

const SerialListTab = ({ onOpen, onTransfer }) => {
    const { canModify } = usePermission('master_serial_transfer');
    // Raise Ticket, as in My Assets (client, 2026-12-07): opens a new Customer Service ticket for the
    // serial, filled from it; for users who may create tickets.
    const { canCreate: canRaiseTicket } = usePermission('csm_tickets');
    const navigate = useNavigate();
    const raiseTicket = (row) => navigate(`/csm/tickets?raiseFor=${encodeURIComponent(row.serialNumber)}&from=serial-transfer`);
    const [search, setSearch] = useStoredState('list.search', '');
    const [field, setField] = useStoredState('list.field', '');
    const [status, setStatus] = useStoredState('list.assetStatus', '');
    const [ownership, setOwnership] = useStoredState('list.ownership', '');
    const [page, setPage] = useStoredState('list.page', 1);
    const [pageSize, setPageSize] = useStoredState('list.pageSize', LIST_PAGE_SIZE);
    const mgrs = useMgrFilters('list');
    const range = useDateRange('list');
    const debouncedSearch = useDebounced(search.trim());

    // Export dialog state
    const [isExporting, setIsExporting] = useState(false);
    const [exportDialog, setExportDialog] = useState({ open: false, loading: false, error: '', branches: [], selected: [], activeBranchId: '' });

    const viewBranches = useViewBranches();
    useFirstPageOnChange(viewBranches, setPage);
    const { rows, pagination, loading, mgrAccess } = useList(serialTransferService.listSerials, {
        page, limit: pageSize, search: debouncedSearch || undefined, field: field || undefined, status: status || undefined,
        ownership: ownership || undefined, ...mgrs.params, ...range.params, branchIds: viewBranches,
    }, !range.invalid);
    const offset = (pagination.page - 1) * pagination.limit;
    // The row whose Download Customer Activity Log dialog is open.
    const [downloadFor, setDownloadFor] = useState(null);
    const [filtersOpen, toggleFilters] = useFiltersOpen();

    const openExportDialog = async () => {
        if (isExporting) return;
        setExportDialog({ open: true, loading: true, error: '', branches: [], selected: [], activeBranchId: '' });
        try {
            const res = await serialTransferService.getTransferBranches();
            const branches = res.data?.branches || [];
            const current = String(res.data?.activeBranchId || '');
            // The branches the list shows (Filters' branch buttons) are ticked, so the file holds what is on screen.
            const shown = String(viewBranches || '').split(',').filter((id) => branches.some((branch) => idOf(branch) === id));
            setExportDialog((prev) => ({
                ...prev,
                loading: false,
                branches,
                activeBranchId: current,
                selected: shown.length
                    ? shown
                    : branches.some((branch) => idOf(branch) === current)
                        ? [current]
                        : branches.length === 1 ? [idOf(branches[0])] : []
            }));
        } catch (err) {
            setExportDialog((prev) => ({ ...prev, loading: false, error: err.response?.data?.message || 'Could not load your branches.' }));
        }
    };

    // What the export is limited to, in words, or '' when nothing is set.
    const exportFilterCount = [status, ownership].filter(Boolean).length + mgrs.inUse + datesInUse(range);
    const exportScope = [
        search.trim() ? `your search "${search.trim()}"${field ? ` (${{ serial: 'Serial No', product: 'Product', customer: 'Customer' }[field]})` : ''}` : '',
        exportFilterCount ? `${exportFilterCount === 1 ? 'the filter' : `the ${exportFilterCount} filters`} you set` : ''
    ].filter(Boolean).join(' and ');

    const toggleExportBranch = (id) => setExportDialog((prev) => ({
        ...prev,
        selected: prev.selected.includes(id) ? prev.selected.filter((v) => v !== id) : [...prev.selected, id]
    }));

    const toggleAllExportBranches = () => setExportDialog((prev) => ({
        ...prev,
        selected: prev.selected.length === prev.branches.length ? [] : prev.branches.map(idOf)
    }));

    const runBranchExport = async () => {
        if (isExporting || !exportDialog.selected.length) return;
        setIsExporting(true);
        try {
            const chosen = exportDialog.branches.filter((branch) => exportDialog.selected.includes(idOf(branch)));
            const params = {
                branchIds: chosen.map(idOf).join(','),
                search: search.trim() || undefined,
                field: field || undefined,
                status: status || undefined,
                ownership: ownership || undefined,
                ...mgrs.params,
                ...range.params
            };
            const response = await serialTransferService.exportSerials(params);
            const total = Number(response.headers?.['x-total-count']);
            const userCount = Number(response.headers?.['x-user-count']);
            saveBlob(response.data, branchExportFileName(chosen));
            setExportDialog((prev) => ({ ...prev, open: false }));
            if (total === 0) {
                toast.info('No entries match: the file holds the summary and column headings only.');
            } else {
                toast.success(Number.isFinite(total)
                    ? `Exported ${total.toLocaleString('en-IN')} serial numbers (${Number.isFinite(userCount) ? userCount.toLocaleString('en-IN') : 0} users) from ${chosen.length === 1 ? chosen[0].name : `${chosen.length} branches`}`
                    : 'Export ready');
            }
        } catch (err) {
            console.error('Export error:', err);
            toast.error(await downloadErrorMessage(err, 'Failed to export records'));
        } finally {
            setIsExporting(false);
        }
    };

    return (
        <>
            {downloadFor && <SerialActivityDownloadDialog serial={downloadFor} onClose={() => setDownloadFor(null)} />}
            <div className="serial-filter-bar p-4 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center gap-3">
                <div className="serial-filter-wide relative w-full max-w-md">
                    <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                        onPaste={pasteEmailList((value) => { setSearch(value); setPage(1); })}
                        title={EMAIL_SEARCH_HINT}
                        placeholder={field === 'serial' ? 'Search serial number' : field === 'product' ? 'Search product code or name' : field === 'customer' ? 'Search customer name, code or email IDs' : 'Search serial no, product, customer or email IDs'}
                        className={`${inputClass} pl-11`}
                    />
                </div>
                <select value={field} onChange={(e) => { setField(e.target.value); setPage(1); }} className={selectClass}>
                    <option value="">All fields</option>
                    <option value="serial">Serial No</option>
                    <option value="product">Product</option>
                    <option value="customer">Customer</option>
                </select>
                <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={[viewBranches, status, ownership].filter(Boolean).length + mgrs.inUse + datesInUse(range)} />
                <button
                    type="button"
                    onClick={openExportDialog}
                    disabled={isExporting}
                    title="Export to Excel"
                    aria-label="Export to Excel"
                    className="inline-flex items-center justify-center h-10 w-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 hover:text-teal-600 transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
                >
                    {isExporting ? <MdSync className="animate-spin text-teal-600" size={18} /> : <MdFileDownload size={18} />}
                </button>
                {filtersOpen && (
                    <>
                        <ViewBranchFilter />
                        <StatusFilter value={status} onChange={(value) => { setStatus(value); setPage(1); }} />
                        <select value={ownership} onChange={(e) => { setOwnership(e.target.value); setPage(1); }} aria-label="Filter by customer transfers" className={selectClass}>
                            <option value="">All customers</option>
                            <option value="Sold">With original customer</option>
                            <option value="Transferred">Transferred / assigned to a new customer</option>
                        </select>
                        <MgrFilters mgrs={mgrs} mgrAccess={mgrAccess} onChange={() => setPage(1)} />
                        <DateRangeFilter range={range} field="Invoice Date" onChange={() => setPage(1)} />
                    </>
                )}
                {!filtersOpen && range.invalid && <p className="w-full text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>}
            </div>
            <div className="p-3 md:p-6">
                <MgrAccessNotice mgrAccess={mgrAccess} noun="serial numbers" />
                {loading ? <Spinner /> : (
                    <>
                        <TotalCountBar
                            pagination={pagination}
                            shown={rows.length}
                            noun="serial numbers"
                            filtered={Boolean(debouncedSearch || status || ownership || mgrs.inUse || range.fromDate || range.toDate)}
                        />
                        <MobileCardList>
                            {rows.map((row, index) => (
                                <MobileCard key={row._id} onClick={() => onOpen(row._id)}>
                                    <MobileCardHead
                                        title={<><span className="text-slate-400 font-bold">{offset + index + 1}.</span> {row.serialNumber}</>}
                                        subtitle={[row.productCode, row.productDescription || row.productName].filter(Boolean).join(' · ')}
                                    />
                                    <MobileFields>
                                        <MobileField label="Branch">{row.branchName || '-'}</MobileField>
                                        <MobileField label="Asset No">{row.assetNo || '-'}</MobileField>
                                        <MobileField label="Current User" wide>
                                            <CurrentUser row={row} />
                                        </MobileField>
                                        <MobileField label="Invoice Number">{row.invoiceNumber || '-'}</MobileField>
                                        <MobileField label="Invoice Date">{formatDate(row.saleDate)}</MobileField>
                                    </MobileFields>
                                    <MobileCardActions>
                                        <button type="button" onClick={() => onOpen(row._id)} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-primary-600 font-black uppercase text-[10px] tracking-widest">
                                            <MdVisibility size={16} /> View
                                        </button>
                                        <button type="button" onClick={() => setDownloadFor(row)} aria-label={`Download customer activity log of ${row.serialNumber}`} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-emerald-600 font-black uppercase text-[10px] tracking-widest">
                                            <MdFileDownload size={16} /> Log
                                        </button>
                                        {canModify && canAssign(row.status) && (
                                            <button type="button" onClick={() => onTransfer(row._id, 'assign')} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 font-black uppercase text-[10px] tracking-widest">
                                                <MdPersonAdd size={16} /> Assign
                                            </button>
                                        )}
                                        {canModify && canTransfer(row.status) && (
                                            <button type="button" onClick={() => onTransfer(row._id, 'transfer')} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 font-black uppercase text-[10px] tracking-widest">
                                                <MdSwapHoriz size={16} /> Transfer
                                            </button>
                                        )}
                                        {canRaiseTicket && (
                                            <button type="button" onClick={() => raiseTicket(row)} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-amber-600 font-black uppercase text-[10px] tracking-widest">
                                                <MdConfirmationNumber size={16} /> Raise Ticket
                                            </button>
                                        )}
                                    </MobileCardActions>
                                </MobileCard>
                            ))}
                            {!rows.length && <MobileEmpty>{range.invalid ? 'Correct the date range to see results.' : 'No serial numbers match.'}</MobileEmpty>}
                        </MobileCardList>
                        <div className="serial-desktop-table sticky-head-table overflow-x-auto">
                            <table className="serial-list-compact w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {['Sr No', 'Serial No', 'Asset No', 'Product', 'Branch', 'Current User', 'Invoice Number', 'Invoice Date'].map((label) => (
                                            <th key={label} className={thClass}>{label}</th>
                                        ))}
                                        <th className={`${thClass} text-right`}>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row, index) => (
                                        <tr key={row._id} onClick={() => onOpen(row._id)} className="cursor-pointer border-b last:border-0 border-slate-50 hover:bg-slate-50/50 transition-colors text-sm">
                                            <td className="p-4 font-bold text-slate-400">{offset + index + 1}</td>
                                            <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{row.serialNumber}</td>
                                            <td className="p-4 text-slate-600 whitespace-nowrap">{row.assetNo || '-'}</td>
                                            <td className="p-4 text-slate-600">
                                                <span className="font-bold text-slate-700">{row.productCode}</span>
                                                {(row.productDescription || row.productName) && <span className="block text-xs text-slate-500">{row.productDescription || row.productName}</span>}
                                            </td>
                                            <td className="p-4 font-bold text-slate-700 whitespace-nowrap">{row.branchName || '-'}</td>
                                            <td className="p-4">
                                                <CurrentUser row={row} nameClassName="font-bold text-slate-700" />
                                            </td>
                                            <td className="p-4 text-slate-600 whitespace-nowrap">{row.invoiceNumber || '-'}</td>
                                            <td className="p-4 text-slate-500 whitespace-nowrap">{formatDate(row.saleDate)}</td>
                                            <td className="p-4 text-right whitespace-nowrap">
                                                <button type="button" title="View history" onClick={(e) => { e.stopPropagation(); onOpen(row._id); }} className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-all">
                                                    <MdVisibility size={18} />
                                                </button>
                                                <button type="button" title="Download Customer Activity Log" aria-label={`Download customer activity log of ${row.serialNumber}`} onClick={(e) => { e.stopPropagation(); setDownloadFor(row); }} className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-lg transition-all">
                                                    <MdFileDownload size={18} />
                                                </button>
                                                {canModify && canAssign(row.status) && (
                                                    <button type="button" title="Assign a customer (status stays the same)" aria-label={`Assign a customer to ${row.serialNumber}`} onClick={(e) => { e.stopPropagation(); onTransfer(row._id, 'assign'); }} className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-all">
                                                        <MdPersonAdd size={18} />
                                                    </button>
                                                )}
                                                {canModify && canTransfer(row.status) && (
                                                    <button type="button" title={isSold(row.status) ? 'Transfer to another customer' : 'Transfer to another customer (status becomes Sold)'} aria-label={`Transfer ${row.serialNumber}`} onClick={(e) => { e.stopPropagation(); onTransfer(row._id, 'transfer'); }} className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-all">
                                                        <MdSwapHoriz size={18} />
                                                    </button>
                                                )}
                                                {canRaiseTicket && (
                                                    <button type="button" title="Raise ticket" aria-label={`Raise ticket for ${row.serialNumber}`} onClick={(e) => { e.stopPropagation(); raiseTicket(row); }} className="p-2 text-amber-600 hover:bg-amber-50 rounded-lg transition-all">
                                                        <MdConfirmationNumber size={18} />
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                    {!rows.length && (
                                        <tr><td colSpan={9} className="p-8 text-center text-slate-400 text-sm font-medium">{range.invalid ? 'Correct the date range to see results.' : 'No serial numbers match.'}</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <PaginationControls pagination={pagination} onPageChange={setPage}
                            pageSizeOptions={PAGE_SIZE_OPTIONS} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />
                    </>
                )}
            </div>

            {/* Multiple Data Export Modal */}
            <Modal
                isOpen={exportDialog.open}
                onClose={() => { if (!isExporting) setExportDialog((prev) => ({ ...prev, open: false })); }}
                title="Export Serial Numbers"
                maxWidth="max-w-lg"
            >
                <div className="space-y-4">
                    {/* The export holds the list's matches only (client, 2026-12-04: "search Laptop, export only the Laptop data"). */}
                    {exportScope ? (
                        <p className="text-sm font-semibold text-teal-800 bg-teal-50 border border-teal-100 rounded-2xl px-4 py-3">
                            Only the serial numbers matching {exportScope} are exported
                            {pagination.total ? <> ({pagination.total.toLocaleString('en-IN')} on screen now)</> : null}.
                        </p>
                    ) : (
                        <p className="text-sm font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3">
                            No search or filter is set: every serial number of the selected branches is exported. Search first (for example "laptop") to export only those.
                        </p>
                    )}
                    <p className="text-sm font-semibold text-slate-600">
                        Select one or more branches. They go into one Excel file, with Asset Count and User Count included.
                        Only branches your account can access are shown.
                    </p>

                    {exportDialog.loading && (
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-500 py-6 justify-center">
                            <MdSync className="animate-spin" size={18} /> Loading your branches...
                        </div>
                    )}
                    {!exportDialog.loading && exportDialog.error && (
                        <p className="text-sm font-semibold text-rose-700 bg-rose-50 border border-rose-100 rounded-2xl px-4 py-3">{exportDialog.error}</p>
                    )}
                    {!exportDialog.loading && !exportDialog.error && exportDialog.branches.length === 0 && (
                        <p className="text-sm font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3">No branch is assigned to your account, so there is nothing to export.</p>
                    )}

                    {!exportDialog.loading && exportDialog.branches.length > 0 && (
                        <div className="border border-slate-200 rounded-2xl overflow-hidden">
                            {exportDialog.branches.length > 1 && (
                                <label className="flex items-center gap-3 px-4 py-3 bg-slate-50 border-b border-slate-200 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        className="h-4 w-4 accent-teal-600 cursor-pointer"
                                        checked={exportDialog.selected.length === exportDialog.branches.length}
                                        ref={(el) => {
                                            if (el) el.indeterminate = exportDialog.selected.length > 0 && exportDialog.selected.length < exportDialog.branches.length;
                                        }}
                                        onChange={toggleAllExportBranches}
                                        disabled={isExporting}
                                    />
                                    <span className="text-xs font-black uppercase tracking-widest text-slate-700">Select all</span>
                                </label>
                            )}
                            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                                {exportDialog.branches.map((branch) => {
                                    const id = idOf(branch);
                                    const isCurrent = id === String(exportDialog.activeBranchId || '');
                                    return (
                                        <label key={id} className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-teal-50/50 select-none">
                                            <input
                                                type="checkbox"
                                                className="h-4 w-4 accent-teal-600 cursor-pointer"
                                                checked={exportDialog.selected.includes(id)}
                                                onChange={() => toggleExportBranch(id)}
                                                disabled={isExporting}
                                            />
                                            <span className="flex-1 min-w-0 text-sm font-bold text-slate-800 truncate">{branch.name}</span>
                                            {branch.code && branch.code !== branch.name && (
                                                <span className="text-[10px] font-black text-slate-400 uppercase">{branch.code}</span>
                                            )}
                                            {isCurrent && (
                                                <span className="text-[9px] font-black uppercase tracking-wider text-teal-700 bg-teal-50 border border-teal-200 rounded-full px-2 py-0.5">On screen</span>
                                            )}
                                        </label>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {!exportDialog.loading && exportDialog.branches.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-500">
                            <span>
                                <span className="font-black text-slate-800">{exportDialog.selected.length}</span> of {exportDialog.branches.length} {exportDialog.branches.length === 1 ? 'branch' : 'branches'} selected · Excel (.xlsx)
                            </span>
                            {(search.trim() || status || ownership || range.fromDate || range.toDate) && (
                                <span className="text-amber-700">Your search and filters on screen apply to every branch.</span>
                            )}
                        </div>
                    )}

                    <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 pt-3 border-t border-slate-100">
                        <button
                            type="button"
                            onClick={() => setExportDialog((prev) => ({ ...prev, open: false }))}
                            disabled={isExporting}
                            className="px-6 py-3 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-2xl font-bold uppercase text-xs cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={runBranchExport}
                            disabled={isExporting || exportDialog.loading || exportDialog.selected.length === 0}
                            className="flex items-center justify-center gap-2 px-8 py-3 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-2xl font-black uppercase text-xs tracking-wider shadow-lg shadow-teal-600/20 active:scale-95 cursor-pointer"
                        >
                            {isExporting ? <MdSync className="animate-spin" size={16} /> : <MdFileDownload size={16} />}
                            {isExporting ? 'Exporting...' : exportDialog.selected.length > 1 ? `Export ${exportDialog.selected.length} branches` : 'Export'}
                        </button>
                    </div>
                </div>
            </Modal>
        </>
    );
};

const HistoryTab = ({ onOpen }) => {
    const [search, setSearch] = useStoredState('history.search', '');
    const [flag, setFlag] = useStoredState('history.flag', '');
    const [entryType, setEntryType] = useStoredState('history.entryType', '');
    const [page, setPage] = useStoredState('history.page', 1);
    const [pageSize, setPageSize] = useStoredState('history.pageSize', LIST_PAGE_SIZE);
    const mgrs = useMgrFilters('history');
    const range = useDateRange('history');
    const [filtersOpen, toggleFilters] = useFiltersOpen();
    const debouncedSearch = useDebounced(search.trim());

    const viewBranches = useViewBranches();
    useFirstPageOnChange(viewBranches, setPage);
    const { rows, pagination, loading } = useList(serialTransferService.listHistory, {
        page, limit: pageSize, search: debouncedSearch || undefined, flag: flag || undefined, entryType: entryType || undefined, ...mgrs.params, ...range.params, branchIds: viewBranches,
    }, !range.invalid);

    const emptyText = range.invalid ? 'Correct the date range to see results.'
        : debouncedSearch || flag || entryType || mgrs.inUse || range.fromDate || range.toDate ? 'No history records match.'
            : 'No transfers recorded yet. Transfer a serial number from the Serial No List.';

    return (
        <>
            <div className="serial-filter-bar p-4 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center gap-3">
                <div className="serial-filter-wide relative w-full max-w-md">
                    <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                        onPaste={pasteEmailList((value) => { setSearch(value); setPage(1); })}
                        title={EMAIL_SEARCH_HINT}
                        placeholder="Search serial no, product, customer or email IDs"
                        className={`${inputClass} pl-11`}
                    />
                </div>
                <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={[viewBranches, entryType, flag].filter(Boolean).length + mgrs.inUse + datesInUse(range)} />
                {filtersOpen && (
                    <>
                        <ViewBranchFilter />
                        <select value={entryType} onChange={(e) => { setEntryType(e.target.value); setPage(1); }} className={selectClass}>
                            <option value="">All entries</option>
                            {ENTRY_OPTIONS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                        </select>
                        <select value={flag} onChange={(e) => { setFlag(e.target.value); setPage(1); }} className={selectClass}>
                            <option value="">Active and inactive</option>
                            <option value="Active">Active (current customer)</option>
                            <option value="Inactive">Inactive (previous customers)</option>
                        </select>
                        <MgrFilters mgrs={mgrs} onChange={() => setPage(1)} />
                        <DateRangeFilter range={range} field="Transfer Date" onChange={() => setPage(1)} />
                    </>
                )}
                {!filtersOpen && range.invalid && <p className="w-full text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>}
            </div>
            <div className="p-3 md:p-6">
                {loading ? <Spinner /> : (
                    <>
                        <TotalCountBar
                            pagination={pagination}
                            shown={rows.length}
                            noun="history records"
                            filtered={Boolean(debouncedSearch || flag || entryType || mgrs.inUse || range.fromDate || range.toDate)}
                        />
                        <MobileCardList>
                            {rows.map((entry) => (
                                <MobileCard key={entry._id} onClick={() => onOpen(entry.assetId)}>
                                    <MobileCardHead
                                        title={entry.serialNumber}
                                        subtitle={[entry.productCode, entry.productDescription || entry.productName].filter(Boolean).join(' · ')}
                                        aside={<TypeBadge type={entry.entryType} />}
                                    />
                                    <MobileFields>
                                        <MobileField label="Date">{formatDate(entry.transferDate)}</MobileField>
                                        <MobileField label="Status"><FlagBadge active={entry.isActive} /></MobileField>
                                        <MobileField label="Customer" wide><CustomerCell entry={entry} /></MobileField>
                                        <MobileField label="Invoice" wide><InvoiceCell entry={entry} /></MobileField>
                                        <MobileField label="Remarks" wide>{entry.remarks || '-'}</MobileField>
                                        <MobileField label="Recorded By" wide>{entry.createdByName || '-'} · {formatDate(entry.createdAt)}</MobileField>
                                    </MobileFields>
                                </MobileCard>
                            ))}
                            {!rows.length && <MobileEmpty>{emptyText}</MobileEmpty>}
                        </MobileCardList>
                        <div className="serial-desktop-table sticky-head-table overflow-x-auto">
                            <table className="serial-list-compact w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {['Date', 'Serial No', 'Product', 'Customer', 'Status', 'Entry', 'Invoice', 'Remarks', 'Recorded By'].map((label) => (
                                            <th key={label} className={thClass}>{label}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((entry) => (
                                        <tr key={entry._id} onClick={() => onOpen(entry.assetId)} className="cursor-pointer border-b last:border-0 border-slate-50 hover:bg-slate-50/50 transition-colors text-sm">
                                            <td className="p-4 text-slate-500 whitespace-nowrap">{formatDate(entry.transferDate)}</td>
                                            <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{entry.serialNumber}</td>
                                            <td className="p-4 text-slate-600">
                                                <span className="font-bold text-slate-700">{entry.productCode}</span>
                                                {(entry.productDescription || entry.productName) && <span className="block text-xs text-slate-500">{entry.productDescription || entry.productName}</span>}
                                            </td>
                                            <td className="p-4"><CustomerCell entry={entry} /></td>
                                            <td className="p-4"><FlagBadge active={entry.isActive} /></td>
                                            <td className="p-4"><TypeBadge type={entry.entryType} /></td>
                                            <td className="p-4 text-slate-500"><InvoiceCell entry={entry} /></td>
                                            <td className="p-4 text-slate-500 min-w-[10rem]">{entry.remarks || '-'}</td>
                                            <td className="p-4 text-slate-500 whitespace-nowrap">
                                                {entry.createdByName || '-'}
                                                <span className="block text-xs">{formatDate(entry.createdAt)}</span>
                                            </td>
                                        </tr>
                                    ))}
                                    {!rows.length && (
                                        <tr>
                                            <td colSpan={9} className="p-8 text-center text-slate-400 text-sm font-medium">{emptyText}</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <PaginationControls pagination={pagination} onPageChange={setPage}
                            pageSizeOptions={PAGE_SIZE_OPTIONS} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />
                    </>
                )}
            </div>
        </>
    );
};

const OWNERSHIP_OPTIONS = [
    { value: 'Active', label: 'Active Customer Log', hint: 'Current customer of each serial number' },
    { value: 'Inactive', label: 'Inactive Customer Log', hint: 'Earlier customers, before a transfer' },
];

// A failed blob request carries its JSON error message inside the blob.
const blobErrorMessage = async (err, fallback) => {
    const data = err.response?.data;
    if (data instanceof Blob) {
        try { return JSON.parse(await data.text()).message || fallback; } catch { return fallback; }
    }
    return err.response ? (data?.message || fallback) : 'The server could not be reached. Check that the backend is running and try again.';
};

const SERIAL_OWNERSHIP_HINTS = { Active: 'Current customer of this serial number', Inactive: 'Earlier customers of this serial number' };

// Downloads the Customer Activity Log Excel for the given filters (ownership, assetId or search/dates).
const downloadActivityExcel = async (filters) => {
    const res = await serialTransferService.exportActivity(filters);
    const fileName = /filename="([^"]+)"/.exec(res.headers?.['content-disposition'] || '')?.[1]
        || `Customer_Activity_${filters.ownership}_${todayInput().replace(/-/g, '')}.xlsx`;
    saveBlob(res.data, fileName);
    const count = res.headers?.['x-total-count'];
    toast.success(`${fileName} downloaded${count ? ` (${count} records)` : ''}`);
};

// Serial No List row action: choose Active or Inactive, then download that serial's log only.
const SerialActivityDownloadDialog = ({ serial, onClose }) => {
    const [ownership, setOwnership] = useState('Active');
    const [downloading, setDownloading] = useState(false);
    const [message, setMessage] = useState('');

    const download = async () => {
        setDownloading(true);
        setMessage('');
        try {
            const filters = { ownership, assetId: serial._id };
            // Checked first so an empty selection gets a message instead of an empty file.
            const { data } = await serialTransferService.listActivity({ ...filters, limit: 1 });
            if (!data?.pagination?.total) {
                setMessage(ownership === 'Inactive'
                    ? 'No inactive customer records found for this serial number.'
                    : 'No active customer record found for this serial number.');
                return;
            }
            await downloadActivityExcel(filters);
            onClose();
        } catch (err) {
            setMessage(await blobErrorMessage(err, 'Could not download the Excel file.'));
        } finally {
            setDownloading(false);
        }
    };

    return (
        <Modal
            isOpen
            onClose={onClose}
            title="Download Customer Activity Log"
            maxWidth="max-w-lg"
            footer={
                <>
                    <button type="button" onClick={onClose} disabled={downloading} className="flex-1 w-full py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-60">
                        Cancel
                    </button>
                    <button type="button" onClick={download} disabled={downloading} className="flex-1 w-full flex items-center justify-center gap-2 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg disabled:opacity-60">
                        <MdFileDownload size={16} /> {downloading ? 'Preparing…' : 'Download Excel'}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="rounded-2xl border border-slate-100 bg-slate-50 px-4 py-3">
                    <p className="text-sm font-black text-slate-800">{serial.serialNumber}</p>
                    <p className="text-xs text-slate-500">{[serial.productCode, serial.productName].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="space-y-2" role="radiogroup" aria-label="Customer activity log">
                    {OWNERSHIP_OPTIONS.map((option) => (
                        <label
                            key={option.value}
                            className={`flex cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 transition-all ${ownership === option.value ? 'border-primary-500 bg-primary-50/60' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                        >
                            <input
                                type="radio"
                                name={`serialDownload-${serial._id}`}
                                value={option.value}
                                checked={ownership === option.value}
                                onChange={() => { setOwnership(option.value); setMessage(''); }}
                                className="h-4 w-4 accent-primary-600"
                            />
                            <span>
                                <span className="block text-xs font-black uppercase tracking-widest text-slate-700">{option.value === 'Active' ? 'Active Customer' : 'Inactive Customer'}</span>
                                <span className="block text-xs text-slate-500">{SERIAL_OWNERSHIP_HINTS[option.value]}</span>
                            </span>
                        </label>
                    ))}
                </div>
                {message && (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">{message}</p>
                )}
            </div>
        </Modal>
    );
};

// Customer Activity Log: Active (current owners) or Inactive (earlier owners) of serials,
// with search and a Customer Since date range; Download Excel exports every matching row.
// With `assetId` it is the log of that one serial number (its details page): the server filters
// by the serial, and search and dates are not shown.
const ActivityTab = ({ onOpen, assetId }) => {
    const prefix = assetId ? `activity.${assetId}` : 'activity';
    const [ownership, setOwnership] = useStoredState(`${prefix}.ownership`, 'Active');
    const [search, setSearch] = useStoredState(`${prefix}.search`, '');
    const mgrs = useMgrFilters(prefix);
    const [page, setPage] = useStoredState(`${prefix}.page`, 1);
    const [pageSize, setPageSize] = useStoredState(`${prefix}.pageSize`, LIST_PAGE_SIZE);
    const range = useDateRange(prefix);
    const [filtersOpen, toggleFilters] = useFiltersOpen();
    const debouncedSearch = useDebounced(search.trim());
    const [downloading, setDownloading] = useState(false);

    const viewBranches = useViewBranches();
    useFirstPageOnChange(viewBranches, setPage);
    const filters = assetId
        ? { ownership, assetId }
        : { ownership, search: debouncedSearch || undefined, ...mgrs.params, ...range.params, branchIds: viewBranches };
    const { rows, pagination, loading } = useList(serialTransferService.listActivity, { ...filters, page, limit: pageSize }, !range.invalid);
    const offset = (pagination.page - 1) * pagination.limit;
    const inactive = ownership === 'Inactive';
    const emptyText = assetId
        ? (inactive ? 'This serial number has never been transferred, so it has no inactive (earlier) customers to download.' : 'No current customer found for this serial number.')
        : range.invalid ? 'Correct the date range to see results.'
            : inactive && !debouncedSearch && !range.fromDate && !range.toDate ? 'No earlier customers yet. A customer becomes inactive when the serial is transferred.'
                : 'No customer records match.';

    const download = async () => {
        setDownloading(true);
        try {
            await downloadActivityExcel(filters);
        } catch (err) {
            toast.error(await blobErrorMessage(err, 'Could not download the Excel file.'));
        } finally {
            setDownloading(false);
        }
    };

    return (
        <>
            <div className="p-4 border-b border-slate-100 bg-slate-50 space-y-3">
                <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label="Customer activity log">
                    {OWNERSHIP_OPTIONS.map((option) => (
                        <label
                            key={option.value}
                            className={`flex w-full sm:w-auto cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 transition-all ${ownership === option.value ? 'border-primary-500 bg-primary-50/60' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                        >
                            <input
                                type="radio"
                                name={`activityOwnership-${assetId || 'all'}`}
                                value={option.value}
                                checked={ownership === option.value}
                                onChange={() => { setOwnership(option.value); setPage(1); }}
                                className="h-4 w-4 accent-primary-600"
                            />
                            <span>
                                <span className="block text-xs font-black uppercase tracking-widest text-slate-700">{option.label}</span>
                                <span className="block text-xs text-slate-500">{assetId ? SERIAL_OWNERSHIP_HINTS[option.value] : option.hint}</span>
                            </span>
                        </label>
                    ))}
                    <button
                        type="button"
                        onClick={download}
                        disabled={downloading || loading || range.invalid || !pagination.total}
                        className="w-full sm:w-auto sm:ml-auto flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black uppercase text-xs tracking-widest transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <MdFileDownload size={18} /> {downloading ? 'Preparing…' : 'Download Excel'}
                    </button>
                </div>
                {!assetId && (
                    <div className="serial-filter-bar flex flex-wrap items-end gap-3">
                        <div className="serial-filter-wide relative w-full max-w-md">
                            <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                                onPaste={pasteEmailList((value) => { setSearch(value); setPage(1); })}
                                title={EMAIL_SEARCH_HINT}
                                placeholder="Search serial no, product, customer or email IDs"
                                className={`${inputClass} pl-11`}
                            />
                        </div>
                        <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={[viewBranches].filter(Boolean).length + mgrs.inUse + datesInUse(range)} />
                        {filtersOpen && (
                            <>
                                <ViewBranchFilter />
                                <MgrFilters mgrs={mgrs} onChange={() => setPage(1)} />
                                <DateRangeFilter range={range} field="Customer Since" onChange={() => setPage(1)} />
                            </>
                        )}
                        {!filtersOpen && range.invalid && <p className="w-full text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>}
                    </div>
                )}
            </div>
            <div className="p-3 md:p-6">
                {loading ? <Spinner /> : (
                    <>
                        <p className="mb-3 text-xs font-bold text-slate-500">
                            {pagination.total} {inactive ? 'inactive (earlier)' : 'active (current)'} customer record{pagination.total === 1 ? '' : 's'}
                        </p>
                        <MobileCardList>
                            {rows.map((row, index) => (
                                <MobileCard key={row._id} onClick={onOpen ? () => onOpen(row.assetId) : undefined}>
                                    <MobileCardHead
                                        title={<><span className="text-slate-400 font-bold">{offset + index + 1}.</span> {row.serialNumber}</>}
                                        subtitle={[row.productCode, row.productDescription || row.productName].filter(Boolean).join(' · ')}
                                        aside={<FlagBadge active={row.ownership === 'Active'} />}
                                    />
                                    <MobileFields>
                                        <MobileField label="Customer" wide>
                                            {row.customerName || '-'}
                                            {row.customerCode && <span className="block text-xs text-slate-500">{row.customerCode}</span>}
                                        </MobileField>
                                        <MobileField label="Email" wide>{row.email || '-'}</MobileField>
                                        <MobileField label="Pincode">{row.pincode || '-'}</MobileField>
                                        <MobileField label="Invoice">
                                            {row.invoiceNumber || '-'}
                                            {row.invoiceDate && <span className="block text-xs text-slate-500">{formatDate(row.invoiceDate)}</span>}
                                        </MobileField>
                                        <MobileField label={inactive ? 'Customer Period' : 'Customer Since'} wide>
                                            {formatDate(row.ownerSince)}{inactive && row.ownerUntil ? ` to ${formatDate(row.ownerUntil)}` : ''}
                                        </MobileField>
                                    </MobileFields>
                                </MobileCard>
                            ))}
                            {!rows.length && <MobileEmpty>{emptyText}</MobileEmpty>}
                        </MobileCardList>
                        <div className="serial-desktop-table sticky-head-table overflow-x-auto">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {['Sr No', 'Serial No', 'Product', 'Customer', 'Email', 'Pincode', 'Invoice', inactive ? 'Customer Period' : 'Customer Since', 'Status'].map((label) => (
                                            <th key={label} className={thClass}>{label}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row, index) => (
                                        <tr key={row._id} onClick={onOpen ? () => onOpen(row.assetId) : undefined} className={`${onOpen ? 'cursor-pointer ' : ''}border-b last:border-0 border-slate-50 hover:bg-slate-50/50 transition-colors text-sm`}>
                                            <td className="p-4 font-bold text-slate-400">{offset + index + 1}</td>
                                            <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{row.serialNumber}</td>
                                            <td className="p-4 text-slate-600 min-w-[14rem]">
                                                <span className="font-bold text-slate-700">{row.productCode}</span>
                                                {(row.productDescription || row.productName) && <span className="block text-xs text-slate-500">{row.productDescription || row.productName}</span>}
                                            </td>
                                            <td className="p-4">
                                                <span className="font-bold text-slate-700">{row.customerName || '-'}</span>
                                                {row.customerCode && <span className="block text-xs text-slate-500">{row.customerCode}</span>}
                                            </td>
                                            <td className="p-4 text-slate-500">{row.email || '-'}</td>
                                            <td className="p-4 text-slate-500">{row.pincode || '-'}</td>
                                            <td className="p-4 text-slate-600 whitespace-nowrap">
                                                {row.invoiceNumber || '-'}
                                                {row.invoiceDate && <span className="block text-xs text-slate-500">{formatDate(row.invoiceDate)}</span>}
                                            </td>
                                            <td className="p-4 text-slate-500 whitespace-nowrap">
                                                {formatDate(row.ownerSince)}
                                                {inactive && row.ownerUntil && <span className="block text-xs">to {formatDate(row.ownerUntil)}</span>}
                                            </td>
                                            <td className="p-4"><FlagBadge active={row.ownership === 'Active'} /></td>
                                        </tr>
                                    ))}
                                    {!rows.length && (
                                        <tr>
                                            <td colSpan={9} className="p-8 text-center text-slate-400 text-sm font-medium">{emptyText}</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <PaginationControls pagination={pagination} onPageChange={setPage}
                            pageSizeOptions={PAGE_SIZE_OPTIONS} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />
                    </>
                )}
            </div>
        </>
    );
};

const Spinner = () => (
    <div className="py-20 text-center text-slate-400 font-medium">
        <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mb-4"></div>
        <p className="text-xs uppercase font-black tracking-widest">Loading...</p>
    </div>
);

// A read-only detail in its own box, label and value on one line. The value moves under the
// label only when the screen is too narrow for both.
const InfoRow = ({ label, children }) => (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
        <span className="shrink-0 whitespace-nowrap text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</span>
        <span className="min-w-[8rem] flex-1 break-words text-sm font-bold text-slate-800">{children}</span>
    </div>
);

const formatDDMMYYYY = (date, fallback = '-') => {
    if (!date) return fallback;
    const d = new Date(date);
    if (isNaN(d.getTime())) return fallback;
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}.${mm}.${yyyy}`;
};

// The serial's Warranty End Date, editable with a date picker; format displayed is dd.mm.yyyy.
const WarrantyEndRow = ({ assetId, value, canEdit, onSaved }) => {
    const toIso = (v) => {
        if (!v) return '';
        const d = new Date(v);
        return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    };

    const [draft, setDraft] = useState(toIso(value));
    const [saving, setSaving] = useState(false);
    useEffect(() => { setDraft(toIso(value)); }, [value]);

    if (!canEdit) {
        return <InfoRow label="Warranty End Date">{formatDDMMYYYY(value)}</InfoRow>;
    }

    const changed = draft !== toIso(value);
    const save = async () => {
        if (!changed || saving) return;
        setSaving(true);
        try {
            const res = await serialTransferService.updateWarrantyEnd(assetId, draft || null);
            onSaved(res.data);
            toast.success('Warranty End Date saved');
        } catch (err) {
            toast.error(err.response?.data?.message || 'Failed to save Warranty End Date');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2">
            <label htmlFor="serial-warranty-end" className="shrink-0 whitespace-nowrap text-[10px] font-black uppercase tracking-widest text-slate-400">Warranty End Date</label>
            <div className="min-w-[8rem] flex-1 flex items-center gap-2">
                <input
                    id="serial-warranty-end"
                    type="date"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-bold text-slate-800 outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20"
                />
                {draft && (
                    <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                        ({formatDDMMYYYY(draft)})
                    </span>
                )}
            </div>
            {changed && (
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={save}
                        disabled={saving}
                        className="rounded-xl bg-primary-600 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-white hover:bg-primary-700 disabled:opacity-60 transition-all"
                    >
                        {saving ? 'Saving...' : 'Save'}
                    </button>
                    <button
                        type="button"
                        onClick={() => setDraft(toIso(value))}
                        disabled={saving}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-50 transition-all"
                    >
                        Cancel
                    </button>
                </div>
            )}
        </div>
    );
};

// The serial's Asset No, typed straight in the row: free text, not checked; blank clears it.
const AssetNoRow = ({ assetId, value, canEdit, onSaved }) => {
    const [draft, setDraft] = useState(value);
    const [saving, setSaving] = useState(false);
    useEffect(() => { setDraft(value); }, [value]);

    if (!canEdit) return <InfoRow label="Asset No">{value || '-'}</InfoRow>;

    const changed = draft.trim() !== value;
    const save = async () => {
        if (!changed || saving) return;
        setSaving(true);
        try {
            const res = await serialTransferService.updateAssetNo(assetId, draft);
            onSaved(res.data);
            toast.success('Asset No saved');
        } catch (err) {
            toast.error(err.response?.data?.message || 'Failed to save the Asset No');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2">
            <label htmlFor="serial-asset-no" className="shrink-0 whitespace-nowrap text-[10px] font-black uppercase tracking-widest text-slate-400">Asset No</label>
            <input
                id="serial-asset-no"
                type="text"
                value={draft}
                maxLength={100}
                placeholder="Enter Asset No"
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
                className="min-w-[8rem] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-bold text-slate-800 outline-none placeholder:font-medium placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20"
            />
            {changed && (
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={save}
                        disabled={saving}
                        className="rounded-xl bg-primary-600 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-white hover:bg-primary-700 disabled:opacity-60 transition-all"
                    >
                        {saving ? 'Saving...' : 'Save'}
                    </button>
                    <button
                        type="button"
                        onClick={() => setDraft(value)}
                        disabled={saving}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-slate-500 hover:bg-slate-50 transition-all"
                    >
                        Cancel
                    </button>
                </div>
            )}
        </div>
    );
};

// A card whose heading opens and closes it; it starts collapsed each time the serial is opened.
const CollapsibleSection = ({ icon, title, children }) => {
    const [open, setOpen] = useState(false);
    return (
        <div className="rounded-3xl border border-slate-100 bg-white shadow-sm overflow-hidden">
            <button
                type="button"
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                className={`flex w-full items-center gap-2 px-6 py-4 text-left text-xs font-black uppercase tracking-widest text-slate-500 hover:bg-slate-50 transition-colors ${open ? 'border-b border-slate-100' : ''}`}
            >
                <MdExpandMore size={20} className={`shrink-0 text-primary-600 transition-transform ${open ? '' : '-rotate-90'}`} />
                {icon}
                <span className="min-w-0 flex-1">{title}</span>
                <span className="text-[10px] tracking-widest text-slate-400">{open ? 'Collapse' : 'Expand'}</span>
            </button>
            {open && children}
        </div>
    );
};

// One serial number as a page (/serial-no-transfer/:assetId, or .../transfer to open the Transfer
// form, .../transfer?mode=assign the Assign form): the current customer, the form in place, the
// date-wise sale history and the customer activity log. After a save the page stays put and both
// tables reload.
export const SerialNoDetails = ({ transfer = false }) => {
    const { assetId } = useParams();
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    const location = useLocation();
    const { canModify } = usePermission('master_serial_transfer');
    const [result, setResult] = useState({ id: null, data: null, error: '' });
    // Open form: 'transfer' (new current customer, sold), 'assign' (new current customer, status
    // stays) or 'past' (an earlier customer, inactive).
    const [formMode, setFormMode] = useState(transfer && canModify ? (searchParams.get('mode') === 'assign' ? 'assign' : 'transfer') : null);
    const [refreshCount, setRefreshCount] = useState(0);
    const [activityOpen, setActivityOpen] = useState(false);
    // Back returns to wherever the page was opened from (list filters, history tab), else the list.
    const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/serial-no-transfer'));

    useEffect(() => {
        let cancelled = false;
        serialTransferService.getSerial(assetId)
            .then((res) => { if (!cancelled) setResult({ id: assetId, data: res.data, error: '' }); })
            .catch((err) => { if (!cancelled) setResult({ id: assetId, data: null, error: err.response?.data?.message || 'Failed to load the serial number' }); });
        return () => { cancelled = true; };
    }, [assetId]);

    const loading = result.id !== assetId;
    const { data, error } = result;

    // Customer entries of the serial's common activity log (the same records Asset Lifecycle Detail shows).
    const serialNumber = data?.asset?.serialNumber || '';
    const activityKey = `${serialNumber}|${refreshCount}`;
    const [activity, setActivity] = useState({ key: null, rows: [] });
    useEffect(() => {
        if (!serialNumber) return undefined;
        let cancelled = false;
        csmService.getAssetActivity(serialNumber)
            .then((res) => { if (!cancelled) setActivity({ key: activityKey, rows: res.data?.activity || [] }); })
            .catch(() => { if (!cancelled) setActivity({ key: activityKey, rows: [] }); });
        return () => { cancelled = true; };
    }, [serialNumber, activityKey]);

    const handleSaved = (updated) => {
        setResult({ id: assetId, data: updated, error: '' });
        setFormMode(null);
        setRefreshCount((count) => count + 1);
        if (transfer) navigate(`/serial-no-transfer/${assetId}`, { replace: true });
    };

    const history = data ? [...data.history].reverse() : [];
    // `current` is the serial's customer now, if it has one; a returned serial has none until the next one.
    const current = history.find((entry) => entry.isActive);
    const returnedBy = !current && history[0]?.entryType === 'Returned' ? history[0] : null;
    const status = data?.asset?.status;
    // A form the serial's status does not allow opens the one it does (a returned serial opened at
    // its transfer address gets Assign); a scrapped serial shows its details, and only a past entry
    // can be added.
    const formFor = (mode) => {
        if (!data || !mode || mode === 'past') return mode;
        if (mode === 'transfer') return canTransfer(status) ? 'transfer' : canAssign(status) ? 'assign' : null;
        return canAssign(status) ? 'assign' : canTransfer(status) ? 'transfer' : null;
    };
    const openForm = formFor(formMode);

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-4 bg-white p-4 md:p-6 rounded-3xl border border-slate-100 shadow-sm">
                <button
                    type="button"
                    onClick={goBack}
                    className="p-3 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-2xl transition-all border border-slate-200"
                >
                    <MdArrowBack size={20} />
                </button>
                {/* Serial number and product are shown once, in the details card or form below. */}
                <h1 className="min-w-0 flex-1 text-xl font-black text-slate-900">Serial No Transfer</h1>
                {data && !openForm && canModify && (
                    <div className="flex w-full sm:w-auto flex-wrap gap-3">
                        <button
                            type="button"
                            onClick={() => setFormMode('past')}
                            className="flex flex-1 sm:flex-none items-center justify-center gap-2 px-5 py-3 rounded-2xl border border-slate-200 bg-white text-slate-600 font-black uppercase text-xs tracking-widest hover:bg-slate-50 transition-all"
                        >
                            <MdHistory size={18} /> Add Past Entry
                        </button>
                        {canAssign(status) && (
                            <button
                                type="button"
                                onClick={() => setFormMode('assign')}
                                className="flex flex-1 sm:flex-none items-center justify-center gap-2 px-5 py-3 rounded-2xl border border-primary-200 bg-primary-50 text-primary-700 font-black uppercase text-xs tracking-widest hover:bg-primary-100 transition-all"
                            >
                                <MdPersonAdd size={18} /> Assign Customer
                            </button>
                        )}
                        {canTransfer(status) && (
                            <button
                                type="button"
                                onClick={() => setFormMode('transfer')}
                                className="flex flex-1 sm:flex-none items-center justify-center gap-2 bg-primary-600 hover:bg-primary-700 text-white px-6 py-3 rounded-2xl font-black transition-all shadow-xl shadow-primary-600/20 uppercase text-xs tracking-widest active:scale-95"
                            >
                                <MdSwapHoriz size={18} /> Transfer Serial No
                            </button>
                        )}
                    </div>
                )}
            </div>

            {loading ? <Spinner /> : error ? (
                <p className="rounded-3xl bg-white p-8 text-center text-sm font-medium text-rose-500">{error}</p>
            ) : (
                <>
                    <div className="rounded-3xl border border-slate-100 bg-white shadow-sm">
                        {openForm ? (
                            <TransferForm
                                key={openForm}
                                mode={openForm}
                                data={data}
                                currentSince={current?.transferDate}
                                onCancel={() => (transfer ? goBack() : setFormMode(null))}
                                onSaved={handleSaved}
                            />
                        ) : (
                            <div className="grid grid-cols-1 gap-3 p-4 md:p-6 md:grid-cols-2">
                                <InfoRow label="Serial Number">{data.asset.serialNumber}</InfoRow>
                                <InfoRow label="Product">{data.asset.productCode}{data.asset.productName ? ` · ${data.asset.productName}` : ''}</InfoRow>
                                <InfoRow label="Invoice Date">{formatDDMMYYYY(data.asset.invoiceDate)}</InfoRow>
                                <WarrantyEndRow
                                    assetId={assetId}
                                    value={data.asset.warrantyEnd}
                                    canEdit={canModify}
                                    onSaved={(updated) => setResult({ id: assetId, data: updated, error: '' })}
                                />
                                <InfoRow label="Branch">{data.asset.branchName || '-'}</InfoRow>
                                <AssetNoRow
                                    assetId={assetId}
                                    value={data.asset.assetNo || ''}
                                    canEdit={canModify}
                                    onSaved={(updated) => setResult({ id: assetId, data: updated, error: '' })}
                                />
                                {returnedBy ? (
                                    <InfoRow label="Current User">
                                        None (returned)
                                        <span className="block text-xs font-medium text-slate-500">
                                            Returned by {returnedBy.companyName || returnedBy.customerName || '-'}
                                            {returnedBy.transferDate ? ` on ${formatDate(returnedBy.transferDate)}` : ''}
                                        </span>
                                    </InfoRow>
                                ) : (
                                    <InfoRow label="Current User">
                                        {data.asset.currentUser?.title || current?.companyName || data.asset.customerName || '-'}
                                        <span className="block text-xs font-medium text-slate-500">
                                            {[data.asset.currentUser ? data.asset.currentUser.subtitle : (current?.customerCode || data.asset.customerCode), current?.customerMobile, current?.customerCity, current && `Since ${formatDate(current.transferDate)}`].filter(Boolean).join(' · ')}
                                        </span>
                                    </InfoRow>
                                )}
                                <SerialAttributes
                                    assetId={assetId}
                                    serialNumber={data.asset.serialNumber}
                                    values={data.asset.attributes || []}
                                    canEdit={canModify}
                                    onSaved={(updated) => setResult({ id: assetId, data: updated, error: '' })}
                                />
                                {!canTakeCustomer(status) && (
                                    <p className="md:col-span-2 rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
                                        This serial number is scrapped. Its customer history is kept, but it cannot be assigned or transferred to a customer.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>

                    <CollapsibleSection icon={<MdHistory size={16} />} title={`Serial Number Sale History (${history.length})`}>
                        <div className="p-3 md:hidden">
                            <MobileCardList>
                                {history.map((entry) => (
                                    <MobileCard key={entry._id || `pending-${entry.entryType}`} tone={entry.isActive ? 'active' : 'default'}>
                                        <MobileCardHead
                                            title={entry.companyName || entry.customerName || '-'}
                                            subtitle={[entry.customerCode, entry.customerMobile, [entry.customerCity, entry.customerState].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                                            aside={<TypeBadge type={entry.entryType} />}
                                        />
                                        <MobileFields>
                                            <MobileField label="Date">{formatDate(entry.transferDate)}</MobileField>
                                            <MobileField label="Status"><FlagBadge active={entry.isActive} /></MobileField>
                                            <MobileField label="Product" wide>{[entry.productCode, entry.productName].filter(Boolean).join(' · ') || '-'}</MobileField>
                                            <MobileField label="Invoice" wide><InvoiceCell entry={entry} /></MobileField>
                                            <MobileField label="Remarks" wide>{entry.remarks || '-'}</MobileField>
                                            <MobileField label="Recorded By" wide>{entry.pending ? 'Invoice Bulk Upload' : (entry.createdByName || '-')}</MobileField>
                                        </MobileFields>
                                    </MobileCard>
                                ))}
                                {!history.length && <MobileEmpty>No customer history recorded for this serial number.</MobileEmpty>}
                            </MobileCardList>
                        </div>
                        <div className="serial-desktop-table overflow-x-auto p-4">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {['Product', 'Date', 'Customer', 'Status', 'Entry', 'Invoice', 'Remarks', 'Recorded By'].map((text) => (
                                            <th key={text} className={thClass}>{text}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {history.map((entry) => (
                                        <tr key={entry._id || `pending-${entry.entryType}`} className={`border-b last:border-0 border-slate-50 text-sm ${entry.isActive ? 'bg-emerald-50/40' : ''}`}>
                                            <td className="p-4 text-slate-600">
                                                <span className="font-bold text-slate-700">{entry.productCode}</span>
                                                {entry.productName && <span className="block text-xs text-slate-500">{entry.productName}</span>}
                                            </td>
                                            <td className="p-4 text-slate-600 whitespace-nowrap">{formatDate(entry.transferDate)}</td>
                                            <td className="p-4"><CustomerCell entry={entry} /></td>
                                            <td className="p-4"><FlagBadge active={entry.isActive} /></td>
                                            <td className="p-4"><TypeBadge type={entry.entryType} /></td>
                                            <td className="p-4 text-slate-500"><InvoiceCell entry={entry} /></td>
                                            <td className="p-4 text-slate-500">{entry.remarks || '-'}</td>
                                            <td className="p-4 text-slate-500 whitespace-nowrap">{entry.pending ? 'Invoice Bulk Upload' : (entry.createdByName || '-')}</td>
                                        </tr>
                                    ))}
                                    {!history.length && (
                                        <tr><td colSpan={8} className="p-8 text-center text-slate-400 text-sm font-medium">No customer history recorded for this serial number.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </CollapsibleSection>

                    {history.length > 0 && (
                        <CollapsibleSection icon={<MdFileDownload size={16} />} title={`Customer Activity Log Download — ${data.asset.serialNumber}`}>
                            {/* Remounted after a transfer so the Active/Inactive lists reload. */}
                            <ActivityTab key={`${assetId}-${refreshCount}`} assetId={assetId} />
                        </CollapsibleSection>
                    )}

                    <AssetActivityLog
                        variant="customer"
                        title="Customer Activity Log"
                        activity={activity.rows}
                        loading={activity.key !== activityKey}
                        open={activityOpen}
                        onToggle={() => setActivityOpen(!activityOpen)}
                    />

                    <SerialTickets assetId={assetId} />
                </>
            )}
        </div>
    );
};

const newRequestId = () => (globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// mode "transfer": the new current customer, sold to them. mode "assign": the new current customer,
// recorded as Assigned with the status left as it is. mode "past": an earlier customer, saved as
// inactive history and dated on or before the current customer's date.
const toDateInput = (value) => {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const TransferForm = ({ mode = 'transfer', data, currentSince, onCancel, onSaved }) => {
    const past = mode === 'past';
    const assign = mode === 'assign';
    const { can } = useAuth();
    const canAddCustomer = can('master_customers', 'create');
    const latestPastDate = currentSince ? toDateInput(currentSince) : todayInput();
    const [customerMode, setCustomerMode] = useState('existing');
    const [query, setQuery] = useState('');
    const debouncedQuery = useDebounced(query.trim());
    const [matches, setMatches] = useState({ key: null, rows: [] });
    // The picker as a dropdown (client, 2026-12-26): opened without typing it lists every employee
    // and the first customers; typing searches as before.
    const [listOpen, setListOpen] = useState(false);
    const [everyone, setEveryone] = useState(null);
    const pickerRef = useRef(null);
    const [customer, setCustomer] = useState(null);
    const [addingCustomer, setAddingCustomer] = useState(false);
    const [transferDate, setTransferDate] = useState(past ? '' : todayInput());
    const [remarks, setRemarks] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [requestId] = useState(newRequestId);

    useEffect(() => {
        if (!listOpen) return undefined;
        const closeOutside = (event) => { if (pickerRef.current && !pickerRef.current.contains(event.target)) setListOpen(false); };
        document.addEventListener('mousedown', closeOutside);
        return () => document.removeEventListener('mousedown', closeOutside);
    }, [listOpen]);

    // Customer Master shows the working branch's customers only; employees come from every branch
    // (a Nashik employee given a laptop from Head Office), listed first, each as their customer.
    const loadsEveryone = listOpen && !debouncedQuery && !everyone;
    useEffect(() => {
        if (!debouncedQuery && !loadsEveryone) return undefined;
        let cancelled = false;
        const rowsOf = (result) => {
            if (result.status !== 'fulfilled') return [];
            const payload = result.value.data;
            return Array.isArray(payload) ? payload : payload?.data || [];
        };
        Promise.allSettled([
            serialTransferService.employeeCustomers(debouncedQuery ? { search: debouncedQuery } : { all: true }),
            customerService.getAll({ search: debouncedQuery || undefined, page: 1, limit: debouncedQuery ? 10 : 100, excludeDeletedEmployees: true }),
        ]).then(([employees, customers]) => {
            if (cancelled) return;
            const staff = rowsOf(employees);
            const listed = new Set(staff.map((row) => String(row._id)));
            const rows = [...staff, ...rowsOf(customers).filter((row) => !listed.has(String(row._id)))];
            if (debouncedQuery) { setMatches({ key: debouncedQuery, rows }); return; }
            const failed = [employees, customers].some((result) => result.status !== 'fulfilled');
            if (failed) toast.error('The whole list could not be loaded. Type a name to search instead.');
            setEveryone(rows);
        });
        return () => { cancelled = true; };
    }, [debouncedQuery, loadsEveryone]);

    const searching = debouncedQuery ? matches.key !== debouncedQuery : !everyone;
    const listed = debouncedQuery ? matches.rows : everyone || [];
    const currentId = data.asset.customerId;
    // The invoice the API carries over to the new customer: the current record's, else the serial's.
    const invoice = data.history.find((entry) => entry.isActive) || data.asset;
    // Transfer of a serial not sold yet sells it; Assign leaves its status as it is.
    const sold = isSold(data.asset.status);
    const pendingReturn = data.history.find((entry) => entry.pending && entry.entryType === 'Returned');

    const save = async (event) => {
        event.preventDefault();
        if (!customer) {
            toast.error('Select or add the new customer.');
            return;
        }
        setSaving(true);
        setSaveError('');
        try {
            const res = past
                ? await serialTransferService.addPastEntry(data.asset._id, { customerId: customer._id, entryDate: transferDate, remarks: remarks.trim(), requestId })
                : await serialTransferService.transfer(data.asset._id, { customerId: customer._id, transferDate, remarks: remarks.trim(), requestId, sale: !assign });
            toast.success(past
                ? `Past entry for ${customerTitle(customer)} added to ${data.asset.serialNumber}`
                : `${data.asset.serialNumber} ${assign ? 'assigned' : 'transferred'} to ${customerTitle(customer)}`);
            onSaved(res.data);
        } catch (err) {
            // Kept on the form so the reason stays visible.
            const message = err.response?.data?.message || (err.response ? 'Could not save the transfer.' : 'The server could not be reached. Check that the backend is running and try again.');
            setSaveError(message);
            toast.error(message);
        } finally {
            setSaving(false);
        }
    };

    // The same New Customer form as Customer Master, shown in place of the transfer form; the
    // transfer details entered so far are kept and the saved customer is selected.
    if (addingCustomer) {
        return (
            <div className="bg-slate-50 p-4 md:p-6 rounded-3xl">
                <Customers
                    isCreatePage
                    embedded
                    onCancel={() => { setAddingCustomer(false); setCustomerMode('existing'); }}
                    onSaved={(saved) => { setCustomer(saved); setAddingCustomer(false); setCustomerMode('existing'); }}
                />
            </div>
        );
    }

    const label = 'block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2';

    return (
        <>
            <form onSubmit={save} className="p-4 md:p-6 space-y-5">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <InfoRow label="Serial Number">{data.asset.serialNumber}</InfoRow>
                    <InfoRow label="Product">{data.asset.productCode}{data.asset.productName ? ` · ${data.asset.productName}` : ''}</InfoRow>
                    <InfoRow label={past ? (pendingReturn ? 'Returned By' : 'Current User') : 'Previous User'}>
                        {data.asset.customerName || '-'}{data.asset.customerCode ? ` (${data.asset.customerCode})` : ''}
                    </InfoRow>
                    {!past && (
                        <InfoRow label="Invoice">
                            {invoice.invoiceNumber || '-'}{invoice.invoiceDate ? ` · ${formatDate(invoice.invoiceDate)}` : ''}
                            <span className="block text-xs font-medium text-slate-500">Moves to the new customer</span>
                        </InfoRow>
                    )}
                </div>

                <div>
                    <span className={label}>{past ? 'Earlier Customer' : 'New Customer'} <span className="text-rose-500">*</span></span>
                    {customer ? (
                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 px-4 py-3">
                            <div className="flex items-center gap-3">
                                <MdCheckCircle className="text-emerald-500" size={20} />
                                <div>
                                    <p className="text-sm font-black text-slate-800">{customerTitle(customer)}{customer.employee && <EmployeeTag employee={customer.employee} />}</p>
                                    <p className="text-xs text-slate-500">
                                        {(customer.employee ? employeeDetails(customer.employee) : [customer.externalCode, customer.mobile, customer.billingAddress?.city]).filter(Boolean).join(' · ')}
                                    </p>
                                </div>
                            </div>
                            <button type="button" onClick={() => setCustomer(null)} className="text-xs font-black uppercase tracking-widest text-slate-400 hover:text-slate-700">Change</button>
                        </div>
                    ) : (
                        <>
                            {canAddCustomer && (
                                <div className="mb-3 flex w-full sm:inline-flex sm:w-auto rounded-2xl border border-slate-200 p-1">
                                    {[['existing', 'Select Existing Customer'], ['new', 'Add New Customer']].map(([value, text]) => (
                                        <button
                                            key={value}
                                            type="button"
                                            onClick={() => { setCustomerMode(value); if (value === 'new') setAddingCustomer(true); }}
                                            className={`flex-1 sm:flex-none px-3 sm:px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${customerMode === value ? 'bg-primary-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}
                                        >
                                            {text}
                                        </button>
                                    ))}
                                </div>
                            )}
                            {customerMode === 'existing' ? (
                                <div className="relative" ref={pickerRef} onKeyDown={(e) => { if (e.key === 'Escape') setListOpen(false); }}>
                                    <MdSearch className="absolute left-4 top-[1.4rem] -translate-y-1/2 text-slate-400" size={20} />
                                    <input
                                        autoFocus
                                        value={query}
                                        onClick={() => setListOpen(true)}
                                        onChange={(e) => { setQuery(e.target.value); setListOpen(true); }}
                                        placeholder="Select from the list, or search by name, code, mobile, email or GSTIN"
                                        aria-label="Select or search an employee or customer"
                                        className={`${inputClass} pl-11 pr-12`}
                                    />
                                    <button type="button" onClick={() => setListOpen((open) => !open)} aria-expanded={listOpen} aria-label={listOpen ? 'Close the list' : 'Open the list'} className="absolute right-3 top-[1.4rem] -translate-y-1/2 p-1.5 rounded-lg text-slate-500 hover:bg-slate-100">
                                        <MdExpandMore size={20} className={`transition-transform ${listOpen ? 'rotate-180' : ''}`} />
                                    </button>
                                    {listOpen && (
                                        <ul className="mt-2 max-h-64 overflow-auto rounded-2xl border border-slate-100 bg-white shadow-sm">
                                            {searching && <li className="px-4 py-3 text-sm text-slate-400">{debouncedQuery ? 'Searching…' : 'Loading…'}</li>}
                                            {!searching && listed.map((c) => {
                                                // A transfer cannot go to the current customer; a past entry may name them.
                                                const isCurrent = !past && currentId && String(c._id) === String(currentId);
                                                return (
                                                    <li key={c._id}>
                                                        <button
                                                            type="button"
                                                            disabled={isCurrent}
                                                            onClick={() => setCustomer(c)}
                                                            className="w-full px-4 py-3 text-left hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
                                                        >
                                                            <span className="block text-sm font-bold text-slate-800">
                                                                {c.employee ? c.employee.name : customerTitle(c)}{isCurrent ? ' (current customer)' : ''}
                                                                {c.employee && <EmployeeTag employee={c.employee} />}
                                                            </span>
                                                            <span className="block text-xs text-slate-500">
                                                                {(c.employee ? employeeDetails(c.employee) : [c.externalCode, contactPersonOf(c), c.mobile, c.gstin, c.billingAddress?.city]).filter(Boolean).join(' · ')}
                                                            </span>
                                                        </button>
                                                    </li>
                                                );
                                            })}
                                            {!searching && !listed.length && (
                                                <li className="px-4 py-3 text-sm text-slate-500">
                                                    No customer found.{' '}
                                                    {canAddCustomer && <button type="button" onClick={() => { setCustomerMode('new'); setAddingCustomer(true); }} className="font-black text-primary-600 hover:underline">Add a new customer</button>}
                                                </li>
                                            )}
                                        </ul>
                                    )}
                                </div>
                            ) : (
                                <button type="button" onClick={() => setAddingCustomer(true)} className="flex items-center gap-2 rounded-2xl border border-dashed border-slate-300 px-4 py-4 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                                    <MdPersonAdd size={20} className="text-slate-400" /> Open the New Customer form
                                </button>
                            )}
                        </>
                    )}
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div>
                        <label className={label} htmlFor="transferDate">{past ? 'Date With This Customer' : assign ? 'Assignment Date' : 'Transfer Date'} <span className="text-rose-500">*</span></label>
                        <DateInput id="transferDate" type="date" required max={past ? latestPastDate : todayInput()} value={transferDate} onChange={(e) => setTransferDate(e.target.value)} className={inputClass} />
                    </div>
                    <div className="md:col-span-2">
                        <label className={label} htmlFor="remarks">Remarks</label>
                        <input id="remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" className={inputClass} />
                    </div>
                </div>

                <p className="text-xs font-medium text-slate-500">
                    {past
                        ? (currentSince
                            ? `A past entry records an earlier customer as Inactive history, dated on or before ${formatDate(currentSince)} (when the current customer received it). The current customer stays Active.`
                            : 'A past entry records an earlier customer as Inactive history.')
                        : `${pendingReturn ? `The return by ${pendingReturn.companyName || pendingReturn.customerName || 'the previous customer'} is saved first. ` : ''}${assign ? `The serial stays ${statusText(data.asset.status)}: the customer is recorded as Assigned, not as a sale. ` : sold ? '' : `The serial becomes Sold to the new customer (recorded as Transferred). `}Saving keeps every earlier customer in the history as Inactive and makes the new customer the only Active one.`}
                </p>

                {saveError && (
                    <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{saveError}</p>
                )}

                <div className="flex justify-end gap-3">
                    <button type="button" onClick={onCancel} disabled={saving} className="flex-1 sm:flex-none px-5 py-3 rounded-2xl border border-slate-200 text-slate-600 font-black uppercase text-xs tracking-widest hover:bg-slate-50 transition-all disabled:opacity-60">
                        Cancel
                    </button>
                    <button type="submit" disabled={saving || !customer} className="flex-1 sm:flex-none px-6 py-3 rounded-2xl bg-primary-600 hover:bg-primary-700 text-white font-black uppercase text-xs tracking-widest transition-all disabled:opacity-60">
                        {saving ? 'Saving…' : past ? 'Save Past Entry' : assign ? 'Save Assignment' : 'Save Transfer'}
                    </button>
                </div>
            </form>

        </>
    );
};

// ---- Branch Transfer: moving serial numbers to another branch ----

const MAX_SERIALS_PER_BRANCH_TRANSFER = 200;
const sameId = (a, b) => String(a || '') === String(b || '');
const branchNameOf = (branches, id) => branches.find((branch) => sameId(branch._id, id))?.name || '';

// Branches for the form and filters; `canMoveFrom` marks those serials may be moved out of.
const useTransferBranches = () => {
    const [state, setState] = useState({ branches: [], activeBranchId: null, loaded: false });
    useEffect(() => {
        let cancelled = false;
        serialTransferService.getTransferBranches()
            .then((res) => { if (!cancelled) setState({ branches: res.data?.branches || [], activeBranchId: res.data?.activeBranchId || null, loaded: true }); })
            .catch((err) => {
                if (cancelled) return;
                toast.error(err.response?.data?.message || 'Failed to load branches');
                setState((prev) => ({ ...prev, loaded: true }));
            });
        return () => { cancelled = true; };
    }, []);
    return state;
};

const BranchRoute = ({ from, to }) => (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-bold text-slate-700">
        {from || '-'} <MdArrowForward className="text-primary-500" size={14} /> {to || '-'}
    </span>
);

const SerialSummary = ({ serial }) => (
    <>
        <span className="font-bold text-slate-700">{serial.productCode}</span>
        {serial.productName && <span className="block text-xs text-slate-500">{serial.productName}</span>}
    </>
);

const BranchTransferList = ({ params, enabled, hasFilters, onPageChange, onOpen }) => {
    const { rows, pagination, loading } = useList(serialTransferService.listBranchTransfers, params, enabled);

    if (loading) return <Spinner />;
    const emptyText = !enabled ? 'Correct the date range to see results.'
        : hasFilters ? 'No branch transfers match.'
            : 'No serial numbers have been moved to another branch yet.';
    return (
        <>
            <TotalCountBar pagination={pagination} shown={rows.length} noun="branch transfers" filtered={hasFilters} />
            <MobileCardList>
                {rows.map((row) => (
                    <MobileCard key={row._id} onClick={() => onOpen(row)}>
                        <MobileCardHead
                            title={<span className="inline-flex items-center gap-1 text-primary-600">{row.transferNo} <MdVisibility size={14} /></span>}
                            subtitle={formatDate(row.transferDate)}
                            aside={<StatusBadge status={row.status} />}
                        />
                        <MobileFields>
                            <MobileField label="Serial No">{row.serialNumber}</MobileField>
                            <MobileField label="Product"><SerialSummary serial={row} /></MobileField>
                            <MobileField label="From / To Branch" wide>
                                <BranchRoute from={row.fromBranchName} to={row.toBranchName} />
                                {row.currentBranchId && !sameId(row.currentBranchId, row.toBranchId) && (
                                    <span className="block text-[10px] font-black uppercase tracking-widest text-amber-600">Moved again, now in {row.currentBranchName}</span>
                                )}
                            </MobileField>
                            {(row.reference || row.remarks) && (
                                <MobileField label="Reference / Remarks" wide>
                                    {row.reference && <span className="block font-bold text-slate-700">{row.reference}</span>}
                                    {row.remarks}
                                </MobileField>
                            )}
                            <MobileField label="Transferred By" wide>{row.createdByName || '-'}</MobileField>
                        </MobileFields>
                    </MobileCard>
                ))}
                {!rows.length && <MobileEmpty>{emptyText}</MobileEmpty>}
            </MobileCardList>
            <div className="serial-desktop-table sticky-head-table overflow-x-auto">
                <table className="w-full text-left border-collapse">
                    <thead>
                        <tr className="bg-slate-50">
                            {['Transfer', 'Serial No', 'Product', 'From / To Branch', 'Status', 'Reference / Remarks', 'Transferred By'].map((label) => (
                                <th key={label} className={thClass}>{label}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row._id} onClick={() => onOpen(row)} className="cursor-pointer border-b last:border-0 border-slate-50 hover:bg-slate-50/50 transition-colors text-sm">
                                <td className="p-4 whitespace-nowrap">
                                    <button
                                        type="button"
                                        title="View transfer details"
                                        onClick={(e) => { e.stopPropagation(); onOpen(row); }}
                                        className="inline-flex items-center gap-1 font-bold text-primary-600 hover:underline"
                                    >
                                        {row.transferNo} <MdVisibility size={14} />
                                    </button>
                                    <span className="block text-xs text-slate-500">{formatDate(row.transferDate)}</span>
                                </td>
                                <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{row.serialNumber}</td>
                                <td className="p-4 text-slate-600 min-w-[12rem]"><SerialSummary serial={row} /></td>
                                <td className="p-4">
                                    <BranchRoute from={row.fromBranchName} to={row.toBranchName} />
                                    {row.currentBranchId && !sameId(row.currentBranchId, row.toBranchId) && (
                                        <span className="block text-[10px] font-black uppercase tracking-widest text-amber-600 whitespace-nowrap">Moved again, now in {row.currentBranchName}</span>
                                    )}
                                </td>
                                <td className="p-4"><StatusBadge status={row.status} /></td>
                                <td className="p-4 text-slate-500 min-w-[10rem]">
                                    {row.reference && <span className="block font-bold text-slate-700">{row.reference}</span>}
                                    {row.remarks || (!row.reference ? '-' : '')}
                                </td>
                                <td className="p-4 text-slate-500 whitespace-nowrap">{row.createdByName || '-'}</td>
                            </tr>
                        ))}
                        {!rows.length && (
                            <tr>
                                <td colSpan={7} className="p-8 text-center text-slate-400 text-sm font-medium">{emptyText}</td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
            <PaginationControls pagination={pagination} onPageChange={onPageChange} />
        </>
    );
};

// Branch Transfer tab: every serial moved to another branch, with search, branch, status and date
// filters; Create Branch Transfer opens the form and a row opens the serial's branch history.
const BranchTransferTab = () => {
    const { canModify } = usePermission('master_serial_transfer');
    const { branches, activeBranchId, loaded } = useTransferBranches();
    const [search, setSearch] = useStoredState('branch.search', '');
    const [fromBranchId, setFromBranchId] = useStoredState('branch.from', '');
    const [toBranchId, setToBranchId] = useStoredState('branch.to', '');
    const [status, setStatus] = useStoredState('branch.status', '');
    const [page, setPage] = useStoredState('branch.page', 1);
    const range = useDateRange('branch');
    const [filtersOpen, toggleFilters] = useFiltersOpen();
    const debouncedSearch = useDebounced(search.trim());
    const [creating, setCreating] = useState(false);
    const [details, setDetails] = useState(null);
    // Bumped after a save so the list remounts and reloads.
    const [savedCount, setSavedCount] = useState(0);

    const params = {
        page, limit: PAGE_SIZE, search: debouncedSearch || undefined, fromBranchId: fromBranchId || undefined,
        toBranchId: toBranchId || undefined, status: status || undefined, ...range.params,
    };
    const hasFilters = Boolean(debouncedSearch || fromBranchId || toBranchId || status || range.fromDate || range.toDate);
    const branchSelect = (value, setValue, allLabel, ariaLabel) => (
        <select value={value} onChange={(e) => { setValue(e.target.value); setPage(1); }} aria-label={ariaLabel} className={selectClass}>
            <option value="">{allLabel}</option>
            {branches.map((branch) => <option key={branch._id} value={branch._id}>{branch.name}</option>)}
        </select>
    );

    return (
        <>
            {creating && (
                <BranchTransferForm
                    branches={branches}
                    activeBranchId={activeBranchId}
                    onClose={() => setCreating(false)}
                    onSaved={() => { setCreating(false); setPage(1); setSavedCount((count) => count + 1); }}
                />
            )}
            {details && <BranchTransferDetails transfer={details} onClose={() => setDetails(null)} />}
            <div className="p-4 border-b border-slate-100 bg-slate-50 space-y-3">
                <div className="serial-filter-bar flex flex-wrap items-center gap-3">
                    <div className="serial-filter-wide relative w-full max-w-md">
                        <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                            placeholder="Search serial no, product, transfer no or reference"
                            className={`${inputClass} pl-11`}
                        />
                    </div>
                    <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={[fromBranchId, toBranchId, status].filter(Boolean).length + datesInUse(range)} />
                    {canModify && (
                        <button
                            type="button"
                            onClick={() => setCreating(true)}
                            disabled={!loaded || branches.length < 2}
                            title={loaded && branches.length < 2 ? 'At least two branches are needed for a branch transfer' : undefined}
                            className="serial-filter-wide ml-auto flex items-center justify-center gap-2 bg-primary-600 hover:bg-primary-700 text-white px-5 py-3 rounded-2xl font-black transition-all shadow-xl shadow-primary-600/20 uppercase text-xs tracking-widest active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <MdAdd size={18} /> Create Branch Transfer
                        </button>
                    )}
                </div>
                {filtersOpen && (
                    <div className="serial-filter-bar flex flex-wrap items-end gap-3">
                        {branchSelect(fromBranchId, setFromBranchId, 'All source branches', 'Filter by source branch')}
                        {branchSelect(toBranchId, setToBranchId, 'All destination branches', 'Filter by destination branch')}
                        <StatusFilter value={status} onChange={(value) => { setStatus(value); setPage(1); }} />
                        <DateRangeFilter range={range} field="Transfer Date" onChange={() => setPage(1)} />
                    </div>
                )}
                {!filtersOpen && range.invalid && <p className="text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>}
            </div>
            <div className="p-3 md:p-6">
                <BranchTransferList
                    key={savedCount}
                    params={params}
                    enabled={!range.invalid}
                    hasFilters={hasFilters}
                    onPageChange={setPage}
                    onOpen={setDetails}
                />
            </div>
        </>
    );
};

// Create Branch Transfer: source and destination branch, the serials of the source branch to
// move, an optional reference and remarks, then a confirmation step before anything is saved.
const BranchTransferForm = ({ branches, activeBranchId, onClose, onSaved }) => {
    const sources = branches.filter((branch) => branch.canMoveFrom);
    const [fromBranchId, setFromBranchId] = useState(() => (sources.some((branch) => sameId(branch._id, activeBranchId)) ? String(activeBranchId) : ''));
    const [toBranchId, setToBranchId] = useState('');
    const [query, setQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const debouncedQuery = useDebounced(query.trim());
    const [results, setResults] = useState({ key: null, rows: [], total: 0 });
    const [selected, setSelected] = useState([]);
    const [reference, setReference] = useState('');
    const [remarks, setRemarks] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [requestId] = useState(newRequestId);

    const searchKey = JSON.stringify({ fromBranchId, search: debouncedQuery, status: statusFilter });
    useEffect(() => {
        if (!fromBranchId) return undefined;
        let cancelled = false;
        serialTransferService.searchBranchSerials({ fromBranchId, search: debouncedQuery || undefined, status: statusFilter || undefined, limit: 20 })
            .then((res) => { if (!cancelled) setResults({ key: searchKey, rows: res.data?.data || [], total: res.data?.total || 0 }); })
            .catch((err) => {
                if (cancelled) return;
                toast.error(err.response?.data?.message || 'Failed to load serial numbers');
                setResults({ key: searchKey, rows: [], total: 0 });
            });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchKey]);
    const searching = Boolean(fromBranchId) && results.key !== searchKey;

    const fromName = branchNameOf(branches, fromBranchId);
    const toName = branchNameOf(branches, toBranchId);
    const sameBranch = Boolean(fromBranchId) && sameId(fromBranchId, toBranchId);
    const selectedIds = new Set(selected.map((serial) => serial._id));
    const tooMany = selected.length > MAX_SERIALS_PER_BRANCH_TRANSFER;
    const canReview = Boolean(fromBranchId && toBranchId) && !sameBranch && selected.length > 0 && !tooMany;
    const notSelected = results.rows.filter((row) => !selectedIds.has(row._id));

    // The selected serials belong to the source branch, so a new source starts a new selection.
    const changeSource = (value) => {
        setFromBranchId(value);
        setSelected([]);
        setSaveError('');
        if (sameId(value, toBranchId)) setToBranchId('');
    };
    const add = (rows) => { setSelected((prev) => [...prev, ...rows.filter((row) => !prev.some((serial) => serial._id === row._id))]); setSaveError(''); };
    const remove = (id) => { setSelected((prev) => prev.filter((serial) => serial._id !== id)); setSaveError(''); };

    const save = async () => {
        setSaving(true);
        setSaveError('');
        try {
            const res = await serialTransferService.createBranchTransfer({
                fromBranchId, toBranchId, assetIds: selected.map((serial) => serial._id),
                reference: reference.trim(), remarks: remarks.trim(), requestId,
            });
            const count = res.data?.serials?.length || selected.length;
            toast.success(`${res.data?.transferNo || 'Branch transfer'}: ${count} serial number${count === 1 ? '' : 's'} moved from ${fromName} to ${toName}`);
            onSaved(res.data);
        } catch (err) {
            const message = err.response?.data?.message || (err.response ? 'Could not save the branch transfer.' : 'The server could not be reached. Check that the backend is running and try again.');
            setSaveError(message);
            toast.error(message);
        } finally {
            setSaving(false);
        }
    };

    const label = 'block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2';
    const buttonBase = 'flex-1 md:flex-none w-full md:w-auto px-6 py-3.5 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all disabled:opacity-60';
    const footer = confirming ? (
        <>
            <button type="button" onClick={() => setConfirming(false)} disabled={saving} className={`${buttonBase} bg-slate-100 hover:bg-slate-200 text-slate-600`}>Back</button>
            <button type="button" onClick={save} disabled={saving} className={`${buttonBase} bg-primary-600 hover:bg-primary-700 text-white shadow-lg`}>
                {saving ? 'Transferring…' : 'Confirm Transfer'}
            </button>
        </>
    ) : (
        <>
            <button type="button" onClick={onClose} className={`${buttonBase} bg-slate-100 hover:bg-slate-200 text-slate-600`}>Cancel</button>
            <button type="button" onClick={() => setConfirming(true)} disabled={!canReview} className={`${buttonBase} bg-primary-600 hover:bg-primary-700 text-white shadow-lg`}>
                Review Transfer ({selected.length})
            </button>
        </>
    );

    const selectedTable = (removable) => (
        <>
            <MobileCardList>
                {selected.map((serial) => (
                    <MobileCard key={serial._id}>
                        <MobileCardHead
                            title={serial.serialNumber}
                            subtitle={[serial.productCode, serial.productName].filter(Boolean).join(' · ')}
                            aside={(
                                <>
                                    <StatusBadge status={serial.status} />
                                    {removable && (
                                        <button type="button" onClick={() => remove(serial._id)} aria-label={`Remove ${serial.serialNumber}`} className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all">
                                            <MdClose size={16} />
                                        </button>
                                    )}
                                </>
                            )}
                        />
                        <MobileFields>
                            <MobileField label="Current Branch" wide>{serial.branchName}</MobileField>
                        </MobileFields>
                    </MobileCard>
                ))}
            </MobileCardList>
            <div className="serial-desktop-table overflow-x-auto rounded-2xl border border-slate-100">
                <table className="w-full text-left border-collapse">
                    <thead>
                        <tr className="bg-slate-50">
                            {['Serial No', 'Product', 'Current Branch', 'Status'].map((text) => <th key={text} className={thClass}>{text}</th>)}
                            {removable && <th className={thClass}><span className="sr-only">Remove</span></th>}
                        </tr>
                    </thead>
                    <tbody>
                        {selected.map((serial) => (
                            <tr key={serial._id} className="border-b last:border-0 border-slate-50 text-sm">
                                <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{serial.serialNumber}</td>
                                <td className="p-4 text-slate-600"><SerialSummary serial={serial} /></td>
                                <td className="p-4 font-bold text-slate-700 whitespace-nowrap">{serial.branchName}</td>
                                <td className="p-4"><StatusBadge status={serial.status} /></td>
                                {removable && (
                                    <td className="p-4 text-right">
                                        <button type="button" onClick={() => remove(serial._id)} aria-label={`Remove ${serial.serialNumber}`} className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all">
                                            <MdClose size={16} />
                                        </button>
                                    </td>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </>
    );

    return (
        <Modal isOpen onClose={saving ? () => { } : onClose} title={confirming ? 'Confirm Branch Transfer' : 'Create Branch Transfer'} maxWidth="max-w-5xl" footer={footer}>
            {confirming ? (
                <div className="space-y-5">
                    <div className="rounded-2xl border border-primary-100 bg-primary-50/50 px-5 py-4">
                        <p className="text-sm font-black text-slate-800">
                            Move {selected.length} serial number{selected.length === 1 ? '' : 's'} from {fromName} to {toName}?
                        </p>
                        <p className="mt-1 text-xs font-medium text-slate-500">
                            {toName} becomes their current branch: Invoice Bulk Upload and the Serial No List show them there from now on. Their status, customer and invoice details stay as they are, and the move is kept in the branch transfer history.
                        </p>
                    </div>
                    {selectedTable(false)}
                    {(reference.trim() || remarks.trim()) && (
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-sm">
                            <div><span className={label}>Reference</span><p className="font-bold text-slate-700">{reference.trim() || '-'}</p></div>
                            <div><span className={label}>Remarks</span><p className="font-bold text-slate-700">{remarks.trim() || '-'}</p></div>
                        </div>
                    )}
                    {saveError && <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{saveError}</p>}
                </div>
            ) : (
                <div className="space-y-5">
                    <div className="grid grid-cols-1 items-end gap-4 md:grid-cols-[1fr_auto_1fr]">
                        <div>
                            <label className={label} htmlFor="branchTransferFrom">Source Branch <span className="text-rose-500">*</span></label>
                            <select id="branchTransferFrom" value={fromBranchId} onChange={(e) => changeSource(e.target.value)} className={inputClass}>
                                <option value="">Select source branch</option>
                                {sources.map((branch) => <option key={branch._id} value={branch._id}>{branch.name}</option>)}
                            </select>
                        </div>
                        <MdArrowForward className="hidden md:block mb-3.5 text-primary-500" size={22} />
                        <div>
                            <label className={label} htmlFor="branchTransferTo">Destination Branch <span className="text-rose-500">*</span></label>
                            <select id="branchTransferTo" value={toBranchId} onChange={(e) => { setToBranchId(e.target.value); setSaveError(''); }} className={inputClass}>
                                <option value="">Select destination branch</option>
                                {branches.map((branch) => (
                                    <option key={branch._id} value={branch._id} disabled={!branch.active || sameId(branch._id, fromBranchId)}>
                                        {branch.name}{!branch.active ? ' (inactive)' : sameId(branch._id, fromBranchId) ? ' (source branch)' : ''}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>
                    {sameBranch && <p className="text-xs font-semibold text-rose-600">Source and destination branches must be different.</p>}

                    <div>
                        <span className={label}>Serial Numbers to Transfer <span className="text-rose-500">*</span></span>
                        {!fromBranchId ? (
                            <p className="flex items-center gap-2 rounded-2xl border border-dashed border-slate-300 px-4 py-4 text-sm font-semibold text-slate-500">
                                <MdStore size={20} className="text-slate-400" /> Select the source branch to find its serial numbers.
                            </p>
                        ) : (
                            <>
                                <div className="flex flex-wrap gap-3">
                                    <div className="relative min-w-[14rem] flex-1">
                                        <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                                        <input
                                            autoFocus
                                            value={query}
                                            onChange={(e) => setQuery(e.target.value)}
                                            placeholder={`Search ${fromName} serials by serial no, product, invoice or customer`}
                                            className={`${inputClass} pl-11`}
                                        />
                                    </div>
                                    <StatusFilter value={statusFilter} onChange={setStatusFilter} />
                                </div>
                                <div className="mt-2 rounded-2xl border border-slate-100 bg-white">
                                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2 text-xs font-semibold text-slate-500">
                                        <span>
                                            {searching ? 'Searching…'
                                                : results.total > results.rows.length ? `Showing ${results.rows.length} of ${results.total} serial numbers in ${fromName}. Search to narrow down.`
                                                    : `${results.total} serial number${results.total === 1 ? '' : 's'} in ${fromName}${debouncedQuery || statusFilter ? ' match' : ''}`}
                                        </span>
                                        {!searching && notSelected.length > 1 && (
                                            <button type="button" onClick={() => add(notSelected)} className="font-black uppercase tracking-widest text-[10px] text-primary-600 hover:underline">
                                                Add all shown ({notSelected.length})
                                            </button>
                                        )}
                                    </div>
                                    <ul className="max-h-64 overflow-auto divide-y divide-slate-50">
                                        {!searching && results.rows.map((row) => {
                                            const added = selectedIds.has(row._id);
                                            return (
                                                <li key={row._id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                                                    <div className="min-w-0">
                                                        <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-800">{row.serialNumber} <StatusBadge status={row.status} /></p>
                                                        <p className="truncate text-xs text-slate-500">
                                                            {[row.productCode, row.productName, row.customerName, row.invoiceNumber].filter(Boolean).join(' · ')}
                                                        </p>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        disabled={added}
                                                        onClick={() => add([row])}
                                                        className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 text-[10px] font-black uppercase tracking-widest text-primary-600 hover:bg-primary-50 disabled:text-emerald-600 disabled:border-emerald-200 disabled:bg-emerald-50 disabled:cursor-default"
                                                    >
                                                        {added ? <><MdCheckCircle size={14} /> Added</> : <><MdAdd size={14} /> Add</>}
                                                    </button>
                                                </li>
                                            );
                                        })}
                                        {!searching && !results.rows.length && (
                                            <li className="px-4 py-3 text-sm text-slate-500">No serial numbers found in {fromName}.</li>
                                        )}
                                    </ul>
                                </div>
                            </>
                        )}
                    </div>

                    {selected.length > 0 && (
                        <div>
                            <span className={label}>Selected ({selected.length})</span>
                            {selectedTable(true)}
                            {tooMany && (
                                <p className="mt-2 text-xs font-semibold text-rose-600">
                                    A branch transfer can move up to {MAX_SERIALS_PER_BRANCH_TRANSFER} serial numbers at a time. Remove {selected.length - MAX_SERIALS_PER_BRANCH_TRANSFER} to continue.
                                </p>
                            )}
                        </div>
                    )}

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                        <div>
                            <label className={label} htmlFor="branchTransferReference">Transfer Reference</label>
                            <input id="branchTransferReference" value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} placeholder="Optional, e.g. delivery challan no." className={inputClass} />
                        </div>
                        <div className="md:col-span-2">
                            <label className={label} htmlFor="branchTransferRemarks">Remarks</label>
                            <input id="branchTransferRemarks" value={remarks} maxLength={500} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" className={inputClass} />
                        </div>
                    </div>
                    {saveError && <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{saveError}</p>}
                </div>
            )}
        </Modal>
    );
};

// Details of one branch transfer row: the serial as it is now and its complete branch history.
const BranchTransferDetails = ({ transfer, onClose }) => {
    const [result, setResult] = useState({ id: null, data: null, error: '' });
    useEffect(() => {
        let cancelled = false;
        serialTransferService.getSerialBranchHistory(transfer.assetId)
            .then((res) => { if (!cancelled) setResult({ id: transfer.assetId, data: res.data, error: '' }); })
            .catch((err) => { if (!cancelled) setResult({ id: transfer.assetId, data: null, error: err.response?.data?.message || 'Failed to load the branch history' }); });
        return () => { cancelled = true; };
    }, [transfer.assetId]);

    const { data, error } = result;
    const label = 'block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1';

    return (
        <Modal
            isOpen
            onClose={onClose}
            title={`Branch Transfer ${transfer.transferNo}`}
            maxWidth="max-w-5xl"
            footer={<button type="button" onClick={onClose} className="w-full md:w-auto px-6 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all">Close</button>}
        >
            <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 rounded-2xl border border-slate-100 bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div><span className={label}>Transfer No / Date</span><p className="text-sm font-bold text-slate-800">{transfer.transferNo}</p><p className="text-xs text-slate-500">{formatDateTime(transfer.transferDate)}</p></div>
                    <div><span className={label}>Branches</span><BranchRoute from={transfer.fromBranchName} to={transfer.toBranchName} /></div>
                    <div><span className={label}>Status When Moved</span><StatusBadge status={transfer.statusAtTransfer} /></div>
                    <div><span className={label}>Transferred By</span><p className="text-sm font-bold text-slate-800">{transfer.createdByName || '-'}</p></div>
                    <div className="sm:col-span-2"><span className={label}>Reference</span><p className="text-sm font-bold text-slate-800">{transfer.reference || '-'}</p></div>
                    <div className="sm:col-span-2"><span className={label}>Remarks</span><p className="text-sm font-medium text-slate-700">{transfer.remarks || '-'}</p></div>
                </div>

                {result.id !== transfer.assetId ? <Spinner /> : error ? (
                    <p className="rounded-2xl bg-rose-50 p-4 text-center text-sm font-medium text-rose-600">{error}</p>
                ) : (
                    <>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                            <div><span className={label}>Serial Number</span><p className="text-sm font-bold text-slate-800">{data.asset.serialNumber}</p></div>
                            <div><span className={label}>Product</span><p className="text-sm text-slate-600"><SerialSummary serial={data.asset} /></p></div>
                            <div><span className={label}>Current Branch</span><p className="text-sm font-bold text-slate-800">{data.asset.branchName || '-'}</p></div>
                            <div><span className={label}>Current Status</span><StatusBadge status={data.asset.status} /></div>
                        </div>
                        <div className="rounded-2xl border border-slate-100">
                            <h4 className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-xs font-black uppercase tracking-widest text-slate-500">
                                <MdHistory size={16} /> Complete Branch History ({data.transfers.length})
                            </h4>
                            <div className="p-3 md:hidden">
                                <MobileCardList>
                                    {data.transfers.map((entry) => (
                                        <MobileCard key={entry._id} tone={sameId(entry._id, transfer._id) ? 'selected' : 'default'}>
                                            <MobileCardHead
                                                title={entry.transferNo}
                                                subtitle={formatDateTime(entry.transferDate)}
                                                aside={<StatusBadge status={entry.status} />}
                                            />
                                            <MobileFields>
                                                <MobileField label="From / To Branch" wide><BranchRoute from={entry.fromBranchName} to={entry.toBranchName} /></MobileField>
                                                {(entry.reference || entry.remarks) && (
                                                    <MobileField label="Reference / Remarks" wide>
                                                        {entry.reference && <span className="block font-bold text-slate-700">{entry.reference}</span>}
                                                        {entry.remarks}
                                                    </MobileField>
                                                )}
                                                <MobileField label="Transferred By" wide>{entry.createdByName || '-'}</MobileField>
                                            </MobileFields>
                                        </MobileCard>
                                    ))}
                                </MobileCardList>
                            </div>
                            <div className="serial-desktop-table overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="bg-slate-50">
                                            {['Transfer No / Date', 'From / To Branch', 'Status When Moved', 'Reference / Remarks', 'Transferred By'].map((text) => <th key={text} className={thClass}>{text}</th>)}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.transfers.map((entry) => (
                                            <tr key={entry._id} className={`border-b last:border-0 border-slate-50 text-sm ${sameId(entry._id, transfer._id) ? 'bg-primary-50/50' : ''}`}>
                                                <td className="p-4 whitespace-nowrap">
                                                    <span className="font-bold text-slate-800">{entry.transferNo}</span>
                                                    <span className="block text-xs text-slate-500">{formatDateTime(entry.transferDate)}</span>
                                                </td>
                                                <td className="p-4"><BranchRoute from={entry.fromBranchName} to={entry.toBranchName} /></td>
                                                <td className="p-4"><StatusBadge status={entry.status} /></td>
                                                <td className="p-4 text-slate-500 min-w-[10rem]">
                                                    {entry.reference && <span className="block font-bold text-slate-700">{entry.reference}</span>}
                                                    {entry.remarks || (!entry.reference ? '-' : '')}
                                                </td>
                                                <td className="p-4 text-slate-500 whitespace-nowrap">{entry.createdByName || '-'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </Modal>
    );
};

// User Log (client, 2026-12-30): who did what to which serial number, and when it was saved.
const USER_LOG_ACTIONS = ['Transferred', 'Assigned', 'Returned', 'Past Entry', 'Branch Transfer', 'Asset No', 'Warranty End Date', 'Attributes'];
const UserLogTab = ({ onOpen }) => {
    const [search, setSearch] = useStoredState('userLog.search', '');
    const [action, setAction] = useStoredState('userLog.action', '');
    const [page, setPage] = useStoredState('userLog.page', 1);
    const [pageSize, setPageSize] = useStoredState('userLog.pageSize', LIST_PAGE_SIZE);
    const [downloading, setDownloading] = useState(false);
    const range = useDateRange('userLog');
    const [filtersOpen, toggleFilters] = useFiltersOpen();
    const debouncedSearch = useDebounced(search.trim());
    const viewBranches = useViewBranches();
    useFirstPageOnChange(viewBranches, setPage);

    const filters = { search: debouncedSearch || undefined, action: action || undefined, ...range.params, branchIds: viewBranches };
    const { rows, pagination, loading } = useList(serialTransferService.listUserLog, { ...filters, page, limit: pageSize }, !range.invalid);
    const filtered = Boolean(debouncedSearch || action || range.fromDate || range.toDate);
    const emptyText = range.invalid ? 'Correct the date range to see results.'
        : filtered ? 'No user activity matches.' : 'No user activity recorded yet.';

    const download = async () => {
        setDownloading(true);
        try {
            const res = await serialTransferService.exportUserLog(filters);
            const fileName = /filename="([^"]+)"/.exec(res.headers?.['content-disposition'] || '')?.[1] || 'Serial_No_Transfer_User_Log.xlsx';
            saveBlob(res.data, fileName);
            toast.success(`${fileName} downloaded`);
        } catch (err) {
            toast.error(await blobErrorMessage(err, 'Could not download the Excel file.'));
        } finally {
            setDownloading(false);
        }
    };

    return (
        <>
            <div className="serial-filter-bar p-4 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center gap-3">
                <div className="serial-filter-wide relative w-full max-w-md">
                    <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                        onPaste={pasteEmailList((value) => { setSearch(value); setPage(1); })}
                        title={EMAIL_SEARCH_HINT}
                        placeholder="Search serial no, user name, user ID or email IDs"
                        aria-label="Search the user log"
                        className={`${inputClass} pl-11`}
                    />
                </div>
                <FiltersButton open={filtersOpen} onToggle={toggleFilters} active={[viewBranches, action].filter(Boolean).length + datesInUse(range)} />
                <button
                    type="button"
                    onClick={download}
                    disabled={downloading || loading || range.invalid || !pagination.total}
                    className="inline-flex items-center gap-2 rounded-2xl bg-primary-600 px-5 py-3 text-xs font-black uppercase tracking-widest text-white hover:bg-primary-700 disabled:opacity-50"
                >
                    <MdFileDownload size={18} /> {downloading ? 'Downloading...' : 'Download Excel'}
                </button>
                {filtersOpen && (
                    <>
                        <ViewBranchFilter />
                        <select value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} aria-label="Filter by action" className={selectClass}>
                            <option value="">All actions</option>
                            {USER_LOG_ACTIONS.map((name) => <option key={name} value={name}>{name}</option>)}
                        </select>
                        <DateRangeFilter range={range} field="Action Date" onChange={() => setPage(1)} />
                    </>
                )}
                {!filtersOpen && range.invalid && <p className="w-full text-xs font-semibold text-rose-600">From Date cannot be later than To Date.</p>}
            </div>
            <div className="p-3 md:p-6">
                {loading ? <Spinner /> : (
                    <>
                        <TotalCountBar pagination={pagination} shown={rows.length} noun="log entries" filtered={filtered} />
                        <MobileCardList>
                            {rows.map((row) => (
                                <MobileCard key={row._id} onClick={() => onOpen(row.assetId)}>
                                    <MobileCardHead title={row.serialNumber} subtitle={formatDateTime(row.date)} />
                                    <MobileFields>
                                        <MobileField label="Action" wide>{row.action}</MobileField>
                                        <MobileField label="Updated By">{row.updatedBy || '-'}</MobileField>
                                        <MobileField label="User ID">{row.userId || '-'}</MobileField>
                                        <MobileField label="Email" wide>{row.email || '-'}</MobileField>
                                        <MobileField label="Branch" wide>{row.branch || '-'}</MobileField>
                                    </MobileFields>
                                </MobileCard>
                            ))}
                            {!rows.length && <MobileEmpty>{emptyText}</MobileEmpty>}
                        </MobileCardList>
                        <div className="serial-desktop-table sticky-head-table overflow-x-auto">
                            <table className="serial-list-compact w-full text-left border-collapse">
                                <thead>
                                    <tr className="bg-slate-50">
                                        {['Date', 'Updated By (Name)', 'Branch', 'Sr. No.', 'User ID', 'Email', 'Action'].map((label) => (
                                            <th key={label} className={thClass}>{label}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row) => (
                                        <tr key={row._id} onClick={() => onOpen(row.assetId)} className="cursor-pointer border-b last:border-0 border-slate-50 hover:bg-slate-50/50 transition-colors text-sm">
                                            <td className="p-4 text-slate-500 whitespace-nowrap">{formatDateTime(row.date)}</td>
                                            <td className="p-4 font-bold text-slate-700">{row.updatedBy || '-'}</td>
                                            <td className="p-4 text-slate-600">{row.branch || '-'}</td>
                                            <td className="p-4 font-bold text-slate-800 whitespace-nowrap">{row.serialNumber}</td>
                                            <td className="p-4 text-slate-600 whitespace-nowrap">{row.userId || '-'}</td>
                                            <td className="p-4 text-slate-600 break-all">{row.email || '-'}</td>
                                            <td className="p-4 text-slate-600 min-w-[14rem]">{row.action}</td>
                                        </tr>
                                    ))}
                                    {!rows.length && (
                                        <tr>
                                            <td colSpan={7} className="p-8 text-center text-slate-400 text-sm font-medium">{emptyText}</td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <PaginationControls pagination={pagination} onPageChange={setPage}
                            pageSizeOptions={PAGE_SIZE_OPTIONS} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} />
                    </>
                )}
            </div>
        </>
    );
};

const SerialNoTransfer = () => {
    // The branches shown, as in Invoice Bulk Upload: one or several of the user's branches.
    const { param: viewBranchParam, ...branchPicker } = useStoredViewBranches('snt:viewBranches');
    const [searchParams, setSearchParams] = useSearchParams();
    const tab = TABS.some((item) => item.key === searchParams.get('tab')) ? searchParams.get('tab') : 'serials';
    const navigate = useNavigate();
    const openSerial = (assetId) => navigate(`/serial-no-transfer/${assetId}`);

    return (
        <div className="space-y-6">
            <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">Serial No Transfer</h1>

            <div className="bg-white rounded-[2rem] shadow-sm border border-slate-100 overflow-hidden">
                {/* The branches shown (as in Invoice Bulk Upload: one or several of the user's branches
                    together) are chosen inside each tab's Filters (ViewBranchFilter). */}
                <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-2 sm:px-4 pt-2 sm:pt-4">
                    {TABS.map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            onClick={() => setSearchParams(item.key === 'serials' ? {} : { tab: item.key })}
                            className={`shrink-0 whitespace-nowrap px-3 sm:px-5 py-3 text-xs font-black uppercase tracking-widest border-b-2 transition-all ${tab === item.key ? 'border-primary-600 text-primary-600' : 'border-transparent text-slate-400 hover:text-slate-700'}`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
                <ViewBranchesContext.Provider value={viewBranchParam}>
                    <ViewBranchPickerContext.Provider value={branchPicker}>
                        {tab === 'serials' && (
                            <SerialListTab onOpen={openSerial} onTransfer={(assetId, mode) => navigate(`/serial-no-transfer/${assetId}/transfer${mode === 'assign' ? '?mode=assign' : ''}`)} />
                        )}
                        {tab === 'history' && <HistoryTab onOpen={openSerial} />}
                        {tab === 'activity' && <ActivityTab onOpen={openSerial} />}
                        {tab === 'branch' && <BranchTransferTab />}
                        {tab === 'userlog' && <UserLogTab onOpen={openSerial} />}
                    </ViewBranchPickerContext.Provider>
                </ViewBranchesContext.Provider>
            </div>
        </div>
    );
};

export default SerialNoTransfer;
