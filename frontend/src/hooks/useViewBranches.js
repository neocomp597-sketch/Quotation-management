import { useEffect, useState } from 'react';
import { authService } from '../services/api';
import { useAuth } from '../context/AuthContext';

/**
 * The branches a list screen shows together (components/BranchChips `multiple`), one or several of
 * the user's branches, starting with the working branch. Kept in this browser tab under
 * `storageKey` until the working branch is changed at the top of the screen.
 * `selected` / `onChange` are for the buttons; `param` is the ?branchIds value, undefined when only
 * the working branch is shown.
 */
const useViewBranches = (storageKey) => {
    const { user, activeBranchId } = useAuth();
    const working = String(activeBranchId || '');
    const key = `${storageKey}:${user?._id || user?.id || ''}`;
    const [selected, setSelected] = useState(() => (working ? [working] : []));

    // What was kept is restored once the user's branches are known, as access may have changed.
    useEffect(() => {
        let cancelled = false;
        authService.getMyBranches()
            .then((res) => {
                if (cancelled) return;
                const allowed = new Set((Array.isArray(res.data?.branches) ? res.data.branches : []).map((branch) => String(branch?._id || branch)));
                let stored = null;
                try { stored = JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { stored = null; }
                if (!stored || stored.workingBranchId !== working || !Array.isArray(stored.ids)) return;
                const kept = stored.ids.map(String).filter((id) => allowed.has(id));
                if (kept.length) setSelected(kept);
            })
            .catch((err) => console.warn('Could not load your branches:', err));
        return () => { cancelled = true; };
        // Once per screen; the page reloads when the working branch changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onChange = (ids) => {
        setSelected(ids);
        try {
            sessionStorage.setItem(key, JSON.stringify({ workingBranchId: working, ids }));
        } catch { /* storage unavailable: not remembered */ }
    };
    const showsOthers = selected.length > 1 || (selected.length === 1 && selected[0] !== working);
    return { selected, onChange, param: showsOthers ? selected.join(',') : undefined };
};

export default useViewBranches;
