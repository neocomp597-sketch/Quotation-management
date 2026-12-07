import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { MdPerson, MdEventNote, MdSettings, MdFolder, MdPhotoCamera, MdDelete, MdFileDownload, MdCheck, MdClose } from 'react-icons/md';
import { myProfileService } from '../services/api';
import { formatDate } from '../utils/helpers';

/**
 * My Profile (header > My Profile; client, 2026-12-06, from their "my profile" design): the user's
 * own details and photo, leaves (apply, balance, history; their Reporting To manager approves) and
 * documents. Everything is saved on the server for the user's own employee record.
 */

const TABS = [
    { key: 'profile', label: 'Profile', icon: MdPerson },
    { key: 'leaves', label: 'Leaves', icon: MdEventNote },
    { key: 'settings', label: 'Settings', icon: MdSettings },
    { key: 'docs', label: 'My Documents', icon: MdFolder },
];

const card = 'bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-sm';
const label = 'block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1';
const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500';
const primaryBtn = 'px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50';
const errorOf = (error, fallback) => error.response?.data?.message || fallback;

const STATUS_STYLES = {
    Pending: 'bg-amber-50 text-amber-700 border-amber-200',
    Approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Rejected: 'bg-rose-50 text-rose-600 border-rose-200',
    Cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
};
const StatusPill = ({ status }) => (
    <span className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-black uppercase tracking-wider ${STATUS_STYLES[status] || STATUS_STYLES.Cancelled}`}>{status}</span>
);

const initialsOf = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'U';
const fmtSize = (bytes) => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
/** Days from `from` to `to` without Sundays (as the server counts them). */
const countDays = (from, to, half) => {
    if (!from || !to || to < from) return 0;
    let days = 0;
    for (let day = new Date(`${from}T00:00:00Z`); day <= new Date(`${to}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
        if (day.getUTCDay() !== 0) days += 1;
    }
    return half ? (days ? 0.5 : 0) : days;
};

// ─── Profile ─────────────────────────────────────────────────────────────────

const Field = ({ name, value }) => (
    <div>
        <span className={label}>{name}</span>
        <span className="text-sm font-bold text-slate-800 dark:text-slate-100 break-words">{value || '-'}</span>
    </div>
);

const ProfileTab = ({ profile }) => {
    const employee = profile.employee;
    if (!employee) {
        return (
            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">My details</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <Field name="Name" value={profile.user.name} />
                    <Field name="Email" value={profile.user.email} />
                    <Field name="Role" value={profile.user.role} />
                </div>
                <p className="mt-4 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    Your login is not linked to an Employee Master record, so leaves and documents are not available. Ask your administrator to link it.
                </p>
            </div>
        );
    }
    return (
        <div className={card}>
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-4">My details</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <Field name="Full name" value={employee.name} />
                <Field name="Employee ID" value={employee.employeeId} />
                <Field name="Department" value={employee.department} />
                <Field name="Designation" value={employee.designation} />
                <Field name="Reporting manager" value={employee.reportingTo} />
                {employee.secondaryReportingTo && <Field name="Reporting manager (sub)" value={employee.secondaryReportingTo} />}
                <Field name="Work email" value={employee.email || profile.user.email} />
                <Field name="Phone" value={employee.mobile} />
                <Field name="Branch" value={employee.branch?.name} />
                <Field name="Joining date" value={employee.joiningDate ? formatDate(employee.joiningDate) : ''} />
            </div>
            <p className="mt-4 text-xs font-semibold text-slate-500">Open the Leaves tab to apply for leave and check your balance. To correct these details, contact HR.</p>
        </div>
    );
};

// ─── Leaves ──────────────────────────────────────────────────────────────────

const LeaveTable = ({ requests, showEmployee, actions }) => (
    <div className="overflow-x-auto">
        <table className="w-full text-sm">
            <thead>
                <tr className="text-left text-[10px] font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 dark:border-slate-800">
                    <th className="py-2 pr-3">ID</th>
                    {showEmployee && <th className="py-2 pr-3">Employee</th>}
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">From</th>
                    <th className="py-2 pr-3">To</th>
                    <th className="py-2 pr-3">Days</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2">Action</th>
                </tr>
            </thead>
            <tbody>
                {requests.map((request) => (
                    <tr key={request._id} className="border-b border-slate-50 dark:border-slate-800/60 align-top">
                        <td className="py-2.5 pr-3 font-bold whitespace-nowrap">{request.requestNo}</td>
                        {showEmployee && <td className="py-2.5 pr-3 font-semibold whitespace-nowrap">{request.employee?.name}{request.employee?.employeeId ? <span className="block text-[10px] text-slate-400">{request.employee.employeeId}</span> : null}</td>}
                        <td className="py-2.5 pr-3 whitespace-nowrap">{request.type}{request.half ? ' (half)' : ''}</td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{formatDate(request.from)}</td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">{formatDate(request.to)}</td>
                        <td className="py-2.5 pr-3">{request.days}</td>
                        <td className="py-2.5 pr-3 min-w-[12rem] break-words">
                            {request.reason}
                            {request.contact && <span className="block text-[10px] text-slate-400">Contact: {request.contact}</span>}
                            {request.decidedByName && request.status !== 'Pending' && (
                                <span className="block text-[10px] text-slate-400">{request.status} by {request.decidedByName}{request.decisionNote ? `: ${request.decisionNote}` : ''}</span>
                            )}
                        </td>
                        <td className="py-2.5 pr-3"><StatusPill status={request.status} /></td>
                        <td className="py-2.5 whitespace-nowrap">{actions(request)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const LeavesTab = () => {
    const [data, setData] = useState(null);
    const [team, setTeam] = useState({ isManager: false, requests: [] });
    const [form, setForm] = useState({ type: '', half: false, from: '', to: '', reason: '', contact: '' });
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState(null);

    const load = async () => {
        try {
            const [mine, teamRes] = await Promise.all([myProfileService.getLeaves(), myProfileService.getTeamLeaves()]);
            setData(mine.data);
            setTeam(teamRes.data);
            setForm((prev) => ({ ...prev, type: prev.type || mine.data.types?.[0] || '' }));
        } catch (error) {
            setData({ error: errorOf(error, 'Could not load your leaves') });
        }
    };
    useEffect(() => { load(); }, []);

    const to = form.half ? form.from : form.to;
    const days = countDays(form.from, to, form.half);

    const submit = async () => {
        setSaving(true);
        try {
            const res = await myProfileService.applyLeave({ ...form, to });
            toast.success(res.data.message);
            setForm((prev) => ({ ...prev, from: '', to: '', reason: '', contact: '' }));
            await load();
        } catch (error) {
            toast.error(errorOf(error, 'Could not submit the leave request'));
        } finally {
            setSaving(false);
        }
    };

    const act = async (id, run) => {
        setBusyId(id);
        try {
            const res = await run();
            toast.success(res.data.message);
            await load();
        } catch (error) {
            toast.error(errorOf(error, 'Could not save'));
        } finally {
            setBusyId(null);
        }
    };

    if (!data) return <div className={`${card} text-sm text-slate-400`}>Loading…</div>;
    if (data.error) return <div className={`${card} text-sm font-semibold text-amber-700`}>{data.error}</div>;

    return (
        <div className="space-y-5">
            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">Leave balance {data.year}</h2>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    {data.balance.map((row) => (
                        <div key={row.type} className="rounded-xl border border-slate-100 dark:border-slate-800 p-3">
                            <span className={label}>{row.type}</span>
                            <span className="text-2xl font-black text-slate-900 dark:text-slate-100">{row.available}</span>
                            <span className="text-xs font-semibold text-slate-400"> / {row.quota} left</span>
                            <span className="block text-[10px] font-bold text-slate-400 mt-1">Approved {row.approved} · Pending {row.pending}</span>
                        </div>
                    ))}
                </div>
            </div>

            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">Apply for leave</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className={label} htmlFor="leave-type">Leave type</label>
                        <select id="leave-type" className={input} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                            {data.types.map((type) => <option key={type}>{type}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={label} htmlFor="leave-duration">Duration</label>
                        <select id="leave-duration" className={input} value={form.half ? 'half' : 'full'} onChange={(e) => setForm({ ...form, half: e.target.value === 'half' })}>
                            <option value="full">Full day(s)</option>
                            <option value="half">Half day</option>
                        </select>
                    </div>
                    <div>
                        <label className={label} htmlFor="leave-from">From date</label>
                        <input id="leave-from" type="date" className={input} value={form.from} min={`${data.year}-01-01`} onChange={(e) => setForm({ ...form, from: e.target.value })} />
                    </div>
                    <div>
                        <label className={label} htmlFor="leave-to">To date</label>
                        <input id="leave-to" type="date" className={input} value={to} min={form.from || undefined} disabled={form.half} onChange={(e) => setForm({ ...form, to: e.target.value })} />
                    </div>
                </div>
                <p className="mt-2 text-xs font-semibold text-slate-500">
                    {days ? `Total: ${days} day(s) (Sundays not counted)` : 'Select dates to see the number of days. Sundays are not counted.'}
                </p>
                <label className={`${label} mt-4`} htmlFor="leave-reason">Reason</label>
                <textarea id="leave-reason" maxLength={200} rows={3} className={input} placeholder="Reason for leave" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
                <label className={`${label} mt-4`} htmlFor="leave-contact">Contact number during leave (optional)</label>
                <input id="leave-contact" type="tel" maxLength={20} className={input} placeholder="+91" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />
                <div className="mt-4 flex items-center gap-3">
                    <button type="button" className={primaryBtn} disabled={saving} onClick={submit}>{saving ? 'Submitting…' : 'Submit leave request'}</button>
                    <span className="text-xs font-semibold text-slate-400">Your reporting manager approves it.</span>
                </div>
            </div>

            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">My leave history</h2>
                {data.requests.length ? (
                    <LeaveTable
                        requests={data.requests}
                        actions={(request) => (request.status === 'Pending' ? (
                            <button type="button" disabled={busyId === request._id} onClick={() => act(request._id, () => myProfileService.cancelLeave(request._id))}
                                className="px-3 py-1 rounded-lg border border-rose-300 text-rose-600 text-xs font-bold hover:bg-rose-50 disabled:opacity-50">Cancel</button>
                        ) : null)}
                    />
                ) : <p className="text-sm text-slate-400 text-center py-6">No leave requests yet.</p>}
            </div>

            {team.isManager && (
                <div className={card}>
                    <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-1">Team leave requests</h2>
                    <p className="text-xs font-semibold text-slate-400 mb-3">Requests of the people who report to you. Pending ones are listed first.</p>
                    {team.requests.length ? (
                        <LeaveTable
                            requests={team.requests}
                            showEmployee
                            actions={(request) => (request.status === 'Pending' ? (
                                <span className="flex gap-2">
                                    <button type="button" disabled={busyId === request._id} onClick={() => act(request._id, () => myProfileService.decideTeamLeave(request._id, { decision: 'Approved' }))}
                                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-emerald-300 text-emerald-700 text-xs font-bold hover:bg-emerald-50 disabled:opacity-50"><MdCheck size={14} /> Approve</button>
                                    <button type="button" disabled={busyId === request._id} onClick={() => act(request._id, () => myProfileService.decideTeamLeave(request._id, { decision: 'Rejected' }))}
                                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-rose-300 text-rose-600 text-xs font-bold hover:bg-rose-50 disabled:opacity-50"><MdClose size={14} /> Reject</button>
                                </span>
                            ) : null)}
                        />
                    ) : <p className="text-sm text-slate-400 text-center py-6">No leave requests from your team yet.</p>}
                </div>
            )}
        </div>
    );
};

// ─── Documents ───────────────────────────────────────────────────────────────

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read this file. Try again.'));
    reader.readAsDataURL(file);
});

const DocumentsTab = () => {
    const [data, setData] = useState(null);
    const [category, setCategory] = useState('ID Proof');
    const [docLabel, setDocLabel] = useState('');
    const [saving, setSaving] = useState(false);
    const [armedId, setArmedId] = useState(null);
    const fileRef = useRef(null);

    const load = async () => {
        try {
            const res = await myProfileService.getDocuments();
            setData(res.data);
        } catch (error) {
            setData({ error: errorOf(error, 'Could not load your documents') });
        }
    };
    useEffect(() => { load(); }, []);

    const upload = async () => {
        const file = fileRef.current?.files?.[0];
        if (!file) { toast.error('Please choose a file first.'); return; }
        if (file.size > data.maxBytes) { toast.error(`File is too large (${fmtSize(file.size)}). Maximum is 1.5 MB.`); return; }
        setSaving(true);
        try {
            const dataUrl = await readAsDataUrl(file);
            const res = await myProfileService.uploadDocument({ category, label: docLabel, fileName: file.name, data: dataUrl });
            toast.success(res.data.message);
            fileRef.current.value = '';
            setDocLabel('');
            await load();
        } catch (error) {
            toast.error(errorOf(error, error.message || 'Could not save the document'));
        } finally {
            setSaving(false);
        }
    };

    const download = async (doc) => {
        try {
            const res = await myProfileService.downloadDocument(doc._id);
            const url = URL.createObjectURL(res.data);
            const link = document.createElement('a');
            link.href = url;
            link.download = doc.fileName;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
            toast.error('Could not download the document');
        }
    };

    const remove = async (doc) => {
        if (armedId !== doc._id) {
            setArmedId(doc._id);
            setTimeout(() => setArmedId((current) => (current === doc._id ? null : current)), 3000);
            return;
        }
        setArmedId(null);
        try {
            const res = await myProfileService.deleteDocument(doc._id);
            toast.success(res.data.message);
            await load();
        } catch (error) {
            toast.error(errorOf(error, 'Could not delete the document'));
        }
    };

    if (!data) return <div className={`${card} text-sm text-slate-400`}>Loading…</div>;
    if (data.error) return <div className={`${card} text-sm font-semibold text-amber-700`}>{data.error}</div>;

    return (
        <div className="space-y-5">
            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">Upload a document</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                        <label className={label} htmlFor="doc-category">Category</label>
                        <select id="doc-category" className={input} value={category} onChange={(e) => setCategory(e.target.value)}>
                            {data.categories.map((item) => <option key={item}>{item}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={label} htmlFor="doc-label">Document name (optional)</label>
                        <input id="doc-label" maxLength={60} className={input} placeholder="e.g. PAN card" value={docLabel} onChange={(e) => setDocLabel(e.target.value)} />
                    </div>
                </div>
                <label className={`${label} mt-4`} htmlFor="doc-file">Choose file (PDF, image or Word, up to 1.5 MB)</label>
                <input id="doc-file" ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" className="block w-full text-sm text-slate-600 file:mr-3 file:px-4 file:py-2 file:rounded-xl file:border-0 file:bg-slate-100 file:font-bold file:text-slate-700" />
                <div className="mt-4 flex flex-wrap items-center gap-3">
                    <button type="button" className={primaryBtn} disabled={saving} onClick={upload}>{saving ? 'Saving…' : 'Save document'}</button>
                    <span className="text-xs font-semibold text-slate-400">Only you can see and download your documents.</span>
                </div>
            </div>
            <div className={card}>
                <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">My saved documents</h2>
                {data.documents.length ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left text-[10px] font-black uppercase tracking-widest text-slate-400 border-b border-slate-100 dark:border-slate-800">
                                    <th className="py-2 pr-3">Document</th><th className="py-2 pr-3">Category</th><th className="py-2 pr-3">Size</th><th className="py-2 pr-3">Added</th><th className="py-2">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.documents.map((doc) => (
                                    <tr key={doc._id} className="border-b border-slate-50 dark:border-slate-800/60">
                                        <td className="py-2.5 pr-3 font-semibold break-words">{doc.label || doc.fileName}{doc.label && <span className="block text-[10px] text-slate-400">{doc.fileName}</span>}</td>
                                        <td className="py-2.5 pr-3 whitespace-nowrap">{doc.category}</td>
                                        <td className="py-2.5 pr-3 whitespace-nowrap">{fmtSize(doc.size)}</td>
                                        <td className="py-2.5 pr-3 whitespace-nowrap">{formatDate(doc.createdAt)}</td>
                                        <td className="py-2.5 whitespace-nowrap">
                                            <span className="flex gap-2">
                                                <button type="button" onClick={() => download(doc)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-emerald-300 text-emerald-700 text-xs font-bold hover:bg-emerald-50"><MdFileDownload size={14} /> Download</button>
                                                <button type="button" onClick={() => remove(doc)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-rose-300 text-rose-600 text-xs font-bold hover:bg-rose-50"><MdDelete size={14} /> {armedId === doc._id ? 'Click again to delete' : 'Delete'}</button>
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="text-sm text-slate-400 text-center py-6">No documents saved yet. Upload your first document above.</p>}
            </div>
        </div>
    );
};

// ─── Page ────────────────────────────────────────────────────────────────────

/** A square, centred 240 x 240 JPEG of the chosen image (as in the client's design). */
const squarePhoto = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file. Try another image.'));
    reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('This image cannot be opened. Try another one.'));
        img.onload = () => {
            const size = 240;
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const side = Math.min(img.width, img.height);
            canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
            resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = reader.result;
    };
    reader.readAsDataURL(file);
});

const MyProfile = () => {
    const [profile, setProfile] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [tab, setTab] = useState('profile');
    const [savingPhoto, setSavingPhoto] = useState(false);
    const photoRef = useRef(null);

    useEffect(() => {
        myProfileService.get()
            .then((res) => setProfile(res.data))
            .catch((error) => setLoadError(errorOf(error, 'Could not load your profile')));
    }, []);

    const employee = profile?.employee;
    const displayName = employee?.name || profile?.user?.name || '';
    const subtitle = useMemo(() => [
        employee?.employeeId && `Employee ID: ${employee.employeeId}`,
        employee?.department && `Department: ${employee.department}`,
        employee?.designation,
    ].filter(Boolean).join(' | '), [employee]);

    const savePhoto = async (photo) => {
        setSavingPhoto(true);
        try {
            const res = await myProfileService.setPhoto(photo);
            setProfile((prev) => ({ ...prev, employee: { ...prev.employee, photo: res.data.photo } }));
            toast.success(res.data.message);
        } catch (error) {
            toast.error(errorOf(error, 'Could not save your photo'));
        } finally {
            setSavingPhoto(false);
        }
    };
    const choosePhoto = async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        if (!/^image\//.test(file.type)) { toast.error('Please choose an image file (JPG or PNG).'); return; }
        try {
            await savePhoto(await squarePhoto(file));
        } catch (error) {
            toast.error(error.message);
        }
    };

    if (loadError) return <div className="p-6 text-sm font-semibold text-rose-600">{loadError}</div>;
    if (!profile) return <div className="p-6 text-sm text-slate-400">Loading…</div>;

    return (
        <div className="max-w-5xl mx-auto space-y-5">
            <div className="flex flex-wrap items-center gap-4">
                <div className="w-20 h-20 rounded-full overflow-hidden bg-primary-600 text-white flex items-center justify-center text-2xl font-black shrink-0">
                    {employee?.photo ? <img src={employee.photo} alt="Profile" className="w-full h-full object-cover" /> : initialsOf(displayName)}
                </div>
                <div className="min-w-0">
                    <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100">{displayName}</h1>
                    {subtitle && <p className="text-sm font-semibold text-slate-500">{subtitle}</p>}
                    {employee && (
                        <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" disabled={savingPhoto} onClick={() => photoRef.current?.click()}
                                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-primary-300 text-primary-700 text-xs font-bold hover:bg-primary-50 disabled:opacity-50">
                                <MdPhotoCamera size={14} /> {employee.photo ? 'Change photo' : 'Add photo'}
                            </button>
                            {employee.photo && (
                                <button type="button" disabled={savingPhoto} onClick={() => savePhoto('')}
                                    className="px-3 py-1 rounded-lg border border-rose-300 text-rose-600 text-xs font-bold hover:bg-rose-50 disabled:opacity-50">Remove photo</button>
                            )}
                            <input ref={photoRef} type="file" accept="image/*" hidden onChange={choosePhoto} />
                        </div>
                    )}
                </div>
            </div>

            <div role="tablist" className="flex gap-1 border-b-2 border-slate-200 dark:border-slate-800 overflow-x-auto">
                {TABS.map(({ key, label: tabLabel, icon }) => (
                    <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={tab === key}
                        onClick={() => setTab(key)}
                        className={`flex items-center gap-1.5 px-4 py-2.5 -mb-0.5 border-b-[3px] text-sm font-bold whitespace-nowrap ${tab === key ? 'border-primary-600 text-primary-700 dark:text-primary-400' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
                    >
                        {React.createElement(icon, { size: 16 })} {tabLabel}
                    </button>
                ))}
            </div>

            {tab === 'profile' && <ProfileTab profile={profile} />}
            {tab === 'leaves' && <LeavesTab />}
            {/* Settings: kept empty, as in the client's design. */}
            {tab === 'settings' && <div className={`${card} text-sm text-slate-400`}>No settings here yet.</div>}
            {tab === 'docs' && <DocumentsTab />}
        </div>
    );
};

export default MyProfile;
