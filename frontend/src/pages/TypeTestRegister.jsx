import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { typeTestService, userService, uploadService } from '../services/api';
import { formatDate, formatDateTime, resolveImageUrl } from '../utils/helpers';
import {
    MdDashboard, MdListAlt, MdInventory2, MdSchedule, MdFactCheck, MdAdd, MdDownload,
    MdCloudUpload, MdAssignment, MdVerified, MdUpdate, MdErrorOutline, MdInfoOutline, MdArrowBack, MdPendingActions,
    MdMinimize, MdOpenInFull, MdClose, MdFlag
} from 'react-icons/md';
import { toast } from 'react-toastify';
import { useAuth } from '../context/AuthContext';
import usePermission from '../hooks/usePermission';
import DateInput from '../components/DateInput';
import SearchableSelect from '../components/SearchableSelect';
import { byLatestTest } from '../utils/typeTests';
import * as XLSX from 'xlsx';

const TEST_STATUSES = ['Not Started', 'In Progress', 'Valid', 'Expired', 'Renewal In Progress'];
const TEST_RESULTS = ['Pending', 'Pass', 'Fail', 'Not Applicable'];
const RENEWAL_STATUSES = ['Not Due', 'Upcoming', 'In Progress', 'Submitted', 'Renewed', 'Overdue'];

const PAGES = [
    { key: 'dashboard', label: 'Dashboard', icon: MdDashboard },
    { key: 'tests', label: 'Type Test Records', icon: MdListAlt },
    { key: 'products', label: 'Product & Model Master', icon: MdInventory2 },
    { key: 'renewals', label: 'Renewal Worklist', icon: MdSchedule },
    { key: 'pending', label: 'Pending Records', icon: MdPendingActions }
];

const INPUT = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 text-sm text-slate-700 font-semibold rounded-xl focus:outline-none focus:border-teal-500 focus:bg-white';
const SELECT_BUTTON = `${INPUT} flex items-center justify-between gap-2 text-left`;
const LABEL = 'block text-xs font-bold text-slate-500 mb-1 uppercase';
const PANEL = 'min-w-0 bg-white border border-slate-100 rounded-2xl p-5 shadow-sm';
const TH = 'py-3.5 px-4 text-left text-xs font-bold text-slate-400 uppercase bg-slate-50/50 border-b border-slate-100 whitespace-nowrap';
const TD = 'py-3 px-4 align-top border-b border-slate-50 text-sm font-semibold text-slate-600';
const TDN = `${TD} whitespace-nowrap`;
const PRIMARY = 'flex items-center justify-center gap-1.5 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:bg-teal-400 text-white text-sm font-black rounded-xl shadow-md hover:shadow-lg transition-all';
const SECONDARY = 'flex items-center justify-center gap-1.5 px-4 py-2.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 text-sm font-black rounded-xl transition-all';
const SMALL = 'whitespace-nowrap px-2.5 py-1.5 border border-slate-200 bg-white hover:bg-teal-50 hover:border-teal-200 hover:text-teal-700 rounded-lg text-xs font-bold text-slate-600 transition';
const NOTICE = 'flex items-start gap-2 px-4 py-3 rounded-xl bg-teal-50 border border-teal-100 text-teal-800 text-[13px] font-semibold';

const badgeTone = (s) => {
    if (['Valid', 'Renewed', 'Active'].includes(s)) return 'bg-emerald-50 text-emerald-700 border-emerald-100';
    if (['Expired', 'Overdue', 'Inactive'].includes(s)) return 'bg-rose-50 text-rose-700 border-rose-100';
    if (['Upcoming', 'In Progress', 'Renewal In Progress', 'Submitted'].includes(s)) return 'bg-amber-50 text-amber-700 border-amber-100';
    if (s === 'Not Started') return 'bg-slate-50 text-slate-600 border-slate-200';
    return 'bg-primary-50 text-primary-700 border-primary-100';
};
const Badge = ({ value }) => (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-bold whitespace-nowrap ${badgeTone(value)}`}>{value || 'Not set'}</span>
);

// Red, yellow and green flags of the Testing pipeline (client, 2026-12-29). Every record has one:
// red when its certificate has expired, green when it is valid for more than FLAG_DUE_DAYS more
// days, yellow for everything still to be done (testing, or a renewal that is due).
const FLAG_DUE_DAYS = 90;
const FLAGS = [
    { key: 'red', label: 'Red', hint: 'Expired', text: 'text-rose-500', bar: 'bg-rose-500' },
    { key: 'yellow', label: 'Yellow', hint: `Testing pending or due in ${FLAG_DUE_DAYS} days`, text: 'text-amber-400', bar: 'bg-amber-400' },
    { key: 'green', label: 'Green', hint: 'Valid', text: 'text-emerald-500', bar: 'bg-emerald-500' }
];
const flagOf = (r) => {
    if (r.displayStatus === 'Expired') return 'red';
    if (r.displayStatus !== 'Valid') return 'yellow';
    const days = r.daysToExpiry;
    return days !== null && days !== undefined && days <= FLAG_DUE_DAYS ? 'yellow' : 'green';
};
const Flag = ({ value, size = 18 }) => {
    const flag = FLAGS.find(f => f.key === value);
    return <MdFlag size={size} className={`shrink-0 ${flag.text}`} role="img" aria-label={`${flag.label} flag`} title={`${flag.label} flag: ${flag.hint}`} />;
};

const toInputDate = (d) => (d ? new Date(d).toISOString().split('T')[0] : '');
const productText = (p) => (p ? `${p.productCode ? `${p.productCode} — ` : ''}${p.productName || ''}` : '');
const mgrText = (m, empty = 'Not set') => {
    if (!m || typeof m !== 'object') return empty;
    const code = String(m.code || '').trim();
    const description = String(m.description || '').trim();
    return (code.toLowerCase() === description.toLowerCase() ? code : [code, description].filter(Boolean).join(' - ')) || empty;
};
const mgr4Text = (p) => mgrText(p?.mgr4);
// Product Category is the product's MGR2 and Sub Category its MGR3 in Product Master (client, 2026-12-26).
const categoryText = (p) => mgrText(p?.mgr2, '');
const subCategoryText = (p) => mgrText(p?.mgr3, '');
const idText = (v) => String(v?._id || v || '');
// What the form keeps of a chosen product (populated mgr2 / mgr3 / mgr4).
const productFields = (p) => ({
    productId: idText(p), productCode: p?.productCode || '', productName: p?.productName || '', productMgr4: mgr4Text(p),
    categoryId: idText(p?.mgr2), subCategoryId: idText(p?.mgr3)
});
const fmt = (d) => (d ? formatDate(d) : '—');
const muted = 'text-xs text-slate-500';
const expiryNote = (r) => {
    if (r.daysToExpiry === null || r.daysToExpiry === undefined) return 'No expiry';
    return r.daysToExpiry < 0 ? `${Math.abs(r.daysToExpiry)} days overdue` : `${r.daysToExpiry} days left`;
};
const nextReminderText = (r) => {
    if (!r.currentCertificate?.validUntil) return 'No expiry date';
    if (!r.nextReminder) return 'All reminders sent';
    // A milestone already reached is picked up by the next scheduler run (every 15 minutes).
    if (new Date(r.nextReminder.remindOn) <= new Date()) return `${r.nextReminder.leadDays} day milestone (sending now)`;
    return `${r.nextReminder.leadDays} day milestone (${fmt(r.nextReminder.remindOn)})`;
};

const EMPTY_FORM = {
    categoryId: '', subCategoryId: '', productId: '', productCode: '', productName: '', productMgr4: '', modelName: '', testName: '', testStandard: '', testingAgency: '',
    status: 'Not Started', testResult: 'Pending', testStartDate: '', testCompletionDate: '',
    certificateNo: '', issueDate: '', validUntil: '', documentUrl: '', ackDocumentUrl: '',
    ownerId: '', conductedByEmail: '', reminderLeadDays: '', renewalStatus: 'Not Due',
    nextAction: '', nextActionDate: '', remarks: ''
};
// "120, 60, 15" -> ['120', '60', '15']; null when something else was typed.
const parseLeadDays = (text) => {
    const parts = String(text || '').split(/[\s,]+/).filter(Boolean);
    return parts.length && parts.every(p => /^\d{1,4}$/.test(p) && Number(p) > 0 && Number(p) <= 3650) ? parts : null;
};

const emailOf = (r) => r.conductedByEmail || r.ownerId?.email || '';

const EMPTY_RENEWAL = { renewalStatus: 'Not Due', nextAction: '', nextActionDate: '', certificateNo: '', validUntil: '', documentUrl: '', note: '' };

// Styled hover/focus tooltip. Rendered into <body> with fixed positioning so it is not
// clipped by the scrolling product dropdown; it flips below the target near the screen top.
const Tooltip = ({ content, children, className = '' }) => {
    const [pos, setPos] = useState(null);
    const show = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const below = r.top < 80;
        setPos({ left: r.left + r.width / 2, top: below ? r.bottom + 8 : r.top - 8, below });
    };
    const hide = () => setPos(null);
    return (
        <span className={className} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
            {children}
            {pos && content && createPortal(
                <div
                    role="tooltip"
                    style={{ position: 'fixed', left: pos.left, top: pos.top, transform: `translate(-50%, ${pos.below ? '0' : '-100%'})` }}
                    className="z-[10000] pointer-events-none max-w-xs px-3 py-2 rounded-lg bg-slate-900 text-white shadow-xl"
                >
                    {content}
                    <span
                        className={`absolute left-1/2 -translate-x-1/2 border-[6px] border-transparent ${pos.below ? 'bottom-full border-b-slate-900' : 'top-full border-t-slate-900'}`}
                    />
                </div>,
                document.body
            )}
        </span>
    );
};

const Mgr4Tip = ({ value, name }) => (
    <>
        {name && <div className="text-xs font-bold mb-1.5">{name}</div>}
        <div className="text-[10px] font-black uppercase tracking-wider text-teal-300">MGR4 FG</div>
        <div className="text-xs font-semibold">{value || 'Not set'}</div>
    </>
);

// PDF, Word or a photo / scan. Images go through the image upload, which takes up to 5 MB.
const FILE_ACCEPT = '.pdf,.doc,.docx,.png,.jpg,.jpeg';
const FileField = ({ id, value, onChange, noun = 'certificate' }) => {
    const [uploading, setUploading] = useState(false);
    const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
    const handleFile = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const isImage = /\.(png|jpe?g)$/i.test(file.name);
        const maxMb = isImage ? 5 : 10;
        const problem = !isImage && !/\.(pdf|docx?)$/i.test(file.name) ? 'Choose a PDF, Word, PNG or JPG file.'
            : file.size > maxMb * 1024 * 1024 ? `${isImage ? 'An image' : 'The file'} must be ${maxMb} MB or smaller.` : '';
        if (problem) {
            toast.error(problem);
            e.target.value = '';
            return;
        }
        setUploading(true);
        try {
            const res = await (isImage ? uploadService.uploadImage(file) : uploadService.uploadPdf(file));
            const url = res.data?.url || res.data?.fileUrl || res.data?.imageUrl;
            if (!url) throw new Error('Upload did not return a file URL');
            onChange(url);
            toast.success(`${Noun} uploaded.`);
        } catch (err) {
            console.error(`${Noun} upload failed:`, err);
            toast.error(err.response?.data?.message || `Failed to upload the ${noun}.`);
        } finally {
            setUploading(false);
            e.target.value = '';
        }
    };
    return (
        <div>
            <label htmlFor={id} className={`inline-flex items-center gap-1.5 px-3 py-2 border border-dashed border-teal-300 bg-teal-50 text-teal-700 text-xs font-bold rounded-xl cursor-pointer hover:bg-teal-100 ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
                <MdCloudUpload size={16} /> {uploading ? 'Uploading...' : value ? `Replace ${noun}` : `Upload ${noun}`}
            </label>
            <input id={id} type="file" accept={FILE_ACCEPT} onChange={handleFile} disabled={uploading} className="hidden" />
            <div className={`${muted} mt-1.5`}>
                {uploading ? 'Uploading...' : value ? (
                    <>Current file: <a href={resolveImageUrl(value)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View {noun}</a>
                        {' '}<button type="button" onClick={() => onChange('')} className="text-red-600 font-semibold ml-1">Remove</button></>
                ) : `No ${noun} uploaded. PDF or Word up to 10 MB, PNG or JPG up to 5 MB.`}
            </div>
        </div>
    );
};

const Field = ({ label, htmlFor, full, wide, children }) => (
    <div className={`min-w-0 ${full ? 'sm:col-span-2 lg:col-span-3' : wide ? 'lg:col-span-2' : ''}`}>
        <label htmlFor={htmlFor} className={LABEL}>{label}</label>
        {children}
    </div>
);

// The dropdowns above Product & Model Master.
const EMPTY_PRODUCT_FILTERS = { code: '', category: '', subCategory: '', name: '', model: '', conductedBy: '', status: '' };
const PRODUCT_FILTERS = [
    ['code', 'All product codes'], ['category', 'All product categories'], ['subCategory', 'All sub categories'], ['name', 'All product names'],
    ['model', 'All models'], ['conductedBy', 'All test conducted by'], ['status', 'All statuses']
];

const TypeTestRegister = () => {
    const { user: currentUser, can } = useAuth();
    const { canCreate, canModify, canDelete } = usePermission('master_type_tests');
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const page = PAGES.some(p => p.key === searchParams.get('tab')) ? searchParams.get('tab') : 'dashboard';

    const [records, setRecords] = useState([]);
    const [loading, setLoading] = useState(true);
    const [users, setUsers] = useState([]);

    // Filters per section
    const [testSearch, setTestSearch] = useState('');
    const [testStatus, setTestStatus] = useState('');
    const [activeFilter, setActiveFilter] = useState('active');
    const [productSearch, setProductSearch] = useState('');
    const [productFilters, setProductFilters] = useState(EMPTY_PRODUCT_FILTERS);
    const [renewalSearch, setRenewalSearch] = useState('');
    const [renewalFilter, setRenewalFilter] = useState('');
    // Dashboard card or pipeline row the user clicked; '' shows upcoming renewals.
    const [dashFilter, setDashFilter] = useState('');
    // Products marked "Applicable for Test Type" with no tested record yet.
    const [pending, setPending] = useState([]);
    const [pendingSearch, setPendingSearch] = useState('');

    // Dialogs
    const [formOpen, setFormOpen] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [form, setForm] = useState(EMPTY_FORM);
    const [renewalRecord, setRenewalRecord] = useState(null);
    const [renewal, setRenewal] = useState(EMPTY_RENEWAL);
    const [historyRecord, setHistoryRecord] = useState(null);
    const [saving, setSaving] = useState(false);
    // The form put aside with Minimize: its entries stay, shown as a bar until restored or closed.
    const [minimized, setMinimized] = useState(false);
    // Dropdowns of the form: MGR2 / MGR3 values and the products applicable for type test.
    const [options, setOptions] = useState({ categories: [], subCategories: [], products: [], state: 'loading' });

    const showPage = (key) => setSearchParams({ tab: key });
    const setField = (field, value) => setForm(prev => ({ ...prev, [field]: value }));

    const loadOptions = () => typeTestService.getFormOptions()
        .then(res => setOptions({ categories: [], subCategories: [], products: [], ...res.data, state: 'ready' }))
        .catch(err => {
            console.error('Failed to load the product dropdowns:', err);
            setOptions(prev => ({ ...prev, state: 'error' }));
        });

    // Category -> sub category -> product. A change above clears a choice below that no longer fits;
    // choosing a product first fills its category and sub category.
    const NO_PRODUCT = { productId: '', productCode: '', productName: '', productMgr4: '' };
    const chooseCategory = (categoryId) => setForm(prev => ({ ...prev, ...NO_PRODUCT, categoryId, subCategoryId: '' }));
    const chooseSubCategory = (subCategoryId) => setForm(prev => ({ ...prev, ...NO_PRODUCT, subCategoryId }));
    const chooseProduct = (id) => {
        const product = options.products.find(p => p._id === id);
        setForm(prev => (product ? { ...prev, ...productFields(product) } : { ...prev, ...NO_PRODUCT }));
    };
    // The Email ID follows the person, and can still be changed.
    const chooseConductedBy = (ownerId) => setForm(prev => ({
        ...prev, ownerId, conductedByEmail: users.find(u => u._id === ownerId)?.email || ''
    }));

    const loadPending = () => typeTestService.getPending()
        .then(res => setPending(res.data || []))
        .catch(err => console.error('Failed to load pending products:', err));

    const loadRecords = async () => {
        loadPending();
        try {
            const res = await typeTestService.getAll();
            setRecords(res.data || []);
        } catch (err) {
            console.error('Failed to load type tests:', err);
            toast.error('Failed to load type test records.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadRecords();
        loadOptions();
        userService.getAll({ limit: 1000 })
            .then(res => setUsers(res.data?.data || res.data?.docs || res.data || []))
            .catch(err => console.error('Failed to load users:', err));
    }, []);

    // Notification links open a record's history: /type-tests?open=<id>
    useEffect(() => {
        const openId = searchParams.get('open');
        if (!openId) return;
        setSearchParams({ tab: 'renewals', history: openId }, { replace: true });
    }, [searchParams]);

    const activeRecords = useMemo(() => records.filter(r => r.isActive), [records]);

    const replaceRecord = (updated) => {
        setRecords(prev => prev.map(r => (r._id === updated._id ? updated : r)));
        loadPending();
        if (historyRecord?._id === updated._id) {
            typeTestService.getById(updated._id).then(res => setHistoryRecord(res.data)).catch(() => {});
        }
    };

    /* ---------------- Create / edit ---------------- */

    // The form is a full screen of its own, addressed as ?form=new or ?form=<record id>,
    // so the browser Back button and a page refresh behave like any other screen.
    // A typed or bookmarked address does not open a form the user may not use.
    const requestedForm = searchParams.get('form');
    const formParam = (requestedForm === 'new' ? canCreate : canModify) ? requestedForm : null;

    const fillForm = (record = null, preset = {}) => {
        if (record) {
            const c = record.currentCertificate || {};
            setEditingId(record._id);
            setForm({
                ...productFields(record.productId),
                modelName: record.modelName || '',
                testName: record.testName || '',
                testStandard: record.testStandard || '',
                testingAgency: record.testingAgency || '',
                status: record.status,
                testResult: record.testResult || 'Pending',
                testStartDate: toInputDate(record.testStartDate),
                testCompletionDate: toInputDate(c.testCompletionDate),
                certificateNo: c.certificateNo || '',
                issueDate: toInputDate(c.issueDate),
                validUntil: toInputDate(c.validUntil),
                documentUrl: c.documentUrl || '',
                ackDocumentUrl: record.ackDocumentUrl || '',
                ownerId: record.ownerId?._id || record.ownerId || '',
                ownerName: record.ownerId?.name || '',
                conductedByEmail: record.conductedByEmail || record.ownerId?.email || '',
                reminderLeadDays: (record.reminderLeadDays || []).join(', '),
                renewalStatus: record.renewalStatus || 'Not Due',
                nextAction: record.nextAction || '',
                nextActionDate: toInputDate(record.nextActionDate),
                remarks: record.remarks || ''
            });
        } else {
            setEditingId(null);
            setForm({ ...EMPTY_FORM, ownerId: currentUser?.id || '', conductedByEmail: currentUser?.email || '', ...preset });
        }
        setMinimized(false);
        setFormOpen(true);
        window.scrollTo(0, 0);
    };

    const openTestPage = (record = null, preset = {}) => {
        if (minimized && !window.confirm('A minimized test record form is still open. Discard what was entered in it?')) return;
        fillForm(record, preset);
        setSearchParams({ tab: page, form: record?._id || 'new' });
    };

    const minimizeForm = () => {
        setMinimized(true);
        setFormOpen(false);
        setSearchParams({ tab: page });
    };
    const restoreForm = () => {
        setMinimized(false);
        setFormOpen(true);
        setSearchParams({ tab: page, form: editingId || 'new' });
        window.scrollTo(0, 0);
    };

    const closeForm = () => {
        setMinimized(false);
        setFormOpen(false);
        setSearchParams({ tab: page }, { replace: true });
    };

    useEffect(() => {
        if (!formParam) {
            if (formOpen) setFormOpen(false);
            return;
        }
        if (formOpen || loading) return;
        // Browser Forward to a minimized form brings it back as it was.
        if (minimized && formParam === (editingId || 'new')) {
            setMinimized(false);
            setFormOpen(true);
            return;
        }
        if (formParam === 'new') {
            fillForm();
        } else {
            const record = records.find(r => r._id === formParam);
            if (record) fillForm(record);
            else setSearchParams({ tab: page }, { replace: true });
        }
    }, [formParam, loading]);

    const saveTest = async (e) => {
        e.preventDefault();
        if (!form.productId) return toast.warning('Select the product name.');
        if (!form.testName.trim()) return toast.warning('Enter the test name.');
        if (!form.ownerId) return toast.warning('Select who conducted the test.');
        const leadDays = parseLeadDays(form.reminderLeadDays);
        if (!leadDays) return toast.warning('Enter the reminder lead times in days, separated by commas, e.g. 120, 60, 15.');
        if ((form.certificateNo || form.validUntil) && !(form.certificateNo && form.validUntil)) {
            return toast.warning('Enter both the certificate number and the valid until date.');
        }
        if (form.status === 'Valid' && !form.validUntil) return toast.warning('A Valid test needs a certificate and valid until date.');

        const { productCode: _productCode, productName: _productName, productMgr4: _productMgr4, categoryId: _categoryId, subCategoryId: _subCategoryId, ...fields } = form;
        const payload = { ...fields, reminderLeadDays: leadDays.join(',') };
        setSaving(true);
        try {
            if (editingId) {
                const res = await typeTestService.update(editingId, payload);
                replaceRecord(res.data);
                toast.success('Type test record updated.');
            } else {
                const res = await typeTestService.create(payload);
                setRecords(prev => [res.data, ...prev]);
                loadPending();
                toast.success(payload.conductedByEmail ? `Type test record created. An email goes to ${payload.conductedByEmail}.` : 'Type test record created.');
            }
            closeForm();
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not save the record.');
        } finally {
            setSaving(false);
        }
    };

    /* ---------------- Renewal & history screens ---------------- */

    // Like the form, these are full screens addressed as ?renewal=<id> and ?history=<id>.
    const renewalParam = canModify ? searchParams.get('renewal') : null;
    const historyParam = searchParams.get('history');

    const fillRenewal = (record) => {
        setRenewalRecord(record);
        setRenewal({
            ...EMPTY_RENEWAL,
            renewalStatus: record.renewalState === 'Overdue' ? 'Overdue' : (record.renewalStatus || 'Not Due'),
            nextAction: record.nextAction || '',
            nextActionDate: toInputDate(record.nextActionDate)
        });
        window.scrollTo(0, 0);
    };

    const openRenewalPage = (record) => {
        fillRenewal(record);
        setSearchParams({ tab: page, renewal: record._id });
    };

    const closeRenewal = () => {
        setRenewalRecord(null);
        setSearchParams({ tab: page }, { replace: true });
    };

    // The list copy shows at once; the full record adds who closed each old certificate.
    const loadHistory = (id) => typeTestService.getById(id)
        .then(res => setHistoryRecord(res.data))
        .catch(() => {
            toast.error('Could not open that type test record.');
            setSearchParams({ tab: page }, { replace: true });
        });

    const openHistoryPage = (record) => {
        setHistoryRecord(record);
        window.scrollTo(0, 0);
        setSearchParams({ tab: page, history: record._id });
        loadHistory(record._id);
    };

    const closeHistory = () => {
        setHistoryRecord(null);
        setSearchParams({ tab: page }, { replace: true });
    };

    // Keep the screens in step with the address bar (Back / Forward / refresh).
    useEffect(() => {
        if (!renewalParam) {
            if (renewalRecord) setRenewalRecord(null);
        } else if (!renewalRecord && !loading) {
            const record = records.find(r => r._id === renewalParam);
            if (record) fillRenewal(record);
            else setSearchParams({ tab: page }, { replace: true });
        }
    }, [renewalParam, loading]);

    useEffect(() => {
        if (!historyParam) {
            if (historyRecord) setHistoryRecord(null);
        } else if (historyRecord?._id !== historyParam) {
            window.scrollTo(0, 0);
            loadHistory(historyParam);
        }
    }, [historyParam]);

    const saveRenewal = async (e) => {
        e.preventDefault();
        const id = renewalRecord._id;
        setSaving(true);
        try {
            let res;
            if (renewal.renewalStatus === 'Renewed') {
                if (!renewal.certificateNo || !renewal.validUntil) {
                    setSaving(false);
                    return toast.warning('Enter the new certificate number and valid-until date to mark the renewal complete.');
                }
                res = await typeTestService.recordCertificate(id, {
                    certificateNo: renewal.certificateNo,
                    validUntil: renewal.validUntil,
                    issueDate: toInputDate(new Date()),
                    documentUrl: renewal.documentUrl,
                    testingAgency: renewalRecord.testingAgency,
                    remarks: renewal.note
                });
            } else {
                res = await typeTestService.recordProgress(id, {
                    renewalStatus: renewal.renewalStatus,
                    nextAction: renewal.nextAction,
                    nextActionDate: renewal.nextActionDate,
                    documentUrl: renewal.documentUrl || undefined,
                    note: renewal.note
                });
            }
            replaceRecord(res.data);
            closeRenewal();
            toast.success(renewal.renewalStatus === 'Renewed' ? 'Renewal recorded. Old certificate closed.' : 'Renewal progress saved.');
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not save the renewal.');
        } finally {
            setSaving(false);
        }
    };

    /* ---------------- Active / delete ---------------- */

    const setGroupActive = async (group, isActive) => {
        if (!isActive && !window.confirm('Mark this product inactive? Its history will be retained and future renewal reminders will be excluded.')) return;
        try {
            const results = await Promise.all(group.records
                .filter(r => r.isActive !== isActive)
                .map(r => typeTestService.setActive(r._id, isActive, isActive ? '' : 'Product discontinued')));
            results.forEach(res => replaceRecord(res.data));
            toast.success(isActive ? 'Product reactivated.' : 'Product marked inactive. Reminders stopped.');
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not update the product.');
        }
    };

    const toggleRecordActive = async (record) => {
        if (record.isActive && !window.confirm('Mark this test record inactive? Reminders will stop.')) return;
        try {
            const res = await typeTestService.setActive(record._id, !record.isActive, record.isActive ? 'Product discontinued' : '');
            replaceRecord(res.data);
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not update the record.');
        }
    };

    const deleteRecord = async (record) => {
        if (!window.confirm('Delete this type test record and its certificate history? This cannot be undone.')) return;
        try {
            await typeTestService.delete(record._id);
            setRecords(prev => prev.filter(r => r._id !== record._id));
            loadPending();
            closeHistory();
            toast.success('Type test record deleted.');
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not delete the record.');
        }
    };

    /* ---------------- Export ---------------- */

    const exportCSV = () => {
        const rows = records.map(r => ({
            'Product Code': r.productId?.productCode || '',
            'Product Category': categoryText(r.productId),
            'Sub Category': subCategoryText(r.productId),
            'Product Name': r.productId?.productName || '',
            'Model': r.modelName || '',
            'Test Name': r.testName || '',
            'Standard': r.testStandard || '',
            'Testing Laboratory': r.testingAgency || '',
            'Test Status': r.displayStatus,
            'Test Result': r.testResult || '',
            'Certificate Number': r.currentCertificate?.certificateNo || '',
            'Issue Date': toInputDate(r.currentCertificate?.issueDate),
            'Completion Date': toInputDate(r.currentCertificate?.testCompletionDate),
            'Valid Until': toInputDate(r.currentCertificate?.validUntil),
            'Test Conducted By': r.ownerId?.name || '',
            'Email ID': emailOf(r),
            'Reminder Lead Times (Days)': (r.reminderLeadDays || []).join(', '),
            'Test Start Acknowledgement Receipt': r.ackDocumentUrl ? resolveImageUrl(r.ackDocumentUrl) : '',
            'Renewal Status': r.renewalState,
            'Next Action': r.nextAction || '',
            'Action Due Date': toInputDate(r.nextActionDate),
            'Document': r.currentCertificate?.documentUrl ? resolveImageUrl(r.currentCertificate.documentUrl) : ''
        }));
        if (!rows.length) return toast.warning('No records to export.');
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Type Tests');
        XLSX.writeFile(wb, 'type-test-records.csv', { bookType: 'csv' });
    };

    /* ---------------- Derived lists ---------------- */

    const productName = (r) => r.productId?.productName || 'Unknown product';
    const byExpiry = (a, b) => (toInputDate(a.currentCertificate?.validUntil) || '9999').localeCompare(toInputDate(b.currentCertificate?.validUntil) || '9999');

    // Each card's count is the length of its rows, so clicking a card lists exactly what it counts.
    const hasExpiry = (r) => r.daysToExpiry !== null && r.daysToExpiry !== undefined;
    const dashboardCards = [
        { key: 'total', label: 'Total Test Records', hint: 'All recorded tests', icon: <MdAssignment size={20} />, color: 'from-teal-500 to-emerald-600', rows: records },
        { key: 'valid', label: 'Valid Certificates', hint: 'Currently within validity', icon: <MdVerified size={20} />, color: 'from-primary-500 to-primary-600', rows: activeRecords.filter(r => r.displayStatus === 'Valid') },
        { key: 'due', label: 'Renewals Due ≤ 90 Days', hint: 'Including already overdue', icon: <MdUpdate size={20} />, color: 'from-amber-400 to-orange-500', rows: activeRecords.filter(r => hasExpiry(r) && r.daysToExpiry <= 90) },
        { key: 'expired', label: 'Expired Certificates', hint: 'Requires review', icon: <MdErrorOutline size={20} />, color: 'from-rose-500 to-red-600', rows: activeRecords.filter(r => r.displayStatus === 'Expired') },
        // Products, not test records, so it opens its own tab instead of filtering the table below.
        { key: 'pending', label: 'Pending Records', hint: 'Applicable, not yet tested', icon: <MdPendingActions size={20} />, color: 'from-violet-500 to-purple-600', rows: pending, go: () => showPage('pending') }
    ];
    const pipeline = TEST_STATUSES.map(s => ({ key: `status:${s}`, label: s, rows: activeRecords.filter(r => r.displayStatus === s) }));
    const flagGroups = FLAGS.map(f => ({ ...f, key: `flag:${f.key}`, flag: f.key, label: `${f.label} flag`, rows: activeRecords.filter(r => flagOf(r) === f.key) }));
    const dashSelection = [...dashboardCards.filter(c => !c.go), ...pipeline, ...flagGroups].find(c => c.key === dashFilter);
    const toggleDashFilter = (key) => setDashFilter(prev => (prev === key ? '' : key));
    const upcoming = activeRecords.filter(r => hasExpiry(r) && r.daysToExpiry <= 180).sort(byExpiry).slice(0, 8);
    const dashRows = dashSelection ? [...dashSelection.rows].sort(byExpiry) : upcoming;

    const testList = records.filter(r => {
        const hay = [r.productId?.productCode, categoryText(r.productId), subCategoryText(r.productId), r.productId?.productName, r.modelName, r.testName, r.testStandard, r.currentCertificate?.certificateNo, r.ownerId?.name, emailOf(r)].join(' ').toLowerCase();
        return hay.includes(testSearch.toLowerCase())
            && (!testStatus || r.displayStatus === testStatus)
            && (activeFilter === 'all' || (activeFilter === 'active' ? r.isActive : !r.isActive));
    }).sort(byExpiry);

    const productGroups = useMemo(() => {
        const map = new Map();
        records.forEach(r => {
            const key = `${r.productId?._id || r.productId}|${r.modelName || ''}`;
            if (!map.has(key)) map.set(key, { key, product: r.productId || {}, modelName: r.modelName || '', records: [] });
            map.get(key).records.push(r);
        });
        return [...map.values()].map(g => ({
            ...g,
            status: g.records.some(r => r.isActive) ? 'Active' : 'Inactive',
            ownerNames: [...new Set(g.records.map(r => r.ownerId?.name).filter(Boolean))]
        })).map(g => ({
            ...g,
            owners: g.ownerNames.join(', '),
            // The values each dropdown filter compares.
            values: {
                code: [g.product.productCode], category: [categoryText(g.product)], subCategory: [subCategoryText(g.product)],
                name: [g.product.productName], model: [g.modelName], conductedBy: g.ownerNames, status: [g.status]
            }
        }));
    }, [records]);
    const fitsProductFilters = (g, except) => PRODUCT_FILTERS.every(([key]) => key === except || !productFilters[key] || g.values[key].includes(productFilters[key]));
    const productList = productGroups.filter(g => {
        const hay = [g.product.productCode, categoryText(g.product), subCategoryText(g.product), g.product.productName, g.modelName, g.owners].join(' ').toLowerCase();
        return hay.includes(productSearch.toLowerCase()) && fitsProductFilters(g);
    });
    // Each dropdown offers what the other dropdowns leave, and always its own choice.
    const productFilterOptions = (key) => [...new Set([
        ...productGroups.filter(g => fitsProductFilters(g, key)).flatMap(g => g.values[key]), productFilters[key]
    ].filter(Boolean))].sort((x, y) => x.localeCompare(y, 'en', { sensitivity: 'base', numeric: true }));

    const renewalList = activeRecords.filter(r => {
        const hay = [categoryText(r.productId), subCategoryText(r.productId), r.productId?.productName, r.productId?.productCode, r.modelName, r.ownerId?.name, emailOf(r), r.currentCertificate?.certificateNo, r.testName].join(' ').toLowerCase();
        return hay.includes(renewalSearch.toLowerCase()) && (!renewalFilter || r.renewalState === renewalFilter);
    }).sort(byExpiry);

    const Empty = ({ cols, children }) => <tr><td colSpan={cols} className="text-center py-6 text-sm text-slate-500">{children}</td></tr>;
    // Long product names are cut to two lines (the model line to one); hovering shows them in full.
    const ProductCell = ({ r, sub }) => (
        <td className={`${TD} min-w-[220px] max-w-[340px]`}>
            <span className={`${muted} block break-words`}>{categoryText(r.productId) || 'No category'} / {subCategoryText(r.productId) || 'No sub category'}</span>
            <Tooltip content={<Mgr4Tip value={mgr4Text(r.productId)} name={productName(r)} />} className="block">
                <b className="text-slate-900 cursor-help line-clamp-2 break-words">{productName(r)}</b>
            </Tooltip>
            <span className={`${muted} block truncate`} title={sub}>{sub}</span>
        </td>
    );

    const headingRow = (title, subtitle, action) => (
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
                <h2 className="text-lg font-black text-slate-900 tracking-tight">{title}</h2>
                <div className="text-xs text-slate-500 font-semibold">{subtitle}</div>
            </div>
            {action}
        </div>
    );

    // Other test records already kept for the chosen product, latest test first, shown under
    // the form so the earlier test can be read while the next one is entered.
    const previousRecords = form.productId
        ? records
            .filter(r => String(r.productId?._id || r.productId) === String(form.productId) && r._id !== editingId)
            .sort(byLatestTest)
        : [];

    const Detail = ({ label, children }) => (
        <div className="min-w-0">
            <div className="text-[11px] font-bold text-slate-400 uppercase">{label}</div>
            <div className="text-sm font-semibold text-slate-700 break-words">{children || '—'}</div>
        </div>
    );

    const mgrOption = (m) => ({ value: idText(m), label: mgrText(m) });
    // A record being edited keeps showing values that are no longer offered (made inactive since).
    const withCurrent = (list, value, label) => (value && !list.some(o => o.value === value) ? [{ value, label }, ...list] : list);
    const editedProduct = editingId ? records.find(r => r._id === editingId)?.productId : null;
    const categoryOptions = withCurrent(options.categories.map(mgrOption), form.categoryId, categoryText(editedProduct) || 'Current category');
    // The MGR3 values the category's products carry; every one when none does, so the list is never
    // empty for a category without products yet (client, 2026-12-28).
    const linkedSubCategories = options.subCategories.filter(m => m.categoryIds.includes(form.categoryId));
    const subCategoryOptions = withCurrent(
        (linkedSubCategories.length ? linkedSubCategories : options.subCategories).map(mgrOption),
        form.subCategoryId, subCategoryText(editedProduct) || 'Current sub category'
    );
    const productOptions = withCurrent(
        options.products
            .filter(p => (!form.categoryId || idText(p.mgr2) === form.categoryId) && (!form.subCategoryId || idText(p.mgr3) === form.subCategoryId))
            .map(p => ({ value: p._id, label: productText(p) })),
        form.productId, productText(form)
    );

    if (formOpen) {
        return (
            <div className="space-y-6 min-w-0">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <button type="button" onClick={closeForm} aria-label="Back to type test register" className="w-10 h-10 flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-teal-50 hover:text-teal-700 transition">
                            <MdArrowBack size={20} />
                        </button>
                        <div>
                            <h1 className="text-2xl font-black text-slate-900 tracking-tight">{editingId ? 'Edit Type Test Record' : 'New Type Test Record'}</h1>
                            <p className="text-xs text-slate-500 font-semibold">Fields marked * are required.</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <button type="button" className={SECONDARY} onClick={minimizeForm} title="Put the form aside and keep what was entered"><MdMinimize size={18} /> Minimize</button>
                        <button type="button" className={SECONDARY} onClick={closeForm}>Cancel</button>
                        <button type="submit" form="type-test-form" disabled={saving} className={PRIMARY}>{saving ? 'Saving...' : 'Save record'}</button>
                    </div>
                </div>

                <div className={PANEL}>
                    <form id="type-test-form" onSubmit={saveTest}>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                            <Field label="Product category">
                                <SearchableSelect options={categoryOptions} value={form.categoryId} onChange={chooseCategory} inputClass={SELECT_BUTTON} wrapText
                                    placeholder="Select category" noResultsText="No matching MGR2 value." />
                            </Field>
                            <Field label="Sub category">
                                <SearchableSelect options={subCategoryOptions} value={form.subCategoryId} onChange={chooseSubCategory} inputClass={SELECT_BUTTON} wrapText
                                    placeholder="Select sub category" noResultsText={options.state === 'loading' ? 'Loading sub categories...' : 'No matching MGR3 value.'} />
                            </Field>
                            <Field label="Product name *">
                                <Tooltip content={form.productId ? <Mgr4Tip value={form.productMgr4} /> : null} className="block">
                                    <SearchableSelect options={productOptions} value={form.productId} onChange={chooseProduct} inputClass={SELECT_BUTTON} wrapText
                                        placeholder="Select product name"
                                        noResultsText={options.state === 'loading' ? 'Loading products...' : 'No product here is applicable for type test. Set "Applicable for Test Type" to Yes in Product Master.'} />
                                </Tooltip>
                                {options.state === 'error' && (
                                    <div className="mt-1 text-xs font-semibold text-rose-600">The products could not be loaded. <button type="button" onClick={loadOptions} className="underline">Try again</button></div>
                                )}
                            </Field>
                            <Field label="Model" htmlFor="tModel"><input id="tModel" className={INPUT} value={form.modelName} onChange={e => setField('modelName', e.target.value)} placeholder="Model number" /></Field>
                            <Field label="Test name *" htmlFor="tTestName"><input id="tTestName" className={INPUT} value={form.testName} onChange={e => setField('testName', e.target.value)} placeholder="e.g. Temperature rise test" /></Field>
                            <Field label="Applicable standard" htmlFor="tStandard"><input id="tStandard" className={INPUT} value={form.testStandard} onChange={e => setField('testStandard', e.target.value)} placeholder="Standard and revision" /></Field>
                            <Field label="Testing laboratory" htmlFor="tLab"><input id="tLab" className={INPUT} value={form.testingAgency} onChange={e => setField('testingAgency', e.target.value)} placeholder="Laboratory name" /></Field>
                            <Field label="Test status *" htmlFor="tStatus">
                                <select id="tStatus" className={INPUT} value={form.status} onChange={e => setField('status', e.target.value)}>
                                    {TEST_STATUSES.map(s => <option key={s}>{s}</option>)}
                                </select>
                            </Field>
                            <Field label="Test result" htmlFor="tResult">
                                <select id="tResult" className={INPUT} value={form.testResult} onChange={e => setField('testResult', e.target.value)}>
                                    {TEST_RESULTS.map(s => <option key={s}>{s}</option>)}
                                </select>
                            </Field>
                            <Field label="Test start date"><DateInput type="date" className={INPUT} value={form.testStartDate} onChange={e => setField('testStartDate', e.target.value)} /></Field>
                            <Field label="Test completion date"><DateInput type="date" className={INPUT} value={form.testCompletionDate} onChange={e => setField('testCompletionDate', e.target.value)} /></Field>
                            <Field label="Certificate number" htmlFor="tCert"><input id="tCert" className={INPUT} value={form.certificateNo} onChange={e => setField('certificateNo', e.target.value)} placeholder="Certificate reference" /></Field>
                            <Field label="Certificate issue date"><DateInput type="date" className={INPUT} value={form.issueDate} onChange={e => setField('issueDate', e.target.value)} /></Field>
                            <Field label="Valid until date"><DateInput type="date" className={INPUT} value={form.validUntil} onChange={e => setField('validUntil', e.target.value)} /></Field>
                            <Field label="Test conducted by *" htmlFor="tOwner">
                                <select id="tOwner" className={INPUT} value={form.ownerId} onChange={e => chooseConductedBy(e.target.value)}>
                                    <option value="">Responsible person</option>
                                    {/* A record of someone no longer in the list keeps their name. */}
                                    {form.ownerId && form.ownerName && !users.some(u => u._id === form.ownerId) && <option value={form.ownerId}>{form.ownerName}</option>}
                                    {users.map(u => <option key={u._id} value={u._id}>{u.name}</option>)}
                                </select>
                            </Field>
                            <Field label="Email ID" htmlFor="tEmail">
                                <input id="tEmail" type="email" className={INPUT} value={form.conductedByEmail} onChange={e => setField('conductedByEmail', e.target.value)} placeholder="name@company.com" />
                                {!editingId && <div className={`${muted} mt-1`}>Gets an email when this record is created.</div>}
                            </Field>
                            <Field label="Reminder lead times (days) *" htmlFor="tLead">
                                <input id="tLead" inputMode="numeric" className={INPUT} value={form.reminderLeadDays} onChange={e => setField('reminderLeadDays', e.target.value)} placeholder="e.g. 120, 60, 15" />
                                <div className={`${muted} mt-1`}>Days before expiry, separated by commas.</div>
                            </Field>
                            <Field label="Renewal status" htmlFor="tRenewal">
                                <select id="tRenewal" className={INPUT} value={form.renewalStatus} onChange={e => setField('renewalStatus', e.target.value)}>
                                    {RENEWAL_STATUSES.map(s => <option key={s}>{s}</option>)}
                                </select>
                            </Field>
                            <Field label="Next action" htmlFor="tNextAction"><input id="tNextAction" className={INPUT} value={form.nextAction} onChange={e => setField('nextAction', e.target.value)} placeholder="e.g. Contact laboratory" /></Field>
                            <Field label="Next action due date"><DateInput type="date" className={INPUT} value={form.nextActionDate} onChange={e => setField('nextActionDate', e.target.value)} /></Field>
                            <Field label="Remarks" htmlFor="tNotes" full><textarea id="tNotes" rows="2" className={INPUT} value={form.remarks} onChange={e => setField('remarks', e.target.value)} placeholder="Notes and follow-up details" /></Field>
                            <Field label="01. Test Start Acknowledgement Receipt" htmlFor="tAckFile" full><FileField id="tAckFile" noun="receipt" value={form.ackDocumentUrl} onChange={url => setField('ackDocumentUrl', url)} /></Field>
                            <Field label="Certificate document (PDF or other file)" htmlFor="tFile" full><FileField id="tFile" value={form.documentUrl} onChange={url => setField('documentUrl', url)} /></Field>
                        </div>
                    </form>
                </div>

                {form.productId && (
                    <div className={PANEL}>
                        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-1">
                            Previous test records for this product ({previousRecords.length})
                        </h2>
                        <p className={`${muted} mb-4`}>{productText(form)}</p>
                        {previousRecords.length ? (
                            <div className="space-y-4">
                                {previousRecords.map(r => {
                                    const c = r.currentCertificate || {};
                                    return (
                                        <div key={r._id} className="border border-slate-100 rounded-xl p-4 bg-slate-50/50">
                                            <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                                                <div>
                                                    <div className="text-base font-bold text-slate-900">{r.testName}</div>
                                                    <div className={muted}>Recorded {fmt(r.createdAt)}{r.isActive ? '' : ' · Inactive'}</div>
                                                </div>
                                                <div className="flex gap-1.5"><Badge value={r.displayStatus} /><Badge value={r.testResult} /></div>
                                            </div>
                                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                                                <Detail label="Model">{r.modelName}</Detail>
                                                <Detail label="Applicable standard">{r.testStandard}</Detail>
                                                <Detail label="Testing laboratory">{r.testingAgency}</Detail>
                                                <Detail label="Test start date">{r.testStartDate && fmt(r.testStartDate)}</Detail>
                                                <Detail label="Test completion date">{c.testCompletionDate && fmt(c.testCompletionDate)}</Detail>
                                                <Detail label="Certificate number">{c.certificateNo}</Detail>
                                                <Detail label="Certificate issue date">{c.issueDate && fmt(c.issueDate)}</Detail>
                                                <Detail label="Valid until">{c.validUntil && fmt(c.validUntil)}</Detail>
                                                <Detail label="Test conducted by">{r.ownerId?.name}</Detail>
                                                <Detail label="Email ID">{emailOf(r)}</Detail>
                                                <Detail label="Renewal status">{r.renewalState}</Detail>
                                                <Detail label="Next action">{r.nextAction ? `${r.nextAction}${r.nextActionDate ? ` (${fmt(r.nextActionDate)})` : ''}` : ''}</Detail>
                                                <Detail label="Certificate document">
                                                    {c.documentUrl && <a href={resolveImageUrl(c.documentUrl)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View certificate</a>}
                                                </Detail>
                                                <Detail label="Earlier certificates">{r.certificateHistory?.length ? `${r.certificateHistory.length} closed` : 'None'}</Detail>
                                            </div>
                                            {r.remarks && <div className="mt-3"><Detail label="Remarks"><span className="whitespace-pre-line">{r.remarks}</span></Detail></div>}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className={muted}>No earlier test records for this product. This will be its first.</p>
                        )}
                    </div>
                )}
            </div>
        );
    }

    const screenHeader = (title, subtitle, onBack, actions) => (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
                <button type="button" onClick={onBack} aria-label="Back to type test register" className="flex-shrink-0 w-10 h-10 flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-teal-50 hover:text-teal-700 transition">
                    <MdArrowBack size={20} />
                </button>
                <div className="min-w-0">
                    <h1 className="text-2xl font-black text-slate-900 tracking-tight">{title}</h1>
                    <p className="text-xs text-slate-500 font-semibold">{subtitle}</p>
                </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">{actions}</div>
        </div>
    );

    if (renewalRecord) {
        const c = renewalRecord.currentCertificate || {};
        return (
            <div className="space-y-6 min-w-0">
                {screenHeader(
                    'Update Renewal Progress',
                    `${productName(renewalRecord)} · ${renewalRecord.modelName || '—'} · ${renewalRecord.testName}`,
                    closeRenewal,
                    <>
                        <button type="button" className={SECONDARY} onClick={closeRenewal}>Cancel</button>
                        <button type="submit" form="type-test-renewal-form" disabled={saving} className={PRIMARY}>{saving ? 'Saving...' : 'Save renewal'}</button>
                    </>
                )}

                <div className={PANEL}>
                    <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
                        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide">Current certificate</h2>
                        <div className="flex gap-1.5"><Badge value={renewalRecord.displayStatus} /><Badge value={renewalRecord.renewalState} /></div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                        <Detail label="Product">
                            <Tooltip content={<Mgr4Tip value={mgr4Text(renewalRecord.productId)} />}><span className="cursor-help">{productName(renewalRecord)}</span></Tooltip>
                        </Detail>
                        <Detail label="Certificate number">{c.certificateNo || 'None'}</Detail>
                        <Detail label="Valid until">{c.validUntil ? `${fmt(c.validUntil)} (${expiryNote(renewalRecord)})` : ''}</Detail>
                        <Detail label="Test conducted by">{renewalRecord.ownerId?.name}{emailOf(renewalRecord) && <span className={`${muted} block`}>{emailOf(renewalRecord)}</span>}</Detail>
                        <Detail label="Next action">{renewalRecord.nextAction ? `${renewalRecord.nextAction}${renewalRecord.nextActionDate ? ` (${fmt(renewalRecord.nextActionDate)})` : ''}` : ''}</Detail>
                    </div>
                </div>

                <div className={PANEL}>
                    <form id="type-test-renewal-form" onSubmit={saveRenewal}>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                            <Field label="Renewal status" htmlFor="rStatus">
                                <select id="rStatus" className={INPUT} value={renewal.renewalStatus} onChange={e => setRenewal({ ...renewal, renewalStatus: e.target.value })}>
                                    {RENEWAL_STATUSES.map(s => <option key={s}>{s}</option>)}
                                </select>
                            </Field>
                            <Field label="Next action" htmlFor="rAction"><input id="rAction" className={INPUT} value={renewal.nextAction} onChange={e => setRenewal({ ...renewal, nextAction: e.target.value })} /></Field>
                            <Field label="Next action due date"><DateInput type="date" className={INPUT} value={renewal.nextActionDate} onChange={e => setRenewal({ ...renewal, nextActionDate: e.target.value })} /></Field>
                            <Field label="New certificate number" htmlFor="rNewCert"><input id="rNewCert" className={INPUT} value={renewal.certificateNo} onChange={e => setRenewal({ ...renewal, certificateNo: e.target.value })} /></Field>
                            <Field label="New valid until date"><DateInput type="date" className={INPUT} value={renewal.validUntil} onChange={e => setRenewal({ ...renewal, validUntil: e.target.value })} /></Field>
                            <Field label="New certificate document" htmlFor="rNewFile"><FileField id="rNewFile" value={renewal.documentUrl} onChange={url => setRenewal(prev => ({ ...prev, documentUrl: url }))} /></Field>
                            <Field label="Progress notes" htmlFor="rNotes" full><textarea id="rNotes" rows="3" className={INPUT} value={renewal.note} onChange={e => setRenewal({ ...renewal, note: e.target.value })} /></Field>
                        </div>
                        <p className={`${muted} mt-3`}>Choose "Renewed" with the new certificate number and valid until date to close the old certificate and restart reminders.</p>
                    </form>
                </div>
            </div>
        );
    }

    if (historyRecord) {
        const h = historyRecord;
        return (
            <div className="space-y-6 min-w-0">
                {screenHeader(
                    'Type Test History',
                    `${h.productId?.productCode || ''} / ${h.modelName || '—'} · ${h.testName}${h.testStandard ? ` · ${h.testStandard}` : ''}`,
                    closeHistory,
                    <>
                        {canModify && <button className={SECONDARY} onClick={() => toggleRecordActive(h)}>{h.isActive ? 'Mark inactive' : 'Reactivate'}</button>}
                        {canDelete && <button className="px-4 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-600 text-sm font-black rounded-xl" onClick={() => deleteRecord(h)}>Delete</button>}
                        {canModify && <button className={SECONDARY} onClick={() => openTestPage(h)}>Edit record</button>}
                        {canModify && <button className={PRIMARY} onClick={() => openRenewalPage(h)}>Update renewal</button>}
                    </>
                )}

                <div className={PANEL}>
                    <div className="flex flex-wrap justify-between gap-2">
                        <Tooltip content={<Mgr4Tip value={mgr4Text(h.productId)} />}>
                            <span className="text-base font-bold text-slate-900 cursor-help">{productName(h)}</span>
                        </Tooltip>
                        <div className="flex gap-1.5 items-start"><Badge value={h.displayStatus} /><Badge value={h.renewalState} /></div>
                    </div>
                </div>

                <div className="grid grid-cols-1 xl:grid-cols-[1fr_1.4fr] gap-4">
                    <div className={PANEL}>
                        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-3">Reminders ({(h.reminderLeadDays || []).join(', ')} days before expiry)</h2>
                        {h.reminders?.length ? h.reminders.map(rem => (
                            <div key={rem.leadDays} className="flex justify-between py-1.5 border-b border-slate-100 text-sm">
                                <span>{rem.leadDays} day milestone · {fmt(rem.remindOn)}</span>
                                <span className={rem.sentAt ? 'text-green-700' : 'text-slate-500'}>{rem.sentAt ? `Sent ${fmt(rem.sentAt)}` : h.isActive ? 'Scheduled' : 'Paused'}</span>
                            </div>
                        )) : <p className={muted}>Reminders start once a certificate with a valid until date is recorded.</p>}
                    </div>

                    <div className={PANEL}>
                        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-3">Certificates</h2>
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[520px] border-collapse">
                                <thead><tr><th className={TH}>Certificate</th><th className={TH}>Issued</th><th className={TH}>Valid until</th><th className={TH}>State</th></tr></thead>
                                <tbody>
                                    {h.currentCertificate?.certificateNo && (
                                        <tr>
                                            <td className={TD}>{h.currentCertificate.certificateNo}{h.currentCertificate.documentUrl && <> · <a href={resolveImageUrl(h.currentCertificate.documentUrl)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View file</a></>}</td>
                                            <td className={TD}>{fmt(h.currentCertificate.issueDate || h.currentCertificate.testCompletionDate)}</td>
                                            <td className={TD}>{fmt(h.currentCertificate.validUntil)}</td>
                                            <td className={TD}><Badge value="Active" /></td>
                                        </tr>
                                    )}
                                    {[...(h.certificateHistory || [])].reverse().map(old => (
                                        <tr key={old._id}>
                                            <td className={TD}>{old.certificateNo || '—'}{old.documentUrl && <> · <a href={resolveImageUrl(old.documentUrl)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View file</a></>}</td>
                                            <td className={TD}>{fmt(old.issueDate || old.testCompletionDate)}</td>
                                            <td className={TD}>{fmt(old.validUntil)}</td>
                                            <td className={TD}><span className="text-slate-500">Closed {fmt(old.closedAt)}{old.closedBy?.name ? ` by ${old.closedBy.name}` : ''}</span></td>
                                        </tr>
                                    ))}
                                    {!h.currentCertificate?.certificateNo && !h.certificateHistory?.length && <Empty cols={4}>No certificates recorded yet.</Empty>}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <div className={PANEL}>
                    <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-3">Progress log</h2>
                    <div className="space-y-3 pl-3 border-l-2 border-teal-100 text-sm">
                        {[...(h.activities || [])].reverse().map((a, i) => (
                            <div key={i}>
                                <div className="flex justify-between text-[11px] font-semibold text-slate-400"><span>{a.userName}</span><span>{formatDateTime(a.timestamp)}</span></div>
                                <div className="text-slate-800">{a.action}</div>
                                {a.note && <div className="text-slate-500 whitespace-pre-line">{a.note}</div>}
                            </div>
                        ))}
                        {!h.activities?.length && <p className={muted}>No activity recorded yet.</p>}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6 min-w-0">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-teal-500 to-teal-700 flex items-center justify-center text-white shadow-md">
                        <MdFactCheck size={24} />
                    </div>
                    <div>
                        <h1 className="text-2xl font-black text-slate-900 tracking-tight">Type Test Management</h1>
                        <p className="text-xs text-slate-500 font-semibold uppercase tracking-wider">Product compliance · Certificate control · Renewal tracking</p>
                    </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    <button className={SECONDARY} onClick={exportCSV}><MdDownload size={18} /> Export CSV</button>
                    {canCreate && <button className={PRIMARY} onClick={() => openTestPage()}><MdAdd size={20} /> New Test Record</button>}
                </div>
            </div>

            {/* Section tabs */}
            <div className="flex border-b border-slate-200 gap-2 overflow-x-auto" role="tablist">
                {PAGES.map(p => (
                    <button
                        key={p.key}
                        role="tab"
                        aria-selected={page === p.key}
                        onClick={() => showPage(p.key)}
                        className={`flex items-center gap-2 px-5 py-3.5 border-b-2 text-sm whitespace-nowrap transition-all ${page === p.key ? 'border-teal-600 text-teal-700 font-black' : 'border-transparent text-slate-500 font-bold hover:text-slate-700'}`}
                    >
                        <p.icon size={18} /> {p.label}
                    </button>
                ))}
            </div>

                <div className="min-w-0">
                    {loading ? (
                        <div className="py-20 text-center text-sm text-slate-500">Loading type test records...</div>
                    ) : (
                        <>
                            {page === 'dashboard' && (
                                <section>
                                    {headingRow('Overview', 'Product testing and certificate validity at a glance')}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 mb-6">
                                        {dashboardCards.map(m => (
                                            <button
                                                key={m.key}
                                                type="button"
                                                aria-pressed={m.go ? undefined : dashFilter === m.key}
                                                onClick={() => (m.go ? m.go() : toggleDashFilter(m.key))}
                                                className={`relative overflow-hidden text-left bg-white border rounded-2xl px-4 py-3.5 shadow-sm flex items-center justify-between gap-3 hover:-translate-y-0.5 hover:shadow-md transition-all active:scale-[0.98] group ${dashFilter === m.key ? 'border-teal-500 ring-2 ring-teal-500/30' : 'border-slate-200/80'}`}
                                            >
                                                <span className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${m.color}`} />
                                                <div className="min-w-0">
                                                    <span className="block whitespace-nowrap truncate text-[11px] font-black uppercase text-slate-500 tracking-wider group-hover:text-slate-700">{m.label}</span>
                                                    <span className="block text-3xl font-black text-slate-900 leading-tight tabular-nums">{m.rows.length}</span>
                                                    <span className="block text-[11px] font-semibold text-slate-400">{m.hint}</span>
                                                </div>
                                                <div className={`flex-shrink-0 w-10 h-10 bg-gradient-to-br ${m.color} rounded-xl flex items-center justify-center text-white shadow-sm group-hover:scale-110 transition-transform`}>
                                                    {m.icon}
                                                </div>
                                            </button>
                                        ))}
                                    </div>

                                    <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-4">
                                        <div className={PANEL}>
                                            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide">
                                                    {dashSelection ? `${dashSelection.label} (${dashSelection.rows.length})` : 'Upcoming renewals'}
                                                </h2>
                                                {dashSelection && <button type="button" className={SMALL} onClick={() => setDashFilter('')}>Show all</button>}
                                            </div>
                                            <div className="overflow-x-auto">
                                                <table className="w-full min-w-[600px] border-collapse">
                                                    {/* Fits the half-width panel: certificate and validity share a column, as do
                                                        the two statuses, so the product name keeps room for two lines. */}
                                                    <thead><tr><th className={TH}>Category / Sub Category / Product</th><th className={TH}>Certificate</th><th className={TH}>Test conducted by</th><th className={TH}>Status</th><th className={TH}></th></tr></thead>
                                                    <tbody>
                                                        {dashRows.length ? dashRows.map(r => (
                                                            <tr key={r._id}>
                                                                <ProductCell r={r} sub={`${r.modelName || '—'} · ${r.testName}`} />
                                                                <td className={TDN}>
                                                                    {r.currentCertificate?.certificateNo || '—'}
                                                                    <br /><span className={muted}>{fmt(r.currentCertificate?.validUntil)}</span>
                                                                    {hasExpiry(r) && <><br /><span className={muted}>{expiryNote(r)}</span></>}
                                                                </td>
                                                                <td className={`${TD} min-w-[110px]`}>{r.ownerId?.name || '—'}</td>
                                                                <td className={TDN}><div className="flex flex-col items-start gap-1"><span className="flex items-center gap-1"><Flag value={flagOf(r)} /><Badge value={r.displayStatus} /></span><Badge value={r.renewalState} /></div></td>
                                                                <td className={TD}><button className={SMALL} onClick={() => openHistoryPage(r)}>History</button></td>
                                                            </tr>
                                                        )) : <Empty cols={5}>{dashSelection ? 'No records in this category.' : 'No upcoming renewals.'}</Empty>}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </div>
                                        <div className={PANEL}>
                                            <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-2">Testing pipeline</h2>
                                            {/* Flag totals; a click lists that flag's records in the table beside. */}
                                            <div className="grid grid-cols-3 gap-2 mb-3">
                                                {flagGroups.map(f => (
                                                    <button
                                                        key={f.key}
                                                        type="button"
                                                        aria-pressed={dashFilter === f.key}
                                                        aria-label={`${f.label}: ${f.rows.length}`}
                                                        onClick={() => toggleDashFilter(f.key)}
                                                        className={`rounded-xl border px-2.5 py-2 text-left transition ${dashFilter === f.key ? 'border-teal-500 bg-teal-50 ring-1 ring-teal-200' : 'border-slate-200 hover:bg-slate-50'}`}
                                                    >
                                                        <span className="flex items-center gap-1.5"><Flag value={f.flag} size={20} /><b className="text-lg leading-none tabular-nums text-slate-900">{f.rows.length}</b></span>
                                                        <span className="mt-1 block text-[11px] font-semibold leading-tight text-slate-500">{f.hint}</span>
                                                    </button>
                                                ))}
                                            </div>
                                            {pipeline.map(({ key, label: s, rows }) => {
                                                const n = rows.length;
                                                const flags = FLAGS.map(f => ({ ...f, count: rows.filter(r => flagOf(r) === f.key).length })).filter(f => f.count);
                                                return (
                                                    <button
                                                        key={key}
                                                        type="button"
                                                        aria-pressed={dashFilter === key}
                                                        onClick={() => toggleDashFilter(key)}
                                                        className={`block w-full text-left my-1.5 px-2 py-2 rounded-lg transition ${dashFilter === key ? 'bg-teal-50 ring-1 ring-teal-200' : 'hover:bg-slate-50'}`}
                                                    >
                                                        <div className="flex items-center justify-between gap-2 text-[13px] mb-1.5">
                                                            <span>{s}</span>
                                                            <span className="flex items-center gap-2.5">
                                                                {flags.map(f => <span key={f.key} className="flex items-center text-xs font-bold text-slate-600"><Flag value={f.key} size={16} />{flags.length > 1 && f.count}</span>)}
                                                                <b className="min-w-[1ch] text-right">{n}</b>
                                                            </span>
                                                        </div>
                                                        <div className="flex h-[7px] bg-slate-100 rounded-full overflow-hidden">
                                                            {flags.map(f => <div key={f.key} className={`h-full ${f.bar}`} style={{ width: `${(f.count / activeRecords.length) * 100}%` }} />)}
                                                        </div>
                                                    </button>
                                                );
                                            })}
                                            <p className={muted}>Counts exclude inactive products.</p>
                                        </div>
                                    </div>

                                    <div className={`${PANEL} mt-4`}>
                                        <h2 className="text-sm font-black text-slate-800 uppercase tracking-wide mb-4">Quick actions</h2>
                                        <div className="flex flex-wrap gap-2">
                                            {canCreate && <button className={PRIMARY} onClick={() => openTestPage()}>Create test record</button>}
                                            <button className={SECONDARY} onClick={() => showPage('renewals')}>Review renewal worklist</button>
                                            <button className={SECONDARY} onClick={exportCSV}>Export records (CSV)</button>
                                        </div>
                                    </div>
                                </section>
                            )}

                            {page === 'tests' && (
                                <section>
                                    {headingRow('Type Test Records', 'Maintain testing status, test results and certificates')}
                                    <div className={PANEL}>
                                        <div className="flex flex-wrap gap-2.5 mb-4">
                                            <input value={testSearch} onChange={e => setTestSearch(e.target.value)} placeholder="Search category, sub category, product, test or certificate..." className={`${INPUT} flex-1 min-w-[160px]`} />
                                            <select value={testStatus} onChange={e => setTestStatus(e.target.value)} className={`${INPUT} flex-1 min-w-[160px]`}>
                                                <option value="">All statuses</option>
                                                {TEST_STATUSES.map(s => <option key={s}>{s}</option>)}
                                            </select>
                                            <select value={activeFilter} onChange={e => setActiveFilter(e.target.value)} className={`${INPUT} flex-1 min-w-[160px]`}>
                                                <option value="active">Active products</option>
                                                <option value="all">All products</option>
                                                <option value="inactive">Inactive products</option>
                                            </select>
                                        </div>
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-[720px] border-collapse">
                                                <thead><tr><th className={TH}>Category / Sub Category / Product</th><th className={TH}>Test / Standard</th><th className={TH}>Test status</th><th className={TH}>Certificate</th><th className={TH}>Valid until</th><th className={TH}>Test conducted by</th><th className={TH}>Actions</th></tr></thead>
                                                <tbody>
                                                    {testList.length ? testList.map(r => (
                                                        <tr key={r._id}>
                                                            <ProductCell r={r} sub={`${r.productId?.productCode || ''} / ${r.modelName || '—'}`} />
                                                            <td className={TD}>{r.testName}<br /><span className={muted}>{r.testStandard || 'No standard'}</span>
                                                                {r.ackDocumentUrl && <><br /><a href={resolveImageUrl(r.ackDocumentUrl)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View start acknowledgement</a></>}</td>
                                                            <td className={TDN}><Badge value={r.displayStatus} /></td>
                                                            <td className={TD}>
                                                                {r.currentCertificate?.certificateNo || '—'}<br />
                                                                {r.currentCertificate?.documentUrl
                                                                    ? <a href={resolveImageUrl(r.currentCertificate.documentUrl)} target="_blank" rel="noopener noreferrer" className="text-teal-700 font-bold hover:underline">View file</a>
                                                                    : <span className={muted}>No document</span>}
                                                            </td>
                                                            <td className={TDN}>{fmt(r.currentCertificate?.validUntil)}</td>
                                                            <td className={TDN}>{r.ownerId?.name || '—'}<br /><span className={muted}>Email ID: {emailOf(r) || '—'}</span></td>
                                                            <td className={TD}>
                                                                <div className="flex flex-nowrap gap-1.5">
                                                                    {canModify && <button className={SMALL} onClick={() => openTestPage(r)}>Edit</button>}
                                                                    {canModify && <button className={SMALL} onClick={() => openRenewalPage(r)}>Renewal</button>}
                                                                    <button className={SMALL} onClick={() => openHistoryPage(r)}>History</button>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )) : <Empty cols={7}>No matching test records.</Empty>}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </section>
                            )}

                            {page === 'products' && (
                                <section>
                                    {headingRow(
                                        'Product & Model Master',
                                        'Products and models with type tests. Mark discontinued products inactive to stop their reminders.',
                                        can('master_products', 'create') && <button className={SECONDARY} onClick={() => navigate('/products/new')}><MdAdd size={18} /> Add Product</button>
                                    )}
                                    <div className={`${NOTICE} mb-4`}><MdInfoOutline size={18} className="flex-shrink-0 mt-0.5" />
                                        Products are created in Product Master. Use "Add test" to record a type test against an existing product and model.
                                    </div>
                                    <div className={PANEL}>
                                        <div className="flex items-center gap-2 mb-4 pb-2 overflow-x-auto">
                                            <input value={productSearch} onChange={e => setProductSearch(e.target.value)} placeholder="Search all product details..." className={`${INPUT} flex-[1.35_0_175px] min-w-[175px]`} />
                                            {PRODUCT_FILTERS.map(([key, all]) => (
                                                <select key={key} aria-label={all} value={productFilters[key]} onChange={e => setProductFilters(prev => ({ ...prev, [key]: e.target.value }))} className={`${INPUT} flex-[1_0_125px] min-w-[125px] w-auto`}>
                                                    <option value="">{all}</option>
                                                    {productFilterOptions(key).map(v => <option key={v} value={v}>{v}</option>)}
                                                </select>
                                            ))}
                                        </div>
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-[720px] border-collapse">
                                                <thead><tr><th className={TH}>Product code</th><th className={TH}>Product category</th><th className={TH}>Sub category</th><th className={TH}>Product name</th><th className={TH}>Model</th><th className={TH}>Type tests</th><th className={TH}>Test conducted by</th><th className={TH}>Status</th><th className={TH}>Actions</th></tr></thead>
                                                <tbody>
                                                    {productList.length ? productList.map(g => (
                                                        <tr key={g.key}>
                                                            <td className={TDN}>{g.product.productCode || '—'}</td>
                                                            <td className={TD}>{categoryText(g.product) || '—'}</td>
                                                            <td className={TD}>{subCategoryText(g.product) || '—'}</td>
                                                            <td className={TD}><Tooltip content={<Mgr4Tip value={mgr4Text(g.product)} />}><b className="cursor-help">{g.product.productName || 'Unknown product'}</b></Tooltip></td>
                                                            <td className={TDN}>{g.modelName || '—'}</td>
                                                            <td className={TD}>{g.records.map(r => r.testName).join(', ')}</td>
                                                            <td className={TDN}>{g.owners || '—'}</td>
                                                            <td className={TDN}><Badge value={g.status} /></td>
                                                            <td className={TD}>
                                                                <div className="flex flex-nowrap gap-1.5">
                                                                    {canCreate && (
                                                                        <button
                                                                            className={SMALL}
                                                                            onClick={() => openTestPage(null, { ...productFields(g.product), modelName: g.modelName })}
                                                                        >Add test</button>
                                                                    )}
                                                                    {canModify && (
                                                                        <button className={SMALL} onClick={() => setGroupActive(g, g.status !== 'Active')}>
                                                                            {g.status === 'Active' ? 'Mark inactive' : 'Reactivate'}
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )) : <Empty cols={9}>No products found.</Empty>}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </section>
                            )}

                            {page === 'pending' && (
                                <section>
                                    {headingRow(
                                        'Pending Records',
                                        'Products marked "Applicable for Test Type" in Product Master that have not been tested yet. A product leaves this list once its testing is completed.',
                                        <button className={SECONDARY} onClick={loadPending}>Refresh</button>
                                    )}
                                    <div className={PANEL}>
                                        <div className="flex flex-wrap gap-2.5 mb-4">
                                            <input value={pendingSearch} onChange={e => setPendingSearch(e.target.value)} placeholder="Search product code or name..." className={`${INPUT} flex-1 min-w-[160px]`} />
                                        </div>
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-[720px] border-collapse">
                                                <thead><tr><th className={TH}>Product code</th><th className={TH}>Product name</th><th className={TH}>MGR4 FG</th><th className={TH}>Stage</th><th className={TH}>Open test records</th><th className={TH}>Action</th></tr></thead>
                                                <tbody>
                                                    {(() => {
                                                        const q = pendingSearch.toLowerCase();
                                                        const rows = pending.filter(item => [item.product.productCode, categoryText(item.product), subCategoryText(item.product), item.product.productName].join(' ').toLowerCase().includes(q));
                                                        if (!rows.length) return <Empty cols={6}>{pending.length ? 'No matching products.' : 'No pending products. Every applicable product has been tested.'}</Empty>;
                                                        return rows.map(item => (
                                                            <tr key={item.product._id}>
                                                                <td className={TDN}>{item.product.productCode || '—'}</td>
                                                                <td className={TD}><Tooltip content={<Mgr4Tip value={mgr4Text(item.product)} />}><b className="text-slate-900 cursor-help">{item.product.productName}</b></Tooltip></td>
                                                                <td className={TD}>{mgr4Text(item.product)}</td>
                                                                <td className={TDN}><Badge value={item.stage} /></td>
                                                                <td className={TD}>{item.records.length ? item.records.map(r => `${r.testName} (${r.status})`).join(', ') : <span className={muted}>None</span>}</td>
                                                                <td className={TD}>
                                                                    {canCreate && (
                                                                        <button
                                                                            className={SMALL}
                                                                            onClick={() => openTestPage(null, productFields(item.product))}
                                                                        >Add test</button>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        ));
                                                    })()}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </section>
                            )}

                            {page === 'renewals' && (
                                <section>
                                    {headingRow('Renewal Worklist', 'Track upcoming, in-progress and overdue certificate renewals')}
                                    <div className={`${NOTICE} mb-4`}><MdInfoOutline size={18} className="flex-shrink-0 mt-0.5" />
                                        Reminder dates are calculated from the certificate expiry date. The person who conducted the test receives a portal notification at each reminder milestone, as does the backup owner of an older record.
                                    </div>
                                    <div className={PANEL}>
                                        <div className="flex flex-wrap gap-2.5 mb-4">
                                            <input value={renewalSearch} onChange={e => setRenewalSearch(e.target.value)} placeholder="Search category, sub category, product, model or test conducted by..." className={`${INPUT} flex-1 min-w-[160px]`} />
                                            <select value={renewalFilter} onChange={e => setRenewalFilter(e.target.value)} className={`${INPUT} flex-1 min-w-[160px]`}>
                                                <option value="">All renewal states</option>
                                                {RENEWAL_STATUSES.map(s => <option key={s}>{s}</option>)}
                                            </select>
                                        </div>
                                        <div className="overflow-x-auto">
                                            <table className="w-full min-w-[900px] border-collapse">
                                                <thead><tr><th className={TH}>Category / Sub Category / Product</th><th className={TH}>Certificate</th><th className={TH}>Expiry</th><th className={TH}>Next reminder</th><th className={TH}>Test conducted by / Email ID</th><th className={TH}>Renewal status</th><th className={TH}>Next action / due date</th><th className={TH}>Update</th></tr></thead>
                                                <tbody>
                                                    {renewalList.length ? renewalList.map(r => (
                                                        <tr key={r._id}>
                                                            <ProductCell r={r} sub={`${r.modelName || '—'} · ${r.testName}`} />
                                                            <td className={TDN}>{r.currentCertificate?.certificateNo || '—'}</td>
                                                            <td className={TDN}>{fmt(r.currentCertificate?.validUntil)}<br /><span className={muted}>{expiryNote(r)}</span></td>
                                                            <td className={TD}>{nextReminderText(r)}</td>
                                                            <td className={TDN}>{r.ownerId?.name || '—'}<br /><span className={muted}>Email ID: {emailOf(r) || '—'}</span></td>
                                                            <td className={TDN}><Badge value={r.renewalState} /></td>
                                                            <td className={TD}>{r.nextAction || 'No action set'}<br /><span className={muted}>{fmt(r.nextActionDate)}</span></td>
                                                            <td className={TD}>{canModify && <button className={SMALL} onClick={() => openRenewalPage(r)}>Update</button>}</td>
                                                        </tr>
                                                    )) : <Empty cols={8}>No renewal records match this filter.</Empty>}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </section>
                            )}
                        </>
                    )}
                </div>
            {/* In <body>, above the page footer, which would otherwise take its clicks. */}
            {minimized && createPortal(
                <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white pl-4 pr-2 py-2 shadow-2xl">
                    <span className="min-w-0 truncate text-sm font-black text-slate-800">
                        {editingId ? 'Edit' : 'New'} Type Test Record{form.testName ? ` · ${form.testName}` : ''}
                    </span>
                    <button type="button" onClick={restoreForm} title="Restore" aria-label="Restore the form" className="shrink-0 p-2 rounded-lg text-teal-700 hover:bg-teal-50"><MdOpenInFull size={18} /></button>
                    <button type="button" onClick={() => { if (window.confirm('Close this form? What was entered in it is lost.')) setMinimized(false); }} title="Close" aria-label="Close the form" className="shrink-0 p-2 rounded-lg text-slate-500 hover:bg-slate-100"><MdClose size={18} /></button>
                </div>,
                document.body
            )}

        </div>
    );
};

export default TypeTestRegister;
