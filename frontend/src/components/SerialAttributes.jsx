import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { MdEdit, MdVisibility } from 'react-icons/md';
import Modal from './Modal';
import { serialTransferService } from '../services/api';

const MAX_VALUE = 200;

// The pop-up: one field per attribute of the serial's product in Attribute Master.
const AttributesModal = ({ assetId, serialNumber, canEdit, onClose, onSaved }) => {
    const [state, setState] = useState({ loading: true, fields: [], mgrs: [], error: '' });
    const [draft, setDraft] = useState([]);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let cancelled = false;
        serialTransferService.getAttributes(assetId)
            .then(({ data }) => {
                if (cancelled) return;
                setState({ loading: false, fields: data.fields, mgrs: data.mgrs, error: '' });
                setDraft(data.fields.map((field) => field.value));
            })
            .catch((err) => {
                if (!cancelled) setState({ loading: false, fields: [], mgrs: [], error: err.response?.data?.message || 'Failed to load the attributes' });
            });
        return () => { cancelled = true; };
    }, [assetId]);

    const { loading, fields, mgrs, error } = state;
    const changed = fields.some((field, index) => (draft[index] || '').trim() !== field.value);
    const save = async (e) => {
        e.preventDefault();
        if (!changed || saving) return;
        setSaving(true);
        try {
            const res = await serialTransferService.saveAttributes(assetId, fields.map((field, index) => ({ code: field.code, value: draft[index] || '' })));
            toast.success('Attributes saved');
            onSaved(res.data);
        } catch (err) {
            toast.error(err.response?.data?.message || 'Failed to save the attributes');
            setSaving(false);
        }
    };

    return (
        <Modal
            isOpen
            onClose={saving ? () => {} : onClose}
            title={`Attributes — ${serialNumber}`}
            footer={(
                <>
                    <button type="button" onClick={onClose} disabled={saving} className="w-full md:w-auto rounded-2xl border border-slate-200 bg-white px-6 py-3 text-xs font-black uppercase tracking-widest text-slate-600 hover:bg-slate-50 disabled:opacity-60">
                        {canEdit && fields.length ? 'Cancel' : 'Close'}
                    </button>
                    {canEdit && fields.length > 0 && (
                        <button type="submit" form="serial-attributes" disabled={!changed || saving} className="w-full md:w-auto rounded-2xl bg-primary-600 px-6 py-3 text-xs font-black uppercase tracking-widest text-white hover:bg-primary-700 disabled:opacity-50">
                            {saving ? 'Saving...' : 'Save'}
                        </button>
                    )}
                </>
            )}
        >
            {loading ? <p className="py-6 text-center text-sm font-medium text-slate-500">Loading...</p> : error ? (
                <p className="rounded-2xl bg-rose-50 p-4 text-center text-sm font-medium text-rose-600">{error}</p>
            ) : !fields.length ? (
                <p className="py-4 text-center text-sm font-medium text-slate-500">
                    {mgrs.length
                        ? `No attributes are set up for this product. Add them in Attribute Master for one of its MGR values (${mgrs.join(', ')}).`
                        : 'This product has no MGR values in Product Master, so it has no attributes yet.'}
                </p>
            ) : (
                <form id="serial-attributes" onSubmit={save} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {fields.map((field, index) => (
                        <div key={field.code}>
                            <label htmlFor={`serial-attribute-${index}`} className="mb-1 block text-xs font-bold text-slate-700">
                                {field.code}
                                {field.description && <span className="ml-1 font-medium text-slate-500">({field.description})</span>}
                                {!field.inMaster && <span className="ml-1 font-medium text-slate-500">(no longer in Attribute Master)</span>}
                            </label>
                            <input
                                id={`serial-attribute-${index}`}
                                type="text"
                                value={draft[index] || ''}
                                maxLength={MAX_VALUE}
                                readOnly={!canEdit}
                                placeholder={canEdit ? `Enter ${field.code}` : '-'}
                                list={field.options.length ? `serial-attribute-options-${index}` : undefined}
                                onChange={(e) => setDraft((prev) => prev.map((value, i) => (i === index ? e.target.value : value)))}
                                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold text-slate-800 outline-none placeholder:font-medium placeholder:text-slate-400 read-only:bg-slate-50 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20"
                            />
                            {field.options.length > 0 && (
                                <datalist id={`serial-attribute-options-${index}`}>
                                    {field.options.map((option) => <option key={option} value={option} />)}
                                </datalist>
                            )}
                        </div>
                    ))}
                </form>
            )}
        </Modal>
    );
};

/**
 * Attribute, on a serial number's page (client, 2026-12-30): the values saved for the serial; a click
 * opens the pop-up where they are filled.
 */
const SerialAttributes = ({ assetId, serialNumber, values, canEdit, onSaved }) => {
    const [open, setOpen] = useState(false);
    const Icon = canEdit ? MdEdit : MdVisibility;
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                aria-haspopup="dialog"
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2 text-left hover:border-primary-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            >
                <span className="shrink-0 whitespace-nowrap text-[10px] font-black uppercase tracking-widest text-slate-400">Attribute</span>
                <span className="flex min-w-[8rem] flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm">
                    <span className={`min-w-0 flex-1 break-words ${values.length ? 'font-bold text-slate-800' : 'font-medium text-slate-400'}`}>
                        {values.length ? values.map((item) => `${item.code}: ${item.value}`).join(' · ') : (canEdit ? 'Click to fill the attributes' : 'Not filled')}
                    </span>
                    <Icon size={16} className="shrink-0 text-primary-600" aria-hidden="true" />
                </span>
            </button>
            {open && (
                <AttributesModal
                    assetId={assetId}
                    serialNumber={serialNumber}
                    canEdit={canEdit}
                    onClose={() => setOpen(false)}
                    onSaved={(updated) => { setOpen(false); onSaved(updated); }}
                />
            )}
        </>
    );
};

export default SerialAttributes;
