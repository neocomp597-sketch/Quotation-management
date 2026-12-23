import React, { lazy, Suspense } from 'react';
import DashboardClock from '../components/DashboardClock';
import { useAuth } from '../context/AuthContext';
import { canSeeCsmInsights } from '../constants/csmInsightsAccess';

// Loaded only for the logins that see it, so everyone else's home page fetches nothing.
const CSMInsights = lazy(() => import('./CSMInsights'));

/**
 * The home page shows only a clock.
 *
 * It used to show quotation figures and recent quotations, which only suit a company that
 * works that way; everyone else was landing on numbers that meant nothing to them. People
 * now go straight to the module they came for from the menu.
 *
 * Nothing is fetched here, so signing in no longer waits on a reporting query. The one
 * exception: the CSM Insights logins (constants/csmInsightsAccess.js, Ashok Advani's) get the
 * CSM Insights charts under the clock (client, 2026-12-23).
 */
const Dashboard = () => {
    const { user } = useAuth();

    if (!canSeeCsmInsights(user)) {
        return (
            <div className="flex min-h-[60vh] items-center justify-center py-4">
                <DashboardClock />
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex justify-center pt-2">
                <DashboardClock />
            </div>
            <Suspense fallback={<div className="h-64 rounded-2xl bg-slate-200/70 dark:bg-slate-800 animate-pulse" />}>
                <CSMInsights />
            </Suspense>
        </div>
    );
};

export default Dashboard;
