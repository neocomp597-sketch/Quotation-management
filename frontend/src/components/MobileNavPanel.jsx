import React, { cloneElement, isValidElement, useMemo, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { MdClose, MdExpandMore, MdSearch, MdStar, MdStarBorder } from 'react-icons/md';
import SiteLogo from './SiteLogo';

/**
 * The menu on a phone (below 768px; components/Sidebar.jsx keeps the list on larger screens):
 * search, a row of section chips that jump to a section, and each section as a grid of icon tiles.
 * Favourites come first and the ☆ on a tile pins it, the same Favourites as on a computer. A
 * section closes and opens by tapping its title: Favourites, Main and the section of the page
 * shown start open, and what the user opens or closes is remembered on the phone. The mobile-nav-*
 * classes in index.css lay it out; colours come from utility classes, so the dark theme covers it.
 *
 * sections: [{ key, name, icon, items: [{ key, name, path, icon, groupHint? }], starrable? }]
 */
const sizedIcon = (icon, size) => (isValidElement(icon) ? cloneElement(icon, { size }) : icon);
const matches = (text, query) => String(text || '').toLowerCase().includes(query);

// Sections the user opened (true) or closed (false), kept in this browser only.
const SECTIONS_KEY = 'mobileNavSections';
const ALWAYS_OPEN_FIRST = ['favourites', 'main'];
const readSectionChoices = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY) || '{}');
        return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch {
        return {};
    }
};
const saveSectionChoices = (choices) => {
    try {
        localStorage.setItem(SECTIONS_KEY, JSON.stringify(choices));
    } catch {
        // Storage unavailable (private window): the choices last until the page is reloaded.
    }
};

const Tile = ({ item, active, starrable, starred, onToggleFavourite, onOpen }) => (
    <div className="mobile-nav-tile-wrap">
        <NavLink to={item.path} onClick={onOpen} className="mobile-nav-tile" aria-current={active ? 'page' : undefined}>
            <span className={`mobile-nav-tile-icon ${active
                ? 'bg-primary-600 border-primary-600 text-white shadow-lg shadow-primary-600/25'
                : 'bg-white border-slate-200 shadow-sm'
                }`}
            >
                {/* Coloured on a wrapper: the light theme forces dark text on white surfaces (index.css). */}
                <span className={`flex ${active ? 'text-white' : 'text-primary-600'}`}>{sizedIcon(item.icon, 26)}</span>
            </span>
            <span className={`mobile-nav-tile-label ${active ? 'text-primary-600' : 'text-slate-700'}`}>{item.name}</span>
            {item.groupHint && <span className="mobile-nav-tile-hint text-slate-400">{item.groupHint}</span>}
        </NavLink>
        {starrable && (
            <button
                type="button"
                onClick={() => onToggleFavourite(item.path, item.name)}
                aria-pressed={starred}
                aria-label={starred ? `Remove ${item.name} from Favourites` : `Add ${item.name} to Favourites`}
                className={`mobile-nav-star ${active ? 'text-white' : starred ? 'text-amber-500' : 'text-slate-300'}`}
            >
                {starred ? <MdStar size={16} /> : <MdStarBorder size={16} />}
            </button>
        )}
    </div>
);

const MobileNavPanel = ({ sections, favouriteItems, favourites, onToggleFavourite, isPathActive, onNavigate, onClose, appTitle }) => {
    const [search, setSearch] = useState('');
    const [sectionChoices, setSectionChoices] = useState(readSectionChoices);
    const scrollRef = useRef(null);
    const query = search.trim().toLowerCase();

    // Open unless the user closed it: by default Favourites, Main and the section of the page shown.
    // While searching every section with a match is open.
    const isSectionOpen = (section) => {
        if (query) return true;
        if (typeof sectionChoices[section.key] === 'boolean') return sectionChoices[section.key];
        return ALWAYS_OPEN_FIRST.includes(section.key) || section.items.some((item) => isPathActive(item.path));
    };
    const setSectionOpen = (key, open) => {
        setSectionChoices((previous) => {
            const next = { ...previous, [key]: open };
            saveSectionChoices(next);
            return next;
        });
    };

    // While searching: the screens whose name (or section) matches, section by section.
    const shown = useMemo(() => {
        const all = [
            ...(favouriteItems ? [{ key: 'favourites', name: 'Favourites', icon: <MdStar className="text-amber-500" />, items: favouriteItems, starrable: true }] : []),
            ...sections,
        ];
        if (!query) return all;
        return sections
            .map((section) => ({ ...section, items: matches(section.name, query) ? section.items : section.items.filter((item) => matches(item.name, query)) }))
            .filter((section) => section.items.length > 0);
    }, [sections, favouriteItems, query]);
    const resultCount = query ? shown.reduce((count, section) => count + section.items.length, 0) : 0;

    // A chip opens its section and scrolls it to the top, once the opened section is laid out.
    const jumpTo = (key) => {
        setSectionOpen(key, true);
        requestAnimationFrame(() => {
            // The scroll area is positioned (index.css), so a section's offsetTop is its place in it.
            const target = document.getElementById(`mobile-nav-${key}`);
            if (target && scrollRef.current) scrollRef.current.scrollTo({ top: target.offsetTop, behavior: 'smooth' });
        });
    };
    const open = () => {
        setSearch('');
        onNavigate();
    };

    return (
        <div className="mobile-nav">
            <div className="mobile-nav-top border-b border-slate-100">
                <div className="mobile-nav-titlebar">
                    <span className="mobile-nav-logo bg-white border-slate-200">
                        <SiteLogo className="w-full h-full" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <p className="mobile-nav-title text-slate-900">Menu</p>
                        <p className="mobile-nav-subtitle text-slate-500">{appTitle} · search or tap a module</p>
                    </div>
                    <button type="button" onClick={onClose} aria-label="Close menu" className="mobile-nav-close bg-white border-slate-200 text-slate-500">
                        <MdClose size={22} />
                    </button>
                </div>

                <label className="mobile-nav-search">
                    <MdSearch size={20} className="mobile-nav-search-icon text-slate-400" />
                    <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search menu"
                        aria-label="Search menu"
                        className="bg-slate-50 border border-slate-200 text-slate-800 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20"
                    />
                    {search && (
                        <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="mobile-nav-search-clear text-slate-400">
                            <MdClose size={18} />
                        </button>
                    )}
                </label>

                {!query && (
                    <div className="mobile-nav-chips">
                        {shown.map((section) => (
                            <button
                                key={section.key}
                                type="button"
                                onClick={() => jumpTo(section.key)}
                                className="mobile-nav-chip bg-white border-slate-200 text-slate-600"
                            >
                                {section.name}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <div ref={scrollRef} className="mobile-nav-scroll custom-scrollbar">
                {query && (
                    <p className="mobile-nav-results text-slate-500">
                        {resultCount ? `${resultCount} ${resultCount === 1 ? 'screen' : 'screens'} found` : `No screen matches "${search.trim()}".`}
                    </p>
                )}
                {shown.map((section) => {
                    const sectionOpen = isSectionOpen(section);
                    const itemsId = `mobile-nav-${section.key}-items`;
                    return (
                        <section key={section.key} id={`mobile-nav-${section.key}`} className="mobile-nav-section">
                            <h3>
                                <button
                                    type="button"
                                    onClick={() => { if (!query) setSectionOpen(section.key, !sectionOpen); }}
                                    aria-expanded={sectionOpen}
                                    aria-controls={itemsId}
                                    className={`mobile-nav-section-head text-slate-400${sectionOpen ? ' is-open' : ''}`}
                                >
                                    {sizedIcon(section.icon, 15)}
                                    <span className="mobile-nav-section-name">{section.name}</span>
                                    <span className="mobile-nav-count bg-slate-100 text-slate-500">{section.items.length}</span>
                                    {!query && <MdExpandMore size={20} className="mobile-nav-chevron text-slate-400" aria-hidden="true" />}
                                </button>
                            </h3>
                            {sectionOpen && (
                                <div id={itemsId}>
                                    {section.items.length === 0 ? (
                                        <p className="mobile-nav-empty bg-slate-50 border-slate-200 text-slate-500">
                                            Tap the <MdStarBorder size={14} className="inline -mt-0.5" /> on any tile to pin it here.
                                        </p>
                                    ) : (
                                        <div className="mobile-nav-grid">
                                            {section.items.map((item) => (
                                                <Tile
                                                    key={item.path}
                                                    item={item}
                                                    active={isPathActive(item.path)}
                                                    starrable={Boolean(section.starrable)}
                                                    starred={favourites.includes(item.path)}
                                                    onToggleFavourite={onToggleFavourite}
                                                    onOpen={open}
                                                />
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};

export default MobileNavPanel;
