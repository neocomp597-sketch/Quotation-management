import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { csmService, productService, voucherService, userService, importService, uploadService, invalidateApiCache } from '../services/api';
import { formatDate } from '../utils/helpers';
import { toast } from 'react-toastify';
import { MdCalendarToday, MdExpandLess, MdExpandMore, MdAdd, MdSearch, MdFilterList, MdArrowForward, MdEdit, MdDelete, MdPublish, MdFileDownload, MdInfoOutline, MdPhotoCamera, MdCloudUpload, MdPeople, MdAccountTree, MdCorporateFare, MdPrint, MdVisibility, MdArrowUpward, MdArrowDownward, MdUnfoldMore } from 'react-icons/md';
import PaginationControls from '../components/PaginationControls';
import PortalDropdown from '../components/PortalDropdown';
import AssignEngineerField from '../components/AssignEngineerField';
import TicketAssigneePicker from '../components/TicketAssigneePicker';
import Modal from '../components/Modal';
import SearchableSelect from '../components/SearchableSelect';
import CheckboxDropdown from '../components/CheckboxDropdown';
import ComplaintBOMPanel from '../components/bom/ComplaintBOMPanel';
import { useSubmitGuard } from '../hooks/useSubmitGuard';
import usePermission from '../hooks/usePermission';
import { isValidMobile, isValidPincode, sanitizePhoneNumber } from '../utils/validation';
import { findProductOf, mergeById, productLabel, productText } from '../utils/productLabel';
import DateInput from '../components/DateInput';
import ImportWizard from '../components/import/ImportWizard';
import AssetEntryDetails from '../components/AssetEntryDetails';
import { openCallSheetWindow, printTicketCallSheet } from '../utils/ticketCallSheet';
import { MobileCard, MobileCardActions, MobileCardHead, MobileCardList, MobileField, MobileFields } from '../components/SerialMobileCards';
import { TicketDiscomFields } from '../components/DiscomAreasMaster';
import { needsAllTicketFields, missingTicketFields } from '../utils/requiredTicketFields';

const statusStyles = {
    'Open': 'bg-emerald-50 text-emerald-600 border-emerald-200',
    'Assigned': 'bg-primary-50 text-primary-600 border-primary-200',
    'In Progress': 'bg-primary-50 text-primary-600 border-primary-200',
    'Pending Customer': 'bg-amber-50 text-amber-600 border-amber-200',
    'Resolved': 'bg-teal-50 text-teal-600 border-teal-200',
    'Closed': 'bg-slate-50 text-slate-500 border-slate-200',
    'Escalated': 'bg-rose-50 text-rose-600 border-rose-200',
    'Cancelled': 'bg-rose-50/50 text-rose-400 border-rose-100'
};

// Export stops after this many pages of 100 tickets (50,000 tickets).
const EXPORT_MAX_PAGES = 500;

// What the Tickets Register shows of a ticket, in the table and on the phone cards.
const ticketListInfo = (t) => ({
    isManual: Boolean(t.isManual || t.manualInvoiceNo || (t.description && t.description.includes('--- Uploaded Images ---'))),
    invoiceNo: t.invoiceId?.voucherNumber || t.invoiceId?.invoiceNumber || t.manualInvoiceNo || 'N/A',
    // The list shows the Product Name where it showed the Invoice No. (client, 2026-12-07).
    productName: t.productId?.productName || t.manualProductName || 'N/A',
    productSrNo: t.assetId?.serialNumber || t.serialNumber || 'N/A'
});

// Days a ticket has been pending (client, 2026-12-08): calendar days since it was raised, while it is
// not resolved, closed or cancelled; null otherwise.
const NOT_PENDING_STATUSES = ['Resolved', 'Closed', 'Cancelled'];
const ticketPendingDays = (t) => {
    if (!t.createdAt || NOT_PENDING_STATUSES.includes(t.status)) return null;
    const raised = new Date(t.createdAt);
    raised.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.max(0, Math.round((today - raised) / 86400000));
};
// The Status filter's choices; several can be ticked (client, 2026-12-16), kept as "a,b" in the URL.
const STATUS_FILTER_OPTIONS = [
    { value: 'open_tickets', label: 'Open Tickets (In Process)' },
    { value: 'closed_tickets', label: 'Closed Tickets (Resolved + Closed)' },
    ...['Open', 'Assigned', 'In Progress', 'Pending Customer', 'Resolved', 'Closed', 'Escalated'].map((status) => ({ value: status, label: status }))
];
// Ticked when the register opens without a status (client, 2026-12-23). A ticket matching any one is
// listed, so with "Open Tickets (In Process)" ticked every ticket still in process shows, In Progress too.
const DEFAULT_STATUS_FILTER = ['open_tickets', 'Open', 'Assigned', 'Pending Customer', 'Escalated'].join(',');

// Who the ticket is assigned to (client, 2026-12-19): the engineer, then anyone an older assignment
// put on it with them. A list without the engineer is left over from before a reassignment.
const ticketAssignees = (t) => {
    const lead = t.assignedEngineerId;
    const others = (t.assignedEngineerIds || []).filter((e) => e?.name);
    if (!lead?.name) return others.map((e) => e.name);
    return others.some((e) => e._id === lead._id)
        ? [lead.name, ...others.filter((e) => e._id !== lead._id).map((e) => e.name)]
        : [lead.name];
};

// compact: the badge under the ticket number (Report 2), nothing when the ticket is not pending.
const PendingDays = ({ ticket, compact = false }) => {
    const days = ticketPendingDays(ticket);
    if (days === null) return compact ? null : <span className="text-slate-300" title={`Not pending: ${ticket.status}`}>-</span>;
    const tone = days > 7 ? 'bg-rose-50 text-rose-600 border-rose-200'
        : days >= 3 ? 'bg-amber-50 text-amber-700 border-amber-200'
            : 'bg-slate-50 text-slate-600 border-slate-200';
    const age = days === 0 ? 'today' : `${days} ${days === 1 ? 'day' : 'days'}`;
    return (
        <span
            title={`Pending since ${formatDate(ticket.createdAt)}`}
            className={`inline-block whitespace-nowrap rounded-full border ${compact ? 'text-[9px] px-1.5 py-0.5 font-black tracking-wide' : 'px-2 py-0.5 text-[11px] font-bold'} ${tone}`}
        >
            {compact ? `Pending ${age}` : age.charAt(0).toUpperCase() + age.slice(1)}
        </span>
    );
};

// The time a ticket was raised, under its Created On date.
const ticketTime = (date) => (date ? new Date(date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).toUpperCase() : '');

// The contact under the customer's name: the contact person when it is someone else, then the email
// (client, 2026-12-08: the phone number and PIN are not shown here).
const ticketContactLines = (t) => {
    const customerName = t.customerId?.customerName || '';
    const person = t.contactName && t.contactName.trim().toLowerCase() !== customerName.trim().toLowerCase() ? t.contactName : '';
    return { person, email: t.contactEmail || t.customerId?.email || '' };
};

// A column heading that sorts the register (client, 2026-12-08): first click ascending (Created On
// and Pending: newest / most pending first), the next click reverses.
const SortButton = ({ label, sortKey, sort, onSort }) => {
    const active = sort.by === sortKey;
    const Arrow = !active ? MdUnfoldMore : sort.order === 'asc' ? MdArrowUpward : MdArrowDownward;
    return (
        <button
            type="button"
            onClick={() => onSort(sortKey)}
            title={`Sort by ${label}`}
            className={`inline-flex items-center gap-1 uppercase tracking-widest font-black text-left hover:text-slate-600 transition-colors ${active ? 'text-primary-600' : ''}`}
        >
            {label}
            {React.createElement(Arrow, { size: 12, className: active ? '' : 'opacity-50', 'aria-hidden': true })}
        </button>
    );
};
const ariaSort = (sort, keys) => (keys.includes(sort.by) ? (sort.order === 'asc' ? 'ascending' : 'descending') : 'none');
const SortableTh = ({ label, sortKey, sort, onSort, className = '' }) => {
    if (!onSort) return <th className={className}>{label}</th>;
    return (
        <th className={className} aria-sort={ariaSort(sort, [sortKey])}>
            <SortButton label={label} sortKey={sortKey} sort={sort} onSort={onSort} />
        </th>
    );
};

const getManualImagesForTicket = (ticket) => {
    const images = {
        front: null,
        back: null,
        left: null,
        right: null,
        invoice: null,
        other: []
    };
    
    const desc = ticket.description || '';
    const frontMatch = desc.match(/• FRONT:\s*(https?:\/\/\S+)/i);
    const backMatch = desc.match(/• BACK:\s*(https?:\/\/\S+)/i);
    const leftMatch = desc.match(/• LEFT:\s*(https?:\/\/\S+)/i);
    const rightMatch = desc.match(/• RIGHT:\s*(https?:\/\/\S+)/i);
    const invoiceMatch = desc.match(/• INVOICE:\s*(https?:\/\/\S+)/i);
    
    if (frontMatch) images.front = frontMatch[1];
    if (backMatch) images.back = backMatch[1];
    if (leftMatch) images.left = leftMatch[1];
    if (rightMatch) images.right = rightMatch[1];
    if (invoiceMatch) images.invoice = invoiceMatch[1];
    
    if (ticket.comments && ticket.comments.length > 0) {
        ticket.comments.forEach(c => {
            if (c.attachments && c.attachments.length > 0) {
                c.attachments.forEach(url => {
                    const allUrls = [images.front, images.back, images.left, images.right, images.invoice].filter(Boolean);
                    if (!allUrls.includes(url)) {
                        images.other.push(url);
                    }
                });
            }
        });
    }
    
    return images;
};

// The Customer field's label. Every employee is also a customer (services/employeeCustomerService.js);
// the form offers them too, marked as employees.
const ticketCustomerLabel = (c) => {
    const name = c.companyName && c.companyName !== c.customerName
        ? `${c.companyName} (${c.customerName})`
        : c.companyName || c.customerName;
    return c.employeeProfileId ? `${name} · Employee` : name;
};

// Site Name, after Sub Division: typed by hand (client, 2026-12-21).
const SiteNameField = ({ value, onChange, labelClass, required = false }) => (
    <div>
        <label className={labelClass}>Site Name{required && ' *'}</label>
        <input
            type="text"
            aria-label="Site Name"
            maxLength={200}
            placeholder="Enter Site Name"
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
        />
    </div>
);

// Category, after Site Name (client, 2026-12-29): selected by the Details of Complaint
// (backend config/complaintCategories.js), and can be changed.
const COMPLAINT_CATEGORIES = ['Site', 'Vendor', 'Manufacturing', 'Logistics', 'Design'];
const ComplaintCategoryField = ({ value, onChange, labelClass }) => (
    <div>
        <label className={labelClass}>Category</label>
        <SearchableSelect
            options={COMPLAINT_CATEGORIES.map((name) => ({ value: name, label: name, id: name }))}
            value={value || ''}
            onChange={onChange}
            placeholder="Select Category"
        />
    </div>
);

// Type of Complaint and, for the chosen type, its Details of Complaint (CSM Config > Complaint Types).
const ComplaintFields = ({ types, typeId, detail, onChange, labelClass, firstClassName = '', required = false }) => {
    const activeTypes = types.filter((type) => type.status !== 'Inactive');
    const selectedType = activeTypes.find((type) => type._id === typeId);
    return (
        <>
            <div className={firstClassName}>
                <label className={labelClass}>Type of Complaint{required && ' *'}</label>
                <SearchableSelect
                    options={activeTypes.map((type) => ({ value: type._id, label: type.name, id: type._id }))}
                    value={typeId || ''}
                    onChange={(value) => onChange(value === typeId ? { complaintTypeId: value } : { complaintTypeId: value, complaintDetail: '', complaintCategory: '' })}
                    placeholder="Select Type of Complaint"
                    noResultsText="No complaint types. Add them in CSM Config."
                    wrapText
                />
            </div>
            <div>
                <label className={labelClass}>Details of Complaint{required && ' *'}</label>
                <SearchableSelect
                    options={(selectedType?.details || []).map((value) => ({ value, label: value, id: value }))}
                    value={detail || ''}
                    onChange={(value) => onChange({
                        complaintDetail: value,
                        complaintCategory: selectedType?.detailCategories?.[(selectedType.details || []).indexOf(value)] || ''
                    })}
                    placeholder={typeId ? 'Select Details of Complaint' : 'Select Type of Complaint first'}
                    noResultsText={typeId ? 'No details listed for this type' : 'Select Type of Complaint first'}
                    wrapText
                />
            </div>
        </>
    );
};

// Priority badge in the tickets list; users who may modify tickets pick a new priority from it
// (client, 2026-12-02). The server checks the user may edit that ticket and moves the SLA deadlines.
const TicketPriorityBadge = ({ ticket, priorities, editable, onChange, className }) => {
    const [saving, setSaving] = useState(false);
    const color = ticket.priorityId?.color || '#64748b';
    const name = ticket.priorityId?.name || 'Medium';
    if (!editable || !priorities.length) {
        return <span className={className} style={{ backgroundColor: color }}>{name}</span>;
    }
    const current = ticket.priorityId?._id || ticket.priorityId || '';
    const handle = async (e) => {
        const next = e.target.value;
        if (!next || next === String(current)) return;
        setSaving(true);
        try { await onChange(ticket, next); } finally { setSaving(false); }
    };
    return (
        <select
            value={String(current)}
            onChange={handle}
            disabled={saving}
            title="Change priority"
            className={`${className} cursor-pointer border-0 outline-none appearance-none pr-5 bg-no-repeat disabled:opacity-60`}
            style={{
                backgroundColor: color,
                backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='white'%3E%3Cpath d='M5.5 7.5 10 12l4.5-4.5'/%3E%3C/svg%3E\")",
                backgroundPosition: 'right 4px center',
                backgroundSize: '12px',
            }}
        >
            {!current && <option value="">{name}</option>}
            {priorities.map(p => (
                <option key={p._id} value={p._id} style={{ color: '#0f172a', backgroundColor: '#fff' }}>{p.name}</option>
            ))}
        </select>
    );
};

const CSMTickets = () => {
    const navigate = useNavigate();
    const { user, isAdmin, isSuperAdmin, activeBranch, activeBranchId, setActiveBranch, can } = useAuth();
    const { canCreate, canModify: canModifyTickets } = usePermission('csm_tickets');
    // Branch the new ticket is raised under: the one selected in the header unless changed here.
    // The options are the branches the user works in, from the server's branch-access rules.
    const [ticketBranchOptions, setTicketBranchOptions] = useState({ branches: [] });
    const [ticketBranch, setTicketBranch] = useState('');
    useEffect(() => {
        csmService.getTicketBranchOptions()
            .then(res => setTicketBranchOptions({
                branches: Array.isArray(res.data?.branches) ? res.data.branches : [],
                fieldsOptional: res.data?.fieldsOptional === true,
            }))
            .catch(err => console.error('Error loading ticket branches:', err));
    }, []);
    useEffect(() => {
        if (activeBranchId) setTicketBranch(prev => prev || String(activeBranchId));
    }, [activeBranchId]);
    // A serial found in another of the user's branches (client, 2026-12-10): the ticket is raised
    // in the branch the serial is saved in, with that branch's contacts and invoices. The server's
    // lookup names the branch (getAssetSummary's ticketBranch); null for the selected branch's serials.
    const [serialBranch, setSerialBranch] = useState(null);
    const [manualSerialBranch, setManualSerialBranch] = useState(null);
    // The manual form in ULARIA: every product, complaint and Discom field is mandatory, but not for IT.
    const strictManual = !ticketBranchOptions.fieldsOptional && needsAllTicketFields(manualSerialBranch || activeBranch);
    const serialBranchParams = (branch) => (branch?._id ? { branchIds: String(branch._id) } : {});
    // Picks the serial's branch on the form; a later serial of the selected branch puts the form
    // back on the selected branch, unless the user has picked another branch meanwhile.
    const applySerialBranch = (branch) => {
        const next = branch?._id ? String(branch._id) : '';
        const previous = serialBranch?._id ? String(serialBranch._id) : '';
        setSerialBranch(branch?._id ? branch : null);
        if (next) setTicketBranch(next);
        else if (previous) setTicketBranch(current => (current === previous ? String(activeBranchId || '') : current));
    };
    const serialBranchNotice = (serialNo, branch) => {
        if (branch?._id && String(branch._id) !== String(activeBranchId)) {
            toast.info(`Serial No ${serialNo} is saved in ${branch.name}: the ticket will be raised in ${branch.name}.`, { toastId: 'serial-branch' });
        }
    };
    const isManagerOrAdmin = useMemo(() => {
        if (!user) return false;
        const role = String(user.role || '').toLowerCase();
        return isAdmin || isSuperAdmin || role === 'admin' || role === 'manager' || role === 'super_admin' || role === 'superadmin';
    }, [user, isAdmin, isSuperAdmin]);

    const [searchParams, setSearchParams] = useSearchParams();
    const hasMetricFilter = searchParams.has('status') || searchParams.has('unassigned') || searchParams.has('slaBreached') || searchParams.has('resolvedOn') || searchParams.has('createdOn');
    const activeTab = searchParams.get('tab') || (hasMetricFilter || isManagerOrAdmin ? 'all' : 'my');

    const handleTabChange = (newTab) => {
        setPage(1);
        // The analytics views and metric filters are left behind; the status picked stays applied
        setSearchParams((previous) => {
            const next = new URLSearchParams({ tab: newTab });
            ['status', 'createdFrom', 'createdTo'].forEach((key) => { if (previous.get(key)) next.set(key, previous.get(key)); });
            return next;
        });
    };

    const [loading, setLoading] = useState(false);
    const [tickets, setTickets] = useState([]);
    
    // Pagination & Filter States
    const [page, setPage] = useState(1);
    const [, setTotalPages] = useState(1);
    // Next / previous page and rows per page under the list (client, 2026-12-07: the bar was never
    // shown, so only the first page of tickets could be seen).
    const [pagination, setPagination] = useState(null);
    const [pageSize, setPageSize] = useState(() => {
        try { return Number(localStorage.getItem('csm.ticketsPageSize')) || 25; } catch { return 25; }
    });
    const changePageSize = (size) => {
        setPageSize(size);
        setPage(1);
        try { localStorage.setItem('csm.ticketsPageSize', String(size)); } catch { /* not kept */ }
    };
    const [search, setSearch] = useState('');
    // Opened without a status, the register lists the tickets still open (client, 2026-12-07), with
    // the statuses of DEFAULT_STATUS_FILTER ticked (client, 2026-12-23); a
    // dashboard card's own filter (created / resolved today, unassigned, SLA breached, a customer)
    // keeps every status, as the card counted. "All Statuses" picked by hand is kept as status=all.
    const statusFromUrl = (params) => {
        const status = params.get('status');
        if (status === 'all') return '';
        if (status !== null) return status;
        const cardFilter = ['unassigned', 'slaBreached', 'resolvedOn', 'createdOn', 'customerId'].some((key) => params.get(key));
        return cardFilter ? '' : DEFAULT_STATUS_FILTER;
    };
    const [filterStatus, setFilterStatus] = useState(() => statusFromUrl(searchParams));
    // The status picked is kept in the URL too (client, 2026-11-26: it must stay applied until
    // changed by hand), so it survives a tab switch, a new ticket and coming back from a ticket's details.
    const applyStatusFilter = (status) => {
        setFilterStatus(status);
        setPage(1);
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            next.set('status', status || 'all');
            // A status in the URL would otherwise count as a metric filter and change the default tab
            if (!next.has('tab')) next.set('tab', activeTab);
            return next;
        }, { replace: true });
    };
    // Date filter (client, 2026-12-29): the days the tickets were raised, kept in the URL like the
    // status. A year still being typed (0002) is not applied, and the earlier date is always From.
    const createdFrom = searchParams.get('createdFrom') || '';
    const createdTo = searchParams.get('createdTo') || '';
    const usableDate = (value) => (/^[2-9]\d{3}-\d{2}-\d{2}$/.test(value) ? value : '');
    const [dateFrom, dateTo] = usableDate(createdFrom) && usableDate(createdTo)
        ? [createdFrom, createdTo].sort()
        : [usableDate(createdFrom), usableDate(createdTo)];
    const applyDates = (dates) => {
        setPage(1);
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            Object.entries(dates).forEach(([key, value]) => { if (value) next.set(key, value); else next.delete(key); });
            // The days picked replace those of the dashboard card that opened the register.
            next.delete('createdOn');
            if (!next.has('status')) next.set('status', filterStatus || 'all');
            if (!next.has('tab')) next.set('tab', activeTab);
            return next;
        }, { replace: true });
    };
    const [filterPriority, setFilterPriority] = useState('');
    const [filterInvoiceType, setFilterInvoiceType] = useState('');
    const [filterCustomer, setFilterCustomer] = useState('');
    // My Team Tickets: the people who report to the user, and the one picked (all when empty).
    const [teamMembers, setTeamMembers] = useState([]);
    const [filterTeamMember, setFilterTeamMember] = useState('');
    // Report 1 is the register as it was; Report 2 adds sorting, Created On, Pending From and the
    // email (client, 2026-12-08). The last one picked is kept.
    const [report, setReport] = useState(() => {
        try { return localStorage.getItem('csm.ticketsReport') === '2' ? '2' : '1'; } catch { return '1'; }
    });
    const isReport2 = report === '2';
    const changeReport = (value) => {
        setReport(value);
        setPage(1);
        try { localStorage.setItem('csm.ticketsReport', value); } catch { /* not kept */ }
    };
    // My Team Tickets lists the team's tickets of every branch (client, 2026-12-08); its Branch filter
    // offers the branches those tickets are in.
    const [teamBranches, setTeamBranches] = useState([]);
    const [filterTeamBranch, setFilterTeamBranch] = useState('');
    // Column sort of the register (Report 2); newest first until a heading is clicked.
    const [sort, setSort] = useState({ by: 'createdAt', order: 'desc' });
    const listSort = isReport2 ? sort : { by: 'createdAt', order: 'desc' };
    const changeSort = (by) => {
        setSort((current) => (current.by === by
            ? { by, order: current.order === 'asc' ? 'desc' : 'asc' }
            : { by, order: by === 'createdAt' || by === 'pending' ? 'desc' : 'asc' }));
        setPage(1);
    };
    // A Customer Service Analytics card opens the register on the tickets it counted: its branches and MGR 1.
    const branchView = searchParams.get('branchView') || '';
    const viewMgr1 = searchParams.get('mgr1') || '';
    const viewMgr1Name = searchParams.get('mgr1Name') || '';
    const viewParams = { ...(branchView ? { branchView } : {}), ...(viewMgr1 ? { mgr1: viewMgr1 } : {}) };
    // My Tickets lists the user's own tickets of every branch, so one assigned to them in another
    // branch is not missed (client, 2026-12-29).
    const isMyTab = activeTab === 'my';
    const inOtherBranchView = !isMyTab && Boolean(branchView) && branchView !== String(activeBranchId);
    // Branch filter of My Tickets (every branch, or one of them) and All Tickets (client, 2026-12-08:
    // the branch selected in the header, all the user's branches, or one of them), kept in the URL as
    // an Analytics card does.
    const changeBranchView = (value) => {
        setPage(1);
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            if (value && (isMyTab || value !== String(activeBranchId))) next.set('branchView', value);
            else next.delete('branchView');
            if (!next.has('tab')) next.set('tab', activeTab);
            return next;
        }, { replace: true });
    };
    const clearView = () => setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        ['branchView', 'mgr1', 'mgr1Name'].forEach((key) => next.delete(key));
        return next;
    });
    const [isFilterCollapsed, setIsFilterCollapsed] = useState(false);
    const [ticketCustomers, setTicketCustomers] = useState([]);

    // Masters lists for creation
    const [customers, setCustomers] = useState([]);
    // The Customer fields load the branch's first 50 customers with the form and search the
    // server as the user types; found customers are added to the list, so a chosen one stays in it.
    const customerSearchTimerRef = useRef(null);
    const searchTicketCustomers = (text) => {
        clearTimeout(customerSearchTimerRef.current);
        const term = String(text || '').trim();
        if (!term) return;
        customerSearchTimerRef.current = setTimeout(async () => {
            try {
                const res = await csmService.getTicketCustomerOptions({ search: term });
                const found = Array.isArray(res.data) ? res.data : [];
                setCustomers((prev) => {
                    const known = new Set(prev.map((c) => String(c._id)));
                    const added = found.filter((c) => !known.has(String(c._id)));
                    return added.length ? [...prev, ...added] : prev;
                });
            } catch (error) {
                console.error('Customer search failed:', error);
            }
        }, 300);
    };
    useEffect(() => () => clearTimeout(customerSearchTimerRef.current), []);
    const [priorities, setPriorities] = useState([]);
    // Raise Ticket: the Asset Information panel and the contact / priority / complaint section under
    // it start collapsed (client, 2026-12-07); a required field left empty there opens its section.
    const [assetInfoOpen, setAssetInfoOpen] = useState(false);
    const toggleAssetInfo = () => setAssetInfoOpen((open) => !open);
    const [ticketDetailsOpen, setTicketDetailsOpen] = useState(false);
    // The list's priority dropdown needs the priorities even when the create form was never opened.
    useEffect(() => {
        if (!canModifyTickets) return;
        csmService.getPriorities()
            .then(res => setPriorities(prev => (prev.length ? prev : (Array.isArray(res.data) ? res.data : (res.data?.data || [])))))
            .catch(() => {});
    }, [canModifyTickets]);
    const changeTicketPriority = async (ticket, priorityId) => {
        try {
            await csmService.updateTicket(ticket._id, { priorityId });
            const picked = priorities.find(p => p._id === priorityId);
            setTickets(prev => prev.map(row => (row._id === ticket._id
                ? { ...row, priorityId: picked ? { _id: picked._id, name: picked.name, color: picked.color } : priorityId }
                : row)));
            toast.success(`${ticket.ticketNo}: priority changed to ${picked?.name || 'the new priority'}`);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not change the priority');
        }
    };
    const [categories, setCategories] = useState([]);
    const [types, setTypes] = useState([]);
    const [products, setProducts] = useState([]);
    const [invoices, setInvoices] = useState([]);
    const [sources, setSources] = useState([]);
    const [designations, setDesignations] = useState([]);
    const [complaintTypes, setComplaintTypes] = useState([]);
    const [customerContacts, setCustomerContacts] = useState([]);
    const [assets, setAssets] = useState([]);
    const [assetSummary, setAssetSummary] = useState(null);
    const [showAllProducts, setShowAllProducts] = useState(false);
    const [generatedSerial, setGeneratedSerial] = useState('');
    
    // Import tracking states
    const [isImportOpen, setIsImportOpen] = useState(false);

    // Page View State: 'list' | 'standard' | 'manual'
    const [pageView, setPageView] = useState('list');

    // Modal & Form State
    const [showModal, setShowModal] = useState(false);
    const [showManualModal, setShowManualModal] = useState(false);
    const [isManualCustomerText, setIsManualCustomerText] = useState(false);
    const [isManualProductText, setIsManualProductText] = useState(false);
    const [manualFormData, setManualFormData] = useState({
        customerId: '',
        customerName: '',
        invoiceNo: '',
        invoiceDate: '',
        serialNumber: '',
        productId: '',
        customProductName: '',
        source: 'Phone',
        contactName: '',
        contactPhone: '',
        contactEmail: '',
        pincode: '',
        priority: 'Medium',
        category: 'Repair',
        type: 'Service',
        complaintTypeId: '',
        complaintDetail: '',
        complaintCategory: '',
        discomId: '',
        circleId: '',
        divisionId: '',
        subDivisionId: '',
        siteName: '',
        issueTitle: '',
        description: ''
    });
    const [manualImages, setManualImages] = useState({
        front: null,
        back: null,
        left: null,
        right: null,
        invoice: null
    });
    const [uploadingImage, setUploadingImage] = useState({
        front: false,
        back: false,
        left: false,
        right: false,
        invoice: false
    });
    const [selectedManualTicket, setSelectedManualTicket] = useState(null);
    const [showManualViewModal, setShowManualViewModal] = useState(false);
    const [showContactModal, setShowContactModal] = useState(false);
    const [contactFormData, setContactFormData] = useState({
        contactName: '',
        designationId: '',
        mobileNo: '',
        email: '',
        isPrimary: false
    });

    // Mini Master Modal State
    const [activeMiniMaster, setActiveMiniMaster] = useState(null);
    const [miniMasterFormData, setMiniMasterFormData] = useState({
        name: '',
        description: '',
        responseSlaHours: '1',
        resolutionSlaHours: '4',
        color: '#0d9488'
    });
    const [miniMasterSearch, setMiniMasterSearch] = useState('');
    const [editingItemId, setEditingItemId] = useState(null);
    const [editingItemFormData, setEditingItemFormData] = useState({
        name: '',
        description: '',
        responseSlaHours: '1',
        resolutionSlaHours: '4',
        color: '#0d9488'
    });
    // Problem Master & Quick Add State
    const [problems, setProblems] = useState([]);
    const [loadingProblems, setLoadingProblems] = useState(false);
    const [showQuickAddProblemModal, setShowQuickAddProblemModal] = useState(false);
    const [quickProblemName, setQuickProblemName] = useState('');
    const [savingQuickProblem, setSavingQuickProblem] = useState(false);

    const [formData, setFormData] = useState({
        customerId: '',
        contactId: '',
        contactName: '',
        contactDesignationId: '',
        contactDesignation: '',
        contactPhone: '',
        contactAlternatePhone: '',
        contactEmail: '',
        pincode: '',
        priorityId: '',
        categoryId: '',
        mgr4Category: '',
        problemId: '',
        problemName: '',
        typeId: '',
        productId: '',
        assetId: '',
        invoiceId: '',
        complaintTypeId: '',
        complaintDetail: '',
        complaintCategory: '',
        discomId: '',
        circleId: '',
        divisionId: '',
        subDivisionId: '',
        siteName: '',
        issueTitle: '',
        description: '',
        source: 'Web Portal',
        serialNumber: ''
    });

    const [serialSuggestions, setSerialSuggestions] = useState([]);
    const [isSearchingSerials, setIsSearchingSerials] = useState(false);
    const [showSerialDropdown, setShowSerialDropdown] = useState(false);

    const [manualSerialSuggestions, setManualSerialSuggestions] = useState([]);
    const [isSearchingManualSerials, setIsSearchingManualSerials] = useState(false);
    const [showManualSerialDropdown, setShowManualSerialDropdown] = useState(false);

    const lookupInFlightRef = useRef(false);
    const lastLookedUpSNRef = useRef('');
    // The form as it is now, for responses that arrive after the render that asked for them
    const latestFormRef = useRef(formData);
    useEffect(() => {
        latestFormRef.current = formData;
    }, [formData]);
    // The customer and product of the serial being looked up, before they are on the form
    const serialOptionIdsRef = useRef([]);
    // True when a serial searched or chosen since has taken over the form from this asset
    const isStaleSummary = (assetId) => lookupInFlightRef.current || latestFormRef.current.assetId !== assetId;
    // False once the serial box has moved on from the serial a lookup was asked about
    const boxStillHolds = (serialNo) => String(latestFormRef.current.serialNumber || '').trim().toLowerCase() === serialNo.toLowerCase();

    const manualLookupInFlightRef = useRef(false);
    const lastManualLookedUpSNRef = useRef('');
    // Set by a paste into a serial box, so the change it makes looks the serial up straight away
    const serialPastedRef = useRef(false);
    const manualSerialPastedRef = useRef(false);

    const deduplicateSerialSuggestions = (list = []) => {
        const seen = new Set();
        return list.filter(item => {
            const sn = String(item.serialNumber || '').trim().toLowerCase();
            const cust = String(item.customerName || item.customerId?.companyName || item.customerId?.customerName || '').trim().toLowerCase();
            const prod = String(item.productName || item.productId?.productName || item.productCode || item.productId?.productCode || '').trim().toLowerCase();
            const key = `${sn}|${cust}|${prod}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    };

    const handleSerialInputChange = async (val) => {
        // Focusing the box passes the same text again. Only a real edit lets go of the asset,
        // so the old serial's details and link cannot stay behind a different serial.
        const edited = val !== (formData.serialNumber || '');
        setFormData(prev => ({ ...prev, serialNumber: val, ...(edited ? { assetId: '' } : {}) }));
        if (edited) {
            setAssetSummary(null);
            applySerialBranch(null);
            lastLookedUpSNRef.current = '';
            if (val.trim()) setGeneratedSerial('');
        }
        const query = val ? String(val).trim() : '';
        if (query.length >= 1) {
            setIsSearchingSerials(true);
            setShowSerialDropdown(true);
            try {
                const res = await csmService.searchSerialNumbers(query);
                setSerialSuggestions(deduplicateSerialSuggestions(res.data || []));
            } catch (err) {
                console.error('Serial search error:', err);
                setSerialSuggestions([]);
            } finally {
                setIsSearchingSerials(false);
            }
        } else {
            setSerialSuggestions([]);
            setShowSerialDropdown(false);
        }
    };

    const handleSelectSerialSuggestion = (asset) => {
        setShowSerialDropdown(false);
        setSerialSuggestions([]);
        if (asset) {
            if (asset.serialNumber) {
                setFormData(prev => ({ ...prev, serialNumber: asset.serialNumber }));
                handleSerialNoLookup(asset.serialNumber, asset, true);
            }
        }
    };

    const handleManualSerialInputChange = async (val) => {
        setManualFormData(prev => ({ ...prev, serialNumber: val }));
        setManualSerialBranch(null);
        const query = val ? String(val).trim() : '';
        if (query.length >= 1) {
            setIsSearchingManualSerials(true);
            setShowManualSerialDropdown(true);
            try {
                const res = await csmService.searchSerialNumbers(query);
                setManualSerialSuggestions(deduplicateSerialSuggestions(res.data || []));
            } catch (err) {
                console.error('Manual serial search error:', err);
                setManualSerialSuggestions([]);
            } finally {
                setIsSearchingManualSerials(false);
            }
        } else {
            setManualSerialSuggestions([]);
            setShowManualSerialDropdown(false);
        }
    };

    const handleManualSelectSerialSuggestion = (asset) => {
        setShowManualSerialDropdown(false);
        setManualSerialSuggestions([]);
        if (asset) {
            if (asset.serialNumber) {
                setManualFormData(prev => ({ ...prev, serialNumber: asset.serialNumber }));
                handleManualSerialLookup(asset.serialNumber, asset, true);
            }
        }
    };

    const handleManualSerialLookup = async (serialNo, preloadedAsset = null, isExplicit = false) => {
        const cleanSN = String(serialNo || '').trim();
        if (!cleanSN && !preloadedAsset) return;

        const lookupKey = preloadedAsset?._id ? ('id:' + preloadedAsset._id) : ('sn:' + cleanSN.toLowerCase());
        if (manualLookupInFlightRef.current && lastManualLookedUpSNRef.current === lookupKey) return;
        if (!isExplicit && !preloadedAsset && lastManualLookedUpSNRef.current === lookupKey) return;

        manualLookupInFlightRef.current = true;
        lastManualLookedUpSNRef.current = lookupKey;

        try {
            const summaryParams = preloadedAsset?._id ? { assetId: preloadedAsset._id } : { serialNumber: cleanSN };
            const res = await csmService.getAssetSummary(summaryParams);
            const asset = res.data?.asset || preloadedAsset;
            const foundBranch = res.data?.ticketBranch || null;
            setManualSerialBranch(foundBranch);
            if (asset) {
                let custName = asset.customerName || asset.customerId?.companyName || asset.customerId?.customerName || asset.customerNameStr || '';
                let custId = asset.customerId?._id || (typeof asset.customerId === 'string' ? asset.customerId : '');
                
                // Match customer in customers master array or dynamically inject
                if (custId) {
                    const match = customers.find(c => String(c._id) === String(custId));
                    if (match) custName = match.companyName || match.customerName;
                }
                if (!custId && custName) {
                    const match = customers.find(c => (c.companyName || c.customerName || '').toLowerCase() === custName.toLowerCase());
                    if (match) {
                        custId = match._id;
                    } else {
                        const tempCustId = asset.customerId?._id || (asset._id + '_cust');
                        const tempCustObj = {
                            _id: tempCustId,
                            companyName: custName,
                            customerName: custName,
                            externalCode: asset.customerCode || '',
                            mobile: asset.customerMobile || '',
                            billingAddress: { pincode: asset.customerPostalCode || '' }
                        };
                        setCustomers(prev => {
                            const exists = prev.some(c => String(c._id) === String(tempCustId) || (c.companyName || c.customerName || '').toLowerCase() === custName.toLowerCase());
                            if (!exists) return [tempCustObj, ...prev];
                            return prev;
                        });
                        custId = tempCustId;
                    }
                }

                let prodName = asset.productName || asset.productId?.productName || '';
                let prodCode = asset.productCode || asset.productId?.productCode || '';
                let prodId = asset.productId?._id || (typeof asset.productId === 'string' ? asset.productId : '');

                // Match product in products master array or dynamically inject
                const pCodeLow = (prodCode || '').toLowerCase();
                const pNameLow = (prodName || '').toLowerCase();
                if (prodId) {
                    const match = products.find(p => String(p._id) === String(prodId));
                    if (match) prodName = prodName || productText(match);
                }
                if (!prodId && (pCodeLow || pNameLow)) {
                    const match = findProductOf(products, prodCode, prodName);
                    if (match) {
                        prodId = match._id;
                        prodName = productText(match);
                    } else {
                        const tempProdId = asset.productId?._id || (asset._id + '_prod');
                        const tempProdObj = {
                            _id: tempProdId,
                            productName: prodName || prodCode || 'Product',
                            productCode: prodCode || ''
                        };
                        setProducts(prev => {
                            const exists = prev.some(p => String(p._id) === String(tempProdId) || (p.productCode || '').toLowerCase() === pCodeLow);
                            if (!exists) return [tempProdObj, ...prev];
                            return prev;
                        });
                        prodId = tempProdId;
                    }
                }

                const invNo = asset.invoiceNumber || (asset.invoiceId?.voucherNumber || '');
                const invDate = asset.saleDate || asset.invoiceDate ? new Date(asset.saleDate || asset.invoiceDate).toISOString().slice(0, 10) : '';
                const pincode = asset.customerPostalCode || asset.customerId?.billingAddress?.pincode || asset.locationPincode || asset.pincode || '';
                const mobile = asset.customerMobile || asset.customerId?.mobile || '';

                setManualFormData(prev => ({
                    ...prev,
                    serialNumber: asset.serialNumber || cleanSN,
                    customerId: custId || prev.customerId,
                    customerName: custName || prev.customerName,
                    productId: prodId || prev.productId,
                    customProductName: prodName || prev.customProductName,
                    invoiceNo: invNo || prev.invoiceNo,
                    invoiceDate: invDate || prev.invoiceDate,
                    pincode: pincode || prev.pincode,
                    contactPhone: mobile || prev.contactPhone
                }));

                // Auto-fetch contacts for matched customer
                if (custId && !String(custId).startsWith('cust_')) {
                    try {
                        const contactsRes = await csmService.getCustomerContacts({ customerId: custId, ...serialBranchParams(foundBranch) });
                        const contacts = contactsRes.data || [];
                        const primaryContact = contacts.find(c => c.isPrimary) || contacts[0];
                        if (primaryContact) {
                            setManualFormData(prev => ({
                                ...prev,
                                contactName: primaryContact.contactName || prev.contactName,
                                contactPhone: primaryContact.mobileNo || mobile || prev.contactPhone,
                                contactEmail: primaryContact.email || prev.contactEmail
                            }));
                        } else if (asset.customerId && typeof asset.customerId === 'object') {
                            if (asset.customerId.mobile) {
                                setManualFormData(prev => ({ ...prev, contactPhone: asset.customerId.mobile }));
                            }
                            if (asset.customerId.email) {
                                setManualFormData(prev => ({ ...prev, contactEmail: asset.customerId.email }));
                            }
                        }
                    } catch (e) {}
                }
                toast.success(`SR. No. "${asset.serialNumber || cleanSN}" found! Auto-filled details from Invoice Bulk Upload.`, { toastId: 'serial-autofill' });
                serialBranchNotice(asset.serialNumber || cleanSN, foundBranch);
            } else {
                toast.info('No matching serial number found in Invoice Bulk Upload. Continuing with manual entry.');
            }
        } catch (err) {
            if (err.response?.status === 404) {
                setManualSerialBranch(null);
                toast.info('No matching serial number found in Invoice Bulk Upload. Continuing with manual entry.');
            } else {
                console.error('Error looking up manual serial number:', err);
                toast.error(err.response?.data?.message || 'Failed to lookup serial number');
            }
        } finally {
            manualLookupInFlightRef.current = false;
        }
    };

    // The register's tab, search and filters as query parameters, shared by the list and Export.
    const ticketListParams = () => {
        const queryParams = {
            ...viewParams,
            search,
            status: filterStatus,
            priorityId: filterPriority,
            tab: activeTab,
            sortBy: listSort.by,
            sortOrder: listSort.order
        };
        if (filterCustomer) {
            queryParams.customerId = filterCustomer;
        }
        if (activeTab === 'team') {
            // Every branch of the team's tickets, or the one picked in the Branch filter.
            delete queryParams.branchView;
            if (filterTeamMember) queryParams.teamMember = filterTeamMember;
            if (filterTeamBranch) queryParams.teamBranch = filterTeamBranch;
        }
        if (searchParams.get('unassigned') === 'true') {
            queryParams.unassigned = 'true';
        }
        if (searchParams.get('slaBreached') === 'true') {
            queryParams.slaBreached = 'true';
        }
        const resolvedOn = searchParams.get('resolvedOn');
        if (resolvedOn === 'today' || resolvedOn === 'yesterday') {
            queryParams.resolvedOn = resolvedOn;
        }
        const createdOn = searchParams.get('createdOn');
        if (createdOn === 'today' || createdOn === 'yesterday') {
            queryParams.createdOn = createdOn;
        }
        if (dateFrom) queryParams.createdFrom = dateFrom;
        if (dateTo) queryParams.createdTo = dateTo;
        if (filterInvoiceType === 'manual') {
            queryParams.isManual = 'true';
        } else if (filterInvoiceType === 'standard') {
            queryParams.isManual = 'false';
        }
        return queryParams;
    };

    // Only the latest request fills the list: an older, slower answer (e.g. for a shorter search) is dropped.
    const ticketRequestRef = useRef(0);
    const fetchTickets = async () => {
        const requestNo = ++ticketRequestRef.current;
        setLoading(true);
        try {
            const res = await csmService.getTickets({ ...ticketListParams(), page, limit: pageSize });
            if (requestNo !== ticketRequestRef.current) return;
            setTickets(res.data?.data || []);
            setTotalPages(res.data?.pagination?.pages || 1);
            setPagination(res.data?.pagination || null);
        } catch (error) {
            if (requestNo === ticketRequestRef.current) toast.error('Failed to load tickets');
        } finally {
            if (requestNo === ticketRequestRef.current) setLoading(false);
        }
    };

    const fetchProblems = async (params = {}) => {
        setLoadingProblems(true);
        try {
            let queryParams = {};
            if (typeof params === 'string') {
                queryParams = { mgr4Category: params, productId: formData.productId || '' };
            } else if (typeof params === 'object' && params !== null) {
                queryParams = {
                    productId: params.productId !== undefined ? params.productId : (formData.productId || ''),
                    mgr4Category: params.mgr4Category !== undefined ? params.mgr4Category : (formData.mgr4Category || '')
                };
            }
            const res = await csmService.getProblems(queryParams);
            setProblems(res.data || []);
        } catch (err) {
            console.error('Error fetching problems:', err);
            setProblems([]);
        } finally {
            setLoadingProblems(false);
        }
    };

    const handleSaveQuickProblem = async (e) => {
        e?.preventDefault();
        if (!quickProblemName.trim()) {
            return toast.error('Problem title is required');
        }
        setSavingQuickProblem(true);
        try {
            const res = await csmService.createProblem({
                name: quickProblemName.trim(),
                mgr4Category: formData.mgr4Category || '',
                productId: formData.productId || undefined
            });
            toast.success('New problem added successfully!');
            const newProb = res.data;
            setProblems(prev => [newProb, ...prev]);
            setFormData(prev => ({
                ...prev,
                problemId: newProb._id,
                problemName: newProb.name,
                issueTitle: prev.issueTitle || newProb.name
            }));
            setQuickProblemName('');
            setShowQuickAddProblemModal(false);
        } catch (err) {
            console.error('Error adding quick problem:', err);
            toast.error(err.response?.data?.message || 'Failed to add quick problem');
        } finally {
            setSavingQuickProblem(false);
        }
    };

    const fetchTicketCustomers = async () => {
        try {
            const params = activeTab === 'team' ? { tab: 'team' } : { ...(isMyTab ? { tab: 'my' } : {}), ...(branchView ? { branchView } : {}) };
            const res = await csmService.getTicketCustomers(params);
            // A to Z, as the filter shows them (client, 2026-12-09).
            const label = (c) => c.companyName || c.customerName || '';
            setTicketCustomers((Array.isArray(res.data) ? [...res.data] : [])
                .sort((a, b) => label(a).localeCompare(label(b), 'en', { sensitivity: 'base', numeric: true })));
        } catch (error) {
            console.error('Failed to load ticket customers:', error);
        }
    };

    const loadCreationData = async () => {
        try {
            const [custRes, priRes, catRes, typRes, prodRes, srcRes, desRes, assetRes, probRes, complaintRes] = await Promise.allSettled([
                csmService.getTicketCustomerOptions(),
                csmService.getPriorities(),
                csmService.getCategories(),
                csmService.getTypes(),
                productService.getAll({ limit: 500 }),
                csmService.getSources(),
                csmService.getDesignations(),
                csmService.getAssets(),
                csmService.getProblems({ mgr4Category: formData.mgr4Category || '' }),
                csmService.getComplaintTypes()
            ]);

            const valueOf = (result) => result.status === 'fulfilled' ? result.value : null;
            const customersRes = valueOf(custRes);
            const prioritiesRes = valueOf(priRes);
            const categoriesRes = valueOf(catRes);
            const typesRes = valueOf(typRes);
            const productsRes = valueOf(prodRes);
            const sourcesRes = valueOf(srcRes);
            const designationsRes = valueOf(desRes);
            const assetsRes = valueOf(assetRes);
            const problemsRes = valueOf(probRes);

            const extractArray = (res) => {
                if (!res) return [];
                const d = res.data;
                if (Array.isArray(d)) return d;
                if (Array.isArray(d?.data)) return d.data;
                return [];
            };

            // The form may already hold a serial's customer and product (Raise ticket opens it at
            // once): they stay in the lists, which hold only the first ones.
            const chosen = () => {
                const { customerId, productId } = latestFormRef.current;
                return new Set([customerId, productId, ...serialOptionIdsRef.current].filter(Boolean).map(String));
            };
            const keepChosen = (prev) => { const ids = chosen(); return prev.filter((item) => ids.has(String(item._id))); };
            setCustomers((prev) => mergeById(extractArray(customersRes), keepChosen(prev)));
            setPriorities(extractArray(prioritiesRes));
            setCategories(extractArray(categoriesRes));
            setTypes(extractArray(typesRes));
            setProducts((prev) => mergeById(extractArray(productsRes), keepChosen(prev)));
            setSources(extractArray(sourcesRes));
            setDesignations(extractArray(designationsRes));
            setAssets(extractArray(assetsRes));
            setProblems(extractArray(problemsRes));
            setComplaintTypes(extractArray(valueOf(complaintRes)));

            const failed = [custRes, priRes, catRes, typRes, prodRes, srcRes, desRes, assetRes].some(result => result.status === 'rejected');
            if (failed) {
                console.error('One or more ticket form dropdowns failed to load', {
                    customers: custRes.status,
                    priorities: priRes.status,
                    categories: catRes.status,
                    types: typRes.status,
                    products: prodRes.status,
                    sources: srcRes.status,
                    designations: desRes.status,
                    assets: assetRes.status
                });
            }
        } catch (error) {
            console.error('Error preloading ticket forms:', error);
        }
    };

    // A status in the URL (a dashboard card, a tab switch, Back) is the status applied
    useEffect(() => {
        setFilterStatus(statusFromUrl(searchParams));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams]);

    useEffect(() => {
        if (activeTab !== 'team' || teamMembers.length) return;
        csmService.getTeamMembers()
            .then((res) => {
                setTeamMembers(Array.isArray(res.data?.members) ? res.data.members : []);
                setTeamBranches(Array.isArray(res.data?.branches) ? res.data.branches : []);
            })
            .catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab]);

    useEffect(() => {
        fetchTickets();
    }, [page, pageSize, filterStatus, filterPriority, filterInvoiceType, filterCustomer, filterTeamMember, filterTeamBranch, activeTab, branchView, viewMgr1, dateFrom, dateTo, listSort.by, listSort.order]);

    // The search applies as the user types (client, 2026-12-03: "filter is not working": it used to
    // wait for Enter), after a short pause, from the first page.
    const searchTypedRef = useRef(false);
    useEffect(() => {
        if (!searchTypedRef.current) { searchTypedRef.current = true; return undefined; }
        const timer = setTimeout(() => {
            if (page !== 1) setPage(1);
            else fetchTickets();
        }, 400);
        return () => clearTimeout(timer);
    }, [search]);

    useEffect(() => {
        const handleRealtimeUpdate = (e) => {
            const entity = e.detail?.entity;
            if (!entity || entity === 'TICKET' || entity === 'SYSTEM') {
                fetchTickets();
            }
        };
        window.addEventListener('onCrmSocketUpdate', handleRealtimeUpdate);
        return () => window.removeEventListener('onCrmSocketUpdate', handleRealtimeUpdate);
    }, [page, pageSize, filterStatus, filterPriority, filterInvoiceType, filterCustomer, filterTeamMember, filterTeamBranch, activeTab, branchView, viewMgr1, dateFrom, dateTo, listSort.by, listSort.order]);

    useEffect(() => {
        fetchTicketCustomers();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [branchView, activeTab]);

    // The server changes a ticket only from its own branch (or one with no branch), so the list's
    // priority picker is offered on those rows; other branches' rows are changed after switching.
    const inActiveBranch = (ticket) => !ticket?.branchId?._id || String(ticket.branchId._id) === String(activeBranchId);

    // Assigned To picks who does the ticket (client, 2026-12-27), as Assign case does on its details,
    // also for a ticket of another branch the user works in: the request is then sent for that branch.
    const canAssignTicket = (ticket) => canModifyTickets
        && !['Closed', 'Cancelled'].includes(ticket.status)
        && (inActiveBranch(ticket) || ticketBranchOptions.branches.some((b) => String(b._id) === String(ticket.branchId._id)));
    const requestBranch = (ticket) => (inActiveBranch(ticket) ? {} : { branchId: ticket.branchId._id });
    const loadEngineersOf = async (ticket) => {
        try {
            const { data } = await csmService.getEngineers(undefined, requestBranch(ticket));
            return Array.isArray(data) ? data : [];
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not load the employees');
            return null;
        }
    };
    const assignFromList = async (ticket, engineer) => {
        try {
            const { data } = await csmService.assignTicket(ticket._id, {
                // The server clears a service team that is not sent.
                assignedTeamId: ticket.assignedTeamId?._id || null,
                assignedEngineerId: engineer._id,
                assignedEngineerIds: [engineer._id]
            }, requestBranch(ticket));
            const assigned = { _id: engineer._id, name: engineer.name, email: engineer.email, mobile: engineer.mobile };
            setTickets(prev => prev.map(row => (row._id === ticket._id
                ? { ...row, assignedEngineerId: assigned, assignedEngineerIds: [assigned], status: data?.status || row.status }
                : row)));
            toast.success(`${ticket.ticketNo} assigned to ${engineer.name}`);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not assign the ticket');
        }
    };

    // The engineer chosen on a raise-ticket form; the ticket is assigned as soon as it is raised.
    const [newTicketEngineer, setNewTicketEngineer] = useState(null);
    const assignNewTicket = async (ticket) => {
        const engineer = newTicketEngineer;
        if (!engineer || !ticket?._id) return;
        setNewTicketEngineer(null);
        try {
            await csmService.assignTicket(ticket._id, { assignedEngineerId: engineer._id, assignedEngineerIds: [engineer._id] }, { branchId: ticket.branchId });
            toast.success(`${ticket.ticketNo} assigned to ${engineer.name}`);
        } catch (error) {
            toast.warn(`${ticket.ticketNo} was raised, but not assigned to ${engineer.name}: ${error.response?.data?.message || 'please assign it from the list'}`);
        }
    };

    // A ticket opens only in its own branch: from the Analytics view of other branches, switch to it first.
    const openTicket = async (ticket) => {
        const branch = ticket?.branchId;
        // A team member's ticket in a branch the user does not work in opens to look at only.
        const canSwitch = ticketBranchOptions.branches.some((b) => String(b._id) === String(branch?._id));
        if (branch?._id && String(branch._id) !== String(activeBranchId) && canSwitch) {
            try {
                await setActiveBranch(branch);
                toast.info(`Switched active branch to ${branch.name}`);
            } catch (error) {
                toast.error(error.response?.data?.message || `Could not switch to ${branch.name}`);
                return;
            }
        }
        navigate(`/csm/tickets/${ticket._id}`);
    };

    // Call Sheet of a register row: the window opens on the click, then the full ticket is loaded into it.
    const handlePrintCallSheet = async (row) => {
        const win = openCallSheetWindow();
        if (!win) {
            toast.error('Allow pop-ups for this site to print the call sheet.');
            return;
        }
        try {
            const { data: ticket } = await csmService.getTicketById(row._id, {
                // Printed in the ticket's own branch when the user works there; the working branch stays.
                branchId: ticketBranchOptions.branches.some((b) => String(b._id) === String(row.branchId?._id)) ? row.branchId._id : undefined
            });
            await printTicketCallSheet(win, ticket, async (assetId) => (await csmService.getAssetSummary({ assetId })).data);
        } catch (error) {
            win.close();
            toast.error(error.response?.data?.message || `Could not load ticket ${row.ticketNo} for printing`);
        }
    };

    useEffect(() => {
        if (showModal || showManualModal || pageView === 'standard' || pageView === 'manual') {
            loadCreationData();
        }
    }, [showModal, showManualModal, pageView]);

    const getObjId = (obj) => typeof obj === 'object' && obj !== null ? String(obj._id || '') : String(obj || '');

    const fetchCustomerInvoicesAndSalesInvoices = async (customerId, branchParams = {}) => {
        if (!customerId) {
            setInvoices([]);
            return [];
        }
        try {
            const [voucherRes, assetRes] = await Promise.allSettled([
                voucherService.getAll({ customerId, voucherType: 'Invoice' }),
                csmService.getAssets({ customerId, ...branchParams })
            ]);

            const extractArray = (result) => {
                if (result?.status !== 'fulfilled' || !result?.value) return [];
                const d = result.value.data;
                if (Array.isArray(d)) return d;
                if (Array.isArray(d?.data)) return d.data;
                return [];
            };

            const voucherList = extractArray(voucherRes);
            const assetList = extractArray(assetRes);

            const combinedInvoices = [...voucherList];
            const existingVoucherNums = new Set(voucherList.map(v => String(v.voucherNumber || v.invoiceNumber || '').trim().toLowerCase()));

            const assetInvoicesMap = new Map();
            assetList.forEach(a => {
                const invNum = String(a.invoiceNumber || a.invoiceRef || '').trim();
                if (invNum && !existingVoucherNums.has(invNum.toLowerCase())) {
                    if (!assetInvoicesMap.has(invNum)) {
                        assetInvoicesMap.set(invNum, {
                            _id: `inv_sales_${invNum}`,
                            voucherNumber: invNum,
                            invoiceNumber: invNum,
                            date: a.saleDate || a.createdAt || new Date(),
                            isSalesUpload: true,
                            items: []
                        });
                    }
                    const invObj = assetInvoicesMap.get(invNum);
                    const prodIdStr = typeof a.productId === 'object' && a.productId !== null ? a.productId._id : a.productId;
                    const prodNameStr = a.productName || a.productId?.productName || 'Product';
                    if (!invObj.items.some(it => String(it.productId) === String(prodIdStr))) {
                        invObj.items.push({
                            productId: prodIdStr,
                            productName: prodNameStr
                        });
                    }
                }
            });

            assetInvoicesMap.forEach(invObj => {
                combinedInvoices.push(invObj);
            });

            setInvoices(combinedInvoices);
            return combinedInvoices;
        } catch (err) {
            console.error('Error fetching combined customer invoices:', err);
            setInvoices([]);
            return [];
        }
    };

    // Fetch customer invoices when customer is selected in creation form
    useEffect(() => {
        if (formData.customerId) {
            fetchCustomerInvoicesAndSalesInvoices(formData.customerId, serialBranchParams(serialBranch));
            csmService.getCustomerContacts({ customerId: formData.customerId, ...serialBranchParams(serialBranch) })
                .then(res => setCustomerContacts(Array.isArray(res?.data) ? res.data : (res?.data?.data || [])))
                .catch(err => {
                    console.error('Error fetching customer contacts:', err);
                    setCustomerContacts([]);
                });
        } else {
            setInvoices([]);
            setCustomerContacts([]);
        }
    }, [formData.customerId, serialBranch]);

    // Fetch assets dynamically when customer or product changes to auto-select serial number
    useEffect(() => {
        if (formData.customerId && formData.productId) {
            csmService.getAssets({ customerId: formData.customerId, productId: formData.productId })
                .then(res => {
                    const fetchedAssets = Array.isArray(res?.data) ? res.data : (Array.isArray(res?.data?.data) ? res.data.data : []);
                    setAssets(prev => {
                        const safePrev = Array.isArray(prev) ? prev : [];
                        const existingIds = new Set(safePrev.map(a => a._id));
                        const newAssets = fetchedAssets.filter(a => !existingIds.has(a._id));
                        return [...safePrev, ...newAssets];
                    });
                    
                    if (fetchedAssets.length > 0) {
                        // The first asset is only a default for an empty form. A serial already
                        // on the form (searched or typed) keeps its own Asset Information.
                        const { assetId, serialNumber } = latestFormRef.current;
                        if (assetId || (serialNumber && serialNumber !== generatedSerial) || lookupInFlightRef.current) return;

                        const firstAsset = fetchedAssets[0];
                        setFormData(prev => {
                            if (!prev.assetId) {
                                return { ...prev, assetId: firstAsset._id, serialNumber: firstAsset.serialNumber || '' };
                            }
                            return prev;
                        });
                        setGeneratedSerial('');

                        csmService.getAssetSummary({ assetId: firstAsset._id })
                            .then(summaryRes => {
                                if (isStaleSummary(firstAsset._id)) return;
                                setAssetSummary(summaryRes.data);
                                const hasCoverage = summaryRes.data.warranty?.status === 'Active' || summaryRes.data.amc?.status === 'Active';
                                if (!hasCoverage) {
                                    const medPriority = priorities.find(p => p.name?.toLowerCase() === 'medium');
                                    if (medPriority) {
                                        setFormData(prev => ({ ...prev, priorityId: medPriority._id }));
                                    }
                                }
                            })
                            .catch(err => console.error('Error fetching asset summary:', err));
                    } else {
                        // Generate a serial number if no assets exist
                        setFormData(prev => {
                            if (!prev.assetId && !prev.serialNumber && !generatedSerial) {
                                const selectedProd = products.find(p => p._id === formData.productId);
                                const prodCode = selectedProd?.productCode || 'PROD';
                                const randomNum = Math.floor(1000 + Math.random() * 9000);
                                const tempSN = `SN-${prodCode.replace(/\s+/g, '')}-${randomNum}`;
                                setGeneratedSerial(tempSN);
                                return { ...prev, serialNumber: tempSN };
                            }
                            return prev;
                        });
                    }
                })
                .catch(err => console.error('Error fetching assets dynamically:', err));
        }
    }, [formData.customerId, formData.productId, priorities, products, generatedSerial]);

    const handleCustomerChange = (customerId) => {
        const selectedCust = customers.find(c => c._id === customerId);
        setFormData(prev => ({
            ...prev,
            customerId,
            contactId: '',
            contactName: '',
            contactDesignationId: '',
            contactDesignation: '',
            contactPhone: selectedCust ? (selectedCust.mobile || '') : '',
            contactEmail: selectedCust ? (selectedCust.email || '') : '',
            pincode: selectedCust?.billingAddress?.pincode || '',
            invoiceId: '',
            productId: '',
            assetId: '',
            serialNumber: ''
        }));
        setAssetSummary(null);
        setShowAllProducts(false);
        setGeneratedSerial('');
    };

    const handleManualCustomerChange = async (customerId) => {
        const selectedCust = customers.find(c => c._id === customerId);
        setManualFormData(prev => ({
            ...prev,
            customerId,
            customerName: selectedCust ? (selectedCust.companyName || selectedCust.customerName || '') : '',
            contactName: '',
            contactPhone: selectedCust ? (selectedCust.mobile || '') : '',
            contactEmail: selectedCust ? (selectedCust.email || '') : '',
            pincode: selectedCust?.billingAddress?.pincode || ''
        }));
        
        if (customerId) {
            try {
                const contactsRes = await csmService.getCustomerContacts({ customerId });
                const contacts = contactsRes.data || [];
                const primaryContact = contacts.find(c => c.isPrimary) || contacts[0];
                if (primaryContact) {
                    setManualFormData(prev => ({
                        ...prev,
                        contactName: primaryContact.contactName || '',
                        contactPhone: primaryContact.mobileNo || '',
                        contactEmail: primaryContact.email || ''
                    }));
                }
            } catch (err) {
                console.error('Error fetching contacts for manual customer:', err);
            }
        }
    };

    const handleSerialChange = (assetId) => {
        if (!assetId) {
            setFormData(prev => ({
                ...prev,
                assetId: '',
                serialNumber: ''
            }));
            setAssetSummary(null);
            return;
        }

        const safeAssets = Array.isArray(assets) ? assets : [];
        const selectedAsset = safeAssets.find(a => a._id === assetId);
        if (!selectedAsset) return;

        setFormData(prev => ({
            ...prev,
            assetId,
            customerId: selectedAsset.customerId?._id || prev.customerId,
            productId: selectedAsset.productId?._id || prev.productId,
            serialNumber: selectedAsset.serialNumber || ''
        }));

        // Fetch asset summary
        csmService.getAssetSummary({ assetId })
            .then(res => {
                setAssetSummary(res.data);
                // Priority rule: if warranty and AMC are both expired, suggest Medium
                const hasCoverage = res.data.warranty?.status === 'Active' || res.data.amc?.status === 'Active';
                if (!hasCoverage) {
                    const medPriority = priorities.find(p => p.name?.toLowerCase() === 'medium');
                    if (medPriority) {
                        setFormData(prev => ({ ...prev, priorityId: medPriority._id }));
                    }
                }
            })
            .catch(err => {
                console.error('Error fetching asset summary:', err);
                setAssetSummary(null);
            });
    };

    const handleProductChange = (productId) => {
        if (!productId) {
            setFormData(prev => ({
                ...prev,
                productId: '',
                assetId: '',
                serialNumber: '',
                mgr4Category: '',
                problemId: '',
                problemName: ''
            }));
            setAssetSummary(null);
            setGeneratedSerial('');
            return;
        }

        const selectedProd = products.find(p => p._id === productId);
        let mgr4Val = '';
        if (selectedProd && selectedProd.mgr4) {
            if (typeof selectedProd.mgr4 === 'object' && selectedProd.mgr4 !== null) {
                if (selectedProd.mgr4.code && selectedProd.mgr4.description && selectedProd.mgr4.code.toLowerCase() !== selectedProd.mgr4.description.toLowerCase()) {
                    mgr4Val = `${selectedProd.mgr4.code} - ${selectedProd.mgr4.description}`;
                } else {
                    mgr4Val = selectedProd.mgr4.code || selectedProd.mgr4.description || '';
                }
            } else {
                mgr4Val = String(selectedProd.mgr4);
            }
        }

        // Find if there is any matching asset for this product & customer
        const safeAssets = Array.isArray(assets) ? assets : [];
        const matchingAssets = safeAssets.filter(a => 
            a.customerId?._id === formData.customerId && 
            a.productId?._id === productId
        );
        
        const autoAsset = matchingAssets.length > 0 ? matchingAssets[0] : null;
        
        setFormData(prev => ({
            ...prev,
            productId,
            mgr4Category: mgr4Val || prev.mgr4Category || '',
            assetId: autoAsset ? autoAsset._id : '',
            serialNumber: autoAsset ? autoAsset.serialNumber : '',
            problemId: '',
            problemName: ''
        }));

        fetchProblems({ productId, mgr4Category: mgr4Val });
        
        if (autoAsset) {
            setGeneratedSerial('');
            // Fetch asset summary
            csmService.getAssetSummary({ assetId: autoAsset._id })
                .then(res => {
                    if (isStaleSummary(autoAsset._id)) return;
                    setAssetSummary(res.data);
                    const hasCoverage = res.data.warranty?.status === 'Active' || res.data.amc?.status === 'Active';
                    if (!hasCoverage) {
                        const medPriority = priorities.find(p => p.name?.toLowerCase() === 'medium');
                        if (medPriority) {
                            setFormData(prev => ({ ...prev, priorityId: medPriority._id }));
                        }
                    }
                })
                .catch(err => {
                    console.error('Error fetching asset summary:', err);
                    if (isStaleSummary(autoAsset._id)) return;
                    setAssetSummary(null);
                });
        } else {
            setAssetSummary(null);
            const prodCode = selectedProd?.productCode || 'PROD';
            const randomNum = Math.floor(1000 + Math.random() * 9000);
            const tempSN = `SN-${prodCode.replace(/\s+/g, '')}-${randomNum}`;
            setGeneratedSerial(tempSN);
            setFormData(prev => ({ ...prev, serialNumber: tempSN }));
        }
    };

    const handleProblemChange = (problemId) => {
        const selectedProb = problems.find(p => p._id === problemId);
        setFormData(prev => ({
            ...prev,
            problemId,
            problemName: selectedProb ? selectedProb.name : '',
            issueTitle: prev.issueTitle ? prev.issueTitle : (selectedProb ? selectedProb.name : '')
        }));
    };

    const handleSubjectChange = (subjectVal) => {
        setFormData(prev => {
            const nextData = { ...prev, issueTitle: subjectVal };
            const subjectLower = subjectVal.toLowerCase();
            const highPriorityKeywords = ['crashed', 'down', 'not working', 'critical', 'stopped', 'broken', 'failure', 'error 500', 'out of service'];
            
            const hasHighKeyword = highPriorityKeywords.some(kw => subjectLower.includes(kw));
            if (hasHighKeyword) {
                const highPriority = priorities.find(p => p.name?.toLowerCase() === 'high' || p.name?.toLowerCase() === 'critical');
                if (highPriority) {
                    nextData.priorityId = highPriority._id;
                }
            }
            return nextData;
        });
    };

    const handleContactSelect = (contactId) => {
        if (!contactId) {
            setFormData(prev => ({
                ...prev,
                contactId: '',
                contactName: '',
                contactDesignationId: '',
                contactDesignation: '',
                contactPhone: '',
                contactEmail: ''
            }));
            return;
        }
        const contact = customerContacts.find(c => c._id === contactId);
        setFormData(prev => ({
            ...prev,
            contactId,
            contactName: contact?.contactName || '',
            contactDesignationId: contact?.designationId?._id || '',
            contactDesignation: contact?.designationId?.name || '',
            contactPhone: contact?.mobileNo || '',
            contactEmail: contact?.email || ''
        }));
    };

    const { isSubmitting: isSavingTicket, execute: handleCreateTicket } = useSubmitGuard(async (e) => {
        e.preventDefault();

        // Leaving the serial box starts a lookup that can still change the fields checked below
        if (lookupInFlightRef.current) {
            toast.info('Still checking the serial number. Please review the details and raise the ticket again.');
            return;
        }

        // Validation checks
        if (!formData.customerId) {
            toast.error('Customer is required');
            return;
        }
        if (!formData.productId) {
            toast.error('Product is required');
            return;
        }
        if (formData.contactPhone && !isValidMobile(formData.contactPhone)) {
            toast.error('Invalid Mobile Number. Please enter a valid 10-digit mobile number');
            return;
        }
        if (!formData.issueTitle.trim()) {
            toast.error('Subject is required');
            return;
        }
        if (!ticketBranch) {
            setTicketDetailsOpen(true);
            toast.error('Branch is required');
            return;
        }
        if (!formData.priorityId) {
            setTicketDetailsOpen(true);
            toast.error('Priority is required');
            return;
        }
        const typedPincode = String(formData.pincode || '').trim();
        if (!typedPincode && !formData.pincodeOptional) {
            toast.error('Pincode is required');
            return;
        }
        if (typedPincode && !isValidPincode(typedPincode)) {
            toast.error('Pincode must be exactly 6 numeric digits');
            return;
        }

        let assetIdToSubmit = formData.assetId;

        // If no assetId exists but we have a generatedSerial, create the asset first!
        if (!assetIdToSubmit && generatedSerial) {
            try {
                const assetRes = await csmService.createAsset({
                    customerId: formData.customerId,
                    productId: formData.productId,
                    serialNumber: generatedSerial,
                    location: 'Auto Generated'
                });
                assetIdToSubmit = assetRes.data._id;
                setAssets(prev => [...(Array.isArray(prev) ? prev : []), assetRes.data]);
            } catch (err) {
                console.error('Error creating dynamic asset:', err);
                toast.error('Failed to register auto-generated serial number.');
                return;
            }
        }

        const selectedInvObj = (Array.isArray(invoices) ? invoices : []).find(i => String(i._id) === String(formData.invoiceId) || String(i.voucherNumber) === String(formData.invoiceId));
        let finalInvoiceId = formData.invoiceId;
        let manualInvoiceNoToSubmit = formData.manualInvoiceNo || '';

        if (selectedInvObj) {
            if (selectedInvObj.isSalesUpload || !/^[0-9a-fA-F]{24}$/.test(String(formData.invoiceId || ''))) {
                finalInvoiceId = null;
                manualInvoiceNoToSubmit = selectedInvObj.voucherNumber || selectedInvObj.invoiceNumber || String(formData.invoiceId);
            } else {
                manualInvoiceNoToSubmit = selectedInvObj.voucherNumber || selectedInvObj.invoiceNumber || manualInvoiceNoToSubmit;
            }
        } else if (formData.invoiceId && !/^[0-9a-fA-F]{24}$/.test(String(formData.invoiceId))) {
            manualInvoiceNoToSubmit = String(formData.invoiceId);
            finalInvoiceId = null;
        }

        const cleanedFormData = { 
            ...formData, 
            assetId: assetIdToSubmit,
            invoiceId: finalInvoiceId,
            manualInvoiceNo: manualInvoiceNoToSubmit,
            branchId: ticketBranch
        };
        const optionalObjectIdFields = ['contactId', 'contactDesignationId', 'productId', 'assetId', 'invoiceId', 'categoryId', 'typeId', 'problemId'];
        optionalObjectIdFields.forEach(field => {
            if (!cleanedFormData[field] || !/^[0-9a-fA-F]{24}$/.test(String(cleanedFormData[field]))) {
                cleanedFormData[field] = null;
            }
        });

        // Attach uploaded images to standard ticket if present
        const allUploadedUrls = Object.values(manualImages).filter(Boolean);
        if (allUploadedUrls.length > 0) {
            const imageUrls = Object.entries(manualImages)
                .filter(([_, url]) => url !== null)
                .map(([key, url]) => ({ label: key, url }));
                
            let desc = cleanedFormData.description || '';
            if (!desc.includes('--- Uploaded Images ---')) {
                desc += '\n\n--- Uploaded Images ---';
                imageUrls.forEach(img => {
                    desc += `\n• ${img.label.toUpperCase()}: ${img.url}`;
                });
                cleanedFormData.description = desc;
            }
        }

        // Duplicate detection is done by the server, which checks every ticket in the
        // database. The list loaded here is only the current page of the register, so
        // checking against it produced false "already exists" errors on stale data.
        try {
            const ticketRes = await csmService.createTicket(cleanedFormData);
            const newTicketId = ticketRes.data?._id;

            if (newTicketId && allUploadedUrls.length > 0) {
                await csmService.addComment(newTicketId, {
                    text: 'Support ticket attachments uploaded during registration.',
                    attachments: allUploadedUrls
                });
            }

            toast.success('Support ticket generated successfully!');
            await assignNewTicket(ticketRes.data);
            // A ticket raised for another branch is shown only in that branch.
            if (ticketBranch && String(ticketBranch) !== String(activeBranchId)) {
                const raisedIn = ticketBranchOptions.branches.find(b => String(b._id) === String(ticketBranch));
                toast.info(`It was raised under ${raisedIn?.name || 'another branch'}. Switch to that branch at the top of the screen to see it.`);
            }
            applySerialBranch(null);
            setManualImages({ front: null, back: null, left: null, right: null, invoice: null });
            setShowModal(false);
            setPageView('list');
            navigate({ pathname: '/csm/tickets', search: searchParams.toString() });
            fetchTickets();
            fetchTicketCustomers();
            setGeneratedSerial('');
        } catch (error) {
            toast.error(error.response?.data?.message || 'Error generating ticket');
        }
    });

    const handleImageUpload = async (key, file) => {
        if (!file) return;
        setUploadingImage(prev => ({ ...prev, [key]: true }));
        try {
            const res = await uploadService.uploadImage(file);
            const url = res.data.imageUrl || res.data.url || res.data.path;
            if (url) {
                setManualImages(prev => ({ ...prev, [key]: url }));
                toast.success(`${key.charAt(0).toUpperCase() + key.slice(1)} image uploaded successfully`);
            } else {
                toast.error('Failed to get uploaded image URL');
            }
        } catch (error) {
            console.error('Upload error:', error);
            toast.error(error.response?.data?.message || 'Failed to upload image');
        } finally {
            setUploadingImage(prev => ({ ...prev, [key]: false }));
        }
    };

    const { isSubmitting: isSavingManualTicket, execute: handleCreateManualTicket } = useSubmitGuard(async (e) => {
        e.preventDefault();
        if (manualFormData.contactPhone && !isValidMobile(manualFormData.contactPhone)) {
            toast.error('Invalid Mobile Number. Please enter a valid 10-digit mobile number');
            return;
        }
        if (!manualFormData.pincode || !manualFormData.pincode.trim()) {
            toast.error('Pincode is required');
            return;
        }
        if (!isValidPincode(manualFormData.pincode)) {
            toast.error('Pincode must be exactly 6 numeric digits');
            return;
        }
        const missing = strictManual ? missingTicketFields(manualFormData, { typedProduct: isManualProductText }) : [];
        if (missing.length) {
            toast.error(`Fill in all the mandatory fields: ${missing.join(', ')}`);
            return;
        }
        try {
            // 1. Resolve Customer
            let customerId = '';
            if (!isManualCustomerText && manualFormData.customerId) {
                customerId = manualFormData.customerId;
            } else {
                const normCustName = manualFormData.customerName.trim();
                if (!normCustName) {
                    toast.error('Customer Name is required');
                    return;
                }

                const existingCust = customers.find(c => 
                    (c.customerName || '').toLowerCase() === normCustName.toLowerCase() || 
                    (c.companyName || '').toLowerCase() === normCustName.toLowerCase()
                );

                if (existingCust) {
                    customerId = existingCust._id;
                } else {
                    // The server adds the customer, or gives back the branch's one of that name;
                    // raising tickets is enough for it, Customer Master is not needed.
                    const newCustRes = await csmService.createTicketCustomer({
                        customerName: normCustName,
                        mobile: manualFormData.contactPhone,
                        email: manualFormData.contactEmail,
                        ...(manualSerialBranch?._id ? { branchId: String(manualSerialBranch._id) } : {})
                    });
                    customerId = newCustRes.data._id;
                    setCustomers(prev => [...prev.filter(c => c._id !== customerId), newCustRes.data]);
                }
            }

            // 2. Resolve Category (a missing one is created by the server with the ticket)
            const selectedCatName = manualFormData.category;
            const matchedCat = categories.find(c => c.name.toLowerCase() === selectedCatName.toLowerCase());
            const categoryId = matchedCat?._id || undefined;

            // 3. Resolve Priority (a missing one is created by the server with the ticket, with the
            // standard SLA hours of that tier)
            const selectedPriName = (manualFormData.priority || '').trim();
            const matchedPri = priorities.find(p => (p.name || '').toLowerCase() === selectedPriName.toLowerCase());
            const priorityId = matchedPri?._id || undefined;

            // 4. Resolve Type (a missing one is created by the server with the ticket)
            const selectedTypeName = manualFormData.type;
            const matchedType = types.find(t => t.name.toLowerCase() === selectedTypeName.toLowerCase());
            const typeId = matchedType?._id || undefined;

            // 5. Resolve Product (optional)
            let productId = (!isManualProductText && manualFormData.productId) ? manualFormData.productId : null;

            // 6. Resolve Asset (optional)
            let assetId = null;
            const cleanSerial = (manualFormData.serialNumber || '').trim();
            if (cleanSerial) {
                const safeAssets = Array.isArray(assets) ? assets : [];
                const existingAsset = safeAssets.find(a => (a.serialNumber || '').toLowerCase() === cleanSerial.toLowerCase());
                if (existingAsset) {
                    assetId = existingAsset._id;
                } else if (productId) {
                    const newAssetRes = await csmService.createAsset({
                        customerId,
                        productId,
                        serialNumber: cleanSerial,
                        location: 'Manual Register'
                    });
                    assetId = newAssetRes.data._id;
                    setAssets(prev => [...(Array.isArray(prev) ? prev : []), newAssetRes.data]);
                }
            }

            // Duplicate detection is left to the server (see note in the standard form
            // submit): the locally loaded ticket list is only one page of the register.

            // 7. Construct description with uploads
            const imageUrls = Object.entries(manualImages)
                .filter(([_, url]) => url !== null)
                .map(([key, url]) => ({ label: key, url }));
                
            let description = manualFormData.description || '';
            if (imageUrls.length > 0) {
                description += '\n\n--- Uploaded Images ---';
                imageUrls.forEach(img => {
                    description += `\n• ${img.label.toUpperCase()}: ${img.url}`;
                });
            }

            // 8. Create Ticket
            const ticketPayload = {
                customerId,
                contactName: manualFormData.contactName,
                contactPhone: manualFormData.contactPhone,
                contactEmail: manualFormData.contactEmail,
                pincode: manualFormData.pincode,
                source: manualFormData.source,
                priorityId,
                priorityName: priorityId ? undefined : selectedPriName,
                categoryId,
                categoryName: categoryId ? undefined : selectedCatName,
                typeId,
                typeName: typeId ? undefined : selectedTypeName,
                productId,
                assetId,
                // A serial number not in Invoice Bulk Upload is kept on the ticket as typed.
                ...(strictManual ? { serialNumber: cleanSerial } : {}),
                issueTitle: manualFormData.issueTitle,
                complaintTypeId: manualFormData.complaintTypeId || null,
                complaintDetail: manualFormData.complaintDetail || '',
                complaintCategory: manualFormData.complaintCategory || '',
                discomId: manualFormData.discomId || null,
                circleId: manualFormData.circleId || null,
                divisionId: manualFormData.divisionId || null,
                subDivisionId: manualFormData.subDivisionId || null,
                siteName: manualFormData.siteName || '',
                description,
                invoiceId: null,
                isManual: true,
                // A serial of another of the user's branches: raised in the serial's branch.
                ...(manualSerialBranch?._id ? { branchId: String(manualSerialBranch._id) } : {}),
                manualInvoiceNo: manualFormData.invoiceNo,
                manualInvoiceDate: manualFormData.invoiceDate || null,
                manualProductName: (!isManualProductText && manualFormData.productId)
                    ? (products.find(p => p._id === manualFormData.productId)?.productName || '')
                    : (manualFormData.customProductName || '')
            };

            const ticketRes = await csmService.createTicket(ticketPayload);
            const ticketId = ticketRes.data._id;

            // 9. If there are uploaded files, add them as comment attachments
            const allUploadedUrls = Object.values(manualImages).filter(Boolean);
            if (allUploadedUrls.length > 0) {
                await csmService.addComment(ticketId, {
                    text: 'Manual ticket attachments: Device and/or Invoice images uploaded during registration.',
                    attachments: allUploadedUrls
                });
            }

            toast.success('Manual Support ticket registered successfully!');
            await assignNewTicket(ticketRes.data);
            if (manualSerialBranch?._id && String(manualSerialBranch._id) !== String(activeBranchId)) {
                toast.info(`It was raised under ${manualSerialBranch.name}. Switch to that branch at the top of the screen to see it.`);
            }
            setManualSerialBranch(null);
            setShowManualModal(false);
            setPageView('list');
            navigate({ pathname: '/csm/tickets', search: searchParams.toString() });
            fetchTickets();
            fetchTicketCustomers();
            // The server added the priority with this ticket; list it in the pickers too.
            if (!priorityId) {
                csmService.getPriorities().then(res => setPriorities(res.data || [])).catch(() => {});
            }
            
            // Reset form
            setManualFormData({
                customerId: '',
                customerName: '',
                invoiceNo: '',
                invoiceDate: '',
                serialNumber: '',
                productId: '',
                customProductName: '',
                source: 'Phone',
                contactName: '',
                contactPhone: '',
                contactEmail: '',
                priority: 'Medium',
                category: 'Repair',
                type: 'Service',
                complaintTypeId: '',
                complaintDetail: '',
                complaintCategory: '',
                discomId: '',
                circleId: '',
                divisionId: '',
                subDivisionId: '',
                siteName: '',
                issueTitle: '',
                description: ''
            });
            setIsManualCustomerText(false);
            setIsManualProductText(false);
            setManualImages({
                front: null,
                back: null,
                left: null,
                right: null,
                invoice: null
            });

        } catch (error) {
            console.error('Error registering manual ticket:', error);
            toast.error(error.response?.data?.message || 'Failed to register manual ticket');
        }
    });

    const handleOpenManualViewModal = (ticket) => {
        setSelectedManualTicket(ticket);
        setShowManualViewModal(true);
    };

    const handleSearchSubmit = (e) => {
        e.preventDefault();
        setPage(1);
        fetchTickets();
    };

    // New Ticket: an empty standard form; with a serial number (Own Assets' Raise ticket) it is
    // looked up at once, filling the customer and product as choosing it in the form does.
    // `pincodeOptional`: raised from Serial No Transfer, where the pincode may be left empty (client, 2026-12-26)
    // and the priority starts at Medium (client, 2026-12-28).
    const openNewTicket = (serialNumber = '', { pincodeOptional = false } = {}) => {
        setNewTicketEngineer(null);
        setAssetInfoOpen(false);
        setTicketDetailsOpen(false);
        const defaultPriority = priorities.find(p => p.name?.toLowerCase() === (pincodeOptional ? 'medium' : 'low'));
        const form = {
            customerId: '',
            contactId: '',
            contactName: '',
            contactDesignationId: '',
            contactDesignation: '',
            contactPhone: '',
            contactEmail: '',
            priorityId: defaultPriority ? defaultPriority._id : '',
            categoryId: '',
            typeId: '',
            productId: '',
            assetId: '',
            invoiceId: '',
            complaintTypeId: '',
            complaintDetail: '',
            complaintCategory: '',
            discomId: '',
            circleId: '',
            divisionId: '',
            subDivisionId: '',
            siteName: '',
            issueTitle: '',
            description: '',
            source: 'Web Portal',
            serialNumber,
            pincodeOptional
        };
        setFormData(form);
        latestFormRef.current = form;
        applySerialBranch(null);
        setCustomerContacts([]);
        setAssetSummary(null);
        setShowAllProducts(false);
        setGeneratedSerial('');
        setPageView('standard');
        if (serialNumber) handleSerialNoLookup(serialNumber, null, true);
    };

    // Coming from Serial No Transfer the form opens before the priorities are loaded: Medium is set
    // once they are, unless a priority has been picked by then.
    const fromSerialTransfer = Boolean(formData.pincodeOptional);
    useEffect(() => {
        if (!fromSerialTransfer) return;
        const medium = priorities.find(p => p.name?.toLowerCase() === 'medium');
        if (medium) setFormData(prev => (prev.pincodeOptional && !prev.priorityId ? { ...prev, priorityId: medium._id } : prev));
    }, [fromSerialTransfer, priorities]);

    // /csm/tickets?raiseFor=<serial> (Raise ticket in Own Assets, and in Serial No Transfer with
    // &from=serial-transfer) opens New Ticket for that serial once.
    const raiseFor = searchParams.get('raiseFor') || '';
    useEffect(() => {
        if (!raiseFor) return;
        const next = new URLSearchParams(searchParams);
        next.delete('raiseFor');
        next.delete('from');
        setSearchParams(next, { replace: true });
        if (canCreate) openNewTicket(raiseFor, { pincodeOptional: searchParams.get('from') === 'serial-transfer' });
        else toast.error('You do not have permission to raise tickets.');
        // Runs for the serial in the URL only; the form functions are recreated on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [raiseFor]);

    const handleSerialNoLookup = async (serialNo, preloadedAsset = null, isExplicit = false) => {
        const cleanSN = String(serialNo || '').trim();
        if (!cleanSN && !preloadedAsset) return;
        
        const lookupKey = preloadedAsset?._id ? ('id:' + preloadedAsset._id) : ('sn:' + cleanSN.toLowerCase());
        if (lookupInFlightRef.current && lastLookedUpSNRef.current === lookupKey) return;
        if (!isExplicit && !preloadedAsset && lastLookedUpSNRef.current === lookupKey) return;

        lookupInFlightRef.current = true;
        lastLookedUpSNRef.current = lookupKey;

        try {
            const summaryParams = preloadedAsset?._id ? { assetId: preloadedAsset._id } : { serialNumber: cleanSN };
            const res = await csmService.getAssetSummary(summaryParams);
            if (!boxStillHolds(cleanSN)) return;
            const asset = res.data?.asset || preloadedAsset;
            const foundBranch = res.data?.ticketBranch || null;
            applySerialBranch(foundBranch);

            if (res.data) {
                setAssetSummary(res.data);
            }
            setGeneratedSerial('');

            if (asset) {
                serialOptionIdsRef.current = [asset.customerId?._id || asset.customerId, asset.productId?._id || asset.productId, `${asset._id}_cust`, `${asset._id}_prod`];
                let targetCustId = asset.customerId?._id || (typeof asset.customerId === 'string' ? asset.customerId : null);
                let custObj = typeof asset.customerId === 'object' && asset.customerId !== null ? asset.customerId : null;
                let targetCustName = asset.customerName || asset.customerId?.companyName || asset.customerId?.customerName || asset.customerNameStr || '';
                let custCode = asset.customerCode || asset.customerId?.externalCode || '';
                let custMobile = asset.customerMobile || asset.customerId?.mobile || '';
                let custPostal = asset.customerPostalCode || asset.customerId?.billingAddress?.pincode || asset.locationPincode || asset.pincode || '';

                if (custObj && custObj._id) {
                    setCustomers(prev => {
                        const exists = prev.some(c => String(c._id) === String(custObj._id));
                        if (!exists) {
                            return [{ _id: custObj._id, companyName: custObj.companyName || custObj.customerName, customerName: custObj.customerName || custObj.companyName, externalCode: custCode, mobile: custMobile, billingAddress: { pincode: custPostal } }, ...prev];
                        }
                        return prev;
                    });
                } else if (targetCustId && targetCustName) {
                    setCustomers(prev => {
                        const exists = prev.some(c => String(c._id) === String(targetCustId));
                        if (!exists) {
                            return [{ _id: targetCustId, companyName: targetCustName, customerName: targetCustName, externalCode: custCode, mobile: custMobile, billingAddress: { pincode: custPostal } }, ...prev];
                        }
                        return prev;
                    });
                }

                if (customers && customers.length > 0) {
                    if (targetCustId) {
                        const match = customers.find(c => String(c._id) === String(targetCustId));
                        if (match) targetCustId = match._id;
                    }
                    if (!targetCustId && targetCustName) {
                        const match = customers.find(c => (c.companyName || c.customerName || '').toLowerCase() === targetCustName.toLowerCase());
                        if (match) targetCustId = match._id;
                    }
                }

                if (!targetCustId && targetCustName) {
                    const tempCustId = asset.customerId?._id || (asset._id + '_cust');
                    const tempCustObj = {
                        _id: tempCustId,
                        companyName: targetCustName,
                        customerName: targetCustName,
                        externalCode: custCode,
                        mobile: custMobile,
                        billingAddress: { pincode: custPostal }
                    };
                    setCustomers(prev => {
                        const exists = prev.some(c => String(c._id) === String(tempCustId) || (c.companyName || c.customerName || '').toLowerCase() === targetCustName.toLowerCase());
                        if (!exists) return [tempCustObj, ...prev];
                        return prev;
                    });
                    targetCustId = tempCustId;
                }

                let targetProdId = asset.productId?._id || (typeof asset.productId === 'string' ? asset.productId : null);
                let prodObj = typeof asset.productId === 'object' && asset.productId !== null ? asset.productId : null;
                let targetProdName = asset.productName || asset.productId?.productName || '';
                let targetProdCode = asset.productCode || asset.productId?.productCode || '';

                if (prodObj && prodObj._id) {
                    setProducts(prev => mergeById(prev, [{
                        _id: prodObj._id,
                        productName: prodObj.productName || targetProdName,
                        description: prodObj.description || '',
                        productCode: prodObj.productCode || targetProdCode,
                        mgr4: prodObj.mgr4
                    }]));
                } else if (targetProdId && (targetProdName || targetProdCode)) {
                    setProducts(prev => {
                        const exists = prev.some(p => String(p._id) === String(targetProdId));
                        if (!exists) {
                            return [{ _id: targetProdId, productName: targetProdName || targetProdCode, productCode: targetProdCode }, ...prev];
                        }
                        return prev;
                    });
                }

                if (products && products.length > 0) {
                    const pCode = (asset.productCode || asset.productId?.productCode || '').toLowerCase();
                    const pName = (targetProdName || '').toLowerCase();
                    if (targetProdId) {
                        const match = products.find(p => String(p._id) === String(targetProdId));
                        if (match) targetProdId = match._id;
                    }
                    if (!targetProdId && (pCode || pName)) {
                        const match = findProductOf(products, pCode, pName);
                        if (match) targetProdId = match._id;
                    }
                }

                if (!targetProdId && (targetProdName || targetProdCode)) {
                    const tempProdId = asset.productId?._id || (asset._id + '_prod');
                    const tempProdObj = {
                        _id: tempProdId,
                        productName: targetProdName || targetProdCode || 'Product',
                        productCode: targetProdCode || ''
                    };
                    setProducts(prev => {
                        const exists = prev.some(p => String(p._id) === String(tempProdId) || (p.productCode || '').toLowerCase() === (targetProdCode || '').toLowerCase());
                        if (!exists) return [tempProdObj, ...prev];
                        return prev;
                    });
                    targetProdId = tempProdId;
                }
                
                let invList = [];
                let contactsList = [];

                if (targetCustId) {
                    invList = await fetchCustomerInvoicesAndSalesInvoices(targetCustId, serialBranchParams(foundBranch));
                    try {
                        const contactsRes = await csmService.getCustomerContacts({ customerId: targetCustId, ...serialBranchParams(foundBranch) });
                        contactsList = contactsRes.data || [];
                        setCustomerContacts(contactsList);
                    } catch (e) {
                        console.error('Contacts fetch error:', e);
                    }
                }
                
                // Derive MGR4 category. The Product Master is the source of truth, so the
                // linked product's MGR4 wins; the asset's own value is only a fallback for
                // records whose product could not be resolved.
                let mgr4Val = '';
                if (asset.productId && typeof asset.productId === 'object' && asset.productId.mgr4) {
                    mgr4Val = typeof asset.productId.mgr4 === 'object'
                        ? (asset.productId.mgr4.code || asset.productId.mgr4.description || '')
                        : String(asset.productId.mgr4);
                }
                if (!mgr4Val && asset.mgr4) {
                    if (typeof asset.mgr4 === 'object' && asset.mgr4 !== null) {
                        mgr4Val = asset.mgr4.code || asset.mgr4.description || '';
                    } else {
                        mgr4Val = String(asset.mgr4);
                    }
                }
                if (!mgr4Val && targetProdId) {
                    const pMatch = products.find(p => String(p._id) === String(targetProdId));
                    if (pMatch && pMatch.mgr4) {
                        mgr4Val = typeof pMatch.mgr4 === 'object' 
                            ? (pMatch.mgr4.code || pMatch.mgr4.description || '') 
                            : String(pMatch.mgr4);
                    }
                }

                if (!boxStillHolds(cleanSN)) return;

                // Autofill
                setFormData(prev => {
                    const custPincode = asset.customerPostalCode || asset.customerId?.billingAddress?.pincode || asset.pincode || asset.locationPincode || prev.pincode || '';
                    const targetInvoiceNo = String(asset.invoiceNumber || asset.invoiceRef || asset.invoiceId?.voucherNumber || asset.invoiceId?.invoiceNumber || '').trim();
                    let matchedInvoice = asset.invoiceId?._id || (typeof asset.invoiceId === 'string' ? asset.invoiceId : '');

                    if (!matchedInvoice && targetInvoiceNo && invList.length > 0) {
                        const invMatch = invList.find(i => 
                            String(i.voucherNumber || i.invoiceNumber || '').trim().toLowerCase() === targetInvoiceNo.toLowerCase() ||
                            String(i._id) === targetInvoiceNo
                        );
                        if (invMatch) {
                            matchedInvoice = invMatch._id;
                        }
                    }
                    // A serial without an invoice of its own is not linked to another invoice of the
                    // customer, which offered that invoice's products (client, 2026-12-29).

                    const nextData = {
                        ...prev,
                        customerId: targetCustId || prev.customerId || '',
                        // Never the product of the serial looked up before this one.
                        productId: targetProdId || '',
                        assetId: asset._id || '',
                        serialNumber: asset.serialNumber || cleanSN,
                        pincode: custPincode,
                        invoiceId: matchedInvoice || '',
                        manualInvoiceNo: targetInvoiceNo || '',
                        mgr4Category: mgr4Val || prev.mgr4Category || ''
                    };
                    
                    if (contactsList.length > 0) {
                        const primaryContact = contactsList.find(c => c.isPrimary) || contactsList[0];
                        if (primaryContact) {
                            nextData.contactId = primaryContact._id;
                            nextData.contactName = primaryContact.contactName || '';
                            nextData.contactDesignationId = primaryContact.designationId?._id || '';
                            nextData.contactDesignation = primaryContact.designationId?.name || '';
                            nextData.contactPhone = primaryContact.mobileNo || asset.customerMobile || '';
                            nextData.contactEmail = primaryContact.email || '';
                        }
                    } else {
                        if ((asset.customerMobile || asset.customerId?.mobile) && !nextData.contactPhone) {
                            nextData.contactPhone = asset.customerMobile || asset.customerId?.mobile;
                        }
                        if (asset.customerId?.email && !nextData.contactEmail) {
                            nextData.contactEmail = asset.customerId.email;
                        }
                    }
                    
                    return nextData;
                });

                fetchProblems({ productId: targetProdId || '', mgr4Category: mgr4Val || '' });
                
                toast.success(`Asset found! Auto-filled details for Serial No: ${asset.serialNumber || cleanSN}`, { toastId: 'serial-autofill' });
                serialBranchNotice(asset.serialNumber || cleanSN, foundBranch);
                if (res.data) {
                    const hasCoverage = res.data.warranty?.status === 'Active' || res.data.amc?.status === 'Active';
                    if (!hasCoverage) {
                        const medPriority = priorities.find(p => p.name?.toLowerCase() === 'medium');
                        if (medPriority) {
                            setFormData(prev => ({ ...prev, priorityId: medPriority._id }));
                        }
                    }
                }
            } else {
                toast.info('No matching serial number found in Master or Transaction data. Continuing with manual entry.');
            }
        } catch (err) {
            if (err.response?.status === 404) {
                applySerialBranch(null);
                toast.info('No matching serial number found in Master or Transaction data. Continuing with manual entry.');
            } else {
                console.error('Error looking up serial number:', err);
                toast.error(err.response?.data?.message || 'Failed to lookup serial number');
            }
        } finally {
            lookupInFlightRef.current = false;
        }
    };

    const exportToExcel = async () => {
        setLoading(true);
        try {
            // Every ticket the register shows (same tab, search and filters), fetched page by page:
            // the server sends at most 100 tickets per request.
            const exportTickets = [];
            for (let exportPage = 1, pages = 1; exportPage <= pages && exportPage <= EXPORT_MAX_PAGES; exportPage += 1) {
                const res = await csmService.getTickets({ ...ticketListParams(), page: exportPage, limit: 100 });
                exportTickets.push(...(res.data?.data || []));
                pages = res.data?.pagination?.pages || 1;
            }
            if (!exportTickets.length) {
                toast.info('No tickets found to export');
                return;
            }

            const exportData = exportTickets.map((t) => ({
                'Ticket No': t.ticketNo || '',
                'Customer Name': t.customerId?.companyName || t.customerId?.customerName || '',
                'Customer Email': t.customerId?.email || '',
                'Customer Phone': t.customerId?.mobile || '',
                'Contact Person': t.contactName || '',
                'Contact Phone *': t.contactPhone || '',
                'Alternate Mobile Number': t.contactAlternatePhone || '',
                'Contact Email': t.contactEmail || '',
                'Product Name': t.productId?.productName || '',
                'Product Code': t.productId?.productCode || '',
                'Serial No': t.assetId?.serialNumber || t.serialNumber || '',
                'MGR4 Category': t.mgr4Category || '',
                'Problem Name': t.problemName || '',
                'Type of Complaint': t.complaintType || '',
                'Details of Complaint': t.complaintDetail || '',
                'Discom': t.discomName || '',
                'Circle': t.circleName || '',
                'Division': t.divisionName || '',
                'Sub Division': t.subDivisionName || '',
                'Site Name': t.siteName || '',
                'Complaint Category': t.complaintCategory || '',
                'Subject': t.issueTitle || '',
                'Description': t.description || '',
                'Priority': t.priorityId?.name || '',
                'Status': t.status || '',
                'Source': t.source || '',
                'Issue Date': formatDate(t.createdAt, ''),
                'Resolved Date': formatDate(t.resolvedAt, ''),
                'Created By': t.createdBy?.name || '',
                'Assigned Engineer': ticketAssignees(t).join(', ') || 'Unassigned'
            }));

            // SheetJS (~1.2 MB) is fetched only when the user actually exports.
            const XLSX = await import('xlsx');
            const ws = XLSX.utils.json_to_sheet(exportData);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, 'Tickets');
            XLSX.writeFile(wb, `Support_Tickets_${new Date().toISOString().slice(0, 10)}.xlsx`);
            toast.success('Export completed successfully');
        } catch (err) {
            console.error('Export tickets error:', err);
            toast.error('Failed to export tickets');
        } finally {
            setLoading(false);
        }
    };

    const handleDownloadTemplate = async () => {
        try {
            const blobRes = await importService.getTicketTemplate();
            const url = window.URL.createObjectURL(new Blob([blobRes.data]));
            const link = document.createElement('a');
            link.href = url;
            link.setAttribute('download', `ticket_import_template.xlsx`);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            toast.success('Ticket template downloaded successfully!');
        } catch (error) {
            console.error('Error downloading template:', error);
            toast.error('Failed to download Excel template.');
        }
    };

    const handleOpenMiniMaster = (type) => {
        setMiniMasterFormData({
            name: '',
            description: '',
            responseSlaHours: '1',
            resolutionSlaHours: '4',
            color: '#0d9488'
        });
        setMiniMasterSearch('');
        setEditingItemId(null);
        setActiveMiniMaster(type);
    };

    const handleDeleteMiniMaster = async (id) => {
        if (!window.confirm('Are you sure you want to delete this item?')) return;
        try {
            if (activeMiniMaster === 'source') {
                await csmService.deleteSource(id);
                toast.success('Source deleted');
                const res = await csmService.getSources();
                setSources(res.data || []);
                setFormData(prev => ({ ...prev, source: prev.source === id ? '' : prev.source }));
            } else if (activeMiniMaster === 'category') {
                await csmService.deleteCategory(id);
                toast.success('Category deleted');
                const res = await csmService.getCategories();
                setCategories(res.data || []);
                setFormData(prev => ({ ...prev, categoryId: prev.categoryId === id ? '' : prev.categoryId }));
            } else if (activeMiniMaster === 'type') {
                await csmService.deleteType(id);
                toast.success('Ticket type deleted');
                const res = await csmService.getTypes();
                setTypes(res.data || []);
                setFormData(prev => ({ ...prev, typeId: prev.typeId === id ? '' : prev.typeId }));
            } else if (activeMiniMaster === 'priority') {
                await csmService.deletePriority(id);
                toast.success('Priority deleted');
                const res = await csmService.getPriorities();
                setPriorities(res.data || []);
                setFormData(prev => ({ ...prev, priorityId: prev.priorityId === id ? '' : prev.priorityId }));
            } else if (activeMiniMaster === 'designation') {
                await csmService.deleteDesignation(id);
                toast.success('Designation deleted');
                const res = await csmService.getDesignations();
                setDesignations(res.data || []);
                setFormData(prev => ({
                    ...prev,
                    contactDesignationId: prev.contactDesignationId === id ? '' : prev.contactDesignationId,
                    contactDesignation: prev.contactDesignationId === id ? '' : prev.contactDesignation
                }));
            }
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to delete');
        }
    };

    const handleStartEditMiniMaster = (item) => {
        setEditingItemId(item._id);
        setEditingItemFormData({
            name: item.name || '',
            description: item.description || '',
            responseSlaHours: item.responseSlaHours || '1',
            resolutionSlaHours: item.resolutionSlaHours || '4',
            color: item.color || '#0d9488'
        });
    };

    const handleSaveEditMiniMaster = async (e, id) => {
        e.preventDefault();
        try {
            if (activeMiniMaster === 'source') {
                await csmService.updateSource(id, { name: editingItemFormData.name });
                toast.success('Source updated');
                const res = await csmService.getSources();
                setSources(res.data || []);
            } else if (activeMiniMaster === 'category') {
                await csmService.updateCategory(id, {
                    name: editingItemFormData.name,
                    description: editingItemFormData.description
                });
                toast.success('Category updated');
                const res = await csmService.getCategories();
                setCategories(res.data || []);
            } else if (activeMiniMaster === 'type') {
                await csmService.updateType(id, {
                    name: editingItemFormData.name,
                    description: editingItemFormData.description
                });
                toast.success('Ticket type updated');
                const res = await csmService.getTypes();
                setTypes(res.data || []);
            } else if (activeMiniMaster === 'priority') {
                await csmService.updatePriority(id, {
                    name: editingItemFormData.name,
                    responseSlaHours: Number(editingItemFormData.responseSlaHours),
                    resolutionSlaHours: Number(editingItemFormData.resolutionSlaHours),
                    color: editingItemFormData.color
                });
                toast.success('Priority updated');
                const res = await csmService.getPriorities();
                setPriorities(res.data || []);
            } else if (activeMiniMaster === 'designation') {
                await csmService.updateDesignation(id, {
                    name: editingItemFormData.name,
                    description: editingItemFormData.description
                });
                toast.success('Designation updated');
                const res = await csmService.getDesignations();
                setDesignations(res.data || []);
            }
            setEditingItemId(null);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to update');
        }
    };

    const handleSelectMiniMasterItem = (item) => {
        if (showManualModal) {
            if (activeMiniMaster === 'source') {
                setManualFormData(prev => ({ ...prev, source: item.name }));
            } else if (activeMiniMaster === 'category') {
                setManualFormData(prev => ({ ...prev, category: item.name }));
            } else if (activeMiniMaster === 'type') {
                setManualFormData(prev => ({ ...prev, type: item.name }));
            } else if (activeMiniMaster === 'priority') {
                setManualFormData(prev => ({ ...prev, priority: item.name }));
            }
        } else {
            if (activeMiniMaster === 'source') {
                setFormData(prev => ({ ...prev, source: item.name }));
            } else if (activeMiniMaster === 'category') {
                setFormData(prev => ({ ...prev, categoryId: item._id }));
            } else if (activeMiniMaster === 'type') {
                setFormData(prev => ({ ...prev, typeId: item._id }));
            } else if (activeMiniMaster === 'priority') {
                setFormData(prev => ({ ...prev, priorityId: item._id }));
            } else if (activeMiniMaster === 'designation') {
                setFormData(prev => ({
                    ...prev,
                    contactDesignationId: item._id,
                    contactDesignation: item.name
                }));
            }
        }
        setActiveMiniMaster(null);
    };

    const handleCreateCustomerContact = async (e) => {
        e.preventDefault();
        const targetCustId = (typeof formData.customerId === 'object' 
            ? (formData.customerId._id || formData.customerId.id) 
            : formData.customerId) 
            || (typeof manualFormData.customerId === 'object' 
                ? (manualFormData.customerId._id || manualFormData.customerId.id) 
                : manualFormData.customerId) 
            || '';

        if (!targetCustId) {
            toast.error('Select a customer first');
            return;
        }

        const cleanMobile = sanitizePhoneNumber(contactFormData.mobileNo);
        if (contactFormData.mobileNo && (!cleanMobile || cleanMobile.length !== 10 || !/^\d{10}$/.test(cleanMobile))) {
            toast.error('Please enter a valid 10-digit mobile number.');
            return;
        }

        try {
            const res = await csmService.createCustomerContact({
                customerId: targetCustId,
                ...contactFormData,
                mobileNo: cleanMobile || contactFormData.mobileNo || ''
            });

            const contactsRes = await csmService.getCustomerContacts({ customerId: targetCustId });
            let fetchedList = Array.isArray(contactsRes.data) ? contactsRes.data : (contactsRes.data?.data || []);
            if (res.data && res.data._id && !fetchedList.some(c => c._id === res.data._id)) {
                fetchedList = [res.data, ...fetchedList];
            }
            setCustomerContacts(fetchedList);

            // Auto-select the newly added contact
            setFormData(prev => ({
                ...prev,
                contactId: res.data._id,
                contactName: res.data.contactName || '',
                contactDesignationId: res.data.designationId?._id || (typeof res.data.designationId === 'string' ? res.data.designationId : ''),
                contactDesignation: res.data.designationId?.name || '',
                contactPhone: res.data.mobileNo || '',
                contactEmail: res.data.email || ''
            }));

            if (showManualModal) {
                setManualFormData(prev => ({
                    ...prev,
                    contactName: res.data.contactName || '',
                    contactPhone: res.data.mobileNo || '',
                    contactEmail: res.data.email || ''
                }));
            }

            setShowContactModal(false);
            setContactFormData({
                contactName: '',
                designationId: '',
                mobileNo: '',
                email: '',
                isPrimary: false
            });
            toast.success('Customer contact added successfully');
        } catch (error) {
            console.error('Failed to add customer contact:', error);
            toast.error(error.response?.data?.message || 'Failed to add customer contact');
        }
    };

    const handleCreateMiniMaster = async (e) => {
        e.preventDefault();
        try {
            let res;
            if (activeMiniMaster === 'source') {
                res = await csmService.createSource({ name: miniMasterFormData.name });
                toast.success('Ticket source added!');
                const srcRes = await csmService.getSources();
                setSources(srcRes.data || []);
                if (showManualModal) {
                    setManualFormData(prev => ({ ...prev, source: miniMasterFormData.name }));
                } else {
                    setFormData(prev => ({ ...prev, source: miniMasterFormData.name }));
                }
            } else if (activeMiniMaster === 'category') {
                res = await csmService.createCategory({
                    name: miniMasterFormData.name,
                    description: miniMasterFormData.description
                });
                toast.success('Category added!');
                const catRes = await csmService.getCategories();
                setCategories(catRes.data || []);
                if (showManualModal) {
                    setManualFormData(prev => ({ ...prev, category: res.data.name }));
                } else {
                    setFormData(prev => ({ ...prev, categoryId: res.data._id }));
                }
            } else if (activeMiniMaster === 'type') {
                res = await csmService.createType({
                    name: miniMasterFormData.name,
                    description: miniMasterFormData.description
                });
                toast.success('Ticket type added!');
                const typRes = await csmService.getTypes();
                setTypes(typRes.data || []);
                if (showManualModal) {
                    setManualFormData(prev => ({ ...prev, type: res.data.name }));
                } else {
                    setFormData(prev => ({ ...prev, typeId: res.data._id }));
                }
            } else if (activeMiniMaster === 'priority') {
                res = await csmService.createPriority({
                    name: miniMasterFormData.name,
                    responseSlaHours: Number(miniMasterFormData.responseSlaHours),
                    resolutionSlaHours: Number(miniMasterFormData.resolutionSlaHours),
                    color: miniMasterFormData.color
                });
                toast.success('Priority tier added!');
                const priRes = await csmService.getPriorities();
                setPriorities(priRes.data || []);
                if (showManualModal) {
                    setManualFormData(prev => ({ ...prev, priority: res.data.name }));
                } else {
                    setFormData(prev => ({ ...prev, priorityId: res.data._id }));
                }
            } else if (activeMiniMaster === 'designation') {
                res = await csmService.createDesignation({
                    name: miniMasterFormData.name,
                    description: miniMasterFormData.description
                });
                toast.success('Designation added!');
                const desRes = await csmService.getDesignations();
                setDesignations(desRes.data || []);
                setFormData(prev => ({
                    ...prev,
                    contactDesignationId: res.data._id,
                    contactDesignation: res.data.name
                }));
            }
            setActiveMiniMaster(null);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to add item');
        }
    };

    // Dropdown Quick Actions (Add / Edit / Delete directly from SearchableSelect dropdowns)
    const handleAddSourceDropdown = async (name) => {
        try {
            const res = await csmService.createSource({ name });
            toast.success('Ticket source added!');
            const srcRes = await csmService.getSources();
            setSources(srcRes.data || []);
            setFormData(prev => ({ ...prev, source: name }));
            if (showManualModal) setManualFormData(prev => ({ ...prev, source: name }));
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to add source');
        }
    };

    const handleEditSourceDropdown = async (option) => {
        const item = sources.find(s => s._id === (option.id || option._id) || s.name === (option.value || option.label));
        if (item) {
            const newName = window.prompt("Edit Ticket Source Name:", item.name);
            if (newName && newName.trim() && newName.trim() !== item.name) {
                try {
                    await csmService.updateSource(item._id, { name: newName.trim() });
                    toast.success('Source updated!');
                    const res = await csmService.getSources();
                    setSources(res.data || []);
                    if (formData.source === item.name) {
                        setFormData(prev => ({ ...prev, source: newName.trim() }));
                    }
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to update source');
                }
            }
        }
    };

    const handleDeleteSourceDropdown = async (option) => {
        const item = sources.find(s => s._id === (option.id || option._id) || s.name === (option.value || option.label));
        if (item) {
            if (window.confirm(`Are you sure you want to delete source "${item.name}"?`)) {
                try {
                    await csmService.deleteSource(item._id);
                    toast.success('Source deleted!');
                    const res = await csmService.getSources();
                    setSources(res.data || []);
                    if (formData.source === item.name) {
                        setFormData(prev => ({ ...prev, source: '' }));
                    }
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to delete source');
                }
            }
        }
    };

    const handleAddDesignationDropdown = async (name) => {
        try {
            const res = await csmService.createDesignation({ name });
            toast.success('Designation added!');
            const desRes = await csmService.getDesignations();
            setDesignations(desRes.data || []);
            setFormData(prev => ({
                ...prev,
                contactDesignationId: res.data._id,
                contactDesignation: res.data.name
            }));
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to add designation');
        }
    };

    const handleEditDesignationDropdown = async (option) => {
        const item = designations.find(d => d._id === (option.id || option._id || option.value));
        if (item) {
            const newName = window.prompt("Edit Designation Name:", item.name);
            if (newName && newName.trim() && newName.trim() !== item.name) {
                try {
                    await csmService.updateDesignation(item._id, { name: newName.trim() });
                    toast.success('Designation updated!');
                    const desRes = await csmService.getDesignations();
                    setDesignations(desRes.data || []);
                    if (formData.contactDesignationId === item._id) {
                        setFormData(prev => ({ ...prev, contactDesignation: newName.trim() }));
                    }
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to update designation');
                }
            }
        }
    };

    const handleDeleteDesignationDropdown = async (option) => {
        const item = designations.find(d => d._id === (option.id || option._id || option.value));
        if (item) {
            if (window.confirm(`Are you sure you want to delete designation "${item.name}"?`)) {
                try {
                    await csmService.deleteDesignation(item._id);
                    toast.success('Designation deleted!');
                    const desRes = await csmService.getDesignations();
                    setDesignations(desRes.data || []);
                    if (formData.contactDesignationId === item._id) {
                        setFormData(prev => ({ ...prev, contactDesignationId: '', contactDesignation: '' }));
                    }
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to delete designation');
                }
            }
        }
    };

    const handleAddPriorityDropdown = async (name) => {
        try {
            const res = await csmService.createPriority({
                name,
                responseSlaHours: 1,
                resolutionSlaHours: 4,
                color: '#0d9488'
            });
            toast.success('Priority added!');
            const priRes = await csmService.getPriorities();
            setPriorities(priRes.data || []);
            setFormData(prev => ({ ...prev, priorityId: res.data._id }));
            if (showManualModal) setManualFormData(prev => ({ ...prev, priority: name }));
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to add priority');
        }
    };

    const handleEditPriorityDropdown = async (option) => {
        const item = priorities.find(p => p._id === (option.id || option._id || option.value) || p.name === option.label);
        if (item) {
            const newName = window.prompt("Edit Priority Name:", item.name);
            if (newName && newName.trim() && newName.trim() !== item.name) {
                try {
                    await csmService.updatePriority(item._id, { name: newName.trim() });
                    toast.success('Priority updated!');
                    const priRes = await csmService.getPriorities();
                    setPriorities(priRes.data || []);
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to update priority');
                }
            }
        }
    };

    const handleDeletePriorityDropdown = async (option) => {
        const item = priorities.find(p => p._id === (option.id || option._id || option.value) || p.name === option.label);
        if (item) {
            if (window.confirm(`Are you sure you want to delete priority "${item.name}"?`)) {
                try {
                    await csmService.deletePriority(item._id);
                    toast.success('Priority deleted!');
                    const priRes = await csmService.getPriorities();
                    setPriorities(priRes.data || []);
                    if (formData.priorityId === item._id) {
                        setFormData(prev => ({ ...prev, priorityId: '' }));
                    }
                } catch (error) {
                    toast.error(error.response?.data?.message || 'Failed to delete priority');
                }
            }
        }
    };

    const handleAddProblemDropdown = async (name) => {
        try {
            const res = await csmService.createProblem({
                name,
                mgr4Category: formData.mgr4Category || '',
                productId: formData.productId || undefined,
                description: name
            });
            toast.success('Problem added!');
            fetchProblems({ productId: formData.productId, mgr4Category: formData.mgr4Category });
            setFormData(prev => ({ ...prev, problemId: res.data._id }));
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to add problem');
        }
    };

    const handleEditProblemDropdown = async (option) => {
        const item = problems.find(p => p._id === (option.id || option._id || option.value));
        if (item) {
            const newTitle = window.prompt('Edit Problem Title:', item.name);
            if (newTitle && newTitle.trim() && newTitle.trim() !== item.name) {
                try {
                    await csmService.updateProblem(item._id, { name: newTitle.trim() });
                    toast.success('Problem updated!');
                    fetchProblems({ productId: formData.productId, mgr4Category: formData.mgr4Category });
                } catch (err) {
                    toast.error(err.response?.data?.message || 'Failed to update problem');
                }
            }
        }
    };

    const handleDeleteProblemDropdown = async (option) => {
        const item = problems.find(p => p._id === (option.id || option._id || option.value));
        if (item) {
            if (window.confirm(`Are you sure you want to delete problem "${item.name}"?`)) {
                try {
                    await csmService.deleteProblem(item._id);
                    toast.success('Problem deleted!');
                    fetchProblems({ productId: formData.productId, mgr4Category: formData.mgr4Category });
                    if (formData.problemId === item._id) {
                        setFormData(prev => ({ ...prev, problemId: '' }));
                    }
                } catch (err) {
                    toast.error(err.response?.data?.message || 'Failed to delete problem');
                }
            }
        }
    };

    const selectedPriorityInfo = priorities.find(p => p._id === formData.priorityId);

    return (
        <div className="p-6 space-y-6 max-w-7xl mx-auto animate-fade-in-up">
            {/* Header */}
            {pageView === 'list' && (<>
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-black tracking-tight text-slate-900 font-outfit uppercase">
                        Support Tickets Register
                    </h1>
                    <p className="text-slate-500 font-semibold text-sm">
                        Create, track, and manage customer service cases.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    {canCreate && (
                        <button
                            onClick={() => openNewTicket()}
                            className="flex items-center gap-2 px-6 py-4 bg-primary-600 hover:bg-primary-700 text-white font-black uppercase text-[10px] tracking-widest rounded-2xl transition-all shadow-lg shadow-primary-600/20 active:scale-95 self-start md:self-auto"
                        >
                            <MdAdd size={18} />
                            New Ticket
                        </button>
                    )}

                    <button
                        onClick={exportToExcel}
                        className="flex items-center gap-2 px-5 py-4 bg-white hover:bg-slate-50 text-slate-700 font-black uppercase text-[10px] tracking-widest rounded-2xl transition-all border border-slate-200 shadow-sm active:scale-95"
                    >
                        <MdFileDownload size={18} />
                        Export
                    </button>

                    {canCreate && (
                        <button
                            type="button"
                            onClick={() => setIsImportOpen(true)}
                            className="flex items-center gap-2 px-5 py-4 bg-slate-800 hover:bg-slate-900 text-white font-black uppercase text-[10px] tracking-widest rounded-2xl transition-all shadow-md active:scale-95"
                        >
                            <MdPublish size={18} />
                            Import
                        </button>
                    )}

                    <button
                        onClick={handleDownloadTemplate}
                        className="flex items-center gap-2 px-5 py-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black uppercase text-[10px] tracking-widest rounded-2xl transition-all border border-slate-200 active:scale-95"
                    >
                        <MdFileDownload size={18} />
                        Template
                    </button>
                </div>
            </div>

            {activeTab !== 'team' && (inOtherBranchView || viewMgr1) && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary-200 bg-primary-50 px-4 py-3">
                    <p className="min-w-0 text-xs font-bold text-primary-800">
                        Showing {branchView === 'all'
                            ? 'all your branches'
                            : (inOtherBranchView ? ticketBranchOptions.branches.find((branch) => String(branch._id) === branchView)?.name || 'the selected branch' : activeBranch?.name || 'this branch')}
                        {viewMgr1 ? `, MGR 1: ${viewMgr1Name || 'selected'}` : ''}.
                        {inOtherBranchView ? ' Opening a ticket of another branch switches to that branch.' : ''}
                    </p>
                    <button
                        type="button"
                        onClick={clearView}
                        className="shrink-0 rounded-xl border border-primary-200 bg-white px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-primary-700 hover:bg-primary-100 transition-all"
                    >
                        Show {activeBranch?.name || 'current branch'} only
                    </button>
                </div>
            )}

            {/* Ticket Register Hierarchy Tabs */}
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 border-b border-slate-200/80 pb-3 relative z-20">
                <button
                    onClick={() => handleTabChange('my')}
                    className={`flex items-center gap-2 px-5 py-3 rounded-2xl font-bold text-xs uppercase tracking-wider transition-all cursor-pointer ${
                        activeTab === 'my'
                            ? 'bg-primary-600 text-white shadow-lg shadow-primary-600/30 active:scale-95'
                            : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
                    }`}
                >
                    <MdPeople size={18} />
                    My Tickets
                </button>

                <button
                    onClick={() => handleTabChange('team')}
                    className={`flex items-center gap-2 px-5 py-3 rounded-2xl font-bold text-xs uppercase tracking-wider transition-all cursor-pointer ${
                        activeTab === 'team'
                            ? 'bg-primary-600 text-white shadow-lg shadow-primary-600/30 active:scale-95'
                            : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
                    }`}
                >
                    <MdAccountTree size={18} />
                    My Team Tickets
                </button>

                {isManagerOrAdmin && (
                    <button
                        onClick={() => handleTabChange('all')}
                        className={`flex items-center gap-2 px-5 py-3 rounded-2xl font-bold text-xs uppercase tracking-wider transition-all cursor-pointer ${
                            activeTab === 'all'
                                ? 'bg-primary-600 text-white shadow-lg shadow-primary-600/30 active:scale-95'
                                : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
                        }`}
                    >
                        <MdCorporateFare size={18} />
                        All Tickets
                    </button>
                )}
            </div>

            {/* Filters Toolbar. The search keeps a usable width; when the filters do not fit beside it
                they move to the next line (client, 2026-12-09: with the Branch and Team Member filters the
                search box was squeezed until nothing typed could be seen). */}
            <div className="glass shadow-premium rounded-[2rem] p-6 bg-white border border-slate-100 flex flex-col md:flex-row md:flex-wrap gap-4 items-stretch md:items-center justify-between relative z-20">
                <div className="flex-1 md:min-w-[22rem] flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                    <form onSubmit={handleSearchSubmit} className="flex-1 sm:min-w-[15rem] max-w-md relative">
                        <input
                            type="text"
                            placeholder="Search ticket no, customer, subject, invoice, serial no, engineer..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            className="w-full pl-12 pr-4 py-3 rounded-2xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-primary-500 text-sm font-semibold"
                        />
                        <MdSearch className="absolute left-4 top-3.5 text-slate-400" size={20} />
                    </form>
                    <button
                        type="button"
                        onClick={() => setIsFilterCollapsed(!isFilterCollapsed)}
                        className="px-4 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-black uppercase text-xs tracking-wider rounded-2xl transition-all flex items-center justify-center gap-2 shrink-0 active:scale-95"
                    >
                        <MdFilterList size={18} />
                        {isFilterCollapsed ? 'Show Filters' : 'Hide Filters'}
                    </button>
                </div>

                {!isFilterCollapsed && (
                    <div className="flex flex-wrap items-center gap-3 animate-fade-in">
                        {/* Branch (client, 2026-12-08). My Team Tickets: every branch of the team's tickets or
                            one of them; My Tickets: every branch or one of the user's; All Tickets: the
                            header's branch, all the user's branches or one. */}
                        {activeTab === 'team' ? (
                            <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1.5">
                                <MdCorporateFare className="text-slate-400" />
                                <span className="text-xs font-black uppercase tracking-wider text-slate-400">Branch</span>
                                <select
                                    value={filterTeamBranch}
                                    onChange={(e) => { setFilterTeamBranch(e.target.value); setPage(1); }}
                                    className="bg-transparent border-none outline-none text-xs font-bold text-slate-700 cursor-pointer max-w-[180px]"
                                >
                                    <option value="">All Branches</option>
                                    {teamBranches.map((b) => <option key={b._id} value={String(b._id)}>{b.name}</option>)}
                                </select>
                            </div>
                        ) : ticketBranchOptions.branches.length > 1 && (
                            <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1.5">
                                <MdCorporateFare className="text-slate-400" />
                                <span className="text-xs font-black uppercase tracking-wider text-slate-400">Branch</span>
                                <select
                                    value={isMyTab ? (branchView === 'all' ? '' : branchView) : (inOtherBranchView ? branchView : '')}
                                    onChange={(e) => changeBranchView(e.target.value)}
                                    className="bg-transparent border-none outline-none text-xs font-bold text-slate-700 cursor-pointer max-w-[180px]"
                                >
                                    {isMyTab ? <option value="">All Branches</option> : (
                                        <>
                                            <option value="">{activeBranch?.name ? `${activeBranch.name} (current)` : 'Current branch'}</option>
                                            <option value="all">All Branches</option>
                                        </>
                                    )}
                                    {ticketBranchOptions.branches
                                        .filter((b) => isMyTab || String(b._id) !== String(activeBranchId))
                                        .map((b) => <option key={b._id} value={String(b._id)}>{b.name}</option>)}
                                </select>
                            </div>
                        )}

                        {/* Team Member (My Team Tickets, client 2026-12-07): one person of the manager's team. */}
                        {activeTab === 'team' && teamMembers.length > 0 && (
                            <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1">
                                <MdPeople className="text-slate-400" />
                                <span className="text-xs font-black uppercase tracking-wider text-slate-400">Team Member</span>
                                <SearchableSelect
                                    options={teamMembers.map(m => ({ value: String(m._id), label: m.name }))}
                                    value={filterTeamMember}
                                    onChange={(val) => { setFilterTeamMember(val || ''); setPage(1); }}
                                    placeholder={`All (${teamMembers.length})`}
                                    inputClass="bg-transparent border-none outline-none text-xs font-bold text-slate-700 cursor-pointer flex items-center gap-1 max-w-[180px] truncate"
                                    menuClass="w-64"
                                />
                            </div>
                        )}

                        {/* Customer Filter */}
                        <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1">
                            <MdFilterList className="text-slate-400" />
                            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Customer</span>
                            <SearchableSelect
                                options={ticketCustomers.map(c => ({
                                    value: c._id,
                                    label: c.companyName || c.customerName
                                }))}
                                value={filterCustomer}
                                onChange={(val) => { setFilterCustomer(val); setPage(1); }}
                                placeholder="All Customers"
                                inputClass="bg-transparent border-none outline-none text-xs font-bold text-slate-700 cursor-pointer flex items-center gap-1 max-w-[180px] truncate"
                                menuClass="w-64"
                            />
                        </div>

                        {/* Invoice Type Filter */}
                        <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1.5">
                            <MdFilterList className="text-slate-400" />
                            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Ticket Type</span>
                            <select
                                value={filterInvoiceType}
                                onChange={(e) => { setFilterInvoiceType(e.target.value); setPage(1); }}
                                className="bg-transparent border-none focus:outline-none text-xs font-bold text-slate-700 cursor-pointer"
                            >
                                <option value="">All Tickets</option>
                                <option value="standard">System Tickets</option>
                                <option value="manual">Manual Tickets</option>
                            </select>
                        </div>

                        {/* Date Filter: when the ticket was raised */}
                        <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1.5" role="group" aria-label="Ticket date">
                            <MdCalendarToday className="text-slate-400" />
                            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Date</span>
                            {[['createdFrom', createdFrom, 'From'], ['createdTo', createdTo, 'To']].map(([key, value, label]) => (
                                <DateInput
                                    key={key}
                                    value={value}
                                    onChange={(e) => applyDates({ [key]: e.target.value })}
                                    placeholder={label}
                                    aria-label={`${label} date`}
                                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700"
                                    style={{ minWidth: '7.5rem' }}
                                />
                            ))}
                            {(createdFrom || createdTo) && (
                                <button
                                    type="button"
                                    onClick={() => applyDates({ createdFrom: '', createdTo: '' })}
                                    className="text-xs font-bold text-primary-700 hover:underline"
                                >
                                    Clear
                                </button>
                            )}
                        </div>

                        {/* Status Filter */}
                        <div className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-2xl px-4 py-1.5">
                            <MdFilterList className="text-slate-400" />
                            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Status</span>
                            <CheckboxDropdown
                                label="Status"
                                allLabel="All Statuses"
                                options={STATUS_FILTER_OPTIONS}
                                selected={filterStatus ? filterStatus.split(',') : []}
                                onChange={(values) => applyStatusFilter(values.join(','))}
                            />
                        </div>
                    </div>
                )}
            </div>

            {/* Table Card */}
            <div className="glass shadow-premium rounded-[2rem] p-6 bg-white border border-slate-100">
                <div className="flex items-center gap-2 mb-4" role="tablist" aria-label="Register layout">
                    {[['1', 'Report 1'], ['2', 'Report 2']].map(([value, label]) => (
                        <button
                            key={value}
                            type="button"
                            role="tab"
                            aria-selected={report === value}
                            onClick={() => changeReport(value)}
                            className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-all ${
                                report === value ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                            }`}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                {loading ? (
                    <div className="flex flex-col items-center justify-center py-20 space-y-3">
                        <div className="w-12 h-12 border-4 border-primary-200 border-t-primary-600 rounded-full animate-spin"></div>
                        <p className="text-slate-400 font-bold uppercase text-xs tracking-widest">Fetching Tickets...</p>
                    </div>
                ) : tickets.length === 0 ? (
                    <div className="text-center py-20 text-slate-400">
                        <p className="text-lg font-bold">No support tickets found.</p>
                        <p className="text-sm">Refine your search parameters or raise a new ticket.</p>
                    </div>
                ) : (
                    <div className="space-y-4">
                        {/* Below 768px the table is hidden (serial-desktop-table) and each ticket is a card. */}
                        <MobileCardList>
                            {tickets.map((t) => {
                                const { isManual, productName, productSrNo } = ticketListInfo(t);
                                const contact = ticketContactLines(t);
                                return (
                                    <MobileCard key={t._id} onClick={() => openTicket(t)}>
                                        <MobileCardHead
                                            title={t.ticketNo}
                                            subtitle={`${isManual ? 'Manual' : 'System'} · ${t.branchId?.name || 'No Branch'}`}
                                            aside={(
                                                <span className={`inline-block px-2 py-1 rounded-full text-[10px] font-black border uppercase tracking-wider text-center leading-tight ${statusStyles[t.status] || 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                                                    {t.status}
                                                </span>
                                            )}
                                        />
                                        <MobileFields>
                                            <MobileField label="Customer & Contact" wide>
                                                {t.customerId?.customerName || 'N/A'}
                                                {isReport2 ? (
                                                    <>
                                                        {contact.person && <span className="block text-xs text-slate-500">{contact.person}</span>}
                                                        <span className="block text-xs text-slate-500 break-all">{contact.email || 'No email'}</span>
                                                    </>
                                                ) : (
                                                    <span className="block text-xs text-slate-500">
                                                        {t.contactName || t.contactPhone || 'No Contact'}
                                                        {t.pincode ? ` | Pin: ${t.pincode}` : ''}
                                                    </span>
                                                )}
                                            </MobileField>
                                            {isReport2 && (
                                                <>
                                                    <MobileField label="Created On">{formatDate(t.createdAt)} <span className="text-xs text-slate-400">{ticketTime(t.createdAt)}</span></MobileField>
                                                    <MobileField label="Pending From"><PendingDays ticket={t} /></MobileField>
                                                </>
                                            )}
                                            <MobileField label="Subject" wide>{t.issueTitle || '-'}</MobileField>
                                            <MobileField label="Priority">
                                                <TicketPriorityBadge ticket={t} priorities={priorities} editable={canModifyTickets && inActiveBranch(t)} onChange={changeTicketPriority}
                                                    className="inline-block px-2 py-0.5 rounded-full text-xs font-bold text-white" />
                                            </MobileField>
                                            <MobileField label="Assigned To">
                                                <TicketAssigneePicker
                                                    ticketNo={t.ticketNo}
                                                    names={ticketAssignees(t)}
                                                    currentId={t.assignedEngineerId?._id}
                                                    editable={canAssignTicket(t)}
                                                    loadEngineers={() => loadEngineersOf(t)}
                                                    onAssign={(engineer) => assignFromList(t, engineer)}
                                                />
                                            </MobileField>
                                            <MobileField label="Created By">{t.createdBy?.name || '-'}</MobileField>
                                            <MobileField label="Product Name">{productName}</MobileField>
                                            <MobileField label="Product Sr. No.">{productSrNo}</MobileField>
                                        </MobileFields>
                                        <MobileCardActions>
                                            <button type="button" onClick={() => openTicket(t)} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-primary-600 font-black uppercase text-[10px] tracking-widest">
                                                Details <MdArrowForward size={16} />
                                            </button>
                                            <button type="button" onClick={() => handlePrintCallSheet(t)} aria-label={`Print call sheet of ${t.ticketNo}`} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-primary-600 font-black uppercase text-[10px] tracking-widest">
                                                <MdPrint size={16} /> Call Sheet
                                            </button>
                                        </MobileCardActions>
                                    </MobileCard>
                                );
                            })}
                        </MobileCardList>
                        <div className="overflow-x-auto serial-desktop-table">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    {/* Text columns wrap so the table fits wide screens. From 1024px up the
                                        Created By and Action columns stay pinned on the right (Created By's offset is
                                        the Action column's fixed width), so Details is reachable without
                                        scrolling the table sideways; Status, Priority and Assigned To come right after
                                        the ticket number, so the pinned columns do not cover them. Below 1024px
                                        nothing is pinned (the two columns would fill a tablet's width) and the
                                        table scrolls; below 768px tickets are cards. */}
                                    <tr className="bg-slate-50 text-[10px] font-black uppercase tracking-widest text-slate-400 border-b border-slate-100">
                                        {isReport2 ? (
                                            // The cell shows the ticket number, its creation date and days pending
                                            // (client, 2026-12-09); each sorts the list.
                                            <th className="pl-3 pr-2.5 py-3 whitespace-nowrap" aria-sort={ariaSort(sort, ['ticketNo', 'createdAt', 'pending'])}>
                                                <SortButton label="Ticket No" sortKey="ticketNo" sort={sort} onSort={changeSort} />
                                                <div className="flex items-center gap-2 mt-1 text-[9px]">
                                                    <SortButton label="Created" sortKey="createdAt" sort={sort} onSort={changeSort} />
                                                    <SortButton label="Pending" sortKey="pending" sort={sort} onSort={changeSort} />
                                                </div>
                                            </th>
                                        ) : (
                                            <th className="pl-3 pr-2.5 py-3 whitespace-nowrap">Ticket No</th>
                                        )}
                                        <SortableTh label="Status" sortKey="status" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Priority" sortKey="priority" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Assigned To" sortKey="assignedTo" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Customer & Contact" sortKey="customer" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Subject" sortKey="subject" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Product Name" sortKey="productName" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Product Sr. No." sortKey="serialNo" sort={sort} onSort={isReport2 ? changeSort : null} className="px-2.5 py-3" />
                                        <SortableTh label="Created By" sortKey="createdBy" sort={sort} onSort={isReport2 ? changeSort : null} className={`px-2.5 py-3 lg:sticky ${isReport2 ? 'lg:right-[6rem]' : 'lg:right-[8.5rem]'} bg-slate-50 lg:shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.15)]`} />
                                        <th className={`${isReport2 ? 'w-[6rem] min-w-[6rem]' : 'w-[8.5rem] min-w-[8.5rem]'} px-2 py-3 text-center whitespace-nowrap lg:sticky lg:right-0 bg-slate-50`}>Action</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-50 text-sm font-semibold text-slate-700">
                                    {tickets.map((t) => {
                                        const { isManual, productName, productSrNo } = ticketListInfo(t);
                                        const contact = ticketContactLines(t);
                                        const assignees = ticketAssignees(t);
                                        return (
                                            <tr key={t._id} className="hover:bg-slate-50/50 transition-colors">
                                                <td className="pl-3 pr-2.5 py-3">
                                                    <div className="font-black text-slate-900 whitespace-nowrap" title={isReport2 ? `Branch: ${t.branchId?.name || 'No Branch'}` : undefined}>{t.ticketNo}</div>
                                                    {isReport2 ? (
                                                    // Report 2 (client, 2026-12-09): the creation date where Manual / System
                                                    // was, and how long it has been pending where the branch was.
                                                    <div className="flex items-center gap-1 mt-1">
                                                        <span
                                                            title={`Created ${formatDate(t.createdAt)}, ${ticketTime(t.createdAt)}`}
                                                            className="inline-block whitespace-nowrap text-[9px] px-1.5 py-0.5 rounded-full font-black tracking-wide bg-slate-50 text-slate-600 border border-slate-200"
                                                        >
                                                            {formatDate(t.createdAt)}
                                                        </span>
                                                        <PendingDays ticket={t} compact />
                                                    </div>
                                                    ) : (
                                                    <div className="flex items-center gap-1 mt-1">
                                                        <span className={`inline-block whitespace-nowrap text-[9px] px-1.5 py-0.5 rounded-full font-black uppercase tracking-wide ${
                                                            isManual 
                                                                ? 'bg-amber-100 text-amber-800 border border-amber-200' 
                                                                : 'bg-primary-100 text-primary-800 border border-primary-200'
                                                        }`}>
                                                            {isManual ? 'Manual' : 'System'}
                                                        </span>
                                                        <span className="inline-block whitespace-nowrap text-[9px] px-1.5 py-0.5 rounded-full font-black tracking-wide bg-purple-50 text-purple-700 border border-purple-200">
                                                            📍 {t.branchId?.name || 'No Branch'}
                                                        </span>
                                                    </div>
                                                    )}
                                                </td>
                                                <td className="px-2.5 py-3">
                                                    <span className={`inline-block px-2 py-1 rounded-full text-[10px] font-black border uppercase tracking-wider text-center leading-tight ${statusStyles[t.status] || 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                                                        {t.status}
                                                    </span>
                                                </td>
                                                <td className="px-2.5 py-3 whitespace-nowrap">
                                                    <TicketPriorityBadge ticket={t} priorities={priorities} editable={canModifyTickets && inActiveBranch(t)} onChange={changeTicketPriority}
                                                        className="px-2 py-1 rounded-full text-xs font-bold text-white shadow-sm" />
                                                </td>
                                                <td className="px-2.5 py-3">
                                                    <div className="min-w-[7.5rem] max-w-[10rem] break-words leading-snug">
                                                        <TicketAssigneePicker
                                                            ticketNo={t.ticketNo}
                                                            names={assignees}
                                                            currentId={t.assignedEngineerId?._id}
                                                            editable={canAssignTicket(t)}
                                                            loadEngineers={() => loadEngineersOf(t)}
                                                            onAssign={(engineer) => assignFromList(t, engineer)}
                                                        />
                                                    </div>
                                                </td>
                                                <td className="px-2.5 py-3">
                                                    {/* Bounded width: a long name wraps onto 2-3 lines instead of widening the column */}
                                                    <div className="min-w-[10.5rem] max-w-[13.5rem] break-words">
                                                        <p className="text-[13px] font-bold text-slate-900 leading-snug">{t.customerId?.customerName || 'N/A'}</p>
                                                        {isReport2 ? (
                                                            <>
                                                                {contact.person && <p className="mt-0.5 text-[11px] font-bold text-slate-500 leading-snug">{contact.person}</p>}
                                                                <p className={`mt-0.5 text-[11px] leading-snug break-all ${contact.email ? 'text-slate-500' : 'text-slate-300'}`}>{contact.email || 'No email'}</p>
                                                            </>
                                                        ) : (
                                                            <p className="mt-0.5 text-[10px] font-bold text-slate-400 uppercase tracking-tight leading-snug">
                                                                {t.contactName || t.contactPhone || 'No Contact'}
                                                                {t.pincode ? ` | Pin: ${t.pincode}` : ''}
                                                            </p>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-2.5 py-3">
                                                    <p className="min-w-[6.75rem] max-w-[15rem] line-clamp-3 break-words leading-snug" title={t.issueTitle}>{t.issueTitle}</p>
                                                </td>
                                                <td className="px-2.5 py-3">
                                                    <p className="min-w-[8rem] max-w-[13rem] text-[13px] font-bold text-slate-800 leading-snug break-words line-clamp-3" title={productName}>
                                                        {productName}
                                                    </p>
                                                </td>
                                                <td className="px-2.5 py-3 whitespace-nowrap">
                                                    <span className="px-1.5 py-1 rounded-lg text-[11px] font-mono font-bold bg-teal-50 text-teal-700 border border-teal-200">
                                                        {productSrNo}
                                                    </span>
                                                </td>
                                                <td className={`px-2.5 py-3 text-slate-500 lg:sticky ${isReport2 ? 'lg:right-[6rem]' : 'lg:right-[8.5rem]'} bg-white lg:shadow-[-6px_0_6px_-6px_rgba(15,23,42,0.15)]`}>
                                                    <div className="min-w-[5.75rem] max-w-[10rem] break-words leading-snug">
                                                        {t.createdBy?.name || '-'}
                                                    </div>
                                                </td>
                                                <td className={`${isReport2 ? 'w-[6rem] min-w-[6rem]' : 'w-[8.5rem] min-w-[8.5rem]'} px-2 py-3 text-center whitespace-nowrap lg:sticky lg:right-0 bg-white`}>
                                                    {isReport2 ? (
                                                    /* Plain icon buttons, as in the other lists (client, 2026-12-08). */
                                                    <div className="flex justify-center items-center gap-0.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => openTicket(t)}
                                                            title="View details"
                                                            aria-label={`View ${t.ticketNo}`}
                                                            className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-all"
                                                        >
                                                            <MdVisibility size={18} />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handlePrintCallSheet(t)}
                                                            title="Print Call Sheet"
                                                            aria-label={`Print call sheet of ${t.ticketNo}`}
                                                            className="p-2 text-primary-600 hover:bg-primary-50 rounded-lg transition-all"
                                                        >
                                                            <MdPrint size={18} />
                                                        </button>
                                                    </div>
                                                    ) : (
                                                    <div className="flex justify-center items-center gap-2">
                                                        <button
                                                            onClick={() => openTicket(t)}
                                                            className="flex items-center gap-1 px-2 py-1.5 hover:bg-primary-50 text-primary-600 rounded-xl transition-all hover:scale-105 active:scale-95"
                                                        >
                                                            Details
                                                            <MdArrowForward />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handlePrintCallSheet(t)}
                                                            title="Print Call Sheet"
                                                            aria-label={`Print call sheet of ${t.ticketNo}`}
                                                            className="p-1.5 hover:bg-primary-50 text-primary-600 rounded-xl transition-all hover:scale-105 active:scale-95"
                                                        >
                                                            <MdPrint size={16} />
                                                        </button>
                                                    </div>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        {/* How many tickets the search and filters found, on a single page too (client, 2026-12-28). */}
                        <p className="px-4 pt-1 text-sm font-semibold text-slate-600" role="status">
                            <span className="font-black text-slate-900">{(pagination?.total ?? tickets.length).toLocaleString('en-IN')}</span>
                            {(pagination?.total ?? tickets.length) === 1 ? ' ticket' : ' tickets'}{search.trim() ? ' found' : ''}
                        </p>
                        <PaginationControls
                            className="px-4 py-3"
                            pagination={pagination}
                            onPageChange={(p) => setPage(p)}
                            pageSizeOptions={[10, 25, 50, 100]}
                            onPageSizeChange={changePageSize}
                        />
                    </div>
                )}
            </div>
            </>)}

            {/* Standard Ticket Creation - Full Page View */}
            {pageView === 'standard' && (
                <div className="space-y-6 animate-fade-in-up">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                            <button
                                type="button"
                                onClick={() => setPageView('list')}
                                className="text-xs font-black uppercase tracking-widest text-primary-600 hover:text-primary-700 mb-2 flex items-center gap-1 transition-all"
                            >
                                ← Back to Tickets
                            </button>
                            <h1 className="text-3xl font-black tracking-tight text-slate-900 font-outfit uppercase">
                                Raise Support Ticket
                            </h1>
                            <p className="text-slate-500 font-semibold text-sm">Fill in the details to create a new support ticket.</p>
                        </div>
                        <div className="flex items-center gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setManualSerialBranch(null);
                                    setPageView('manual');
                                }}
                                className="px-6 py-3.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 shadow-lg shadow-slate-800/10"
                            >
                                Manual Register
                            </button>
                            <button
                                type="button"
                                onClick={() => setPageView('list')}
                                className="px-6 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                form="create-ticket-form"
                                disabled={isSavingTicket}
                                className="px-6 py-3.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg shadow-primary-600/10 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {isSavingTicket ? 'Raising...' : 'Raise Ticket'}
                            </button>
                        </div>
                    </div>
                    <div className="glass shadow-premium rounded-[2rem] p-6 md:p-8 bg-white border border-slate-100">
                    <form id="create-ticket-form" onSubmit={handleCreateTicket} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                        {/* 1. Product Serial No. - FIRST FIELD */}
                        <div className="md:col-span-2 lg:col-span-3 p-4 bg-primary-50/40 border border-primary-200/80 rounded-2xl">
                            <label className="block text-xs font-black text-primary-900 uppercase tracking-widest mb-1.5">
                                Product Serial No. * <span className="text-[10px] text-primary-600 font-bold lowercase">(Primary Field – enter or search serial no. to auto-fill product & customer details)</span>
                            </label>
                            <div className="relative">
                                <input
                                    type="text"
                                    value={formData.serialNumber || ''}
                                    onPaste={() => { serialPastedRef.current = true; }}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        handleSerialInputChange(val);
                                        // A pasted serial fills Asset Information at once, as Enter does
                                        if (serialPastedRef.current) {
                                            serialPastedRef.current = false;
                                            if (val.trim()) handleSerialNoLookup(val, null, true);
                                        }
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            handleSerialNoLookup(formData.serialNumber, null, true);
                                        }
                                    }}
                                    onFocus={() => {
                                        if (formData.serialNumber && formData.serialNumber.trim().length >= 1) {
                                            handleSerialInputChange(formData.serialNumber);
                                        }
                                    }}
                                    onBlur={() => {
                                        setTimeout(() => setShowSerialDropdown(false), 200);
                                        if (formData.serialNumber && formData.serialNumber.trim().length >= 2) {
                                            handleSerialNoLookup(formData.serialNumber, null, false);
                                        }
                                    }}
                                    className="w-full pl-4 pr-12 py-3 rounded-xl border border-primary-200 bg-white text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary-500 transition-all shadow-sm"
                                    placeholder="Enter or scan Serial No (e.g. SN-100202 or 2001)..."
                                />
                                <button
                                    type="button"
                                    onClick={() => handleSerialNoLookup(formData.serialNumber, null, true)}
                                    className="absolute right-2 top-1.5 p-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition-all shadow-sm flex items-center justify-center"
                                    title="Lookup Serial Number & Auto-fill Details"
                                >
                                    <MdSearch size={18} />
                                </button>

                                {/* Dropdown Suggestions List */}
                                {showSerialDropdown && (
                                    <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-2xl shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-100 animate-in fade-in slide-in-from-top-1">
                                        {isSearchingSerials ? (
                                            <div className="p-3 text-xs text-slate-400 font-bold text-center">Searching Master & History Data...</div>
                                        ) : serialSuggestions.length === 0 ? (
                                            <div className="p-3 text-xs text-slate-400 font-bold text-center">No matching Serial Numbers found</div>
                                        ) : (
                                            serialSuggestions.map((asset, idx) => {
                                                const custName = asset.customerName || asset.customerId?.companyName || asset.customerId?.customerName;
                                                const prodName = asset.productName || asset.productId?.productName;
                                                return (
                                                    <div
                                                        key={asset._id || idx}
                                                        onMouseDown={() => handleSelectSerialSuggestion(asset)}
                                                        className="p-3 hover:bg-primary-50/80 cursor-pointer transition-colors"
                                                    >
                                                        <div className="flex items-center justify-between">
                                                            <span className="font-mono font-bold text-slate-900 text-sm">{asset.serialNumber}</span>
                                                            <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded border ${
                                                                asset.status === 'SOLD' ? 'bg-primary-100 text-primary-700 border-primary-200' :
                                                                asset.status === 'RETURN' ? 'bg-amber-100 text-amber-700 border-amber-200' :
                                                                'bg-emerald-100 text-emerald-700 border-emerald-200'
                                                            }`}>
                                                                {asset.status || 'IN_STOCK'}
                                                            </span>
                                                        </div>
                                                        <div className="text-xs text-slate-600 font-medium truncate mt-1 flex items-center justify-between">
                                                            <span className="truncate max-w-[55%]">{prodName || 'Product'}</span>
                                                            <span className="font-bold text-slate-800 truncate max-w-[42%] text-right">
                                                                {custName ? `👤 ${custName}` : 'Asset'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Customer *</label>
                            <SearchableSelect
                                options={customers.map(c => ({
                                    value: c._id,
                                    label: ticketCustomerLabel(c)
                                }))}
                                value={formData.customerId}
                                onChange={handleCustomerChange}
                                onSearchChange={searchTicketCustomers}
                                placeholder="Search & Select Customer..."
                                noResultsText="No customer of this branch or employee matches yet. Keep typing the name, code, mobile, email or GSTIN."
                            />
                            {(() => {
                                const selectedCust = customers.find(c => c._id === formData.customerId);
                                if (!selectedCust) return null;
                                return (
                                    <div className="mt-3 p-3.5 bg-slate-50/50 border border-slate-100 rounded-2xl space-y-1.5 text-xs animate-fade-in">
                                        <div className="flex justify-between items-center">
                                            <span className="text-slate-400 font-bold uppercase text-[9px] tracking-wider">GSTIN</span>
                                            <span className="text-slate-700 font-mono font-bold">{selectedCust.gstin || 'N/A'}</span>
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="text-slate-400 font-bold uppercase text-[9px] tracking-wider">Phone</span>
                                            <span className="text-slate-700 font-bold">{selectedCust.mobile || 'N/A'}</span>
                                        </div>
                                        <div className="flex justify-between items-center">
                                            <span className="text-slate-400 font-bold uppercase text-[9px] tracking-wider">Email</span>
                                            <span className="text-slate-700 font-bold break-all">{selectedCust.email || 'N/A'}</span>
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Link Product *</label>
                                {formData.customerId && Array.isArray(assets) && assets.some(a => getObjId(a.customerId) === String(formData.customerId)) && (
                                    <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-500 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={showAllProducts}
                                            onChange={(e) => setShowAllProducts(e.target.checked)}
                                            className="rounded border-slate-300 text-primary-600 focus:ring-primary-500 h-3.5 w-3.5"
                                        />
                                        Show All Products
                                    </label>
                                )}
                            </div>
                            <SearchableSelect
                                options={
                                    (() => {
                                        let filteredProds = Array.isArray(products) ? products : [];
                                        const safeInvoices = Array.isArray(invoices) ? invoices : [];
                                        const safeAssets = Array.isArray(assets) ? assets : [];

                                        if (formData.invoiceId) {
                                            const selectedInvoice = safeInvoices.find(i => String(i._id) === String(formData.invoiceId) || String(i.voucherNumber) === String(formData.invoiceId));
                                            if (selectedInvoice && selectedInvoice.items && selectedInvoice.items.length > 0) {
                                                filteredProds = selectedInvoice.items.map(item => ({
                                                    _id: item.productId?._id || item.productId || item._id,
                                                    productName: item.productName || 'Product',
                                                    productCode: item.productCode || ''
                                                }));
                                            }
                                        } else if (formData.customerId) {
                                            const customerHasAssets = safeAssets.some(a => getObjId(a.customerId) === String(formData.customerId));
                                            if (customerHasAssets && !showAllProducts) {
                                                filteredProds = filteredProds.filter(p => safeAssets.some(a => getObjId(a.customerId) === String(formData.customerId) && getObjId(a.productId) === String(p._id)));
                                            }
                                        }

                                        if (formData.productId && !filteredProds.some(p => String(p._id || p.value) === String(formData.productId))) {
                                            const selectedP = (Array.isArray(products) ? products : []).find(p => String(p._id) === String(formData.productId));
                                            if (selectedP) {
                                                filteredProds = [selectedP, ...filteredProds];
                                            }
                                        }

                                        return filteredProds.map(p => ({
                                            value: p._id || p.value,
                                            // An invoice's line may carry an older name: Product Master's is shown.
                                            label: productLabel((Array.isArray(products) ? products : []).find(own => String(own._id) === String(p._id || p.value)) || p)
                                        }));
                                    })()
                                }
                                value={formData.productId}
                                onChange={handleProductChange}
                                placeholder="Search & Select Product..."
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                                Link Invoice {formData.customerId ? `(${(Array.isArray(invoices) ? invoices : []).length})` : ''}
                            </label>
                            <select
                                value={formData.invoiceId}
                                disabled={!formData.customerId}
                                onChange={(e) => {
                                    const nextInvoiceId = e.target.value;
                                    setFormData(prev => {
                                        const nextData = { ...prev, invoiceId: nextInvoiceId };
                                        if (nextInvoiceId) {
                                            const safeInvoices = Array.isArray(invoices) ? invoices : [];
                                            const selectedInvoice = safeInvoices.find(i => i._id === nextInvoiceId);
                                            const invoiceProductIds = selectedInvoice ? selectedInvoice.items.map(item => item.productId?.toString()).filter(Boolean) : [];
                                            if (prev.productId && !invoiceProductIds.includes(prev.productId.toString())) {
                                                nextData.productId = '';
                                                nextData.assetId = '';
                                            }
                                        }
                                        return nextData;
                                    });
                                }}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold disabled:bg-slate-50 disabled:text-slate-400"
                            >
                                <option value="">{formData.customerId ? `Select Invoice (${(Array.isArray(invoices) ? invoices : []).length} available)` : 'Select Customer First'}</option>
                                {(Array.isArray(invoices) ? invoices : []).map(i => <option key={i._id} value={i._id}>{i.voucherNumber} ({formatDate(i.date)})</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Pincode{formData.pincodeOptional ? '' : ' *'}</label>
                            <input
                                type="text"
                                required={!formData.pincodeOptional}
                                maxLength={6}
                                value={formData.pincode || ''}
                                onChange={(e) => setFormData({ ...formData, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                                placeholder="Enter 6-digit Pincode"
                            />
                        </div>

                        {/* Asset Information: the Invoice Bulk Upload entry of the serial, with the fields
                            and look of its entry form (components/AssetEntryDetails), then its service status. */}
                        {assetSummary && (
                            <div className="md:col-span-2 lg:col-span-3 p-5 md:p-6 bg-white border border-slate-200 rounded-[2rem] space-y-5 shadow-sm animate-fade-in">
                                <div className={`flex flex-wrap items-center justify-between gap-2 ${assetInfoOpen ? 'border-b border-slate-100 pb-3' : ''}`}>
                                    {/* Collapsible (client, 2026-12-06), collapsed when the form opens (2026-12-07). */}
                                    <button
                                        type="button"
                                        onClick={toggleAssetInfo}
                                        aria-expanded={assetInfoOpen}
                                        className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-slate-700 hover:text-primary-600"
                                    >
                                        {assetInfoOpen ? <MdExpandLess size={20} /> : <MdExpandMore size={20} />}
                                        🔎 Asset Information (Invoice Bulk Upload Entry)
                                        <span className="ml-1 text-[10px] font-bold normal-case tracking-normal text-slate-400">{assetInfoOpen ? 'Hide' : 'Show'}</span>
                                    </button>
                                    <div className="flex gap-2">
                                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                                            assetSummary.asset?.status === 'SOLD'
                                                ? 'bg-primary-50 text-primary-600 border-primary-200'
                                                : assetSummary.asset?.status === 'IN_STOCK'
                                                ? 'bg-emerald-50 text-emerald-600 border-emerald-200'
                                                : 'bg-slate-50 text-slate-600 border-slate-200'
                                        }`}>
                                            Status: {assetSummary.asset?.status || 'IN_STOCK'}
                                        </span>
                                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${
                                            assetSummary.warranty?.status === 'Active' || assetSummary.amc?.status === 'Active'
                                                ? 'bg-teal-50 text-teal-600 border-teal-200'
                                                : 'bg-rose-50 text-rose-500 border-rose-200'
                                        }`}>
                                            {assetSummary.warranty?.status === 'Active' || assetSummary.amc?.status === 'Active' ? 'Covered' : 'Out of Warranty/AMC'}
                                        </span>
                                    </div>
                                </div>
                                {assetInfoOpen && (<>
                                <AssetEntryDetails asset={assetSummary.asset} />
                                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 pt-4 border-t border-slate-100 text-xs font-semibold text-slate-600">
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">Installation Date</span>
                                        <span className="text-slate-900">{formatDate(assetSummary.asset?.installationDate, 'N/A')}</span>
                                    </div>
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">Warranty Status</span>
                                        <span className={assetSummary.warranty?.status === 'Active' ? 'text-teal-600 font-bold' : 'text-slate-500'}>
                                            {assetSummary.warranty?.status === 'Active' ? `✅ Active (Expires ${formatDate(assetSummary.warranty.expiryDate)})` : '❌ Inactive / Expired'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">AMC Status</span>
                                        <span className={assetSummary.amc?.status === 'Active' ? 'text-teal-600 font-bold' : 'text-slate-500'}>
                                            {assetSummary.amc?.status === 'Active' ? `✅ Active (${assetSummary.amc.contractNo})` : '❌ Inactive / Expired'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">Last Service Date</span>
                                        <span className="text-slate-900">{formatDate(assetSummary.lastServiceDate, 'No service record')}</span>
                                    </div>
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">Open Tickets</span>
                                        <span className="text-amber-600 font-bold">{assetSummary.ticketCounts?.open || 0}</span>
                                    </div>
                                    <div>
                                        <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">Closed Tickets</span>
                                        <span className="text-slate-500">{assetSummary.ticketCounts?.closed || 0}</span>
                                    </div>
                                </div>
                                </>)}
                            </div>
                        )}
                        {/* Branch, source, contact, problem, priority and complaint type: collapsed when the
                            form opens (client, 2026-12-07); the heading shows what is chosen. */}
                        <div className="md:col-span-2 lg:col-span-3 p-5 md:p-6 bg-white border border-slate-200 rounded-[2rem] shadow-sm">
                            <button
                                type="button"
                                onClick={() => setTicketDetailsOpen((open) => !open)}
                                aria-expanded={ticketDetailsOpen}
                                className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 text-left"
                            >
                                <span className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-slate-700 hover:text-primary-600">
                                    {ticketDetailsOpen ? <MdExpandLess size={20} /> : <MdExpandMore size={20} />}
                                    Branch, Contact, Assign Engineer, Priority &amp; Complaint Details
                                </span>
                                <span className="text-[10px] font-bold text-slate-400">{ticketDetailsOpen ? 'Hide' : 'Show'}</span>
                                {!ticketDetailsOpen && (
                                    <span className="text-[11px] font-semibold text-slate-500 truncate">
                                        {[
                                            ticketBranchOptions.branches.find(b => String(b._id) === String(ticketBranch))?.name,
                                            selectedPriorityInfo?.name && `Priority: ${selectedPriorityInfo.name}`,
                                            newTicketEngineer && `Engineer: ${newTicketEngineer.name}`,
                                            formData.contactPhone && `Phone: ${formData.contactPhone}`,
                                        ].filter(Boolean).join(' · ')}
                                    </span>
                                )}
                            </button>
                            {ticketDetailsOpen && (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 mt-5">
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Branch *</label>
                            <SearchableSelect
                                options={[
                                    ...ticketBranchOptions.branches.map(b => ({ value: String(b._id), label: b.code ? `${b.name} (${b.code})` : b.name })),
                                ]}
                                value={ticketBranch}
                                onChange={(val) => setTicketBranch(val || '')}
                                placeholder="Search & Select Branch..."
                                noResultsText="No branches available"
                            />
                        </div>
                        {canModifyTickets && (
                            <AssignEngineerField
                                branchId={ticketBranch}
                                value={newTicketEngineer}
                                onChange={setNewTicketEngineer}
                                labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1"
                            />
                        )}
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Ticket Source</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenMiniMaster('source')}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={sources.map(s => ({ value: s.name, label: s.name, id: s._id }))}
                                value={formData.source}
                                onChange={(val) => setFormData({ ...formData, source: val })}
                                placeholder="Select Source"
                                onAddOption={can('csm_masters', 'create') ? handleAddSourceDropdown : undefined}
                            />
                        </div>
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Contact Person Name <span className="normal-case font-semibold">(optional)</span></label>
                                <button
                                    type="button"
                                    onClick={() => setShowContactModal(true)}
                                    disabled={!formData.customerId}
                                    className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5 disabled:text-slate-300"
                                >
                                    + Quick Add
                                </button>
                            </div>
                            <SearchableSelect
                                options={[...customerContacts]
                                    .sort((a, b) => String(a.contactName || '').localeCompare(String(b.contactName || ''), 'en', { sensitivity: 'base' }))
                                    .map(c => ({
                                    value: c._id,
                                    label: `${c.contactName}${c.isPrimary ? ' (Primary)' : ''}`
                                }))}
                                value={formData.contactId}
                                onChange={handleContactSelect}
                                placeholder={formData.customerId ? "Search & Select Contact (optional)..." : "Select Customer First"}
                            />
                            {formData.customerId && customerContacts.length === 0 && (
                                <p className="text-[10px] font-bold text-amber-600 mt-1">No contacts saved for this customer yet.</p>
                            )}
                        </div>
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Designation</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenMiniMaster('designation')}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={designations.map(d => ({ value: d._id, label: d.name, id: d._id }))}
                                value={formData.contactDesignationId}
                                onChange={(val, option) => {
                                    setFormData({
                                        ...formData,
                                        contactDesignationId: val,
                                        contactDesignation: option?.label || ''
                                    });
                                }}
                                placeholder="Select Designation"
                                onAddOption={can('csm_masters', 'create') ? handleAddDesignationDropdown : undefined}
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contact Phone</label>
                            <input
                                type="text"
                                value={formData.contactPhone || ''}
                                onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold bg-slate-50 disabled:opacity-75"
                                disabled={Boolean(formData.contactId)}
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Alternate Mobile Number</label>
                            <input
                                type="text"
                                value={formData.contactAlternatePhone || ''}
                                onChange={(e) => setFormData({ ...formData, contactAlternatePhone: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                                placeholder="Enter alternate mobile number"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contact Email</label>
                            <input
                                type="email"
                                value={formData.contactEmail || ''}
                                onChange={(e) => setFormData({ ...formData, contactEmail: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                                placeholder="Enter contact email"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">MGR4 Category</label>
                            <input
                                type="text"
                                value={formData.mgr4Category || ''}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    setFormData(prev => ({ ...prev, mgr4Category: val }));
                                    fetchProblems({ mgr4Category: val, productId: formData.productId });
                                }}
                                placeholder="Auto-selected MGR4 Category"
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold bg-slate-50 focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Problem List</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => setShowQuickAddProblemModal(true)}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={problems.map(p => ({ value: p._id, label: p.name, id: p._id }))}
                                value={formData.problemId || ''}
                                onChange={(val) => handleProblemChange(val)}
                                placeholder="Select Problem..."
                                noResultsText="No problems available"
                                onAddOption={can('csm_masters', 'create') ? handleAddProblemDropdown : undefined}
                            />
                        </div>
                        <div>
                            <div className="flex justify-between items-center mb-1">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Priority *</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenMiniMaster('priority')}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={priorities.map(p => ({ value: p._id, label: p.name, id: p._id }))}
                                value={formData.priorityId}
                                onChange={(val) => setFormData({ ...formData, priorityId: val })}
                                placeholder="Select Priority"
                                onAddOption={can('csm_masters', 'create') ? handleAddPriorityDropdown : undefined}
                            />
                        </div>
                        
                        {/* SLA Preview box */}
                        {selectedPriorityInfo && (
                            <div className="md:col-span-2 p-4 bg-teal-50 border border-teal-200 rounded-2xl flex items-center justify-between text-xs text-teal-800 font-bold">
                                <span>⏰ SLA Configuration Applied:</span>
                                <span>First Response: {selectedPriorityInfo.responseSlaHours} hrs</span>
                                <span>Resolution: {selectedPriorityInfo.resolutionSlaHours} hrs</span>
                            </div>
                        )}

                        <ComplaintFields
                            types={complaintTypes}
                            typeId={formData.complaintTypeId}
                            detail={formData.complaintDetail}
                            onChange={(changes) => setFormData((prev) => ({ ...prev, ...changes }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1"
                            firstClassName="lg:col-start-1"
                        />
                        <TicketDiscomFields
                            value={formData}
                            onChange={(changes) => setFormData((prev) => ({ ...prev, ...changes }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1"
                        />
                        <SiteNameField
                            value={formData.siteName}
                            onChange={(siteName) => setFormData((prev) => ({ ...prev, siteName }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1"
                        />
                        <ComplaintCategoryField
                            value={formData.complaintCategory}
                            onChange={(complaintCategory) => setFormData((prev) => ({ ...prev, complaintCategory }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1"
                        />
                            </div>
                            )}
                        </div>

                        <div className="md:col-span-2">
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Subject *</label>
                            <input
                                type="text"
                                required
                                value={formData.issueTitle}
                                onChange={(e) => handleSubjectChange(e.target.value)}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                            />
                        </div>
                        <div className="md:col-span-2">
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Description / Notes</label>
                            <textarea
                                value={formData.description}
                                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold h-24"
                            />
                        </div>

                        {/* 3 Upload Cards Grid with Balanced Spacing */}
                        <div className="md:col-span-2 lg:col-span-3 border-t border-slate-100 pt-6 space-y-4">
                            <div className="flex items-center justify-between">
                                <div>
                                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                                        <MdCloudUpload className="text-primary-600" size={16} />
                                        Attachments & Supporting Uploads
                                    </h4>
                                    <p className="text-[10px] text-slate-400 font-semibold mt-0.5">
                                        Upload images or documents (Product Photo, Serial Number Photo, Invoice Document)
                                    </p>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-1">
                                {/* Upload 1: Product Photo */}
                                <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                            <MdPhotoCamera className="text-slate-500" size={14} />
                                            1. Product Photo
                                        </span>
                                        {manualImages.front && (
                                            <button 
                                                type="button" 
                                                onClick={() => setManualImages(prev => ({ ...prev, front: null }))}
                                                className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                            >
                                                Remove
                                            </button>
                                        )}
                                    </div>
                                    <div
                                        onClick={() => !uploadingImage.front && document.getElementById('upload-front-std').click()}
                                        className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                            manualImages.front 
                                                ? 'border-teal-500 bg-teal-50/30' 
                                                : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                        }`}
                                    >
                                        <input
                                            type="file"
                                            id="upload-front-std"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={(e) => handleImageUpload('front', e.target.files[0])}
                                        />
                                        {uploadingImage.front ? (
                                            <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                                <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                                <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                            </div>
                                        ) : manualImages.front ? (
                                            <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                                <img
                                                    src={manualImages.front}
                                                    alt="Product photo preview"
                                                    className="w-full h-full object-cover rounded-lg"
                                                />
                                                <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                    <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="text-center p-3 text-slate-400 space-y-1">
                                                <MdPhotoCamera size={26} className="mx-auto text-slate-400" />
                                                <p className="text-xs font-bold text-slate-700">Product Image</p>
                                                <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Upload 2: Serial / Issue Photo */}
                                <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                            <MdPhotoCamera className="text-slate-500" size={14} />
                                            2. Serial / Issue Photo
                                        </span>
                                        {manualImages.back && (
                                            <button 
                                                type="button" 
                                                onClick={() => setManualImages(prev => ({ ...prev, back: null }))}
                                                className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                            >
                                                Remove
                                            </button>
                                        )}
                                    </div>
                                    <div
                                        onClick={() => !uploadingImage.back && document.getElementById('upload-back-std').click()}
                                        className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                            manualImages.back 
                                                ? 'border-teal-500 bg-teal-50/30' 
                                                : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                        }`}
                                    >
                                        <input
                                            type="file"
                                            id="upload-back-std"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={(e) => handleImageUpload('back', e.target.files[0])}
                                        />
                                        {uploadingImage.back ? (
                                            <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                                <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                                <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                            </div>
                                        ) : manualImages.back ? (
                                            <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                                <img
                                                    src={manualImages.back}
                                                    alt="Serial photo preview"
                                                    className="w-full h-full object-cover rounded-lg"
                                                />
                                                <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                    <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="text-center p-3 text-slate-400 space-y-1">
                                                <MdPhotoCamera size={26} className="mx-auto text-slate-400" />
                                                <p className="text-xs font-bold text-slate-700">Serial / Issue Photo</p>
                                                <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Upload 3: Invoice Image */}
                                <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                            <MdCloudUpload className="text-slate-500" size={14} />
                                            3. Invoice / Bill Image
                                        </span>
                                        {manualImages.invoice && (
                                            <button 
                                                type="button" 
                                                onClick={() => setManualImages(prev => ({ ...prev, invoice: null }))}
                                                className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                            >
                                                Remove
                                            </button>
                                        )}
                                    </div>
                                    <div
                                        onClick={() => !uploadingImage.invoice && document.getElementById('upload-invoice-std').click()}
                                        className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                            manualImages.invoice 
                                                ? 'border-teal-500 bg-teal-50/30' 
                                                : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                        }`}
                                    >
                                        <input
                                            type="file"
                                            id="upload-invoice-std"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={(e) => handleImageUpload('invoice', e.target.files[0])}
                                        />
                                        {uploadingImage.invoice ? (
                                            <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                                <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                                <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                            </div>
                                        ) : manualImages.invoice ? (
                                            <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                                <img
                                                    src={manualImages.invoice}
                                                    alt="Invoice preview"
                                                    className="w-full h-full object-cover rounded-lg"
                                                />
                                                <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                    <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="text-center p-3 text-slate-400 space-y-1">
                                                <MdCloudUpload size={26} className="mx-auto text-slate-400" />
                                                <p className="text-xs font-bold text-slate-700">Invoice / Bill Photo</p>
                                                <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </form>
                {formData.serialNumber?.trim() && (
                    <section className="mt-6 border-t border-slate-100 pt-6">
                        <h3 className="mb-3 text-xs font-black uppercase tracking-widest text-slate-700">
                            BOM <span className="text-slate-400">(read only)</span>
                        </h3>
                        <ComplaintBOMPanel serialNumber={formData.serialNumber} />
                    </section>
                )}
                    </div>
                </div>
            )}

            <Modal
                isOpen={showContactModal}
                onClose={() => setShowContactModal(false)}
                title="Add Customer Contact"
                maxWidth="max-w-md"
                footer={
                    <>
                        <button
                            type="button"
                            onClick={() => setShowContactModal(false)}
                            className="w-full md:w-auto px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            form="customer-contact-form"
                            className="w-full md:w-auto px-6 py-3 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg shadow-primary-600/20"
                        >
                            Save Contact
                        </button>
                    </>
                }
            >
                <form id="customer-contact-form" onSubmit={handleCreateCustomerContact} className="space-y-4">
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Contact Person Name *</label>
                        <input
                            type="text"
                            required
                            value={contactFormData.contactName}
                            onChange={(e) => setContactFormData({ ...contactFormData, contactName: e.target.value })}
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                        />
                    </div>
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Designation</label>
                        <select
                            value={contactFormData.designationId}
                            onChange={(e) => setContactFormData({ ...contactFormData, designationId: e.target.value })}
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                        >
                            <option value="">Select Designation</option>
                            {designations.map(d => <option key={d._id} value={d._id}>{d.name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Mobile Number</label>
                        <input
                            type="text"
                            value={contactFormData.mobileNo}
                            onChange={(e) => setContactFormData({ ...contactFormData, mobileNo: e.target.value })}
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                        />
                    </div>
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Email Address</label>
                        <input
                            type="email"
                            value={contactFormData.email}
                            onChange={(e) => setContactFormData({ ...contactFormData, email: e.target.value })}
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold"
                        />
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                        <input
                            type="checkbox"
                            checked={contactFormData.isPrimary}
                            onChange={(e) => setContactFormData({ ...contactFormData, isPrimary: e.target.checked })}
                            className="h-4 w-4 rounded border-slate-300 text-primary-600"
                        />
                        Mark as primary contact
                    </label>
                </form>
            </Modal>

            {/* Quick Add Problem Modal */}
            <Modal
                isOpen={showQuickAddProblemModal}
                onClose={() => setShowQuickAddProblemModal(false)}
                title="Quick Add Problem"
                maxWidth="max-w-md"
                footer={
                    <>
                        <button
                            type="button"
                            onClick={() => setShowQuickAddProblemModal(false)}
                            className="w-full md:w-auto px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            form="quick-add-problem-form"
                            disabled={savingQuickProblem}
                            className="w-full md:w-auto px-6 py-3 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg shadow-primary-600/20 disabled:opacity-50"
                        >
                            {savingQuickProblem ? 'Saving...' : 'Save Problem'}
                        </button>
                    </>
                }
            >
                <form id="quick-add-problem-form" onSubmit={handleSaveQuickProblem} className="space-y-4">
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">MGR4 Category</label>
                        <input
                            type="text"
                            disabled
                            value={formData.mgr4Category || 'General / All'}
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold bg-slate-50 text-slate-600"
                        />
                    </div>
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Problem Title *</label>
                        <input
                            type="text"
                            required
                            value={quickProblemName}
                            onChange={(e) => setQuickProblemName(e.target.value)}
                            placeholder="Enter problem title / issue"
                            className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                        />
                    </div>
                </form>
            </Modal>

            {/* Mini Master Modal */}
            <Modal
                isOpen={activeMiniMaster !== null}
                onClose={() => setActiveMiniMaster(null)}
                title={`Manage ${activeMiniMaster ? activeMiniMaster.charAt(0).toUpperCase() + activeMiniMaster.slice(1) + 's' : ''}`}
                maxWidth="max-w-md"
                footer={
                    <button
                        type="button"
                        onClick={() => setActiveMiniMaster(null)}
                        className="w-full md:w-auto px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                    >
                        Close
                    </button>
                }
            >
                <div className="space-y-4">
                    {/* Search Field */}
                    <div>
                        <input
                            type="text"
                            placeholder="Search existing..."
                            value={miniMasterSearch}
                            onChange={(e) => setMiniMasterSearch(e.target.value)}
                            className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                        />
                    </div>

                    {/* Add New Form inline */}
                    <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-3">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Add New Entry</p>
                        <div className="grid grid-cols-1 gap-3">
                            <input
                                type="text"
                                placeholder="Name/Value *"
                                required
                                value={miniMasterFormData.name}
                                onChange={(e) => setMiniMasterFormData({ ...miniMasterFormData, name: e.target.value })}
                                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold bg-white"
                            />
                            {(activeMiniMaster === 'category' || activeMiniMaster === 'type' || activeMiniMaster === 'designation') && (
                                <input
                                    type="text"
                                    placeholder="Description"
                                    value={miniMasterFormData.description}
                                    onChange={(e) => setMiniMasterFormData({ ...miniMasterFormData, description: e.target.value })}
                                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold bg-white"
                                />
                            )}
                            {activeMiniMaster === 'priority' && (
                                <>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="block text-[8px] font-black text-slate-400 uppercase tracking-widest mb-1">Response SLA (Hrs)</label>
                                            <input
                                                type="number"
                                                required
                                                min="1"
                                                value={miniMasterFormData.responseSlaHours}
                                                onChange={(e) => setMiniMasterFormData({ ...miniMasterFormData, responseSlaHours: e.target.value })}
                                                className="w-full px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold bg-white"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[8px] font-black text-slate-400 uppercase tracking-widest mb-1">Resolution SLA (Hrs)</label>
                                            <input
                                                type="number"
                                                required
                                                min="1"
                                                value={miniMasterFormData.resolutionSlaHours}
                                                onChange={(e) => setMiniMasterFormData({ ...miniMasterFormData, resolutionSlaHours: e.target.value })}
                                                className="w-full px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold bg-white"
                                            />
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs text-slate-500 font-bold">Color Tag:</span>
                                        <input
                                            type="color"
                                            value={miniMasterFormData.color}
                                            onChange={(e) => setMiniMasterFormData({ ...miniMasterFormData, color: e.target.value })}
                                            className="h-8 w-16 p-0 rounded border border-slate-200 cursor-pointer bg-white"
                                        />
                                    </div>
                                </>
                            )}
                            <button
                                type="button"
                                onClick={handleCreateMiniMaster}
                                disabled={!miniMasterFormData.name.trim()}
                                className="py-2.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-md disabled:bg-slate-300 disabled:shadow-none"
                            >
                                + Create & Select
                            </button>
                        </div>
                    </div>

                    {/* Existing Items List */}
                    <div className="space-y-2.5 max-h-[30vh] overflow-y-auto pr-1 custom-scrollbar">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Existing Entries</p>
                        {(() => {
                            let itemsList = [];
                            if (activeMiniMaster === 'source') itemsList = sources;
                            else if (activeMiniMaster === 'category') itemsList = categories;
                            else if (activeMiniMaster === 'type') itemsList = types;
                            else if (activeMiniMaster === 'priority') itemsList = priorities;
                            else if (activeMiniMaster === 'designation') itemsList = designations;

                            const filtered = miniMasterSearch.trim() 
                                ? itemsList.filter(item => item.name?.toLowerCase().includes(miniMasterSearch.toLowerCase()))
                                : itemsList;

                            if (filtered.length === 0) {
                                return <p className="text-xs text-slate-400 font-bold italic py-2">No matching items found.</p>;
                            }

                            return filtered.map(item => {
                                const isEditing = editingItemId === item._id;
                                return (
                                    <div key={item._id} className="p-3 border border-slate-100 hover:border-slate-200 rounded-2xl flex flex-col gap-2 transition-all bg-white shadow-sm">
                                        {isEditing ? (
                                            <form onSubmit={(e) => handleSaveEditMiniMaster(e, item._id)} className="space-y-3 w-full">
                                                <input
                                                    type="text"
                                                    required
                                                    value={editingItemFormData.name}
                                                    onChange={(e) => setEditingItemFormData({ ...editingItemFormData, name: e.target.value })}
                                                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold"
                                                />
                                                {(activeMiniMaster === 'category' || activeMiniMaster === 'type' || activeMiniMaster === 'designation') && (
                                                    <input
                                                        type="text"
                                                        value={editingItemFormData.description}
                                                        onChange={(e) => setEditingItemFormData({ ...editingItemFormData, description: e.target.value })}
                                                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold"
                                                        placeholder="Description"
                                                    />
                                                )}
                                                {activeMiniMaster === 'priority' && (
                                                    <>
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <input
                                                                type="number"
                                                                required
                                                                min="1"
                                                                value={editingItemFormData.responseSlaHours}
                                                                onChange={(e) => setEditingItemFormData({ ...editingItemFormData, responseSlaHours: e.target.value })}
                                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold"
                                                                placeholder="Response SLA"
                                                            />
                                                            <input
                                                                type="number"
                                                                required
                                                                min="1"
                                                                value={editingItemFormData.resolutionSlaHours}
                                                                onChange={(e) => setEditingItemFormData({ ...editingItemFormData, resolutionSlaHours: e.target.value })}
                                                                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold"
                                                                placeholder="Resolution SLA"
                                                            />
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-[10px] text-slate-500 font-bold">Color Tag:</span>
                                                            <input
                                                                type="color"
                                                                value={editingItemFormData.color}
                                                                onChange={(e) => setEditingItemFormData({ ...editingItemFormData, color: e.target.value })}
                                                                className="h-6 w-12 p-0 rounded border border-slate-200 cursor-pointer"
                                                            />
                                                        </div>
                                                    </>
                                                )}
                                                <div className="flex justify-end gap-2 text-[10px] font-black uppercase tracking-wider">
                                                    <button type="button" onClick={() => setEditingItemId(null)} className="px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg">Cancel</button>
                                                    <button type="submit" className="px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg">Save</button>
                                                </div>
                                            </form>
                                        ) : (
                                            <div className="flex items-center justify-between gap-3 w-full">
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center gap-2">
                                                        <p className="font-bold text-sm text-slate-900 truncate">{item.name}</p>
                                                        {activeMiniMaster === 'priority' && (
                                                            <span 
                                                                className="h-3 w-3 rounded-full border border-black/10 shadow-sm"
                                                                style={{ backgroundColor: item.color }}
                                                            />
                                                        )}
                                                    </div>
                                                    {activeMiniMaster === 'priority' && (
                                                        <p className="text-[10px] text-slate-400 font-bold uppercase mt-0.5">Response: {item.responseSlaHours}h | Resolution: {item.resolutionSlaHours}h</p>
                                                    )}
                                                    {(activeMiniMaster === 'category' || activeMiniMaster === 'type' || activeMiniMaster === 'designation') && item.description && (
                                                        <p className="text-[11px] text-slate-400 font-semibold truncate mt-0.5">{item.description}</p>
                                                    )}
                                                </div>
                                                <div className="flex items-center gap-1">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectMiniMasterItem(item)}
                                                        className="px-2.5 py-1.5 bg-primary-50 hover:bg-primary-100 text-primary-700 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all"
                                                    >
                                                        Select
                                                    </button>
                                                    {can('csm_masters', 'modify') && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleStartEditMiniMaster(item)}
                                                            className="p-1.5 hover:bg-slate-100 text-slate-400 hover:text-slate-700 rounded-lg transition-all"
                                                            title="Edit"
                                                        >
                                                            <MdEdit size={16} />
                                                        </button>
                                                    )}
                                                    {can('csm_masters', 'delete') && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteMiniMaster(item._id)}
                                                            className="p-1.5 hover:bg-rose-50 text-slate-400 hover:text-rose-600 rounded-lg transition-all"
                                                            title="Delete"
                                                        >
                                                            <MdDelete size={16} />
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            });
                        })()}
                    </div>
                </div>
            </Modal>

            {/* Manual Registration - Full Page View */}
            {pageView === 'manual' && (
                <div className="space-y-6 animate-fade-in-up">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                            <button
                                type="button"
                                onClick={() => setPageView('list')}
                                className="text-xs font-black uppercase tracking-widest text-primary-600 hover:text-primary-700 mb-2 flex items-center gap-1 transition-all"
                            >
                                ← Back to Tickets
                            </button>
                            <h1 className="text-3xl font-black tracking-tight text-slate-900 font-outfit uppercase">
                                Manual Ticket Registration
                            </h1>
                            <p className="text-slate-500 font-semibold text-sm">Register a ticket manually with custom details.</p>
                        </div>
                        <div className="flex items-center gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setPageView('standard');
                                }}
                                className="px-6 py-3.5 border border-primary-600 text-primary-600 hover:bg-primary-50 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95"
                            >
                                Standard Register
                            </button>
                            <button
                                type="button"
                                onClick={() => setPageView('list')}
                                className="px-6 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                form="manual-ticket-form"
                                disabled={isSavingManualTicket}
                                className="px-6 py-3.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-lg shadow-primary-600/10 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {isSavingManualTicket ? 'Registering...' : 'Raise Ticket'}
                            </button>
                        </div>
                    </div>
                    <div className="glass shadow-premium rounded-[2rem] p-6 md:p-8 bg-white border border-slate-100">
                <form id="manual-ticket-form" onSubmit={handleCreateManualTicket} className="space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                        
                        {/* 1. Product Serial No. - FIRST FIELD */}
                        <div className="md:col-span-2 lg:col-span-3 p-4 bg-primary-50/40 border border-primary-200/80 rounded-2xl">
                            <label className="block text-xs font-black text-primary-900 uppercase tracking-widest mb-1.5">
                                Product Serial No.{strictManual && ' *'} <span className="text-[10px] text-primary-600 font-bold lowercase">(Primary Field – enter serial no. to auto-fill customer & product details)</span>
                            </label>
                            <div className="relative">
                                <input
                                    type="text"
                                    placeholder="Enter or scan Serial No (e.g. SN-100202 or 2001)..."
                                    value={manualFormData.serialNumber || ''}
                                    onPaste={() => { manualSerialPastedRef.current = true; }}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        handleManualSerialInputChange(val);
                                        if (manualSerialPastedRef.current) {
                                            manualSerialPastedRef.current = false;
                                            if (val.trim()) handleManualSerialLookup(val, null, true);
                                        }
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            handleManualSerialLookup(manualFormData.serialNumber, null, true);
                                        }
                                    }}
                                    onFocus={() => {
                                        if (manualFormData.serialNumber && manualFormData.serialNumber.trim().length >= 1) {
                                            handleManualSerialInputChange(manualFormData.serialNumber);
                                        }
                                    }}
                                    onBlur={() => {
                                        setTimeout(() => setShowManualSerialDropdown(false), 200);
                                        if (manualFormData.serialNumber && manualFormData.serialNumber.trim().length >= 2) {
                                            handleManualSerialLookup(manualFormData.serialNumber, null, false);
                                        }
                                    }}
                                    className="w-full pl-4 pr-12 py-3 rounded-xl border border-primary-200 bg-white text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary-500 transition-all shadow-sm"
                                />
                                <button
                                    type="button"
                                    onClick={() => handleManualSerialLookup(manualFormData.serialNumber, null, true)}
                                    className="absolute right-2 top-1.5 p-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition-all shadow-sm flex items-center justify-center"
                                    title="Lookup Serial Number & Auto-fill Details"
                                >
                                    <MdSearch size={18} />
                                </button>

                                {/* Dropdown Suggestions List */}
                                {showManualSerialDropdown && (
                                    <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-2xl shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-100 animate-in fade-in slide-in-from-top-1">
                                        {isSearchingManualSerials ? (
                                            <div className="p-3 text-xs text-slate-400 font-bold text-center">Searching Master & History Data...</div>
                                        ) : manualSerialSuggestions.length === 0 ? (
                                            <div className="p-3 text-xs text-slate-400 font-bold text-center">No matching Serial Numbers found</div>
                                        ) : (
                                            manualSerialSuggestions.map((asset, idx) => {
                                                const custName = asset.customerName || asset.customerId?.companyName || asset.customerId?.customerName;
                                                const prodName = asset.productName || asset.productId?.productName;
                                                return (
                                                    <div
                                                        key={asset._id || idx}
                                                        onMouseDown={() => handleManualSelectSerialSuggestion(asset)}
                                                        className="p-3 hover:bg-primary-50/80 cursor-pointer transition-colors"
                                                    >
                                                        <div className="flex items-center justify-between">
                                                            <span className="font-mono font-bold text-slate-900 text-sm">{asset.serialNumber}</span>
                                                            <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded border ${
                                                                asset.status === 'SOLD' ? 'bg-primary-100 text-primary-700 border-primary-200' :
                                                                asset.status === 'RETURN' ? 'bg-amber-100 text-amber-700 border-amber-200' :
                                                                'bg-emerald-100 text-emerald-700 border-emerald-200'
                                                            }`}>
                                                                {asset.status || 'IN_STOCK'}
                                                            </span>
                                                        </div>
                                                        <div className="text-xs text-slate-600 font-medium truncate mt-1 flex items-center justify-between">
                                                            <span className="truncate max-w-[55%]">{prodName || 'Product'}</span>
                                                            <span className="font-bold text-slate-800 truncate max-w-[42%] text-right">
                                                                {custName ? `👤 ${custName}` : 'Asset'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Customer Name */}
                        <div>
                            <div className="flex justify-between items-center mb-1.5">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Customer Name *</label>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setIsManualCustomerText(!isManualCustomerText);
                                        setManualFormData(prev => ({ ...prev, customerId: '', customerName: '' }));
                                    }}
                                    className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                >
                                    {isManualCustomerText ? 'Select Existing' : '+ Enter Manually'}
                                </button>
                            </div>
                            {isManualCustomerText ? (
                                <input
                                    type="text"
                                    required
                                    placeholder="Enter customer name"
                                    value={manualFormData.customerName}
                                    onChange={(e) => setManualFormData({ ...manualFormData, customerName: e.target.value })}
                                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                                />
                            ) : (
                                <SearchableSelect
                                    options={customers.map(c => ({
                                        value: c._id,
                                        label: ticketCustomerLabel(c)
                                    }))}
                                    value={manualFormData.customerId}
                                    onChange={handleManualCustomerChange}
                                    onSearchChange={searchTicketCustomers}
                                    placeholder="Search & Select Customer..."
                                    noResultsText="No customer of this branch or employee matches yet. Keep typing the name, code, mobile, email or GSTIN."
                                />
                            )}
                        </div>

                        {/* Pincode */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Pincode *</label>
                            <input
                                type="text"
                                required
                                maxLength={6}
                                placeholder="Enter 6-digit Pincode"
                                value={manualFormData.pincode || ''}
                                onChange={(e) => setManualFormData({ ...manualFormData, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Invoice No */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Invoice No</label>
                            <input
                                type="text"
                                placeholder="Invoice Number"
                                value={manualFormData.invoiceNo}
                                onChange={(e) => setManualFormData({ ...manualFormData, invoiceNo: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Invoice Date */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Invoice Date</label>
                            <DateInput
                                type="date"
                                value={manualFormData.invoiceDate}
                                onChange={(e) => setManualFormData({ ...manualFormData, invoiceDate: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Product Link (Search Product) */}
                        <div>
                            <div className="flex justify-between items-center mb-1.5">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Product Name{strictManual && ' *'}</label>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setIsManualProductText(!isManualProductText);
                                        setManualFormData(prev => ({ ...prev, productId: '', customProductName: '' }));
                                    }}
                                    className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                >
                                    {isManualProductText ? 'Select Product' : '+ Enter Manually'}
                                </button>
                            </div>
                            {isManualProductText ? (
                                <input
                                    type="text"
                                    placeholder="Enter custom product name"
                                    value={manualFormData.customProductName}
                                    onChange={(e) => setManualFormData({ ...manualFormData, customProductName: e.target.value })}
                                    className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                                />
                            ) : (
                                <SearchableSelect
                                    options={products.map(p => ({
                                        value: p._id,
                                        label: productLabel(p)
                                    }))}
                                    value={manualFormData.productId}
                                    onChange={(val) => setManualFormData({ ...manualFormData, productId: val })}
                                    placeholder="Search & Select Product..."
                                />
                            )}
                        </div>

                        {/* Ticket Source */}
                        <div>
                            <div className="flex justify-between items-center mb-1.5">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Ticket Source</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenMiniMaster('source')}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={sources.map(s => ({ value: s.name, label: s.name, id: s._id }))}
                                value={manualFormData.source}
                                onChange={(val) => setManualFormData({ ...manualFormData, source: val })}
                                placeholder="Select Source"
                                onAddOption={can('csm_masters', 'create') ? handleAddSourceDropdown : undefined}
                            />
                        </div>

                        {/* Contact Person Name */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Contact Person Name</label>
                            <input
                                type="text"
                                value={manualFormData.contactName}
                                onChange={(e) => setManualFormData({ ...manualFormData, contactName: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Contact Phone */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Contact Phone</label>
                            <input
                                type="text"
                                value={manualFormData.contactPhone}
                                onChange={(e) => setManualFormData({ ...manualFormData, contactPhone: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Contact Email */}
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Contact Email</label>
                            <input
                                type="email"
                                value={manualFormData.contactEmail}
                                onChange={(e) => setManualFormData({ ...manualFormData, contactEmail: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Priority */}
                        <div>
                            <div className="flex justify-between items-center mb-1.5">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">Priority</label>
                                {can('csm_masters', 'create') && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenMiniMaster('priority')}
                                        className="text-[10px] font-black uppercase text-primary-600 hover:text-primary-700 tracking-wider flex items-center gap-0.5"
                                    >
                                        + Quick Add
                                    </button>
                                )}
                            </div>
                            <SearchableSelect
                                options={priorities.map(p => ({ value: p.name, label: p.name, id: p._id }))}
                                value={manualFormData.priority}
                                onChange={(val) => setManualFormData({ ...manualFormData, priority: val })}
                                placeholder="Select Priority"
                                onAddOption={can('csm_masters', 'create') ? handleAddPriorityDropdown : undefined}
                            />
                        </div>

                        {canModifyTickets && (
                            <AssignEngineerField
                                branchId={String(manualSerialBranch?._id || activeBranchId || '')}
                                value={newTicketEngineer}
                                onChange={setNewTicketEngineer}
                                labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5"
                            />
                        )}

                        <ComplaintFields
                            types={complaintTypes}
                            typeId={manualFormData.complaintTypeId}
                            detail={manualFormData.complaintDetail}
                            onChange={(changes) => setManualFormData((prev) => ({ ...prev, ...changes }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5"
                            firstClassName="lg:col-start-1"
                            required={strictManual}
                        />
                        <TicketDiscomFields
                            value={manualFormData}
                            onChange={(changes) => setManualFormData((prev) => ({ ...prev, ...changes }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5"
                            required={strictManual}
                        />
                        <SiteNameField
                            value={manualFormData.siteName}
                            onChange={(siteName) => setManualFormData((prev) => ({ ...prev, siteName }))}
                            required={strictManual}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5"
                        />
                        <ComplaintCategoryField
                            value={manualFormData.complaintCategory}
                            onChange={(complaintCategory) => setManualFormData((prev) => ({ ...prev, complaintCategory }))}
                            labelClass="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5"
                        />

                        {/* Subject */}
                        <div className="md:col-span-2 lg:col-span-3">
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Subject *</label>
                            <input
                                type="text"
                                required
                                placeholder="Enter Ticket Subject"
                                value={manualFormData.issueTitle}
                                onChange={(e) => setManualFormData({ ...manualFormData, issueTitle: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                        {/* Description */}
                        <div className="md:col-span-2 lg:col-span-3">
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">Description / Notes</label>
                            <textarea
                                placeholder="Write complete issue..."
                                value={manualFormData.description}
                                onChange={(e) => setManualFormData({ ...manualFormData, description: e.target.value })}
                                className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold h-24 focus:outline-none focus:ring-2 focus:ring-primary-500"
                            />
                        </div>

                    </div>

                    {/* 3 Upload Cards Grid with Balanced Spacing */}
                    <div className="border-t border-slate-100 pt-6 space-y-4">
                        <div className="flex items-center justify-between">
                            <div>
                                <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-2">
                                    <MdCloudUpload className="text-primary-600" size={16} />
                                    Attachments & Supporting Uploads
                                </h4>
                                <p className="text-[10px] text-slate-400 font-semibold mt-0.5">
                                    Upload images or documents (Product Photo, Serial Number Photo, Invoice Document)
                                </p>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-1">
                            {/* Upload 1: Product Photo */}
                            <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                        <MdPhotoCamera className="text-slate-500" size={14} />
                                        1. Product Photo
                                    </span>
                                    {manualImages.front && (
                                        <button 
                                            type="button" 
                                            onClick={() => setManualImages(prev => ({ ...prev, front: null }))}
                                            className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                        >
                                            Remove
                                        </button>
                                    )}
                                </div>
                                <div
                                    onClick={() => !uploadingImage.front && document.getElementById('upload-front-man').click()}
                                    className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                        manualImages.front 
                                            ? 'border-teal-500 bg-teal-50/30' 
                                            : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                    }`}
                                >
                                    <input
                                        type="file"
                                        id="upload-front-man"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(e) => handleImageUpload('front', e.target.files[0])}
                                    />
                                    {uploadingImage.front ? (
                                        <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                            <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                            <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                        </div>
                                    ) : manualImages.front ? (
                                        <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                            <img
                                                src={manualImages.front}
                                                alt="Product photo preview"
                                                className="w-full h-full object-cover rounded-lg"
                                            />
                                            <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="text-center p-3 text-slate-400 space-y-1">
                                            <MdPhotoCamera size={26} className="mx-auto text-slate-400" />
                                            <p className="text-xs font-bold text-slate-700">Product Image</p>
                                            <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Upload 2: Serial / Issue Photo */}
                            <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                        <MdPhotoCamera className="text-slate-500" size={14} />
                                        2. Serial / Issue Photo
                                    </span>
                                    {manualImages.back && (
                                        <button 
                                            type="button" 
                                            onClick={() => setManualImages(prev => ({ ...prev, back: null }))}
                                            className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                        >
                                            Remove
                                        </button>
                                    )}
                                </div>
                                <div
                                    onClick={() => !uploadingImage.back && document.getElementById('upload-back-man').click()}
                                    className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                        manualImages.back 
                                            ? 'border-teal-500 bg-teal-50/30' 
                                            : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                    }`}
                                >
                                    <input
                                        type="file"
                                        id="upload-back-man"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(e) => handleImageUpload('back', e.target.files[0])}
                                    />
                                    {uploadingImage.back ? (
                                        <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                            <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                            <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                        </div>
                                    ) : manualImages.back ? (
                                        <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                            <img
                                                src={manualImages.back}
                                                alt="Serial photo preview"
                                                className="w-full h-full object-cover rounded-lg"
                                            />
                                            <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="text-center p-3 text-slate-400 space-y-1">
                                            <MdPhotoCamera size={26} className="mx-auto text-slate-400" />
                                            <p className="text-xs font-bold text-slate-700">Serial / Issue Photo</p>
                                            <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Upload 3: Invoice Image */}
                            <div className="p-4 bg-slate-50/70 border border-slate-200/80 rounded-2xl space-y-3 hover:border-primary-300 transition-colors shadow-2xs">
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                                        <MdCloudUpload className="text-slate-500" size={14} />
                                        3. Invoice / Bill Image
                                    </span>
                                    {manualImages.invoice && (
                                        <button 
                                            type="button" 
                                            onClick={() => setManualImages(prev => ({ ...prev, invoice: null }))}
                                            className="text-[9px] font-bold text-rose-500 hover:text-rose-700 uppercase"
                                        >
                                            Remove
                                        </button>
                                    )}
                                </div>
                                <div
                                    onClick={() => !uploadingImage.invoice && document.getElementById('upload-invoice-man').click()}
                                    className={`relative h-36 rounded-xl border-2 border-dashed flex flex-col items-center justify-center cursor-pointer transition-all ${
                                        manualImages.invoice 
                                            ? 'border-teal-500 bg-teal-50/30' 
                                            : 'border-slate-300 bg-white hover:border-primary-500 hover:bg-slate-50'
                                    }`}
                                >
                                    <input
                                        type="file"
                                        id="upload-invoice-man"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(e) => handleImageUpload('invoice', e.target.files[0])}
                                    />
                                    {uploadingImage.invoice ? (
                                        <div className="flex flex-col items-center gap-1.5 text-slate-400">
                                            <div className="w-5 h-5 border-2 border-slate-300 border-t-primary-600 rounded-full animate-spin"></div>
                                            <span className="text-[10px] font-bold uppercase tracking-wider">Uploading...</span>
                                        </div>
                                    ) : manualImages.invoice ? (
                                        <div className="absolute inset-0 p-1 flex flex-col items-center justify-center">
                                            <img
                                                src={manualImages.invoice}
                                                alt="Invoice preview"
                                                className="w-full h-full object-cover rounded-lg"
                                            />
                                            <div className="absolute inset-0 bg-black/40 opacity-0 hover:opacity-100 rounded-lg flex items-center justify-center text-white transition-opacity">
                                                <span className="text-[9px] font-black uppercase tracking-widest">Change Photo</span>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="text-center p-3 text-slate-400 space-y-1">
                                            <MdCloudUpload size={26} className="mx-auto text-slate-400" />
                                            <p className="text-xs font-bold text-slate-700">Invoice / Bill Photo</p>
                                            <p className="text-[9px] font-semibold text-slate-400 uppercase tracking-tight">Click to upload</p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </form>
                {manualFormData.serialNumber?.trim() && (
                    <section className="mt-6 border-t border-slate-100 pt-6">
                        <h3 className="mb-3 text-xs font-black uppercase tracking-widest text-slate-700">
                            BOM <span className="text-slate-400">(read only)</span>
                        </h3>
                        <ComplaintBOMPanel serialNumber={manualFormData.serialNumber} />
                    </section>
                )}
                    </div>
                </div>
            )}

            {/* View Manual Ticket Modal */}
            <Modal
                isOpen={showManualViewModal}
                onClose={() => {
                    setShowManualViewModal(false);
                    setSelectedManualTicket(null);
                }}
                title={`Manual Ticket Details - ${selectedManualTicket?.ticketNo || ''}`}
                maxWidth="max-w-4xl"
                footer={
                    <div className="flex gap-2 justify-end w-full">
                        <button
                            type="button"
                            onClick={() => {
                                setShowManualViewModal(false);
                                if (selectedManualTicket) {
                                    openTicket(selectedManualTicket);
                                }
                            }}
                            className="px-6 py-3.5 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-md active:scale-95"
                        >
                            Open Timeline & Actions
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setShowManualViewModal(false);
                                setSelectedManualTicket(null);
                            }}
                            className="px-6 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
                        >
                            Close
                        </button>
                    </div>
                }
            >
                {selectedManualTicket && (() => {
                    const images = getManualImagesForTicket(selectedManualTicket);
                    const hasPhotos = images.front || images.back || images.left || images.right || images.invoice || images.other.length > 0;
                    
                    return (
                        <div className="space-y-6">
                            {/* Summary Cards */}
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {/* Customer Info */}
                                <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-2">
                                    <span className="block text-[9px] font-black text-slate-400 uppercase tracking-widest">Customer Details</span>
                                    <p className="text-sm font-bold text-slate-800">{selectedManualTicket.customerId?.companyName || selectedManualTicket.customerId?.customerName || 'N/A'}</p>
                                    <div className="text-xs space-y-1 text-slate-500 font-semibold">
                                        <p>Contact: {selectedManualTicket.contactName || 'N/A'}</p>
                                        <p>Phone: {selectedManualTicket.contactPhone || 'N/A'}</p>
                                        <p>Email: {selectedManualTicket.contactEmail || 'N/A'}</p>
                                    </div>
                                </div>

                                {/* Invoice Info */}
                                <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-2">
                                    <span className="block text-[9px] font-black text-slate-400 uppercase tracking-widest">Invoice Details</span>
                                    <p className="text-sm font-bold text-slate-800">
                                        No: {selectedManualTicket.manualInvoiceNo || 'N/A'}
                                    </p>
                                    {selectedManualTicket.manualInvoiceDate && (
                                        <p className="text-xs text-slate-500 font-semibold">
                                            Date: {formatDate(selectedManualTicket.manualInvoiceDate)}
                                        </p>
                                    )}
                                </div>

                                {/* Product Info */}
                                <div className="p-4 bg-slate-50 border border-slate-100 rounded-2xl space-y-2">
                                    <span className="block text-[9px] font-black text-slate-400 uppercase tracking-widest">Product Details</span>
                                    <p className="text-sm font-bold text-slate-800">{selectedManualTicket.manualProductName || selectedManualTicket.productId?.productName || 'N/A'}</p>
                                    {selectedManualTicket.assetId?.serialNumber && (
                                        <p className="text-xs text-slate-500 font-semibold">
                                            Serial No: <span className="font-mono">{selectedManualTicket.assetId.serialNumber}</span>
                                        </p>
                                    )}
                                </div>
                            </div>

                            {/* Ticket Details */}
                            <div className="p-5 border border-slate-100 rounded-2xl space-y-3 bg-white">
                                <div className="flex flex-wrap items-center gap-3">
                                    <span className="px-3 py-1 rounded-full text-xs font-bold text-white" style={{ backgroundColor: selectedManualTicket.priorityId?.color || '#64748b' }}>
                                        {selectedManualTicket.priorityId?.name || 'Medium'}
                                    </span>
                                    <span className="px-3 py-1 rounded-full text-[10px] font-black border uppercase tracking-wider bg-slate-50 text-slate-500 border-slate-200">
                                        {selectedManualTicket.status}
                                    </span>
                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-100">
                                        Source: {selectedManualTicket.source}
                                    </span>
                                </div>
                                <h4 className="text-lg font-bold text-slate-900 border-b border-slate-50 pb-2">{selectedManualTicket.issueTitle}</h4>
                                <div className="text-sm text-slate-600 font-semibold whitespace-pre-wrap leading-relaxed">
                                    {(selectedManualTicket.description || '').split('--- Uploaded Images ---')[0].trim() || 'No description provided.'}
                                </div>
                            </div>

                            {/* Images Grid */}
                            {hasPhotos && (
                                <div className="space-y-3">
                                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 border-b border-slate-100 pb-2">Device & Invoice Images</h4>
                                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-4">
                                        {['front', 'back', 'left', 'right', 'invoice'].map((key) => {
                                            const url = images[key];
                                            if (!url) return null;
                                            return (
                                                <div key={key} className="space-y-1.5">
                                                    <span className="block text-[8px] font-black text-slate-400 uppercase tracking-widest capitalize">{key} view</span>
                                                    <a href={url} target="_blank" rel="noopener noreferrer" className="block relative aspect-[4/3] rounded-2xl overflow-hidden border border-slate-200 hover:scale-105 transition-transform active:scale-95 group shadow-sm bg-slate-50">
                                                        <img src={url} alt={`${key} view`} className="w-full h-full object-cover" />
                                                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-[9px] font-black uppercase tracking-widest transition-opacity">
                                                            View Full Size
                                                        </div>
                                                    </a>
                                                </div>
                                            );
                                        })}
                                        {images.other.map((url, index) => (
                                            <div key={index} className="space-y-1.5">
                                                <span className="block text-[8px] font-black text-slate-400 uppercase tracking-widest">Attachment {index + 1}</span>
                                                <a href={url} target="_blank" rel="noopener noreferrer" className="block relative aspect-[4/3] rounded-2xl overflow-hidden border border-slate-200 hover:scale-105 transition-transform active:scale-95 group shadow-sm bg-slate-50">
                                                    <img src={url} alt={`attachment-${index}`} className="w-full h-full object-cover" />
                                                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-[9px] font-black uppercase tracking-widest transition-opacity">
                                                        View Full Size
                                                    </div>
                                                </a>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })()}
            </Modal>

            <ImportWizard
                isOpen={isImportOpen}
                onClose={() => setIsImportOpen(false)}
                title="Import Support Tickets"
                module="tickets"
                templateName="ticket_import_template.xlsx"
                onDownloadTemplate={importService.getTicketTemplate}
                onImported={() => {
                    // The import can add priorities, categories and types (cached CSM masters).
                    invalidateApiCache('/csm');
                    fetchTickets();
                    fetchTicketCustomers();
                }}
            />
        </div>
    );
};

export default CSMTickets;
