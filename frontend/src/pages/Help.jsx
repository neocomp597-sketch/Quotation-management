import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { MdDelete, MdFileDownload, MdPictureAsPdf, MdVisibility } from 'react-icons/md';
import { helpManualService } from '../services/api';
import { formatDate } from '../utils/helpers';

/**
 * Help (below Settings; client, 2026-12-12): the user manual PDFs, listed by module. Everyone sees
 * the manuals of the modules they can open; administrators also upload and delete them. The manuals
 * that come with ARCRM can be brought back after they were deleted.
 */

const card = 'bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-sm';
const label = 'block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1';
const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500';
const rowBtn = 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-bold disabled:opacity-50';
const fmtSize = (bytes) => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** The server's message; a failed file download carries it inside a blob. */
const errorOf = async (error, fallback) => {
    const body = error.response?.data;
    if (body instanceof Blob) {
        try { return JSON.parse(await body.text()).message || fallback; } catch { return fallback; }
    }
    return body?.message || fallback;
};

const saveFile = (url, fileName) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
};

const UploadManual = ({ modules, maxBytes, onSaved }) => {
    const [module, setModule] = useState('');
    const [title, setTitle] = useState('');
    const [saving, setSaving] = useState(false);
    const fileRef = useRef(null);

    const upload = async (event) => {
        event.preventDefault();
        const file = fileRef.current?.files?.[0];
        if (!module) { toast.error('Select the module this manual is for.'); return; }
        if (!file) { toast.error('Choose the PDF file first.'); return; }
        if (!/\.pdf$/i.test(file.name)) { toast.error('Only PDF files can be uploaded.'); return; }
        if (file.size > maxBytes) { toast.error(`This PDF is ${fmtSize(file.size)}. The largest size is ${fmtSize(maxBytes)}.`); return; }
        setSaving(true);
        try {
            const res = await helpManualService.upload({ module, title, file });
            toast.success(res.data.message);
            fileRef.current.value = '';
            setTitle('');
            setModule('');
            await onSaved();
        } catch (error) {
            toast.error(await errorOf(error, 'Could not save the manual'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <form className={card} onSubmit={upload}>
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3">Upload a user manual</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                    <label className={label} htmlFor="manual-module">Module</label>
                    <select id="manual-module" className={input} value={module} onChange={(e) => setModule(e.target.value)}>
                        <option value="">Select module</option>
                        {modules.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                    </select>
                </div>
                <div>
                    <label className={label} htmlFor="manual-title">Manual name (optional)</label>
                    <input id="manual-title" className={input} maxLength={120} placeholder="The file name is used if empty" value={title} onChange={(e) => setTitle(e.target.value)} />
                </div>
                <div>
                    <label className={label} htmlFor="manual-file">PDF file (up to {fmtSize(maxBytes)})</label>
                    <input id="manual-file" ref={fileRef} type="file" accept="application/pdf,.pdf" className="block w-full text-sm text-slate-600 dark:text-slate-300 file:mr-3 file:px-4 file:py-2 file:rounded-xl file:border-0 file:bg-slate-100 file:font-bold file:text-slate-700" />
                </div>
            </div>
            <button type="submit" disabled={saving} className="mt-4 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-black uppercase tracking-widest disabled:opacity-50">
                {saving ? 'Uploading…' : 'Upload manual'}
            </button>
        </form>
    );
};

const Help = () => {
    const [data, setData] = useState(null);
    const [busyId, setBusyId] = useState(null);

    const load = async () => {
        try {
            const res = await helpManualService.list();
            setData(res.data);
        } catch (error) {
            setData({ error: await errorOf(error, 'Could not load the manuals') });
        }
    };
    useEffect(() => { load(); }, []);

    const sections = useMemo(() => (data?.modules || [])
        .map((module) => ({ ...module, manuals: data.manuals.filter((manual) => manual.module === module.key) })), [data]);

    const view = async (manual) => {
        // Opened on the click itself: phones block a tab opened after the file has loaded.
        const tab = window.open('', '_blank');
        if (tab) tab.document.write('<p style="font-family:sans-serif;padding:24px">Opening the manual…</p>');
        setBusyId(manual._id);
        try {
            const res = await helpManualService.file(manual._id);
            const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
            if (tab) tab.location.replace(url);
            else saveFile(url, manual.fileName);
            setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
        } catch (error) {
            tab?.close();
            toast.error(await errorOf(error, 'Could not open the manual'));
        } finally {
            setBusyId(null);
        }
    };

    const download = async (manual) => {
        setBusyId(manual._id);
        try {
            const res = await helpManualService.file(manual._id);
            const url = URL.createObjectURL(res.data);
            saveFile(url, manual.fileName);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            toast.error(await errorOf(error, 'Could not download the manual'));
        } finally {
            setBusyId(null);
        }
    };

    const remove = async (manual) => {
        if (!window.confirm(`Delete the manual "${manual.title}"? Users will no longer see it.`)) return;
        setBusyId(manual._id);
        try {
            const res = await helpManualService.remove(manual._id);
            toast.success(res.data.message);
            await load();
        } catch (error) {
            toast.error(await errorOf(error, 'Could not delete the manual'));
        } finally {
            setBusyId(null);
        }
    };

    const restore = async () => {
        setBusyId('restore');
        try {
            const res = await helpManualService.restoreSupplied();
            toast.success(res.data.message);
            await load();
        } catch (error) {
            toast.error(await errorOf(error, 'Could not bring the manuals back'));
        } finally {
            setBusyId(null);
        }
    };

    const filled = sections.filter((section) => section.manuals.length);
    const missing = sections.filter((section) => !section.manuals.length);

    return (
        <div className="max-w-5xl mx-auto space-y-5">
            <div>
                <h1 className="text-2xl font-black text-slate-900 dark:text-slate-100">Help</h1>
                <p className="text-sm font-semibold text-slate-500">User manuals for each module</p>
            </div>

            {!data && <div className={`${card} text-sm text-slate-400`}>Loading…</div>}
            {data?.error && <div className={`${card} text-sm font-semibold text-amber-700`}>{data.error}</div>}

            {data && !data.error && (
                <>
                    {data.canManage && <UploadManual modules={data.modules} maxBytes={data.maxBytes} onSaved={load} />}

                    {filled.map((section) => (
                        <section key={section.key} className={card}>
                            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-1">{section.label}</h2>
                            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                                {section.manuals.map((manual) => (
                                    <li key={manual._id} className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                                        <div className="flex items-start gap-3 min-w-0 flex-1">
                                            <MdPictureAsPdf size={24} className="text-rose-600 shrink-0" />
                                            <div className="min-w-0">
                                                <p className="text-sm font-bold text-slate-800 dark:text-slate-100 break-words">{manual.title}</p>
                                                <p className="text-xs font-semibold text-slate-400">{fmtSize(manual.size)} · Added {formatDate(manual.createdAt)}</p>
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            <button type="button" disabled={busyId === manual._id} onClick={() => view(manual)} className={`${rowBtn} border-primary-300 text-primary-700 hover:bg-primary-50`}><MdVisibility size={14} /> View</button>
                                            <button type="button" disabled={busyId === manual._id} onClick={() => download(manual)} className={`${rowBtn} border-emerald-300 text-emerald-700 hover:bg-emerald-50`}><MdFileDownload size={14} /> Download</button>
                                            {data.canManage && (
                                                <button type="button" disabled={busyId === manual._id} onClick={() => remove(manual)} className={`${rowBtn} border-rose-300 text-rose-600 hover:bg-rose-50`}><MdDelete size={14} /> Delete</button>
                                            )}
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ))}

                    {!filled.length && <div className={`${card} text-sm text-slate-500 text-center`}>No user manuals have been uploaded yet.</div>}
                    {data.canManage && filled.length > 0 && missing.length > 0 && (
                        <p className="text-xs font-semibold text-slate-500">No manual yet: {missing.map((section) => section.label).join(', ')}</p>
                    )}
                    {data.hiddenSupplied > 0 && (
                        <button type="button" disabled={busyId === 'restore'} onClick={restore} className={`${rowBtn} border-slate-300 text-slate-600 hover:bg-slate-50`}>
                            Bring back the deleted ARCRM manuals ({data.hiddenSupplied})
                        </button>
                    )}
                </>
            )}
        </div>
    );
};

export default Help;
