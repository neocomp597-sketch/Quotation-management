/**
 * CSM Insights is shown to named logins only (client, 2026-12-22: Ashok Advani's login alone), not
 * by role or permission: admins hold every permission. The server checks the same list in
 * backend/config/csmInsightsAccess.js (where CSM_INSIGHTS_EMAILS can replace it): keep them the same.
 */
export const CSM_INSIGHTS_EMAILS = ['ashok.advani@stelmec.com'];

export const canSeeCsmInsights = (user) => (
    Boolean(user?.email) && CSM_INSIGHTS_EMAILS.includes(String(user.email).trim().toLowerCase())
);
