import React, { useState, useEffect, useMemo } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import SiteLogo from './SiteLogo';
import MobileNavPanel from './MobileNavPanel';
import useIsMobile from '../hooks/useIsMobile';
import {
    MdDashboard,
    MdSettings,
    MdHelpOutline,
    MdChevronLeft,
    MdChevronRight,
    MdExpandMore,
    MdExpandLess,
    MdNewReleases,
    MdStar,
    MdStarBorder,
} from 'react-icons/md';
import { buildMenuStructure, filterMenuStructure } from './sidebarMenu';
import { toast } from 'react-toastify';
import { useAuth } from '../context/AuthContext';
import { companySettingsService, stockAuditService, userService } from '../services/api';
import { resolveImageUrl } from '../utils/helpers';

// Whether the signed-in user has been added to any stock audit batch, kept across remounts.
let auditBatchesCache = { userKey: null, has: false };

// Favourites: the submenu items the user starred (their paths, in the order added), saved on the
// user (users/favourite-menus, the same limit) and in this browser, so they show at once.
const MAX_FAVOURITES = 30;
const favouritesCacheKey = (userKey) => (userKey ? `sidebarFavourites:${userKey}` : null);
const readCachedFavourites = (userKey) => {
    const key = favouritesCacheKey(userKey);
    if (!key) return [];
    try {
        const paths = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(paths) ? paths.filter((path) => typeof path === 'string') : [];
    } catch {
        return [];
    }
};
const cacheFavourites = (userKey, paths) => {
    const key = favouritesCacheKey(userKey);
    if (!key) return;
    try {
        localStorage.setItem(key, JSON.stringify(paths));
    } catch {
        // Storage unavailable (private window): the server copy still holds them.
    }
};

const Sidebar = ({ isOpen, toggleSidebar }) => {
    const location = useLocation();
    const { user, isAdmin, isSuperAdmin, hasAccess } = useAuth();

    const [expanded, setExpanded] = useState({});
    const [brandSettings, setBrandSettings] = useState(null);
    // On a phone the menu opens as a panel of tiles (MobileNavPanel) instead of this list.
    const isMobile = useIsMobile();

    // People added to a stock audit batch see SAP Stock Audit without the permission to create batches.
    const userKey = user?._id || user?.id || user?.email || null;
    const canCreateAudits = hasAccess('inventory_sap_audit');
    const [auditBatches, setAuditBatches] = useState(auditBatchesCache);
    const hasAuditBatches = auditBatches.userKey === userKey && auditBatches.has;
    useEffect(() => {
        if (!userKey || canCreateAudits) return undefined;
        let cancelled = false;
        stockAuditService.getAssignedCount()
            .then(res => {
                auditBatchesCache = { userKey, has: (res.data?.count || 0) > 0 };
                if (!cancelled) setAuditBatches(auditBatchesCache);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [userKey, canCreateAudits]);

    useEffect(() => {
        const fetchBranding = async () => {
            try {
                const res = await companySettingsService.get();
                if (res.data) setBrandSettings(res.data);
            } catch { /* ignore */ }
        };
        fetchBranding();

        window.addEventListener('brandingUpdated', fetchBranding);
        return () => window.removeEventListener('brandingUpdated', fetchBranding);
    }, []);

    const [favourites, setFavourites] = useState(() => readCachedFavourites(userKey));
    useEffect(() => {
        if (!userKey) return undefined;
        let cancelled = false;
        userService.getFavouriteMenus()
            .then((res) => {
                const paths = Array.isArray(res.data?.paths) ? res.data.paths : [];
                cacheFavourites(userKey, paths);
                if (!cancelled) setFavourites(paths);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [userKey]);

    const toggleFavourite = (path, name) => {
        const previous = favourites;
        const starred = previous.includes(path);
        if (!starred && previous.length >= MAX_FAVOURITES) {
            toast.info(`You can keep up to ${MAX_FAVOURITES} favourites. Remove one first.`);
            return;
        }
        const next = starred ? previous.filter((item) => item !== path) : [...previous, path];
        setFavourites(next);
        cacheFavourites(userKey, next);
        userService.updateFavouriteMenus(next).catch(() => {
            setFavourites(previous);
            cacheFavourites(userKey, previous);
            toast.error(`Could not ${starred ? 'remove' : 'add'} ${name} ${starred ? 'from' : 'to'} Favourites. Try again.`);
        });
    };

    const toggleMenu = (key) => {
        setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    const isPathActive = (childPath) => {
        try {
            const childUrl = new URL(childPath, window.location.origin);
            if (location.pathname !== childUrl.pathname) return false;
            if (childUrl.search) {
                return location.search === childUrl.search;
            }
            return !location.search;
        } catch {
            return false;
        }
    };

    const isChildActive = (children) => {
        return children.some((child) => {
            try {
                const childUrl = new URL(child.path, window.location.origin);
                if (location.pathname === childUrl.pathname) {
                    if (childUrl.search) {
                        return location.search === childUrl.search;
                    }
                    return !location.search;
                }
                if (childUrl.pathname !== '/dashboard' && location.pathname.startsWith(childUrl.pathname + '/')) {
                    return true;
                }
                return false;
            } catch {
                return false;
            }
        });
    };

    const menuStructure = useMemo(() => buildMenuStructure({ isAdmin, isSuperAdmin }), [isAdmin, isSuperAdmin]);

    const filteredMenuStructure = useMemo(
        () => filterMenuStructure(menuStructure, { user, isAdmin, isSuperAdmin, hasAccess, hasAuditBatches }),
        [user, menuStructure, isSuperAdmin, isAdmin, hasAccess, hasAuditBatches]
    );

    // The Favourites group at the top: the starred items the user can still open, in the order
    // they were starred. A name used in several groups (Dashboard, Reports) shows its group too.
    const favouriteGroup = useMemo(() => {
        const groups = filteredMenuStructure.filter((item) => item.type === 'group');
        if (!groups.length) return null;
        const byPath = new Map();
        const nameCounts = new Map();
        groups.forEach((group) => group.children.forEach((child) => {
            if (!byPath.has(child.path)) byPath.set(child.path, { ...child, groupName: group.name });
            nameCounts.set(child.name, (nameCounts.get(child.name) || 0) + 1);
        }));
        return {
            type: 'group',
            key: 'favourites',
            name: 'Favourites',
            icon: <MdStar size={22} className="text-amber-500" />,
            isFavourites: true,
            children: favourites
                .map((path) => byPath.get(path))
                .filter(Boolean)
                .map((child) => ({ ...child, groupHint: nameCounts.get(child.name) > 1 ? child.groupName : '' })),
        };
    }, [filteredMenuStructure, favourites]);

    // The phone panel's sections: the top-level links, every group, then Updates, Settings and Help.
    const mobileSections = useMemo(() => {
        const links = filteredMenuStructure.filter((item) => item.type === 'link');
        const account = [
            ...(isSuperAdmin ? [{ key: 'system_updates', name: 'Updates', icon: <MdNewReleases />, path: '/system-updates' }] : []),
            ...(hasAccess('settings_profile') ? [{ key: 'settings_profile', name: 'Settings', icon: <MdSettings />, path: '/settings' }] : []),
            { key: 'help', name: 'Help', icon: <MdHelpOutline />, path: '/help' },
        ];
        return [
            ...(links.length ? [{ key: 'main', name: 'Main', icon: <MdDashboard />, items: links }] : []),
            ...filteredMenuStructure
                .filter((item) => item.type === 'group')
                .map((group) => ({ key: group.key, name: group.name, icon: group.icon, items: group.children, starrable: true })),
            ...(account.length ? [{ key: 'account', name: 'Account', icon: <MdSettings />, items: account }] : []),
        ];
    }, [filteredMenuStructure, isSuperAdmin, hasAccess]);

    const getAutoExpanded = (key, children) => {
        if (expanded[key] !== undefined) return expanded[key];
        // Favourites start open; every other group opens when one of its pages is shown.
        if (key === 'favourites') return true;
        return isChildActive(children);
    };

    const handleNavClick = () => {
        if (window.innerWidth < 768) {
            toggleSidebar();
        }
    };

    return (
        <>
            <div
                className={`fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-40 transition-opacity duration-300 md:hidden ${isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                onClick={toggleSidebar}
            />

            <div
                className={`fixed top-0 left-0 h-full bg-white dark:bg-slate-900 transition-all duration-300 z-50 shadow-2xl border-r border-slate-100 dark:border-slate-800 transform flex flex-col no-print ${isMobile
                    ? `mobile-nav-drawer ${isOpen ? 'translate-x-0' : '-translate-x-full'}`
                    : isOpen ? 'translate-x-0 w-64' : '-translate-x-full md:translate-x-0 md:w-20 w-64'}`}
            >
                {isMobile ? (
                    <MobileNavPanel
                        sections={mobileSections}
                        favouriteItems={favouriteGroup ? favouriteGroup.children : null}
                        favourites={favourites}
                        onToggleFavourite={toggleFavourite}
                        isPathActive={isPathActive}
                        onNavigate={handleNavClick}
                        onClose={toggleSidebar}
                        appTitle={brandSettings?.whitelabelAppTitle || 'ARCRM'}
                    />
                ) : (
                    <>
                    <div className={`border-b border-slate-50 dark:border-slate-800 shrink-0 ${isOpen ? (brandSettings?.showDualBranding !== false && brandSettings?.logoUrl ? 'p-4' : 'h-24 px-4 flex items-center') : 'py-4 px-2 flex flex-col items-center justify-center'}`}>
                        {!isOpen ? (
                            <div className="flex flex-col items-center justify-center gap-2">
                                <button
                                    onClick={toggleSidebar}
                                    title="Open / Expand Sidebar"
                                    className="w-10 h-10 rounded-2xl flex items-center justify-center bg-white dark:bg-slate-800 p-1.5 shadow-md hover:scale-105 transition-all group cursor-pointer border border-slate-200/60 dark:border-slate-700/60"
                                >
                                    <SiteLogo className="w-full h-full group-hover:hidden" />
                                    <MdChevronRight size={22} className="text-primary-600 dark:text-primary-400 hidden group-hover:block transition-transform" />
                                </button>
                                <button
                                    onClick={toggleSidebar}
                                    title="Open / Expand Sidebar"
                                    className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 text-slate-400 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all border border-slate-200/60 dark:border-slate-700/60 shadow-xs cursor-pointer"
                                >
                                    <MdChevronRight size={20} />
                                </button>
                            </div>
                        ) : (
                            <div className="w-full transition-all duration-300">
                                {/* Top row: ARCRM logo + App title + collapse button */}
                                <div className="flex items-center justify-between gap-2">
                                    <NavLink
                                        to="/dashboard"
                                        onClick={handleNavClick}
                                        title="Go to the dashboard"
                                        className="flex items-center gap-2.5 min-w-0 rounded-2xl hover:opacity-80 transition-opacity cursor-pointer"
                                    >
                                        <div className="w-10 h-10 rounded-2xl flex items-center justify-center bg-white dark:bg-slate-800 p-1.5 shadow-md border border-slate-200/60 dark:border-slate-700/60 shrink-0">
                                            <SiteLogo className="w-full h-full" />
                                        </div>
                                        <div className="min-w-0 text-slate-900 dark:text-slate-100 font-outfit uppercase">
                                            <p className="text-lg font-black tracking-tight leading-none truncate">{brandSettings?.whitelabelAppTitle || 'ARCRM'}</p>
                                            <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 mt-0.5 truncate tracking-wide">Always Ready CRM</p>
                                        </div>
                                    </NavLink>
                                    <button
                                        onClick={toggleSidebar}
                                        className="p-1.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-400 dark:text-slate-400 hover:text-primary-600 dark:hover:text-primary-400 transition-all shrink-0 cursor-pointer"
                                        title="Collapse Sidebar"
                                    >
                                        <MdChevronLeft size={22} />
                                    </button>
                                </div>
                                {/* Bottom row: Client company logo & tagline */}
                                {brandSettings?.showDualBranding !== false && brandSettings?.logoUrl && (
                                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col items-center justify-center">
                                        <div className="w-full bg-white dark:bg-slate-800 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col items-center justify-center gap-2 overflow-visible">
                                            <img
                                                src={resolveImageUrl(brandSettings.logoUrl)}
                                                alt={brandSettings.companyName || 'Company Logo'}
                                                className="h-14 md:h-16 max-w-full object-contain mx-auto transition-all"
                                            />
                                            {brandSettings?.tagline && (
                                                <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tracking-wider uppercase leading-tight text-center break-words px-1">
                                                    {brandSettings.tagline}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    <nav className="flex-1 overflow-y-auto overflow-x-hidden py-4 px-3 space-y-1 custom-scrollbar">
                        {[...(favouriteGroup ? [favouriteGroup] : []), ...filteredMenuStructure].map((item) => {
                            if (item.type === 'link') {
                                return (
                                    <NavLink
                                        key={item.path}
                                        to={item.path}
                                        onClick={handleNavClick}
                                        className={() => {
                                            const active = isPathActive(item.path);
                                            return `flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-200 group relative ${active
                                                ? 'bg-primary-600 text-white shadow-xl shadow-primary-600/25 ring-1 ring-white/10'
                                                : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600 font-semibold'
                                                }`;
                                        }}
                                    >
                                        <div className="transition-transform duration-300 group-hover:scale-110 shrink-0">
                                            {item.icon}
                                        </div>
                                        <span className={`font-bold transition-all duration-300 whitespace-nowrap ${!isOpen ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
                                            {item.name}
                                        </span>
                                        {!isOpen && (
                                            <div className="absolute left-full ml-6 px-3 py-2 bg-slate-900 text-white text-xs font-bold rounded-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-all duration-200 translate-x-3 group-hover:translate-x-0 whitespace-nowrap hidden md:block z-50 shadow-xl">
                                                {item.name}
                                            </div>
                                        )}
                                    </NavLink>
                                );
                            }

                            const isExpanded = getAutoExpanded(item.key, item.children);
                            // A starred page also lights up its own group; Favourites stays plain.
                            const hasActiveChild = !item.isFavourites && isChildActive(item.children);

                            return (
                                <div key={item.key}>
                                    <button
                                        onClick={() => {
                                            if (isOpen) {
                                                toggleMenu(item.key);
                                            }
                                        }}
                                        className={`w-full flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-200 group relative ${hasActiveChild
                                            ? 'text-primary-600 bg-primary-50'
                                            : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600'
                                            }`}
                                    >
                                        <div className="transition-transform duration-300 group-hover:scale-110 shrink-0">
                                            {item.icon}
                                        </div>
                                        <span className={`font-bold transition-all duration-300 whitespace-nowrap flex-1 text-left ${!isOpen ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
                                            {item.name}
                                        </span>
                                        {isOpen && (
                                            <span className="text-slate-400 shrink-0">
                                                {isExpanded ? <MdExpandLess size={18} /> : <MdExpandMore size={18} />}
                                            </span>
                                        )}
                                        {!isOpen && (
                                            <div className="absolute left-full ml-6 px-3 py-2 bg-slate-900 text-white text-xs font-bold rounded-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-all duration-200 translate-x-3 group-hover:translate-x-0 whitespace-nowrap hidden md:block z-50 shadow-xl">
                                                {item.name}
                                            </div>
                                        )}
                                    </button>

                                    {isOpen && isExpanded && (
                                        <div className="ml-4 mt-1 space-y-0.5 border-l-2 border-slate-100 pl-3">
                                            {item.isFavourites && item.children.length === 0 && (
                                                <p className="px-3 py-2 text-xs font-semibold leading-snug text-slate-400">
                                                    Click the <MdStarBorder size={14} className="inline -mt-0.5" /> next to any menu item to pin it here.
                                                </p>
                                            )}
                                            {item.children.map((child) => {
                                                const active = isPathActive(child.path);
                                                const starred = favourites.includes(child.path);
                                                // Starred rows of the other groups always show their star; in Favourites it
                                                // appears on hover like an unstarred one, so names keep the full width.
                                                const starAlwaysShown = starred && !item.isFavourites;
                                                return (
                                                    <div key={child.path} className="relative group/fav">
                                                        <NavLink
                                                            to={child.path}
                                                            onClick={handleNavClick}
                                                            title={child.groupHint ? `${child.name} (${child.groupHint})` : undefined}
                                                            className={`flex items-center gap-3 pl-3 py-2.5 rounded-xl transition-all duration-200 group ${starAlwaysShown ? 'pr-8' : 'pr-8 md:pr-3'} ${active
                                                                ? 'bg-primary-600 text-white shadow-lg shadow-primary-600/20'
                                                                : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600'
                                                                }`}
                                                        >
                                                            <div className="shrink-0">{child.icon}</div>
                                                            <span className="min-w-0 truncate text-sm font-semibold whitespace-nowrap">
                                                                {child.name}
                                                                {child.groupHint && (
                                                                    <span className={`block truncate text-[10px] font-bold uppercase tracking-wider ${active ? 'text-white/70' : 'text-slate-400'}`}>{child.groupHint}</span>
                                                                )}
                                                            </span>
                                                        </NavLink>
                                                        {/* Shown on hover on a computer (over the end of the row, so long names keep their
                                                            room) and always, faint, on a phone; a starred row elsewhere shows it always. */}
                                                        <button
                                                            type="button"
                                                            onClick={() => toggleFavourite(child.path, child.name)}
                                                            aria-pressed={starred}
                                                            aria-label={starred ? `Remove ${child.name} from Favourites` : `Add ${child.name} to Favourites`}
                                                            title={starred ? 'Remove from Favourites' : 'Add to Favourites'}
                                                            className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg p-0.5 transition-opacity focus:opacity-100 ${starAlwaysShown
                                                                ? 'opacity-100'
                                                                : starred
                                                                    ? 'opacity-100 md:opacity-0 md:group-hover/fav:opacity-100'
                                                                    : 'opacity-50 md:opacity-0 md:group-hover/fav:opacity-100'
                                                                } ${active
                                                                ? 'text-white hover:bg-white/15'
                                                                : starred
                                                                    ? 'bg-slate-50 text-amber-500 hover:bg-amber-50'
                                                                    : 'bg-slate-50 text-slate-400 hover:bg-slate-100 hover:text-amber-500'
                                                                }`}
                                                        >
                                                            {starred ? <MdStar size={16} /> : <MdStarBorder size={16} />}
                                                        </button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </nav>

                    <div className="p-3 border-t border-slate-50 shrink-0 bg-white space-y-1">
                        {isSuperAdmin && (
                            <NavLink
                                to="/system-updates"
                                onClick={handleNavClick}
                                className={({ isActive }) =>
                                    `flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-200 ${isActive
                                        ? 'bg-primary-600 text-white shadow-xl shadow-primary-600/25 ring-1 ring-white/10'
                                        : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600 font-semibold'
                                    }`
                                }
                            >
                                <MdNewReleases size={22} className="shrink-0" />
                                <span className={`font-bold transition-all duration-300 whitespace-nowrap ${!isOpen ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
                                    Updates
                                </span>
                            </NavLink>
                        )}

                        {hasAccess('settings_profile') && (
                            <NavLink
                                to="/settings"
                                onClick={handleNavClick}
                                className={({ isActive }) =>
                                    `flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-200 ${isActive
                                        ? 'bg-slate-900 text-white shadow-xl shadow-slate-900/20'
                                        : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600 font-semibold'
                                    }`
                                }
                            >
                                <MdSettings size={22} className="shrink-0" />
                                <span className={`font-bold transition-all duration-300 whitespace-nowrap ${!isOpen ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
                                    Settings
                                </span>
                            </NavLink>
                        )}

                        <NavLink
                            to="/help"
                            onClick={handleNavClick}
                            className={({ isActive }) =>
                                `flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-200 ${isActive
                                    ? 'bg-slate-900 text-white shadow-xl shadow-slate-900/20'
                                    : 'text-slate-500 hover:bg-slate-50 hover:text-primary-600 font-semibold'
                                }`
                            }
                        >
                            <MdHelpOutline size={22} className="shrink-0" />
                            <span className={`font-bold transition-all duration-300 whitespace-nowrap ${!isOpen ? 'md:opacity-0 md:w-0' : 'opacity-100'}`}>
                                Help
                            </span>
                        </NavLink>
                    </div>
                    </>
                )}
            </div>
        </>
    );
};

export default Sidebar;
