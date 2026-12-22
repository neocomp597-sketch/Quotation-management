/**
 * CSM Insights (Customer Service > CSM Insights) is open to named logins only, not to a role or a
 * permission: the client asked for it for Ashok Advani's login alone (2026-12-22). Admins hold every
 * permission, so a permission could not keep it from the other admins.
 *
 * CSM_INSIGHTS_EMAILS on the server (comma separated) replaces the list without a code change. The
 * screen's menu item reads frontend/src/constants/csmInsightsAccess.js: keep the two lists the same.
 */
const DEFAULT_EMAILS = ['ashok.advani@stelmec.com'];

const normalise = (email) => String(email || '').trim().toLowerCase();

const allowedEmails = () => {
    const fromEnv = String(process.env.CSM_INSIGHTS_EMAILS || '').split(',').map(normalise).filter(Boolean);
    return fromEnv.length ? fromEnv : DEFAULT_EMAILS;
};

/** True when `user` (req.user) may open CSM Insights. */
const canSeeCsmInsights = (user) => Boolean(user?.email) && allowedEmails().includes(normalise(user.email));

/** Route guard, after protect: everyone else gets 403, whatever their role or permissions. */
const onlyCsmInsightsUsers = (req, res, next) => {
    if (canSeeCsmInsights(req.user)) return next();
    return res.status(403).json({ message: 'CSM Insights is not available for your login.' });
};

module.exports = { canSeeCsmInsights, onlyCsmInsightsUsers, DEFAULT_EMAILS };
