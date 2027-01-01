import axios from "axios";
import { cachedGet, invalidateApiCache } from "./apiCache";

let accessToken = null;
let refreshPromise = null;
let refreshTimer = null;

const ACCESS_TOKEN_REFRESH_SKEW_MS = 60 * 1000;

try {
  accessToken = localStorage.getItem("accessToken") || null;
} catch {
  accessToken = null;
}

const decodeJwtPayload = (token) => {
  if (!token || typeof token !== "string") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length < 2) {
    return null;
  }

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
};

const scheduleProactiveRefresh = (token) => {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }

  const payload = decodeJwtPayload(token);
  const expiresAt = payload?.exp ? payload.exp * 1000 : null;
  if (!expiresAt) {
    return;
  }

  const refreshAt = Math.max(Date.now() + 5000, expiresAt - ACCESS_TOKEN_REFRESH_SKEW_MS);
  const delay = Math.max(5000, refreshAt - Date.now());

  refreshTimer = setTimeout(() => {
    refreshAccessToken().catch(() => {
      // The normal response interceptor will handle a real refresh failure.
    });
  }, delay);
};

export const setAccessToken = (token) => {
  accessToken = token || null;
  try {
    if (accessToken) {
      localStorage.setItem("accessToken", accessToken);
    } else {
      localStorage.removeItem("accessToken");
    }
  } catch {
    // Ignore storage failures and keep the in-memory token working.
  }
  scheduleProactiveRefresh(accessToken);
};

export const getAccessToken = () => accessToken;

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4003/api";

const api = axios.create({
  baseURL: API_URL,
  timeout: 15000,
  headers: {
    "Content-Type": "application/json",
  },
  withCredentials: true,
});

api.interceptors.request.use((config) => {
  if (/\/auth\/(refresh|logout|login|register)$/.test(config.url || "")) {
    return config;
  }

  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  // The active branch travels with every request; the server validates it and
  // scopes all branch-dependent queries to it. A header set explicitly by the
  // caller (e.g. when switching branch) is kept.
  const activeBranchId = localStorage.getItem("activeBranchId");
  if (activeBranchId && !config.headers["x-active-branch"]) {
    config.headers["x-active-branch"] = activeBranchId;
  }
  return config;
});

const clearStoredActiveBranch = () => {
  try {
    localStorage.removeItem("activeBranchId");
    localStorage.removeItem("activeBranch");
    localStorage.removeItem("activeBranchName");
  } catch {
    // Ignore storage failures.
  }
};

// Why the session ended, shown on the login page it lands on.
const LOGIN_NOTICE_KEY = "arcrm:loginNotice";
export const readLoginNotice = () => {
  try {
    return sessionStorage.getItem(LOGIN_NOTICE_KEY) || "";
  } catch {
    return "";
  }
};
export const clearLoginNotice = () => {
  try {
    sessionStorage.removeItem(LOGIN_NOTICE_KEY);
  } catch {
    // Ignore storage failures.
  }
};

export const refreshAccessToken = async () => {
  if (!refreshPromise) {
    refreshPromise = api
      .post("/auth/refresh", {}, { skipAuthRefresh: true })
      .then((response) => {
        setAccessToken(response.data.accessToken);
        return response.data;
      })
      .catch((err) => {
        // Clear immediately on failure so the next attempt can retry
        refreshPromise = null;
        throw err;
      })
      .then((data) => {
        // Keep the resolved promise cached briefly so React StrictMode
        // double-invocations (and other rapid callers) reuse it instead
        // of firing a second HTTP request.
        setTimeout(() => {
          refreshPromise = null;
        }, 2000);
        return data;
      });
  }

  return refreshPromise;
};

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const message = error.response?.data?.message || "";
    const isExpiredAuthError =
      error.response?.status === 401 &&
      /token expired|jwt expired|token failed|token invalid|no token|refresh token missing|refresh token invalid/i.test(message);

    if (
      error.response?.status === 403 &&
      error.response?.data?.code === "NO_BRANCH_ASSIGNED"
    ) {
      // Staff cannot work without a branch. The login page shows this itself when it is
      // the one asking; a session already open ends there with the same message.
      setAccessToken(null);
      localStorage.removeItem("user");
      clearStoredActiveBranch();
      if (window.location.pathname !== "/login") {
        try {
          sessionStorage.setItem(LOGIN_NOTICE_KEY, message);
        } catch {
          // Ignore storage failures: the login page still opens, only without the reason.
        }
        window.location.assign("/login");
      }
      return Promise.reject(error);
    }

    if (
      error.response?.status === 403 &&
      error.response?.data?.code === "ACTIVE_BRANCH_INVALID"
    ) {
      // The branch this session was working in is no longer available to the
      // user. Drop it, so the header never claims a branch the server refuses to
      // work in; AuthContext moves the session to a branch they can use.
      clearStoredActiveBranch();
      window.dispatchEvent(new Event("onActiveBranchInvalid"));
      return Promise.reject(error);
    }

    if (
      error.response?.status === 403 &&
      error.response?.data?.code === "PERMISSION_DENIED"
    ) {
      // The user's permissions changed since they were loaded; AuthContext reloads them.
      window.dispatchEvent(new CustomEvent("onPermissionDenied", { detail: error.response.data.permission }));
    }

    if (
      error.response?.status === 403 &&
      /account deactivated|company account is suspended/i.test(message)
    ) {
      setAccessToken(null);
      localStorage.removeItem("user");
      if (window.location.pathname !== "/login") {
        window.location.assign("/login");
      }
    }

    if (
      (isExpiredAuthError || error.response?.status === 401) &&
      originalRequest &&
      !originalRequest._retry &&
      !originalRequest.skipAuthRefresh
    ) {
      originalRequest._retry = true;
      try {
        await refreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${accessToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        // Only a definite "session is no longer valid" signs the user out. A timeout,
        // network drop or server error leaves the session alone so the next request
        // can refresh again.
        const refreshStatus = refreshError?.response?.status;
        if (refreshStatus === 401 || refreshStatus === 403) {
          setAccessToken(null);
          localStorage.removeItem("user");
          if (window.location.pathname !== "/login") {
            window.location.assign("/login");
          }
        }
      }
    }

    return Promise.reject(error);
  },
);

/* ------------------------------------------------------------------ *
 * Master-data cache
 *
 * Screens re-fetch the same reference lists on every visit (branches, territories,
 * employees, engineers...), which is what keeps a loading spinner on screen when
 * moving between pages. All services share this axios instance, so caching and
 * de-duplication are applied here once for the whole app.
 *
 * Policy lives in cacheConfig.js, the store in apiCache.js.
 * ------------------------------------------------------------------ */
const rawGet = api.get.bind(api);
api.get = (url, config = {}) => cachedGet(url, config, () => rawGet(url, config));

// A successful write drops the cached reads for that resource, so saved changes
// are visible immediately. Failed writes invalidate too: the server state is unknown.
["post", "put", "patch", "delete"].forEach((method) => {
  const raw = api[method].bind(api);
  api[method] = (url, ...rest) => {
    const result = raw(url, ...rest);
    if (typeof result?.then === "function") {
      result.then(
        () => invalidateApiCache(url),
        () => invalidateApiCache(url),
      );
    } else {
      invalidateApiCache(url);
    }
    return result;
  };
});

export { clearApiCache, invalidateApiCache, cacheStats } from "./apiCache";

export const customerService = {
  getAll: (params) => api.get("/customers", { params }),
  getById: (id) => api.get(`/customers/${id}`),
  create: (data) => api.post("/customers", data),
  update: (id, data) => api.put(`/customers/${id}`, data),
  delete: (id) => api.delete(`/customers/${id}`),
  bulkDelete: (ids) => api.post("/customers/bulk-delete", { ids }),
  bulkUpdate: (ids, updateData) =>
    api.patch("/customers/bulk-update", { ids, updateData }),
  checkDuplicate: (params) => api.get("/customers/check-duplicate", { params }),
  // Customer Edit > Transfer to Branch: moves the customer only, not its invoices or other records.
  transferBranch: (id, branchId) => api.patch(`/customers/${id}/branch`, { branchId }),
};

export const customerAnalyticsService = {
  getDashboardSummary: (params) => api.get("/customers/analytics/dashboard", { params }),
  getSegmentation: (params) => api.get("/customers/analytics/segmentation", { params }),
  getTopCustomers: (params) => api.get("/customers/analytics/top-customers", { params }),
  getChurn: (params) => api.get("/customers/analytics/churn", { params }),
  getCLV: (params) => api.get("/customers/analytics/clv", { params }),
  getGrowth: (params) => api.get("/customers/analytics/growth", { params }),
  getSatisfaction: (params) => api.get("/customers/analytics/satisfaction", { params }),
  getExport: (params) => api.get("/customers/analytics/export", { params }),
  getTable: (params) => api.get("/customers/analytics/table", { params }),
  get360Data: (id) => api.get(`/customers/${id}/360`),
};

export const categoryService = {
  getAll: () => api.get("/categories"),
  create: (data) => api.post("/categories", data),
};


export const productService = {
  getAll: (params) => api.get("/products", { params }),
  getById: (id) => api.get(`/products/${id}`),
  getVendors: (id, availableOnly = false) =>
    api.get(`/products/${id}/vendors${availableOnly ? "?available=true" : ""}`),
  updateVendor: (productId, vendorId, data) =>
    api.patch(`/products/${productId}/vendor/${vendorId}`, data),
  create: (data) => api.post("/products", data),
  update: (id, data) => api.put(`/products/${id}`, data),
  delete: (id) => api.delete(`/products/${id}`),
  bulkDelete: (ids) => api.post("/products/bulk-delete", { ids }),
  getPreCompany: () => api.get("/products/pre-company", { cache: false }),
  adoptPreCompany: (ids) => api.post("/products/pre-company/adopt", { ids }),
  bulkUpdate: (ids, updateData) =>
    api.patch("/products/bulk-update", { ids, updateData }),
};

export const vendorService = {
  getAll: (activeOnly = false, params = {}) =>
    api.get("/vendors", { params: { ...(activeOnly ? { active: true } : {}), ...params } }),
  getById: (id) => api.get(`/vendors/${id}`),
  get360Data: (id) => api.get(`/vendors/${id}/360`),
  create: (data) => api.post("/vendors", data),
  update: (id, data) => api.patch(`/vendors/${id}`, data),
  delete: (id) => api.delete(`/vendors/${id}`),
};

export const quotationService = {
  getAll: (params) => api.get("/quotations", { params }),
  getById: (id) => api.get(`/quotations/${id}`),
  create: (data) => api.post("/quotations", data),
  update: (id, data) => api.put(`/quotations/${id}`, data),
  updateStatus: (id, status) => api.patch(`/quotations/${id}/status`, { status }),
  delete: (id) => api.delete(`/quotations/${id}`),
  finalize: (id) => api.patch(`/quotations/${id}/finalize`),
  downloadPdf: (id) =>
    api.get(`/quotations/${id}/pdf`, { responseType: "blob" }),
  getReports: () => api.get("/quotations/reports"),
  getConversionReport: () => api.get("/quotations/conversion-report"),
  getDraft: (draftKey = "new") => api.get(`/quotations/drafts/${draftKey}`),
  autosaveDraft: (draftKey = "new", payload) =>
    api.put(`/quotations/drafts/${draftKey}`, payload),
  deleteDraft: (draftKey = "new") => api.delete(`/quotations/drafts/${draftKey}`),
};

export const termsService = {
  getAll: (params) => api.get("/terms", { params }),
  create: (data) => api.post("/terms", data),
  update: (id, data) => api.put(`/terms/${id}`, data),
  delete: (id) => api.delete(`/terms/${id}`),
};

export const salespersonService = {
  getAll: (params) => api.get("/salespersons", { params }),
  create: (data) => api.post("/salespersons", data),
  update: (id, data) => api.put(`/salespersons/${id}`, data),
  delete: (id) => api.delete(`/salespersons/${id}`),
};

export const authService = {
  login: (data) => api.post("/auth/login", data),
  forgotPassword: (data) => api.post("/auth/forgot-password", data),
  resetPassword: (token, data) => api.post(`/auth/reset-password/${token}`, data),
  refresh: () => refreshAccessToken(),
  logout: () => api.post("/auth/logout", {}, { skipAuthRefresh: true }),
  logoutAll: () => api.post("/auth/logout-all"),
  getMe: () => api.get("/auth/me"),
  changePassword: (data) => api.post("/auth/change-password", data),
  // Branches this user may work in, plus the branch the server treats as active.
  getBranchOptions: () => api.get("/auth/branches", { cache: false }),
  // The branches this user was given: home branch first, then the rest of their Branch Access.
  getMyBranches: () => api.get("/auth/my-branches", { cache: false }),
  // Persists the active branch server-side. The new branch is sent as the header
  // too, so a stale branch in storage can never block the switch itself.
  setActiveBranch: (branchId) =>
    api.put("/auth/active-branch", { branchId }, {
      headers: { "x-active-branch": branchId },
    }),
};

export const userService = {
  getAll: (params) => api.get("/users", { params }),
  getActivity: (params) => api.get("/users/activity", { params }),
  exportActivity: (params) => api.get("/users/activity/export", { params, responseType: "blob" }),
  create: (data) => api.post("/users", data),
  updateProfile: (data) => api.put("/users/profile", data),
  getNote: () => api.get("/users/note"),
  updateNote: (note) => api.put("/users/note", { note }),
  // Sidebar Favourites: the menu paths the user starred.
  getFavouriteMenus: () => api.get("/users/favourite-menus", { cache: false }),
  updateFavouriteMenus: (paths) => api.put("/users/favourite-menus", { paths }),
  updateRole: (id, role, params) => api.patch(`/users/${id}/role`, { role }, { params }),
  update: (id, data, params) => api.put(`/users/${id}`, data, { params }),
  delete: (id, params) => api.delete(`/users/${id}`, { params }),
  // payload: { permissions } (the full set the user should have) or { customPermissions: {} } (back to role defaults)
  updatePermissions: (id, payload, params) => api.put(`/users/${id}/permissions`, payload, { params }),
  // mgrRemoved: the MGR values the user no longer sees ([] = sees every value)
  updateMgrAccess: (id, mgrRemoved, params) => api.put(`/users/${id}/mgr-access`, { mgrRemoved }, { params }),
  getMgrHiddenSerials: (id, params) => api.get(`/users/${id}/mgr-access/hidden-serials`, { params }),
  updateBranches: (id, assignedBranches, params) => api.put(`/users/${id}/branches`, { assignedBranches }, { params }),
};

export const branchService = {
  getAll: (params) => api.get("/branches", { params }),
  getById: (id) => api.get(`/branches/${id}`),
  create: (data) => api.post("/branches", data),
  update: (id, data) => api.put(`/branches/${id}`, data),
  delete: (id) => api.delete(`/branches/${id}`),
  getNextEmployeeId: (branchId) => api.get(`/branches/${branchId}/next-emp-id`),
};

export const authorizationService = {
  getAll: (params) => api.get("/authorization", { params }),
  getMy: () => api.get("/authorization/me"),
  update: (role, permissions, params, extra = {}) =>
    api.put(`/authorization/${role}`, { permissions, ...extra }, { params }),
  initialize: (params) => api.post("/authorization/initialize", {}, { params }),
  createRole: (label, description, params) =>
    api.post("/authorization/roles", { label, description }, { params }),
  updateRoleMeta: (role, label, description, params) =>
    api.patch(`/authorization/roles/${role}`, { label, description }, { params }),
  deleteRole: (role, params) => api.delete(`/authorization/roles/${role}`, { params }),
};

export const superAdminService = {
  getCompanyStats: () => api.get("/super-admin/company-stats"),
  getCompanies: () => api.get("/super-admin/companies"),
  getUsers: (params) => api.get("/super-admin/users", { params }),
  getAuditLogs: (params) => api.get("/super-admin/audit-logs", { params }),
  updateCompanyStatus: (id, data) => api.patch(`/super-admin/companies/${id}/status`, data),
  updateUserStatus: (id, data) => api.patch(`/super-admin/users/${id}/status`, data),
};


// Division Master and Segment Master (Division -> Segment).
export const divisionService = {
  getAll: (params = {}) => api.get("/divisions", { params }),
  create: (data) => api.post("/divisions", data),
  update: (id, data) => api.put(`/divisions/${id}`, data),
  delete: (id) => api.delete(`/divisions/${id}`),
};

export const segmentService = {
  getAll: (params = {}) => api.get("/segments", { params }),
  create: (data) => api.post("/segments", data),
  update: (id, data) => api.put(`/segments/${id}`, data),
  delete: (id) => api.delete(`/segments/${id}`),
  getTemplate: () => api.get("/segments/template", { responseType: "blob" }),
  exportAll: () => api.get("/segments/export", { responseType: "blob" }),
  import: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/segments/import", formData, { headers: { "Content-Type": "multipart/form-data" } });
  },
};

export const mgrService = {
  getAll: (type, params = {}) => api.get("/mgrs", { params: { ...(type ? { type } : {}), ...params } }),
  getById: (id) => api.get(`/mgrs/${id}`),
  getInfo: () => api.get("/mgrs/info"),
  updateInfo: (infoText) => api.put("/mgrs/info", { infoText }),
  create: (data) => api.post("/mgrs", data),
  update: (id, data) => api.put(`/mgrs/${id}`, data),
  delete: (id) => api.delete(`/mgrs/${id}`),
};

// One BOM per FG serial number, entered on the BOM Master form; complaint screens only read it.
export const bomService = {
  getAll: (params = {}) => api.get("/bom", { params }),
  // `parent`: the BOM the page was opened from, so sequence numbers follow that path.
  getById: (id, parent) => api.get(`/bom/${id}`, { params: parent ? { parent } : {} }),
  create: (data) => api.post("/bom", data),
  update: (id, data) => api.put(`/bom/${id}`, data),
  // BOM screens deactivate instead of deleting; the hard delete stays for administrators.
  setStatus: (id, status, reason = "") => api.patch(`/bom/${id}/status`, { status, reason }),
  delete: (id) => api.delete(`/bom/${id}`),
  searchMaterials: (q) => api.get("/bom/materials", { params: { q } }),
  // One BOM per product: the BOM this product already has, if any.
  checkProduct: (code, excludeId) => api.get("/bom/check-product", { params: { code, excludeId } }),
  exportToExcel: (id) => api.get(`/bom/${id}/export`, { responseType: "blob" }),
  // BOM plus its sub-BOMs, for Export to PDF.
  getForPrint: (id) => api.get(`/bom/${id}/print`),
  downloadTemplate: () => api.get("/bom/template", { responseType: "blob" }),
  upload: (file) => {
    const form = new FormData();
    form.append("file", file);
    return api.post("/bom/upload", form, { headers: { "Content-Type": "multipart/form-data" } });
  },
  // Products only (BOMs that are not a component of another BOM); assemblies open from their product.
  getProducts: (params = {}) => api.get("/bom", { params: { ...params, level: "product" } }),
  // Adds an assembly under a product's BOM and gives it a BOM of its own.
  createAssembly: (id, data) => api.post(`/bom/${id}/assemblies`, data),
  // Component lines. The backend assigns the hierarchical number; parent is the BOM the page was
  // opened from, so the returned numbers follow the same path as the screen.
  addComponent: (id, data, parent) => api.post(`/bom/${id}/components`, data, { params: parent ? { parent } : {} }),
  moveComponent: (id, lineId, targetBomId, parent) =>
    api.post(`/bom/${id}/components/${lineId}/move`, { targetBomId }, { params: parent ? { parent } : {} }),
  renumberComponents: (id, parent) => api.post(`/bom/${id}/renumber`, {}, { params: parent ? { parent } : {} }),
  // Import Components on BOM Details: mode 'replace' or 'append'.
  downloadComponentTemplate: () => api.get("/bom/components/template", { responseType: "blob" }),
  importComponents: (id, file, mode = "replace") => {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    return api.post(`/bom/${id}/components/import`, form, { headers: { "Content-Type": "multipart/form-data" } });
  },
  getBySerial: (serialNumber) => api.get(`/bom/serial/${encodeURIComponent(serialNumber)}`),
};

// Serial No Transfer: customer-wise ownership history of sold serial numbers.
export const serialTransferService = {
  listSerials: (params = {}) => api.get("/serial-transfers/serials", { params }),
  // Employees of every branch, each as their customer (Serial No Transfer's customer picker).
  employeeCustomers: (params = {}) => api.get("/serial-transfers/employee-customers", { params, cache: false }),
  exportSerials: (params = {}) => api.get("/serial-transfers/serials/export", { params, responseType: "blob" }),
  getSerial: (assetId) => api.get(`/serial-transfers/serials/${assetId}`),
  getSerialTickets: (assetId) => api.get(`/serial-transfers/serials/${assetId}/tickets`, { cache: false }),
  // The serial's values of its product's Attribute Master fields.
  getAttributes: (assetId) => api.get(`/serial-transfers/serials/${assetId}/attributes`, { cache: false }),
  saveAttributes: (assetId, attributes) => api.put(`/serial-transfers/serials/${assetId}/attributes`, { attributes }),
  updateAssetNo: (assetId, assetNo) => api.put(`/serial-transfers/serials/${assetId}/asset-no`, { assetNo }),
  updateWarrantyEnd: (assetId, warrantyEnd) => api.put(`/serial-transfers/serials/${assetId}/warranty-end`, { warrantyEnd }),
  transfer: (assetId, data) => api.post(`/serial-transfers/serials/${assetId}/transfer`, data),
  // An earlier customer recorded afterwards; stays inactive.
  addPastEntry: (assetId, data) => api.post(`/serial-transfers/serials/${assetId}/past-entry`, data),
  listHistory: (params = {}) => api.get("/serial-transfers/history", { params }),
  // Customer Activity Log: ownership = Active (current owners) | Inactive (earlier owners).
  listActivity: (params = {}) => api.get("/serial-transfers/activity", { params }),
  exportActivity: (params = {}) => api.get("/serial-transfers/activity/export", { params, responseType: "blob" }),
  // User Log: who did what to which serial number.
  listUserLog: (params = {}) => api.get("/serial-transfers/user-log", { params, cache: false }),
  exportUserLog: (params = {}) => api.get("/serial-transfers/user-log/export", { params, responseType: "blob", cache: false }),
  listBranchTransfers: (params = {}) => api.get("/serial-transfers/branch-transfers", { params }),
  createBranchTransfer: (data) => api.post("/serial-transfers/branch-transfers", data),
  getTransferBranches: () => api.get("/serial-transfers/branch-transfers/branches"),
  searchBranchSerials: (params = {}) => api.get("/serial-transfers/branch-transfers/serials", { params }),
  // Employee Master > Assign Asset / Asset Transfer: company items given to employees.
  employeeAssets: (employeeId) => api.get(`/serial-transfers/employees/${employeeId}/assets`, { cache: false }),
  assignableAssets: (params = {}) => api.get("/serial-transfers/employees/assignable-assets", { params, cache: false }),
  assignEmployeeAssets: (employeeId, data) => api.post(`/serial-transfers/employees/${employeeId}/assets`, data),
  transferEmployeeAsset: (employeeId, assetId, data) => api.post(`/serial-transfers/employees/${employeeId}/assets/${assetId}/transfer`, data),
  moveEmployeeAssetsHome: (employeeId) => api.post(`/serial-transfers/employees/${employeeId}/assets/move-home`, {}),
  employeeAssetLog: (employeeId, assetId) => api.get(`/serial-transfers/employees/${employeeId}/assets/${assetId}/log`, { cache: false }),
  getSerialBranchHistory: (assetId) => api.get(`/serial-transfers/branch-transfers/serials/${assetId}`),
};

// MGR Asset Dashboard: serial counts per product, each product with its MGR 1-5.
export const assetDashboardService = {
  mgrSummary: (params = {}) => api.get('/asset-dashboard/mgr', { params, cache: false }),
  mgrSerials: (params = {}) => api.get('/asset-dashboard/mgr/serials', { params, cache: false }),
  exportMgrSerials: (params = {}) => api.get('/asset-dashboard/mgr/serials/export', { params, responseType: 'blob', cache: false, timeout: 180000 }),
};

// Own Assets: company items held by the user (mine), their manager (manager) and their team (team).
export const ownAssetService = {
  list: (view) => api.get(`/own-assets/${view}`, { cache: false }),
  assignable: (view, params = {}) => api.get(`/own-assets/${view}/assignable`, { params, cache: false }),
  assign: (view, data) => api.post(`/own-assets/${view}/assign`, data),
  log: (view, assetId) => api.get(`/own-assets/${view}/${assetId}/log`, { cache: false }),
  update: (view, assetId, data) => api.put(`/own-assets/${view}/${assetId}`, data),
  takeBack: (view, assetId, data) => api.post(`/own-assets/${view}/${assetId}/return`, data),
};

export const companySettingsService = {
  get: () => api.get("/company-settings"),
  update: (data) => api.put("/company-settings", data),
  // Only the two logos printed on the RCA sheet.
  updateRcaLogos: (data) => api.put("/company-settings/rca-logos", data),
};

export const siteService = {
  getAll: (customerId) =>
    api.get(`/sites${customerId ? `?customerId=${customerId}` : ""}`),
  create: (data) => api.post("/sites", data),
};

export const uploadService = {
  uploadImage: (file) => {
    const formData = new FormData();
    formData.append("image", file);
    return api.post("/upload/image", formData, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });
  },
  uploadPdf: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/upload/pdf", formData, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });
  },
};

// Imports save every row before they answer, which takes longer than the default 15 s timeout
// for large files; the server reports progress meanwhile (GET /import/progress).
const IMPORT_UPLOAD_TIMEOUT = 15 * 60 * 1000;

// The import screen names the upload it is about to send (setNextImportId), so it can follow
// that upload's progress with getProgressById; the next import request carries the name.
let nextImportId = null;
export const setNextImportId = (id) => {
  nextImportId = id || null;
};
const nextImportHeaders = () => {
  const id = nextImportId;
  nextImportId = null;
  return id ? { "X-Import-Id": id } : {};
};

export const importService = {
  importProducts: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/products", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importCustomers: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/customers", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importVendors: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/vendors", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importPriceBooks: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/price-books", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importPriceBookItems: (file, priceBookId) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post(`/import/price-book-items/${priceBookId}`, formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importAttributes: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/attributes", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importAttributeMaster: (file, mgr3Id) => {
    const formData = new FormData();
    formData.append("file", file);
    if (mgr3Id) formData.append("mgr3Id", mgr3Id);
    return api.post("/import/attribute-master", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importPlanning: (file, financialYear, onUploadProgress) => {
    const formData = new FormData();
    formData.append("file", file);
    if (financialYear) formData.append("financialYear", financialYear);
    return api.post("/import/planning", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
      onUploadProgress,
    });
  },
  getProductTemplate: () =>
    api.get("/import/template/products", { responseType: "blob" }),
  getAttributeTemplate: () =>
    api.get("/import/template/attributes", { responseType: "blob" }),
  getAttributeMasterTemplate: () =>
    api.get("/import/template/attribute-master", { responseType: "blob" }),
  getCustomerTemplate: () =>
    api.get("/import/template/customers", { responseType: "blob" }),
  getPlanningTemplate: (financialYear) =>
    api.get("/import/template/planning", {
      responseType: "blob",
      params: financialYear ? { financialYear } : undefined,
    }),
  getVendorTemplate: () =>
    api.get("/import/template/vendors", { responseType: "blob" }),
  getPriceBookTemplate: () =>
    api.get("/import/template/price-books", { responseType: "blob" }),
  getPriceBookItemTemplate: () =>
    api.get("/import/template/price-book-items", { responseType: "blob" }),
  importWarranties: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/warranties", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  importAmcs: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/amcs", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  getWarrantyTemplate: () =>
    api.get("/import/template/warranties", { responseType: "blob" }),
  getAmcTemplate: () =>
    api.get("/import/template/amcs", { responseType: "blob" }),
  importTickets: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/tickets", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  getTicketTemplate: () =>
    api.get("/import/template/tickets", { responseType: "blob" }),
  importEmployees: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/employees", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  getEmployeeTemplate: () =>
    api.get("/import/template/employees", { responseType: "blob" }),
  importContacts: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/contacts", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  getContactTemplate: () =>
    api.get("/import/template/contacts", { responseType: "blob" }),
  importContracts: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/contracts", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
    });
  },
  getContractTemplate: () =>
    api.get("/import/template/contracts", { responseType: "blob" }),
  importTenders: (file, onUploadProgress) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/tenders", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
      onUploadProgress,
    });
  },
  getTenderTemplate: () =>
    api.get("/import/template/tenders", { responseType: "blob" }),
  importAssets: (file, onUploadProgress, signal) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/import/assets", formData, {
      timeout: IMPORT_UPLOAD_TIMEOUT,
      headers: { "Content-Type": "multipart/form-data", ...nextImportHeaders() },
      onUploadProgress,
      signal,
    });
  },
  getAssetTemplate: () =>
    api.get("/import/template/assets", { responseType: "blob" }),
  // Live counts of the latest import of a module, while its upload is still saving (404 when none).
  getProgress: (module) =>
    api.get("/import/progress", { params: { module }, timeout: 10000 }),
  getProgressById: (id) =>
    api.get(`/import/progress/${encodeURIComponent(id)}`, { timeout: 10000 }),
};

export const attributeService = {
  // Any MGR level: the route and field names are from when only MGR3 had attributes.
  getByMgr: (mgrId) => api.get(`/attributes/mgr3/${mgrId}`),
  create: (data) => api.post("/attributes", data),
  update: (id, data) => api.put(`/attributes/${id}`, data),
  delete: (id) => api.delete(`/attributes/${id}`),
};

export const productAttributeService = {
  getAll: () => api.get("/product-attributes"),
  getByProductCode: (code) => api.get(`/product-attributes/${code}`),
  save: (data) => api.post("/product-attributes", data),
  delete: (id) => api.delete(`/product-attributes/${id}`),
};

export const voucherService = {
  getAll: (params = {}) => api.get("/vouchers", { params }),
  getById: (id) => api.get(`/vouchers/${id}`),
  create: (data) => api.post("/vouchers", data),
  update: (id, data) => api.put(`/vouchers/${id}`, data),
  delete: (id) => api.delete(`/vouchers/${id}`),
};

export const enquiryService = {
  getAll: (params) => {
    const cleanedParams = {};
    if (params) {
      Object.keys(params).forEach(key => {
        const val = params[key];
        if (val !== '' && val !== null && val !== undefined && val !== 'null' && val !== 'undefined') {
          cleanedParams[key] = val;
        }
      });
    }
    return api.get("/enquiries", { params: cleanedParams });
  },
  getById: (id) => api.get(`/enquiries/${id}`),
  create: (data) => api.post("/enquiries", data),
  update: (id, data) => api.put(`/enquiries/${id}`, data),
  delete: (id) => api.delete(`/enquiries/${id}`),
  searchHierarchical: (query) => api.get("/enquiries/search-hierarchical", { params: { q: query } }),
};

export const analyticsService = {
  getSummary: (params) => api.get("/analytics/summary", { params }),
  getStages: (params) => api.get("/analytics/stages", { params }),
  getTrends: (period, params) =>
    api.get("/analytics/trends", { params: { period, ...params } }),
  getFollowUps: (params) => api.get("/analytics/followups", { params }),
  getCustomers: (params) => api.get("/analytics/customers", { params }),
  getVendors: (params) => api.get("/analytics/vendors", { params }),
  getProducts: (params) => api.get("/analytics/products", { params }),
  getUsers: (params) => api.get("/analytics/users", { params }),
  getProbability: (params) => api.get("/analytics/probability", { params }),
  getHealth: (params) => api.get("/analytics/health", { params }),
  exportReport: (type, params) =>
    api.get("/analytics/export", { params: { type, ...params } }),
  getDailyReport: (date) => api.get("/analytics/daily-report", { params: date ? { date } : {} }),
  saveDailyReport: (data) => api.put("/analytics/daily-report", data),
};

export const planningService = {
  getAll: (params = {}) => api.get("/planning", { params }),
  create: (data) => api.post("/planning", data),
  update: (id, data) => api.put(`/planning/${id}`, data),
  delete: (id) => api.delete(`/planning/${id}`),
  getMGRReport: (financialYear, type, filters = {}) =>
    api.get("/planning/mgr-report", {
      params: {
        financialYear,
        type,
        ...filters,
      },
    }),
};

export const notificationService = {
  getUnread: () => api.get("/notifications/unread"),
  getAll: () => api.get("/notifications"),
  markAsRead: (id) => api.patch(`/notifications/${id}/read`),
  dismiss: (id) => api.patch(`/notifications/${id}/dismiss`),
};

export const systemUpdateService = {
  getAll: () => api.get("/system-updates"),
  getLatest: () => api.get("/system-updates/latest"),
  create: (data) => api.post("/system-updates", data),
};

export const statusService = {
  getAll: (params) => api.get("/statuses", { params }),
  create: (data) => api.post("/statuses", data),
  update: (id, data) => api.put(`/statuses/${id}`, data),
  delete: (id) => api.delete(`/statuses/${id}`),
};

export const territoryService = {
  getAll: (params) => api.get("/territories", { params }),
  create: (data) => api.post("/territories", data),
  update: (id, data) => api.put(`/territories/${id}`, data),
  delete: (id) => api.delete(`/territories/${id}`),
};

export const footerPageService = {
  getAll: () => api.get("/footer-pages"),
  getBySlug: (slug) => api.get(`/footer-pages/${slug}`),
  update: (slug, data) => api.put(`/footer-pages/${slug}`, data),
};

// My Profile (header > My Profile): the signed-in user's own details, photo, leaves and documents.
export const myProfileService = {
  get: () => api.get("/my-profile", { cache: false }),
  setPhoto: (photo) => api.put("/my-profile/photo", { photo }),
  getLeaves: (params = {}) => api.get("/my-profile/leaves", { params, cache: false }),
  applyLeave: (data) => api.post("/my-profile/leaves", data),
  cancelLeave: (id) => api.post(`/my-profile/leaves/${id}/cancel`),
  getTeamLeaves: () => api.get("/my-profile/team-leaves", { cache: false }),
  decideTeamLeave: (id, data) => api.post(`/my-profile/team-leaves/${id}/decision`, data),
  getDocuments: () => api.get("/my-profile/documents", { cache: false }),
  uploadDocument: (data) => api.post("/my-profile/documents", data),
  downloadDocument: (id) => api.get(`/my-profile/documents/${id}/download`, { responseType: "blob", cache: false }),
  deleteDocument: (id) => api.delete(`/my-profile/documents/${id}`),
};

// Help: user manual PDFs of each module. Files are up to 15 MB, longer than the default 15 s on a slow line.
const MANUAL_FILE_TIMEOUT = 5 * 60 * 1000;
export const helpManualService = {
  list: () => api.get("/help-manuals", { cache: false }),
  upload: ({ module, title, file }) => {
    const formData = new FormData();
    formData.append("module", module);
    formData.append("title", title);
    formData.append("file", file);
    return api.post("/help-manuals", formData, { timeout: MANUAL_FILE_TIMEOUT, headers: { "Content-Type": "multipart/form-data" } });
  },
  file: (id) => api.get(`/help-manuals/${id}/file`, { responseType: "blob", cache: false, timeout: MANUAL_FILE_TIMEOUT }),
  remove: (id) => api.delete(`/help-manuals/${id}`),
  restoreSupplied: () => api.post("/help-manuals/restore-supplied"),
};

export const payrollService = {
  // Employee Profiles
  getEmployees: (params) => api.get("/payroll/employees", { params }),
  getEmployee: (id) => api.get(`/payroll/employees/${id}`),
  createEmployee: (data) => api.post("/payroll/employees", data),
  updateEmployee: (id, data) => api.put(`/payroll/employees/${id}`, data),
  // Branch Transfer: moves the employee (same record, same Employee ID) to another branch.
  transferEmployeeBranch: (id, branchId, reason) => api.put(`/payroll/employees/${id}/branch`, { branchId, reason }),
  updateReportingManager: (id, reportingTo) => api.put(`/payroll/employees/${id}/reporting`, { reportingTo }),
  batchAssignBranchAndId: (assignments) => api.post("/payroll/employees/batch-assign-branch-id", { assignments }),
  createVacantPosition: (data) => api.post("/payroll/employees/vacant-position", data),
  updateKra: (id, kraList) => api.put(`/payroll/employees/${id}/kra`, { kraList }),
  updateEmployeeStructure: (id, data) => api.put(`/payroll/employees/${id}/structure`, data),
  deleteEmployee: (id) => api.delete(`/payroll/employees/${id}`),

  // Departments
  getDepartments: () => api.get("/payroll/departments"),
  createDepartment: (data) => api.post("/payroll/departments", data),
  updateDepartment: (id, data) => api.put(`/payroll/departments/${id}`, data),
  deleteDepartment: (id) => api.delete(`/payroll/departments/${id}`),

  // Designations
  getDesignations: () => api.get("/payroll/designations"),
  createDesignation: (data) => api.post("/payroll/designations", data),
  updateDesignation: (id, data) => api.put(`/payroll/designations/${id}`, data),
  deleteDesignation: (id) => api.delete(`/payroll/designations/${id}`),

  // Settings
  getSettings: () => api.get("/payroll/settings"),
  getPublicSettings: () => api.get("/payroll/settings/public"),
  updateSettings: (data) => api.put("/payroll/settings", data),

  // Employee Self-Service
  getMyPayslips: () => api.get("/payroll/my-payslips"),

  // Runs
  getRuns: () => api.get("/payroll/runs"),
  createRun: (data) => api.post("/payroll/runs", data),
  getRunDetails: (id) => api.get(`/payroll/runs/${id}`),
  calculateRun: (id) => api.post(`/payroll/runs/${id}/calculate`),
  approveRun: (id) => api.post(`/payroll/runs/${id}/approve`),
  lockRun: (id) => api.post(`/payroll/runs/${id}/lock`),
  updateEmployeeSummary: (runId, summaryId, data) => api.put(`/payroll/runs/${runId}/employee/${summaryId}`, data),
  updatePaymentDetails: (runId, summaryId, data) => api.put(`/payroll/runs/${runId}/employee/${summaryId}/payment`, data),
  getEmployeeSummary: (runId, summaryId) => api.get(`/payroll/runs/${runId}/employee/${summaryId}`),

  // Letters
  getLetters: () => api.get("/payroll/letters"),
  getLetter: (id) => api.get(`/payroll/letters/${id}`),
  createLetter: (data) => api.post("/payroll/letters", data),
  deleteLetter: (id) => api.delete(`/payroll/letters/${id}`),

  // Reports
  getReports: (params) => api.get("/payroll/reports", { params }),

  // Audit Logs
  getAuditLogs: () => api.get("/payroll/audit-logs"),
};

export const meetingService = {
  getAll: (params) => api.get("/meetings", { params }),
  getById: (id) => api.get(`/meetings/${id}`),
  create: (data) => api.post("/meetings", data),
  update: (id, data) => api.put(`/meetings/${id}`, data),
  delete: (id) => api.delete(`/meetings/${id}`),
  getStats: () => api.get("/meetings/stats"),
  getUserSummary: () => api.get("/meetings/user-summary"),
  getMonthlySummary: () => api.get("/meetings/monthly-summary"),
  getClientHistory: (relatedRecordId) => api.get("/meetings/client-history", { params: { relatedRecordId } }),
};

export const contactService = {
  getAll: (params = {}) => api.get("/contacts", { params }),
  getById: (id) => api.get(`/contacts/${id}`),
  get360Data: (id) => api.get(`/contacts/${id}/360`),
  create: (data) => api.post("/contacts", data),
  update: (id, data) => api.put(`/contacts/${id}`, data),
  delete: (id) => api.delete(`/contacts/${id}`),
};

export const salesService = {
  // Deal Sources
  getSources: () => api.get("/sales/deals/sources"),
  createSource: (data) => api.post("/sales/deals/sources", data),
  deleteSource: (id) => api.delete(`/sales/deals/sources/${id}`),

  // Pipelines
  getPipelines: () => api.get("/sales/pipelines"),
  getPipeline: (id) => api.get(`/sales/pipelines/${id}`),
  createPipeline: (data) => api.post("/sales/pipelines", data),
  updatePipeline: (id, data) => api.put(`/sales/pipelines/${id}`, data),
  deletePipeline: (id) => api.delete(`/sales/pipelines/${id}`),
  seedPipelines: () => api.post("/sales/pipelines/seed-defaults"),

  // Deals
  getDeals: (params = {}) => api.get("/sales/deals", { params }),
  getDealBoard: (pipelineId, params = {}) => api.get(`/sales/deals/board/${pipelineId}`, { params }),
  getDeal: (id) => api.get(`/sales/deals/${id}`),
  createDeal: (data) => api.post("/sales/deals", data),
  updateDeal: (id, data) => api.put(`/sales/deals/${id}`, data),
  updateDealStage: (id, stageId) => api.patch(`/sales/deals/${id}/stage`, { stageId }),
  markDealLost: (id, lostReason) => api.patch(`/sales/deals/${id}/lost`, { lostReason }),
  reopenDeal: (id) => api.patch(`/sales/deals/${id}/reopen`),
  deleteDeal: (id) => api.delete(`/sales/deals/${id}`),
  addDealActivity: (id, data) => api.post(`/sales/deals/${id}/activity`, data),
  getDealActivities: (id) => api.get(`/sales/deals/${id}/activities`),

  // Targets
  getTargets: (params = {}) => api.get("/sales/targets", { params }),
  createTarget: (data) => api.post("/sales/targets", data),
  bulkCreateTargets: (targets) => api.post("/sales/targets/bulk", { targets }),
  updateTarget: (id, data) => api.put(`/sales/targets/${id}`, data),
  deleteTarget: (id) => api.delete(`/sales/targets/${id}`),

  // Forecast
  getForecastDashboard: () => api.get("/sales/forecast/dashboard"),
  getRevenueForecast: (params = {}) => api.get("/sales/forecast/revenue", { params }),
  getForecastAccuracy: () => api.get("/sales/forecast/accuracy"),
  getRevenueTrends: () => api.get("/sales/forecast/trends"),
  takeSnapshot: () => api.post("/sales/forecast/snapshot"),

  // Analytics
  getPipelineFunnel: (pipelineId) => api.get(`/sales/analytics/funnel/${pipelineId}`),
  getStageDropoff: () => api.get("/sales/analytics/dropoff"),
  getStuckDeals: () => api.get("/sales/analytics/stuck"),
  getSalespersonAnalytics: () => api.get("/sales/analytics/salesperson"),
  getPipelineVelocity: () => api.get("/sales/analytics/velocity"),
  getSourceAnalytics: () => api.get("/sales/analytics/source"),
  getAllActivities: (params = {}) => api.get("/sales/analytics/activities", { params }),
};

export const pricingAnalyticsService = {
  getRevenueAnalytics: () => api.get("/sales/revenue-analytics"),
  getPricingInsights: (params) => api.get("/sales/pricing-insights", { params }),
};

export const csmService = {
  getStats: (params = {}) => api.get("/csm/dashboard", { params }),
  getDashboardFilters: () => api.get("/csm/dashboard/filters"),
  getDashboardBranchSummary: (params = {}) => api.get("/csm/dashboard/branch-summary", { params }),
  // CSM Insights (named logins only): figures for the filters in `params`, and what the filters offer.
  getInsights: (params = {}) => api.get("/csm/insights", { params, cache: false }),
  getInsightFilters: (params = {}) => api.get("/csm/insights/filters", { params, cache: false }),
  getTicketCustomers: (params = {}) => api.get("/csm/tickets/customers", { params }),
  // Customers of the active branch for the Raise Ticket form: { search, limit } (at most 50 a call).
  getTicketCustomerOptions: (params = {}) => api.get("/csm/tickets/customer-options", { params, cache: false }),
  getTickets: (params = {}) => api.get("/csm/tickets", { params }),
  // `branchId` reads the ticket in that branch (checked by the server) without changing the working branch.
  getTicketById: (id, { branchId } = {}) => api.get(`/csm/tickets/${id}`, branchId
    ? { headers: { "x-active-branch": String(branchId) }, cache: false }
    : {}),
  createTicket: (data) => api.post("/csm/tickets", data),
  // The customer typed on a manual ticket: { customerName, mobile, email, branchId }; an existing one
  // of that name is returned instead of a second one.
  createTicketCustomer: (data) => api.post("/csm/tickets/customers", data),
  updateTicket: (id, data) => api.put(`/csm/tickets/${id}`, data),
  getTicketBranchOptions: () => api.get('/csm/tickets/branch-options', { cache: false }),
  getTeamMembers: () => api.get("/csm/tickets/team-members", { cache: false }),
  // `branchId`: the ticket's branch, when it is not the working branch (checked by the server).
  assignTicket: (id, data, { branchId } = {}) => api.patch(`/csm/tickets/${id}/assign`, data, branchId
    ? { headers: { "x-active-branch": String(branchId) } }
    : {}),
  updateTicketStatus: (id, status, isFirstCallResolved) => api.patch(`/csm/tickets/${id}/status`, { status, isFirstCallResolved }),
  getReportData: (params = {}) => api.get("/csm/reports", { params }),
  addComment: (id, data) => api.post(`/csm/tickets/${id}/comments`, data),
  reassignTicket: (id, data) => api.post(`/csm/tickets/${id}/reassign`, data),
  escalateTicket: (id) => api.patch(`/csm/tickets/${id}/escalate`),
  submitFeedback: (id, data) => api.post(`/csm/tickets/${id}/feedback`, data),
  updateTicketLocation: (id, data) => api.patch(`/csm/tickets/${id}/location`, data),
  updateRca: (id, data) => api.patch(`/csm/tickets/${id}/rca`, data),

  getRcaReports: (params = {}) => api.get("/csm/rca-reports", { params }),
  getRcaReportById: (id) => api.get(`/csm/rca-reports/${id}`),
  createRcaReport: (data) => api.post("/csm/rca-reports", data),
  updateRcaReport: (id, data) => api.put(`/csm/rca-reports/${id}`, data),
  deleteRcaReport: (id) => api.delete(`/csm/rca-reports/${id}`),
  // The report as the Why-Why Analysis Sheet in Excel, laid out like the printed sheet.
  exportRcaSheet: (id) => api.get(`/csm/rca-reports/${id}/sheet.xlsx`, { responseType: "blob" }),

  getVisits: (params = {}) => api.get("/csm/visits", { params }),
  getVisitById: (id) => api.get(`/csm/visits/${id}`),
  createVisit: (data) => api.post("/csm/visits", data),
  checkInVisit: (id, data) => api.post(`/csm/visits/${id}/check-in`, data),
  checkOutVisit: (id, data) => api.post(`/csm/visits/${id}/check-out`, data),
  rescheduleVisit: (id, data) => api.patch(`/csm/visits/${id}/reschedule`, data),

  checkInAttendance: (data) => api.post("/csm/attendance/check-in", data),
  checkOutAttendance: (data) => api.post("/csm/attendance/check-out", data),
  getAttendance: (params = {}) => api.get("/csm/attendance", { params }),
  getActiveAttendance: () => api.get("/csm/attendance/active"),

  verifyEntitlements: (params = {}) => api.get("/csm/entitlements/verify", { params }),
  getWarranties: () => api.get("/csm/warranties"),
  createWarranty: (data) => api.post("/csm/warranties", data),
  lookupWarrantySerial: (params) => api.get("/csm/warranties/serial-lookup", { params }),
  getAmcs: () => api.get("/csm/amcs"),
  createAmc: (data) => api.post("/csm/amcs", data),
  getAssets: (params = {}) => api.get("/csm/assets", { params }),
  exportAssets: (params = {}) => api.get("/csm/assets/export", { params, responseType: "blob" }),
  createAsset: (data) => api.post("/csm/assets", data),
  createSingleAsset: (data) => api.post("/csm/assets/single", data),
  updateAsset: (id, data) => api.put(`/csm/assets/${id}`, data),
  returnAsset: (id, returnReason) => api.post(`/csm/assets/${id}/return`, { returnReason }),
  getReturnHistory: (params = {}) => api.get("/csm/assets/return-history", { params }),
  getUploadHistory: (params = {}) => api.get("/csm/assets/upload-history", { params, cache: false }),
  getAssetSummary: (params = {}) => api.get("/csm/assets/summary", { params }),
  getAssetActivity: (serialNumber, params = {}) => api.get("/csm/assets/activity", { params: { serialNumber, ...params } }),
  searchSerialNumbers: (q) => api.get("/csm/assets/search-serials", { params: { q } }),
  lookupEntryCustomer: (code) => api.get("/csm/assets/customer-lookup", { params: { code }, cache: false }),

  getArticles: (params = {}) => api.get("/csm/kb", { params }),
  getArticleById: (id) => api.get(`/csm/kb/${id}`),
  createArticle: (data) => api.post("/csm/kb", data),
  updateArticle: (id, data) => api.put(`/csm/kb/${id}`, data),
  deleteArticle: (id) => api.delete(`/csm/kb/${id}`),

  seedMasters: () => api.post("/csm/masters/seed"),
  seedMhData: () => api.post("/csm/masters/seed-mh"),
  seedKbData: () => api.post("/csm/masters/seed-kb"),
  getCategories: () => api.get("/csm/masters/categories"),
  createCategory: (data) => api.post("/csm/masters/categories", data),
  updateCategory: (id, data) => api.put(`/csm/masters/categories/${id}`, data),
  deleteCategory: (id) => api.delete(`/csm/masters/categories/${id}`),

  getProblems: (params = {}) => api.get("/csm/masters/problems", { params }),
  createProblem: (data) => api.post("/csm/masters/problems", data),
  updateProblem: (id, data) => api.put(`/csm/masters/problems/${id}`, data),
  deleteProblem: (id) => api.delete(`/csm/masters/problems/${id}`),

  getComplaintTypes: () => api.get("/csm/masters/complaint-types", { cache: false }),
  createComplaintType: (data) => api.post("/csm/masters/complaint-types", data),
  updateComplaintType: (id, data) => api.put(`/csm/masters/complaint-types/${id}`, data),
  deleteComplaintType: (id) => api.delete(`/csm/masters/complaint-types/${id}`),
  addComplaintDetail: (id, detail) => api.post(`/csm/masters/complaint-types/${id}/details`, { detail }),
  updateComplaintDetail: (id, from, to) => api.put(`/csm/masters/complaint-types/${id}/details`, { from, to }),
  deleteComplaintDetail: (id, detail) => api.delete(`/csm/masters/complaint-types/${id}/details`, { params: { detail } }),

  // Discom, Circle, Division, Sub Division, Section (params: level, parentId, active)
  getDiscomAreas: (params) => api.get("/csm/masters/discom-areas", { params, cache: false }),
  createDiscomArea: (data) => api.post("/csm/masters/discom-areas", data),
  updateDiscomArea: (id, data) => api.put(`/csm/masters/discom-areas/${id}`, data),
  deleteDiscomArea: (id) => api.delete(`/csm/masters/discom-areas/${id}`),
  getDiscomAreaTemplate: () => api.get("/csm/masters/discom-areas/template", { responseType: "blob" }),

  getSources: () => api.get("/csm/masters/sources"),
  createSource: (data) => api.post("/csm/masters/sources", data),
  updateSource: (id, data) => api.put(`/csm/masters/sources/${id}`, data),
  deleteSource: (id) => api.delete(`/csm/masters/sources/${id}`),

  getTypes: () => api.get("/csm/masters/types"),
  createType: (data) => api.post("/csm/masters/types", data),
  updateType: (id, data) => api.put(`/csm/masters/types/${id}`, data),
  deleteType: (id) => api.delete(`/csm/masters/types/${id}`),

  getPriorities: () => api.get("/csm/masters/priorities"),
  createPriority: (data) => api.post("/csm/masters/priorities", data),
  updatePriority: (id, data) => api.put(`/csm/masters/priorities/${id}`, data),
  deletePriority: (id) => api.delete(`/csm/masters/priorities/${id}`),

  getDesignations: () => api.get("/csm/masters/designations"),
  createDesignation: (data) => api.post("/csm/masters/designations", data),
  updateDesignation: (id, data) => api.put(`/csm/masters/designations/${id}`, data),
  deleteDesignation: (id) => api.delete(`/csm/masters/designations/${id}`),

  getCustomerContacts: (params = {}) => api.get("/csm/customer-contacts", { params }),
  createCustomerContact: (data) => api.post("/csm/customer-contacts", data),
  updateCustomerContact: (id, data) => api.put(`/csm/customer-contacts/${id}`, data),
  deleteCustomerContact: (id) => api.delete(`/csm/customer-contacts/${id}`),

  getSlaPolicies: () => api.get("/csm/masters/sla-policies"),
  createSlaPolicy: (data) => api.post("/csm/masters/sla-policies", data),
  updateSlaPolicy: (id, data) => api.put(`/csm/masters/sla-policies/${id}`, data),
  deleteSlaPolicy: (id) => api.delete(`/csm/masters/sla-policies/${id}`),

   getTeams: () => api.get("/csm/masters/teams"),
  createTeam: (data) => api.post("/csm/masters/teams", data),
  updateTeam: (id, data) => api.put(`/csm/masters/teams/${id}`, data),
  deleteTeam: (id) => api.delete(`/csm/masters/teams/${id}`),

  // The engineers of the branch selected in the header; { allBranches: 'true' } lists everyone.
  // `branchId` lists those of that branch instead, without changing the working branch.
  getEngineers: (params, { branchId } = {}) => api.get("/csm/masters/engineers", branchId
    ? { params, headers: { "x-active-branch": String(branchId) }, cache: false }
    : { params }),
  createEngineer: (data) => api.post("/csm/masters/engineers", data),
  updateEngineer: (id, data) => api.put(`/csm/masters/engineers/${id}`, data),
  deleteEngineer: (id) => api.delete(`/csm/masters/engineers/${id}`),
  getEngineerSettings: () => api.get("/csm/masters/engineer-settings"),
  updateEngineerSettings: (data) => api.put("/csm/masters/engineer-settings", data),
};

export const cpqService = {
  // Price Books
  getPriceBooks: () => api.get("/cpq/price-books"),
  getPriceBook: (id) => api.get(`/cpq/price-books/${id}`),
  createPriceBook: (data) => api.post("/cpq/price-books", data),
  updatePriceBook: (id, data) => api.put(`/cpq/price-books/${id}`, data),
  deletePriceBook: (id) => api.delete(`/cpq/price-books/${id}`),
  
  // Price Book Items
  addItemToPriceBook: (data) => api.post("/cpq/price-books/items", data),
  getItemsInPriceBook: (priceBookId) => api.get(`/cpq/price-books/${priceBookId}/items`),
  removeItemFromPriceBook: (itemId) => api.delete(`/cpq/price-books/items/${itemId}`),
  
  // Pricing Rules
  getPricingRules: () => api.get("/cpq/pricing-rules"),
  createPricingRule: (data) => api.post("/cpq/pricing-rules", data),
  updatePricingRule: (id, data) => api.put(`/cpq/pricing-rules/${id}`, data),
  deletePricingRule: (id) => api.delete(`/cpq/pricing-rules/${id}`),

  // Discount Policies
  getDiscountPolicies: () => api.get("/cpq/discounts"),
  createDiscountPolicy: (data) => api.post("/cpq/discounts", data),
  updateDiscountPolicy: (id, data) => api.put(`/cpq/discounts/${id}`, data),
  deleteDiscountPolicy: (id) => api.delete(`/cpq/discounts/${id}`),

  // Promotions
  getPromotions: () => api.get("/cpq/promotions"),
  createPromotion: (data) => api.post("/cpq/promotions", data),
  updatePromotion: (id, data) => api.put(`/cpq/promotions/${id}`, data),
  deletePromotion: (id) => api.delete(`/cpq/promotions/${id}`),

  // Currencies
  getCurrencies: () => api.get("/cpq/currencies"),
  createCurrency: (data) => api.post("/cpq/currencies", data),

  // Subscriptions
  getSubscriptions: () => api.get("/cpq/subscriptions"),
  createSubscription: (data) => api.post("/cpq/subscriptions", data),

  // Configurator options templates
  getConfigTemplate: (productId) => api.get(`/cpq/config-templates/${productId}`),
  saveConfigTemplate: (data) => api.post("/cpq/config-templates", data),

  // Sandbox Simulator
  simulateQuote: (data) => api.post("/cpq/simulate", data),

  // Competitor log
  getCompetitors: () => api.get("/cpq/competitors"),
  createCompetitorPrice: (data) => api.post("/cpq/competitors", data),

  // Audit Logs
  getAuditLogs: () => api.get("/cpq/audit-logs"),

  // Contracts
  getContracts: () => api.get("/cpq/contracts"),
  createContract: (data) => api.post("/cpq/contracts", data),
  updateContract: (id, data) => api.put(`/cpq/contracts/${id}`, data),
  deleteContract: (id) => api.delete(`/cpq/contracts/${id}`),
};

export const orderService = {
  create: (data) => api.post("/orders", data),
  getAll: () => api.get("/orders"),
  getById: (id) => api.get(`/orders/${id}`),
  update: (id, data) => api.put(`/orders/${id}`, data),
  delete: (id) => api.delete(`/orders/${id}`),
  convertToInvoice: (id) => api.post(`/orders/${id}/invoice`),
};

export const clmService = {
  getDashboard: () => api.get("/clm/dashboard"),
  getContracts: (params) => api.get("/clm/contracts", { params }),
  createContract: (data) => api.post("/clm/contracts", data),
  getClauses: () => api.get("/clm/clauses"),
  createClause: (data) => api.post("/clm/clauses", data),
  updateClause: (id, data) => api.put(`/clm/clauses/${id}`, data),
  deleteClause: (id) => api.delete(`/clm/clauses/${id}`),
  getThemes: () => api.get("/clm/themes"),
  createTheme: (data) => api.post("/clm/themes", data),
  updateTheme: (id, data) => api.put(`/clm/themes/${id}`, data),
  deleteTheme: (id) => api.delete(`/clm/themes/${id}`),
  getTemplates: () => api.get("/clm/templates"),
  createTemplate: (data) => api.post("/clm/templates", data),
  updateTemplate: (id, data) => api.put(`/clm/templates/${id}`, data),
  deleteTemplate: (id) => api.delete(`/clm/templates/${id}`),
  generateDocument: (data) => api.post("/clm/generate", data),
  getVersions: (contractId) => api.get(`/clm/versions/${contractId}`),
  getVersionHtmlUrl: (id) => {
    const token = getAccessToken();
    const baseUrl = api.defaults.baseURL || "/api";
    return token ? `${baseUrl}/clm/version-html/${id}?token=${token}` : `${baseUrl}/clm/version-html/${id}`;
  },
  getCategories: () => api.get("/clm/categories"),
  createCategory: (data) => api.post("/clm/categories", data),
  deleteCategory: (id) => api.delete(`/clm/categories/${id}`),
};

export const tenderService = {
  getTenders: (params) => api.get("/tenders", { params }),
  getTender: (id) => api.get(`/tenders/${id}`),
  createTender: (data) => api.post("/tenders", data),
  updateTender: (id, data) => api.put(`/tenders/${id}`, data),
  deleteTender: (id) => api.delete(`/tenders/${id}`),
  getDashboard: (params) => api.get("/tenders/dashboard/data", { params }),
};

export const typeTestService = {
  getAll: (params) => api.get("/type-tests", { params }),
  getById: (id) => api.get(`/type-tests/${id}`),
  getSummary: () => api.get("/type-tests/summary/data"),
  getPending: () => api.get("/type-tests/pending/products"),
  // Category (MGR2), sub category (MGR3) and product dropdowns of the test form.
  getFormOptions: () => api.get("/type-tests/form/options"),
  create: (data) => api.post("/type-tests", data),
  update: (id, data) => api.put(`/type-tests/${id}`, data),
  delete: (id) => api.delete(`/type-tests/${id}`),
  recordCertificate: (id, data) => api.post(`/type-tests/${id}/certificate`, data),
  startRenewal: (id, data) => api.post(`/type-tests/${id}/renewal/start`, data),
  recordProgress: (id, data) => api.post(`/type-tests/${id}/progress`, data),
  setActive: (id, isActive, reason) => api.post(`/type-tests/${id}/active`, { isActive, reason }),
};

export const stockAuditService = {
  getMeta: () => api.get("/stock-audits/meta"),
  getAssignedCount: () => api.get("/stock-audits/assigned-count"),
  checkName: (params) => api.get("/stock-audits/name-check", { params }),
  searchUsers: (search) => api.get("/stock-audits/users", { params: { search } }),
  getAll: (params) => api.get("/stock-audits", { params }),
  getById: (id) => api.get(`/stock-audits/${id}`),
  create: (data) => api.post("/stock-audits", data),
  update: (id, data) => api.put(`/stock-audits/${id}`, data),
  delete: (id) => api.delete(`/stock-audits/${id}`),
  changeStatus: (id, action, reason) => api.post(`/stock-audits/${id}/status`, { action, reason }),
  getAccess: (id) => api.get(`/stock-audits/${id}/access`),
  updateAccess: (id, data) => api.put(`/stock-audits/${id}/access`, data),
  getDashboard: (id) => api.get(`/stock-audits/${id}/dashboard`),
  getLogs: (id, params) => api.get(`/stock-audits/${id}/logs`, { params }),
  exportBatch: (id) => api.get(`/stock-audits/${id}/export`, { responseType: "blob" }),
  getItems: (id, params) => api.get(`/stock-audits/${id}/items`, { params }),
  addItem: (id, data) => api.post(`/stock-audits/${id}/items`, data),
  importItems: (id, data) => api.post(`/stock-audits/${id}/items/import`, data),
  deleteItem: (id, itemId) => api.delete(`/stock-audits/${id}/items/${itemId}`),
  recordCount: (id, itemId, data) => api.put(`/stock-audits/${id}/items/${itemId}/count`, data),
  updateMismatch: (id, itemId, data) => api.put(`/stock-audits/${id}/items/${itemId}/mismatch`, data),
};

export const stateMasterService = {
  getAll: () => api.get("/state-master"),
  create: (data) => api.post("/state-master", data),
  update: (id, data) => api.put(`/state-master/${id}`, data),
  delete: (id) => api.delete(`/state-master/${id}`),
};

export const cityMasterService = {
  getAll: (params) => api.get("/city-master", { params }),
  getById: (id) => api.get(`/city-master/${id}`),
  create: (data) => api.post("/city-master", data),
  update: (id, data) => api.put(`/city-master/${id}`, data),
  delete: (id) => api.delete(`/city-master/${id}`),
  upload: (file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post("/city-master/upload", formData, {
      headers: { "Content-Type": "multipart/form-data" }
    });
  },
};

export const flowchartService = {
  getAll: (params) => api.get("/flowcharts", { params }),
  getById: (id) => api.get(`/flowcharts/${id}`),
  create: (data) => api.post("/flowcharts", data),
  update: (id, data) => api.put(`/flowcharts/${id}`, data),
  delete: (id) => api.delete(`/flowcharts/${id}`),
  generate: (text) => api.post("/flowcharts/generate", { text }),
  importJson: (data) => api.post("/flowcharts/import", data),
  getVersions: (id) => api.get(`/flowcharts/${id}/versions`),
  restoreVersion: (id, versionId) => api.post(`/flowcharts/${id}/restore/${versionId}`),
};

export const vendorCatalogService = {
  getAll: (params) => api.get("/vendor-catalog", { params }),
  getById: (id) => api.get(`/vendor-catalog/${id}`),
  create: (data) => api.post("/vendor-catalog", data),
  update: (id, data) => api.patch(`/vendor-catalog/${id}`, data),
  delete: (id) => api.delete(`/vendor-catalog/${id}`),
  importCatalog: (vendorId, file) => {
    const formData = new FormData();
    formData.append("file", file);
    if (vendorId) formData.append("vendorId", vendorId);
    return api.post("/vendor-catalog/import", formData, {
      headers: { "Content-Type": "multipart/form-data" }
    });
  }
};


export const landingPlanService = {
  getAll: () => api.get("/landing-plans"),
  save: (data) => api.post("/landing-plans", data),
  delete: (tabKey) => api.delete(`/landing-plans/${tabKey}`),
  seed: () => api.post("/landing-plans/seed"),
};

export const developerService = {
  getKeys: () => api.get("/developer/keys"),
  createKey: (data) => api.post("/developer/keys", data),
  revokeKey: (id) => api.post(`/developer/keys/${id}/revoke`),
  getLogs: (params) => api.get("/developer/logs", { params }),
  getOpenApiSpec: () => api.get("/developer/openapi.json"),
};

// Staged bulk imports (backend/services/importEngine): preview -> fix -> import -> retry.
// Reading a large file and importing it can take longer than the default timeout; the
// screen polls getJob for progress meanwhile.
export const importJobService = {
  getModule: (module) => api.get(`/imports/modules/${module}`),
  // params: settings chosen on the screen (financial year, price book...), sent as JSON.
  listJobs: (module, params = {}) =>
    api.get("/imports", { params: { module, params: JSON.stringify(params) } }),
  preview: (module, file, { mode, params, onUploadProgress, signal } = {}) => {
    const formData = new FormData();
    formData.append("file", file);
    if (mode) formData.append("mode", mode);
    if (params) formData.append("params", JSON.stringify(params));
    return api.post("/imports/preview", formData, {
      params: { module },
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 0,
      onUploadProgress,
      signal,
    });
  },
  getJob: (jobId) => api.get(`/imports/${jobId}`),
  updateJob: (jobId, data) => api.put(`/imports/${jobId}`, data, { timeout: 0 }),
  getRows: (jobId, params) => api.get(`/imports/${jobId}/rows`, { params }),
  correctRows: (jobId, rows) => api.patch(`/imports/${jobId}/rows`, { rows }, { timeout: 0 }),
  uploadCorrections: (jobId, file) => {
    const formData = new FormData();
    formData.append("file", file);
    return api.post(`/imports/${jobId}/corrections`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 0,
    });
  },
  execute: (jobId) => api.post(`/imports/${jobId}/execute`, {}, { timeout: 0 }),
  exportRows: (jobId, status) =>
    api.get(`/imports/${jobId}/export`, { params: { status }, responseType: "blob", timeout: 0 }),
};

export default api;
