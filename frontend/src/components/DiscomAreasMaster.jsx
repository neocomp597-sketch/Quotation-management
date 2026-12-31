import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { MdAdd, MdDelete, MdEdit, MdPublish, MdSearch } from 'react-icons/md';
import Modal from './Modal';
import SearchableSelect from './SearchableSelect';
import ImportWizard from './import/ImportWizard';
import { csmService } from '../services/api';
import usePermission from '../hooks/usePermission';

// CSM Config > Discom, Circle, Division, Sub Division, Section (client, 2026-12-09). One list per
// level; each entry below Discom belongs to an entry of the level above. The import adds whole
// chains (services/importEngine/modules/discomAreas.js).
const DISCOM_LEVELS = {
    discom: { label: 'Discom', plural: 'Discoms', parent: null, child: 'circle' },
    circle: { label: 'Circle', plural: 'Circles', parent: 'discom', child: 'division' },
    division: { label: 'Division', plural: 'Divisions', parent: 'circle', child: 'subDivision' },
    subDivision: { label: 'Sub Division', plural: 'Sub Divisions', parent: 'division', child: 'section' },
    section: { label: 'Section', plural: 'Sections', parent: 'subDivision', child: null },
};

const fieldClass = 'w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary-500';
const labelClass = 'block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1';
const outlineButton = 'flex items-center justify-center gap-2 px-4 py-3 rounded-2xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 font-black uppercase text-[10px] tracking-widest transition-all disabled:opacity-50';
const primaryButton = 'flex shrink-0 items-center justify-center gap-2 px-5 py-3 bg-primary-600 hover:bg-primary-700 text-white font-black uppercase text-[10px] tracking-widest rounded-2xl transition-all disabled:opacity-50';
const messageOf = (err, fallback) => err.response?.data?.message || fallback;
const pathText = (entry) => (entry.path || []).join(' › ');
const optionOf = (entry) => ({ value: entry._id, id: entry._id, label: entry.path?.length ? `${entry.name} (${pathText(entry)})` : entry.name });

const DiscomAreasMaster = ({ level }) => {
    const config = DISCOM_LEVELS[level];
    const parentConfig = config.parent ? DISCOM_LEVELS[config.parent] : null;
    const childConfig = config.child ? DISCOM_LEVELS[config.child] : null;
    const { canCreate, canModify, canDelete } = usePermission('csm_masters');
    const [items, setItems] = useState([]);
    const [parents, setParents] = useState([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [parentFilter, setParentFilter] = useState('');
    const [form, setForm] = useState(null); // null: closed
    const [saving, setSaving] = useState(false);
    const [importOpen, setImportOpen] = useState(false);

    const load = async () => {
        try {
            const [own, above] = await Promise.all([
                csmService.getDiscomAreas({ level }),
                config.parent ? csmService.getDiscomAreas({ level: config.parent }) : Promise.resolve({ data: [] }),
            ]);
            setItems(Array.isArray(own.data) ? own.data : []);
            setParents(Array.isArray(above.data) ? above.data : []);
        } catch (err) {
            toast.error(messageOf(err, `Failed to load ${config.plural}`));
        } finally {
            setLoading(false);
        }
    };
    useEffect(() => {
        setLoading(true);
        setSearch('');
        setParentFilter('');
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [level]);

    const shown = useMemo(() => {
        const text = search.trim().toLowerCase();
        return items.filter((item) => (!parentFilter || String(item.parentId) === parentFilter)
            && (!text || [item.name, item.code, item.zone, pathText(item)].some((value) => String(value || '').toLowerCase().includes(text))));
    }, [items, search, parentFilter]);

    const openNew = () => setForm({ name: '', code: '', zone: '', status: 'Active', parentId: parentFilter || '' });
    const openEdit = (item) => setForm({ id: item._id, name: item.name, code: item.code || '', zone: item.zone || '', status: item.status || 'Active', parentId: item.parentId ? String(item.parentId) : '' });

    const save = async (event, addAnother = false) => {
        event.preventDefault();
        if (parentConfig && !form.parentId) {
            toast.error(`Select the ${parentConfig.label}`);
            return;
        }
        if (!form.name.trim()) {
            toast.error(`${config.label} name is required`);
            return;
        }
        const payload = { level, name: form.name, code: form.code, status: form.status, parentId: form.parentId || null };
        if (level === 'circle') payload.zone = form.zone;
        setSaving(true);
        try {
            if (form.id) await csmService.updateDiscomArea(form.id, payload);
            else await csmService.createDiscomArea(payload);
            toast.success(`${config.label} ${form.id ? 'saved' : 'added'}`);
            // Save & add another keeps the parent, for adding several in a row.
            setForm(addAnother ? { name: '', code: '', zone: form.zone, status: 'Active', parentId: form.parentId } : null);
            await load();
        } catch (err) {
            toast.error(messageOf(err, `Failed to save the ${config.label}`));
        } finally {
            setSaving(false);
        }
    };

    const remove = async (item) => {
        if (!window.confirm(`Delete ${config.label} "${item.name}"?`)) return;
        try {
            await csmService.deleteDiscomArea(item._id);
            toast.success(`${config.label} deleted`);
            await load();
        } catch (err) {
            toast.error(messageOf(err, `Failed to delete the ${config.label}`));
        }
    };

    const parentOptions = useMemo(() => parents.map(optionOf), [parents]);

    return (
        <div className="space-y-4">
            <div className="flex flex-col lg:flex-row lg:flex-wrap lg:items-center gap-3">
                <div className="relative flex-1 min-w-[14rem] max-w-md">
                    <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={`Search ${config.plural.toLowerCase()}`}
                        className={`${fieldClass} pl-11`}
                    />
                </div>
                {parentConfig && (
                    <div className="w-full lg:w-72">
                        <SearchableSelect
                            options={[{ value: '', label: `All ${parentConfig.plural}`, id: 'all' }, ...parentOptions]}
                            value={parentFilter}
                            onChange={(value) => setParentFilter(value || '')}
                            placeholder={`All ${parentConfig.plural}`}
                            wrapText
                        />
                    </div>
                )}
                <p className="text-xs font-bold text-slate-500 lg:mr-auto">
                    {shown.length === items.length ? items.length : `${shown.length} of ${items.length}`} {items.length === 1 ? config.label : config.plural}
                </p>
                {canCreate && (
                    <button type="button" onClick={() => setImportOpen(true)} className={outlineButton}>
                        <MdPublish size={16} /> Import
                    </button>
                )}
                {canCreate && (
                    <button type="button" onClick={openNew} className={primaryButton}>
                        <MdAdd size={16} /> Add {config.label}
                    </button>
                )}
            </div>

            {loading ? (
                <p className="py-12 text-center text-xs font-bold uppercase tracking-widest text-slate-400">Loading…</p>
            ) : !shown.length ? (
                <div className="py-12 text-center">
                    <p className="font-bold text-slate-500">{items.length ? `No ${config.plural.toLowerCase()} match.` : `No ${config.plural.toLowerCase()} yet.`}</p>
                    {!items.length && (
                        <p className="mt-1 text-sm text-slate-400">
                            Press Add {config.label}{parentConfig ? `, choose its ${parentConfig.label}` : ''}, or Import an Excel file with Discom, Circle, Division and Sub Division columns.
                        </p>
                    )}
                </div>
            ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-100">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-slate-50 text-[10px] font-black uppercase tracking-widest text-slate-400 border-b border-slate-100">
                                <th className="px-4 py-3">Sr No</th>
                                <th className="px-4 py-3">{config.label}</th>
                                <th className="px-4 py-3">Code</th>
                                {level === 'circle' && <th className="px-4 py-3">Zone</th>}
                                {parentConfig && <th className="px-4 py-3">Under</th>}
                                {childConfig && <th className="px-4 py-3">{childConfig.plural}</th>}
                                <th className="px-4 py-3">Status</th>
                                <th className="px-4 py-3 text-right">Action</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50 text-sm font-semibold text-slate-700">
                            {shown.map((item, index) => (
                                <tr key={item._id} className="hover:bg-slate-50/50 transition-colors">
                                    <td className="px-4 py-3 font-bold text-slate-400">{index + 1}</td>
                                    <td className="px-4 py-3 font-bold text-slate-900">{item.name}</td>
                                    <td className="px-4 py-3 text-slate-500">{item.code || '-'}</td>
                                    {level === 'circle' && <td className="px-4 py-3 text-slate-500">{item.zone || '-'}</td>}
                                    {parentConfig && <td className="px-4 py-3 text-slate-500 text-xs">{pathText(item) || '-'}</td>}
                                    {childConfig && <td className="px-4 py-3 text-slate-500">{item.children || 0}</td>}
                                    <td className="px-4 py-3">
                                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${item.status === 'Inactive' ? 'bg-slate-100 text-slate-500' : 'bg-emerald-50 text-emerald-600'}`}>
                                            {item.status || 'Active'}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3 text-right whitespace-nowrap">
                                        {canModify && (
                                            <button type="button" title="Edit" aria-label={`Edit ${item.name}`} onClick={() => openEdit(item)} className="p-2 rounded-lg text-primary-600 hover:bg-primary-50">
                                                <MdEdit size={18} />
                                            </button>
                                        )}
                                        {canDelete && (
                                            <button type="button" title="Delete" aria-label={`Delete ${item.name}`} onClick={() => remove(item)} className="p-2 rounded-lg text-rose-600 hover:bg-rose-50">
                                                <MdDelete size={18} />
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={Boolean(form)} onClose={() => setForm(null)} title={form?.id ? `Edit ${config.label}` : `Add ${config.label}`}>
                {form && (
                    <form onSubmit={(event) => save(event)} className="space-y-4">
                        {parentConfig && (
                            <div>
                                <label className={labelClass}>{parentConfig.label} *</label>
                                <SearchableSelect
                                    options={parentOptions}
                                    value={form.parentId}
                                    onChange={(value) => setForm({ ...form, parentId: value || '' })}
                                    placeholder={`Select ${parentConfig.label}`}
                                    noResultsText={`No ${parentConfig.plural.toLowerCase()} yet. Add them first.`}
                                    wrapText
                                />
                            </div>
                        )}
                        <div>
                            <label htmlFor="discomAreaName" className={labelClass}>{config.label} Name *</label>
                            <input id="discomAreaName" type="text" required autoFocus maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={fieldClass} />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label htmlFor="discomAreaCode" className={labelClass}>Code</label>
                                <input id="discomAreaCode" type="text" maxLength={40} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} className={fieldClass} />
                            </div>
                            <div>
                                <label htmlFor="discomAreaStatus" className={labelClass}>Status</label>
                                <select id="discomAreaStatus" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={fieldClass}>
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive (not offered on new tickets)</option>
                                </select>
                            </div>
                        </div>
                        {level === 'circle' && (
                            <div>
                                <label htmlFor="discomAreaZone" className={labelClass}>Zone</label>
                                <input id="discomAreaZone" type="text" maxLength={40} value={form.zone} onChange={(e) => setForm({ ...form, zone: e.target.value })} className={fieldClass} placeholder="Optional" />
                            </div>
                        )}
                        <div className="flex flex-wrap justify-end gap-2">
                            <button type="button" onClick={() => setForm(null)} className={outlineButton}>Cancel</button>
                            {!form.id && (
                                <button type="button" disabled={saving} onClick={(event) => save(event, true)} className={outlineButton}>Save &amp; Add Another</button>
                            )}
                            <button type="submit" disabled={saving} className={primaryButton}>{saving ? 'Saving…' : 'Save'}</button>
                        </div>
                    </form>
                )}
            </Modal>

            <ImportWizard
                isOpen={importOpen}
                onClose={() => setImportOpen(false)}
                title="Import Discom, Circle, Division, Sub Division"
                module="discom-areas"
                onDownloadTemplate={csmService.getDiscomAreaTemplate}
                templateName="Discom_Circle_Division_Template.xlsx"
                onImported={load}
            />
        </div>
    );
};

/**
 * The ticket form's Discom, Circle, Division and Sub Division (client, 2026-12-09): each list holds
 * the active entries under the one chosen before it; changing one clears the ones below.
 * value: { discomId, circleId, divisionId, subDivisionId }; onChange(changes).
 */
const TICKET_FIELDS = [
    { level: 'discom', field: 'discomId' },
    { level: 'circle', field: 'circleId' },
    { level: 'division', field: 'divisionId' },
    { level: 'subDivision', field: 'subDivisionId' },
];

export const TicketDiscomFields = ({ value, onChange, labelClass: labelStyle = labelClass, required = false }) => {
    const [lists, setLists] = useState({});
    const parentOf = (index) => (index === 0 ? 'root' : value[TICKET_FIELDS[index - 1].field] || '');

    useEffect(() => {
        TICKET_FIELDS.forEach(({ level }, index) => {
            const parentId = parentOf(index);
            if (!parentId) return;
            const key = `${level}:${parentId}`;
            if (lists[key]) return;
            setLists((prev) => ({ ...prev, [key]: [] }));
            csmService.getDiscomAreas({ level, active: 'true', ...(parentId === 'root' ? {} : { parentId }) })
                .then((res) => setLists((prev) => ({ ...prev, [key]: Array.isArray(res.data) ? res.data : [] })))
                .catch(() => setLists((prev) => ({ ...prev, [key]: undefined })));
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value.discomId, value.circleId, value.divisionId]);

    const choose = (index, id) => {
        const changes = { [TICKET_FIELDS[index].field]: id || '' };
        TICKET_FIELDS.slice(index + 1).forEach(({ field }) => { changes[field] = ''; });
        onChange(changes);
    };

    return TICKET_FIELDS.map(({ level, field }, index) => {
        const { label } = DISCOM_LEVELS[level];
        const parentId = parentOf(index);
        const above = index > 0 ? DISCOM_LEVELS[TICKET_FIELDS[index - 1].level].label : '';
        const options = (lists[`${level}:${parentId}`] || []).map((entry) => ({ value: entry._id, id: entry._id, label: entry.code ? `${entry.name} (${entry.code})` : entry.name }));
        return (
            <div key={field}>
                <label className={labelStyle}>{label}{required && ' *'}</label>
                <SearchableSelect
                    options={options}
                    value={value[field] || ''}
                    onChange={(id) => choose(index, id)}
                    placeholder={parentId ? `Select ${label}` : `Select ${above} first`}
                    noResultsText={parentId ? `No ${DISCOM_LEVELS[level].plural.toLowerCase()} listed. Add them in CSM Config.` : `Select ${above} first`}
                    wrapText
                />
            </div>
        );
    });
};

export default DiscomAreasMaster;
