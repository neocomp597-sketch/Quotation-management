import React, { useEffect, useRef, useState } from 'react';
import { MdExpandMore } from 'react-icons/md';

const LIST_WIDTH = 256;
const SCREEN_MARGIN = 16;

/**
 * A filter dropdown in which several values can be ticked (client, 2026-12-16: Tickets Register
 * status). `selected` is an array of values; none ticked means all, shown as `allLabel`.
 */
const CheckboxDropdown = ({ options, selected, onChange, allLabel, label, className = '' }) => {
    const [open, setOpen] = useState(false);
    // Where the list sits: under the button, ending at its right edge, moved in to stay on screen
    // (on a phone the filter can sit anywhere across the screen).
    const [listBox, setListBox] = useState({ left: 0, width: LIST_WIDTH });
    const boxRef = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const closeOutside = (event) => {
            if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false);
        };
        const closeOnEscape = (event) => { if (event.key === 'Escape') setOpen(false); };
        document.addEventListener('mousedown', closeOutside);
        document.addEventListener('keydown', closeOnEscape);
        return () => {
            document.removeEventListener('mousedown', closeOutside);
            document.removeEventListener('keydown', closeOnEscape);
        };
    }, [open]);

    const picked = options.filter((option) => selected.includes(option.value));
    const summary = !picked.length ? allLabel
        : picked.length === 1 ? picked[0].label
            : `${picked.length} selected`;
    const toggle = (value) => onChange(selected.includes(value)
        ? selected.filter((item) => item !== value)
        : options.map((option) => option.value).filter((item) => item === value || selected.includes(item)));

    return (
        <div ref={boxRef} className={`relative ${className}`}>
            <button
                type="button"
                onClick={() => {
                    if (!open && boxRef.current) {
                        const button = boxRef.current.getBoundingClientRect();
                        const width = Math.min(LIST_WIDTH, window.innerWidth - 2 * SCREEN_MARGIN);
                        const left = Math.min(Math.max(button.right - width, SCREEN_MARGIN), window.innerWidth - width - SCREEN_MARGIN);
                        setListBox({ left: left - button.left, width });
                    }
                    setOpen((value) => !value);
                }}
                aria-expanded={open}
                aria-haspopup="listbox"
                aria-label={`${label}: ${picked.length ? picked.map((option) => option.label).join(', ') : allLabel}`}
                title={picked.length > 1 ? picked.map((option) => option.label).join(', ') : undefined}
                className="flex items-center gap-1 bg-transparent border-none outline-none text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap"
            >
                {summary}
                <MdExpandMore size={16} className={`text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
            {open && (
                <div
                    role="listbox"
                    aria-multiselectable="true"
                    aria-label={label}
                    style={{ left: listBox.left, width: listBox.width }}
                    className="absolute top-full mt-2 z-40 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl"
                >
                    <button
                        type="button"
                        onClick={() => onChange([])}
                        className={`w-full text-left px-3 py-2 rounded-xl text-xs font-bold transition-colors ${picked.length ? 'text-slate-600 hover:bg-slate-50' : 'bg-primary-50 text-primary-700'}`}
                    >
                        {allLabel}
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    {options.map((option) => (
                        <label
                            key={option.value}
                            className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-bold text-slate-700 cursor-pointer hover:bg-slate-50"
                        >
                            <input
                                type="checkbox"
                                checked={selected.includes(option.value)}
                                onChange={() => toggle(option.value)}
                                className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                            />
                            {option.label}
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
};

export default CheckboxDropdown;
