/**
 * The rows of Daily CRM Changes Update made from git commits (client, 2026-12-14: "whenever i do any
 * changes it should show there, no manual entry needed"). services/changeLogSync.js reads the
 * commits; this file only turns them into { module, submodule, changes }.
 *
 * - "Tickets Register: the search keeps its width" gives submodule "Tickets Register" and the rest.
 * - A message that says nothing ("none", "thats open") is replaced by the screens it changed.
 * - Lines "Log: Module | Submodule | What changed" in the message are used as they are; "Log: none"
 *   leaves the commit out.
 * - Merges, and commits that change no screen or server code (tests, documents), give no row.
 */
const CSM = 'CSM Support';
const INVENTORY = 'Inventory';
const MASTER = 'Master Management';
const EMPLOYEE = 'Employee Master';
const PLATFORM = 'Platform';

// [module, submodule, the files that belong to it, other words for it in a commit message]
const AREAS = [
    [INVENTORY, 'Serial No Transfer', /SerialNoTransfer|serialTransfer|SerialBranch|customerBranchSerials/i, /serial no list|transfer history|branch transfer|customer activity log/i],
    [INVENTORY, 'Invoice Bulk Upload', /SerialNoMaster|warrantyAmc|AssetLifecycle|AssetUpload/i, /\bibu\b/i],
    [INVENTORY, 'MGR Asset Dashboard', /MgrAssetDashboard/i],
    [INVENTORY, 'Own Assets', /OwnAsset/i, /\b(my|manager|team) assets\b/i],
    [INVENTORY, 'SAP Stock Audit', /stockAudit|StockCount/i],
    [INVENTORY, 'Inventory', /pages\/inventory\/|inventoryReport|stock(Adjustment|Alert|Matrix|Transfer|Ledger)|warehouse/i, /stock|warehouse/i],
    [CSM, 'Ticket Details', /TicketDetail/i],
    [CSM, 'Tickets Register', /CSMTickets|ticketController|models\/Ticket\b|reportingTeam/i, /raise ticket|new ticket|manual ticket|team tickets|\btickets?\b/i],
    [CSM, 'Service Visits', /ServiceVisit|VisitPlanner/i, /\bvisits?\b/i],
    [CSM, 'CSM Dashboard', /CSMDashboard|CSMDetailDashboard|csmDashboard/i, /csm analytics/i],
    [CSM, 'CSM Config', /CSMMasters|csmMaster|complaintType|discomArea|DiscomAreas/i, /discom|complaint type/i],
    [CSM, 'Knowledge Base', /KnowledgeBase|kbController/i],
    [CSM, 'CSM Reports', /CSMReports|CSMRca|rcaReport|rcaSheet|WhyWhy/i, /why-why|\brca\b/i],
    [EMPLOYEE, 'My Profile', /MyProfile/i],
    [EMPLOYEE, 'Org Chart', /OrgChart/i],
    [EMPLOYEE, 'Employee Master', /PayrollEmployees|EmployeeProfile|EmployeeAssets|employee[A-Z]\w*Service|employeeBranch|payrollController/i, /\bemployees?\b|reporting to|assign asset/i],
    ['Payroll', 'Payroll', /Payroll/i],
    ['Authorization', 'Authorization', /Authorization|permission|mgrAccess|UserMgrAccess/i, /mgr access|team users/i],
    ['Login', 'Login', /pages\/(Login|ForgotPassword|ResetPassword)|authController|authSession/i, /sign in|password|session/i],
    ['Reports', 'Customer Analytics', /CustomerAnalytics|customerFigures/i],
    ['Reports', 'Customer 360', /Customer360/i],
    ['Reports', 'Revenue Analytics', /RevenueAnalytics/i],
    ['Reports', 'AI Pricing Insights', /AIPricing|pricingAnalytics/i],
    ['Reports', 'Reports', /pages\/Reports|EnquiryAnalytics|SalesReports|SalesAnalytics|QuoteConversion/i, /report|analytics/i],
    ['Quotations', 'Quotations', /Quotation|Quote|Approvals|CPQ|cpqController/i, /\bquotes?\b/i],
    ['Quotations', 'Price Management', /PriceManagement|CustomerPricing/i],
    ['Quotations', 'Contracts', /Contracts|clmController/i],
    ['Enquiry', 'Enquiry', /Enquir/i],
    ['Sales', 'Sales Pipeline', /Sales|Deal|forecast|CompetitorIntel/i],
    ['Tenders', 'Tenders', /Tender/i],
    ['Planning', 'Planning', /Planning/i],
    [PLATFORM, 'Appointments', /Meeting/i],
    [PLATFORM, 'Help', /pages\/Help|helpManual|help-manuals/i, /user manual/i],
    [PLATFORM, 'Daily CRM Changes Update', /SystemUpdate|changeLog|commitChangeRows/i, /system updated/i],
    [MASTER, 'Customer Master', /Customers?(\.|Controller|Contact)|models\/Customer/i],
    [MASTER, 'Product Master', /Products?\.jsx|productController|models\/Product|productMgr/i],
    [MASTER, 'BOM Master', /BOM|bomController/i],
    [MASTER, 'MGR Master', /MGRMaster|mgrController/i],
    [MASTER, 'State and City Master', /StateMaster|CityMaster/i],
    [MASTER, 'Master Management', /Master|Vendor|Territory|Attribute|Status|Terms|TypeTest|Division|Segment/i],
    ['Navigation', 'Menu and Top Bar', /Sidebar|components\/Header|menuPermissions/i, /\bmenu\b|favourites/i],
    ['Dashboard', 'Dashboard', /pages\/Dashboard/i],
    [PLATFORM, 'Imports', /importEngine|components\/import|importController|importJob/i, /\bimports?\b/i],
    [PLATFORM, 'Landing Page', /Landing/i],
    [PLATFORM, 'Emails', /sendEmail/i, /\be-?mails?\b/i],
].map(([module, submodule, files, words]) => ({ module, submodule, files, words }));

const GENERAL = { module: PLATFORM, submodule: 'General' };
const MAX_TEXT = 2000;

// Files whose change a user can notice: the app's screens and the server, not tests or notes.
const isAppFile = (file) => /^(frontend\/(src|public|index\.html)|backend\/)/.test(file)
    && !/(^|\/)(node_modules|tests?|scratch|__tests__)\/|\.test\.\w+$|\.(md|txt|xlsx)$|\.env|ignore$|Dockerfile$|config\/releaseNotes\.json$/.test(file);

/** The areas of the changed files, screens before server code, each once. */
const areasOfFiles = (files) => {
    const found = new Map();
    const screensFirst = [...files].sort((a, b) => Number(b.startsWith('frontend/src/pages/')) - Number(a.startsWith('frontend/src/pages/')));
    for (const file of screensFirst) {
        const area = AREAS.find((item) => item.files.test(file));
        if (area) found.set(area.submodule, area);
    }
    return [...found.values()];
};

/** The area a piece of text names: by its own name first, then by the other words for it. */
const areaOfText = (text) => {
    const lower = text.toLowerCase();
    return AREAS.find((area) => lower.includes(area.submodule.toLowerCase()))
        || AREAS.find((area) => area.words?.test(text))
        || null;
};

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const sentence = (text) => {
    const value = clean(text).slice(0, MAX_TEXT);
    if (!value) return '';
    return value.charAt(0).toUpperCase() + value.slice(1) + (/[.!?]$/.test(value) ? '' : '.');
};
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

const logLines = (message) => [...String(message).matchAll(/^log:[ \t]*(.+)$/gim)].map((match) => match[1].trim());

const rowOfLogLine = (line, areas) => {
    const parts = line.split('|').map(clean).filter(Boolean);
    const changes = sentence(parts.at(-1));
    if (!changes) return null;
    if (parts.length >= 3) return { module: parts[0], submodule: parts[1], changes: sentence(parts.slice(2).join(' | ')) };
    const named = areaOfText(parts[0]) || areas[0] || GENERAL;
    return { module: named.module, submodule: parts.length === 2 ? parts[0] : named.submodule, changes };
};

/** Whether the commit can have rows: not a merge, and not left out with "Log: none". */
const needsFiles = (commit) => (commit.parents?.length || 0) < 2 && !/^none\.?$/i.test(logLines(commit.message)[0] || '');

/**
 * The rows of one commit { message, parents, files: ['frontend/src/...'] }; [] when it has nothing
 * to show. `files` is null when they were not looked up: then only the message counts.
 */
const rowsOfCommit = (commit) => {
    if (!needsFiles(commit)) return [];
    const files = (commit.files || []).filter(isAppFile);
    const areas = areasOfFiles(files);
    const lines = logLines(commit.message);
    if (lines.length) return lines.map((line) => rowOfLogLine(line, areas)).filter(Boolean);
    if (commit.files && !files.length) return [];

    const subject = clean(String(commit.message || '').split('\n')[0])
        .replace(/^(feat|fix|chore|refactor|perf|style|docs|test|build|ci|revert)(\([^)]*\))?!?:\s*/i, '');
    const names = areas.slice(0, 3).map((area) => area.submodule);

    const titled = subject.match(/^([^:;]{3,80}):\s+(.+)$/);
    if (titled) {
        const area = areaOfText(titled[1]) || areas[0] || GENERAL;
        return [{ module: area.module, submodule: titled[1], changes: sentence(titled[2]) }];
    }
    const first = areas[0] || GENERAL;
    const submodule = names.length ? names.join(', ') : first.submodule;
    const saysSomething = subject.split(' ').filter((word) => /[a-z]{2}/i.test(word)).length >= 4;
    if (!saysSomething && !commit.files) return [];
    return [{
        module: first.module,
        submodule,
        changes: saysSomething ? sentence(subject) : `Changes in ${names.length ? listed(names) : 'the app'}.`
    }];
};

/** The rows of several commits, oldest commit first in, newest row first out, the same row once. */
const rowsOfCommits = (commits) => {
    const rows = new Map();
    for (const commit of [...commits].reverse()) {
        for (const row of rowsOfCommit(commit)) {
            const key = [row.module, row.submodule, row.changes].join('\n').toLowerCase();
            if (!rows.has(key)) rows.set(key, row);
        }
    }
    return [...rows.values()];
};

module.exports = { needsFiles, rowsOfCommit, rowsOfCommits };
