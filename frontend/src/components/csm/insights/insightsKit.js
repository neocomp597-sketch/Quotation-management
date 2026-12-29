// Shared pieces of CSM Insights: colours, number and date formats, the period presets and the
// filters kept in the page URL.

/**
 * Chart colours. The status groups, trend and bars use the validated categorical slots (blue,
 * orange, aqua) and a neutral grey; light and dark are separate steps, each checked for colour-blind
 * separation on its own card surface (white / #1e293b). SLA uses the fixed status colours, always
 * with an icon and a label.
 */
export const chartColors = (dark) => ({
    notStarted: dark ? '#338ced' : '#257de0',
    inProgress: dark ? '#e76624' : '#f47230',
    closed: dark ? '#00a888' : '#00b894',
    cancelled: dark ? '#cbd5e1' : '#5f6b7a',
    bar: dark ? '#338ced' : '#257de0',
    sla: { met: '#0aac23', onTrack: '#8b95a3', breached: '#f18a59', overdue: '#dc3c3d' },
    surface: dark ? '#1e293b' : '#ffffff',
    grid: dark ? '#334155' : '#e7e7e7',
    axis: dark ? '#94a3b8' : '#666666',
    ink: dark ? '#f1f5f9' : '#191919',
});

export const STATUS_GROUP_STATUSES = {
    notStarted: ['Open', 'Assigned'],
    inProgress: ['In Progress', 'Pending Customer', 'Escalated'],
    closed: ['Resolved', 'Closed'],
    cancelled: ['Cancelled'],
};
export const OPEN_STATUSES = [...STATUS_GROUP_STATUSES.notStarted, ...STATUS_GROUP_STATUSES.inProgress];

// ─── Numbers ────────────────────────────────────────────────────────────────
export const fmtCount = (value) => (value === null || value === undefined ? '—' : Number(value).toLocaleString('en-IN'));
export const fmtPct = (value) => (value === null || value === undefined ? '—' : `${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`);
export const fmtHours = (hours) => {
    if (hours === null || hours === undefined) return '—';
    if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
    if (hours < 48) return `${hours.toFixed(1)} h`;
    return `${(hours / 24).toFixed(1)} days`;
};
export const share = (value, total) => (total ? Math.round((value / total) * 1000) / 10 : 0);

/**
 * The change of a card against the period before: { text, tone } or null. Counts and hours change in
 * per cent, percentages in points. `better` says which way is good ('up' / 'down'); null = neither.
 */
export const changeOf = (current, previous, { kind = 'count', better = null } = {}) => {
    if (current === null || current === undefined || previous === null || previous === undefined) return null;
    const diff = current - previous;
    let text;
    if (kind === 'pct') {
        text = `${Math.abs(diff).toFixed(1)} pts`;
    } else {
        if (!previous) return diff ? { text: 'new', tone: 'neutral', direction: 'up' } : null;
        text = `${Math.abs(Math.round((diff / previous) * 100))}%`;
    }
    if (!diff || text === '0%' || text === '0.0 pts') return { text: 'no change', tone: 'neutral', direction: null };
    const direction = diff > 0 ? 'up' : 'down';
    const tone = !better ? 'neutral' : direction === better ? 'good' : 'bad';
    return { text, tone, direction };
};

// ─── Dates (the browser's calendar day, i.e. India for the client) ──────────
const pad = (value) => String(value).padStart(2, '0');
export const ymd = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const daysAgo = (days) => { const date = new Date(); date.setDate(date.getDate() - days); return date; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The period presets; `range()` gives [from, to] as YYYY-MM-DD, or ['', ''] for all time. */
export const PRESETS = [
    { id: 'today', label: 'Today', range: () => [ymd(new Date()), ymd(new Date())] },
    { id: 'yesterday', label: 'Yesterday', range: () => [ymd(daysAgo(1)), ymd(daysAgo(1))] },
    { id: '7d', label: '7 days', range: () => [ymd(daysAgo(6)), ymd(new Date())] },
    { id: '30d', label: '30 days', range: () => [ymd(daysAgo(29)), ymd(new Date())] },
    { id: '90d', label: '90 days', range: () => [ymd(daysAgo(89)), ymd(new Date())] },
    {
        id: 'thisMonth', label: 'This month',
        range: () => { const now = new Date(); return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(now)]; },
    },
    {
        id: 'lastMonth', label: 'Last month',
        range: () => {
            const now = new Date();
            return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
        },
    },
    {
        // The financial year runs April to March.
        id: 'fy', label: 'This FY',
        range: () => {
            const now = new Date();
            const startYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
            return [ymd(new Date(startYear, 3, 1)), ymd(now)];
        },
    },
    { id: 'all', label: 'All time', range: () => ['', ''] },
];
export const DEFAULT_PRESET = '30d';

/** "12 Dec 2026" from YYYY-MM-DD. */
export const fmtDay = (key, { year = true } = {}) => {
    if (!key) return '';
    const [y, m, d] = key.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`;
};
/** A trend step's label on the axis (`short`) or in the tooltip. */
export const fmtBucket = (key, granularity, short = true) => {
    const [y, m] = key.split('-').map(Number);
    if (granularity === 'month') return short ? `${MONTHS[m - 1]} ${String(y).slice(2)}` : `${MONTHS[m - 1]} ${y}`;
    if (granularity === 'week') return short ? fmtDay(key, { year: false }) : `Week of ${fmtDay(key)}`;
    return short ? fmtDay(key, { year: false }) : fmtDay(key);
};

// ─── Filters in the URL ─────────────────────────────────────────────────────
export const LIST_FILTERS = ['branches', 'statuses', 'priorities', 'sources', 'complaintTypes', 'categories', 'departments', 'engineers', 'mgr1Ids'];
/** The "Not set" choice of a list filter (also the server's). */
export const NONE = 'none';

export const EMPTY_FILTERS = {
    preset: DEFAULT_PRESET, from: '', to: '', sla: '',
    ...Object.fromEntries(LIST_FILTERS.map((key) => [key, []])),
};

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const filtersFromParams = (params) => {
    const preset = params.get('preset') || DEFAULT_PRESET;
    const known = preset === 'custom' || PRESETS.some((item) => item.id === preset);
    const from = params.get('from') || '';
    const to = params.get('to') || '';
    return {
        preset: known ? preset : DEFAULT_PRESET,
        from: DAY_PATTERN.test(from) ? from : '',
        to: DAY_PATTERN.test(to) ? to : '',
        sla: ['met', 'breached'].includes(params.get('sla')) ? params.get('sla') : '',
        ...Object.fromEntries(LIST_FILTERS.map((key) => [key, (params.get(key) || '').split(',').filter(Boolean)])),
    };
};

export const paramsFromFilters = (filters) => {
    const params = new URLSearchParams();
    if (filters.preset !== DEFAULT_PRESET) params.set('preset', filters.preset);
    if (filters.preset === 'custom') {
        if (filters.from) params.set('from', filters.from);
        if (filters.to) params.set('to', filters.to);
    }
    if (filters.sla) params.set('sla', filters.sla);
    LIST_FILTERS.forEach((key) => { if (filters[key].length) params.set(key, filters[key].join(',')); });
    return params;
};

/** [from, to] of the filters' period. */
export const periodOf = (filters) => {
    if (filters.preset === 'custom') return [filters.from, filters.to];
    return (PRESETS.find((item) => item.id === filters.preset) || PRESETS.find((item) => item.id === DEFAULT_PRESET)).range();
};

/** The request parameters for the server. */
export const requestParams = (filters) => {
    const [from, to] = periodOf(filters);
    return {
        branchView: 'all',
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(filters.sla ? { sla: filters.sla } : {}),
        ...Object.fromEntries(LIST_FILTERS.filter((key) => filters[key].length).map((key) => [key, filters[key].join(',')])),
    };
};

/** How many filters other than the period are set. */
export const activeFilterCount = (filters) => LIST_FILTERS.filter((key) => filters[key].length).length + (filters.sla ? 1 : 0);

export const periodLabel = (filters) => {
    if (filters.preset === 'all') return 'All time';
    const [from, to] = periodOf(filters);
    if (!from && !to) return 'All time';
    if (from && to && from === to) return fmtDay(from);
    if (!to) return `From ${fmtDay(from)}`;
    if (!from) return `Up to ${fmtDay(to)}`;
    return `${fmtDay(from, { year: from.slice(0, 4) !== to.slice(0, 4) })} – ${fmtDay(to)}`;
};
