// MGR access of a user as the screens show it (the rule itself: backend/utils/mgrAccess.js). Everyone
// sees every MGR value until a manager removes some (client, 2026-12-21): `user.mgrRemoved`. Users
// saved before that still have `user.mgrAccess`, the only values they see, until it is saved again.

export const MGR_LEVELS = [
    { type: 'MGR1', field: 'mgr1', label: 'MGR 1' },
    { type: 'MGR2', field: 'mgr2', label: 'MGR 2' },
    { type: 'MGR3', field: 'mgr3', label: 'MGR 3' },
    { type: 'MGR4', field: 'mgr4', label: 'MGR 4' },
    { type: 'MGR5', field: 'mgr5', label: 'MGR 5' }
];

const idsOf = (list) => (list || []).map((entry) => String(entry?._id || entry));

/** Whether the user's access is still saved the earlier way (a list of allowed values). */
export const usesAllowedList = (user) => !user?.mgrRemoved?.length && Boolean(user?.mgrAccess?.length);

/**
 * Ids of the MGR values (`options`: the whole MGR master) the user does not see. An earlier list of
 * allowed values limits only the levels it has values on: there, every value not on it is hidden.
 */
export const removedMgrIds = (user, options) => {
    if (!usesAllowedList(user)) {
        const removed = new Set(idsOf(user?.mgrRemoved));
        return options.map((mgr) => String(mgr._id)).filter((id) => removed.has(id));
    }
    const allowed = new Set(idsOf(user.mgrAccess));
    const limitedLevels = new Set(options.filter((mgr) => allowed.has(String(mgr._id))).map((mgr) => mgr.mgrType));
    return options
        .filter((mgr) => limitedLevels.has(mgr.mgrType) && !allowed.has(String(mgr._id)))
        .map((mgr) => String(mgr._id));
};

/** "MGR 1: all except IT" or "MGR 1: only IND, HR", whichever is shorter; '' when nothing is removed. */
export const describeMgrLevel = (label, allowed, removed) => {
    if (!removed.length) return '';
    if (!allowed.length) return `${label}: none`;
    return allowed.length < removed.length
        ? `${label}: only ${allowed.join(', ')}`
        : `${label}: all except ${removed.join(', ')}`;
};

/** What the user sees once `removedIds` are taken away, e.g. "MGR 1: all except IT · MGR 2: only OTH". */
export const mgrAccessSummary = (removedIds, options) => {
    const removed = new Set(removedIds.map(String));
    return MGR_LEVELS
        .map(({ type, label }) => {
            const values = options.filter((mgr) => mgr.mgrType === type);
            const codes = (isRemoved) => values.filter((mgr) => removed.has(String(mgr._id)) === isRemoved).map((mgr) => mgr.code);
            return describeMgrLevel(label, codes(false), codes(true));
        })
        .filter(Boolean)
        .join(' · ');
};
