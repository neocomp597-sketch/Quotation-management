import React, { useState } from 'react';
import { toast } from 'react-toastify';
import { MdFileDownload, MdSync } from 'react-icons/md';
import { assetDashboardService } from '../services/api';
import { saveBlob } from './import/importHelpers';

/**
 * MGR Asset Dashboard > Export to Excel (client, 2027-01-01): every serial number under `params` (the
 * filters of the screen; with `group` one MGR value, else all listed), not only the page on screen.
 */
const safe = (text) => String(text || '').trim().replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '');

// The server's message for a failed download: its JSON answer arrives as a Blob.
const messageOf = async (err) => {
    const fallback = 'Could not export the serial numbers';
    const data = err.response?.data;
    try { return (data instanceof Blob ? JSON.parse(await data.text()) : data)?.message || fallback; } catch { return fallback; }
};

const MgrExportButton = ({ params, name, count, label = 'Export to Excel', disabled = false }) => {
    const [busy, setBusy] = useState(false);
    const run = async () => {
        setBusy(true);
        try {
            const res = await assetDashboardService.exportMgrSerials(params);
            const date = new Date().toLocaleDateString('en-GB').replace(/\//g, '-');
            saveBlob(res.data, `${['MGR_Assets', ...name.map(safe), date].filter(Boolean).join('_')}.xlsx`);
            toast.success(`Exported ${Number(count || 0).toLocaleString('en-IN')} serial ${count === 1 ? 'number' : 'numbers'}`);
        } catch (err) {
            toast.error(await messageOf(err));
        } finally {
            setBusy(false);
        }
    };
    return (
        <button type="button" onClick={run} disabled={busy || disabled}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-primary-200 bg-primary-50 px-3 text-xs font-bold text-primary-700 hover:border-primary-400 disabled:opacity-60">
            {busy ? <MdSync className="animate-spin" size={18} /> : <MdFileDownload size={18} />}
            {busy ? 'Exporting...' : label}
        </button>
    );
};

export default MgrExportButton;
