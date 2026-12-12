import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    MdDashboard,
    MdPeople,
    MdTrendingUp,
    MdCheckCircle,
    MdWarning,
    MdError,
    MdSearch,
    MdFilterList,
    MdDownload,
    MdPrint,
    MdEmail,
    MdSave,
    MdRefresh,
    MdShowChart,
    MdBarChart,
    MdPieChart,
    MdAttachMoney,
    MdThumbUp,
    MdAutorenew,
    MdFolder,
    MdNavigateNext,
    MdBookmark
} from 'react-icons/md';
import { toast } from 'react-toastify';
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    LineChart,
    Line,
    PieChart,
    Pie,
    Cell,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    Legend
} from 'recharts';
import * as XLSX from 'xlsx';
import ChartCard, { NoData } from '../components/ChartCard';
import { customerAnalyticsService, territoryService, userService } from '../services/api';
import { AXIS, CHART_COLORS, COLUMN, GRID } from '../utils/chartStyle';
import { formatMoney, formatMoneyShort, formatPercent } from '../utils/formatters';
import { resolveImageUrl, formatDate, formatDateTime } from '../utils/helpers';
import { useAuth } from '../context/AuthContext';

const TABS = [
    { id: 'dashboard', label: 'Executive Dashboard', icon: <MdDashboard size={18} /> },
    { id: 'table', label: 'Customer Directory', icon: <MdPeople size={18} /> },
    { id: 'segmentation', label: 'Segmentation', icon: <MdPieChart size={18} /> },
    { id: 'growth', label: 'Growth Analytics', icon: <MdTrendingUp size={18} /> },
    { id: 'retention', label: 'Retention & Churn', icon: <MdAutorenew size={18} /> },
    { id: 'satisfaction', label: 'Satisfaction & CSAT', icon: <MdThumbUp size={18} /> },
    { id: 'financial', label: 'Financial Analytics', icon: <MdAttachMoney size={18} /> },
    { id: 'reports', label: 'Structured Reports', icon: <MdFolder size={18} /> }
];

const COLORS = ['#0d9488', '#f59e0b', '#8b5cf6', '#ef4444', '#5eead4', '#ec4899', '#10b981', '#64748b'];

const CARD = 'bg-white dark:bg-slate-900/60 border border-slate-100 dark:border-slate-800 shadow-sm';
const TONES = {
    plain: 'text-slate-900 dark:text-slate-100',
    good: 'text-emerald-600 dark:text-emerald-400',
    watch: 'text-amber-600 dark:text-amber-400',
    bad: 'text-rose-600 dark:text-rose-400',
    main: 'text-primary-600 dark:text-primary-400'
};
const numberText = (value) => (value ?? 0).toLocaleString('en-IN');

const FigureCard = ({ title, value, note, tone = 'plain' }) => (
    <div className={`${CARD} p-6 rounded-[2rem] flex flex-col justify-between gap-3 min-h-36`}>
        <span className="text-[10px] font-black uppercase text-slate-500 dark:text-slate-400 tracking-wider">{title}</span>
        <span className={`text-2xl font-black leading-none break-words ${TONES[tone]}`}>{value}</span>
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{note}</span>
    </div>
);

/** A list of the dashboard with its total, or what it means that the list is empty. */
const ListCard = ({ title, count, empty, children }) => (
    <div className={`${CARD} p-8 rounded-[2.5rem] space-y-6`}>
        <h3 className="font-black text-slate-800 dark:text-slate-100 text-sm uppercase tracking-wider">
            {title}{count ? ` (${numberText(count)})` : ''}
        </h3>
        {React.Children.count(children) ? <div className="space-y-4">{children}</div> : <NoData className="py-6">{empty}</NoData>}
    </div>
);

const ListRow = ({ title, note, tag, tone = 'plain', onClick }) => (
    <button
        type="button"
        onClick={onClick}
        className="w-full flex items-center justify-between gap-3 text-left bg-slate-50 dark:bg-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800 p-4 rounded-2xl transition-colors"
    >
        <span className="min-w-0">
            <span className="block font-bold text-slate-900 dark:text-slate-100 text-sm truncate">{title}</span>
            <span className="block text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">{note}</span>
        </span>
        <span className={`shrink-0 text-xs font-black ${TONES[tone]}`}>{tag}</span>
    </button>
);

const ratingsNote = (stats) => (stats.ratings ? `From ${numberText(stats.ratings)} ticket rating${stats.ratings === 1 ? '' : 's'}` : 'No ticket has been rated yet');

const CustomerAnalytics = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState('dashboard');
    const [loading, setLoading] = useState(true);
    const [stats, setStats] = useState({});
    const [tableData, setTableData] = useState([]);
    const [pagination, setPagination] = useState({ page: 1, limit: 15, total: 0, pages: 1 });
    const [segmentData, setSegmentData] = useState({});
    const [retentionData, setRetentionData] = useState([]);
    const [clvData, setClvData] = useState([]);
    const [topCustomers, setTopCustomers] = useState([]);
    const [growthData, setGrowthData] = useState({ months: [], quarters: [] });
    const [satisfaction, setSatisfaction] = useState({ months: [] });
    
    // Filters State
    const [page, setPage] = useState(1);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedOwner, setSelectedOwner] = useState('');
    const [selectedIndustry, setSelectedIndustry] = useState('');
    const [selectedSegment, setSelectedSegment] = useState('');
    const [selectedTerritory, setSelectedTerritory] = useState('');
    const [selectedStatus, setSelectedStatus] = useState('');
    const [selectedHealth, setSelectedHealth] = useState('');
    const [minClv, setMinClv] = useState('');
    const [maxOutstanding, setMaxOutstanding] = useState('');
    const [showFilters, setShowFilters] = useState(false);

    // Masters lists for filters
    const [owners, setOwners] = useState([]);
    const [territories, setTerritories] = useState([]);

    // Saved Filters
    const [savedFilters, setSavedFilters] = useState([
        { name: 'VIP Accounts', filters: { segment: 'VIP Customers', status: 'Active' } },
        { name: 'At Risk - High Outstanding', filters: { health: 'At Risk', minClv: '50000' } }
    ]);
    const [filterName, setFilterName] = useState('');

    useEffect(() => {
        const fetchFilterOptions = async () => {
            try {
                const [ownersRes, terrRes] = await Promise.all([
                    userService.getAll(),
                    territoryService.getAll()
                ]);
                setOwners(Array.isArray(ownersRes.data) ? ownersRes.data : ownersRes.data?.data || []);
                setTerritories(terrRes.data || []);
            } catch (err) {
                console.error('Error fetching filter options:', err);
            }
        };
        fetchFilterOptions();
    }, []);

    const fetchAllAnalytics = async () => {
        setLoading(true);
        try {
            const params = {
                owner: selectedOwner || undefined,
                industry: selectedIndustry || undefined,
                segment: selectedSegment || undefined,
                territory: selectedTerritory || undefined,
                status: selectedStatus || undefined
            };

            const [
                summaryRes,
                segRes,
                retRes,
                clvRes,
                topRes,
                growthRes,
                satisfactionRes
            ] = await Promise.all([
                customerAnalyticsService.getDashboardSummary(params),
                customerAnalyticsService.getSegmentation(params),
                customerAnalyticsService.getChurn(params),
                customerAnalyticsService.getCLV(params),
                customerAnalyticsService.getTopCustomers(params),
                customerAnalyticsService.getGrowth(params),
                customerAnalyticsService.getSatisfaction(params)
            ]);

            setStats(summaryRes.data);
            setSegmentData(segRes.data);
            setRetentionData(retRes.data);
            setClvData(clvRes.data);
            setTopCustomers(topRes.data);
            setGrowthData(growthRes.data);
            setSatisfaction(satisfactionRes.data);
            
            // Also fetch table data
            fetchTableData();

        } catch (err) {
            console.error('Error loading customer analytics:', err);
            toast.error('Failed to load analytics dashboard data');
        } finally {
            setLoading(false);
        }
    };

    const fetchTableData = async () => {
        try {
            const tableRes = await customerAnalyticsService.getTable({
                page,
                limit: 15,
                search: searchTerm.trim() || undefined,
                owner: selectedOwner || undefined,
                industry: selectedIndustry || undefined,
                segment: selectedSegment || undefined,
                territory: selectedTerritory || undefined,
                status: selectedStatus || undefined
            });
            setTableData(tableRes.data.data || []);
            setPagination(tableRes.data.pagination || { page: 1, limit: 15, total: 0, pages: 1 });
        } catch (err) {
            console.error('Error fetching table directory:', err);
        }
    };

    useEffect(() => {
        fetchAllAnalytics();
    }, [activeTab, selectedOwner, selectedIndustry, selectedSegment, selectedTerritory, selectedStatus]);

    useEffect(() => {
        fetchTableData();
    }, [page, searchTerm]);

    const handleApplySavedFilter = (f) => {
        setSelectedSegment(f.filters.segment || '');
        setSelectedStatus(f.filters.status || '');
        setSelectedHealth(f.filters.health || '');
        if (f.filters.minClv) setMinClv(f.filters.minClv);
        toast.success(`Applied filter preset: ${f.name}`);
    };

    const handleSaveFilter = () => {
        if (!filterName.trim()) {
            toast.warning('Please enter a name for the filter preset');
            return;
        }
        const newPreset = {
            name: filterName.trim(),
            filters: {
                segment: selectedSegment,
                status: selectedStatus,
                health: selectedHealth,
                minClv
            }
        };
        setSavedFilters([...savedFilters, newPreset]);
        setFilterName('');
        toast.success('Saved filter preset successfully');
    };

    const handleResetFilters = () => {
        setSelectedOwner('');
        setSelectedIndustry('');
        setSelectedSegment('');
        setSelectedTerritory('');
        setSelectedStatus('');
        setSelectedHealth('');
        setMinClv('');
        setMaxOutstanding('');
        setSearchTerm('');
        toast.info('Filters reset to defaults');
    };

    // Reports export configurations
    const handleExport = async (type) => {
        try {
            const res = await customerAnalyticsService.getExport();
            const data = res.data;

            if (type === 'excel') {
                const ws = XLSX.utils.json_to_sheet(data);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'Customer CRM Export');
                XLSX.writeFile(wb, `Customer_CRM_Analytics_${Date.now()}.xlsx`);
                toast.success('Excel export completed!');
            } else if (type === 'csv') {
                const ws = XLSX.utils.json_to_sheet(data);
                const csvOutput = XLSX.utils.sheet_to_csv(ws);
                const blob = new Blob([csvOutput], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.setAttribute('href', url);
                link.setAttribute('download', `Customer_CRM_Analytics_${Date.now()}.csv`);
                link.style.visibility = 'hidden';
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                toast.success('CSV export completed!');
            } else {
                window.print();
            }
        } catch (err) {
            console.error('Export error:', err);
            toast.error('Failed to export report');
        }
    };

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center min-h-[60vh] py-20">
                <div className="w-12 h-12 rounded-full border-4 border-primary-600 border-t-transparent animate-spin mb-4"></div>
                <p className="text-slate-500 font-bold uppercase tracking-widest text-xs">Assembling Enterprise Analytics...</p>
            </div>
        );
    }

    return (
        <div className="space-y-8 font-outfit">
            {/* Header Block */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 bg-white dark:bg-slate-900/60 p-8 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-sm relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-primary-100/30 dark:bg-primary-900/20 rounded-full blur-2xl pointer-events-none"></div>
                <div>
                    <h1 className="text-3xl font-black text-slate-900 dark:text-slate-100 tracking-tight uppercase">CRM & Customer Analytics</h1>
                    <p className="text-slate-500 dark:text-slate-400 font-medium mt-1">
                        Enterprise CRM metrics, customer 360 overview, segmentations, and dynamic health insights.
                    </p>
                    {user?.role && (
                        <div className="mt-3 flex items-center gap-2">
                            <span className="text-[10px] font-black uppercase tracking-wider bg-primary-50 dark:bg-primary-950/60 border border-primary-100 dark:border-primary-900/50 text-primary-700 dark:text-primary-300 px-3 py-1 rounded-full">
                                Role: {user.role.toUpperCase()}
                            </span>
                            <span className="text-[10px] font-black uppercase tracking-wider bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700 text-slate-500 dark:text-slate-400 px-3 py-1 rounded-full">
                                {user.role === 'admin' || user.role === 'manager' ? 'All Customers' : 'Assigned Customers Only'}
                            </span>
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        className={`flex items-center gap-2 px-5 py-3 rounded-2xl border font-bold text-xs uppercase tracking-widest transition-all ${
                            showFilters ? 'bg-primary-50 dark:bg-primary-950/60 border-primary-200 dark:border-primary-800 text-primary-700 dark:text-primary-300 shadow-inner' : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 shadow-sm'
                        }`}
                    >
                        <MdFilterList size={18} />
                        Filters
                    </button>
                    <button
                        onClick={() => fetchAllAnalytics()}
                        className="p-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-2xl shadow-sm transition-all"
                        title="Reload Analytics"
                    >
                        <MdRefresh size={18} />
                    </button>
                    <div className="h-6 w-px bg-slate-100 dark:bg-slate-800"></div>
                    <button
                        onClick={() => handleExport('excel')}
                        className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-2xl font-bold text-xs uppercase tracking-widest transition-all shadow-lg shadow-emerald-600/20 active:scale-95"
                    >
                        <MdDownload size={18} />
                        Excel
                    </button>
                </div>
            </div>

            {/* Filters panel */}
            {showFilters && (
                <div className="bg-white dark:bg-slate-900/60 p-6 rounded-[2rem] border border-slate-100 dark:border-slate-800 shadow-md space-y-6">
                    <div className="flex items-center justify-between border-b border-slate-50 dark:border-slate-800 pb-4">
                        <h3 className="font-black text-slate-800 dark:text-slate-100 text-sm uppercase tracking-wider flex items-center gap-2">
                            <MdFilterList className="text-primary-600 dark:text-primary-400" size={20} />
                            Enterprise Segmentation Filters
                        </h3>
                        <button onClick={handleResetFilters} className="text-xs font-bold text-slate-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors uppercase tracking-widest">
                            Clear All
                        </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Account Owner</label>
                            <select
                                value={selectedOwner}
                                onChange={(e) => setSelectedOwner(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-primary-500/10 transition-all"
                            >
                                <option value="">All Owners</option>
                                {owners.map(o => (
                                    <option key={o._id} value={o._id}>{o.name}</option>
                                ))}
                            </select>
                        </div>
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Industry Sector</label>
                            <select
                                value={selectedIndustry}
                                onChange={(e) => setSelectedIndustry(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none"
                            >
                                <option value="">All Industries</option>
                                <option value="Manufacturing">Manufacturing</option>
                                <option value="Healthcare">Healthcare</option>
                                <option value="Retail">Retail</option>
                                <option value="Education">Education</option>
                                <option value="Government">Government</option>
                                <option value="Other">Other</option>
                            </select>
                        </div>
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Value Segment</label>
                            <select
                                value={selectedSegment}
                                onChange={(e) => setSelectedSegment(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none"
                            >
                                <option value="">All Segments</option>
                                <option value="VIP Customers">VIP Customers</option>
                                <option value="High Value">High Value</option>
                                <option value="Medium Value">Medium Value</option>
                                <option value="Low Value">Low Value</option>
                                <option value="Retail">Retail</option>
                                <option value="Wholesale">Wholesale</option>
                                <option value="Corporate">Corporate</option>
                                <option value="Government">Government</option>
                            </select>
                        </div>
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Geographic Territory</label>
                            <select
                                value={selectedTerritory}
                                onChange={(e) => setSelectedTerritory(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none"
                            >
                                <option value="">All Territories</option>
                                {territories.map(t => (
                                    <option key={t._id} value={t._id}>{t.name} ({t.type})</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-6 pt-4 border-t border-slate-50 dark:border-slate-800">
                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Relationship Status</label>
                            <select
                                value={selectedStatus}
                                onChange={(e) => setSelectedStatus(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none"
                            >
                                <option value="">All Statuses</option>
                                <option value="Active">Active</option>
                                <option value="New">New</option>
                                <option value="VIP">VIP</option>
                                <option value="Inactive">Inactive</option>
                                <option value="High Value">High Value</option>
                                <option value="Lost">Lost</option>
                                <option value="Prospect">Prospect</option>
                            </select>
                        </div>

                        <div className="space-y-2">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Health Status</label>
                            <select
                                value={selectedHealth}
                                onChange={(e) => setSelectedHealth(e.target.value)}
                                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-xl text-sm font-bold outline-none"
                            >
                                <option value="">All Health Categories</option>
                                <option value="Healthy">Healthy</option>
                                <option value="Good">Good</option>
                                <option value="Needs Attention">Needs Attention</option>
                                <option value="At Risk">At Risk</option>
                            </select>
                        </div>

                        {/* Save Filters Section */}
                        <div className="col-span-2 space-y-2 flex flex-col justify-end">
                            <label className="text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest ml-1">Saved Filter Presets</label>
                            <div className="flex gap-2">
                                <div className="flex-1 flex gap-2 flex-wrap items-center bg-slate-50 dark:bg-slate-800 p-1.5 rounded-xl border border-slate-200 dark:border-slate-700">
                                    {savedFilters.map((sf, index) => (
                                        <button
                                            key={index}
                                            onClick={() => handleApplySavedFilter(sf)}
                                            className="flex items-center gap-1 text-[10px] font-black bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:border-primary-500 hover:text-primary-600 px-3 py-1.5 rounded-lg uppercase tracking-wider transition-colors"
                                        >
                                            <MdBookmark size={12} className="text-primary-500" />
                                            {sf.name}
                                        </button>
                                    ))}
                                </div>
                                <div className="flex gap-1.5 shrink-0">
                                    <input
                                        type="text"
                                        placeholder="Preset Name..."
                                        value={filterName}
                                        onChange={(e) => setFilterName(e.target.value)}
                                        className="px-3 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-900 dark:text-slate-100 rounded-xl text-xs font-bold w-32 outline-none focus:border-primary-500"
                                    />
                                    <button
                                        onClick={handleSaveFilter}
                                        className="bg-primary-600 hover:bg-primary-700 text-white p-3 rounded-xl font-bold transition-all shadow-md active:scale-95"
                                        title="Save Current Filters"
                                    >
                                        <MdSave size={18} />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Tabs switcher */}
            <div className="flex gap-2 overflow-x-auto p-1.5 bg-slate-100 dark:bg-slate-800/80 rounded-3xl self-start w-fit max-w-full">
                {TABS.map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex items-center gap-2.5 px-6 py-3.5 rounded-2xl text-xs font-black uppercase tracking-widest transition-all ${
                            activeTab === tab.id
                                ? 'bg-white dark:bg-slate-900 text-primary-600 dark:text-primary-400 shadow-md ring-1 ring-black/5'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/40 dark:hover:bg-slate-700/40'
                        }`}
                    >
                        {tab.icon}
                        <span>{tab.label}</span>
                    </button>
                ))}
            </div>

            {/* Tab Contents */}
            {activeTab === 'dashboard' && (
                <div className="space-y-8">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                        <FigureCard title="Total Accounts" value={numberText(stats.totalCustomers)} note="Customers, without your own employees" />
                        <FigureCard title="Active Customers" value={numberText(stats.activeCustomers)} note="Invoiced in the last 90 days" tone="good" />
                        <FigureCard title="Dormant Accounts" value={numberText(stats.dormantCustomers)} note="Bought before, no invoice for 180 days" tone="watch" />
                        <FigureCard title="Lost Customers" value={numberText(stats.lostCustomers)} note="Customers with the status Lost" tone="bad" />
                        <FigureCard
                            title="Total Invoiced"
                            value={stats.totalInvoices ? formatMoney(stats.totalRevenue) : '-'}
                            note={stats.totalInvoices ? `${numberText(stats.totalInvoices)} invoice${stats.totalInvoices === 1 ? '' : 's'} since the start` : 'No invoice yet'}
                            tone="main"
                        />
                        <FigureCard title="Receivables" value={formatMoney(stats.outstandingReceivables)} note="Outstanding balance typed in the customer records" tone="bad" />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                        <FigureCard title="NPS" value={stats.nps > 0 ? `+${stats.nps}` : stats.nps ?? '-'} note={ratingsNote(stats)} />
                        <FigureCard title="CSAT" value={formatPercent(stats.csat)} note={ratingsNote(stats)} />
                        <FigureCard title="Average Invoice" value={formatMoney(stats.averageInvoiceValue)} note={stats.totalInvoices ? 'With GST' : 'No invoice yet'} />
                        <FigureCard
                            title="Retention Rate"
                            value={formatPercent(stats.customerRetentionRate)}
                            note={stats.customerRetentionRate === null ? 'Needs invoices that are more than 12 months old' : 'Bought in the year before and again in the last 12 months'}
                        />
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
                        <ListCard title="New Customers Today" count={stats.newToday?.count} empty="No customer was added today.">
                            {(stats.newToday?.customers || []).map((customer) => (
                                <ListRow
                                    key={customer._id}
                                    title={customer.name}
                                    note={[customer.state, customer.segment].filter(Boolean).join(' • ') || 'No state or segment'}
                                    tag={formatDateTime(customer.createdAt).split(', ')[1]}
                                    onClick={() => navigate(`/customers/${customer._id}/360`)}
                                />
                            ))}
                        </ListCard>
                        <ListCard title="Accounts That Need Attention" count={stats.needAttention?.count} empty="No customer has a low health score.">
                            {(stats.needAttention?.customers || []).map((customer) => (
                                <ListRow
                                    key={customer._id}
                                    title={customer.name}
                                    note={`Health score: ${customer.score}/100`}
                                    tag={customer.status}
                                    tone={customer.status === 'At Risk' ? 'bad' : 'watch'}
                                    onClick={() => navigate(`/customers/${customer._id}/360`)}
                                />
                            ))}
                        </ListCard>
                        <ListCard title="Pending Follow-ups" count={stats.followUps?.count} empty="No open enquiry has a follow-up date.">
                            {(stats.followUps?.enquiries || []).map((enquiry) => (
                                <ListRow
                                    key={enquiry._id}
                                    title={enquiry.name || enquiry.enquiryNo}
                                    note={`Enquiry ${enquiry.enquiryNo}${enquiry.overdue ? ' • overdue' : ''}`}
                                    tag={formatDate(enquiry.followUpDate)}
                                    tone={enquiry.overdue ? 'bad' : 'plain'}
                                    onClick={() => navigate('/enquiries')}
                                />
                            ))}
                        </ListCard>
                    </div>
                </div>
            )}

            {/* TAB: Table Directory */}
            {activeTab === 'table' && (
                <div className="bg-white rounded-[2rem] shadow-sm border border-slate-100 overflow-hidden">
                    <div className="p-6 border-b border-slate-50 flex flex-col md:flex-row gap-4 items-center bg-slate-50/30">
                        <div className="relative flex-1 w-full text-slate-400 focus-within:text-primary-600 transition-colors">
                            <MdSearch className="absolute left-4 top-1/2 -translate-y-1/2" size={20} />
                            <input
                                type="text"
                                placeholder="Search by Code, Company, GST or PAN..."
                                className="w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-2xl focus:ring-4 focus:ring-primary-500/10 focus:border-primary-500 outline-none text-sm text-slate-900 transition-all font-medium"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                            />
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left whitespace-nowrap">
                            <thead className="bg-slate-50/50 text-slate-400 text-[10px] uppercase font-black tracking-widest border-b border-slate-100">
                                <tr>
                                    <th className="px-6 py-5">Customer Code</th>
                                    <th className="px-6 py-5">Company</th>
                                    <th className="px-6 py-5">GSTIN / PAN</th>
                                    <th className="px-6 py-5">Owner</th>
                                    <th className="px-6 py-5">Industry</th>
                                    <th className="px-6 py-5">Segment</th>
                                    <th className="px-6 py-5 text-right">Outstanding</th>
                                    <th className="px-6 py-5 text-right">LTV (CLV)</th>
                                    <th className="px-6 py-5 text-center">Orders</th>
                                    <th className="px-6 py-5">Health</th>
                                    <th className="px-6 py-5">Status</th>
                                    <th className="px-6 py-5 text-right">Last Purchase</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50 font-bold text-slate-700 text-sm">
                                {tableData.map((c) => (
                                    <tr 
                                        key={c._id} 
                                        onClick={() => navigate(`/customers/${c._id}/360`)}
                                        className="hover:bg-slate-50/60 transition-all cursor-pointer group"
                                    >
                                        <td className="px-6 py-5 text-slate-400 group-hover:text-primary-600 transition-colors font-semibold">{c.externalCode || '-'}</td>
                                        <td className="px-6 py-5">
                                            <div className="flex items-center gap-3">
                                                <div className="h-8 w-8 rounded-lg bg-slate-50 border border-slate-100 p-1 flex-shrink-0">
                                                    {c.logoUrl ? (
                                                        <img src={resolveImageUrl(c.logoUrl)} alt="" className="h-full w-full object-contain" />
                                                    ) : (
                                                        <div className="h-full w-full flex items-center justify-center text-primary-600 bg-primary-50 rounded font-black text-xs">
                                                            {c.companyName?.substring(0, 1)}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="font-black text-slate-900 group-hover:text-primary-600 transition-colors">{c.companyName}</div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-5 font-mono text-xs">
                                            <div>{c.gstin || 'N/A'}</div>
                                            <div className="text-slate-400 font-normal">{c.pan || 'N/A'}</div>
                                        </td>
                                        <td className="px-6 py-5 text-slate-500 font-semibold">{c.owner?.name || 'Unassigned'}</td>
                                        <td className="px-6 py-5 text-slate-500 font-semibold">{c.industry || 'Other'}</td>
                                        <td className="px-6 py-5">
                                            <span className="text-[10px] uppercase bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-black">
                                                {c.segment || 'Retail'}
                                            </span>
                                        </td>
                                        <td className="px-6 py-5 text-right font-mono text-rose-600">{formatMoney(c.outstanding || 0)}</td>
                                        <td className="px-6 py-5 text-right font-mono text-primary-600">{formatMoney(c.clv || 0)}</td>
                                        <td className="px-6 py-5 text-center font-mono">{c.invoiceCount || 0}</td>
                                        <td className="px-6 py-5">
                                            <div className="flex items-center gap-2">
                                                <span className={`h-2.5 w-2.5 rounded-full ${
                                                    c.health?.color === 'green' ? 'bg-emerald-500' :
                                                    c.health?.color === 'blue' ? 'bg-primary-500' :
                                                    c.health?.color === 'yellow' ? 'bg-amber-400' :
                                                    c.health?.color === 'red' ? 'bg-rose-500' : 'bg-slate-300'
                                                }`}></span>
                                                <span className="font-bold text-xs">{c.health?.score === null ? 'No data' : `${c.health?.score} (${c.health?.status})`}</span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-5">
                                            <span className={`text-[10px] uppercase font-black px-2.5 py-1 rounded-lg border ${
                                                c.status === 'Active' ? 'bg-emerald-50 border-emerald-100 text-emerald-700' :
                                                c.status === 'New' ? 'bg-primary-50 border-primary-100 text-primary-700' :
                                                c.status === 'VIP' ? 'bg-primary-50 border-primary-100 text-primary-700' :
                                                c.status === 'Lost' ? 'bg-rose-50 border-rose-100 text-rose-700' : 'bg-slate-50 border-slate-100 text-slate-600'
                                            }`}>
                                                {c.status || 'Prospect'}
                                            </span>
                                        </td>
                                        <td className="px-6 py-5 text-right text-slate-400 text-xs font-semibold">
                                            {formatDate(c.lastPurchaseDate, 'N/A')}
                                        </td>
                                    </tr>
                                ))}
                                {tableData.length === 0 && (
                                    <tr>
                                        <td colSpan="12" className="p-16 text-center text-slate-400 font-bold uppercase tracking-widest text-xs">
                                            No customers found matching current segmentation filters.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* TAB: Segmentation Charts */}
            {activeTab === 'segmentation' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                    {/* Industry */}
                    <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm space-y-6">
                        <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider flex items-center gap-2">
                            <MdPieChart className="text-primary-600" size={18} />
                            Industry Distribution
                        </h3>
                        <div className="h-64">
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie
                                        data={segmentData.byIndustry || []}
                                        cx="50%"
                                        cy="50%"
                                        innerRadius={60}
                                        outerRadius={80}
                                        paddingAngle={5}
                                        dataKey="count"
                                    >
                                        {(segmentData.byIndustry || []).map((entry, index) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip />
                                    <Legend formatter={(value, entry) => <span className="text-xs font-bold text-slate-600">{value}</span>} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Value segment */}
                    <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm space-y-6">
                        <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider flex items-center gap-2">
                            <MdBarChart className="text-primary-600" size={18} />
                            Value Segments
                        </h3>
                        <div className="h-64">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={segmentData.bySegment || []} layout="vertical">
                                    <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                                    <XAxis type="number" hide />
                                    <YAxis dataKey="name" type="category" width={100} axisLine={false} tickLine={false} tick={{ fontSize: 10, fontWeight: 'bold', fill: '#64748b' }} />
                                    <Tooltip />
                                    <Bar dataKey="count" radius={[0, 8, 8, 0]}>
                                        {(segmentData.bySegment || []).map((entry, index) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[(index + 2) % COLORS.length]} />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Behavior Status */}
                    <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm space-y-6">
                        <h3 className="font-black text-slate-800 text-sm uppercase tracking-wider flex items-center gap-2">
                            <MdShowChart className="text-emerald-600" size={18} />
                            Behavioral status
                        </h3>
                        <div className="h-64">
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie
                                        data={segmentData.byStatus || []}
                                        cx="50%"
                                        cy="50%"
                                        outerRadius={80}
                                        dataKey="count"
                                    >
                                        {(segmentData.byStatus || []).map((entry, index) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[(index + 4) % COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip />
                                    <Legend formatter={(value) => <span className="text-xs font-bold text-slate-600">{value}</span>} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                </div>
            )}

            {/* TAB: Growth Analytics */}
            {activeTab === 'growth' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <ChartCard
                        title="New Customers by Month"
                        note="Customers added to ARCRM, imports included"
                        empty={growthData.months.some((row) => row.newCustomers) ? '' : 'No customer was added in the last 6 months.'}
                    >
                        <BarChart data={growthData.months}>
                            <CartesianGrid {...GRID} />
                            <XAxis dataKey="month" {...AXIS} />
                            <YAxis {...AXIS} width={48} allowDecimals={false} />
                            <Tooltip cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} />
                            <Bar dataKey="newCustomers" name="New customers" fill={CHART_COLORS.main} {...COLUMN} />
                        </BarChart>
                    </ChartCard>

                    <ChartCard
                        title="Enquiries Won by Quarter"
                        note="Share of the quarter's enquiries that are Finalized or PO Received"
                        empty={growthData.quarters.some((row) => row.enquiries) ? '' : 'No enquiry in the last 4 quarters.'}
                    >
                        <BarChart data={growthData.quarters}>
                            <CartesianGrid {...GRID} />
                            <XAxis dataKey="quarter" {...AXIS} />
                            <YAxis {...AXIS} width={48} unit="%" domain={[0, 100]} />
                            <Tooltip
                                cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                                formatter={(value, name, { payload }) => [`${value}% (${payload.won} of ${payload.enquiries})`, name]}
                            />
                            <Bar dataKey="rate" name="Won" fill={CHART_COLORS.main} {...COLUMN} />
                        </BarChart>
                    </ChartCard>
                </div>
            )}

            {/* TAB: Retention & Churn */}
            {activeTab === 'retention' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <ChartCard
                        title="Retention and Churn"
                        note="Customers invoiced in one year: how many were invoiced again in the next 12 months"
                        empty={retentionData.some((row) => row.rate !== null) ? '' : 'Retention needs customers with invoices that are more than 12 months old. There are none yet.'}
                    >
                        <LineChart data={retentionData} margin={{ top: 8, right: 12 }}>
                            <CartesianGrid {...GRID} />
                            <XAxis dataKey="month" {...AXIS} />
                            <YAxis {...AXIS} width={48} unit="%" domain={[0, 100]} />
                            <Tooltip formatter={formatPercent} />
                            <Legend itemSorter={null} formatter={(value) => <span className="text-xs font-bold text-slate-600">{value}</span>} />
                            <Line type="linear" dataKey="rate" name="Came back (retention)" stroke={CHART_COLORS.main} strokeWidth={2} dot={{ r: 4 }} />
                            <Line type="linear" dataKey="churn" name="Did not come back (churn)" stroke={CHART_COLORS.second} strokeWidth={2} dot={{ r: 4 }} />
                        </LineChart>
                    </ChartCard>

                    <div className={`${CARD} p-6 rounded-[2rem] space-y-4`}>
                        <div>
                            <h3 className="font-black text-slate-800 dark:text-slate-100 text-sm uppercase tracking-wider">Time Since the Last Invoice</h3>
                            <p className="text-xs font-medium text-slate-500 mt-1">Customers who have bought at least once</p>
                        </div>
                        {[
                            ['Up to 90 days', stats.lastBought?.within90Days, 'good'],
                            ['90 to 180 days', stats.lastBought?.days90To180, 'watch'],
                            ['180 to 365 days', stats.lastBought?.days180To365, 'bad'],
                            ['More than a year', stats.lastBought?.over365Days, 'bad']
                        ].map(([label, value, tone]) => (
                            <div key={label} className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-2xl flex justify-between items-center gap-3">
                                <span className="font-bold text-slate-900 dark:text-slate-100 text-sm">{label}</span>
                                <span className={`text-lg font-black ${value ? TONES[tone] : 'text-slate-500'}`}>{numberText(value)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* TAB: Satisfaction & CSAT */}
            {activeTab === 'satisfaction' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <ChartCard
                        title="CSAT by Month"
                        note="Average of the ticket ratings (5 stars = 100%)"
                        empty={satisfaction.months.some((row) => row.ratings) ? '' : 'No ticket was rated in the last 6 months.'}
                    >
                        <BarChart data={satisfaction.months}>
                            <CartesianGrid {...GRID} />
                            <XAxis dataKey="month" {...AXIS} />
                            <YAxis {...AXIS} width={48} unit="%" domain={[0, 100]} />
                            <Tooltip
                                cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                                formatter={(value, name, { payload }) => [`${value}% (${payload.ratings} rating${payload.ratings === 1 ? '' : 's'})`, name]}
                            />
                            <Bar dataKey="csat" name="CSAT" fill={CHART_COLORS.main} {...COLUMN} />
                        </BarChart>
                    </ChartCard>

                    <div className={`${CARD} p-6 rounded-[2rem] space-y-4`}>
                        <h3 className="font-black text-slate-800 dark:text-slate-100 text-sm uppercase tracking-wider">How Tickets Are Resolved</h3>
                        {[
                            ['Resolved and closed tickets', 'All tickets of these customers', numberText(satisfaction.resolvedTickets)],
                            ['Average resolution time', 'From the ticket to its resolution', satisfaction.averageResolutionHours === null || satisfaction.averageResolutionHours === undefined ? '-' : `${numberText(satisfaction.averageResolutionHours)} hours`],
                            ['Resolved on first call', 'Marked so when the ticket was resolved', formatPercent(satisfaction.firstCallResolutionRate)]
                        ].map(([label, note, value]) => (
                            <div key={label} className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-2xl flex justify-between items-center gap-3">
                                <div>
                                    <div className="font-bold text-slate-900 dark:text-slate-100 text-sm">{label}</div>
                                    <div className="text-slate-500 text-xs">{note}</div>
                                </div>
                                <span className="text-lg font-black text-slate-800 dark:text-slate-100 whitespace-nowrap">{value}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* TAB: Financial Analytics */}
            {activeTab === 'financial' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <ChartCard
                        title="Customers by Total Invoiced"
                        note="Customer lifetime value (CLV): all invoices of a customer, with GST"
                        empty={stats.totalInvoices ? '' : 'No invoice yet.'}
                    >
                        <BarChart data={clvData}>
                            <CartesianGrid {...GRID} />
                            <XAxis dataKey="range" {...AXIS} fontSize={10} interval={0} />
                            <YAxis {...AXIS} width={48} allowDecimals={false} />
                            <Tooltip cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} />
                            <Bar dataKey="count" name="Customers" fill={CHART_COLORS.main} {...COLUMN} />
                        </BarChart>
                    </ChartCard>

                    <ChartCard
                        title="Top Customers"
                        note="The 10 customers with the highest invoice total"
                        height="h-80"
                        empty={topCustomers.length ? '' : 'No invoice yet.'}
                    >
                        <BarChart data={topCustomers} layout="vertical" margin={{ right: 12 }}>
                            <CartesianGrid {...GRID} vertical horizontal={false} />
                            <XAxis type="number" {...AXIS} tickFormatter={formatMoneyShort} />
                            <YAxis
                                type="category"
                                dataKey="name"
                                {...AXIS}
                                width={150}
                                tickFormatter={(name) => (name.length > 20 ? `${name.slice(0, 19)}…` : name)}
                            />
                            <Tooltip
                                cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                                formatter={(value, name, { payload }) => [`${formatMoney(value)} (${payload.invoiceCount} invoice${payload.invoiceCount === 1 ? '' : 's'})`, name]}
                            />
                            <Bar dataKey="revenue" name="Invoiced" fill={CHART_COLORS.main} maxBarSize={20} radius={[0, 4, 4, 0]} />
                        </BarChart>
                    </ChartCard>
                </div>
            )}

            {/* TAB: Reports List */}
            {activeTab === 'reports' && (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-8">
                    {/* Operational */}
                    <div className="bg-white p-8 rounded-[2rem] border border-slate-100 shadow-sm space-y-6 flex flex-col justify-between">
                        <div>
                            <span className="text-[10px] font-black text-primary-600 bg-primary-50 px-3 py-1 rounded-full uppercase tracking-wider">Operational</span>
                            <h3 className="font-black text-slate-800 text-base mt-4">Customer Directory & Demographics</h3>
                            <p className="text-slate-400 text-xs mt-2 leading-relaxed">
                                Complete list of active accounts, branch designations, owners, territory groupings, contact details, and locations.
                            </p>
                        </div>
                        <button
                            onClick={() => handleExport('excel')}
                            className="w-full flex items-center justify-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all mt-6"
                        >
                            Export Directory
                            <MdNavigateNext size={16} />
                        </button>
                    </div>

                    {/* Financial */}
                    <div className="bg-white p-8 rounded-[2rem] border border-slate-100 shadow-sm space-y-6 flex flex-col justify-between">
                        <div>
                            <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-3 py-1 rounded-full uppercase tracking-wider">Financial</span>
                            <h3 className="font-black text-slate-800 text-base mt-4">CLV & Receivables Ledger</h3>
                            <p className="text-slate-400 text-xs mt-2 leading-relaxed">
                                Detailed summary of gross revenues (LTV), total billing amounts, unpaid invoice tracking, and outstanding balances.
                            </p>
                        </div>
                        <button
                            onClick={() => handleExport('excel')}
                            className="w-full flex items-center justify-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all mt-6"
                        >
                            Export Financials
                            <MdNavigateNext size={16} />
                        </button>
                    </div>

                    {/* Growth & Churn */}
                    <div className="bg-white p-8 rounded-[2rem] border border-slate-100 shadow-sm space-y-6 flex flex-col justify-between">
                        <div>
                            <span className="text-[10px] font-black text-amber-600 bg-amber-50 px-3 py-1 rounded-full uppercase tracking-wider">Growth</span>
                            <h3 className="font-black text-slate-800 text-base mt-4">Acquisition & Retention Index</h3>
                            <p className="text-slate-400 text-xs mt-2 leading-relaxed">
                                Analysis of newly registered accounts, repeat purchase behavior trends, dormancy timelines, and churn index logs.
                            </p>
                        </div>
                        <button
                            onClick={() => handleExport('excel')}
                            className="w-full flex items-center justify-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all mt-6"
                        >
                            Export Retention Report
                            <MdNavigateNext size={16} />
                        </button>
                    </div>

                    {/* Service & CSAT */}
                    <div className="bg-white p-8 rounded-[2rem] border border-slate-100 shadow-sm space-y-6 flex flex-col justify-between">
                        <div>
                            <span className="text-[10px] font-black text-rose-600 bg-rose-50 px-3 py-1 rounded-full uppercase tracking-wider">Relationship</span>
                            <h3 className="font-black text-slate-800 text-base mt-4">CSAT & Service Tickets Log</h3>
                            <p className="text-slate-400 text-xs mt-2 leading-relaxed">
                                Customer support statistics, open/resolved ticket logs, SLA compliance breach tracking, and survey feedback ratings.
                            </p>
                        </div>
                        <button
                            onClick={() => handleExport('excel')}
                            className="w-full flex items-center justify-center gap-2 bg-slate-50 hover:bg-slate-100 text-slate-700 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-all mt-6"
                        >
                            Export Satisfaction Logs
                            <MdNavigateNext size={16} />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default CustomerAnalytics;
