import React, { lazy, Suspense, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MdAccessTime, MdDonutLarge } from 'react-icons/md';
import DashboardClock from '../components/DashboardClock';
import { useAuth } from '../context/AuthContext';
import { canSeeCsmInsights } from '../constants/csmInsightsAccess';

// Loaded only for the logins that see it, so everyone else's home page fetches nothing.
const CSMInsights = lazy(() => import('./CSMInsights'));

// In the client's order. CSM Insights is the one shown when the Dashboard opens.
const TABS = [
    { id: 'timer', label: 'Timer', icon: MdAccessTime },
    { id: 'insights', label: 'CSM Insights', icon: MdDonutLarge },
];
const DEFAULT_TAB = 'insights';
// The tab is kept in the URL (?tab=timer) so a reload stays on it. CSM Insights rewrites the URL
// with its own filters and drops "tab", which is fine: no "tab" means CSM Insights.
const TAB_PARAM = 'tab';

const Clock = () => (
    <div className="flex min-h-[60vh] items-center justify-center py-4">
        <DashboardClock />
    </div>
);

/**
 * The home page shows only a clock.
 *
 * It used to show quotation figures and recent quotations, which only suit a company that
 * works that way; everyone else was landing on numbers that meant nothing to them. People
 * now go straight to the module they came for from the menu.
 *
 * Nothing is fetched here, so signing in no longer waits on a reporting query. The one
 * exception: the CSM Insights logins (constants/csmInsightsAccess.js, Ashok Advani's) get two
 * tabs, "Timer" (the clock) and "CSM Insights", and open on CSM Insights (client, 2026-12-23).
 */
const Dashboard = () => {
    const { user } = useAuth();
    const [searchParams, setSearchParams] = useSearchParams();
    const tabRefs = useRef({});

    if (!canSeeCsmInsights(user)) return <Clock />;

    const requested = searchParams.get(TAB_PARAM);
    const tab = TABS.some((item) => item.id === requested) ? requested : DEFAULT_TAB;

    const choose = (id) => {
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            if (id === DEFAULT_TAB) next.delete(TAB_PARAM);
            else next.set(TAB_PARAM, id);
            return next;
        }, { replace: true });
    };

    // Arrow keys, Home and End move between the tabs, as in any tab list.
    const onKeyDown = (event) => {
        const index = TABS.findIndex((item) => item.id === tab);
        const target = {
            ArrowRight: (index + 1) % TABS.length,
            ArrowLeft: (index - 1 + TABS.length) % TABS.length,
            Home: 0,
            End: TABS.length - 1,
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        choose(TABS[target].id);
        tabRefs.current[TABS[target].id]?.focus();
    };

    // In dark mode index.css turns .bg-white into slate-800 and .text-primary-700 into teal-300, so the
    // bar behind the tabs is darker there for the selected tab to stand out.
    return (
        <div className="max-w-[1400px] mx-auto space-y-4">
            <div
                role="tablist"
                aria-label="Dashboard"
                onKeyDown={onKeyDown}
                className="grid grid-cols-2 w-full sm:inline-grid sm:w-auto gap-1 rounded-2xl bg-slate-200/70 p-1 dark:bg-slate-950/60 dark:ring-1 dark:ring-inset dark:ring-slate-700"
            >
                {TABS.map(({ id, label, icon }) => {
                    const Icon = icon;
                    const active = id === tab;
                    return (
                        <button
                            key={id}
                            ref={(node) => { tabRefs.current[id] = node; }}
                            type="button"
                            role="tab"
                            id={`dashboard-tab-${id}`}
                            aria-selected={active}
                            aria-controls={`dashboard-panel-${id}`}
                            tabIndex={active ? 0 : -1}
                            onClick={() => choose(id)}
                            className={`flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${active
                                ? 'bg-white text-primary-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}
                        >
                            <Icon size={18} aria-hidden="true" />
                            {label}
                        </button>
                    );
                })}
            </div>

            <div role="tabpanel" id={`dashboard-panel-${tab}`} aria-labelledby={`dashboard-tab-${tab}`}>
                {tab === 'timer' ? <Clock /> : (
                    <Suspense fallback={<div className="h-64 rounded-2xl bg-slate-200/70 dark:bg-slate-800 animate-pulse" />}>
                        <CSMInsights />
                    </Suspense>
                )}
            </div>
        </div>
    );
};

export default Dashboard;
