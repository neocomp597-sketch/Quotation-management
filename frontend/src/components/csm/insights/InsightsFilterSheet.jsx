import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdClose, MdSearch, MdCheck } from 'react-icons/md';
import { EMPTY_FILTERS, NONE, PRESETS, LIST_FILTERS, periodOf } from './insightsKit';

const Section = ({ title, count, onClear, children }) => (
    <section className="py-4 border-b border-slate-100 dark:border-slate-700/60 last:border-b-0">
        <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-[13px] font-bold text-slate-900 dark:text-slate-100">
                {title}
                {count > 0 && <span className="ml-2 inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-primary-600 text-white text-[11px]">{count}</span>}
            </h3>
            {count > 0 && onClear && (
                <button type="button" onClick={onClear} className="text-xs font-semibold text-primary-700 dark:text-primary-400 hover:underline">Clear</button>
            )}
        </div>
        {children}
    </section>
);

const Chip = ({ selected, onClick, children }) => (
    <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-full text-[13px] font-semibold border transition-colors ${selected
            ? 'bg-primary-600 border-primary-600 text-white'
            : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-200'}`}
    >
        {selected && <MdCheck size={14} aria-hidden="true" />}
        {children}
    </button>
);

/** Chips for a short list of choices. */
const ChipGroup = ({ items, selected, onToggle }) => (
    <div className="flex flex-wrap gap-2">
        {items.map((item) => (
            <Chip key={item.id} selected={selected.includes(item.id)} onClick={() => onToggle(item.id)}>
                {item.color && <span className="w-2 h-2 rounded-full" style={{ background: item.color }} aria-hidden="true" />}
                {item.name}
            </Chip>
        ))}
    </div>
);

const TickRow = ({ checked, onClick, name, note, strong = false }) => (
    <button
        type="button"
        onClick={onClick}
        aria-pressed={checked}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-700/40"
    >
        <span className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${checked ? 'bg-primary-600 border-primary-600 text-white' : 'border-slate-300 dark:border-slate-500'}`}>
            {checked && <MdCheck size={14} aria-hidden="true" />}
        </span>
        <span className={`flex-1 min-w-0 text-[13px] text-slate-800 dark:text-slate-100 truncate ${strong ? 'font-bold' : ''}`}>{name}</span>
        {note && <span className="text-[11px] text-slate-400 shrink-0">{note}</span>}
    </button>
);

/**
 * A searchable list with ticks for a long list of choices (engineers, MGR 1, complaint types). With
 * `allLabel`, its first row stands for all of them: ticked while nothing else is, as no choice filters nothing.
 */
const CheckList = ({ items, selected, onToggle, placeholder, allLabel, onSelectAll }) => {
    const [search, setSearch] = useState('');
    const shown = useMemo(() => {
        const query = search.trim().toLowerCase();
        return query ? items.filter((item) => item.name.toLowerCase().includes(query)) : items;
    }, [items, search]);
    return (
        <div>
            {items.length > 8 && (
                <label className="relative block mb-2">
                    <MdSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} aria-hidden="true" />
                    <input
                        type="search"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={placeholder}
                        className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:bg-slate-900 dark:border-slate-600 dark:text-slate-100"
                    />
                </label>
            )}
            <ul className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-700/60">
                {allLabel && !search.trim() && (
                    <li><TickRow checked={!selected.length} onClick={onSelectAll} name={allLabel} strong /></li>
                )}
                {shown.map((item) => (
                    <li key={item.id}>
                        <TickRow checked={selected.includes(item.id)} onClick={() => onToggle(item.id)} name={item.name} note={item.note} />
                    </li>
                ))}
                {!shown.length && <li className="px-3 py-3 text-xs text-slate-500">Nothing matches “{search}”.</li>}
            </ul>
        </div>
    );
};

const NOT_SET = { id: NONE, name: 'Not set' };

/**
 * The Filters panel: a sheet from the bottom on a phone, a drawer from the right on wider screens.
 * Changes are kept in a draft until "Show results"; the page mounts it only while open, so each
 * opening starts from the filters in use.
 */
const InsightsFilterSheet = ({ onClose, options, value, onApply }) => {
    const [draft, setDraft] = useState(value);

    useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose(); };
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [onClose]);

    const lists = useMemo(() => ({
        statuses: (options?.statuses || []).map((status) => ({ id: status, name: status })),
        priorities: [...(options?.priorities || []), NOT_SET],
        branches: options?.branches || [],
        sources: [...(options?.sources || []).map((source) => ({ id: source, name: source })), NOT_SET],
        complaintTypes: [NOT_SET, ...(options?.complaintTypes || []).map((type) => ({ id: type, name: type }))],
        categories: [...(options?.categories || []), NOT_SET],
        engineers: [
            { id: NONE, name: 'No engineer (unassigned)' },
            ...(options?.engineers || []).map((engineer) => ({ ...engineer, note: engineer.inactive ? 'Inactive' : '' })),
        ],
        mgr1Ids: (options?.mgr1 || []).map((mgr) => ({ id: mgr.id, name: mgr.code && mgr.code !== mgr.name ? `${mgr.name} (${mgr.code})` : mgr.name })),
    }), [options]);

    const toggle = (key) => (id) => setDraft((current) => ({
        ...current,
        [key]: current[key].includes(id) ? current[key].filter((item) => item !== id) : [...current[key], id],
    }));
    const clear = (key) => () => setDraft((current) => ({ ...current, [key]: [] }));
    const setPreset = (preset) => setDraft((current) => {
        if (preset !== 'custom') return { ...current, preset };
        // Custom starts from the period shown, so the dates are filled in.
        const [from, to] = periodOf(current);
        return { ...current, preset, from: current.from || from, to: current.to || to };
    });

    const rangeError = draft.preset === 'custom' && draft.from && draft.to && draft.from > draft.to
        ? 'From date cannot be later than To date.'
        : '';
    const changes = LIST_FILTERS.reduce((sum, key) => sum + draft[key].length, 0) + (draft.sla ? 1 : 0);
    const listSection = (key, title, { many = false, placeholder, allLabel } = {}) => (
        lists[key].length > (key === 'engineers' || key === 'complaintTypes' ? 1 : 0) && (
            <Section title={title} count={draft[key].length} onClear={clear(key)}>
                {many
                    ? <CheckList items={lists[key]} selected={draft[key]} onToggle={toggle(key)} placeholder={placeholder} allLabel={allLabel} onSelectAll={clear(key)} />
                    : <ChipGroup items={lists[key]} selected={draft[key]} onToggle={toggle(key)} />}
            </Section>
        )
    );

    // On document.body: the page sits in the layout's own stacking layer, under the fixed header.
    return createPortal(
        <div className="fixed inset-0 z-[9990]" role="dialog" aria-modal="true" aria-labelledby="insights-filters-title">
            <button type="button" aria-label="Close filters" onClick={onClose} className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" />
            <div className="absolute inset-x-0 bottom-0 max-h-[92dvh] md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[440px] flex flex-col bg-white dark:bg-slate-800 rounded-t-3xl md:rounded-none md:rounded-l-3xl shadow-2xl">
                <div className="md:hidden flex justify-center pt-2.5" aria-hidden="true"><span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" /></div>
                <div className="flex items-center justify-between px-5 pt-3 pb-3 md:pt-5 border-b border-slate-100 dark:border-slate-700/60">
                    <h2 id="insights-filters-title" className="text-lg font-extrabold text-slate-900 dark:text-white">Filters</h2>
                    <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700">
                        <MdClose size={22} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-5">
                    <Section title="Period (date raised)">
                        <div className="flex flex-wrap gap-2">
                            {PRESETS.map((preset) => (
                                <Chip key={preset.id} selected={draft.preset === preset.id} onClick={() => setPreset(preset.id)}>{preset.label}</Chip>
                            ))}
                            <Chip selected={draft.preset === 'custom'} onClick={() => setPreset('custom')}>Custom</Chip>
                        </div>
                        {draft.preset === 'custom' && (
                            <div className="mt-3 grid grid-cols-2 gap-3">
                                {[['from', 'From'], ['to', 'To']].map(([key, label]) => (
                                    <label key={key} className="block">
                                        <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">{label}</span>
                                        <input
                                            type="date"
                                            value={draft[key]}
                                            onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))}
                                            className="w-full h-11 px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:bg-slate-900 dark:border-slate-600 dark:text-slate-100 dark:[color-scheme:dark]"
                                        />
                                    </label>
                                ))}
                                {rangeError && <p className="col-span-2 text-xs font-semibold text-rose-600">{rangeError}</p>}
                            </div>
                        )}
                    </Section>

                    {listSection('statuses', 'Status')}

                    <Section title="SLA" count={draft.sla ? 1 : 0} onClear={() => setDraft((current) => ({ ...current, sla: '' }))}>
                        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
                            {[['', 'Any'], ['met', 'Within SLA'], ['breached', 'Breached']].map(([id, label]) => (
                                <button
                                    key={id || 'any'}
                                    type="button"
                                    onClick={() => setDraft((current) => ({ ...current, sla: id }))}
                                    aria-pressed={draft.sla === id}
                                    className={`h-9 rounded-lg text-[13px] font-semibold transition-colors ${draft.sla === id
                                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                                        : 'text-slate-600 dark:text-slate-300'}`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">Within SLA: closed in time, or open and not yet due. Breached: closed late, or open past the due time.</p>
                    </Section>

                    {listSection('priorities', 'Priority')}
                    {listSection('branches', 'Branch', { many: true, placeholder: 'Search branches', allLabel: 'All branches' })}
                    {listSection('mgr1Ids', 'Product group (MGR 1)', { many: true, placeholder: 'Search MGR 1' })}
                    {listSection('complaintTypes', 'Complaint type', { many: lists.complaintTypes.length > 10, placeholder: 'Search complaint types' })}
                    {listSection('engineers', 'Engineer', { many: true, placeholder: 'Search engineers' })}
                    {listSection('sources', 'Source')}
                    {listSection('categories', 'Category')}
                </div>

                <div className="flex gap-3 px-5 py-4 border-t border-slate-100 dark:border-slate-700/60 pb-[max(1rem,env(safe-area-inset-bottom))]">
                    <button
                        type="button"
                        onClick={() => setDraft({ ...EMPTY_FILTERS })}
                        className="h-12 px-5 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                        Reset all
                    </button>
                    <button
                        type="button"
                        disabled={Boolean(rangeError)}
                        onClick={() => onApply(draft)}
                        className="flex-1 h-12 rounded-xl bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 disabled:opacity-50"
                    >
                        Show results{changes ? ` · ${changes} filter${changes === 1 ? '' : 's'}` : ''}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default InsightsFilterSheet;
