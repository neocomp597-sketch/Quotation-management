import React from 'react';
import {
    MdAccountTree,
    MdAdminPanelSettings,
    MdAnalytics,
    MdAssessment,
    MdAssignment,
    MdAutoGraph,
    MdBarChart,
    MdBuildCircle,
    MdBusiness,
    MdCalendarMonth,
    MdCategory,
    MdCheckCircle,
    MdClose,
    MdCompareArrows,
    MdContactPhone,
    MdDashboard,
    MdDescription,
    MdDevices,
    MdDonutLarge,
    MdFactCheck,
    MdFlag,
    MdFolderOpen,
    MdGroups,
    MdHistory,
    MdHowToReg,
    MdInsights,
    MdInventory,
    MdList,
    MdLocalShipping,
    MdLocationCity,
    MdLock,
    MdMap,
    MdNewReleases,
    MdNotificationsActive,
    MdPeople,
    MdPlaylistAddCheck,
    MdReceipt,
    MdRequestQuote,
    MdSecurity,
    MdSettings,
    MdShoppingCart,
    MdSpeed,
    MdStorefront,
    MdSupervisorAccount,
    MdSwapHoriz,
    MdTag,
    MdTimeline,
    MdTrendingUp,
    MdTune,
    MdViewKanban,
} from 'react-icons/md';
import { canSeeCsmInsights } from '../constants/csmInsightsAccess';

/**
 * The side menu: its groups and pages, and which of them a user may open. The Sidebar shows it
 * and the Header's search lists the same pages, so a page added here can be found at once.
 */
export const buildMenuStructure = ({ isAdmin, isSuperAdmin }) => [
    {
        type: 'link',
        key: 'dashboard_overview',
        name: 'Dashboard',
        icon: <MdDashboard size={22} />,
        path: '/dashboard'
    },
    {
        type: 'group',
        name: 'Master',
        key: 'master',
        icon: <MdFolderOpen size={22} />,
        children: [
            { key: 'master_attributes', name: 'Attributes', icon: <MdAssignment size={18} />, path: '/attributes' },
            { key: 'master_branches', name: 'Branch Master', icon: <MdBusiness size={18} />, path: '/branches' },
            { key: 'city_master', name: 'City Master', icon: <MdLocationCity size={18} />, path: '/city-master' },
            { key: 'master_contacts', name: 'Contacts', icon: <MdContactPhone size={18} />, path: '/contacts' },
            { key: 'master_customers', name: 'Customers', icon: <MdPeople size={18} />, path: '/customers' },
            { key: 'sales_deals', name: 'Deals', icon: <MdViewKanban size={18} />, path: '/sales/deals' },
            { key: 'master_departments', name: 'Department Master', icon: <MdCategory size={18} />, path: '/payroll/masters?tab=departments' },
            { key: 'master_designations', name: 'Designation Master', icon: <MdAssignment size={18} />, path: '/payroll/masters?tab=designations' },
            { key: 'master_divisions', name: 'Division Master', icon: <MdCategory size={18} />, path: '/divisions' },
            { key: 'payroll_employees', name: 'Employees', icon: <MdPeople size={18} />, path: '/payroll/employees' },
            { key: 'csm_masters', name: 'Engineers Master', icon: <MdBuildCircle size={18} />, path: '/csm/masters?tab=engineers' },
            { key: 'flowchart_view', name: 'Flowchart Builder', icon: <MdAccountTree size={18} />, path: '/flowcharts' },
            { key: 'payroll_org_chart', name: 'Org Chart', icon: <MdAccountTree size={18} />, path: '/payroll/org-chart' },
            { key: 'master_bom', name: 'Product BOM Master', icon: <MdAccountTree size={18} />, path: '/bom-master' },
            { key: 'master_products', name: 'Product Master', icon: <MdInventory size={18} />, path: '/products' },
            { key: 'master_mgrs', name: 'Product MGR Master', icon: <MdCategory size={18} />, path: '/mgrs' },
            { key: 'master_segments', name: 'Segment Master', icon: <MdCategory size={18} />, path: '/segments' },
            { key: 'state_master_create', name: 'State Master', icon: <MdMap size={18} />, path: '/state-master' },
            { key: 'master_statuses', name: 'Status Master', icon: <MdBarChart size={18} />, path: '/status-master', adminOnly: true },
            { key: 'master_terms', name: 'Terms & Conditions', icon: <MdDescription size={18} />, path: '/terms' },
            { key: 'master_type_tests', name: 'Type Test Register', icon: <MdFactCheck size={18} />, path: '/type-tests' },
            { key: 'master_territories', name: 'Territory Master', icon: <MdMap size={18} />, path: '/territory-master' },
            { key: 'master_vendors', name: 'Vendors', icon: <MdStorefront size={18} />, path: '/vendors' },
        ]
    },
    // The Payroll group (salary runs, payments, payslips, letters, settings) has been
    // withdrawn from the app. Employees, Department/Designation masters and the Org
    // Chart stay under Master - other modules read that data.
    {
        type: 'group',
        name: 'Enquiry',
        key: 'enquiry',
        icon: <MdAssignment size={22} />,
        children: [
            { key: 'enquiry_leads', name: 'Enquiry Register', icon: <MdAssignment size={18} />, path: '/enquiries' },
            { key: 'enquiry_analytics', name: 'Analytics', icon: <MdAnalytics size={18} />, path: '/enquiries/analytics' },
        ]
    },
    {
        type: 'group',
        name: 'Sales Pipeline',
        key: 'sales_pipeline',
        icon: <MdViewKanban size={22} />,
        children: [
            { key: 'sales_dashboard', name: 'Overview', icon: <MdDashboard size={18} />, path: '/sales/dashboard' },
            { key: 'sales_pipelines', name: 'Pipelines', icon: <MdBuildCircle size={18} />, path: '/sales/pipelines', adminOnly: true },
            { key: 'sales_forecasting', name: 'Forecasting', icon: <MdTrendingUp size={18} />, path: '/sales/forecasting' },
            { key: 'sales_activities', name: 'Activities', icon: <MdTimeline size={18} />, path: '/sales/activities' },
            { key: 'sales_targets', name: 'Targets', icon: <MdFlag size={18} />, path: '/sales/targets' },
        ]
    },
    {
        type: 'group',
        name: 'Appointments',
        key: 'meetings',
        icon: <MdCalendarMonth size={22} />,
        children: [
            { key: 'meetings_list', name: 'Appointments Register', icon: <MdCalendarMonth size={18} />, path: '/meetings' },
        ]
    },
    {
        type: 'group',
        name: 'Catalog',
        key: 'cpq_masters',
        icon: <MdFolderOpen size={22} />,
        children: [
            { key: 'sales_price_management', name: 'Price Books', icon: <MdDescription size={18} />, path: '/sales/price-management/price-books' },
            { key: 'sales_price_management', name: 'Pricing Rules', icon: <MdAssignment size={18} />, path: '/sales/price-management/pricing-rules' },
            { key: 'sales_price_management', name: 'Discount Policies', icon: <MdReceipt size={18} />, path: '/sales/price-management/discounts' },
            { key: 'sales_price_management', name: 'Promotions', icon: <MdNewReleases size={18} />, path: '/sales/price-management/promotions' },
            { key: 'sales_price_management', name: 'Currency Rates', icon: <MdTrendingUp size={18} />, path: '/sales/price-management/currencies' },
        ]
    },
    {
        type: 'group',
        name: 'Quotations',
        key: 'quotation',
        icon: <MdRequestQuote size={22} />,
        children: [
            { key: 'quotation_list', name: 'Quotation Register', icon: <MdDescription size={18} />, path: '/quotations' },
            { key: 'quotation_list', name: 'Pending Quotations', icon: <MdLock size={18} />, path: '/quotations?status=pending_approval' },
            { key: 'quotation_list', name: 'Approved Quotations', icon: <MdCheckCircle size={18} />, path: '/quotations?status=final' },
            { key: 'quotation_list', name: 'Rejected Quotations', icon: <MdClose size={18} />, path: '/quotations?status=rejected' },
            { key: 'reports_main', name: 'Quote Conversion Report', icon: <MdAssessment size={18} />, path: '/quotations/conversion-report' },
            { key: 'sales_cpq', name: 'Guided Selling', icon: <MdPeople size={18} />, path: '/sales/cpq/guided-selling' },
            { key: 'sales_cpq', name: 'Configurator', icon: <MdBuildCircle size={18} />, path: '/sales/cpq/configurator' },
            { key: 'sales_cpq', name: 'Quote Simulator', icon: <MdSpeed size={18} />, path: '/sales/cpq/simulator' },
            { key: 'sale_invoices', name: 'Invoices', icon: <MdReceipt size={18} />, path: '/invoices' },
            { key: 'sales_approvals', name: 'Approvals', icon: <MdLock size={18} />, path: '/sales/approvals' },
            { key: 'sales_orders', name: 'Orders', icon: <MdShoppingCart size={18} />, path: '/sales/orders' },
        ]
    },
    {
        type: 'group',
        name: 'Contracts',
        key: 'clm',
        icon: <MdAssignment size={22} />,
        children: [
            { key: 'sales_contracts', name: 'Dashboard', icon: <MdDashboard size={18} />, path: '/sales/contracts/dashboard' },
            { key: 'sales_contracts', name: 'Contracts', icon: <MdList size={18} />, path: '/sales/contracts/list' },
            { key: 'sales_contracts', name: 'Templates', icon: <MdFolderOpen size={18} />, path: '/sales/contracts/templates' },
            { key: 'sales_contracts', name: 'Clauses Library', icon: <MdSecurity size={18} />, path: '/sales/contracts/clauses' },
            { key: 'sales_contracts', name: 'Approvals Queue', icon: <MdCheckCircle size={18} />, path: '/sales/contracts/approvals' },
            { key: 'sales_contracts', name: 'Renewals Kanban', icon: <MdViewKanban size={18} />, path: '/sales/contracts/renewals' },
            { key: 'sales_contracts', name: 'Reports', icon: <MdAssessment size={18} />, path: '/sales/contracts/reports' },
            { key: 'sales_contracts', name: 'Settings', icon: <MdSettings size={18} />, path: '/sales/contracts/settings' },
        ]
    },
    {
        type: 'group',
        name: 'Inventory',
        key: 'inventory',
        icon: <MdInventory size={22} />,
        children: [
            { key: 'inventory_dashboard', name: 'Dashboard', icon: <MdDashboard size={18} />, path: '/inventory/dashboard' },
            { key: 'inventory_items', name: 'Items & Matrix', icon: <MdInventory size={18} />, path: '/inventory/stock' },
            { key: 'inventory_warehouses', name: 'Warehouses', icon: <MdStorefront size={18} />, path: '/inventory/warehouses' },
            { key: 'purchase_grn', name: 'GRN', icon: <MdLocalShipping size={18} />, path: '/grn' },
            { key: 'inventory_transfers', name: 'Stock Transfers', icon: <MdCompareArrows size={18} />, path: '/inventory/transfers' },
            { key: 'inventory_adjustments', name: 'Adjustments', icon: <MdTune size={18} />, path: '/inventory/adjustments' },
            { key: 'inventory_stock_counts', name: 'Physical Audit', icon: <MdFactCheck size={18} />, path: '/inventory/counts' },
            { key: 'inventory_sap_audit', name: 'SAP Stock Audit', icon: <MdPlaylistAddCheck size={18} />, path: '/inventory/stock-audit', alsoForAuditMembers: true },
            { key: 'inventory_alerts', name: 'Stock Alerts', icon: <MdNotificationsActive size={18} />, path: '/inventory/alerts' },
            { key: 'inventory_reports', name: 'Valuation & Reports', icon: <MdAssessment size={18} />, path: '/inventory/reports' },
            // From Quotations (client, 2026-12-01): Invoice Bulk Upload and the asset screens around it.
            { key: 'master_serials', name: 'Invoice Bulk Upload', icon: <MdTag size={18} />, path: '/serial-no-master' },
            // Sorted as if named after Invoice Bulk Upload so it sits directly below it.
            { key: 'master_serial_transfer', name: 'Serial No Transfer', sortName: 'Invoice Bulk Upload 2', icon: <MdSwapHoriz size={18} />, path: '/serial-no-transfer' },
            { key: 'mgr_asset_dashboard', name: 'MGR Asset Dashboard', icon: <MdDashboard size={18} />, path: '/mgr-asset-dashboard' },
            // Own Assets: its switches stay their own group in Authorization.
            { key: 'own_assets_manager', name: 'Manager Assets', icon: <MdSupervisorAccount size={18} />, path: '/own-assets/manager' },
            { key: 'own_assets_mine', name: 'My Assets', icon: <MdDevices size={18} />, path: '/own-assets/mine' },
            { key: 'own_assets_team', name: 'My Team Assets', icon: <MdGroups size={18} />, path: '/own-assets/team' },
        ]
    },
    {
        type: 'group',
        name: 'Planning',
        key: 'planning',
        icon: <MdCalendarMonth size={22} />,
        children: [
            { key: 'planning_screen', name: 'Planning Screen', icon: <MdCalendarMonth size={18} />, path: '/planning' },
            { key: 'planning_simulations', name: 'Simulations', icon: <MdAutoGraph size={18} />, path: '/simulations' },
        ]
    },
    {
        type: 'group',
        name: 'Customer Service',
        key: 'csm',
        icon: <MdBuildCircle size={22} />,
        children: [
            { key: 'csm_dashboard', name: 'CSM Dashboard', icon: <MdDashboard size={18} />, path: '/csm/dashboard' },
            { key: 'csm_detail_dashboard', name: 'CSM Detail Dashboard', icon: <MdInsights size={18} />, path: '/csm/detail-dashboard' },
            // Ashok Advani's login only (constants/csmInsightsAccess.js).
            { key: 'csm_insights', name: 'CSM Insights', icon: <MdDonutLarge size={18} />, path: '/csm/insights', onlyFor: canSeeCsmInsights },
            { key: 'csm_tickets', name: 'Tickets Register', icon: <MdAssignment size={18} />, path: '/csm/tickets' },
            { key: 'csm_tickets', name: 'My Tickets', icon: <MdPeople size={18} />, path: '/csm/tickets?tab=my' },
            { key: 'csm_tickets', name: 'My Team Tickets', icon: <MdAccountTree size={18} />, path: '/csm/tickets?tab=team' },
            { key: 'csm_visits', name: 'Service Visits', icon: <MdLocalShipping size={18} />, path: '/csm/visits' },
            { key: 'csm_attendance', name: 'Field Attendance', icon: <MdHowToReg size={18} />, path: '/csm/field-attendance' },
            { key: 'csm_visits', name: 'Visit Planner', icon: <MdCalendarMonth size={18} />, path: '/csm/visit-planner' },
            { key: 'csm_warranties_amc', name: 'Warranty & AMC', icon: <MdStorefront size={18} />, path: '/csm/warranties-amc' },
            { key: 'csm_kb', name: 'Knowledge Base', icon: <MdDescription size={18} />, path: '/csm/kb' },
            { key: 'csm_masters', name: 'CSM Config', icon: <MdSettings size={18} />, path: '/csm/masters' },
            { key: 'csm_reports', name: 'Service Reports', icon: <MdAnalytics size={18} />, path: '/csm/reports' },
            { key: 'csm_rca', name: 'RCA Report', icon: <MdAssessment size={18} />, path: '/csm/rca' },
        ]
    },
    {
        type: 'group',
        name: 'Tenders',
        key: 'tender',
        icon: <MdAssignment size={22} />,
        children: [
            { key: 'tender_dashboard', name: 'Tender Dashboard', icon: <MdDashboard size={18} />, path: '/tender/dashboard' },
            { key: 'tender_register', name: 'Tenders Register', icon: <MdAssignment size={18} />, path: '/tender/register' },
            { key: 'tender_reports', name: 'Tender Reports', icon: <MdBarChart size={18} />, path: '/tender/reports' }
        ]
    },
    {
        type: 'group',
        name: 'Reports',
        key: 'reports',
        icon: <MdBarChart size={22} />,
        children: [
            { key: 'reports_main', name: 'Reports', icon: <MdBarChart size={18} />, path: '/reports' },
            { key: 'sales_reports', name: 'Sales Reports', icon: <MdBarChart size={18} />, path: '/sales/reports' },
            { key: 'sales_analytics', name: 'Sales Analytics', icon: <MdSpeed size={18} />, path: '/sales/analytics' },
            { key: 'master_customers', name: 'Customer Analytics', icon: <MdAnalytics size={18} />, path: '/customers/analytics' },
            { key: 'sales_revenue_analytics', name: 'Revenue Analytics', icon: <MdAnalytics size={18} />, path: '/sales/revenue-analytics' },
            { key: 'csm_rca', name: 'Why-Why Analysis', icon: <MdAssessment size={18} />, path: '/analytics/why-why' },
            { key: 'sales_competitors', name: 'Competitor Intel', icon: <MdFlag size={18} />, path: '/sales/competitors' },
            { key: 'sales_ai_pricing', name: 'AI Pricing Insights', icon: <MdAutoGraph size={18} />, path: '/sales/ai-pricing' },
        ]
    },
    {
        type: 'group',
        name: 'Admin',
        key: 'admin',
        icon: <MdLock size={22} />,
        children: [
            { key: 'admin_authorization', name: 'Authorization', icon: <MdLock size={18} />, path: '/admin/authorization' },
            { key: 'admin_user_activity', name: 'User Activity', icon: <MdHistory size={18} />, path: '/admin/user-activity' },
            ...(isAdmin || isSuperAdmin ? [
                { key: 'admin_salespersons', name: 'Salespersons', icon: <MdPeople size={18} />, path: '/salespersons', adminOnly: true }
            ] : []),
        ]
    },
    ...(isSuperAdmin ? [{
        type: 'group',
        name: 'Platform',
        key: 'platform',
        icon: <MdAdminPanelSettings size={22} />,
        children: [
            { key: 'super_admin_console', name: 'Super Admin', icon: <MdAdminPanelSettings size={18} />, path: '/super-admin', superAdminOnly: true },
        ],
    }] : []),
];

/**
 * The menu as `user` sees it: the pages their permissions open (alphabetical in each group),
 * the groups with at least one page left. Vendors get their own two pages.
 */
export const filterMenuStructure = (menu, { user, isAdmin, isSuperAdmin, hasAccess, hasAuditBatches = false }) => {
    if (user?.role === 'vendor' || String(user?.role || '').toLowerCase() === 'vendor') {
        return [
            { type: 'link', key: 'master_products', name: 'Product Catalog', icon: <MdInventory size={20} />, path: '/products' },
            { type: 'link', key: 'purchase_grn', name: 'Invoice Vouchers', icon: <MdReceipt size={20} />, path: '/grn' }
        ];
    }

    return menu.map((item) => {
        if (item.type !== 'group') return item;

        return {
            ...item,
            // Every submenu is listed alphabetically, so a new entry lands in the right
            // place without anyone having to keep the list in order by hand.
            children: item.children
                .filter((child) => {
                    if (child.onlyFor) return child.onlyFor(user);
                    if (child.superAdminOnly) return isSuperAdmin;
                    if (child.alsoForAuditMembers && hasAuditBatches) return true;
                    return child.adminOnly ? (isAdmin || isSuperAdmin) : hasAccess(child.key);
                })
                .sort((a, b) => (a.sortName || a.name).localeCompare(b.sortName || b.name, 'en', { sensitivity: 'base' })),
        };
    }).filter((item) => {
        if (item.type === 'link') {
            if (item.superAdminOnly) return isSuperAdmin;
            return item.adminOnly ? (isAdmin || isSuperAdmin) : hasAccess(item.key);
        }
        return item.children.length > 0 || hasAccess(item.key);
    });
};
