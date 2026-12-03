import React, { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from './services/supabaseClient';
import { applyRemoteCompanyProfile, getCompanyProfile } from './services/companyProfile';
import {
  isReconciliationDue,
  DEFAULT_ROLE_PERMISSIONS,
  applyBarcodePermissionDefaults,
  applyDirectSlittingDefaults,
  applyLaminationDefaults,
  applyOperatorSfgViewBoundary,
  applyPrintRunAnalyticsDefaults,
  isOrderOverdue,
  isOrderNearingDeadline,
  getOrderStatusInfo,
  getOrderStageInfo,
  FILM_DENSITIES
} from './factoryStore';
import {
  canManageOrderDeadline,
  normalizePrintingLeadDays,
  plantCalendarDate,
  printingDeadlineReminderRows,
  planPrintingDeadlineNotices,
  PRINTING_LEAD_DAYS_SETTING,
  DEFAULT_PRINTING_LEAD_DAYS,
} from './utils/orderDeadlineReminder';
import {
  DEFAULT_EXTRA_PRINT_PERCENT,
  EXTRA_PRINT_PERCENT_SETTING,
  normalizeExtraPrintPercent,
} from './utils/extraPrintRule';
import {
  DEFAULT_STOCK_RESERVATION_ENABLED,
  STOCK_RESERVATION_SETTING,
  normalizeStockReservationEnabled,
} from './utils/stockReservation';
import {
  DEFAULT_WASTAGE_ALLOWANCES,
  WASTAGE_ALLOWANCES_SETTING,
  canEditWastageAllowances,
  normalizeWastageAllowances,
} from './utils/wastageAllowances';
import { loggedInActorLabel } from './utils/recordedPerson';
import { calculateGSTBreakdown } from './utils/pdfHelpers';
import { syncChallansForShipment, tareEditSummary } from './utils/deliveryChallanGuard';
import { withReconciledCosts } from './utils/cylinderCost';
import { artworkToApply, cylinderIdentityKey, isExplicitCylinderJobLink } from './utils/cylinderArtwork';
import { cylindersLinkedToJobMaster, skuAfterJobMasterSync, skuWhenLinkingCylinder } from './utils/jobMasterLink';
import { syncStationInksFields } from './utils/inkStationCalculations';
import {
  isClosedScheduleStatus,
  jobMasterBaseForSync,
  nextScheduleCopy,
  syncJobMasterStructure,
} from './services/structureSync';
import {
  LayoutDashboard,
  Calculator,
  ShoppingBag,
  Building2,
  Briefcase,
  Package,
  Layers,
  AlertTriangle,
  FileCheck,
  FileSpreadsheet,
  Users,
  Bell,
  LogOut,
  Lock as LockIcon,
  ClipboardList,
  Database,
  UserCheck,
  Printer,
  FileCode,
  FileText,
  Settings as SettingsIcon,
  ShieldAlert,
  Droplet,
  Truck,
  FlaskConical,
  ArrowRight,
  ScanBarcode,
  Coins,
  Clock,
  RefreshCw,
  Flame,
  PanelLeftClose,
  PanelLeftOpen,
  Bug,
  ScrollText,
  ScanLine,
  Menu,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';

import PwaInstallPrompt from './components/PwaInstallPrompt';
import MobileBottomNav from './components/MobileBottomNav';
import AuthScreen from './components/AuthScreen';
import JobPunchingForm from './components/JobPunchingForm';
import OrderManagement from './components/OrderManagement';
import VendorManagement from './components/VendorManagement';
import InventoryManagement from './components/InventoryManagement';
import StockCountCorrections from './components/StockCountCorrections';
import JobDataSheet from './components/JobDataSheet';
import UserManagement from './components/UserManagement';
import EmployeeManagement from './components/EmployeeManagement';
import CylinderManagement from './components/CylinderManagement';
import ProductionRecordManagement from './components/ProductionRecordManagement';
import ProductionScheduler from './components/ProductionScheduler';
import ClientManagement from './components/ClientManagement';
import SupabaseManagement from './components/SupabaseManagement';
import DocumentSettings from './components/DocumentSettings';
import ConsumablesAndIndents from './components/ConsumablesAndIndents';
import PelletFuelManagement from './components/PelletFuelManagement';
import BarcodeRegistry from './components/BarcodeRegistry';
import SalesManagement from './components/SalesManagement';
import ScrapWastageAnalysis from './components/ScrapWastageAnalysis';
import AuditLogsManagement from './components/AuditLogsManagement';
import BugReportModal from './components/BugReportModal';
import BugReportsScreen from './components/BugReportsScreen';
import ChangelogScreen from './components/ChangelogScreen';
import InkManagement from './components/InkManagement';
import DispatchManagement from './components/DispatchManagement';
import SFGStoreManagement from './components/SFGStoreManagement';
import LaminationQueue from './components/LaminationQueue';
import ExecutiveAlertsSection from './components/ExecutiveAlertsSection';
import PurchaseOrderManagement from './components/PurchaseOrderManagement';
import WeighingScaleWidget from './components/WeighingScaleWidget';
import NotificationsCenterModal from './components/NotificationsCenterModal';
import {
  aggregateRoleBasedNotifications,
  getNotificationPermission,
  syncAndDispatchPwaNativeNotifications
} from './services/pwaNotifications';
import UniversalBarcodeScannerModal from './components/UniversalBarcodeScannerModal';
import Preloader from './components/Preloader';
import { bootLoaderIsReady, shouldShowBootLoader } from './bootLoader';
import { roleHasModule, roleNeedsAny, canReadPayroll, cachesToDrop, BOOT_NEEDS, firstAllowedModule, nextModuleForDeniedTab, roleCanEditSfgStore, roleCanEditLamination } from './bootAccess';
import { assignedRolesOf, hasOnlyRole, rawRoleNames, userHasRole } from './assignedRoles';
import { canRevertConsumption } from './utils/revertConsumption';
import ConsumptionRevertNotices from './components/ConsumptionRevertNotices';
import StructureChangeNotices from './components/StructureChangeNotices';
import StoreAdhesiveNotices from './components/StoreAdhesiveNotices';
import SearchableSelect from './components/SearchableSelect';
import SuccessScreenModal from './components/SuccessScreenModal';
import { showSuccessScreen, showErrorScreen } from './context/SuccessModalContext';
import { fetchAuditLogsPage, fetchAuditLogsFromSupabase, saveAuditLogToSupabase, createAuditEntry, pruneOldAuditLogs } from './services/auditLogger';
import { getDocumentPrefixes } from './services/settingsService';
import { mergeRollsIntoList } from './services/grnDocument';
import { getRouteFromUrl, getTabFromUrl, pushSlugState, parseLocation, isRecoveryLocation, isAuthCallbackLocation, rememberReturnTo, consumeReturnTo, sameRoute } from './utils/slugRouter';
import { activeUserLabel } from './utils/activeUserLabel';
import {
  ACTIVE_USER_PREVIEW_KEY,
  activeUserReadonlyLabel,
  chooseActiveUser,
  clearActiveUserOverride,
  readStoredActiveUserPreview,
  realUserCanSwitchActiveUser,
  resolveActiveUser,
  stripActiveUserQuery,
} from './utils/activeUserSwitch';
import { readE2eScrapStorePreview } from './utils/scrapStoreFilters';
import {
  isSidebarCollapseShortcut,
  readSidebarCollapsed,
  sidebarShortcutLabel,
  toggleStoredSidebarCollapsed,
} from './utils/sidebarCollapse';
import { bugReportShortcutLabel, isBugReportShortcut } from './utils/bugReport';
import { countNewBugReports } from './services/bugReports';
import { assertPersistableMeasures } from './utils/productionRecordQuality';
import {
  planAutoCloseUpdates,
  normalizeAutoCloseSettings,
  buildManualClose,
  buildManualReopen,
  isAdminRole,
  manualCloseGuard,
  ORDER_AUTO_CLOSE_SETTING,
  ORDER_CLOSE_TOLERANCE_SETTING
} from './utils/orderAutoClose';
import { alertOrderSaveError } from './utils/alertOnce';
import { recordsAfterDataLoad } from './utils/loadedRecords';
import { reportBackgroundFailure } from './utils/backgroundFailure';
import { calculateScrapMetrics } from './utils/dashboardScrap';
import { applyPrintRunResult, holdPrintRun, recordPrintRun, restartHeldPrintRun } from './services/printRun';
import { isActivePrintRun, parseActivePrintRunConflict } from './utils/printRunConflict';
import { canHoldPrintJob, isHeldPrintJob } from './utils/printHold';
import { canViewPrintRunAnalytics } from './utils/printRunAccess';
import {
  applyDispatchPackingConsumption,
  consumptionFromLog,
  isDispatchPacking,
  listConsumptions,
  nextDispatchQuantity,
  shipmentWithoutGainLoss
} from './utils/dispatchPacking';
import { recordDispatchPackingConsumption } from './services/dispatchPacking';
import { isSupabaseConfigured, checkSupabaseConnection, withTimeout } from './services/supabaseClient';
import { cancelQcOverdueEscalationDigest } from './services/qcEscalationDigest';
import { publishPrintingDeadlineDigest } from './services/printingDeadlineDigest';
import {
  fetchOrders, saveOrderToSupabase, deleteOrderFromSupabase, allocateOrderIdFromServer,
  fetchVendors, saveVendorToSupabase, deleteVendorFromSupabase,
  fetchInventory, saveInventoryItemToSupabase, saveInventoryBatchToSupabase, deleteInventoryItemFromSupabase, archiveInventoryItemsFromSupabase, reactivateInventoryItemsFromSupabase, writeOffInventoryItemsFromSupabase, sanitizeInventoryItem,
  fetchGRNs, saveGRNToSupabase, deleteGRNFromSupabase, sanitizeGRN,
  fetchCylinders, saveCylinderToSupabase, saveCylinderBatchToSupabase, deleteCylinderFromSupabase,
  fetchProductionRecords, saveProductionRecordToSupabase, deleteProductionRecordFromSupabase,
  fetchUsers,
  fetchJobDataSheets, saveJobDataSheetToSupabase, deleteJobDataSheetFromSupabase,
  fetchInventoryRolls, saveInventoryRollToSupabase, saveNewBalanceRollToSupabase, persistSubstrateBalanceStep, setInventoryRollAvailability, fetchRecordBalanceRolls, fetchRollConsumptionExceptions,
  fetchDispatchShipments, saveDispatchShipmentToSupabase, deleteDispatchShipmentFromSupabase,
  fetchPrintingMachines, savePrintingMachineToSupabase, deletePrintingMachineFromSupabase,
  fetchProductionSchedules, saveProductionScheduleToSupabase, deleteProductionScheduleFromSupabase,
  fetchClients, saveClientToSupabase, deleteClientFromSupabase,
  fetchJobMasters, saveJobMasterToSupabase, deleteJobMasterFromSupabase, saveJobMasterBatchToSupabase,
  fetchInks, saveInkToSupabase, deleteInkFromSupabase,
  fetchEmployeesFromSupabase, saveEmployeeToSupabase, deleteEmployeeFromSupabase,
  fetchEmployeeAttendanceFromSupabase, saveEmployeeAttendanceToSupabase,
  fetchSalaryAdvancesFromSupabase, saveSalaryAdvanceToSupabase,
  fetchSalaryPaymentsFromSupabase, saveSalaryPaymentToSupabase,
  fetchRolePermissionsFromSupabase, saveRolePermissionsToSupabase,
  fetchSFGGoodsFromSupabase, saveSFGGoodToSupabase, deleteSFGGoodFromSupabase,
  fetchDeliveryChallansFromSupabase, saveDeliveryChallanToSupabase, deleteDeliveryChallanFromSupabase,
  fetchCertificatesOfAnalysisFromSupabase, saveCertificateOfAnalysisToSupabase, deleteCertificateOfAnalysisFromSupabase,
  fetchPelletInwardsFromSupabase, savePelletInwardToSupabase, deletePelletInwardFromSupabase,
  fetchPelletConsumptionsFromSupabase, savePelletConsumptionToSupabase, deletePelletConsumptionFromSupabase,
  allocatePelletGrnNumber, savePelletInwardWithGrn,
  fetchPurchaseOrders, savePurchaseOrderToSupabase, deletePurchaseOrderFromSupabase, sanitizePurchaseOrder,
  createMaterialIndentInSupabase, createConsolidatedPoWithIndentInSupabase,
  fetchOrderConfirmations, saveOrderConfirmation, saveOrderConfirmationAmendment, getCachedOrderConfirmations,
  fetchFilmSubstratesFromSupabase,
  fetchAllSystemSettings,
  fetchBarcodeRegistry,
  saveSystemSetting
} from './services/supabaseDataService';
import { attendanceMatchesEmployeeDate } from './services/employeeAttendance';
import { buildPelletCompanionGrn, findPelletInventoryItem, fuelActorName } from './services/pelletFuel';
import { fetchSessionProfile, signOutUser, completeAuthRedirect } from './services/authService';
import {
  PartialSaveError,
  writeWithRetry,
  unsavedItemsMessage,
  planDispatchSfgDeductions,
  planDispatchRollDeductions,
  commitSequentialUpdates,
  applyCommittedByIndex,
  consumePartialHeadline,
  assertAllSaved
} from './services/guardedWrite';
import { createDirectoryUser, updateDirectoryUser, deleteDirectoryUser } from './services/adminUserService';
import { saveConsumeChildRolls } from './services/consumeChildRolls';
import {
  DEFAULT_LAMINATION_ADHESIVE_SETTINGS,
  LAMINATION_ADHESIVE_SETTING_KEY,
  METERS_VARIANCE_TOLERANCE_SETTING_KEY,
  buildPostLaminationFromConsumeLog,
  closeLaminationStage,
  fetchLaminationOrderProgress,
  fetchLaminationRuns,
  fetchLaminationStageCloses,
  normalizeLaminationAdhesiveSettings,
  normalizeMetersVarianceTolerance,
  postLaminationRun
} from './services/postLaminationConsumption';
import { persistConsumeOutputsBeforeStock } from './services/consumeOutputFirst';
import { isFinishedGoodsStock } from './utils/finishedGoods';
import { DEFAULT_METERS_WARNING_TOLERANCE_PCT } from './utils/laminationQueue.js';
import { planJobWastage } from './utils/jobWastage';
import {
  PRINTING_FILM_SOURCE,
  LAMINATION_FILM_SOURCE,
  planPrintingFilmIssue,
  planLaminationFilmIssue,
  planSubstrateBalanceRolls,
  substrateRollsFromLog
} from './utils/printingFilmIssue';
import { planPrintingSfgLot, printingSfgLotCode } from './utils/printingSfgLot';
import { inheritBalanceDetails } from './utils/balanceRollDetails';
import { buildConsumeStageUpdates, substrateBalanceLengthMeters } from './utils/consumeProductionSync';
import { canSeeInkCosting, isInkCostItem } from './utils/inkCostVisibility';
import { parseOptionalKg } from './utils/productionRecordQuality';
import { finiteNumber, printLayerSpec, resolveJobMaster } from './utils/jobMasterGuardrails';
import { factoryCalendarDate } from './services/employeeAttendance';

import JobMasterDirectory from './components/JobMasterDirectory';
import { safeLocalStorageSet, safeLocalStorageGet, initSafeStorage, idbGet } from './utils/safeStorage';
import {
  importLegacyBusinessRecords,
  fetchPayloadRecords,
  replacePayloadRecords,
  fetchPressBoard,
  savePressBoard,
  saveJobWastagePlan,
  describeSaveError,
  localKeysToClear,
  snapshotBrowserStorage,
  clearImportedLocalKeys
} from './services/businessRecords';
import './index.css';

// Immediately sanitize localStorage on boot
initSafeStorage();

function getMobileTabTitle(activeTab, urlParams = {}) {
  switch (activeTab) {
    case 'dashboard': return 'Dashboard';
    case 'sales': return 'Sales & Quotes';
    case 'scrap_analytics': return 'Scrap & Wastage';
    case 'job_punching': return (urlParams?.view === 'ocns' || urlParams?.section === 'ocns') ? 'OCN Orders' : 'Job Punching';
    case 'orders': return 'Orders';
    case 'job_masters': return 'Job Masters';
    case 'clients': return 'Clients';
    case 'production': return 'Live Floor';
    case 'cylinders': return 'Cylinders';
    case 'inventory': return 'Inventory';
    case 'stock_count_corrections': return 'Stock Count Corrections';
    case 'purchase_orders': return 'Purchase Orders';
    case 'vendors': return 'Vendors';
    case 'dispatch': return 'Dispatch';
    case 'maintenance': return 'Maintenance';
    case 'employees': return 'Employees';
    case 'users': return 'User Access';
    case 'supabase': return 'Database Admin';
    case 'settings': return 'Settings';
    case 'changelog': return 'Changelog';
    case 'bug_reports': return 'Bug Reports';
    case 'system_audit': return 'Audit Logs';
    default: return 'Overview';
  }
}


const e2eRoleAtBoot = (() => {
  if (typeof window === 'undefined' || import.meta.env.VITE_E2E_STUB_AUTH !== '1') return '';
  try {
    return new URLSearchParams(window.location.search).get('e2eRole') || '';
  } catch {
    return '';
  }
})();

function e2eStubUser() {
  if (import.meta.env.VITE_E2E_STUB_AUTH !== '1') return null;
  try {
    if (sessionStorage.getItem('samyak_e2e_signed_out') === '1') return null;
  } catch {
    /* session storage can be blocked */
  }
  const role = e2eRoleAtBoot || 'Admin';
  const name = role === 'Admin' ? 'E2E Admin' : `E2E ${role}`;
  return {
    id: 'e2e-admin',
    name,
    fullName: name,
    email: 'e2e@samyakinternational.in',
    role,
  };
}

function stripActiveUserQueryFromLocation() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const nextSearch = stripActiveUserQuery(url.search);
    const next = `${url.pathname}${nextSearch}${url.hash}`;
    if (next !== `${url.pathname}${url.search}${url.hash}`) {
      window.history.replaceState(window.history.state, '', next);
    }
  } catch {
    /* the address bar can be unreadable */
  }
}

function SidebarNavItem({ active, onClick, color, icon, label, children, testId }) {
  return (
    <div
      className={`nav-item${active ? ' active' : ''}`}
      onClick={onClick}
      data-nav-label={label}
      data-testid={testId}
    >
      <span className="nav-icon-box" style={{ color }}>
        {icon ? React.createElement(icon, { size: 18, 'aria-hidden': true }) : null}
      </span>
      <span className="nav-label">{label}</span>
      {children}
    </div>
  );
}

function SidebarCountBadge({ tone, count, extra }) {
  return (
    <span className={`nav-badge-pill${tone ? ` ${tone}` : ''}`}>
      <span className="nav-badge-count">{count}</span>
      {extra ? <span className="nav-badge-extra"> {extra}</span> : null}
    </span>
  );
}

function routeFromHref(href) {
  try {
    const url = new URL(href, 'http://erp.local');
    const route = parseLocation({ pathname: url.pathname, search: url.search, hash: url.hash });
    if (!route || route.tab === 'login') return null;
    if (!route.unknown && !route.tab) return null;
    return route;
  } catch {
    return null;
  }
}

export default function App() {
  const isSupaConfigured = isSupabaseConfigured();
  const [isSupaActive, setIsSupaActive] = useState(isSupaConfigured);

  // Database Connection Health State (Supabase PostgreSQL is sole source of truth)
  const [databaseStatus, setDatabaseStatus] = useState('checking'); // 'checking' | 'connected' | 'disconnected'
  const [databaseErrorMessage, setDatabaseErrorMessage] = useState(null);

  const runDatabaseHealthCheck = async () => {
    try {
      const res = await withTimeout(checkSupabaseConnection(), 8000, 'database health check');
      if (res?.skipped) {
        // No token means we did not probe. That is not an outage, and the
        // loader cannot stay on "checking" or it never finishes.
        setDatabaseStatus(prev => (prev === 'checking' ? 'connected' : prev));
        return;
      }
      if (res && res.connected) {
        setDatabaseStatus('connected');
        setDatabaseErrorMessage(null);
      } else {
        setDatabaseStatus('disconnected');
        setDatabaseErrorMessage(res?.message || res?.error || 'Supabase PostgreSQL database is unreachable. Read-only mode activated.');
      }
    } catch (err) {
      console.warn('[Database health check]', err?.message || err);
      setDatabaseStatus(prev => (prev === 'connected' ? 'connected' : 'disconnected'));
      setDatabaseErrorMessage(err.message || 'Database health check failed.');
    }
  };

  // Guard function to enforce active DB connection before any transactional write
  const requireDatabaseConnection = (actionName = 'perform this action') => {
    if (databaseStatus !== 'connected') {
      const msg = `Database connection is lost/disconnected. ERP is currently in Database Disconnected / Read-Only Mode. Cannot ${actionName}.`;
      alert(msg);
      throw new Error(msg);
    }
  };

  // Authentication & Active User Session State
  const [currentUser, setCurrentUser] = useState(() => e2eStubUser());
  const [sessionProfile, setSessionProfile] = useState(null);
  const [mustSetPassword, setMustSetPassword] = useState(false);
  const [authLinkError, setAuthLinkError] = useState('');
  const passwordRecoveryRef = useRef(false);
  const recoveryHandledRef = useRef(false);
  const [isAuthenticated, setIsAuthenticated] = useState(() => Boolean(e2eStubUser()));
  const [isAuthReady, setIsAuthReady] = useState(!isSupaConfigured);
  const [isSigningIn, setIsSigningIn] = useState(false);

  // Safety valve if the loader never reaches onComplete (it is the only other
  // place that clears this flag).
  useEffect(() => {
    if (!isSigningIn) return undefined;
    const timer = setTimeout(() => setIsSigningIn(false), 8000);
    return () => clearTimeout(timer);
  }, [isSigningIn]);

  // The orders count probe needs a signed-in token. Running it on the login
  // screen is an anonymous table read, which now returns 401.
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    runDatabaseHealthCheck();
    const interval = setInterval(runDatabaseHealthCheck, 15000);
    return () => clearInterval(interval);
  }, [isAuthenticated]);

  // Route & Navigation State
  const [routeInfo, setRouteInfo] = useState(() => getRouteFromUrl());
  const activeTab = routeInfo.tab;
  const urlParams = routeInfo.params || {};
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed());
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const [isCompactNav, setIsCompactNav] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(max-width: 1024px)').matches;
  });
  const [navTooltip, setNavTooltip] = useState(null);
  const toggleSidebarRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(max-width: 1024px)');
    const sync = () => {
      setIsCompactNav(media.matches);
      if (media.matches) setNavTooltip(null);
    };
    sync();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);

  const toggleSidebar = () => {
    const next = toggleStoredSidebarCollapsed(sidebarCollapsedRef.current);
    sidebarCollapsedRef.current = next;
    setNavTooltip(null);
    setSidebarCollapsed(next);
  };
  toggleSidebarRef.current = toggleSidebar;

  const handleTabChange = (tabKey, params = {}) => {
    const href = pushSlugState(tabKey, params);
    let next = { tab: tabKey, params, section: params.section || null, unknown: false, canonical: href };
    if (href && typeof window !== 'undefined') {
      try {
        const url = new URL(href, window.location.origin);
        const parsed = parseLocation({ pathname: url.pathname, search: url.search, hash: url.hash });
        if (parsed && !parsed.unknown) next = parsed;
      } catch {
        /* keep the requested tab */
      }
    }
    setRouteInfo((prev) => (sameRoute(prev, next) ? prev : next));
    setIsMobileMenuOpen(false);
  };

  // Sync state when user uses browser Back / Forward buttons
  useEffect(() => {
    const handlePopState = () => {
      setRouteInfo((prev) => {
        const next = getRouteFromUrl();
        return sameRoute(prev, next) ? prev : next;
      });
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('erp-slug-navigate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('erp-slug-navigate', handlePopState);
    };
  }, []);

  // Sync URL path with auth state and deep links.
  // Recovery hashes and /reset-password stay put so the email link can finish.
  // A signed-out visit stores the page and returns there after sign-in.
  useEffect(() => {
    if (!isAuthReady || typeof window === 'undefined') return;
    const loc = window.location;
    if (!recoveryHandledRef.current && isAuthCallbackLocation(loc)) {
      if (isRecoveryLocation(loc)) {
        passwordRecoveryRef.current = true;
        setMustSetPassword(true);
      }
      return;
    }
    if (!isAuthenticated || !currentUser) {
      if (!isAuthCallbackLocation(loc) && loc.pathname !== '/login' && !loc.pathname.startsWith('/login/')) {
        rememberReturnTo(loc.pathname + loc.search + loc.hash);
        window.history.replaceState({ tab: 'login' }, '', '/login');
      }
      return;
    }
    if (activeTab === 'login' || loc.pathname === '/login' || loc.pathname.startsWith('/login/') || loc.pathname === '/reset-password') {
      const saved = consumeReturnTo();
      const restored = saved ? routeFromHref(saved) : null;
      if (restored?.unknown) {
        window.history.replaceState({ unknown: true }, '', saved);
        setRouteInfo(restored);
        return;
      }
      if (restored && isTabAllowed(restored.tab)) {
        handleTabChange(restored.tab, restored.params || {});
        return;
      }
      const defaultTab = firstAllowedModule(rolePermissions, assignedRolesOf(currentUser));
      handleTabChange(defaultTab);
      return;
    }
    const route = getRouteFromUrl();
    if (!route.unknown && !isTabAllowed(activeTab)) {
      const home = nextModuleForDeniedTab(rolePermissions, assignedRolesOf(currentUser), activeTab);
      if (home !== activeTab) {
        handleTabChange(home);
        return;
      }
    }
    if (!route.unknown) pushSlugState(activeTab, urlParams, true);
  }, [isAuthenticated, currentUser, isAuthReady, activeTab]);

  // Supabase is the store of record. Screens stay on the loader until that fetch finishes.
  const [orders, setOrders] = useState([]);
  const [orderCloseSettings, setOrderCloseSettings] = useState({ enabled: true, tolerancePct: 10 });
  const [printingLeadDays, setPrintingLeadDays] = useState(DEFAULT_PRINTING_LEAD_DAYS);
  const [extraPrintPercent, setExtraPrintPercent] = useState(DEFAULT_EXTRA_PRINT_PERCENT);
  const [stockReservationEnabled, setStockReservationEnabled] = useState(DEFAULT_STOCK_RESERVATION_ENABLED);
  const [wastageAllowances, setWastageAllowances] = useState(DEFAULT_WASTAGE_ALLOWANCES);
  const [metersVarianceTolerancePct, setMetersVarianceTolerancePct] = useState(DEFAULT_METERS_WARNING_TOLERANCE_PCT);
  const [laminationAdhesiveSettings, setLaminationAdhesiveSettings] = useState(DEFAULT_LAMINATION_ADHESIVE_SETTINGS);
  const [deadlineSummary, setDeadlineSummary] = useState(null);
  const [deadlineDigestReady, setDeadlineDigestReady] = useState(false);
  const deadlineDigestKeyRef = useRef('');
  const [deadlineSources, setDeadlineSources] = useState({
    jobMasters: false,
    inventory: false,
    cylinders: false,
    schedules: false,
    machineAssignments: false,
    grns: false,
    purchaseOrders: false,
    productionRecords: false,
    storeIssues: false,
  });
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState(null);
  const [isDataLoading, setIsDataLoading] = useState(true);
  const [isDataFetched, setIsDataFetched] = useState(false);
  const [deletingOrderId, setDeletingOrderId] = useState(null);
  const deletedOrderIdsRef = useRef(new Set());
  const ordersFetchVersion = useRef(0);

  const [vendors, setVendors] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [grns, setGrns] = useState([]);
  const [users, setUsers] = useState([]);
  const [jobDataSheets, setJobDataSheets] = useState([]);
  const [cylinders, setCylinders] = useState([]);
  const [productionRecords, setProductionRecords] = useState([]);
  const [inventoryRolls, setInventoryRolls] = useState([]);
  const [dispatchShipments, setDispatchShipments] = useState([]);
  const [deliveryChallans, setDeliveryChallans] = useState([]);
  const [certificateOfAnalyses, setCertificateOfAnalyses] = useState([]);
  const [machines, setMachines] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [pressQueueOrder, setPressQueueOrder] = useState([]);
  const [pressMachineAssignments, setPressMachineAssignments] = useState({});
  const [pressActiveRunningJob, setPressActiveRunningJob] = useState(null);
  const [clients, setClients] = useState([]);
  const [jobMasters, setJobMasters] = useState([]);
  const [inks, setInks] = useState([]);
  const [selectedJobMasterForPunch, setSelectedJobMasterForPunch] = useState(null);
  const [rolePermissions, setRolePermissions] = useState(() => {
    const cached = safeLocalStorageGet('samyak_cache_role_permissions', null);
    if (cached && typeof cached === 'object' && !Array.isArray(cached) && Object.keys(cached).length > 0) {
      return applyLaminationDefaults(applyPrintRunAnalyticsDefaults(applyDirectSlittingDefaults(applyBarcodePermissionDefaults(cached))));
    }
    return DEFAULT_ROLE_PERMISSIONS;
  });
  const [indents, setIndents] = useState([]);
  const [machineIssues, setMachineIssues] = useState([]);
  const [consumables, setConsumables] = useState([]);
  const [storeIssueTransactions, setStoreIssueTransactions] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditLogTotal, setAuditLogTotal] = useState(0);
  const [auditLogError, setAuditLogError] = useState('');
  const auditFetchedCountRef = useRef(0);

  // Boot can miss this read (the failure used to be swallowed and the page stayed at zero).
  // Opening the ledger loads it again for the signed-in Admin.
  useEffect(() => {
    if (!isSupaActive || !isAuthenticated || activeTab !== 'audit_logs') return undefined;
    if (!assignedRolesOf(currentUser).includes('Admin')) return undefined;
    let cancelled = false;
    fetchAuditLogsPage({ limit: 100, offset: 0 })
      .then((page) => {
        if (cancelled) return;
        const pruned = pruneOldAuditLogs(page.logs || []);
        auditFetchedCountRef.current = (page.logs || []).length;
        setAuditLogTotal(Number(page.total) || pruned.length);
        setAuditLogs(pruned);
        setAuditLogError('');
      })
      .catch((err) => {
        if (cancelled) return;
        setAuditLogError(err?.message || 'Audit logs could not be loaded.');
      });
    return () => { cancelled = true; };
  }, [isSupaActive, isAuthenticated, activeTab, currentUser]);
  const [employees, setEmployees] = useState([]);
  const [employeeAttendance, setEmployeeAttendance] = useState([]);
  const [salaryAdvances, setSalaryAdvances] = useState([]);
  const [salaryPayments, setSalaryPayments] = useState([]);
  const [sfgGoods, setSfgGoods] = useState([]);
  const [barcodeRegistryRows, setBarcodeRegistryRows] = useState([]);
  const [pelletInwards, setPelletInwards] = useState([]);
  const [pelletConsumptions, setPelletConsumptions] = useState([]);
  const [pelletLoadError, setPelletLoadError] = useState('');
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [ocns, setOcns] = useState(() => getCachedOrderConfirmations());
  const [laminationRuns, setLaminationRuns] = useState([]);
  const [laminationStageCloses, setLaminationStageCloses] = useState([]);
  const [laminationOrderProgress, setLaminationOrderProgress] = useState([]);

  const handleSaveOcn = async (ocnRecord) => {
    requireDatabaseConnection('save order confirmation');
    const saved = await saveOrderConfirmation(ocnRecord, { mode: 'insert' });
    setOcns(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      const next = [saved, ...currentList.filter(item => item && item.id !== saved.id && item.ocnNumber !== saved.ocnNumber)];
      safeLocalStorageSet('samyak_cache_order_confirmations', next);
      return next;
    });
    return saved;
  };

  const handleSaveOcnAmendment = async ({ originalOcn, amendmentData, amendmentReason, amendedBy }) => {
    requireDatabaseConnection('amend order confirmation');
    const updated = await saveOrderConfirmationAmendment({ originalOcn, amendmentData, amendmentReason, amendedBy });
    setOcns(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      const next = currentList.map(item => item && item.id === updated.id ? updated : item);
      safeLocalStorageSet('samyak_cache_order_confirmations', next);
      return next;
    });
    return updated;
  };

  const handleSavePurchaseOrder = async (po) => {
    requireDatabaseConnection('save purchase order');
    const saved = await savePurchaseOrderToSupabase(po);
    setPurchaseOrders(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      return [saved, ...currentList.filter(p => p && p.poNumber !== saved.poNumber && p.id !== saved.id)];
    });
    return saved;
  };

  const handleSaveConsolidatedPoWithIndent = async (po, indent) => {
    requireDatabaseConnection('save consolidated purchase order and material indent');
    const { po: savedPo, indent: savedIndent } = await createConsolidatedPoWithIndentInSupabase(po, indent);
    setPurchaseOrders(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      return [savedPo, ...currentList.filter(p => p && p.poNumber !== savedPo.poNumber && p.id !== savedPo.id)];
    });
    if (savedIndent) {
      setIndents(prev => {
        const currentList = Array.isArray(prev) ? prev : [];
        return [savedIndent, ...currentList.filter(i => i && i.id !== savedIndent.id)];
      });
    }
    logAudit(
      'CREATE',
      'Purchase Orders',
      `Issued consolidated PO ${savedPo.poNumber} with material indent ${savedIndent?.indentNo || ''}`,
      savedPo.poNumber
    );
    return { po: savedPo, indent: savedIndent };
  };

  const handleUpdatePurchaseOrder = async (po) => {
    requireDatabaseConnection('update purchase order');
    const updated = await savePurchaseOrderToSupabase(po);
    setPurchaseOrders(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      return currentList.map(p => (p && (p.poNumber === updated.poNumber || p.id === updated.id)) ? updated : p);
    });
    return updated;
  };

  const handleDeletePurchaseOrder = async (poId) => {
    requireDatabaseConnection('delete purchase order');
    await deletePurchaseOrderFromSupabase(poId);
    setPurchaseOrders(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      return currentList.filter(p => p && p.id !== poId && p.poNumber !== poId);
    });
  };

  const handleAllocatePelletGrnNumber = async () => {
    const prefix = getDocumentPrefixes().grnPrefix || 'SIL/GRN/26-27/';
    return allocatePelletGrnNumber(prefix);
  };

  const handleSavePelletInward = async (item) => {
    if (!item) return;
    const inventoryItem = findPelletInventoryItem(inventory);
    const cleanItem = {
      ...item,
      grnPrefix: getDocumentPrefixes().grnPrefix || 'SIL/GRN/26-27/',
      status: item.status || 'Pending QC',
      qcStatus: item.qcStatus || item.status || 'Pending QC'
    };
    let companionGrn;
    try {
      companionGrn = buildPelletCompanionGrn(cleanItem, inventoryItem);
    } catch (e) {
      alert(e.message);
      throw e;
    }

    try {
      const saved = await savePelletInwardWithGrn({ ...cleanItem, companionGrn });
      const savedPellet = saved?.pellet || { ...cleanItem, grnNo: companionGrn.grnNo };
      const savedGrn = sanitizeGRN(saved?.grn || companionGrn);
      setPelletInwards(prev => [savedPellet, ...(prev || []).filter(i => String(i.id) !== String(savedPellet.id))]);
      setGrns(prev => [savedGrn, ...(prev || []).filter(g => String(g.id) !== String(savedGrn.id) && String(g.grnNo) !== String(savedGrn.grnNo))]);
      logAudit('Save Pellet Inward', 'Pellet Fuel Stock Management', `GRN ${savedPellet.grnNo} - Inwarded ${savedPellet.inwardQtyKg} kg (Submitted to QC Approval Lab)`, savedPellet.id);
      return savedPellet;
    } catch (e) {
      console.error("Failed to save pellet inward to Supabase:", e);
      alert(`Pellet inward was not saved: ${e.message}`);
      throw e;
    }
  };

  const handleDeletePelletInward = async (id) => {
    const targetItem = (pelletInwards || []).find(i => String(i.id) === String(id));
    try {
      await deletePelletInwardFromSupabase(id);
      setPelletInwards(prev => prev.filter(i => String(i.id) !== String(id)));
      if (targetItem && targetItem.grnNo) {
        await deleteGRNFromSupabase(id || targetItem.grnNo);
        setGrns(prev => prev.filter(g => g.grnNo !== targetItem.grnNo && String(g.id) !== String(id)));
      }
      logAudit('Delete Pellet Inward', 'Pellet Fuel Stock Management', `Deleted Pellet GRN record ${id}`, id);
    } catch (e) {
      console.error("Failed to delete pellet inward from Supabase:", e);
      alert(`Pellet inward was not deleted: ${e.message}`);
    }
  };

  const handleSavePelletConsumption = async (item) => {
    try {
      await savePelletConsumptionToSupabase(item);
      setPelletConsumptions(prev => [item, ...prev.filter(i => String(i.id) !== String(item.id))]);
      logAudit('Save Pellet Consumption', 'Pellet Fuel Stock Management', `Recorded ${item.consumedQtyKg} kg boiler consumption on ${item.consumptionDate}`, item.id);
    } catch (e) {
      console.error("Failed to save pellet consumption to Supabase:", e);
      alert(`Pellet consumption was not saved: ${e.message}`);
      throw e;
    }
  };

  const handleDeletePelletConsumption = async (id) => {
    try {
      await deletePelletConsumptionFromSupabase(id);
      setPelletConsumptions(prev => prev.filter(i => String(i.id) !== String(id)));
      logAudit('Delete Pellet Consumption', 'Pellet Fuel Stock Management', `Deleted Pellet consumption record ${id}`, id);
    } catch (e) {
      console.error("Failed to delete pellet consumption from Supabase:", e);
      alert(`Pellet consumption was not deleted: ${e.message}`);
    }
  };


  const logAudit = async (actionType, moduleName, details, targetId = null, actor = undefined) => {
    const entry = createAuditEntry(actor === undefined ? currentUser : actor, actionType, moduleName, details, targetId);
    try {
      await saveAuditLogToSupabase(entry);
      setAuditLogs(prev => pruneOldAuditLogs([entry, ...prev]));
    } catch (e) {
      console.error("Audit log was not saved:", e);
      alert(`The change was kept, but the audit log was not saved: ${describeSaveError(e)}`);
    }
  };

  const activeUsersList = useMemo(() => {
    const list = (users || []).filter(u => u && u.id && !u.id.startsWith('USR-SETTING-'));
    const map = new Map();
    list.forEach(u => {
      if (!u || (!u.id && !u.email)) return;
      const emailKey = (u.email || '').toLowerCase().trim();
      const key = emailKey || u.id;
      if (!map.has(key)) {
        map.set(key, u);
      } else {
        const existing = map.get(key);
        const isExistingUuid = existing.id && existing.id.length > 20;
        const isNewUuid = u.id && u.id.length > 20;
        if (isNewUuid && !isExistingUuid) {
          map.set(key, u);
        }
      }
    });
    return Array.from(map.values());
  }, [users]);

  const activeUserOptions = useMemo(() => {
    const list = [...activeUsersList];
    for (const extra of [sessionProfile, currentUser]) {
      if (extra?.id && !list.some(u => String(u.id) === String(extra.id))) {
        list.unshift(extra);
      }
    }
    return list.map(u => ({
      value: String(u.id),
      label: activeUserLabel(u),
    }));
  }, [activeUsersList, currentUser, sessionProfile]);
  const canSwitchActiveUser = realUserCanSwitchActiveUser(sessionProfile);

  const isUserTabAllowed = (user, tabKey) => roleHasModule(rolePermissions, assignedRolesOf(user), tabKey);

  const isTabAllowed = (tabKey) => isUserTabAllowed(currentUser, tabKey);

  useEffect(() => {
    if (!isAuthReady || !isAuthenticated || !currentUser || typeof window === 'undefined') return;
    if (isAuthCallbackLocation(window.location) || routeInfo.unknown) return;
    if (isTabAllowed(activeTab)) return;
    const home = nextModuleForDeniedTab(rolePermissions, currentUser, activeTab);
    if (home !== activeTab) handleTabChange(home);
  }, [isAuthReady, isAuthenticated, currentUser, activeTab, rolePermissions, routeInfo.unknown]);

  const [isBarcodeScannerOpen, setIsBarcodeScannerOpen] = useState(false);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [newBugCount, setNewBugCount] = useState(0);

  // Role-based PWA private notifications state
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState(() => getNotificationPermission());
  const [notificationTick, setNotificationTick] = useState(0);

  // Alt+B / Ctrl+B opens the barcode scanner. Ctrl/Cmd+\ collapses the sidebar.
  // Alt+Shift+R opens Report a Bug and does not use those chords.
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (isSidebarCollapseShortcut(e)) {
        if (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1024px)').matches) return;
        e.preventDefault();
        toggleSidebarRef.current?.();
        return;
      }
      if (isBugReportShortcut(e)) {
        e.preventDefault();
        setBugReportOpen(true);
        return;
      }
      if ((e.altKey || e.ctrlKey) && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        setIsBarcodeScannerOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !userHasRole(currentUser, 'Admin') || !isSupaActive) {
      setNewBugCount(0);
      return undefined;
    }
    let cancelled = false;
    const refresh = () => {
      countNewBugReports()
        .then((count) => { if (!cancelled) setNewBugCount(count); })
        .catch(() => { if (!cancelled) setNewBugCount(0); });
    };
    refresh();
    window.addEventListener('bug-reports-changed', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('bug-reports-changed', refresh);
    };
  }, [isAuthenticated, currentUser, isSupaActive]);

  // Reactive listener for Supabase credential updates
  useEffect(() => {
    const handleCredentialsChanged = (e) => {
      const isConfigured = isSupabaseConfigured();
      setIsSupaActive(isConfigured);
    };

    window.addEventListener('supabase-credentials-changed', handleCredentialsChanged);
    return () => window.removeEventListener('supabase-credentials-changed', handleCredentialsChanged);
  }, []);

  // IndexedDB hydration: DO NOT hydrate orders from IndexedDB.
  useEffect(() => {
    let isMounted = true;
    async function hydrateIdbAssets() {
      try {
        // IndexedDB is retained for non-order binary/artwork assets if needed
      } catch (err) {
        console.warn('Idb hydration error:', err);
      }
    }
    hydrateIdbAssets();
    return () => { isMounted = false; };
  }, []);


  const [e2eDispatchPreview] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'dispatch-packing';
    } catch {
      return false;
    }
  });

  const [e2eScrapPreview] = useState(() => readE2eScrapStorePreview());

  const [e2eMachinePreview] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'machine-for-process';
    } catch {
      return false;
    }
  });

  const applyE2eMachinePreview = () => {
    setMachines([
      { id: 'press', name: 'Expert 1000 Rotogravure Press', type: 'Rotogravure', status: 'Active' },
      { id: 'lam-b', name: 'Nordmeccanica Super Simplex', type: 'Lamination', status: 'Active' },
      { id: 'lam-a', name: 'Nordmeccanica Duplex', type: 'Lamination', status: 'Active' },
      { id: 'lam-down', name: 'Old Laminator', type: 'Lamination', status: 'Maintenance' },
      { id: 'slit', name: 'Titan Slitter', type: 'Slitting', status: 'Active' },
      { id: 'pouch', name: 'Mamta Pouch Line', type: 'Pouching', status: 'Inactive' },
      { id: 'flexo', name: 'Bobst Flexo', type: 'Flexographic Printing Press', status: 'Active', isPrimary: true },
      { id: 'spare-press', name: 'Alpha Gravure', type: 'Rotogravure', status: 'Active' }
    ]);
    setOrders([{
      id: 'ORD-2026-210',
      jobName: 'Machine mapping preview pouch',
      clientName: 'Samyak International',
      poNo: 'PO-210',
      orderQtyKg: 200,
      status: 'In Production'
    }]);
    setSfgGoods([{
      id: 'SFG-MAP-1',
      sfgBatchCode: 'SFG-MAP-1',
      jobName: 'Machine mapping preview pouch',
      orderId: 'ORD-2026-210',
      clientName: 'Samyak International',
      rollType: 'SFG',
      sfgType: 'Printed Rolls',
      totalNetKg: 80,
      consumedKg: 0,
      availableKg: 80,
      status: 'In Stock',
      storageBay: 'Bay A'
    }]);
  };

  useEffect(() => {
    if (!e2eMachinePreview) return;
    applyE2eMachinePreview();
  }, [e2eMachinePreview]);

  const [e2eMassBalancePreview] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'mass-balance';
    } catch {
      return false;
    }
  });

  const applyE2eMassBalancePreview = () => {
    setMachines([
      { id: 'slit', name: 'SP Ultraflex DSR RL 400 Slitter', type: 'Slitting', status: 'Active' }
    ]);
    setOrders([{
      id: 'ORD-2026-133',
      jobName: 'Darshan Guava Outer - Printed SFG Roll 1',
      clientName: 'Samyak International',
      poNo: 'PO-133',
      orderQtyKg: 801.2,
      status: 'In Production'
    }]);
    setSfgGoods([{
      id: 'SFG-BAL-1',
      sfgBatchCode: 'SFG-BC-ORD2026133-6337',
      jobName: 'Darshan Guava Outer - Printed SFG Roll 1',
      orderId: 'ORD-2026-133',
      clientName: 'Samyak International',
      filmType: 'PET',
      micron: 12,
      widthMm: 720,
      rollType: 'SFG',
      sfgType: 'Printed Rolls',
      totalNetKg: 801.2,
      consumedKg: 0,
      availableKg: 801.2,
      status: 'In Stock',
      storageBay: 'SFG Store (Bay B - Pre-Lamination)'
    }]);
  };

  useEffect(() => {
    if (!e2eMassBalancePreview) return;
    applyE2eMassBalancePreview();
  }, [e2eMassBalancePreview]);

  useEffect(() => {
    if (!e2eDispatchPreview) return;
    const entry = consumptionFromLog({
      id: 'SFG-LOG-1',
      sfgBatchCode: 'SFG-BC-ORD-2026-107-2',
      consumedKg: 107,
      operatorName: 'Samyak Jain',
      timestamp: '2026-10-26T09:13:00.000Z',
      shift: 'Day Shift',
      targetMachine: 'Expert 1000 Rotogravure Press',
      notes: 'Bay A',
      targetProcess: 'Dispatch Packing'
    }, {
      orderId: 'ORD-2026-107',
      jobName: 'Sonu jaljeera shots inner - Printed SFG Roll 2',
      clientName: 'Samyak International',
      consumedBy: 'samyak.jain@samyakinternational.in',
      suggestedDispatchId: 'PL-2026-606130'
    });
    const applied = applyDispatchPackingConsumption({ shipments: [], entry, now: '2026-10-26T09:13:00.000Z' });
    const shipment = {
      ...applied.shipment,
      items: [{
        rollNo: 1,
        barcodeId: 'PKG-1',
        substrateSpec: 'PET 12µm × 460mm',
        tareWeightKg: 4.5,
        coreWeightKg: 4.5,
        netWeightKg: 50,
        grossWeightKg: 54.5,
        unit: 'Kg'
      }],
      totalRolls: 1,
      totalNetWeightKg: 50,
      totalGrossWeightKg: 54.5
    };
    setOrders([{
      id: 'ORD-2026-107',
      jobName: 'Sonu jaljeera shots inner - Printed SFG Roll 2',
      clientName: 'Samyak International',
      poNo: 'PO-107',
      orderQtyKg: 500,
      status: 'In Production'
    }]);
    setDispatchShipments([shipment]);
    setSfgGoods([{
      id: 'FG-READY-2',
      sfgBatchCode: 'FG-READY-2',
      jobName: 'Sonu jaljeera shots inner - Printed SFG Roll 2',
      orderId: 'ORD-2026-107',
      clientName: 'Samyak International',
      rollType: 'FG',
      sfgType: 'Finished Goods',
      totalNetKg: 40,
      consumedKg: 0,
      availableKg: 40,
      status: 'In Stock'
    }]);
  }, []);

  useEffect(() => {
    if (!e2eScrapPreview) return;
    setOrders(e2eScrapPreview.orders);
    setJobMasters(e2eScrapPreview.jobMasters);
    setMachines(e2eScrapPreview.machines);
    setProductionRecords(e2eScrapPreview.productionRecords);
  }, [e2eScrapPreview]);

  const [e2eConsumablesStock] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'consumables-stock';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!e2eConsumablesStock) return undefined;
    setConsumables([
      {
        id: 'CS-1',
        itemCode: 'CON-SOL-014',
        name: 'Ethyl Acetate Solvent',
        category: 'Chemicals & Solvents',
        unit: 'Litres',
        currentStock: 18,
        minReserve: 80,
        unitCost: 92,
        assignedMachine: 'Printing Press 1 (8-Color Rotogravure)',
        location: 'Solvent Cage B',
        lastRestocked: '2026-10-24',
      },
      {
        id: 'CS-2',
        itemCode: 'CON-SPR-221',
        name: 'Doctor Blade 40mm',
        category: 'Printing Spares',
        unit: 'Nos',
        currentStock: 24,
        minReserve: 6,
        unitCost: 450,
        assignedMachine: 'Printing Press 2 (6-Color Rotogravure)',
        location: 'Rack A-3',
        lastRestocked: '2026-10-28',
      },
      {
        id: 'CS-3',
        itemCode: 'CON-ADH-008',
        name: 'Solventless Adhesive',
        category: 'Adhesives',
        unit: 'Kg',
        currentStock: 140,
        minReserve: 40,
        unitCost: 270,
        assignedMachine: 'Solventless Laminator (Nordmeccanica)',
        location: 'Cold Room 1',
        lastRestocked: '2026-10-30',
      },
    ]);
    return undefined;
  }, [e2eConsumablesStock]);

  const [e2eActiveUserPreview] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'active-user';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!e2eActiveUserPreview) return undefined;
    const self = e2eStubUser();
    setUsers([
      self,
      {
        id: 'e2e-sales',
        username: 'rita.sales',
        name: 'Rita Sales',
        email: 'rita.sales@samyakinternational.in',
        role: 'Sales Manager',
        roles: ['Sales Manager'],
      },
      {
        id: 'e2e-store',
        username: 'store.lead',
        name: 'Store Lead',
        email: 'store.lead@samyakinternational.in',
        role: 'Store Manager',
        roles: ['Store Manager'],
      },
    ].filter(Boolean));
    return undefined;
  }, [e2eActiveUserPreview]);

  const [e2ePrintingDeadline] = useState(() => {
    if (import.meta.env.VITE_E2E_STUB_AUTH !== '1' || typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('e2e') === 'printing-deadline';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!e2ePrintingDeadline) return undefined;
    const today = plantCalendarDate(new Date());
    const shift = (days) => {
      const [year, month, day] = today.split('-').map(Number);
      return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
    };
    const overdueOrder = {
      id: 'ORD-2026-310',
      jobName: 'Atta 5kg overdue',
      clientName: 'Sharma Traders',
      orderQtyKg: 80,
      status: 'Scheduled',
      targetDeliveryDate: shift(-2),
      deliveryDate: shift(-2),
      materialRequirements: [{
        id: 'REQ-310-1',
        filmType: 'PET',
        micron: 12,
        widthMm: 1000,
        qtyKg: 80,
        poIssued: false,
      }],
    };
    const dueSoonOrder = {
      id: 'ORD-2026-311',
      jobName: 'Masala pouch due soon',
      clientName: 'Sharma Traders',
      orderQtyKg: 120,
      status: 'Scheduled',
      jobMasterId: 'JM-E2E-311',
      targetDeliveryDate: shift(2),
      deliveryDate: shift(2),
      materialRequirements: [{
        id: 'REQ-311-1',
        filmType: 'PET',
        micron: 12,
        widthMm: 800,
        qtyKg: 120,
        poIssued: true,
        poNumber: 'PO-E2E-311',
      }],
    };
    const jobMastersPreview = [{
      id: 'JM-E2E-311',
      jobName: 'Masala pouch due soon',
      approvedByHead: true,
      artworkUrl: 'https://erp.samyakinternational.in/artwork/masala.pdf',
      jobCardFileUrl: 'https://erp.samyakinternational.in/artwork/masala.pdf',
    }];
    const cylindersPreview = [{
      id: 'CYL-E2E-311',
      jobMasterId: 'JM-E2E-311',
      jobName: 'Masala pouch due soon',
      approvedByHead: false,
      artworkUrl: '',
    }];
    const purchaseOrdersPreview = [{
      id: 'PO-E2E-311',
      poNumber: 'PO-E2E-311',
      linkedOrderId: 'ORD-2026-311',
      status: 'Pending Delivery',
    }];
    const grnsPreview = [{
      id: 'GRN-E2E-311',
      poNumber: 'PO-E2E-311',
      status: 'Pending QC Approval',
      qcStatus: 'Pending QC',
    }];
    const sources = {
      jobMasters: true,
      inventory: true,
      cylinders: true,
      schedules: true,
      machineAssignments: true,
      grns: true,
      purchaseOrders: true,
      productionRecords: true,
      storeIssues: true,
    };
    const context = {
      leadDays: 3,
      today,
      inventory: [],
      inventoryChecked: true,
      jobMasters: jobMastersPreview,
      jobMastersChecked: true,
      cylinders: cylindersPreview,
      cylindersChecked: true,
      purchaseOrders: purchaseOrdersPreview,
      purchaseOrdersChecked: true,
      grns: grnsPreview,
      grnsChecked: true,
      schedules: [],
      schedulesChecked: true,
      machineAssignments: {},
      machineAssignmentsChecked: true,
      productionRecords: [],
      productionRecordsChecked: true,
      storeIssues: [],
      storeIssuesChecked: true,
    };
    const extraOverdue = Array.from({ length: 9 }, (_, index) => ({
      id: `ORD-2026-${312 + index}`,
      jobName: `Overdue job ${index + 2}`,
      clientName: 'Sharma Traders',
      orderQtyKg: 40 + index,
      status: 'Scheduled',
      targetDeliveryDate: shift(-(index + 3)),
      deliveryDate: shift(-(index + 3)),
      materialRequirements: [{
        id: `REQ-${312 + index}`,
        filmType: 'PET',
        micron: 12,
        widthMm: 900,
        qtyKg: 40,
        poIssued: false,
      }],
    }));
    const extraDueSoon = Array.from({ length: 5 }, (_, index) => ({
      id: `ORD-2026-${330 + index}`,
      jobName: `Due soon job ${index + 2}`,
      clientName: 'Sharma Traders',
      orderQtyKg: 50,
      status: 'Scheduled',
      targetDeliveryDate: shift(index % 4),
      deliveryDate: shift(index % 4),
      materialRequirements: [{
        id: `REQ-D-${330 + index}`,
        filmType: 'PET',
        micron: 12,
        widthMm: 800,
        qtyKg: 50,
        poIssued: true,
        poNumber: 'PO-E2E-311',
      }],
    }));
    const previewOrders = [overdueOrder, dueSoonOrder, ...extraOverdue, ...extraDueSoon];
    setOrders(previewOrders);
    setJobMasters(jobMastersPreview);
    setCylinders(cylindersPreview);
    setInventory([]);
    setPurchaseOrders(purchaseOrdersPreview);
    setGrns(grnsPreview);
    setSchedules([]);
    setProductionRecords([]);
    setStoreIssueTransactions([]);
    setPrintingLeadDays(3);
    setDeadlineSources(sources);
    const reminders = printingDeadlineReminderRows(previewOrders, context);
    const plan = planPrintingDeadlineNotices({ reminders, plantDay: today, existing: [] });
    setDeadlineSummary(plan.summary);
    return undefined;
  }, [e2ePrintingDeadline]);

  // Fetch all tables from Supabase on initial load or credential changes
  useEffect(() => {
    if (!isAuthReady) return;
    if (!isSupaActive || !isAuthenticated) {
      setIsDataLoading(false);
      setOrdersLoading(false);
      setIsDataFetched(true);
      return;
    }

    let isMounted = true;
    async function loadSupabaseData() {
      setIsDataLoading(true);
      setIsDataFetched(false);
      let loadedOrders = [];
      let loadedSfg = [];
      let loadedChallans = [];
      let loadedShipments = [];
      let loadedCloseSettings = { enabled: true, tolerancePct: 10 };

      // Failsafe timer: Ensure UI unblocks even when a secondary fetch hangs.
      const failsafeTimer = setTimeout(() => {
        if (isMounted) {
          console.warn('[Supabase Load Failsafe] 8s elapsed, unlocking UI.');
          setIsDataLoading(false);
          setOrdersLoading(false);
          setIsDataFetched(true);
        }
      }, 8000);

      const fetchWithTimeout = (promise, ms = 12000) => {
        return Promise.race([
          promise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('Fetch timeout')), ms))
        ]);
      };

      const fetchSafe = async (fn, label, ms = 12000) => {
        try {
          const res = await fetchWithTimeout(fn(), ms);
          return res;
        } catch (e) {
          console.warn(`[Supabase Load Notice] ${label}:`, e?.message || e);
          return null;
        }
      };

      const fetchPelletBook = async (fn) => {
        try {
          const data = await fetchWithTimeout(fn(), 12000);
          return { data, error: null };
        } catch (e) {
          console.warn('[Supabase Load Notice] Pellet fuel:', e?.message || e);
          return { data: null, error: e };
        }
      };

      try {
        // Only an Admin may upload leftover browser copies. Other roles were
        // hitting RLS on every sign-in and showing a save error for a change
        // they did not make.
        if (assignedRolesOf(currentUser || sessionProfile).includes('Admin')) {
          try {
            const localSnapshot = snapshotBrowserStorage(window.localStorage);
            const settingsSnapshot = await fetchAllSystemSettings().catch(() => ({}));
            await importLegacyBusinessRecords({
              supabase,
              local: localSnapshot,
              settings: settingsSnapshot || {}
            });
            clearImportedLocalKeys(window.localStorage, localKeysToClear(localSnapshot));
          } catch (importErr) {
            console.error('[Legacy import] Browser copies were kept because the upload failed:', importErr);
            alert(`Some records saved only in this browser could not be uploaded. They were left on this device. ${describeSaveError(importErr)}`);
          }
        }

        const accessUser = currentUser || sessionProfile;
        const roleNames = assignedRolesOf(accessUser);
        const accessAdmin = roleNames.includes('Admin');
        let accessMatrix = rolePermissions;
        const loadedMatrix = await fetchSafe(fetchRolePermissionsFromSupabase, 'Role Permissions');
        if (loadedMatrix && typeof loadedMatrix === 'object' && !Array.isArray(loadedMatrix) && Object.keys(loadedMatrix).length > 0) {
          accessMatrix = loadedMatrix;
        }
        accessMatrix = applyOperatorSfgViewBoundary(applyLaminationDefaults(applyPrintRunAnalyticsDefaults(applyDirectSlittingDefaults(applyBarcodePermissionDefaults(accessMatrix)))));
        setRolePermissions(accessMatrix);
        safeLocalStorageSet('samyak_cache_role_permissions', accessMatrix);
        const allow = (moduleKey) => roleHasModule(accessMatrix, roleNames, moduleKey);
        const need = (...keys) => roleNeedsAny(accessMatrix, roleNames, keys.length === 1 && Array.isArray(keys[0]) ? keys[0] : keys);
        const hrAllowed = canReadPayroll(roleNames);
        const remember = (moduleKey, storageKey, value) => {
          if (allow(moduleKey)) safeLocalStorageSet(storageKey, value);
          else {
            try { localStorage.removeItem(storageKey); } catch (e) { }
          }
        };
        cachesToDrop(accessMatrix, roleNames).forEach((key) => {
          try { localStorage.removeItem(key); } catch (e) { }
        });
        if (!hrAllowed && isMounted) {
          setEmployees([]);
          setEmployeeAttendance([]);
          setSalaryAdvances([]);
          setSalaryPayments([]);
        }
        if (!accessAdmin && isMounted) setAuditLogs([]);

        const currentOrdersVersion = ++ordersFetchVersion.current;
        setOrdersLoading(true);
        setOrdersError(null);

        // ====================================================================
        // STAGE 1: CORE OPERATIONAL ESSENTIALS (Priority 1)
        // Fetches orders, jobs, inventory, cylinders, partners, and schedules.
        // Once completed, unblocks the UI so users experience near-instant load.
        // ====================================================================
        console.log('[Supabase Load] Stage 1: Loading core operational essentials...');
        const [
          supaOrders,
          supaJobMasters,
          supaInv,
          supaCyls,
          supaVendors,
          supaClients,
          supaMachines,
          supaSchedules
        ] = await Promise.all([
          need(BOOT_NEEDS.orders)
            ? fetchWithTimeout(fetchOrders(), 12000).catch(err => {
              console.error('[ORDERS][FETCH] Failed to load from Supabase:', err);
              return null;
            })
            : Promise.resolve(null),
          need(BOOT_NEEDS.jobMasters) ? fetchSafe(fetchJobMasters, 'Job Masters') : Promise.resolve(null),
          need(BOOT_NEEDS.inventory) ? fetchSafe(fetchInventory, 'Inventory') : Promise.resolve(null),
          need(BOOT_NEEDS.cylinders) ? fetchSafe(fetchCylinders, 'Cylinders') : Promise.resolve(null),
          need(BOOT_NEEDS.vendors) ? fetchSafe(fetchVendors, 'Vendors') : Promise.resolve(null),
          need(BOOT_NEEDS.clients) ? fetchSafe(fetchClients, 'Clients') : Promise.resolve(null),
          need(BOOT_NEEDS.machines) ? fetchSafe(fetchPrintingMachines, 'Printing Machines') : Promise.resolve(null),
          need(BOOT_NEEDS.schedules) ? fetchSafe(fetchProductionSchedules, 'Production Schedules') : Promise.resolve(null)
        ]);

        if (!isMounted) return;

        // Hydrate Orders
        if (Array.isArray(supaOrders)) {
          const cleanOrders = recordsAfterDataLoad(supaOrders).filter(
            o => o && o.id && !deletedOrderIdsRef.current.has(o.id)
          );
          setOrders(cleanOrders);
          loadedOrders = cleanOrders;
          remember('orders', 'samyak_cache_orders', cleanOrders);

          const runningInDb = cleanOrders.find(o =>
            (o.status === 'In Production' || o.printingStatus === 'In Production') &&
            o.printingStartTime &&
            !o.printingEndTime &&
            !o.isPrintingCompleted
          );
          if (runningInDb) setPressActiveRunningJob(runningInDb);

        }
        setOrdersLoading(false);

        // Hydrate Job Masters
        if (Array.isArray(supaJobMasters)) {
          const cleanJM = recordsAfterDataLoad(supaJobMasters);
          setJobMasters(cleanJM);
          remember('job_masters', 'samyak_cache_job_masters', cleanJM);
        }

        // Hydrate Inventory
        if (Array.isArray(supaInv)) {
          const cleanInv = recordsAfterDataLoad(supaInv).map(sanitizeInventoryItem);
          setInventory(cleanInv);
          remember('inventory', 'samyak_cache_inventory', cleanInv);
          cleanInv.forEach(item => {
            if (item && item.itemName && (item.itemName.includes('|||') || item.itemName.startsWith('{'))) {
              saveInventoryItemToSupabase(sanitizeInventoryItem(item)).catch((error) => {
                reportBackgroundFailure(error, 'An inventory row was not rewritten while loading');
              });
            }
          });
        }

        // Hydrate Cylinders
        if (Array.isArray(supaCyls)) {
          const cleanCyls = recordsAfterDataLoad(supaCyls);
          setCylinders(cleanCyls);
          remember('cylinders', 'samyak_cache_cylinders', cleanCyls);
        }

        // Hydrate Vendors
        if (Array.isArray(supaVendors)) {
          const cleanVendors = recordsAfterDataLoad(supaVendors);
          setVendors(cleanVendors);
          remember('vendors', 'samyak_cache_vendors', cleanVendors);
        }

        // Hydrate Clients
        if (Array.isArray(supaClients)) {
          const cleanClients = recordsAfterDataLoad(supaClients);
          setClients(cleanClients);
          remember('clients', 'samyak_cache_clients', cleanClients);
        }

        // Hydrate Machines
        if (Array.isArray(supaMachines)) {
          const cleanMachines = recordsAfterDataLoad(supaMachines);
          setMachines(cleanMachines);
          remember('printing_scheduler', 'samyak_cache_printing_machines', cleanMachines);
        }

        // Hydrate Schedules
        if (Array.isArray(supaSchedules)) {
          const cleanSchedules = recordsAfterDataLoad(supaSchedules);
          setSchedules(cleanSchedules);
          remember('printing_scheduler', 'samyak_cache_production_schedules', cleanSchedules);
        }

        // UNBLOCK UI: User can now interact with core views while background stages finish
        setIsDataLoading(false);
        setIsDataFetched(true);

        // ====================================================================
        // STAGE 2: SECONDARY OPERATIONAL RECORDS (Priority 2)
        // Loads records, GRNs, rolls, shipments, quality certificates, SFG & pellets
        // ====================================================================
        console.log('[Supabase Load] Stage 2: Loading secondary records & supply-chain...');
        const [
          supaGRNs,
          supaProd,
          supaUsers,
          supaSheets,
          supaRolls,
          supaShipments,
          supaInks,
          supaSFG,
          supaDCs,
          supaCoAs,
          supaPelletInwards,
          supaPelletConsumptions,
          supaPOs,
          supaOcns,
          supaLamRuns,
          supaLamCloses,
          supaLamProgress
        ] = await Promise.all([
          need(BOOT_NEEDS.grns) ? fetchSafe(fetchGRNs, 'GRNs') : Promise.resolve(null),
          need(BOOT_NEEDS.productionRecords) ? fetchSafe(fetchProductionRecords, 'Production Records') : Promise.resolve(null),
          fetchSafe(fetchUsers, 'Users'),
          need(BOOT_NEEDS.datasheets) ? fetchSafe(fetchJobDataSheets, 'Job Data Sheets') : Promise.resolve(null),
          need(BOOT_NEEDS.rolls) ? fetchSafe(fetchInventoryRolls, 'Inventory Rolls') : Promise.resolve(null),
          need(BOOT_NEEDS.shipments) ? fetchSafe(fetchDispatchShipments, 'Dispatch Shipments') : Promise.resolve(null),
          need(BOOT_NEEDS.inks) ? fetchSafe(fetchInks, 'Inks') : Promise.resolve(null),
          need(BOOT_NEEDS.sfg) ? fetchSafe(fetchSFGGoodsFromSupabase, 'SFG Goods') : Promise.resolve(null),
          need(BOOT_NEEDS.challans) ? fetchSafe(fetchDeliveryChallansFromSupabase, 'Delivery Challans') : Promise.resolve(null),
          need(BOOT_NEEDS.coas) ? fetchSafe(fetchCertificatesOfAnalysisFromSupabase, 'Certificates of Analysis') : Promise.resolve(null),
          need(BOOT_NEEDS.pellets) ? fetchPelletBook(fetchPelletInwardsFromSupabase) : Promise.resolve({ data: null, error: null }),
          need(BOOT_NEEDS.pellets) ? fetchPelletBook(fetchPelletConsumptionsFromSupabase) : Promise.resolve({ data: null, error: null }),
          need(BOOT_NEEDS.purchaseOrders) ? fetchSafe(fetchPurchaseOrders, 'Purchase Orders') : Promise.resolve(null),
          need(BOOT_NEEDS.ocns) ? fetchSafe(fetchOrderConfirmations, 'Order Confirmations') : Promise.resolve(null),
          need(BOOT_NEEDS.laminationRuns) ? fetchSafe(fetchLaminationRuns, 'Lamination Runs') : Promise.resolve(null),
          need(BOOT_NEEDS.laminationRuns) ? fetchSafe(fetchLaminationStageCloses, 'Lamination Stage Closes') : Promise.resolve(null),
          need(BOOT_NEEDS.laminationRuns) ? fetchSafe(fetchLaminationOrderProgress, 'Lamination Order Progress') : Promise.resolve(null)
        ]);

        if (!isMounted) return;

        if (Array.isArray(supaGRNs)) {
          const cleanGRNs = recordsAfterDataLoad(supaGRNs).map(sanitizeGRN);
          setGrns(cleanGRNs);
          remember('inventory', 'samyak_cache_grns', cleanGRNs);
          // GRNs loading, including when Inventory opens, must not send mail.
          // The QC-overdue list is shown on that page and emailed only from its button.
        }

        if (Array.isArray(supaProd)) {
          const cleanProd = recordsAfterDataLoad(supaProd);
          setProductionRecords(cleanProd);
          remember('production_records', 'samyak_cache_production_records', cleanProd);
        }

        if (Array.isArray(supaUsers) && supaUsers.length > 0) {
          setUsers(supaUsers);
          safeLocalStorageSet('samyak_cache_users', supaUsers);
        }

        if (Array.isArray(supaSheets)) {
          const cleanSheets = recordsAfterDataLoad(supaSheets);
          setJobDataSheets(cleanSheets);
          remember('job_masters', 'samyak_cache_job_datasheets', cleanSheets);
        }

        if (Array.isArray(supaRolls)) {
          const cleanRolls = recordsAfterDataLoad(supaRolls);
          setInventoryRolls(cleanRolls);
          remember('inventory', 'samyak_cache_inventory_rolls', cleanRolls);
        }

        if (Array.isArray(supaShipments)) {
          const cleanShip = recordsAfterDataLoad(supaShipments);
          setDispatchShipments(cleanShip);
          loadedShipments = cleanShip;
          remember('dispatch', 'samyak_cache_dispatch_shipments', cleanShip);
        }

        if (Array.isArray(supaInks)) {
          setInks(supaInks);
          remember('ink_management', 'samyak_cache_inks', supaInks);
        }

        if (Array.isArray(supaSFG)) {
          const cleanSFG = recordsAfterDataLoad(supaSFG);
          setSfgGoods(cleanSFG);
          loadedSfg = cleanSFG;
          remember('sfg_store', 'samyak_cache_sfg_goods', cleanSFG);
        }

        if (Array.isArray(supaDCs)) {
          const cleanDCs = recordsAfterDataLoad(supaDCs);
          setDeliveryChallans(cleanDCs);
          loadedChallans = cleanDCs;
          remember('dispatch', 'samyak_cache_delivery_challans', cleanDCs);
        }

        if (Array.isArray(supaCoAs)) {
          const cleanCoAs = recordsAfterDataLoad(supaCoAs);
          setCertificateOfAnalyses(cleanCoAs);
          remember('production_records', 'samyak_cache_certificate_of_analyses', cleanCoAs);
        }

        if (Array.isArray(supaLamRuns)) setLaminationRuns(supaLamRuns);
        if (Array.isArray(supaLamCloses)) setLaminationStageCloses(supaLamCloses);
        if (Array.isArray(supaLamProgress)) setLaminationOrderProgress(supaLamProgress);

        const pelletErrors = [supaPelletInwards?.error, supaPelletConsumptions?.error].filter(Boolean);
        if (pelletErrors.length > 0) {
          setPelletLoadError(pelletErrors.map(error => error.message || String(error)).join(' '));
        } else {
          setPelletLoadError('');
          if (Array.isArray(supaPelletInwards?.data)) {
            setPelletInwards(supaPelletInwards.data);
            remember('pellet_fuel', 'samyak_cache_pellet_inwards', supaPelletInwards.data);
          }
          if (Array.isArray(supaPelletConsumptions?.data)) {
            setPelletConsumptions(supaPelletConsumptions.data);
            remember('pellet_fuel', 'samyak_cache_pellet_consumptions', supaPelletConsumptions.data);
          }
        }

        if (Array.isArray(supaPOs)) {
          const cleanPOs = recordsAfterDataLoad(supaPOs).map(sanitizePurchaseOrder).filter(Boolean);
          setPurchaseOrders(cleanPOs);
          remember('purchase_orders', 'samyak_cache_purchase_orders', cleanPOs);
        }

        if (Array.isArray(supaOcns)) {
          const cleanOcns = recordsAfterDataLoad(supaOcns);
          setOcns(cleanOcns);
          remember('job_punching', 'samyak_cache_order_confirmations', cleanOcns);
        }

        if (allow('barcodes')) {
          const registry = await fetchSafe(fetchBarcodeRegistry, 'Barcode registry');
          if (Array.isArray(registry) && isMounted) {
            setBarcodeRegistryRows(registry);
            remember('barcodes', 'samyak_cache_barcode_registry', registry);
          }
        } else if (isMounted) {
          setBarcodeRegistryRows([]);
        }

        // ====================================================================
        // STAGE 3: HR, PAYROLL, AUDIT & ALL SYSTEM SETTINGS (Batch-loaded)
        // Uses batch `fetchAllSystemSettings()` in a single query
        // ====================================================================
        console.log('[Supabase Load] Stage 3: Loading HR, compliance & batch system settings...');
        const [
          supaEmployees,
          supaAttendance,
          supaAdvances,
          supaPayments,
          supaRolePerms,
          supaAuditLogs,
          allSettings
        ] = await Promise.all([
          hrAllowed ? fetchSafe(fetchEmployeesFromSupabase, 'Employees') : Promise.resolve(null),
          hrAllowed ? fetchSafe(fetchEmployeeAttendanceFromSupabase, 'Attendance') : Promise.resolve(null),
          hrAllowed ? fetchSafe(fetchSalaryAdvancesFromSupabase, 'Salary Advances') : Promise.resolve(null),
          hrAllowed ? fetchSafe(fetchSalaryPaymentsFromSupabase, 'Salary Payments') : Promise.resolve(null),
          Promise.resolve(accessMatrix),
          accessAdmin ? fetchSafe(() => fetchAuditLogsPage({ limit: 100, offset: 0 }), 'Audit Logs') : Promise.resolve(null),
          fetchSafe(fetchAllSystemSettings, 'All System Settings')
        ]);

        if (!isMounted) return;

        if (!hrAllowed) {
          clearHrCache();
        } else if (Array.isArray(supaEmployees)) {
          const cleanEmps = recordsAfterDataLoad(supaEmployees);
          setEmployees(cleanEmps);
          safeLocalStorageSet('samyak_cache_employees', cleanEmps);
        }

        if (hrAllowed && Array.isArray(supaAttendance)) {
          const cleanAtt = recordsAfterDataLoad(supaAttendance);
          setEmployeeAttendance(prev => {
            const map = new Map();
            cleanAtt.forEach(a => { if (a && a.id) map.set(a.id, a); });
            (prev || []).forEach(p => { if (p && p.id && !map.has(p.id)) map.set(p.id, p); });
            const merged = Array.from(map.values());
            safeLocalStorageSet('samyak_cache_employee_attendance', merged);
            return merged;
          });
        }

        if (hrAllowed && Array.isArray(supaAdvances)) {
          const cleanAdv = recordsAfterDataLoad(supaAdvances);
          setSalaryAdvances(prev => {
            const map = new Map();
            cleanAdv.forEach(adv => { if (adv && adv.id) map.set(adv.id, adv); });
            (prev || []).forEach(p => { if (p && p.id && !map.has(p.id)) map.set(p.id, p); });
            const merged = Array.from(map.values());
            safeLocalStorageSet('samyak_cache_salary_advances', merged);
            return merged;
          });
        }

        if (hrAllowed && Array.isArray(supaPayments)) {
          const cleanPay = recordsAfterDataLoad(supaPayments);
          setSalaryPayments(prev => {
            const map = new Map();
            cleanPay.forEach(pay => { if (pay && pay.id) map.set(pay.id, pay); });
            (prev || []).forEach(p => { if (p && p.id && !map.has(p.id)) map.set(p.id, p); });
            const merged = Array.from(map.values());
            safeLocalStorageSet('samyak_cache_salary_payments', merged);
            return merged;
          });
        }

        if (supaRolePerms && typeof supaRolePerms === 'object' && Object.keys(supaRolePerms).length > 0) {
          const nextPerms = applyLaminationDefaults(applyPrintRunAnalyticsDefaults(applyDirectSlittingDefaults(applyBarcodePermissionDefaults(supaRolePerms))));
          setRolePermissions(nextPerms);
          safeLocalStorageSet('samyak_cache_role_permissions', nextPerms);
        }

        if (accessAdmin && supaAuditLogs && Array.isArray(supaAuditLogs.logs)) {
          const pruned = pruneOldAuditLogs(supaAuditLogs.logs);
          auditFetchedCountRef.current = supaAuditLogs.logs.length;
          setAuditLogTotal(Number(supaAuditLogs.total) || pruned.length);
          setAuditLogs(pruned);
          setAuditLogError('');
        } else if (accessAdmin && Array.isArray(supaAuditLogs)) {
          const pruned = pruneOldAuditLogs(supaAuditLogs);
          auditFetchedCountRef.current = pruned.length;
          setAuditLogTotal(pruned.length);
          setAuditLogs(pruned);
          setAuditLogError('');
        } else if (accessAdmin && supaAuditLogs == null) {
          setAuditLogError('Audit logs could not be loaded.');
        } else if (!accessAdmin) {
          try {
            localStorage.removeItem('samyak_cache_audit_logs');
            localStorage.removeItem('samyak_erp_audit_logs');
          } catch (e) { }
        }

        // Process batch settings returned from single query
        if (allSettings && typeof allSettings === 'object') {
          if (allSettings.doc_prefixes) safeLocalStorageSet('samyak_doc_prefixes', allSettings.doc_prefixes);
          if (allSettings.doc_terms) safeLocalStorageSet('samyak_doc_terms', allSettings.doc_terms);
          if (allSettings.company_logo) safeLocalStorageSet('samyak_company_logo', allSettings.company_logo);
          if (allSettings.auth_signature) safeLocalStorageSet('samyak_authorised_signature', allSettings.auth_signature);
          if (allSettings.material_cost_settings) {
            safeLocalStorageSet('samyak_material_cost_settings', typeof allSettings.material_cost_settings === 'string' ? allSettings.material_cost_settings : JSON.stringify(allSettings.material_cost_settings));
          }
          if (allSettings.processing_rates) {
            safeLocalStorageSet('samyak_processing_rates', typeof allSettings.processing_rates === 'string' ? allSettings.processing_rates : JSON.stringify(allSettings.processing_rates));
          }
          if (allSettings.inventory_ageing_settings) {
            safeLocalStorageSet('samyak_inventory_ageing_settings', typeof allSettings.inventory_ageing_settings === 'string' ? allSettings.inventory_ageing_settings : JSON.stringify(allSettings.inventory_ageing_settings));
          }
          if (allSettings.storage_bays_master && Array.isArray(allSettings.storage_bays_master)) {
            safeLocalStorageSet('samyak_storage_bays_master', JSON.stringify(allSettings.storage_bays_master));
          }
          if (allSettings.film_substrates_master && Array.isArray(allSettings.film_substrates_master)) {
            safeLocalStorageSet('samyak_film_substrates_master', JSON.stringify(allSettings.film_substrates_master));
          }
          applyRemoteCompanyProfile(allSettings.company_profile);
          loadedCloseSettings = normalizeAutoCloseSettings(allSettings);
          setOrderCloseSettings(loadedCloseSettings);
          setPrintingLeadDays(normalizePrintingLeadDays(allSettings[PRINTING_LEAD_DAYS_SETTING]));
          setExtraPrintPercent(normalizeExtraPrintPercent(allSettings[EXTRA_PRINT_PERCENT_SETTING]));
          setStockReservationEnabled(normalizeStockReservationEnabled(allSettings[STOCK_RESERVATION_SETTING]));
          if (allSettings[WASTAGE_ALLOWANCES_SETTING] !== undefined) {
            setWastageAllowances(normalizeWastageAllowances(allSettings[WASTAGE_ALLOWANCES_SETTING]));
          }
          const tol = Number(allSettings[METERS_VARIANCE_TOLERANCE_SETTING_KEY]);
          if (Number.isFinite(tol) && tol > 0) setMetersVarianceTolerancePct(tol);
          if (allSettings[LAMINATION_ADHESIVE_SETTING_KEY] !== undefined) {
            setLaminationAdhesiveSettings(normalizeLaminationAdhesiveSettings(allSettings[LAMINATION_ADHESIVE_SETTING_KEY]));
          }
        }

        const [indentRows, issueRows, consumableRows, storeRows, pressBoard] = await Promise.all([
          need(BOOT_NEEDS.indents) ? fetchSafe(() => fetchPayloadRecords(supabase, 'material_indents'), 'Material indents') : Promise.resolve(null),
          need(BOOT_NEEDS.indents) ? fetchSafe(() => fetchPayloadRecords(supabase, 'machine_issues'), 'Machine issues') : Promise.resolve(null),
          need(BOOT_NEEDS.indents) ? fetchSafe(() => fetchPayloadRecords(supabase, 'consumables'), 'Consumables') : Promise.resolve(null),
          need(BOOT_NEEDS.indents) ? fetchSafe(() => fetchPayloadRecords(supabase, 'store_issue_transactions'), 'Store issues') : Promise.resolve(null),
          need(BOOT_NEEDS.schedules) ? fetchSafe(() => fetchPressBoard(supabase), 'Press board') : Promise.resolve(null)
        ]);
        if (Array.isArray(indentRows)) setIndents(indentRows);
        if (Array.isArray(issueRows)) setMachineIssues(issueRows);
        if (Array.isArray(consumableRows)) setConsumables(consumableRows);
        if (Array.isArray(storeRows)) setStoreIssueTransactions(recordsAfterDataLoad(storeRows));
        if (pressBoard) {
          setPressQueueOrder(Array.isArray(pressBoard.queueOrder) ? pressBoard.queueOrder : []);
          setPressMachineAssignments(pressBoard.machineAssignments || {});
          setPressActiveRunningJob(pressBoard.activeRunningJob || null);
        }
        if (isMounted) {
          setDeadlineSources((prev) => ({
            ...prev,
            jobMasters: Array.isArray(supaJobMasters) || prev.jobMasters,
            inventory: Array.isArray(supaInv) || prev.inventory,
            cylinders: Array.isArray(supaCyls) || prev.cylinders,
            schedules: Array.isArray(supaSchedules) || prev.schedules,
            machineAssignments: Boolean(pressBoard) || prev.machineAssignments,
            grns: Array.isArray(supaGRNs) || prev.grns,
            purchaseOrders: Array.isArray(supaPOs) || prev.purchaseOrders,
            productionRecords: Array.isArray(supaProd) || prev.productionRecords,
            storeIssues: Array.isArray(storeRows) || prev.storeIssues,
          }));
          setDeadlineDigestReady(true);
        }
        try {
          const decisions = planAutoCloseUpdates(loadedOrders, {
            challans: loadedChallans,
            shipments: loadedShipments,
            sfgGoods: loadedSfg,
            settings: loadedCloseSettings
          });
          for (const decision of decisions) {
            await saveOrderToSupabase(decision.order);
            if (decision.audit) logAudit('UPDATE', 'Orders', decision.audit, decision.order.id);
          }
          if (decisions.length > 0 && isMounted) {
            const updated = new Map(decisions.map((decision) => [decision.order.id, decision.order]));
            const nextOrders = loadedOrders.map((order) => updated.get(order.id) || order);
            setOrders(nextOrders);
            remember('orders', 'samyak_cache_orders', nextOrders);
          }
        } catch (closeErr) {
          reportBackgroundFailure(closeErr, 'An order was not auto-closed while loading');
        }
        console.log('[Supabase Load] All 3 stages completed successfully!');
      } catch (err) {
        console.error('[Supabase Load Error]', err);
      } finally {
        clearTimeout(failsafeTimer);
        if (isMounted) {
          setIsDataLoading(false);
          setOrdersLoading(false);
          setIsDataFetched(true);
          if (e2eMachinePreview) applyE2eMachinePreview();
          if (e2eMassBalancePreview) applyE2eMassBalancePreview();
        }
      }
    }

    loadSupabaseData();
    return () => {
      isMounted = false;
      cancelQcOverdueEscalationDigest();
    };
  }, [isSupaActive, isAuthReady, isAuthenticated]);


  // ============================================================================
  // UNIFIED REALTIME & CROSS-TAB BROADCAST CHANNEL SYNC
  // Keeps multiple tabs and remote client sessions 100% synchronized in real time
  // ============================================================================
  useEffect(() => {
    if (!isSupaActive || !isAuthReady || !isAuthenticated) return;

    let bc;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        bc = new BroadcastChannel('samyak_erp_unified_sync');
        bc.onmessage = (event) => {
          const { table } = event.data || {};
          if (!table) return;
          console.log(`[Cross-Tab Broadcast] Received sync notice for: ${table}`);
          refreshEntity(table);
        };
      }
    } catch (e) {
      console.warn('[Cross-Tab Sync] BroadcastChannel init notice:', e);
    }

    // Expose global broadcaster helper
    window.__samyakBroadcastSync = (table) => {
      try {
        if (bc) bc.postMessage({ table, timestamp: Date.now() });
      } catch (e) {
        // ignore
      }
    };

    // Debounced refresh handler to prevent burst queries
    const debounceTimers = {};
    const refreshEntity = (table) => {
      if (debounceTimers[table]) clearTimeout(debounceTimers[table]);
      debounceTimers[table] = setTimeout(async () => {
        try {
          if (table === 'orders') {
            const data = await fetchOrders();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data).filter(o => o && o.id && !deletedOrderIdsRef.current.has(o.id));
              setOrders(clean);
              safeLocalStorageSet('samyak_cache_orders', clean);
            }
          } else if (table === 'inventory') {
            const data = await fetchInventory();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data).map(sanitizeInventoryItem);
              setInventory(clean);
              safeLocalStorageSet('samyak_cache_inventory', clean);
            }
          } else if (table === 'cylinders') {
            const data = await fetchCylinders();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setCylinders(clean);
              safeLocalStorageSet('samyak_cache_cylinders', clean);
            }
          } else if (table === 'production_records') {
            const data = await fetchProductionRecords();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setProductionRecords(clean);
              safeLocalStorageSet('samyak_cache_production_records', clean);
            }
          } else if (table === 'grns') {
            const data = await fetchGRNs();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data).map(sanitizeGRN);
              setGrns(clean);
              safeLocalStorageSet('samyak_cache_grns', clean);
            }
          } else if (table === 'job_masters') {
            const data = await fetchJobMasters();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setJobMasters(clean);
              safeLocalStorageSet('samyak_cache_job_masters', clean);
            }
          } else if (table === 'employees' && canReadPayroll(assignedRolesOf(sessionProfile || currentUser))) {
            const data = await fetchEmployeesFromSupabase();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setEmployees(clean);
              safeLocalStorageSet('samyak_cache_employees', clean);
            }
          } else if (table === 'employee_attendance' && canReadPayroll(assignedRolesOf(sessionProfile || currentUser))) {
            const data = await fetchEmployeeAttendanceFromSupabase();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setEmployeeAttendance(clean);
              safeLocalStorageSet('samyak_cache_employee_attendance', clean);
            }
          } else if (table === 'salary_advances' && canReadPayroll(assignedRolesOf(sessionProfile || currentUser))) {
            const data = await fetchSalaryAdvancesFromSupabase();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setSalaryAdvances(clean);
              safeLocalStorageSet('samyak_cache_salary_advances', clean);
            }
          } else if (table === 'delivery_challans') {
            const data = await fetchDeliveryChallansFromSupabase();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setDeliveryChallans(clean);
              safeLocalStorageSet('samyak_cache_delivery_challans', clean);
            }
          } else if (table === 'purchase_orders') {
            const data = await fetchPurchaseOrders();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data).map(sanitizePurchaseOrder).filter(Boolean);
              setPurchaseOrders(clean);
              safeLocalStorageSet('samyak_cache_purchase_orders', clean);
            }
          } else if (table === 'order_confirmations') {
            const data = await fetchOrderConfirmations();
            if (Array.isArray(data)) {
              const clean = recordsAfterDataLoad(data);
              setOcns(clean);
              safeLocalStorageSet('samyak_cache_order_confirmations', clean);
            }
          } else if (table === 'system_settings') {
            const settings = await fetchAllSystemSettings();
            if (settings && typeof settings === 'object') {
              if (settings.material_indents) setIndents(settings.material_indents);
              if (settings.machine_issues) setMachineIssues(settings.machine_issues);
              if (settings.consumables) setConsumables(settings.consumables);
              if (settings.store_issue_transactions) setStoreIssueTransactions(settings.store_issue_transactions);
              if (settings.doc_prefixes) safeLocalStorageSet('samyak_doc_prefixes', settings.doc_prefixes);
              if (settings.doc_terms) safeLocalStorageSet('samyak_doc_terms', settings.doc_terms);
              if (settings.material_cost_settings) {
                safeLocalStorageSet('samyak_material_cost_settings', typeof settings.material_cost_settings === 'string' ? settings.material_cost_settings : JSON.stringify(settings.material_cost_settings));
              }
              if (settings.processing_rates) {
                safeLocalStorageSet('samyak_processing_rates', typeof settings.processing_rates === 'string' ? settings.processing_rates : JSON.stringify(settings.processing_rates));
              }
              if (settings.inventory_ageing_settings) {
                safeLocalStorageSet('samyak_inventory_ageing_settings', typeof settings.inventory_ageing_settings === 'string' ? settings.inventory_ageing_settings : JSON.stringify(settings.inventory_ageing_settings));
              }
              if (settings.storage_bays_master && Array.isArray(settings.storage_bays_master)) {
                safeLocalStorageSet('samyak_storage_bays_master', JSON.stringify(settings.storage_bays_master));
              }
              applyRemoteCompanyProfile(settings.company_profile);
              if (settings[PRINTING_LEAD_DAYS_SETTING] !== undefined) {
                setPrintingLeadDays(normalizePrintingLeadDays(settings[PRINTING_LEAD_DAYS_SETTING]));
              }
              if (settings[EXTRA_PRINT_PERCENT_SETTING] !== undefined) {
                setExtraPrintPercent(normalizeExtraPrintPercent(settings[EXTRA_PRINT_PERCENT_SETTING]));
              }
              if (settings[STOCK_RESERVATION_SETTING] !== undefined) {
                setStockReservationEnabled(normalizeStockReservationEnabled(settings[STOCK_RESERVATION_SETTING]));
              }
              if (settings[WASTAGE_ALLOWANCES_SETTING] !== undefined) {
                setWastageAllowances(normalizeWastageAllowances(settings[WASTAGE_ALLOWANCES_SETTING]));
              }
            }
          }
        } catch (err) {
          console.warn(`[Realtime Refresh Notice] ${table}:`, err?.message || err);
        }
      }, 350);
    };

    // Unified Supabase Realtime channel across core operational tables
    const channel = supabase
      .channel('public:erp_unified_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on orders (${payload?.eventType || 'SYNC'})`);
        refreshEntity('orders');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on inventory (${payload?.eventType || 'SYNC'})`);
        refreshEntity('inventory');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cylinders' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on cylinders (${payload?.eventType || 'SYNC'})`);
        refreshEntity('cylinders');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'production_records' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on production_records (${payload?.eventType || 'SYNC'})`);
        refreshEntity('production_records');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'grns' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on grns (${payload?.eventType || 'SYNC'})`);
        refreshEntity('grns');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'purchase_orders' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on purchase_orders (${payload?.eventType || 'SYNC'})`);
        refreshEntity('purchase_orders');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_confirmations' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on order_confirmations (${payload?.eventType || 'SYNC'})`);
        refreshEntity('order_confirmations');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_masters' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on job_masters (${payload?.eventType || 'SYNC'})`);
        refreshEntity('job_masters');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'employee_attendance' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on employee_attendance (${payload?.eventType || 'SYNC'})`);
        refreshEntity('employee_attendance');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'employees' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on employees (${payload?.eventType || 'SYNC'})`);
        refreshEntity('employees');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'salary_advances' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on salary_advances (${payload?.eventType || 'SYNC'})`);
        refreshEntity('salary_advances');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_challans' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on delivery_challans (${payload?.eventType || 'SYNC'})`);
        refreshEntity('delivery_challans');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'system_settings' }, (payload) => {
        console.log(`⚡ [Realtime] Live update on system_settings (${payload?.eventType || 'SYNC'})`);
        refreshEntity('system_settings');
      })
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') {
          console.log('🟢 [Supabase Realtime] Connected to live replication channel (public:erp_unified_sync)');
        } else if (status === 'CHANNEL_ERROR') {
          console.warn('[Supabase Realtime] Channel subscription error:', err?.message || err);
        } else if (status === 'TIMED_OUT') {
          console.warn('🟡 [Supabase Realtime] Subscription timed out, attempting reconnection...');
        } else if (status === 'CLOSED') {
          console.log('⚪ [Supabase Realtime] Channel closed.');
        }
      });

    return () => {
      if (channel) supabase.removeChannel(channel);
      if (bc) bc.close();
      Object.values(debounceTimers).forEach(t => clearTimeout(t));
    };
  }, [isSupaActive, isAuthReady, isAuthenticated]);

  const handleSaveMachine = async (newMachine) => {
    requireDatabaseConnection('save printing machine');
    const typePrefixMap = {
      Rotogravure: 'PRINT', Flexographic: 'PRINT', Digital: 'PRINT',
      Laminator: 'LAM', Slitter: 'SLT', Pouching: 'PCH',
      Rewinder: 'RWD', Coating: 'CTG', Workshop: 'WRK', Store: 'STR', Lab: 'LAB'
    };
    const prefix = typePrefixMap[newMachine.type] || 'MISC';
    const machineWithId = {
      ...newMachine,
      id: newMachine.id || `MAC-${prefix}-${Date.now().toString(36).toUpperCase().slice(-4)}`
    };
    await savePrintingMachineToSupabase(machineWithId);
    setMachines(prev => [machineWithId, ...prev.filter(m => m.id !== machineWithId.id)]);
  };

  const handleUpdateMachine = async (updatedMachine) => {
    requireDatabaseConnection('update printing machine');
    await savePrintingMachineToSupabase(updatedMachine);
    setMachines(prev => prev.map(m => m.id === updatedMachine.id ? updatedMachine : m));
  };

  const handleDeleteMachine = async (machineId) => {
    requireDatabaseConnection('delete printing machine');
    await deletePrintingMachineFromSupabase(machineId);
    setMachines(prev => prev.filter(m => m.id !== machineId));
  };

  const handleSaveSchedule = async (newSchedule) => {
    requireDatabaseConnection('save production schedule');
    await saveProductionScheduleToSupabase(newSchedule);
    setSchedules(prev => {
      const idx = prev.findIndex(s => s.id === newSchedule.id || s.orderId === newSchedule.orderId);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = newSchedule;
        return updated;
      }
      return [newSchedule, ...prev];
    });
  };

  const handleDeleteSchedule = async (scheduleId) => {
    requireDatabaseConnection('delete production schedule');
    await deleteProductionScheduleFromSupabase(scheduleId);
    setSchedules(prev => prev.filter(s => s.id !== scheduleId));
  };

  const handleReorderQueue = async (newQueueOrder) => {
    try {
      const next = await savePressBoard(supabase, { queueOrder: newQueueOrder });
      setPressQueueOrder(next.queueOrder);
    } catch (e) {
      alert(`The press queue was not saved: ${describeSaveError(e)}`);
      throw e;
    }
  };

  const handleMachineAssignmentsChange = async (newAssignments) => {
    try {
      const next = await savePressBoard(supabase, { machineAssignments: newAssignments });
      setPressMachineAssignments(next.machineAssignments);
    } catch (e) {
      alert(`Machine assignments were not saved: ${describeSaveError(e)}`);
      throw e;
    }
  };

  const handleActiveRunningJobChange = async (newRunningJob) => {
    try {
      const next = await savePressBoard(supabase, { activeRunningJob: newRunningJob });
      setPressActiveRunningJob(next.activeRunningJob);
    } catch (e) {
      alert(`The running job was not saved: ${describeSaveError(e)}`);
      throw e;
    }
  };

  const applyAuthenticatedProfile = (profile) => {
    setSessionProfile(profile);
    let preview = null;
    let search = '';
    try { preview = readStoredActiveUserPreview(sessionStorage); } catch { preview = null; }
    try { search = window.location.search; } catch { search = ''; }
    const resolved = resolveActiveUser({ sessionUser: profile, preview, search });
    if (resolved.clearPreview) {
      try { clearActiveUserOverride(sessionStorage, localStorage); } catch { /* storage can be blocked */ }
    }
    if (resolved.stripQuery) stripActiveUserQueryFromLocation();
    setCurrentUser(resolved.user);
    setIsAuthenticated(true);
    setMustSetPassword(false);
  };

  // Session comes only from Supabase Auth. A saved browser profile is not a login.
  useEffect(() => {
    try { localStorage.removeItem('samyak_erp_current_user'); } catch (e) { }

    if (!isSupaActive) {
      const stub = e2eStubUser();
      let preview = null;
      let search = '';
      try { preview = readStoredActiveUserPreview(sessionStorage); } catch { preview = null; }
      try { search = window.location.search; } catch { search = ''; }
      const resolved = resolveActiveUser({ sessionUser: stub, preview, search });
      if (resolved.clearPreview) {
        try { clearActiveUserOverride(sessionStorage, localStorage); } catch { /* storage can be blocked */ }
      }
      if (resolved.stripQuery) stripActiveUserQueryFromLocation();
      setSessionProfile(stub);
      setCurrentUser(resolved.user);
      setIsAuthenticated(Boolean(stub));
      setIsAuthReady(true);
      return;
    }

    let mounted = true;

    async function adoptSession(event) {
      if (event === 'PASSWORD_RECOVERY' || (typeof window !== 'undefined' && window.location.hash.includes('type=recovery'))) {
        passwordRecoveryRef.current = true;
      }
      if (typeof window !== 'undefined' && isAuthCallbackLocation(window.location)) {
        const callback = await completeAuthRedirect(window.location);
        if (!mounted) return;
        if (callback.status === 'recovery') {
          passwordRecoveryRef.current = true;
          setAuthLinkError('');
          setMustSetPassword(true);
          setIsAuthenticated(false);
          setIsAuthReady(true);
          return;
        }
        if (callback.status === 'error') {
          setAuthLinkError(callback.message || 'This link is invalid or has expired. Request a new one.');
          setMustSetPassword(false);
          passwordRecoveryRef.current = false;
          setIsAuthReady(true);
          return;
        }
      }
      if (passwordRecoveryRef.current) {
        setMustSetPassword(true);
        setIsAuthenticated(false);
        setIsAuthReady(true);
        return;
      }
      const profile = await fetchSessionProfile();
      if (!mounted) return;
      if (!profile || profile.pending || profile.inactive) {
        if (profile) await supabase.auth.signOut().catch(() => { });
        setSessionProfile(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        setIsAuthReady(true);
        return;
      }
      applyAuthenticatedProfile(profile);
      setIsAuthReady(true);
    }

    adoptSession();
    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (!mounted) return;
      if (event === 'SIGNED_OUT') {
        try { sessionStorage.removeItem('samyak_erp_ui_role_preview'); } catch (e) { }
        setSessionProfile(null);
        setCurrentUser(null);
        setIsAuthenticated(false);
        setMustSetPassword(false);
        return;
      }
      if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION') {
        adoptSession(event);
      }
    });

    return () => {
      mounted = false;
      authListener?.subscription?.unsubscribe();
    };
  }, [isSupaActive]);

  const handleLogin = (user) => {
    setIsSigningIn(true);
    applyAuthenticatedProfile(user);
    const saved = consumeReturnTo();
    const restored = saved ? routeFromHref(saved) : null;
    if (restored?.unknown && typeof window !== 'undefined') {
      window.history.replaceState({ unknown: true }, '', saved);
      setRouteInfo(restored);
      return;
    }
    if (restored && isUserTabAllowed(user, restored.tab)) {
      handleTabChange(restored.tab, restored.params || {});
      return;
    }
    if (activeTab && activeTab !== 'login' && isUserTabAllowed(user, activeTab)) {
      handleTabChange(activeTab, urlParams);
      return;
    }
    const targetTab = firstAllowedModule(rolePermissions, assignedRolesOf(user));
    handleTabChange(targetTab);
  };

  const clearHrCache = () => {
    setEmployees([]);
    setEmployeeAttendance([]);
    setSalaryAdvances([]);
    setSalaryPayments([]);
    ['samyak_cache_employees', 'samyak_cache_employee_attendance', 'samyak_cache_salary_advances', 'samyak_cache_salary_payments'].forEach((key) => {
      try { localStorage.removeItem(key); } catch (e) { }
    });
  };

  const handleLogout = () => {
    cancelQcOverdueEscalationDigest();
    try {
      localStorage.removeItem('samyak_erp_current_user');
      sessionStorage.removeItem('samyak_erp_ui_role_preview');
    } catch (e) { }
    setSessionProfile(null);
    setCurrentUser(null);
    setIsAuthenticated(false);
    setMustSetPassword(false);

    setOrders([]);
    setVendors([]);
    setInventory([]);
    setGrns([]);
    setUsers([]);
    setJobDataSheets([]);
    setCylinders([]);
    setProductionRecords([]);
    setInventoryRolls([]);
    setDispatchShipments([]);
    setDeliveryChallans([]);
    setCertificateOfAnalyses([]);
    setMachines([]);
    setSchedules([]);
    setClients([]);
    setJobMasters([]);
    setInks([]);
    setIndents([]);
    setMachineIssues([]);
    setConsumables([]);
    setStoreIssueTransactions([]);
    clearHrCache();
    setSfgGoods([]);
    setBarcodeRegistryRows([]);
    try { localStorage.removeItem('samyak_cache_barcode_registry'); } catch (e) { }

    recoveryHandledRef.current = false;
    passwordRecoveryRef.current = false;
    if (import.meta.env.VITE_E2E_STUB_AUTH === '1') {
      try { sessionStorage.setItem('samyak_e2e_signed_out', '1'); } catch { /* ignore */ }
    }
    if (typeof window !== 'undefined') {
      rememberReturnTo(window.location.pathname + window.location.search + window.location.hash);
      window.history.replaceState({ tab: 'login' }, '', '/login');
    }
    if (isSupaActive) {
      signOutUser().catch(console.warn);
    }
  };

  const isRecDue = isReconciliationDue();
  const delayedOrders = useMemo(() => (orders || []).filter(o => isOrderOverdue(o)), [orders]);
  const delayedOrdersCount = delayedOrders.length;
  const [printingDeadlineBannerHidden, setPrintingDeadlineBannerHidden] = useState(false);
  const printingDeadlineContext = useMemo(() => ({
    leadDays: printingLeadDays,
    productionRecords,
    inventory: deadlineSources.inventory ? inventory : undefined,
    inventoryChecked: deadlineSources.inventory,
    jobMasters: deadlineSources.jobMasters ? jobMasters : undefined,
    jobMastersChecked: deadlineSources.jobMasters,
    cylinders: deadlineSources.cylinders ? cylinders : undefined,
    cylindersChecked: deadlineSources.cylinders,
    purchaseOrders: deadlineSources.purchaseOrders ? purchaseOrders : undefined,
    purchaseOrdersChecked: deadlineSources.purchaseOrders,
    grns: deadlineSources.grns ? grns : undefined,
    grnsChecked: deadlineSources.grns,
    schedules: deadlineSources.schedules ? schedules : undefined,
    schedulesChecked: deadlineSources.schedules,
    machineAssignments: deadlineSources.machineAssignments ? pressMachineAssignments : undefined,
    machineAssignmentsChecked: deadlineSources.machineAssignments,
    storeIssues: deadlineSources.storeIssues ? storeIssueTransactions : undefined,
    storeIssuesChecked: deadlineSources.storeIssues,
    productionRecordsChecked: deadlineSources.productionRecords,
  }), [
    printingLeadDays,
    productionRecords,
    inventory,
    jobMasters,
    cylinders,
    purchaseOrders,
    grns,
    schedules,
    pressMachineAssignments,
    storeIssueTransactions,
    deadlineSources,
  ]);
  const printingDeadlineReminders = useMemo(() => {
    if (!canManageOrderDeadline(currentUser)) return [];
    return printingDeadlineReminderRows(orders, {
      ...printingDeadlineContext,
      getStageInfo: (order) => getOrderStageInfo(order, sfgGoods, productionRecords, {
        challans: deliveryChallans,
        shipments: dispatchShipments,
        settings: orderCloseSettings,
        jobMasters
      }),
    });
  }, [orders, sfgGoods, productionRecords, deliveryChallans, dispatchShipments, orderCloseSettings, currentUser, printingDeadlineContext]);

  useEffect(() => {
    if (!deadlineDigestReady || !isSupaActive || !canManageOrderDeadline(currentUser)) return undefined;
    const plantDay = plantCalendarDate(new Date());
    const signature = `${plantDay}|${printingLeadDays}|${printingDeadlineReminders.map((item) => `${item.order.id}:${item.assessment.stage}`).join(',')}`;
    if (deadlineDigestKeyRef.current === signature) return undefined;
    let cancelled = false;
    publishPrintingDeadlineDigest({
      reminders: printingDeadlineReminders,
      users,
      plantDay,
      sendEmail: false,
    }).then((result) => {
      if (cancelled || !result) return;
      deadlineDigestKeyRef.current = signature;
      const next = result.summary || result.existingSummary;
      if (next) setDeadlineSummary(next);
    }).catch((err) => console.warn('[deadline digest] Skipped:', err?.message || err));
    return () => { cancelled = true; };
  }, [deadlineDigestReady, isSupaActive, currentUser, printingLeadDays, printingDeadlineReminders, users]);
  const pendingQCGRNsCount = (grns || []).filter(g => g.status === 'Pending QC').length;
  const pendingProductionApprovalCount = (productionRecords || []).filter(r => r.status === 'Filled by Plant Manager').length;

  // Calculate average scrap % running throughout the jobs for dashboard
  const scrapMetrics = useMemo(() => calculateScrapMetrics(productionRecords, orders), [productionRecords, orders]);

  const lowStockInks = useMemo(() => {
    return (inks || []).filter(i => (parseFloat(i.stockQtyKg) || 0) < (parseFloat(i.reorderLevelKg) || 0));
  }, [inks]);

  const avgSolidEqInkCost = useMemo(() => {
    if (!inks || inks.length === 0) return 0;
    const valid = inks.filter(i => (parseFloat(i.solidContentPct) || 0) > 0);
    if (valid.length === 0) return 0;
    const sum = valid.reduce((acc, i) => {
      const solidPct = parseFloat(i.solidContentPct) || 40;
      return acc + ((parseFloat(i.pricePerKg) || 0) * (100 / solidPct));
    }, 0);
    return sum / valid.length;
  }, [inks]);

  // Role-based PWA private notifications aggregation & synchronization
  useEffect(() => {
    const onUpdated = () => setNotificationTick((t) => t + 1);
    window.addEventListener('pwa-notifications-updated', onUpdated);
    window.addEventListener('pwa-notification-permission-changed', onUpdated);
    window.addEventListener('pwa-notifications-matrix-updated', onUpdated);
    return () => {
      window.removeEventListener('pwa-notifications-updated', onUpdated);
      window.removeEventListener('pwa-notification-permission-changed', onUpdated);
      window.removeEventListener('pwa-notifications-matrix-updated', onUpdated);
    };
  }, []);

  const pwaNotificationsData = useMemo(() => {
    return aggregateRoleBasedNotifications({
      currentUser,
      orders,
      printingDeadlineReminders,
      lowStockInks,
      inventory,
      grns,
      salaryAdvances,
      indents,
      bugReports: newBugCount > 0 ? [{ id: 'active-open-bugs', title: `${newBugCount} Open Bug Reports`, severity: 'Normal', status: 'Open' }] : []
    });
  }, [
    currentUser,
    orders,
    printingDeadlineReminders,
    lowStockInks,
    inventory,
    grns,
    salaryAdvances,
    indents,
    newBugCount,
    notificationTick
  ]);

  useEffect(() => {
    if (notificationPermission === 'granted' && currentUser && pwaNotificationsData.notifications?.length > 0) {
      syncAndDispatchPwaNativeNotifications(currentUser, pwaNotificationsData.notifications);
    }
  }, [currentUser, notificationPermission, pwaNotificationsData.notifications]);

  const handleNotificationRedirect = (targetUrl, actionType) => {
    setIsNotificationsOpen(false);
    if (!targetUrl) return;
    const parsed = parseLocation({ pathname: targetUrl });
    if (!parsed.unknown && parsed.tab) {
      handleTabChange(parsed.tab, parsed.params);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', targetUrl);
      window.dispatchEvent(new CustomEvent('erp-slug-navigate'));
    }
  };

  useEffect(() => {
    const handlePwaNavigate = (e) => {
      const { url, actionType } = e.detail || {};
      if (url) {
        handleNotificationRedirect(url, actionType);
      }
    };
    window.addEventListener('pwa-notification-navigate', handlePwaNavigate);
    return () => window.removeEventListener('pwa-notification-navigate', handlePwaNavigate);
  }, []);


  // Handlers for Production Records
  const syncRecordedWastage = async (record) => {
    if (!record?.orderId) return;
    const order = (orders || []).find((row) => String(row.id) === String(record.orderId)) || null;
    const recordedAt = new Date().toISOString();
    const plan = planJobWastage({
      record,
      order,
      challans: deliveryChallans,
      shipments: dispatchShipments,
      scrappedBy: currentUser?.name || currentUser?.fullName || record.filledBy || 'Operator',
      date: record.dateFilled || recordedAt.slice(0, 10),
      timestamp: recordedAt
    });
    await saveJobWastagePlan(supabase, plan);
  };

  const refreshFilmStock = async () => {
    try {
      const [items, rolls] = await Promise.all([fetchInventory(), fetchInventoryRolls()]);
      if (Array.isArray(items)) setInventory(items);
      if (Array.isArray(rolls)) setInventoryRolls(rolls);
    } catch (error) {
      console.warn('Could not refresh stock after roll consumption', error);
    }
  };

  const handleSaveProductionRecord = async (newRecord) => {
    requireDatabaseConnection('save production record');
    const saveResult = await saveProductionRecordToSupabase(newRecord);
    const savedRecord = saveResult?.serverChecks
      ? { ...newRecord, serverChecks: saveResult.serverChecks }
      : newRecord;

    setProductionRecords(prev => [savedRecord, ...prev.filter(r => r.orderId !== savedRecord.orderId)]);
    logAudit('CREATE', 'Production Records', `Logged production record ${newRecord.id} for "${newRecord.jobName}" (Usable: ${newRecord.netUsableKg} kg, Wastage: ${newRecord.totalWastageKg} kg)`, newRecord.id);
    await syncRecordedWastage(newRecord);

    // Update Inventory available stock for materials consumed
    if (newRecord.materialsList && newRecord.materialsList.length > 0) {
      setInventory(prevInv => {
        let updatedInv = [...prevInv];
        newRecord.materialsList.forEach(mat => {
          if (mat.barcode || mat.barcodeId) return;
          if (mat.ledgerSource === PRINTING_FILM_SOURCE || mat.ledgerSource === LAMINATION_FILM_SOURCE) return;
          const netQty = parseFloat(mat.netConsumedQtyKg) || Math.max(0, (parseFloat(mat.issueQtyKg) || 0) - (parseFloat(mat.returnQtyKg) || 0));
          if (netQty > 0 && mat?.filmType) {
            const matName = String(mat.filmType || '').toLowerCase();
            updatedInv = updatedInv.map(invItem => {
              if (String(invItem?.filmType || '').toLowerCase() === matName) {
                return {
                  ...invItem,
                  availableQtyKg: Math.max(0, (invItem.availableQtyKg || 0) - netQty)
                };
              }
              return invItem;
            });
          }
        });
        return updatedInv;
      });
    }

    // Update inventoryRolls for scanned barcodes with remaining balance
    if (newRecord.materialsList && newRecord.materialsList.length > 0) {
      setInventoryRolls(prevRolls => {
        let updatedRolls = [...prevRolls];
        newRecord.materialsList.forEach(mat => {
          if (mat.barcode || mat.barcodeId) return;
          if (mat.ledgerSource === PRINTING_FILM_SOURCE || mat.ledgerSource === LAMINATION_FILM_SOURCE) return;
          if (mat.barcode) {
            const returnQty = parseFloat(mat.returnQtyKg) || 0;
            updatedRolls = updatedRolls.map(roll => {
              if (roll.barcodeId === mat.barcode || roll.batchNo === mat.barcode) {
                return {
                  ...roll,
                  netWeightKg: returnQty,
                  status: returnQty > 0 ? 'Partial Roll (In Store)' : 'Fully Consumed'
                };
              }
              return roll;
            });
          }
        });
        return updatedRolls;
      });
    }
    await refreshFilmStock();
    const [balanceRolls, consumptionWarnings] = await Promise.all([
      fetchRecordBalanceRolls(newRecord.id),
      fetchRollConsumptionExceptions({ recordId: newRecord.id })
    ]);
    return { balanceRolls, consumptionWarnings, serverChecks: savedRecord.serverChecks || null };
  };

  const handleApproveProductionRecord = async (recordId, adminName) => {
    requireDatabaseConnection('approve production record');
    const existing = (productionRecords || []).find(r => r.id === recordId);
    if (!existing) return;
    const updated = {
      ...existing,
      status: 'Approved by Admin',
      approvedBy: adminName,
      approvalDate: new Date().toISOString()
    };
    const saveResult = await saveProductionRecordToSupabase(updated);
    const updatedWithFlags = saveResult?.serverChecks
      ? { ...updated, serverChecks: saveResult.serverChecks }
      : updated;
    setProductionRecords(prev => prev.map(r => r.id === recordId ? updatedWithFlags : r));
    logAudit('UPDATE', 'Production Records', `Plant manager approval granted for production record ${recordId} by ${adminName}`, recordId);
  };

  const handleStoreIssueReturn = async ({ item, issueType, qty, jobName, user, notes, barcode, unitPrice, batchNo, vendorName, grnNo }) => {
    requireDatabaseConnection('store issue/return');
    if (!item || !qty || qty <= 0 || !jobName) return;

    const unitStr = item.unit || 'Kg';
    const itemNameStr = item.itemName || `${item.filmType || ''} ${item.micron && item.micron !== '-' ? `${item.micron}µ` : ''}`.trim() || `${item.category || 'Store'} Item`;
    const rateVal = unitPrice !== undefined && unitPrice !== null && !isNaN(parseFloat(unitPrice))
      ? Number(unitPrice)
      : Number(item.unitPrice || item.purchaseRatePerKg || 0);

    // 1. Update Inventory State and Supabase
    let updatedInv = inventory.map(i => {
      if (i.id === item.id) {
        let avail = Number(i.availableQtyKg || 0);
        let alloc = Number(i.allocatedQtyKg || 0);
        if (issueType === 'issue') {
          avail = Math.max(0, avail - qty);
          alloc = alloc + qty;
        } else {
          avail = avail + qty;
          alloc = Math.max(0, alloc - qty);
        }
        return {
          ...i,
          availableQtyKg: avail,
          allocatedQtyKg: alloc
        };
      }
      return i;
    });
    const updatedItem = updatedInv.find(i => i.id === item.id);
    if (updatedItem) {
      await saveInventoryItemToSupabase(updatedItem);
    }
    setInventory(updatedInv);

    // 2. Record Transaction in storeIssueTransactions
    const newTx = {
      id: `ISS-${Date.now()}`,
      itemId: item.id,
      itemCode: item.itemCode || item.id,
      itemName: itemNameStr,
      filmType: item.filmType || item.itemName,
      micron: item.micron || '-',
      widthMm: item.widthMm || '-',
      category: item.category || 'Film Substrates',
      issueType: issueType,
      jobName: jobName,
      qtyKg: qty,
      unit: unitStr,
      unitPrice: rateVal,
      purchaseRatePerKg: rateVal,
      batchNo: batchNo || item.lastBatch || '',
      vendorName: vendorName || item.lastVendor || '',
      grnNo: grnNo || '',
      date: new Date().toISOString(),
      issuedBy: user || currentUser?.name || 'Store Manager',
      notes: notes || (issueType === 'issue'
        ? `Issued ${qty} ${unitStr} from Batch [${batchNo || 'Main Lot'}] to Job: ${jobName}`
        : `Returned ${qty} ${unitStr} from Job: ${jobName} back to Store`),
      barcode: barcode || batchNo || item.lastBatch || `BAR-ISS-${item.id}`
    };

    const newTxList = [newTx, ...storeIssueTransactions];
    await replacePayloadRecords(supabase, 'store_issue_transactions', newTxList);
    setStoreIssueTransactions(newTxList);

    // 3. Update / Earmark the Production Record of this Job
    const namedOrders = (orders || []).filter(o =>
      o.id === jobName || (o.jobName && o.jobName.trim().toLowerCase() === jobName.trim().toLowerCase())
    );
    const targetOrder = namedOrders.length === 1 ? namedOrders[0] : (orders || []).find(o => o.id === jobName);
    if (!targetOrder) {
      alert(`No single order matches "${jobName}". The store movement was saved. A production record was not created.`);
      logAudit('CREATE', 'Store Issue Ledger', `${issueType === 'issue' ? 'Issued' : 'Returned'} ${qty} ${unitStr} of ${itemNameStr} for job "${jobName}" without a production record`, newTx.id);
      return;
    }
    const orderId = targetOrder.id;
    const clientName = targetOrder.clientName || '';

    const existingIdx = (productionRecords || []).findIndex(r => r.orderId === orderId);

    let targetRecord;
    if (existingIdx >= 0) {
      targetRecord = { ...productionRecords[existingIdx] };
    } else {
      targetRecord = {
        id: `REC-${Date.now()}`,
        orderId: orderId,
        jobName: jobName,
        clientName: clientName,
        dateFilled: factoryCalendarDate(),
        materialsList: [],
        qtyFirstPassL1: 0,
        qtySecondPassL2: 0,
        qtyInspection: 0,
        qtySlitting: 0,
        qtyDispatch: 0,
        totalProductionQtyKg: 0,
        totalMaterialCostRs: 0,
        processingCostPerKg: 25,
        totalProcessingCostRs: 0,
        printingPlainSettingWastageKg: 0,
        printingWastageKg: 0,
        laminationPlainSubstrateWastageKg: 0,
        printedWastageKg: 0,
        laminateWastageKg: 0,
        trimWastageKg: 0,
        totalScrapQtyKg: 0,
        overallScrapPctOfOutput: 0,
        overallScrapPctOfDispatch: 0,
        finalProductionCostRs: 0,
        status: "In Progress",
        filledBy: user || currentUser?.name || "Store Issue Auto-Sync",
        approvedBy: "",
        approvalDate: "",
        notes: `Material issued from store on ${new Date().toLocaleDateString()}`
      };
    }

    let currentMaterials = Array.isArray(targetRecord.materialsList) ? [...targetRecord.materialsList] : [];
    const matIdx = currentMaterials.findIndex(m =>
      (m.itemId && m.itemId === item.id) ||
      (m.itemName && m.itemName.toLowerCase().trim() === itemNameStr.toLowerCase().trim()) ||
      (m.filmType && m.filmType.toLowerCase().trim() === (item.filmType || item.itemName || '').toLowerCase().trim())
    );

    const itemRate = rateVal > 0 ? rateVal : (parseFloat(item.unitPrice || item.purchaseRatePerKg) || 0);

    if (matIdx >= 0) {
      const existingMat = currentMaterials[matIdx];
      const currIssued = parseFloat(existingMat.issueQtyKg) || 0;
      const currReturned = parseFloat(existingMat.returnQtyKg) || 0;

      const newIssued = issueType === 'issue' ? currIssued + qty : currIssued;
      const newReturned = issueType === 'return' ? currReturned + qty : currReturned;
      const netConsumed = Math.max(0, newIssued - newReturned);
      const matRate = itemRate > 0 ? itemRate : (parseFloat(existingMat.unitPricePerKg) || 0);

      currentMaterials[matIdx] = {
        ...existingMat,
        itemId: item.id,
        itemCode: item.itemCode || existingMat.itemCode,
        itemName: itemNameStr,
        unit: unitStr,
        issueQtyKg: newIssued,
        returnQtyKg: newReturned,
        netConsumedQtyKg: netConsumed,
        unitPricePerKg: matRate,
        totalMaterialCost: netConsumed * matRate,
        batchNo: batchNo || existingMat.batchNo || item.lastBatch || '',
        vendorName: vendorName || existingMat.vendorName || item.lastVendor || ''
      };
    } else {
      const issuedQty = issueType === 'issue' ? qty : 0;
      const returnedQty = issueType === 'return' ? qty : 0;
      const netConsumed = Math.max(0, issuedQty - returnedQty);

      currentMaterials.push({
        id: `mat-${Date.now()}-${currentMaterials.length + 1}`,
        itemId: item.id,
        itemCode: item.itemCode || item.id,
        itemName: itemNameStr,
        filmType: item.itemName || item.filmType || item.category || 'Material',
        category: item.category || 'Raw Material',
        micron: item.micron || '-',
        widthMm: item.widthMm || '-',
        unit: unitStr,
        barcode: barcode || batchNo || item.lastBatch || `BAR-ISS-${item.id}`,
        issueQtyKg: issuedQty,
        returnQtyKg: returnedQty,
        netConsumedQtyKg: netConsumed,
        unitPricePerKg: itemRate,
        totalMaterialCost: netConsumed * itemRate,
        batchNo: batchNo || item.lastBatch || '',
        vendorName: vendorName || item.lastVendor || '',
        jobMasterFilmType: item.filmType || item.itemName,
        jobMasterMicron: item.micron && item.micron !== '-' ? Number(item.micron) : 0,
        jobMasterWidthMm: item.widthMm && item.widthMm !== '-' ? Number(item.widthMm) : 0
      });
    }

    targetRecord.materialsList = currentMaterials;
    targetRecord.totalMaterialCostRs = currentMaterials.reduce((sum, m) => sum + (parseFloat(m.totalMaterialCost) || 0), 0);
    targetRecord.finalProductionCostRs = (parseFloat(targetRecord.totalProcessingCostRs) || 0) + targetRecord.totalMaterialCostRs;

    await saveProductionRecordToSupabase(targetRecord);
    setProductionRecords(prevRecords => {
      if (existingIdx >= 0) {
        const updatedAll = [...prevRecords];
        updatedAll[existingIdx] = targetRecord;
        return updatedAll;
      } else {
        return [targetRecord, ...prevRecords];
      }
    });

    logAudit('CREATE', 'Store Issue Ledger', `${issueType === 'issue' ? 'Issued' : 'Returned'} ${qty} ${unitStr} of ${itemNameStr} for job "${jobName}"`, newTx.id);
  };

  const handleUpdateConsumables = async (newConsumables) => {
    requireDatabaseConnection('update consumables');
    await replacePayloadRecords(supabase, 'consumables', newConsumables);
    setConsumables(newConsumables);
    logAudit('UPDATE', 'Consumable Store', `Updated consumable store inventory levels`, 'CONSUMABLES');
  };

  const handleCreateMaterialIndent = async (indent) => {
    requireDatabaseConnection('create material indent');
    const saved = await createMaterialIndentInSupabase(indent, { autoNumber: true });
    setIndents(prev => {
      const currentList = Array.isArray(prev) ? prev : [];
      return [saved, ...currentList.filter(i => i && i.id !== saved.id)];
    });
    logAudit('CREATE', 'Material Indents', `Raised material indent ${saved.indentNo || saved.id}`, saved.indentNo || saved.id);
    return saved;
  };

  const handleUpdateIndents = async (newIndents) => {
    requireDatabaseConnection('update material indents');
    await replacePayloadRecords(supabase, 'material_indents', newIndents);
    setIndents(newIndents);
    logAudit('UPDATE', 'Material Indents', `Updated plant material indents / purchase requisitions`, 'INDENTS');
  };

  const handleUpdateMachineIssues = async (newIssues) => {
    requireDatabaseConnection('update machine stock issue');
    await replacePayloadRecords(supabase, 'machine_issues', newIssues);
    setMachineIssues(newIssues);
    logAudit('UPDATE', 'Machine Stock Issue', `Recorded stock item issue to machine`, 'ISSUES');
  };

  // Handlers for state updates (Supabase Authoritative for Orders)
  const handleAddOrder = async (newOrder) => {
    console.log(`[ORDERS][CREATE] Starting orderId=${newOrder?.id}`);
    try {
      await saveOrderToSupabase(newOrder, { mode: 'insert' });
      console.log(`[ORDERS][DB WRITE] INSERT orderId=${newOrder?.id} successful`);
      setOrders(prev => [newOrder, ...prev.filter(o => o.id !== newOrder.id)]);
      await logAudit('CREATE', 'Orders', `Punched job order ${newOrder.id} - "${newOrder.jobName}" for client "${newOrder.clientName}" (${newOrder.orderQtyKg} kg)`, newOrder.id);
    } catch (err) {
      console.error('[ORDERS][CREATE] Failed to create order in database:', err);
      showErrorScreen({
        title: 'Failed to Save Order',
        message: 'The order could not be saved to the database.',
        error: err.message || String(err),
        details: [
          { label: 'Error', value: err.message || String(err) },
          { label: 'Order ID', value: newOrder?.id || 'N/A' }
        ]
      });
      reportBackgroundFailure(err, `Order ${newOrder?.id} was not created`, { toast: false });
      throw err;
    }
  };

  const orderHasCloseInputs = (order) => Boolean(order) && Object.prototype.hasOwnProperty.call(order, 'orderQtyKg');

  const reloadOrdersAfterDispatch = async () => {
    try {
      const fresh = await fetchOrders();
      if (!Array.isArray(fresh)) return;
      if (fresh.some((order) => orderHasCloseInputs(order))) {
        setOrders(fresh.filter((order) => order && order.id && !deletedOrderIdsRef.current.has(order.id)));
        return;
      }
      setOrders((prev) => prev.map((order) => {
        const next = fresh.find((row) => row.id === order.id);
        return next ? { ...order, status: next.status || order.status } : order;
      }));
    } catch (err) {
      reportBackgroundFailure(err, 'Orders were not reloaded after dispatch');
    }
  };

  const priceLinkedChallan = (challan) => {
    const plantGstin = getCompanyProfile().gstin;
    const freight = Number(challan.freightCharges) || 0;
    const subtotal = Number(challan.subtotalAmount) || 0;
    const taxable = subtotal + freight;
    const gst = calculateGSTBreakdown(
      challan.clientGstin,
      challan.clientAddress,
      taxable,
      challan.gstRatePct || 18,
      plantGstin,
      challan.taxType || 'auto'
    );
    return { ...challan, taxableSubtotal: taxable, grandTotalAmount: gst.grandTotal };
  };

  const reconcileOrderAutoClose = async (orderList, challanList, shipmentList, goodsList, settings) => {
    const decisions = planAutoCloseUpdates((orderList || []).filter(orderHasCloseInputs), {
      challans: challanList,
      shipments: shipmentList,
      sfgGoods: goodsList,
      settings: settings || orderCloseSettings
    });
    for (const decision of decisions) {
      await saveOrderToSupabase(decision.order);
      if (decision.audit) {
        await logAudit('UPDATE', 'Orders', decision.audit, decision.order.id);
      }
    }
    if (decisions.length > 0) {
      const updated = new Map(decisions.map((decision) => [decision.order.id, decision.order]));
      setOrders((prev) => prev.map((order) => updated.get(order.id) || order));
    }
    return decisions;
  };

  const handleOrderDeadlineSaved = async (order, auditText) => {
    setOrders((prev) => prev.map((item) => (item.id === order.id ? { ...item, ...order } : item)));
    await logAudit('UPDATE', 'Orders', auditText || `Updated the pre-printing deadline for ${order.id}`, order.id);
  };

  const handleUpdateOrder = async (updatedOrder) => {
    console.log(`[ORDERS][UPDATE] Starting orderId=${updatedOrder?.id}`);
    const previous = orders.find((order) => order.id === updatedOrder?.id);
    const guard = manualCloseGuard(previous, updatedOrder, currentUser);
    if (guard) {
      alert(guard);
      throw new Error(guard);
    }
    try {
      await saveOrderToSupabase(updatedOrder);
      console.log(`[ORDERS][DB WRITE] UPSERT orderId=${updatedOrder?.id} successful`);
      setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
      setSchedules(prev => prev.map(s => {
        if (s.id === `SCHED-${updatedOrder.id}` || s.orderId === updatedOrder.id) {
          if (isClosedScheduleStatus(s.status)) return s;
          const nextSched = nextScheduleCopy(s, updatedOrder);
          const filmChanged = String(s.filmType || '') !== String(nextSched.filmType || '')
            || Number(s.micron) !== Number(nextSched.micron)
            || Number(s.widthMm) !== Number(nextSched.widthMm);
          const textChanged = String(s.jobName || '') !== String(nextSched.jobName || '')
            || String(s.clientName || '') !== String(nextSched.clientName || '')
            || Number(s.orderQtyKg) !== Number(nextSched.orderQtyKg);
          if (!filmChanged && !textChanged) return s;
          const savedSched = filmChanged ? nextSched : {
            ...s,
            orderQtyKg: nextSched.orderQtyKg,
            jobName: nextSched.jobName,
            clientName: nextSched.clientName
          };
          saveProductionScheduleToSupabase(savedSched).catch((error) => {
            reportBackgroundFailure(error, `The schedule for order ${updatedOrder.id} was not saved`);
          });
          return savedSched;
        }
        return s;
      }));
      setPressActiveRunningJob(prev => prev && prev.id === updatedOrder.id ? { ...prev, ...updatedOrder } : prev);
      await logAudit('UPDATE', 'Orders', `Updated order details/status for ${updatedOrder.id} - "${updatedOrder.jobName}" (${updatedOrder.status})`, updatedOrder.id);
    } catch (err) {
      throw alertOrderSaveError(updatedOrder?.id, err);
    }
  };
  const handleUpdateOrderStatus = handleUpdateOrder;

  const handleManualCloseOrder = async (order, reason) => {
    const result = buildManualClose(order, { user: currentUser, reason, now: new Date().toISOString() });
    if (!result.ok) {
      alert(result.error);
      throw new Error(result.error);
    }
    await handleUpdateOrder(result.order);
    await logAudit('UPDATE', 'Orders', result.audit, order.id);
  };

  const handleManualReopenOrder = async (order, reason) => {
    const result = buildManualReopen(order, { user: currentUser, reason, now: new Date().toISOString() });
    if (!result.ok) {
      alert(result.error);
      throw new Error(result.error);
    }
    await handleUpdateOrder(result.order);
    await logAudit('UPDATE', 'Orders', result.audit, order.id);
  };

  const handleSaveOrderCloseSettings = async (next) => {
    const settings = normalizeAutoCloseSettings(next);
    setOrderCloseSettings(settings);
    await saveSystemSetting(ORDER_AUTO_CLOSE_SETTING, settings.enabled);
    await saveSystemSetting(ORDER_CLOSE_TOLERANCE_SETTING, settings.tolerancePct);
    await logAudit('UPDATE', 'Orders', `Order auto-close is ${settings.enabled ? 'on' : 'off'} at ±${settings.tolerancePct}%.`, 'order-auto-close');
  };

  const handleSavePrintingLeadDays = async (days) => {
    const next = normalizePrintingLeadDays(days);
    setPrintingLeadDays(next);
    await saveSystemSetting(PRINTING_LEAD_DAYS_SETTING, next);
    await logAudit('UPDATE', 'Settings', `Printing deadline reminder lead time is ${next} days.`, PRINTING_LEAD_DAYS_SETTING);
    return next;
  };

  const handleSaveExtraPrintPercent = async (value) => {
    const next = normalizeExtraPrintPercent(value);
    setExtraPrintPercent(next);
    await saveSystemSetting(EXTRA_PRINT_PERCENT_SETTING, next);
    await logAudit('UPDATE', 'Settings', `Extra print percent is ${next}.`, EXTRA_PRINT_PERCENT_SETTING);
    return next;
  };

  const handleSaveStockReservation = async (value) => {
    const next = normalizeStockReservationEnabled(value);
    await saveSystemSetting(STOCK_RESERVATION_SETTING, next);
    setStockReservationEnabled(next);
    await logAudit('UPDATE', 'Settings', `Stock reservation for orders is ${next ? 'on' : 'off'}.`, STOCK_RESERVATION_SETTING);
    return next;
  };

  const handleSaveWastageAllowances = async (value) => {
    if (!canEditWastageAllowances(currentUser)) {
      throw new Error('Only an Admin can edit wastage allowances.');
    }
    const next = normalizeWastageAllowances(value);
    await saveSystemSetting(WASTAGE_ALLOWANCES_SETTING, next);
    setWastageAllowances(next);
    await logAudit('UPDATE', 'Settings', 'Updated wastage allowances.', WASTAGE_ALLOWANCES_SETTING);
    return next;
  };

  const handleSaveMetersVarianceTolerance = async (value) => {
    if (!isAdminRole(currentUser)) {
      throw new Error('Only an Admin can edit meters variance tolerance settings.');
    }
    const next = normalizeMetersVarianceTolerance(value);
    await saveSystemSetting(METERS_VARIANCE_TOLERANCE_SETTING_KEY, next);
    setMetersVarianceTolerancePct(next);
    await logAudit('UPDATE', 'Settings', `Meters Run warning tolerance set to ±${next}%.`, METERS_VARIANCE_TOLERANCE_SETTING_KEY);
    return next;
  };

  const handleSaveLaminationAdhesiveSettings = async (value) => {
    if (!isAdminRole(currentUser)) {
      throw new Error('Only an Admin can edit lamination adhesive settings.');
    }
    const next = normalizeLaminationAdhesiveSettings(value);
    await saveSystemSetting(LAMINATION_ADHESIVE_SETTING_KEY, next);
    setLaminationAdhesiveSettings(next);
    await logAudit('UPDATE', 'Settings', `Updated adhesive GSM variance tolerance to ±${next.gsmVarianceTolerancePct}%.`, LAMINATION_ADHESIVE_SETTING_KEY);
    return next;
  };

  // Handlers for Starting and Ending Printing Jobs from Scheduler
  const handleSavePrintProgress = async (job) => {
    if (!job?.id || !isActivePrintRun(job) || isHeldPrintJob(job)) return;
    try {
      const saved = await recordPrintRun(job.id, 'progress', {
        inputRollsList: job.inputRollsList || [],
        machineId: job.machineId || null
      });
      const next = applyPrintRunResult(job, saved);
      setOrders(prev => prev.map((order) => {
        if (order.id !== next.id) return order;
        return {
          ...order,
          inputRollsList: next.inputRollsList,
          machineId: next.machineId || order.machineId,
          printingStatus: next.printingStatus || order.printingStatus,
          jobDetails: {
            ...(order.jobDetails || {}),
            inputRollsList: next.inputRollsList,
            printingStatus: next.printingStatus || order.jobDetails?.printingStatus,
            machineId: next.machineId || order.jobDetails?.machineId
          }
        };
      }));
      setPressActiveRunningJob((prev) => (prev && prev.id === next.id ? { ...prev, inputRollsList: next.inputRollsList } : prev));
      try {
        await handleActiveRunningJobChange(next);
      } catch {
        // The press-board save reports its own failure. The order progress is already stored.
      }
    } catch (err) {
      throw alertOrderSaveError(job.id, err);
    }
  };

  const handleStartPrintingJob = async (order, machineId, startTime) => {
    const startIso = startTime || new Date().toISOString();
    const resolution = resolveJobMaster({ order, jobMasters });
    const spec = printLayerSpec(resolution.jobMaster);
    let updatedOrder;
    try {
      const saved = await recordPrintRun(order.id, 'start', {
        machineId: machineId || order.machineId || null,
        printingStartTime: startIso,
        jobMasterId: resolution.status === 'linked' ? resolution.jobMaster.id : (order.jobMasterId || null),
        inputRollsList: order.inputRollsList || []
      });
      updatedOrder = applyPrintRunResult({
        ...order,
        printingStatus: 'In Production',
        machineId: machineId || order.machineId,
        printingStartTime: startIso,
        printingEndTime: null,
        isPrintingCompleted: false,
        jobMasterId: resolution.status === 'linked' ? resolution.jobMaster.id : (order.jobMasterId || null)
      }, saved);
    } catch (err) {
      if (parseActivePrintRunConflict(err)) throw err;
      throw alertOrderSaveError(order.id, err);
    }
    setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
    await handleActiveRunningJobChange(updatedOrder);
    await handleSaveSchedule({
      id: `SCHED-${order.id}`,
      orderId: order.id,
      jobName: order.jobName || '',
      clientName: order.clientName || order.customerName || '',
      machineId: machineId || order.machineId || 'UNASSIGNED',
      shift: '',
      scheduledDate: factoryCalendarDate(),
      startTime: new Date(startIso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }),
      orderQtyKg: Number(order.quantityKg || order.quantity || order.orderQtyKg || 0),
      widthMm: Number(spec?.printWidthMm || order.widthMm || order.printWidthMm || 0),
      micron: spec?.micron ?? (Number(order.micron) || null),
      filmType: spec?.filmType || order.printFilmType || order.filmType || '',
      status: 'In Production',
      priority: order.priority || 'Normal'
    });

    // Update or create corresponding Production Record
    const existingRec = productionRecords.find(r => r.orderId === order.id || r.id === order.id || (order.jobCode && r.jobCode === order.jobCode));
    const updatedRecord = existingRec ? {
      ...existingRec,
      status: 'In Production',
      printingStatus: 'In Production',
      printingStartTime: startIso,
      printingEndTime: null,
      stages: {
        ...(existingRec.stages || {}),
        printing: {
          ...(existingRec.stages?.printing || {}),
          status: 'In Production',
          startTime: startIso,
          endTime: null
        }
      }
    } : {
      id: `PR-${order.jobCode || order.id || Date.now()}`,
      orderId: order.id,
      jobCode: spec?.jobCode || order.jobCode || order.id,
      jobMasterId: resolution.status === 'linked' ? resolution.jobMaster.id : (order.jobMasterId || null),
      printFilmType: spec?.filmType || null,
      printMicron: spec?.micron ?? null,
      printWidthMm: spec?.printWidthMm ?? null,
      jobName: order.jobName,
      clientName: order.clientName,
      dateFilled: factoryCalendarDate(),
      targetQtyKg: order.quantityKg || order.quantity || order.orderQtyKg || 0,
      status: 'In Production',
      printingStatus: 'In Production',
      printingStartTime: startIso,
      printingEndTime: null,
      stages: {
        printing: { status: 'In Production', startTime: startIso, endTime: null }
      },
      createdAt: startIso
    };
    await handleSaveProductionRecord(updatedRecord);
    logAudit('UPDATE', 'Printing Scheduler', `Started printing job for "${order.jobName}" (${order.id}) on machine ${machineId || 'Rotogravure Press'}`, order.id);
  };

  const rememberPrintHoldStock = (order, saved) => {
    const printed = Array.isArray(saved?.printedRolls) ? saved.printedRolls : [];
    const balances = Array.isArray(saved?.balanceRolls) ? saved.balanceRolls : [];
    if (printed.length) {
      const lotCode = printingSfgLotCode(order.id);
      const addedKg = printed.reduce((sum, roll) => sum + (Number(roll.netWeightKg) || 0), 0);
      setSfgGoods((prev) => {
        const existing = (prev || []).find((item) => item?.sfgBatchCode === lotCode);
        const lot = existing ? {
          ...existing,
          totalNetKg: (Number(existing.totalNetKg) || 0) + addedKg,
          availableKg: (Number(existing.availableKg) || 0) + addedKg,
          totalMeters: finiteNumber(saved.actualMetersPrinted) ?? existing.totalMeters,
          childRolls: [...(existing.childRolls || []), ...printed]
        } : {
          id: lotCode,
          sfgBatchCode: lotCode,
          sfgType: 'Printed Rolls',
          orderId: order.id,
          jobName: order.jobName,
          jobCode: order.jobCode || order.id,
          clientName: order.clientName || order.customerName || '',
          totalNetKg: addedKg,
          availableKg: addedKg,
          consumedKg: 0,
          totalMeters: finiteNumber(saved.actualMetersPrinted) || 0,
          childRolls: printed,
          status: 'In Stock (WIP)'
        };
        return [lot, ...(prev || []).filter((item) => item?.sfgBatchCode !== lotCode)];
      });
      setInventoryRolls((prev) => [
        ...printed.map((roll) => ({
          ...roll,
          id: roll.barcodeId,
          rollType: 'SEMI_FINISHED_GOODS',
          status: 'In Stock (SFG)'
        })),
        ...(prev || []).filter((roll) => !printed.some((printedRoll) => (printedRoll.barcodeId || printedRoll.id) === (roll.barcodeId || roll.id)))
      ]);
    }
    if (balances.length) {
      setInventoryRolls((prev) => [
        ...balances.map((roll) => ({
          ...roll,
          id: roll.barcodeId || roll.id,
          rollType: 'RAW_MATERIAL',
          status: 'In Stock (RM)',
          netWeightKg: roll.netWeightKg,
          availableWeightKg: roll.netWeightKg ?? roll.availableWeightKg
        })),
        ...(prev || []).filter((roll) => !balances.some((balance) => (balance.barcodeId || balance.id) === (roll.barcodeId || roll.id)))
      ]);
    }
  };

  const handleHoldPrintingJob = async (order, holdData) => {
    const saved = await holdPrintRun(order.id, {
      machineId: order.machineId || null,
      holdReason: holdData.reason,
      holdNote: holdData.note || '',
      printedUsable: holdData.usable === true,
      actualMetersPrinted: holdData.meters,
      printedOutputKg: holdData.printedKg,
      inputRollsList: holdData.inputRollsList || [],
      outputRolls: holdData.outputRolls || [],
      jobCode: order.jobCode || '',
      clientName: order.clientName || order.customerName || '',
      operatorName: holdData.operatorName || '',
      shift: holdData.shift || '',
      machineName: holdData.machineName || '',
      filmType: holdData.filmType || order.printFilmType || order.filmType || '',
      micron: holdData.micron ?? order.micron ?? null,
      widthMm: holdData.widthMm ?? order.printWidthMm ?? order.widthMm ?? null,
      storageBay: holdData.storageBay || ''
    });
    const updatedOrder = applyPrintRunResult({
      ...order,
      printingStatus: 'Hold on Printing',
      isPrintingCompleted: false
    }, saved);
    setOrders((prev) => prev.map((item) => (item.id === updatedOrder.id ? updatedOrder : item)));
    await handleActiveRunningJobChange(null);
    rememberPrintHoldStock(order, saved);
    const existingRec = productionRecords.find((record) => record.orderId === order.id || record.id === order.id);
    if (existingRec) {
      await handleSaveProductionRecord({
        ...existingRec,
        printingStatus: 'Hold on Printing',
        printingEndTime: saved.printingEndTime || new Date().toISOString(),
        actualMetersPrinted: finiteNumber(saved.actualMetersPrinted) ?? existingRec.actualMetersPrinted,
        printedOutputKg: finiteNumber(saved.printedOutputKg) ?? existingRec.printedOutputKg,
        stages: {
          ...(existingRec.stages || {}),
          printing: {
            ...(existingRec.stages?.printing || {}),
            status: 'Hold on Printing',
            endTime: saved.printingEndTime || new Date().toISOString()
          }
        }
      });
    }
    logAudit('UPDATE', 'Printing Scheduler', `Held printing job "${order.jobName}" (${order.id}): ${holdData.reason}. Usable: ${holdData.usable ? 'yes' : 'no'}.`, order.id);
    let consumptionWarnings = [];
    try {
      consumptionWarnings = await fetchRollConsumptionExceptions({ orderId: order.id });
    } catch {
      consumptionWarnings = [];
    }
    return { ...saved, consumptionWarnings };
  };

  const handleRestartHeldPrint = async (order, machineId) => {
    const saved = await restartHeldPrintRun(order.id, { machineId });
    const updatedOrder = applyPrintRunResult({
      ...order,
      printingStatus: 'In Production',
      isPrintingCompleted: false,
      printingEndTime: null,
      machineId
    }, saved);
    setOrders((prev) => prev.map((item) => (item.id === updatedOrder.id ? updatedOrder : item)));
    await handleActiveRunningJobChange(updatedOrder);
    const existingRec = productionRecords.find((record) => record.orderId === order.id || record.id === order.id);
    if (existingRec) {
      await handleSaveProductionRecord({
        ...existingRec,
        status: 'In Production',
        printingStatus: 'In Production',
        printingStartTime: saved.printingStartTime,
        printingEndTime: null,
        stages: {
          ...(existingRec.stages || {}),
          printing: {
            ...(existingRec.stages?.printing || {}),
            status: 'In Production',
            startTime: saved.printingStartTime,
            endTime: null
          }
        }
      });
    }
    logAudit('UPDATE', 'Printing Scheduler', `Restarted held printing job "${order.jobName}" (${order.id}) on machine ${machineId}.`, order.id);
    return updatedOrder;
  };

  const handleEndPrintingJob = async (order, endParam1, endParam2, endParam3) => {
    let endData = {};
    let endTime = null;
    let durationMinutes = null;

    if (typeof endParam1 === 'object' && endParam1 !== null) {
      endData = endParam1;
      endTime = endData.endTime;
      durationMinutes = endData.durationMinutes;
    } else {
      endTime = endParam1;
      durationMinutes = endParam2;
      endData = endParam3 || {};
    }

    const endIso = endTime || endData.endTime || new Date().toISOString();
    const computedDurationMinutes = durationMinutes || endData.durationMinutes || (order.printingStartTime ? Math.max(1, Math.round((new Date(endIso).getTime() - new Date(order.printingStartTime).getTime()) / 60000)) : null);
    const durationFormatted = computedDurationMinutes ? (computedDurationMinutes >= 60 ? `${Math.floor(computedDurationMinutes / 60)}h ${computedDurationMinutes % 60}m` : `${computedDurationMinutes}m`) : 'Completed';

    const actualMetersPrinted = parseFloat(endData.actualMetersPrinted) || parseFloat(order.targetMeters) || 0;
    const inkGsmInSpeed = Number.isFinite(parseFloat(endData.inkGsmInSpeed)) ? parseFloat(endData.inkGsmInSpeed) : null;
    const printedOutputKg = parseFloat(endData.printedOutputKg) || parseFloat(order.printLayerNetKg || order.quantityKg || order.quantity || order.orderQtyKg || 0);

    let balanceRolls = [];
    let printedRolls = [];
    let consumedRolls = [];
    let serverSavedOutput = false;
    let updatedOrder;
    const plannedRolls = Array.isArray(endData.rollsBreakdown) ? endData.rollsBreakdown : [];
    try {
      const saved = await recordPrintRun(order.id, 'end', {
        machineId: order.machineId || null,
        printingStartTime: order.printingStartTime || null,
        printingEndTime: endIso,
        printingDurationMinutes: computedDurationMinutes,
        printingDurationFormatted: durationFormatted,
        actualMetersPrinted,
        inkGsmInSpeed,
        printedOutputKg,
        printingNotes: endData.notes || '',
        inputRollsList: endData.inputRollsList || order.inputRollsList || [],
        outputRolls: plannedRolls,
        nextProcess: order.nextProcess || null,
        jobCode: endData.jobCode || order.jobCode || '',
        clientName: order.clientName || order.customerName || '',
        operatorName: endData.operatorName || '',
        shift: endData.shift || '',
        machineName: endData.machineName || '',
        filmType: endData.printFilmType || order.printFilmType || order.filmType || plannedRolls[0]?.filmType || '',
        micron: endData.printMicron ?? order.micron ?? plannedRolls[0]?.micron ?? null,
        widthMm: endData.printWidthMm ?? order.printWidthMm ?? order.widthMm ?? plannedRolls[0]?.widthMm ?? null,
        orderQtyKg: Number(order.quantityKg || order.quantity || order.orderQtyKg || 0),
        printingPlainSettingWastageKg: parseOptionalKg(endData.printingPlainSettingWastageKg) || 0,
        printingWastageKg: parseOptionalKg(endData.printingWastageKg) || 0,
        printingWasteMeters: finiteNumber(endData.printingWasteMeters),
        excessFilmWastageKg: Number(endData.excessFilmWastageKg) || 0,
        storageBay: plannedRolls[0]?.storageBay || plannedRolls[0]?.locationBay || ''
      });
      serverSavedOutput = Object.prototype.hasOwnProperty.call(saved || {}, 'printedRolls');
      printedRolls = Array.isArray(saved?.printedRolls) ? saved.printedRolls : [];
      balanceRolls = Array.isArray(saved?.balanceRolls) ? saved.balanceRolls : [];
      consumedRolls = Array.isArray(saved?.consumedRolls) ? saved.consumedRolls : [];
      if (printedRolls.length) endData.rollsBreakdown = printedRolls;
      updatedOrder = applyPrintRunResult({
        ...order,
        printingStatus: 'Completed',
        isPrintingCompleted: true,
        printingEndTime: endIso,
        printingDurationMinutes: computedDurationMinutes,
        printingDurationFormatted: durationFormatted,
        actualMetersPrinted,
        inkGsmInSpeed,
        printedOutputKg,
        printingNotes: endData.notes || '',
        inputRollsList: endData.inputRollsList || order.inputRollsList || [],
        outputRolls: endData.rollsBreakdown || order.outputRolls || [],
        rollsBreakdown: endData.rollsBreakdown || order.rollsBreakdown || [],
        nextProcess: order.nextProcess || null
      }, saved);
    } catch (err) {
      throw alertOrderSaveError(order.id, err);
    }
    setOrders(prev => prev.map(o => o.id === updatedOrder.id ? updatedOrder : o));
    await handleActiveRunningJobChange(null);

    // Update corresponding Production Record (or create if missing)
    const cleanTargetOrderId = String(order.id || '').replace(/^PR-/, '').replace(/^REC-/, '').trim().toLowerCase();
    const byOrder = productionRecords.filter(r => {
      const cleanRId = String(r.id || '').replace(/^PR-/, '').replace(/^REC-/, '').trim().toLowerCase();
      const cleanROrderId = String(r.orderId || '').replace(/^PR-/, '').replace(/^REC-/, '').trim().toLowerCase();
      return cleanROrderId === cleanTargetOrderId ||
        cleanRId === cleanTargetOrderId ||
        r.orderId === order.id ||
        r.id === order.id ||
        (order.jobCode && r.jobCode && r.jobCode === order.jobCode);
    });
    const sameName = productionRecords.filter(r => order.jobName && r.jobName && r.jobName.trim().toLowerCase() === order.jobName.trim().toLowerCase());
    const existingRec = byOrder[0] || (sameName.length === 1 ? sameName[0] : null);
    const baseRecord = existingRec || {
      id: `REC-${order.id}`,
      orderId: order.id,
      jobCode: endData.jobCode || order.jobCode,
      jobName: order.jobName,
      clientName: order.clientName || order.customerName || '',
      dateFilled: endData.dateFilled || factoryCalendarDate(),
      status: 'Filled by Plant Manager',
      filledBy: loggedInActorLabel(currentUser),
      materialsList: []
    };

    const updatedRecord = {
      ...baseRecord,
      status: 'Filled by Plant Manager',
      printingStatus: 'Completed',
      printingEndTime: endIso,
      printingDurationMinutes: computedDurationMinutes,
      printingDurationFormatted: durationFormatted,
      qtyFirstPassL1: (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) > 0 ? (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) : finiteNumber(baseRecord.qtyFirstPassL1),
      totalProductionQtyKg: (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) > 0 ? (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) : (baseRecord.totalProductionQtyKg || 0),
      grossProductionKg: (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) > 0 ? (finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg) : (baseRecord.grossProductionKg || 0),
      actualMetersPrinted: finiteNumber(updatedOrder.actualMetersPrinted) ?? finiteNumber(endData.actualMetersPrinted) ?? finiteNumber(order.targetMeters) ?? finiteNumber(baseRecord.actualMetersPrinted),
      inkGsmInSpeed,
      printedOutputKg: finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg,
      inputRollsList: updatedOrder.inputRollsList || endData.inputRollsList || baseRecord.inputRollsList || [],
      rollsBreakdown: endData.rollsBreakdown || baseRecord.rollsBreakdown || [],
      outputRolls: endData.rollsBreakdown || baseRecord.outputRolls || [],
      materialsList: baseRecord.materialsList || [],
      totalInputConsumedKg: endData.totalInputConsumedKg || 0,
      inputRollWidthMm: endData.inputRollWidthMm || null,
      isBiggerSize: endData.isBiggerSize || false,
      excessFilmWastageKg: endData.excessFilmWastageKg || 0,
      excessFilmWastagePct: endData.excessFilmWastagePct || 0,
      inkWeightGainKg: endData.inkWeightGainKg ?? null,
      actualCalculatedInkGsm: endData.actualCalculatedInkGsm ?? null,
      printingPlainSettingWastageKg: parseOptionalKg(endData.printingPlainSettingWastageKg) || 0,
      printingWastageKg: parseOptionalKg(endData.printingWastageKg) || 0,
      printingWasteMeters: finiteNumber(endData.printingWasteMeters) ?? finiteNumber(baseRecord.printingWasteMeters),
      notes: endData.notes || baseRecord.notes || '',
      dateFilled: endData.dateFilled || factoryCalendarDate(),
      machineName: endData.machineName || baseRecord.machineName || '',
      operatorName: endData.operatorName || baseRecord.operatorName || '',
      shift: endData.shift || baseRecord.shift || '',
      jobMasterId: endData.jobMasterId || baseRecord.jobMasterId || null,
      jobCode: endData.jobCode || baseRecord.jobCode || order.jobCode || '',
      printFilmType: endData.printFilmType ?? baseRecord.printFilmType ?? null,
      printMicron: endData.printMicron ?? baseRecord.printMicron ?? null,
      printWidthMm: endData.printWidthMm ?? baseRecord.printWidthMm ?? null,
      guardrailWarningReason: endData.guardrailWarningReason || '',
      guardrailWarnings: endData.guardrailWarnings || [],
      filmTypeOverrideReason: endData.filmTypeOverrideReason || '',
      filmTypeOverrideBy: endData.filmTypeOverrideBy || '',
      filmTypeOverrideRole: endData.filmTypeOverrideRole || '',
      deriveNetFromStages: true,
      stages: {
        ...(baseRecord.stages || {}),
        printing: {
          ...(baseRecord.stages?.printing || {}),
          status: 'Completed',
          endTime: endIso,
          durationMinutes: computedDurationMinutes,
          durationFormatted: durationFormatted,
          actualMetersPrinted,
          inkGsmInSpeed,
          printedOutputKg,
          actualCalculatedInkGsm: endData.actualCalculatedInkGsm || 0,
          printingPlainSettingWastageKg: parseOptionalKg(endData.printingPlainSettingWastageKg) || 0,
          printingWastageKg: parseOptionalKg(endData.printingWastageKg) || 0,
          printingWasteMeters: finiteNumber(endData.printingWasteMeters) ?? finiteNumber(baseRecord.printingWasteMeters),
          outputRolls: endData.rollsBreakdown || baseRecord.outputRolls || [],
          sfgBarcodes: [printingSfgLotCode(order.id)]
        }
      }
    };
    const filmPlan = planPrintingFilmIssue({
      orderId: order.id,
      jobName: order.jobName,
      inputRolls: endData.inputRollsList || updatedRecord.inputRollsList || [],
      existingMaterials: updatedRecord.materialsList,
      inventoryItems: inventory
    });
    updatedRecord.materialsList = filmPlan.materialsList;
    updatedRecord.createdBalanceRolls = balanceRolls;
    let followUpError = null;
    try {
      await handleSaveProductionRecord(updatedRecord);
    } catch (error) {
      followUpError = error;
    }
    try {
      await handleSaveSchedule({
        id: `SCHED-${order.id}`,
        orderId: order.id,
        jobName: order.jobName || '',
        clientName: order.clientName || order.customerName || '',
        machineId: order.machineId || 'UNASSIGNED',
        shift: endData.shift || '',
        scheduledDate: factoryCalendarDate(),
        endTime: new Date(endIso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }),
        orderQtyKg: Number(order.quantityKg || order.quantity || order.orderQtyKg || 0),
        widthMm: Number(order.widthMm || order.printWidthMm || 0),
        micron: Number(order.micron) || null,
        filmType: endData.printFilmType || order.printFilmType || order.filmType || '',
        status: 'Completed',
        priority: order.priority || 'Normal',
        totalDurationMins: computedDurationMinutes || 0
      });
    } catch (error) {
      followUpError = followUpError || error;
    }

    const filmFollowUps = [];
    const outputRolls = printedRolls.length
      ? printedRolls
      : (Array.isArray(endData.rollsBreakdown) ? endData.rollsBreakdown : []);
    if (outputRolls.length > 0) {
      const existingLot = (sfgGoods || []).find(item => item?.sfgBatchCode === printingSfgLotCode(order.id));
      const lot = planPrintingSfgLot({
        orderId: order.id,
        jobName: order.jobName,
        jobCode: order.jobCode || order.id,
        jobMasterId: order.jobMasterId || order.jobDetails?.jobMasterId || '',
        clientName: order.clientName || order.customerName || '',
        filmType: endData.printFilmType || order.printFilmType || order.filmType || outputRolls[0]?.filmType || '',
        micron: order.micron || outputRolls[0]?.micron,
        widthMm: endData.printWidthMm || order.printWidthMm || order.widthMm || outputRolls[0]?.widthMm,
        outputRolls,
        inputRolls: endData.inputRollsList || [],
        meters: actualMetersPrinted,
        existingLot
      });
      lot.runBalanceRolls = balanceRolls;
      lot.runConsumedRolls = consumedRolls;
      lot.storageBay = outputRolls[0]?.storageBay || outputRolls[0]?.locationBay || 'SFG Store (Pre-Lamination)';
      lot.location = lot.storageBay;
      lot.productionDate = new Date().toISOString().split('T')[0];
      if (!serverSavedOutput) {
        try {
          for (const roll of plannedRolls) {
            await writeWithRetry(() => saveInventoryRollToSupabase(roll));
          }
          await writeWithRetry(() => saveSFGGoodToSupabase(lot));
          printedRolls = plannedRolls;
        } catch (sfgErr) {
          filmFollowUps.push({ label: `printed lot ${lot.sfgBatchCode}`, error: sfgErr });
        }
      }
      if (serverSavedOutput || filmFollowUps.length === 0) {
        setSfgGoods(prev => [lot, ...prev.filter(item => item.sfgBatchCode !== lot.sfgBatchCode)]);
        if (printedRolls.length) {
          setInventoryRolls(prev => [
            ...printedRolls.map((roll) => ({ ...roll, id: roll.barcodeId, rollType: 'SEMI_FINISHED_GOODS', status: 'In Stock (SFG)' })),
            ...prev.filter((roll) => !printedRolls.some((printed) => (printed.barcodeId || printed.id) === (roll.barcodeId || roll.id)))
          ]);
        }
      }
    }
    if (!serverSavedOutput) {
      try {
        await refreshFilmStock();
      } catch (error) {
        followUpError = followUpError || error;
      }
    }
    if (filmFollowUps.length > 0) {
      followUpError = followUpError || new PartialSaveError(unsavedItemsMessage({
        completed: `Printing job "${order.jobName}" (${order.id}) was marked complete. Retry End Job to finish the printed SFG lot. Saving the same rolls again is safe.`,
        failed: filmFollowUps
      }));
    }

    logAudit('UPDATE', 'Printing Scheduler', `Ended printing job for "${order.jobName}" (${order.id}). Meters: ${finiteNumber(updatedOrder.actualMetersPrinted) ?? actualMetersPrinted}m, Ink GSM: ${inkGsmInSpeed}, Output: ${finiteNumber(updatedOrder.printedOutputKg) ?? printedOutputKg}kg, Duration: ${durationFormatted}`, order.id);
    let consumptionWarnings = [];
    try {
      consumptionWarnings = await fetchRollConsumptionExceptions({ orderId: order.id });
    } catch {
      consumptionWarnings = [];
    }
    return {
      balanceRolls,
      printedRolls,
      consumedRolls,
      consumptionWarnings,
      followUpError,
      outputRecorded: serverSavedOutput || (printedRolls.length > 0 && filmFollowUps.length === 0)
    };
  };

  const handleDeleteOrder = async (orderId) => {
    if (!orderId) return;
    try {
      setDeletingOrderId(orderId);
      deletedOrderIdsRef.current.add(orderId);
      console.log(`[ORDERS][DELETE] Starting delete orderId=${orderId}`);

      const res = await deleteOrderFromSupabase(orderId);
      if (res && res.success) {
        console.log(`[ORDERS][DELETE] Supabase deletion successful orderId=${orderId}`);
        // Only after Supabase confirms deletion:
        setOrders(prev => prev.filter(o => o.id !== orderId));
        await logAudit('DELETE', 'Orders', `Deleted job order record ${orderId}`, orderId);
        return { success: true };
      }
      deletedOrderIdsRef.current.delete(orderId);
      return { success: false };
    } catch (err) {
      console.error('[ORDERS][DELETE] Delete failed:', err);
      deletedOrderIdsRef.current.delete(orderId);
      alert(`Failed to delete order ${orderId} from Supabase database: ${err.message || err}`);
      return { success: false };
    } finally {
      setDeletingOrderId(null);
    }
  };

  const handleAddVendor = async (newVendor) => {
    requireDatabaseConnection('save vendor');
    await saveVendorToSupabase(newVendor);
    setVendors(prev => [...prev.filter(v => v.id !== newVendor.id), newVendor]);
    logAudit('CREATE', 'Vendors', `Saved vendor record "${newVendor.name || newVendor.companyName}" (${newVendor.id})`, newVendor.id);
  };

  const handleDeleteVendor = async (vendorId) => {
    requireDatabaseConnection('delete vendor');
    await deleteVendorFromSupabase(vendorId);
    setVendors(prev => prev.filter(v => v.id !== vendorId));
    logAudit('DELETE', 'Vendors', `Deleted vendor directory entry ${vendorId}`, vendorId);
  };

  const handleAddGRN = async (newGRN) => {
    requireDatabaseConnection('create GRN');
    const saved = await saveGRNToSupabase(newGRN);
    const stored = { ...newGRN, ...(saved || {}), lineItems: saved?.lineItems || newGRN.lineItems };
    setGrns(prev => [stored, ...prev.filter(g => g.grnNo !== stored.grnNo && String(g.id) !== String(stored.id))]);
    const lineCount = Array.isArray(stored.lineItems) ? stored.lineItems.length : 1;
    const auditText = lineCount > 1
      ? `Issued GRN ${stored.grnNo} for ${lineCount} items ("${stored.itemName}", ${stored.receivedQtyKg || stored.netWeightKg} kg) from ${stored.vendorName}`
      : `Issued GRN ${stored.grnNo} for "${stored.itemName}" (${stored.receivedQtyKg || stored.netWeightKg} kg) from ${stored.vendorName}`;
    logAudit('CREATE', 'GRN Inward', auditText, stored.grnNo);
    return stored;
  };

  const handleUpdateGRN = async (updatedGRN) => {
    requireDatabaseConnection('update GRN');
    const saved = await saveGRNToSupabase(updatedGRN);
    setGrns(prev => prev.map(g => g.grnNo === updatedGRN.grnNo || String(g.id) === String(updatedGRN.id) ? updatedGRN : g));
    if (saved?.stockPosted && Array.isArray(saved.posts) && saved.posts.length > 0) {
      const postedById = new Map();
      saved.posts.forEach((post) => {
        if (post?.itemId) postedById.set(String(post.itemId), post);
      });
      setInventory((prev) => prev.map((item) => {
        const post = postedById.get(String(item.id));
        if (!post || post.stockQtyKg === undefined || post.stockQtyKg === null) return item;
        const qty = Number(post.stockQtyKg);
        return {
          ...item,
          availableQtyKg: Number.isFinite(qty) ? qty : item.availableQtyKg,
          lastBatch: post.batchNo || item.lastBatch,
          lastVendor: post.vendorName || item.lastVendor
        };
      }));
    }

    // Sync QC status back to pelletInwards if it is a pellet fuel GRN
    if (updatedGRN.category === 'Boiler Pellets / Fuel' || updatedGRN.isPelletFuel || (updatedGRN.grnNo && String(updatedGRN.grnNo).includes('PEL'))) {
      const pelletFailures = [];
      const savedPellets = [];
      for (const pellet of pelletInwards || []) {
        if (pellet.grnNo !== updatedGRN.grnNo && String(pellet.id) !== String(updatedGRN.id)) continue;
        const updatedPellet = { ...pellet, status: updatedGRN.status, qcStatus: updatedGRN.status, qcNotes: updatedGRN.qcNotes };
        try {
          await writeWithRetry(() => savePelletInwardToSupabase(updatedPellet));
          savedPellets.push(updatedPellet);
        } catch (error) {
          pelletFailures.push({ label: `pellet inward ${pellet.grnNo || pellet.id}`, error });
        }
      }
      if (savedPellets.length > 0) {
        const savedIds = new Set(savedPellets.map(p => String(p.id)));
        setPelletInwards(prev => prev.map(p => savedIds.has(String(p.id)) ? savedPellets.find(s => String(s.id) === String(p.id)) : p));
      }
      assertAllSaved(`GRN ${updatedGRN.grnNo} was saved, but the pellet stock status was not.`, pelletFailures);
    }

    logAudit('UPDATE', 'GRN Inward', `Updated GRN ${updatedGRN.grnNo} status to "${updatedGRN.status}"`, updatedGRN.grnNo);
    return saved;
  };

  const handleInwardQcDeleted = (result) => {
    if (!result) return;
    setGrns((prev) => prev.map((grn) => {
      const same = String(grn.id) === String(result.id) || String(grn.grnNo) === String(result.grnNo);
      if (!same) return grn;
      return {
        ...grn,
        status: 'Deleted',
        qcStatus: 'Deleted',
        deletedBy: result.deletedBy || grn.deletedBy || '',
        deletedAt: result.deletedAt || grn.deletedAt || '',
        deleteReason: result.deleteReason || grn.deleteReason || ''
      };
    }));
    const voided = new Set((result.voidedBarcodes || []).map((code) => String(code)));
    if (voided.size > 0) {
      setInventoryRolls((prev) => prev.map((roll) => {
        const code = String(roll.barcodeId || roll.id || '');
        if (!voided.has(code)) return roll;
        return { ...roll, status: 'Void', qcStatus: 'Void', availableWeightKg: 0 };
      }));
    }
  };

  const handleUpdateInventory = async (newInventory) => {
    requireDatabaseConnection('update inventory');
    if (Array.isArray(newInventory)) {
      await saveInventoryBatchToSupabase(newInventory);
    }
    setInventory(newInventory);
  };

  const handleSaveInventoryItem = async (item) => {
    if (!item) return;
    requireDatabaseConnection('save inventory item');
    const cleanItem = sanitizeInventoryItem(item);
    await saveInventoryItemToSupabase(cleanItem);
    setInventory(prev => {
      const exists = prev.some(i => String(i.id) === String(cleanItem.id));
      return exists
        ? prev.map(i => String(i.id) === String(cleanItem.id) ? { ...i, ...cleanItem } : i)
        : [cleanItem, ...prev];
    });
    logAudit('UPDATE', 'Inventory', `Saved stock item ${cleanItem.itemCode || cleanItem.id} - "${cleanItem.itemName}" (${cleanItem.availableQtyKg} ${cleanItem.unit || 'Kg'})`, cleanItem.id);
  };

  const applyInventoryDisposition = (result, { removeDeleted = false } = {}) => {
    const items = result?.items || [];
    const byId = new Map();
    items.forEach((item) => {
      if (item?.itemId) byId.set(String(item.itemId), item);
      if (item?.itemCode) byId.set(String(item.itemCode), item);
    });
    setInventory((prev) => prev.flatMap((row) => {
      const match = byId.get(String(row.id)) || byId.get(String(row.itemCode || ''));
      if (!match) return [row];
      if (removeDeleted && match.action === 'deleted') return [];
      return [{
        ...row,
        isActive: match.isActive !== false,
        is_active: match.isActive !== false,
        availableQtyKg: match.stockQtyKg !== undefined && match.stockQtyKg !== null ? Number(match.stockQtyKg) : row.availableQtyKg,
        archivedAt: match.action === 'reactivated' ? null : (match.archivedAt || row.archivedAt || null),
        archivedBy: match.action === 'reactivated' ? null : (match.archivedBy || row.archivedBy || null),
        archiveReason: match.action === 'reactivated' ? null : (match.archiveReason || row.archiveReason || null)
      }];
    }));
    const written = new Set((result?.barcodesMarked || []).map((row) => String(row.barcode || '').toLowerCase()).filter(Boolean));
    if (written.size) {
      setInventoryRolls((prev) => prev.map((roll) => (
        written.has(String(roll.barcodeId || roll.id || '').toLowerCase())
          ? { ...roll, status: 'Written Off', availableWeightKg: 0, qcStatus: 'Void' }
          : roll
      )));
    }
    return result;
  };

  const handleDeleteInventoryItem = async (itemId, reason) => {
    const ids = [...new Set((Array.isArray(itemId) ? itemId : [itemId]).map((id) => String(id || '').trim()).filter(Boolean))];
    if (!ids.length) return null;
    requireDatabaseConnection('delete inventory item');
    const result = await deleteInventoryItemFromSupabase(ids, reason);
    return applyInventoryDisposition(result, { removeDeleted: true });
  };

  const handleArchiveInventoryItems = async (itemIds, reason) => {
    requireDatabaseConnection('archive inventory item');
    const result = await archiveInventoryItemsFromSupabase(itemIds, reason);
    return applyInventoryDisposition(result);
  };

  const handleReactivateInventoryItems = async (itemIds, reason) => {
    requireDatabaseConnection('reactivate inventory item');
    const result = await reactivateInventoryItemsFromSupabase(itemIds, reason);
    return applyInventoryDisposition(result);
  };

  const handleWriteOffInventoryItems = async (itemIds, reason, barcodes, archive) => {
    requireDatabaseConnection('write off inventory stock');
    const result = await writeOffInventoryItemsFromSupabase(itemIds, reason, barcodes, archive);
    return applyInventoryDisposition(result);
  };

  const handleAddUser = async (newUser) => {
    requireDatabaseConnection('create user');
    const authResult = await createDirectoryUser(newUser);
    if (!authResult.success) {
      alert(authResult.message || 'Could not create the user.');
      return;
    }
    const saved = authResult.user || newUser;
    setUsers(prev => [...prev.filter(u => u.email !== saved.email), saved]);
    logAudit('CREATE', 'User Management', `Created user account for ${saved.name} (${saved.email}) - Role: ${saved.role}`, saved.id);
    alert(authResult.message || 'User created.');
  };

  const handleUpdateUser = async (updatedUser) => {
    requireDatabaseConnection('update user');
    const authResult = await updateDirectoryUser(updatedUser);
    if (!authResult.success) {
      alert(authResult.message || 'Could not update the user.');
      return;
    }
    const saved = authResult.user || updatedUser;
    setUsers(prev => prev.map(u => u.id === updatedUser.id ? saved : u));
    logAudit('UPDATE', 'User Management', `Updated user account for ${saved.name} (${saved.email}) - Role: ${saved.role}`, saved.id);
  };

  const handleDeleteUser = async (userId) => {
    requireDatabaseConnection('delete user');
    const authResult = await deleteDirectoryUser(userId);
    if (!authResult.success) {
      alert(authResult.message || 'Could not delete the user.');
      return;
    }
    setUsers(prev => prev.filter(u => u.id !== userId));
    logAudit('DELETE', 'User Management', `Deleted user account ${userId}`, userId);
  };

  const handleAddEmployee = async (newEmp) => {
    requireDatabaseConnection('add employee');
    await saveEmployeeToSupabase(newEmp);
    setEmployees(prev => [newEmp, ...prev.filter(e => e.id !== newEmp.id)]);
    logAudit('CREATE', 'Employee Management', `Onboarded employee ${newEmp.fullName} (${newEmp.empCode || newEmp.id}) in ${newEmp.department}`, newEmp.id);
  };

  const handleUpdateEmployee = async (updatedEmp) => {
    requireDatabaseConnection('update employee');
    await saveEmployeeToSupabase(updatedEmp);
    setEmployees(prev => prev.map(e => e.id === updatedEmp.id ? updatedEmp : e));
    logAudit('UPDATE', 'Employee Management', `Updated employee ${updatedEmp.fullName} (${updatedEmp.empCode || updatedEmp.id})`, updatedEmp.id);
  };

  const handleDeleteEmployee = async (empId) => {
    requireDatabaseConnection('delete employee');
    await deleteEmployeeFromSupabase(empId);
    setEmployees(prev => prev.filter(e => e.id !== empId));
    logAudit('DELETE', 'Employee Management', `Deleted employee record ${empId}`, empId);
  };

  const handleSaveAttendance = async (record) => {
    requireDatabaseConnection('save attendance');
    await saveEmployeeAttendanceToSupabase(record);
    setEmployeeAttendance(prev => {
      const idx = prev.findIndex(a => a.id === record.id || attendanceMatchesEmployeeDate(a, record.employeeId, record.date));
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = record;
        return updated;
      }
      return [record, ...prev];
    });
  };

  const handleSaveSalaryAdvance = async (newAdv) => {
    requireDatabaseConnection('save salary advance');
    await saveSalaryAdvanceToSupabase(newAdv);
    setSalaryAdvances(prev => [newAdv, ...prev.filter(a => a.id !== newAdv.id)]);
    logAudit('CREATE', 'Employee Management', `Requested advance of ₹${newAdv.advanceAmount} for ${newAdv.employeeName}`, newAdv.id);
  };

  const handleUpdateSalaryAdvance = async (updatedAdv) => {
    requireDatabaseConnection('update salary advance');
    await saveSalaryAdvanceToSupabase(updatedAdv);
    setSalaryAdvances(prev => prev.map(a => a.id === updatedAdv.id ? updatedAdv : a));
    logAudit('UPDATE', 'Employee Management', `Updated advance status for ${updatedAdv.employeeName} to ${updatedAdv.status}`, updatedAdv.id);
  };

  const handleSaveSalaryPayment = async (newPayment) => {
    requireDatabaseConnection('save salary payment');
    await saveSalaryPaymentToSupabase(newPayment);
    setSalaryPayments(prev => [newPayment, ...prev.filter(p => p.id !== newPayment.id)]);
    logAudit('PAYMENT', 'Employee Management', `Disbursed ${newPayment.monthKey} salary of ₹${(newPayment.netAmountPaid || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} to ${newPayment.employeeName} (${newPayment.paymentMode}) on ${newPayment.paymentDate} at ${newPayment.paymentTime}`, newPayment.id);
  };

  const handleAddJobDataSheet = async (newSheet) => {
    requireDatabaseConnection('create job datasheet');
    await saveJobDataSheetToSupabase(newSheet);
    setJobDataSheets(prev => [newSheet, ...prev.filter(s => s.id !== newSheet.id)]);
    logAudit('CREATE', 'Job Data Sheets', `Created job datasheet ${newSheet.id} for "${newSheet.jobName}"`, newSheet.id);
  };

  const handleDeleteJobDataSheet = async (sheetId) => {
    requireDatabaseConnection('delete job datasheet');
    await deleteJobDataSheetFromSupabase(sheetId);
    setJobDataSheets(prev => prev.filter(s => s.id !== sheetId));
    logAudit('DELETE', 'Job Data Sheets', `Deleted job datasheet ${sheetId}`, sheetId);
  };

  const syncCylinderToOrderManagement = async (cyl) => {
    if (!cyl) return;
    const isEngraving = (cyl.status || '').toLowerCase().includes('engraving');
    if (!isEngraving) return;

    const targetJob = (cyl.jobName || '').trim().toLowerCase();
    const targetSku = (cyl.sku || '').trim().toLowerCase();

    const existingOrder = (orders || []).find(o =>
      (o.cylinderDetails && o.cylinderDetails.sku && o.cylinderDetails.sku.trim().toLowerCase() === targetSku) ||
      (o.jobName && targetJob && o.jobName.trim().toLowerCase() === targetJob)
    );

    if (!existingOrder) {
      let orderId;
      try {
        orderId = await allocateOrderIdFromServer();
      } catch (err) {
        alert(`An order number was not issued: ${err.message || err}`);
        reportBackgroundFailure(err, 'A cylinder order number was not issued', { toast: false });
        return;
      }
      const numericCost = parseFloat(String(cyl.cylinderCost || '').replace(/[^0-9.]/g, '')) || 35000;

      const cylOrder = {
        id: orderId,
        jobName: cyl.jobName || 'Rotogravure Cylinder Set',
        clientName: cyl.clientGroup || 'Standard Client',
        orderQtyKg: 1,
        quantityKg: 1,
        orderType: 'Rotogravure Cylinder',
        materialFormat: 'Rotogravure Cylinder',
        isCylinderOrder: true,
        sellingPricePerKg: numericCost,
        cylinderDetails: {
          sku: cyl.sku,
          jobName: cyl.jobName,
          description: `Cylinder Set - ${cyl.colorsCount || 8} Colors`,
          quantity: 1,
          rate: numericCost,
          totalAmount: numericCost,
          engraverName: cyl.engravuresName || 'Jindal Engravers, Mathura',
          colorsCount: cyl.colorsCount || 8,
          status: 'Under Engraving'
        },
        engraverName: cyl.engravuresName || 'Jindal Engravers, Mathura',
        orderDate: new Date().toISOString().split('T')[0],
        targetDeliveryDate: new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
        poNumber: cyl.poNumber || `PO-CYL-${cyl.sku}`,
        poIssued: cyl.poIssued || false,
        status: 'Under Engraving',
        materialRequirements: [],
        rawMaterialRequirements: [],
        calculationDetails: null
      };

      try {
        await handleAddOrder(cylOrder);
      } catch {
        // handleAddOrder already shows the error.
      }
    }
  };

  const handleAddCylinder = async (newCyl) => {
    if (!newCyl) return;
    requireDatabaseConnection('add cylinder');
    const saved = await saveCylinderToSupabase(newCyl) || newCyl;
    const targetSku = (saved.sku || '').trim().toLowerCase();
    const targetJobName = (saved.jobName || '').trim().toLowerCase();

    setCylinders(prev => {
      const matchIndex = prev.findIndex(c =>
        (saved.id && c.id === saved.id) ||
        (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku &&
          (!(c.jobName || '').trim() || !targetJobName || (c.jobName || '').trim().toLowerCase() === targetJobName))
      );

      if (matchIndex >= 0) {
        const existing = prev[matchIndex];
        const updated = { ...existing, ...saved, id: existing.id || saved.id };
        const copy = [...prev];
        copy[matchIndex] = updated;
        return copy.filter((c, idx) => {
          if (idx === matchIndex) return true;
          if (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku) {
            const existingName = (c.jobName || '').trim().toLowerCase();
            if (!existingName || !targetJobName || existingName === targetJobName) return false;
          }
          return true;
        });
      }
      return [saved, ...prev];
    });

    logAudit('CREATE', 'Cylinders', `Saved rotogravure cylinder ${saved.sku} for "${saved.jobName}"`, saved.id);
    await syncCylinderToOrderManagement(saved);
    await syncCylinderToJobMaster(saved);
    return saved;
  };

  const syncCylinderToJobMaster = async (cyl) => {
    if (!cyl) return;
    const targetCylId = cyl.id;
    const targetJobMasterId = cyl.jobMasterId || cyl.job_master_id;
    const targetSku = (cyl.sku || '').trim().toLowerCase();
    const targetJobName = (cyl.jobName || '').trim().toLowerCase();

    const jobMastersWithThisName = (jobMasters || []).filter(j =>
      j && targetJobName && (j.jobName || '').trim().toLowerCase() === targetJobName
    );
    const matchedJobMasters = (jobMasters || []).filter(j => {
      if (!j) return false;
      if (targetJobMasterId && (j.id === targetJobMasterId || String(j.id) === String(targetJobMasterId))) return true;
      if (j.cylinderId && (j.cylinderId === targetCylId || String(j.cylinderId) === String(targetCylId) || j.cylinderId === cyl.sku)) return true;
      if (j.cylinderSku && targetSku && j.cylinderSku.trim().toLowerCase() === targetSku) return true;
      if (j.skuCode && targetSku && j.skuCode.trim().toLowerCase() === targetSku) return true;
      if (jobMastersWithThisName.length === 1 && jobMastersWithThisName[0] === j) return true;
      return false;
    });

    if (matchedJobMasters.length === 0) return;

    const failedLinks = [];
    for (const jm of matchedJobMasters) {
      const base = jobMasterBaseForSync(jm.id) || jm;
      const layers = Array.isArray(cyl.layers) && cyl.layers.length > 0 ? cyl.layers : (base.layers || []);
      const derivedStructure = (layers.length > 0)
        ? layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ')
        : (cyl.structure || base.structure || '—');

      const updatedJm = {
        ...base,
        jobName: cyl.jobName || base.jobName,
        clientName: cyl.clientGroup || cyl.clientName || base.clientName,
        skuCode: cyl.sku || base.skuCode,
        cylinderSku: cyl.sku || base.cylinderSku || base.skuCode,
        cylinderId: cyl.id || base.cylinderId,
        structure: derivedStructure,
        layers: layers,
        printWidthMm: cyl.printWidthMm !== undefined && cyl.printWidthMm !== null ? Number(cyl.printWidthMm) : base.printWidthMm,
        faceLengthMm: cyl.faceLengthMm !== undefined && cyl.faceLengthMm !== null ? Number(cyl.faceLengthMm) : base.faceLengthMm,
        repeatLengthMm: cyl.circumferenceMm !== undefined && cyl.circumferenceMm !== null ? Number(cyl.circumferenceMm) : (cyl.repeatLengthMm !== undefined ? Number(cyl.repeatLengthMm) : base.repeatLengthMm),
        pouchOpenWidth: cyl.pouchOpenWidth !== undefined && cyl.pouchOpenWidth !== null ? Number(cyl.pouchOpenWidth) : base.pouchOpenWidth,
        pouchHeight: cyl.pouchHeight !== undefined && cyl.pouchHeight !== null ? Number(cyl.pouchHeight) : base.pouchHeight,
        colorsCount: cyl.colorsCount !== undefined && cyl.colorsCount !== null ? Number(cyl.colorsCount) : base.colorsCount,
        ...syncStationInksFields(cyl, base),
        cylinderCost: withReconciledCosts({ ...base, ...cyl, circumferenceMm: cyl.circumferenceMm ?? base.repeatLengthMm }).cylinderCost || base.cylinderCost,
        engravuresName: cyl.engravuresName || base.engravuresName,
        costBorneBy: cyl.costBorneBy || base.costBorneBy,
        utilisationLimit: cyl.utilisationLimit !== undefined && cyl.utilisationLimit !== null ? Number(cyl.utilisationLimit) : base.utilisationLimit,
        artworkUrl: artworkToApply({ source: cyl, target: base, explicit: isExplicitCylinderJobLink(cyl, base) }),
        jobCardFileUrl: artworkToApply({ source: cyl, target: base, explicit: isExplicitCylinderJobLink(cyl, base) }),
        jobCardFileName: cyl.jobCardFileName || base.jobCardFileName,
        silLogo: cyl.silLogo !== undefined && cyl.silLogo !== null ? cyl.silLogo : base.silLogo,
        arcMark: cyl.arcMark || base.arcMark,
        slittingMark: cyl.slittingMark || base.slittingMark,
        trackerLine: cyl.trackerLine || base.trackerLine,
        specialInstructions: cyl.specialInstructions !== undefined ? cyl.specialInstructions : base.specialInstructions,
        chkEyemark: cyl.chkEyemark ?? base.chkEyemark,
        chkBarcode: cyl.chkBarcode ?? base.chkBarcode,
        chkOrientation: cyl.chkOrientation ?? base.chkOrientation,
        chkClientApproval: cyl.chkClientApproval ?? base.chkClientApproval,
        approvedByHead: cyl.approvedByHead ?? base.approvedByHead,
        approvedHeadName: cyl.approvedHeadName || base.approvedHeadName,
        approvedHeadDate: cyl.approvedHeadDate || base.approvedHeadDate,
        cylinderStatus: cyl.status || base.cylinderStatus || base.status,
        cylinderDetails: { ...(base.cylinderDetails || {}), ...cyl },
        cylinderLocation: cyl.assignedPress || cyl.location || base.cylinderLocation,
        cylinders: Array.isArray(cyl.cylinders) ? cyl.cylinders : base.cylinders
      };

      try {
        await writeWithRetry(() => saveJobMasterToSupabase(updatedJm));
        setJobMasters(prev => prev.map(item => item.id === updatedJm.id ? updatedJm : item));
        await syncStructureForJobMaster(updatedJm);
      } catch (err) {
        if (err?.name === 'PartialSaveError') throw err;
        failedLinks.push({ label: `job master ${updatedJm.id || updatedJm.jobName}`, error: err });
      }
    }
    assertAllSaved('The cylinder was saved, but the linked job master was not updated.', failedLinks);
  };

  const syncJobMasterToCylinder = async (jobMaster) => {
    if (!jobMaster) return;
    const matchedCylinders = cylindersLinkedToJobMaster(cylinders, jobMaster);

    if (matchedCylinders.length === 0) return;

    console.log(`[JOB MASTER -> CYLINDER SYNC] Syncing updated Job Master "${jobMaster.jobName}" (${jobMaster.id}) to ${matchedCylinders.length} cylinders...`);

    const failedLinks = [];
    for (const cyl of matchedCylinders) {
      const layers = Array.isArray(jobMaster.layers) && jobMaster.layers.length > 0 ? jobMaster.layers : (cyl.layers || []);
      const derivedStructure = (layers.length > 0)
        ? layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ')
        : (jobMaster.structure || cyl.structure || '—');
      const explicitLink = isExplicitCylinderJobLink(
        { ...cyl, jobMasterId: cyl.jobMasterId || jobMaster.id },
        jobMaster
      );
      const reconciled = withReconciledCosts({
        ...cyl,
        faceLengthMm: jobMaster.faceLengthMm ?? cyl.faceLengthMm,
        circumferenceMm: jobMaster.repeatLengthMm ?? cyl.circumferenceMm,
        colorsCount: jobMaster.colorsCount ?? cyl.colorsCount,
        cylinderCost: jobMaster.cylinderCost || cyl.cylinderCost,
        costPerCylinder: cyl.costPerCylinder,
        rate: cyl.rate ?? cyl.ratePerSqInch
      });
      const syncedArtwork = artworkToApply({ source: jobMaster, target: cyl, explicit: explicitLink });
      const keptSku = skuAfterJobMasterSync(cyl);

      const updatedCyl = {
        ...cyl,
        jobMasterId: explicitLink ? jobMaster.id : (cyl.jobMasterId || cyl.job_master_id || ''),
        job_master_id: explicitLink ? jobMaster.id : (cyl.job_master_id || ''),
        sku: keptSku,
        jobName: jobMaster.jobName || cyl.jobName,
        clientGroup: jobMaster.clientName || cyl.clientGroup || cyl.clientName,
        structure: derivedStructure,
        layers: layers,
        printWidthMm: jobMaster.printWidthMm !== undefined && jobMaster.printWidthMm !== null ? Number(jobMaster.printWidthMm) : cyl.printWidthMm,
        faceLengthMm: jobMaster.faceLengthMm !== undefined && jobMaster.faceLengthMm !== null ? Number(jobMaster.faceLengthMm) : cyl.faceLengthMm,
        circumferenceMm: jobMaster.repeatLengthMm !== undefined && jobMaster.repeatLengthMm !== null ? Number(jobMaster.repeatLengthMm) : cyl.circumferenceMm,
        pouchOpenWidth: jobMaster.pouchOpenWidth !== undefined && jobMaster.pouchOpenWidth !== null ? Number(jobMaster.pouchOpenWidth) : cyl.pouchOpenWidth,
        pouchHeight: jobMaster.pouchHeight !== undefined && jobMaster.pouchHeight !== null ? Number(jobMaster.pouchHeight) : cyl.pouchHeight,
        colorsCount: jobMaster.colorsCount !== undefined && jobMaster.colorsCount !== null ? Number(jobMaster.colorsCount) : cyl.colorsCount,
        ...syncStationInksFields(jobMaster, cyl),
        cylinderCost: reconciled.cylinderCost || cyl.cylinderCost,
        costPerCylinder: reconciled.costPerCylinder || cyl.costPerCylinder,
        engravuresName: jobMaster.engravuresName || cyl.engravuresName,
        costBorneBy: jobMaster.costBorneBy || cyl.costBorneBy,
        utilisationLimit: jobMaster.utilisationLimit !== undefined && jobMaster.utilisationLimit !== null ? Number(jobMaster.utilisationLimit) : cyl.utilisationLimit,
        artworkUrl: syncedArtwork,
        jobCardFileUrl: syncedArtwork,
        silLogo: jobMaster.silLogo !== undefined && jobMaster.silLogo !== null ? jobMaster.silLogo : cyl.silLogo,
        arcMark: jobMaster.arcMark || cyl.arcMark,
        slittingMark: jobMaster.slittingMark || cyl.slittingMark,
        trackerLine: jobMaster.trackerLine || cyl.trackerLine,
        specialInstructions: jobMaster.specialInstructions !== undefined ? jobMaster.specialInstructions : cyl.specialInstructions,
        chkEyemark: jobMaster.chkEyemark ?? cyl.chkEyemark,
        chkBarcode: jobMaster.chkBarcode ?? cyl.chkBarcode,
        chkOrientation: jobMaster.chkOrientation ?? cyl.chkOrientation,
        chkClientApproval: jobMaster.chkClientApproval ?? cyl.chkClientApproval,
        approvedByHead: jobMaster.approvedByHead ?? cyl.approvedByHead,
        approvedHeadName: jobMaster.approvedHeadName || cyl.approvedHeadName,
        approvedHeadDate: jobMaster.approvedHeadDate || cyl.approvedHeadDate
      };

      try {
        await writeWithRetry(() => saveCylinderToSupabase(updatedCyl));
        setCylinders(prev => prev.map(item => item.id === updatedCyl.id ? updatedCyl : item));
      } catch (err) {
        failedLinks.push({ label: `cylinder ${updatedCyl.sku || updatedCyl.id}`, error: err });
      }
    }
    assertAllSaved('The job master was saved, but the linked cylinder was not updated.', failedLinks);
  };

  const handleBatchAddCylinders = async (newCylList) => {
    if (!Array.isArray(newCylList) || newCylList.length === 0) return;
    requireDatabaseConnection('batch add cylinders');
    const savedList = await saveCylinderBatchToSupabase(newCylList) || newCylList;
    setCylinders(prev => {
      const map = new Map();
      (prev || []).forEach(c => {
        const k = cylinderIdentityKey(c);
        if (k) map.set(k, c);
      });
      savedList.forEach(c => {
        const k = cylinderIdentityKey(c);
        if (k) {
          const existing = map.get(k);
          map.set(k, { ...(existing || {}), ...c });
        }
      });
      return Array.from(map.values());
    });

    logAudit('CREATE', 'Cylinders', `Bulk uploaded ${savedList.length} cylinder job(s) via CSV`, 'BULK_CSV');
    for (const c of savedList) {
      await syncCylinderToJobMaster(c);
    }
  };

  const handleUpdateCylinder = async (updatedCyl) => {
    if (!updatedCyl) return;
    requireDatabaseConnection('update cylinder');
    await saveCylinderToSupabase(updatedCyl);
    const targetSku = (updatedCyl.sku || '').trim().toLowerCase();
    const targetJobName = (updatedCyl.jobName || '').trim().toLowerCase();

    setCylinders(prev => {
      const matchIndex = prev.findIndex(c =>
        (updatedCyl.id && c.id === updatedCyl.id) ||
        (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku &&
          (!(c.jobName || '').trim() || !targetJobName || (c.jobName || '').trim().toLowerCase() === targetJobName))
      );

      if (matchIndex >= 0) {
        const existing = prev[matchIndex];
        const merged = { ...existing, ...updatedCyl, id: existing.id || updatedCyl.id };
        const copy = [...prev];
        copy[matchIndex] = merged;
        return copy.filter((c, idx) => {
          if (idx === matchIndex) return true;
          if (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku) {
            const existingName = (c.jobName || '').trim().toLowerCase();
            if (!existingName || !targetJobName || existingName === targetJobName) return false;
          }
          return true;
        });
      }
      return [updatedCyl, ...prev];
    });

    logAudit('UPDATE', 'Cylinders', `Updated rotogravure cylinder ${updatedCyl.sku} for "${updatedCyl.jobName}"`, updatedCyl.id);
    await syncCylinderToOrderManagement(updatedCyl);
    await syncCylinderToJobMaster(updatedCyl);
  };

  const handleDeleteCylinder = async (cylId) => {
    requireDatabaseConnection('delete cylinder');
    await deleteCylinderFromSupabase(cylId);
    setCylinders(prev => prev.filter(c => c.id !== cylId));
    logAudit('DELETE', 'Cylinders', `Deleted rotogravure cylinder ${cylId}`, cylId);
  };

  const handleAddRoll = async (newRoll, options = {}) => {
    requireDatabaseConnection('add inventory roll');
    const rollId = newRoll.barcodeId || newRoll.id;
    const cleanRoll = { ...newRoll, id: rollId, barcodeId: rollId };
    const insertOnly = options?.insertOnly !== false;
    const skipConflictCheck = options?.skipConflictCheck === true;
    await saveInventoryRollToSupabase(cleanRoll, { insertOnly, skipConflictCheck });
    setInventoryRolls(prev => [cleanRoll, ...prev.filter(r => (r.barcodeId || r.id) !== rollId)]);
    logAudit('CREATE', 'Inventory Rolls', `Generated child roll barcode ${rollId} (${newRoll.netWeightKg} kg)`, rollId);
  };

  const handlePatchInventoryRollAvailability = async (barcodeId, { availableWeightKg, status, qcStatus } = {}) => {
    requireDatabaseConnection('update inventory roll');
    const code = String(barcodeId || '').trim();
    if (!code) throw new Error('A roll barcode is required.');
    await setInventoryRollAvailability(code, { availableWeightKg, status, qcStatus });
    setInventoryRolls((prev) => prev.map((roll) => {
      if (String(roll.barcodeId || roll.id || '') !== code) return roll;
      return {
        ...roll,
        availableWeightKg: Number(availableWeightKg) || 0,
        ...(status ? { status } : {}),
        ...(qcStatus ? { qcStatus } : {})
      };
    }));
  };

  const handleUpdateRoll = async (updatedRoll) => {
    requireDatabaseConnection('update inventory roll');
    const rollId = updatedRoll.barcodeId || updatedRoll.id;
    const cleanRoll = { ...updatedRoll, id: rollId, barcodeId: rollId };
    await saveInventoryRollToSupabase(cleanRoll);
    setInventoryRolls(prev => prev.map(r => (r.barcodeId || r.id) === rollId ? cleanRoll : r));
    logAudit('UPDATE', 'Inventory Rolls', `Updated roll barcode ${rollId} status to "${updatedRoll.status || updatedRoll.qcStatus}"`, rollId);
  };

  const handleUpdateInventoryRolls = async (updatedRollsList, options = {}) => {
    if (!Array.isArray(updatedRollsList) || updatedRollsList.length === 0) return;
    requireDatabaseConnection('update inventory rolls');
    const insertOnly = options?.insertOnly === true;
    const skipConflictCheck = options?.skipConflictCheck === true;
    const saved = [];
    const failed = [];
    for (const roll of updatedRollsList) {
      const rollId = roll.barcodeId || roll.id;
      const cleanRoll = { ...roll, id: rollId, barcodeId: rollId };
      try {
        await writeWithRetry(() => saveInventoryRollToSupabase(cleanRoll, { insertOnly, skipConflictCheck }));
        saved.push(cleanRoll);
      } catch (error) {
        failed.push({ label: `inventory roll ${rollId}`, error });
      }
    }
    if (saved.length > 0) {
      setInventoryRolls(prev => mergeRollsIntoList(prev, saved));
    }
    assertAllSaved('Some inventory rolls were saved. The rolls listed below were not, and they are not shown as updated.', failed);
  };

  const handleAddDispatchShipment = async (newShipment, { insertOnly = false } = {}) => {
    requireDatabaseConnection('create dispatch shipment');
    const cleanShipment = shipmentWithoutGainLoss({ ...newShipment });
    const shipmentKey = String(cleanShipment.dispatchId || cleanShipment.id || '');
    const previous = (dispatchShipments || []).find((row) => String(row.dispatchId || row.id || '') === shipmentKey);
    const linkedConsumption = listConsumptions(cleanShipment).length > 0;
    const skipStock = linkedConsumption || previous?.stockApplied === true;
    const shipmentToSave = skipStock ? { ...cleanShipment, stockApplied: true } : cleanShipment;
    await saveDispatchShipmentToSupabase(shipmentToSave, { insertOnly });
    const nextShipments = [
      shipmentToSave,
      ...dispatchShipments.filter((row) => {
        const key = String(row.dispatchId || row.id || '');
        return key !== shipmentKey && row.id !== shipmentToSave.id;
      })
    ];
    setDispatchShipments(nextShipments);
    logAudit(
      previous ? 'UPDATE' : 'CREATE',
      'Dispatch',
      previous
        ? `Updated packing list ${shipmentKey} for "${shipmentToSave.clientName}"`
        : `Created client dispatch shipment ${shipmentToSave.id} for "${shipmentToSave.clientName}"`,
      shipmentToSave.id
    );
    const tareNotes = tareEditSummary(previous, shipmentToSave);
    if (tareNotes.length) {
      logAudit('UPDATE', 'Dispatch', `Edited core/tare on packing list ${shipmentKey}: ${tareNotes.join('; ')}`, shipmentKey);
    }
    let nextChallans = deliveryChallans;
    try {
      const linked = syncChallansForShipment(shipmentToSave, deliveryChallans, {
        rateFor: (jobName) => {
          const matchedJm = (jobMasters || []).find((job) => String(job.jobName || '').split(' ||| ')[0] === jobName);
          const matchedOrder = (orders || []).find((order) => String(order.jobName || '').split(' ||| ')[0] === jobName);
          return Number(matchedJm?.sellingPricePerKg || matchedOrder?.rate || matchedOrder?.sellingPricePerKg || 0);
        }
      });
      if (linked.length) {
        const saved = [];
        for (const challan of linked) {
          const priced = priceLinkedChallan(challan);
          await saveDeliveryChallanToSupabase(priced);
          saved.push(priced);
          logAudit('UPDATE', 'Dispatch', `Updated delivery challan ${priced.challanNo} from packing list ${shipmentKey}. Net lines now total ${priced.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} kg, grand ${priced.grandTotalAmount}.`, priced.id);
        }
        const savedIds = new Set(saved.map((challan) => challan.id));
        nextChallans = [...saved, ...deliveryChallans.filter((challan) => !savedIds.has(challan.id))];
        setDeliveryChallans(nextChallans);
      }
    } catch (err) {
      reportBackgroundFailure(err, `Packing list ${shipmentKey} was saved. Its linked delivery challan was not updated.`);
    }
    try {
      await reconcileOrderAutoClose(orders, nextChallans, nextShipments, sfgGoods, orderCloseSettings);
      await reloadOrdersAfterDispatch();
    } catch (err) {
      reportBackgroundFailure(err, 'An order was not auto-closed');
    }

    // 1. Reduce dispatched FG quantities from sfgGoods (FG Store)
    const shipmentItems = Array.isArray(shipmentToSave.items) ? shipmentToSave.items : [];
    const totalDispatchNetKg = Number(shipmentToSave.totalNetWeightKg) || shipmentItems.reduce((s, it) => s + (Number(it.netWeightKg) || 0), 0);
    const shipJobName = (shipmentToSave.jobName || '').trim().toLowerCase();
    const shipOrderId = shipmentToSave.orderId;

    const failedFollowUps = [];
    if (!skipStock) {
      const sfgPlan = planDispatchSfgDeductions(sfgGoods, shipmentToSave);
      const sfgResult = await commitSequentialUpdates(sfgPlan.updates, (row) => saveSFGGoodToSupabase(row));
      setSfgGoods(applyCommittedByIndex(sfgGoods, sfgResult.committed));
      failedFollowUps.push(...sfgResult.failed);

      // 2. Synchronize to inventoryRolls (Finished Goods inventory)
      const rollPlan = planDispatchRollDeductions(inventoryRolls, shipmentToSave);
      const rollResult = await commitSequentialUpdates(rollPlan.updates, (row) => saveInventoryRollToSupabase(row));
      setInventoryRolls(applyCommittedByIndex(inventoryRolls, rollResult.committed));
      failedFollowUps.push(...rollResult.failed);
    }

    // 3. Synchronize to respective Job Production Record
    const matchedRec = (productionRecords || []).find(r =>
      (shipOrderId && String(r.orderId) === String(shipOrderId)) ||
      (shipJobName && (r.jobName || '').trim().toLowerCase() === shipJobName)
    );

    if (matchedRec) {
      const dispatchQty = nextDispatchQuantity(matchedRec.qtyDispatch, matchedRec.dispatchHistory, shipmentToSave);

      // Update outputRolls status to 'Dispatched' only for a manual packing list.
      // Dispatch Packing consumption already reduced the FG balance.
      const existingOutputRolls = Array.isArray(matchedRec.outputRolls) ? matchedRec.outputRolls : [];
      let remDispatchForRolls = totalDispatchNetKg;
      const updatedOutputRolls = skipStock ? existingOutputRolls : existingOutputRolls.map(or => {
        const isMatch = shipmentItems.some(it =>
          (it.barcodeId && (or.barcodeId === it.barcodeId || or.rollId === it.barcodeId)) ||
          (it.sourceFgBarcode && (or.barcodeId === it.sourceFgBarcode || or.rollId === it.sourceFgBarcode))
        );
        if (isMatch) {
          return {
            ...or,
            status: 'Dispatched',
            dispatchedKg: Number(or.netWeightKg) || 0,
            availableKg: 0
          };
        }
        if (isFinishedGoodsStock(or) && or.status !== 'Dispatched' && remDispatchForRolls > 0) {
          const rNet = Number(or.netWeightKg) || 0;
          if (remDispatchForRolls >= rNet - 0.1) {
            remDispatchForRolls -= rNet;
            return {
              ...or,
              status: 'Dispatched',
              dispatchedKg: rNet,
              availableKg: 0
            };
          }
        }
        return or;
      });

      const updatedRec = {
        ...matchedRec,
        qtyDispatch: dispatchQty.qtyDispatch,
        outputRolls: updatedOutputRolls,
        rollsBreakdown: updatedOutputRolls,
        dispatchHistory: dispatchQty.dispatchHistory
      };

      try {
        await writeWithRetry(() => saveProductionRecordToSupabase(updatedRec));
        setProductionRecords(prev => prev.map(r => r.id === updatedRec.id ? updatedRec : r));
      } catch (e) {
        failedFollowUps.push({ label: `production record ${updatedRec.id || updatedRec.jobName || 'dispatch quantity'}`, error: e });
      }
    }

    if (!skipStock && failedFollowUps.length === 0) {
      const marked = { ...shipmentToSave, stockApplied: true };
      try {
        await writeWithRetry(() => saveDispatchShipmentToSupabase(marked));
        setDispatchShipments((prev) => prev.map((row) => (
          String(row.dispatchId || row.id || '') === shipmentKey ? marked : row
        )));
      } catch (e) {
        failedFollowUps.push({ label: `packing list stock flag ${shipmentKey}`, error: e });
      }
    }

    const packingId = shipmentToSave.dispatchId || shipmentToSave.id;
    assertAllSaved(
      `Packing list ${packingId} was saved. Do not create this packing list again. The shipment is on the dispatch list, but the stock balances below were left unchanged.`,
      failedFollowUps
    );
  };

  const handleDeleteDispatchShipment = async (id) => {
    requireDatabaseConnection('delete dispatch shipment');
    await deleteDispatchShipmentFromSupabase(id);
    const nextShipments = dispatchShipments.filter(s => String(s.dispatchId || s.id) !== String(id));
    setDispatchShipments(nextShipments);
    logAudit('DELETE', 'Dispatch', `Deleted Packing List / Dispatch Shipment ${id}`, id);
    reconcileOrderAutoClose(orders, deliveryChallans, nextShipments, sfgGoods, orderCloseSettings).catch((err) => {
      reportBackgroundFailure(err, 'An order was not auto-closed');
    });
  };

  const handleSaveDeliveryChallan = async (newDc) => {
    requireDatabaseConnection('save delivery challan');
    const existed = (deliveryChallans || []).some((row) => row.id === newDc.id);
    await saveDeliveryChallanToSupabase(newDc);
    const nextChallans = [newDc, ...deliveryChallans.filter(d => d.id !== newDc.id)];
    setDeliveryChallans(nextChallans);
    const cancelled = String(newDc.status || '').toLowerCase() === 'cancelled';
    const verb = cancelled ? 'Cancelled' : (existed ? 'Updated' : 'Issued');
    logAudit(verb === 'Issued' ? 'CREATE' : 'UPDATE', 'Dispatch', `${verb} Delivery Challan ${newDc.challanNo} for "${newDc.clientName}"`, newDc.id);
    try {
      await reconcileOrderAutoClose(orders, nextChallans, dispatchShipments, sfgGoods, orderCloseSettings);
      await reloadOrdersAfterDispatch();
    } catch (err) {
      reportBackgroundFailure(err, 'An order was not auto-closed');
    }
  };

  const handleDeleteDeliveryChallan = async (id) => {
    requireDatabaseConnection('delete delivery challan');
    await deleteDeliveryChallanFromSupabase(id);
    const nextChallans = deliveryChallans.filter(d => d.id !== id);
    setDeliveryChallans(nextChallans);
    logAudit('DELETE', 'Dispatch', `Deleted Delivery Challan ${id}`, id);
    try {
      await reconcileOrderAutoClose(orders, nextChallans, dispatchShipments, sfgGoods, orderCloseSettings);
      await reloadOrdersAfterDispatch();
    } catch (err) {
      reportBackgroundFailure(err, 'An order was not auto-closed');
    }
  };

  const handleSaveCoA = async (newCoa) => {
    requireDatabaseConnection('save CoA');
    await saveCertificateOfAnalysisToSupabase(newCoa);
    setCertificateOfAnalyses(prev => [newCoa, ...prev.filter(c => c.id !== newCoa.id)]);
    logAudit('CREATE', 'Quality', `Generated Quality CoA ${newCoa.coaNo} for "${newCoa.jobName}"`, newCoa.id);
  };

  const handleDeleteCoA = async (id) => {
    requireDatabaseConnection('delete CoA');
    await deleteCertificateOfAnalysisFromSupabase(id);
    setCertificateOfAnalyses(prev => prev.filter(c => c.id !== id));
    logAudit('DELETE', 'Quality', `Deleted Quality CoA ${id}`, id);
  };

  const handleAddClient = async (newClient) => {
    requireDatabaseConnection('add client');
    await saveClientToSupabase(newClient);
    setClients(prev => [...prev.filter(c => c.id !== newClient.id), newClient]);
    logAudit('CREATE', 'Clients', `Saved client directory entry "${newClient.name}" (${newClient.id})`, newClient.id);
  };

  const handleUpdateClient = async (updatedClient) => {
    requireDatabaseConnection('update client');
    await saveClientToSupabase(updatedClient);
    setClients(prev => prev.map(c => c.id === updatedClient.id ? updatedClient : c));
    logAudit('UPDATE', 'Clients', `Updated client directory entry "${updatedClient.name}" (${updatedClient.id})`, updatedClient.id);
  };

  const handleDeleteClient = async (clientId) => {
    requireDatabaseConnection('delete client');
    await deleteClientFromSupabase(clientId);
    setClients(prev => prev.filter(c => c.id !== clientId));
    logAudit('DELETE', 'Clients', `Deleted client directory entry ${clientId}`, clientId);
  };

  const handleAddJobMaster = async (newJobMaster, options = {}) => {
    requireDatabaseConnection('add job master');
    const saved = await saveJobMasterToSupabase(newJobMaster, options);
    const stored = { ...newJobMaster, id: saved?.id || newJobMaster.id };
    setJobMasters(prev => [...prev.filter(j => j.id !== stored.id), stored]);
    logAudit('CREATE', 'Job Masters', `Created job master template "${stored.jobName}" (${stored.id})`, stored.id);
    await syncJobMasterToCylinder(stored);
    return stored;
  };

  const persistStructurePlan = async (plan) => {
    const savedOrders = [];
    const failures = [];
    for (const order of plan.orderWrites || []) {
      try {
        await writeWithRetry(() => saveOrderToSupabase(order));
        savedOrders.push(order);
      } catch (error) {
        failures.push({ label: `order ${order.id}`, error });
      }
    }
    if (savedOrders.length > 0) {
      const updatedMap = new Map(savedOrders.map((order) => [order.id, order]));
      setOrders((prev) => prev.map((order) => updatedMap.get(order.id) || order));
    }

    const savedSchedules = [];
    for (const schedule of plan.scheduleWrites || []) {
      try {
        await writeWithRetry(() => saveProductionScheduleToSupabase(schedule));
        savedSchedules.push(schedule);
      } catch (error) {
        failures.push({ label: `schedule ${schedule.id}`, error });
      }
    }
    if (savedSchedules.length > 0) {
      const scheduleMap = new Map(savedSchedules.map((schedule) => [schedule.id, schedule]));
      setSchedules((prev) => prev.map((schedule) => scheduleMap.get(schedule.id) || schedule));
    }

    const failedOcns = new Set();
    for (const amendment of plan.ocnAmendments || []) {
      if (!savedOrders.some((order) => order.id === amendment.orderId)) continue;
      try {
        await saveOrderConfirmationAmendment(
          amendment.ocn.id || amendment.ocn.ocnNumber,
          amendment.patch,
          amendment.amendedBy,
          { skipOrderSync: true }
        );
      } catch (error) {
        failedOcns.add(amendment.orderId);
        failures.push({ label: `OCN ${amendment.ocn.ocnNumber || amendment.ocn.id}`, error });
      }
    }

    const ordersAttempted = (plan.orderWrites || []).length;
    if (plan.notice && (ordersAttempted === 0 || savedOrders.length > 0)) {
      const savedIds = new Set(savedOrders.map((order) => order.id));
      const payload = {
        ...plan.notice,
        orders: (plan.notice.orders || []).map((entry) => {
          if (!failedOcns.has(entry.orderId)) return entry;
          return {
            ...entry,
            modules: (entry.modules || []).map((item) => (
              item.module === 'OCN amendment'
                ? { ...item, detail: `${item.detail} The amendment was not saved.` }
                : item
            )),
          };
        }).filter((entry) => entry.skipped || ordersAttempted === 0 || savedIds.has(entry.orderId)),
      };
      const { error } = await supabase.rpc('record_structure_change_notice', {
        p_id: payload.id,
        p_payload: payload,
      });
      if (error) {
        reportBackgroundFailure(error, 'The structure change notice was not saved');
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('structure-changed'));
      }
    }

    return { orders: savedOrders, schedules: savedSchedules, failures };
  };

  const syncStructureForJobMaster = (updatedJm) => syncJobMasterStructure(updatedJm, {
    previousJobMaster: (jobMasters || []).find((job) => job && String(job.id) === String(updatedJm?.id)) || null,
    orders,
    schedules,
    inventory,
    actor: loggedInActorLabel(currentUser) || 'Staff',
    stockReservationEnabled: stockReservationEnabled === true,
    loadConfirmations: () => fetchOrderConfirmations().catch((error) => {
      reportBackgroundFailure(error, 'Order confirmations were not loaded. No OCN was amended.');
      return [];
    }),
    apply: persistStructurePlan,
  });

  const handleUpdateJobMaster = async (updatedJobMaster) => {
    requireDatabaseConnection('update job master');
    await saveJobMasterToSupabase(updatedJobMaster);
    setJobMasters(prev => prev.map(j => j.id === updatedJobMaster.id ? updatedJobMaster : j));
    const structureSync = await syncStructureForJobMaster(updatedJobMaster);
    await syncJobMasterToCylinder(updatedJobMaster);
    if (structureSync?.failures?.length) {
      assertAllSaved('The job master was saved, but these linked orders were not updated.', structureSync.failures);
    }
    logAudit('UPDATE', 'Job Masters', `Updated job master template "${updatedJobMaster.jobName}" (${updatedJobMaster.id})`, updatedJobMaster.id);
  };

  const handleDeleteJobMaster = async (jobMasterId) => {
    requireDatabaseConnection('delete job master');
    await deleteJobMasterFromSupabase(jobMasterId);
    setJobMasters(prev => prev.filter(j => j.id !== jobMasterId));
    logAudit('DELETE', 'Job Masters', `Deleted job master record ${jobMasterId}`, jobMasterId);
  };

  const handleBatchAddJobMasters = async (newJmList) => {
    if (!Array.isArray(newJmList) || newJmList.length === 0) return;
    requireDatabaseConnection('batch add job masters');
    await saveJobMasterBatchToSupabase(newJmList);
    setJobMasters(prev => {
      const map = new Map();
      (prev || []).forEach(j => {
        const k = (j.skuCode || j.sku || j.jobName || String(j.id)).trim().toLowerCase();
        if (k) map.set(k, j);
      });
      newJmList.forEach(j => {
        const k = (j.skuCode || j.sku || j.jobName || String(j.id)).trim().toLowerCase();
        if (k) {
          const existing = map.get(k);
          map.set(k, { ...(existing || {}), ...j });
        }
      });
      return Array.from(map.values());
    });

    logAudit('CREATE', 'Job Masters', `Bulk uploaded ${newJmList.length} Job Master template(s) via CSV`, 'BULK_CSV');
    for (const jm of newJmList) {
      await syncJobMasterToCylinder(jm);
    }
  };

  const handleLinkCylinderToJobMaster = async (cylinderId, jobMasterId) => {
    if (!cylinderId || !jobMasterId) return;
    const targetJm = (jobMasters || []).find(j => j.id === jobMasterId || j.skuCode === jobMasterId);
    const targetCyl = (cylinders || []).find(c => c.id === cylinderId || c.sku === cylinderId);

    if (targetCyl) {
      const updatedCyl = {
        ...targetCyl,
        jobMasterId: jobMasterId,
        job_master_id: jobMasterId,
        sku: skuWhenLinkingCylinder(targetCyl, targetJm, cylinders)
      };
      await handleUpdateCylinder(updatedCyl);
    }

    if (targetJm) {
      const updatedJm = {
        ...targetJm,
        cylinderSku: targetCyl?.sku || targetJm.cylinderSku,
        cylinderId: cylinderId
      };
      await handleUpdateJobMaster(updatedJm);
    }
  };

  const handleCreateAndLinkPair = async ({ cylinder, jobMaster }) => {
    if (cylinder) {
      await handleAddCylinder(cylinder);
    }
    if (jobMaster) {
      await handleAddJobMaster(jobMaster);
    }
  };

  // Ink Management Handlers & Inventory Synchronization
  const syncInkToInventory = async (ink, overrideStock = null) => {
    if (!ink) return;
    const invId = ink.productCode || ink.id;
    const invItem = sanitizeInventoryItem({
      id: invId,
      itemCode: ink.productCode || invId,
      itemName: `${ink.manufacturer || 'DIC Inks'} ${ink.shade} (${ink.inkType || 'Reverse Ink'})`,
      category: 'Printing Inks',
      unit: 'Kg',
      availableQtyKg: overrideStock !== null ? Number(overrideStock) : (ink.stockQtyKg !== undefined ? Number(ink.stockQtyKg) : 0),
      allocatedQtyKg: 0,
      reorderLevelKg: Number(ink.reorderLevelKg || 50),
      unitPrice: Number(ink.pricePerKg || 300),
      purchaseRatePerKg: Number(ink.pricePerKg || 300),
      location: 'Ink Store Room',
      lastVendor: ink.manufacturer || ink.supplierName || 'DIC Inks',
      lastBatch: `LOT-${ink.productCode}`,
      micron: '-',
      widthMm: '-'
    });
    const alreadyStocked = (inventory || []).some(i => i.id === invId || i.itemCode === ink.productCode);
    if (!alreadyStocked && overrideStock === null) return;
    await writeWithRetry(() => saveInventoryItemToSupabase(invItem));
    setInventory(prev => {
      const exists = (prev || []).some(i => i.id === invId || i.itemCode === ink.productCode);
      if (!exists && overrideStock === null) return prev;
      const updated = exists
        ? prev.map(i => (i.id === invId || i.itemCode === ink.productCode) ? { ...i, ...invItem, availableQtyKg: overrideStock !== null ? Number(overrideStock) : i.availableQtyKg } : i)
        : [invItem, ...prev];
      return updated.map(sanitizeInventoryItem);
    });
  };

  const handleAddInk = async (newInk) => {
    requireDatabaseConnection('add ink');
    await saveInkToSupabase(newInk);
    setInks(prev => [newInk, ...prev.filter(i => i.id !== newInk.id)]);
    try {
      await syncInkToInventory(newInk, newInk.stockQtyKg);
    } catch (error) {
      throw new PartialSaveError(unsavedItemsMessage({
        completed: `Ink ${newInk.productCode || newInk.id} was saved.`,
        failed: [{ label: `inventory stock for ${newInk.productCode || newInk.id}`, error }]
      }));
    }
    logAudit('CREATE', 'Ink Management', `Added ink product code "${newInk.productCode}" - ${newInk.shade} (${newInk.inkType}, ${newInk.solidContentPct}% solid)`, newInk.id);
  };

  const handleUpdateInk = async (updatedInk) => {
    requireDatabaseConnection('update ink');
    await saveInkToSupabase(updatedInk);
    setInks(prev => prev.map(i => i.id === updatedInk.id ? updatedInk : i));
    try {
      await syncInkToInventory(updatedInk);
    } catch (error) {
      throw new PartialSaveError(unsavedItemsMessage({
        completed: `Ink ${updatedInk.productCode || updatedInk.id} was saved.`,
        failed: [{ label: `inventory stock for ${updatedInk.productCode || updatedInk.id}`, error }]
      }));
    }
    logAudit('UPDATE', 'Ink Management', `Updated ink product code "${updatedInk.productCode}" - ${updatedInk.shade}`, updatedInk.id);
  };

  const handleUpdateInkPrice = async (updatedInk, newPrice, reason) => {
    requireDatabaseConnection('update ink price');
    await saveInkToSupabase(updatedInk);
    setInks(prev => prev.map(i => i.id === updatedInk.id ? updatedInk : i));
    try {
      await syncInkToInventory({ ...updatedInk, pricePerKg: newPrice });
    } catch (error) {
      throw new PartialSaveError(unsavedItemsMessage({
        completed: `Ink price for ${updatedInk.productCode || updatedInk.id} was saved.`,
        failed: [{ label: `inventory price for ${updatedInk.productCode || updatedInk.id}`, error }]
      }));
    }
    logAudit('UPDATE', 'Ink Management', `Updated rate for ink "${updatedInk.productCode}" (${updatedInk.shade}) to ₹${newPrice}/kg. Reason: ${reason}`, updatedInk.id);
  };

  const handleDeleteInk = async (inkId) => {
    requireDatabaseConnection('delete ink');
    const reason = `Deleted with ink product ${inkId}`;
    let archived = false;
    try {
      await handleDeleteInventoryItem(inkId, reason);
    } catch (error) {
      const message = String(error?.message || error);
      if (/not found/i.test(message)) {
        archived = false;
      } else if (/archive it instead/i.test(message)) {
        await handleArchiveInventoryItems([inkId], `Archived with ink product ${inkId}`);
        archived = true;
      } else {
        throw error;
      }
    }
    await deleteInkFromSupabase(inkId);
    setInks(prev => prev.filter(i => i.id !== inkId));
    if (!archived) {
      setInventory(prev => prev.filter(i => i.id !== inkId && i.itemCode !== inkId));
    }
    logAudit('DELETE', 'Ink Management', `Deleted ink product code ${inkId}`, inkId);
  };

  // SFG Store & Consumed SFG Handlers
  const assertSfgStoreEdit = () => {
    if (!roleCanEditSfgStore(rolePermissions, assignedRolesOf(currentUser))) {
      throw new Error('SFG / FG Store is view-only for this account.');
    }
  };

  const handleSaveSFGGood = async (item) => {
    assertSfgStoreEdit();
    requireDatabaseConnection('save SFG item');
    await saveSFGGoodToSupabase(item);
    setSfgGoods(prev => {
      const idx = prev.findIndex(s => s.id === item.id || s.sfgBatchCode === item.sfgBatchCode);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = item;
        return updated;
      }
      return [item, ...prev];
    });
    logAudit('CREATE', 'SFG Store', `Saved SFG Batch "${item.sfgBatchCode}" for job "${item.jobName}"`, item.id || item.sfgBatchCode);
  };

  const refreshAfterLaminationMutation = async () => {
    const canReadRecords = roleHasModule(rolePermissions, assignedRolesOf(currentUser), 'production_records');
    const canReadInv = roleNeedsAny(rolePermissions, assignedRolesOf(currentUser), BOOT_NEEDS.inventory);
    const [goods, rolls, runs, closes, progressRows, items, records] = await Promise.all([
      fetchSFGGoodsFromSupabase().catch(() => null),
      fetchInventoryRolls().catch(() => null),
      fetchLaminationRuns().catch(() => null),
      fetchLaminationStageCloses().catch(() => null),
      fetchLaminationOrderProgress().catch(() => null),
      canReadInv ? fetchInventory().catch(() => null) : Promise.resolve(null),
      canReadRecords ? fetchProductionRecords().catch(() => null) : Promise.resolve(null)
    ]);
    if (Array.isArray(goods)) setSfgGoods(goods);
    if (Array.isArray(rolls)) setInventoryRolls(rolls);
    if (Array.isArray(runs)) setLaminationRuns(runs);
    if (Array.isArray(closes)) setLaminationStageCloses(closes);
    if (Array.isArray(progressRows)) setLaminationOrderProgress(progressRows);
    if (Array.isArray(items)) setInventory(items);
    if (Array.isArray(records)) setProductionRecords(records);
  };

  const handlePostLaminationRun = async (payload) => {
    if (!roleCanEditLamination(rolePermissions, assignedRolesOf(currentUser))) {
      throw new Error('Your role cannot post lamination runs.');
    }
    requireDatabaseConnection('post lamination run');
    const result = await postLaminationRun(payload);
    await refreshAfterLaminationMutation();
    if (Array.isArray(result?.notifications) && result.notifications.length > 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('lamination-adhesive-alert'));
    }
    logAudit('CREATE', 'Lamination', `Posted ${payload.pass === 2 ? 'L2' : 'L1'} lamination run for order "${payload.orderId}"`, result?.run?.id || payload.orderId);
    return result;
  };

  const handleCloseLaminationStage = async (payload) => {
    if (!roleCanEditLamination(rolePermissions, assignedRolesOf(currentUser))) {
      throw new Error('Your role cannot close lamination jobs.');
    }
    requireDatabaseConnection('close lamination stage');
    const closed = await closeLaminationStage(payload);
    await refreshAfterLaminationMutation();
    logAudit(
      closed?.isShortClose ? 'SHORT_CLOSE' : 'CLOSE',
      'Lamination',
      `Closed lamination stage for "${payload.orderId}" (${closed?.completionPct || 0}%)`,
      payload.orderId
    );
    return closed;
  };

  const handleConsumeSFG = async (updatedSfgItem, logEntry) => {
    assertSfgStoreEdit();
    requireDatabaseConnection('consume SFG item');
    if (logEntry?.targetProcess === 'Lamination (Pass 1)' || logEntry?.targetProcess === 'Lamination (Pass 2)') {
      const targetOrder = (orders || []).find((o) => String(o?.id || '') === String(updatedSfgItem?.orderId || logEntry?.orderId || '')) || null;
      const targetJobMaster = (jobMasters || []).find((jm) => (
        (targetOrder?.jobMasterId && jm.id === targetOrder.jobMasterId)
        || (updatedSfgItem?.jobCode && jm.skuCode === updatedSfgItem.jobCode)
        || (updatedSfgItem?.jobName && jm.jobName === updatedSfgItem.jobName)
      )) || null;
      const payload = buildPostLaminationFromConsumeLog({
        updatedSfgItem,
        logEntry,
        order: targetOrder,
        jobMaster: targetJobMaster,
      });
      const result = await postLaminationRun(payload);
      await refreshAfterLaminationMutation();
      if (Array.isArray(result?.notifications) && result.notifications.length > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('lamination-adhesive-alert'));
      }
      logAudit('UPDATE', 'SFG Store', `Posted ${logEntry.targetProcess} via unified lamination service for "${updatedSfgItem.jobName}"`, result?.run?.id || updatedSfgItem.sfgBatchCode);
      return { ...result, balanceRolls: result?.createdBalanceRolls || [] };
    }
    // The output roll is one transaction and it lands before any deduction.
    // A failure here leaves the printed lot and Substrate 2 untouched, so
    // submitting the same consume again cannot post that film twice.
    let outputPersistence = { outputRolls: [], records: [] };
    try {
      outputPersistence = await persistConsumeOutputsBeforeStock({
        parentItem: updatedSfgItem,
        logEntry,
        saveOutputs: (records) => writeWithRetry(() => saveConsumeChildRolls(records))
      });
    } catch (error) {
      const detail = error?.message || 'The output roll was not saved.';
      throw new Error(`Output roll was not saved, so this consumption was not applied and Substrate 2 was not deducted. ${detail}`);
    }
    if (outputPersistence.records.length > 0) {
      const savedBatches = new Set(outputPersistence.records.map((record) => record.sfg.sfgBatchCode));
      const savedBarcodes = new Set(outputPersistence.records.map((record) => record.roll.barcodeId));
      setSfgGoods((prev) => [
        ...outputPersistence.records.map((record) => record.sfg),
        ...prev.filter((item) => !savedBatches.has(item.sfgBatchCode))
      ]);
      setInventoryRolls((prev) => [
        ...outputPersistence.records.map((record) => record.roll),
        ...prev.filter((roll) => !savedBarcodes.has(roll.barcodeId || roll.id))
      ]);
    }
    await writeWithRetry(() => saveSFGGoodToSupabase(updatedSfgItem));
    const followUpFailures = [];

    // 1. Update SFG Goods State
    setSfgGoods(prev => {
      const idx = prev.findIndex(s => s.id === updatedSfgItem.id || s.sfgBatchCode === updatedSfgItem.sfgBatchCode);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = updatedSfgItem;
        return updated;
      }
      return [updatedSfgItem, ...prev];
    });

    // 2. Also synchronize deduction to inventory_rolls if this item is a roll
    const rollBarcode = updatedSfgItem.sfgBatchCode || updatedSfgItem.id;
    const rollMatch = (inventoryRolls || []).find(r => (r.barcodeId || r.id) === rollBarcode);
    if (rollMatch) {
      const newAvail = Math.max(0, Number(updatedSfgItem.availableKg ?? (Number(rollMatch.availableWeightKg || rollMatch.netWeightKg || 0) - Number(logEntry.consumedKg || 0))));
      const updatedRoll = {
        ...rollMatch,
        availableWeightKg: newAvail,
        status: newAvail <= 0 ? 'Consumed' : (rollMatch.status || 'In Stock (SFG)')
      };
      try {
        await writeWithRetry(() => saveInventoryRollToSupabase(updatedRoll));
        setInventoryRolls(prev => prev.map(r => ((r.barcodeId || r.id) === rollBarcode) ? updatedRoll : r));
      } catch (e) {
        followUpFailures.push({ label: `inventory roll ${rollBarcode}`, error: e });
      }
    }

    // 3. Also synchronize deduction to central inventory if present
    const invMatch = (inventory || []).find(i => i.id === rollBarcode || i.itemCode === rollBarcode);
    if (invMatch) {
      const newAvail = Math.max(0, Number(updatedSfgItem.availableKg ?? (Number(invMatch.availableQtyKg || invMatch.stockQtyKg || 0) - Number(logEntry.consumedKg || 0))));
      const updatedInv = {
        ...invMatch,
        availableQtyKg: newAvail,
        stockQtyKg: newAvail,
        allocatedQtyKg: Number(updatedSfgItem.consumedKg ?? ((invMatch.allocatedQtyKg || 0) + Number(logEntry.consumedKg || 0)))
      };
      try {
        await writeWithRetry(() => saveInventoryItemToSupabase(updatedInv));
        setInventory(prev => prev.map(i => (i.id === invMatch.id) ? updatedInv : i));
      } catch (e) {
        followUpFailures.push({ label: `inventory item ${invMatch.id}`, error: e });
      }
    }

    // 4. Substrate 2 and 3 leftovers return as -BAL rolls. The parent available weight is set to 0.
    const substrateRolls = substrateRollsFromLog(logEntry).map((roll) => {
      const match = (inventoryRolls || []).find(item => (item.barcodeId || item.id) === roll.barcode);
      return {
        ...roll,
        filmType: roll.filmType || match?.filmType || '',
        micron: roll.micron ?? match?.micron,
        widthMm: roll.widthMm ?? match?.widthMm,
        itemId: roll.itemId || match?.itemId || '',
        initialKg: roll.initialKg || Number(match?.availableWeightKg ?? match?.netWeightKg) || roll.consumedKg
      };
    });
    const balancePlan = planSubstrateBalanceRolls(substrateRolls, {
      orderId: updatedSfgItem.orderId || logEntry.orderId,
      jobName: updatedSfgItem.jobName,
      stage: logEntry.targetProcess
    });
    const createdBalanceRolls = [];
    for (const balance of balancePlan) {
      try {
        let balanceRoll = null;
        if (balance.balanceKg > 0 && balance.balanceBarcodeId) {
          const parent = (inventoryRolls || []).find(roll => (roll.barcodeId || roll.id) === balance.parentBarcodeId);
          const inwardDatetime = new Date().toISOString();
          balanceRoll = inheritBalanceDetails({
            id: balance.balanceBarcodeId,
            barcodeId: balance.balanceBarcodeId,
            parentBarcodeId: balance.parentBarcodeId,
            balanceRoll: true,
            rollType: 'RAW_MATERIAL',
            category: 'Raw Material (RM)',
            itemId: balance.itemId || parent?.itemId || '',
            itemName: parent?.itemName || '',
            filmType: balance.filmType || parent?.filmType || '',
            micron: balance.micron ?? parent?.micron ?? null,
            widthMm: balance.widthMm ?? parent?.widthMm ?? null,
            netWeightKg: balance.balanceKg,
            availableWeightKg: balance.balanceKg,
            grossWeightKg: balance.balanceKg,
            orderId: balance.orderId || parent?.orderId || '',
            jobName: balance.jobName || parent?.jobName || '',
            jobCode: parent?.jobCode || '',
            clientName: parent?.clientName || updatedSfgItem.clientName || '',
            status: 'In Stock (RM)',
            qcStatus: 'Approved',
            inwardDatetime,
            productionDate: inwardDatetime.split('T')[0],
            locationBay: parent?.locationBay || 'RM Store - Substrate Rolls',
            lengthMeters: substrateBalanceLengthMeters(balance, parent),
            metadata: { balanceRoll: true, parentBarcodeId: balance.parentBarcodeId }
          }, { rolls: inventoryRolls, inventory });
        }
        await persistSubstrateBalanceStep({
          balance,
          balanceRoll,
          saveBalanceRollFn: async (rollToInsert) => {
            await writeWithRetry(() => saveNewBalanceRollToSupabase(rollToInsert));
            createdBalanceRolls.push(rollToInsert);
            setInventoryRolls(prev => [rollToInsert, ...prev.filter(roll => (roll.barcodeId || roll.id) !== balance.balanceBarcodeId)]);
          },
          markParentZeroFn: async (bal) => {
            await writeWithRetry(() => setInventoryRollAvailability(bal.parentBarcodeId, {
              availableWeightKg: 0,
              status: bal.status
            }));
            setInventoryRolls(prev => prev.map(roll => (
              (roll.barcodeId || roll.id) === bal.parentBarcodeId
                ? { ...roll, availableWeightKg: 0, status: bal.status }
                : roll
            )));
          }
        });
      } catch (e) {
        followUpFailures.push({
          label: `substrate balance ${balance.parentBarcodeId}`,
          parentBarcodeId: balance.parentBarcodeId,
          error: e
        });
      }
    }

    const targetOrderId = updatedSfgItem.orderId || logEntry.orderId;
    const targetJobName = (updatedSfgItem.jobName || logEntry.jobName || '').trim().toLowerCase();

    // 5. Output rolls were written before this consumption. Record the same
    // barcodes on the production record. Do not insert them again.
    const outRoll = logEntry.outputRoll;
    let createdOutputBarcode = null;
    const isFG = outRoll?.outputType === 'FG' || logEntry.targetProcess === 'Slitting & Rewinding' || logEntry.targetProcess === 'Pouching / Bag Making';
    const multiOutputs = Array.isArray(logEntry.outputRolls) && logEntry.outputRolls.length > 1
      ? logEntry.outputRolls
      : null;
    if (!multiOutputs && outRoll && Number(outRoll.netWeightKg) > 0) {
      createdOutputBarcode = outRoll.barcode || outputPersistence.outputRolls[0]?.barcode || null;
    }

    // 6. Sync to Job's Production Record (Pre-fill Stage Quantities & Scrap Wastage)
    let matchedRec = (productionRecords || []).find(r =>
      (targetOrderId && String(r.orderId) === String(targetOrderId)) ||
      (r.jobName && (r.jobName || '').trim().toLowerCase() === targetJobName)
    );

    const stage = logEntry.targetProcess;
    const outNetKg = multiOutputs
      ? multiOutputs.reduce((sum, roll) => sum + (Number(roll.netWeightKg) || 0), 0)
      : (Number(logEntry.outputRoll?.netWeightKg) || 0);
    const outGrossKg = Number(logEntry.outputRoll?.grossWeightKg) || outNetKg;
    const outTareKg = Number(logEntry.outputRoll?.tareWeightKg) || 0;
    const finalOutBarcode = createdOutputBarcode || logEntry.outputRoll?.barcode;

    const stageUpdates = buildConsumeStageUpdates({
      matchedRec,
      updatedSfgItem,
      logEntry,
      outNetKg,
      tolerancePct: metersVarianceTolerancePct
    });

    const currentOutputRolls = Array.isArray(matchedRec?.outputRolls) ? matchedRec.outputRolls : [];
    let newOutputRolls = [...currentOutputRolls];
    if (multiOutputs) {
      multiOutputs.forEach((roll, idx) => {
        const rollNet = Number(roll.netWeightKg) || 0;
        const rollBarcode = roll.barcode;
        if (!(rollNet > 0) || !rollBarcode) return;
        const rollIsFg = roll.outputType === 'FG' || stage === 'Slitting & Rewinding' || stage === 'Pouching / Bag Making';
        newOutputRolls.push({
          rollNo: `Roll #${currentOutputRolls.length + idx + 1}`,
          rollId: rollBarcode,
          barcodeId: rollBarcode,
          grossWeightKg: Number(roll.grossWeightKg) || rollNet,
          tareWeightKg: Number(roll.tareWeightKg) || 0,
          netWeightKg: rollNet,
          availableKg: rollNet,
          dispatchedKg: 0,
          lengthMeters: Number(roll.lengthMeters) || 0,
          rollType: rollIsFg ? 'FG' : (roll.outputType || 'SFG'),
          status: rollIsFg ? 'Ready for Dispatch' : 'In Stock (SFG)',
          stage: stage,
          pouchCount: Number(roll.pouchCount) || 0,
          operator: logEntry.operatorName || '',
          createdAt: new Date().toISOString(),
          parentSfgBatchCode: roll.parentSfgBatchCode || updatedSfgItem.sfgBatchCode || ''
        });
      });
    } else if (outNetKg > 0 && finalOutBarcode) {
      newOutputRolls.push({
        rollNo: `Roll #${currentOutputRolls.length + 1}`,
        rollId: finalOutBarcode,
        barcodeId: finalOutBarcode,
        grossWeightKg: outGrossKg,
        tareWeightKg: outTareKg,
        netWeightKg: outNetKg,
        availableKg: outNetKg,
        dispatchedKg: 0,
        lengthMeters: Number(outRoll?.lengthMeters) || (Number(logEntry.stageMeters) > 0 ? Number(logEntry.stageMeters) : 0),
        rollType: isFG ? 'FG' : (logEntry.outputRoll?.outputType || 'SFG'),
        status: isFG ? 'Ready for Dispatch' : 'In Stock (SFG)',
        stage: stage,
        pouchCount: Number(outRoll?.pouchCount) || Number(logEntry.pouchCount) || 0,
        operator: logEntry.operatorName || '',
        createdAt: new Date().toISOString()
      });
    }

    const existingLogs = Array.isArray(matchedRec?.sfgConsumptions) ? matchedRec.sfgConsumptions : [];
    const lamPlan = substrateRolls.length > 0 ? planLaminationFilmIssue({
      orderId: targetOrderId,
      jobName: updatedSfgItem.jobName,
      logId: logEntry.id,
      stage: logEntry.targetProcess,
      rolls: substrateRolls,
      existingMaterials: matchedRec?.materialsList || [],
      inventoryItems: inventory
    }) : null;
    const updatedRec = {
      ...(matchedRec || {
        id: `PROD-REC-${Date.now()}`,
        orderId: targetOrderId || `ORD-${Date.now()}`,
        jobName: updatedSfgItem.jobName || 'Untitled Job',
        clientName: updatedSfgItem.clientName || '',
        operatorName: logEntry.operatorName || 'Plant Operator',
        shift: logEntry.shift || 'Day Shift',
        status: 'Pending Plant Approval',
        dateFilled: logEntry.date || new Date().toISOString().split('T')[0]
      }),
      ...stageUpdates,
      ...(lamPlan ? { materialsList: lamPlan.materialsList } : {}),
      outputRolls: newOutputRolls,
      rollsBreakdown: newOutputRolls,
      sfgConsumptions: [logEntry, ...existingLogs]
    };

    try {
      await writeWithRetry(() => saveProductionRecordToSupabase(updatedRec));
      await writeWithRetry(() => syncRecordedWastage(updatedRec));
      if (matchedRec) {
        setProductionRecords(prev => prev.map(r => r.id === updatedRec.id ? updatedRec : r));
      } else {
        setProductionRecords(prev => [updatedRec, ...prev]);
      }
      await refreshFilmStock();
    } catch (e) {
      followUpFailures.push({ label: `production record ${updatedRec.id || updatedSfgItem.jobName || 'stage quantities'}`, error: e });
    }

    let packingResult = null;
    if (isDispatchPacking(logEntry.targetProcess)) {
      try {
        const orderId = updatedSfgItem.orderId || logEntry.orderId || '';
        const jobName = updatedSfgItem.jobName || logEntry.jobName || '';
        const entry = consumptionFromLog(logEntry, {
          orderId,
          jobName,
          jobCode: updatedSfgItem.jobCode || logEntry.jobCode || '',
          clientName: updatedSfgItem.clientName || '',
          poNo: updatedSfgItem.poNo || '',
          consumedBy: currentUser?.fullName || currentUser?.name || currentUser?.email || logEntry.operatorName || ''
        });
        const recorded = await recordDispatchPackingConsumption(entry);
        const shipment = recorded?.shipment;
        if (shipment?.dispatchId || shipment?.id) {
          const recordedKey = String(shipment.dispatchId || shipment.id);
          setDispatchShipments((prev) => [
            shipment,
            ...(prev || []).filter((row) => String(row.dispatchId || row.id || '') !== recordedKey && row.id !== shipment.id)
          ]);
        }
        packingResult = {
          packingListId: recorded?.dispatchId || shipment?.dispatchId || null,
          created: Boolean(recorded?.created),
          idempotent: Boolean(recorded?.idempotent)
        };
      } catch (e) {
        followUpFailures.push({
          label: `dispatch packing list for ${updatedSfgItem.sfgBatchCode || updatedSfgItem.id || 'this lot'}`,
          error: e
        });
      }
    }

    logAudit('UPDATE', 'SFG Store', `Consumed ${logEntry.consumedKg} kg SFG from batch "${updatedSfgItem.sfgBatchCode}" for stage "${logEntry.targetProcess}". Remaining Balance: ${updatedSfgItem.availableKg} kg`, updatedSfgItem.sfgBatchCode);
    assertAllSaved(
      consumePartialHeadline({
        sfgBatchCode: updatedSfgItem.sfgBatchCode,
        availableKg: updatedSfgItem.availableKg,
        followUpFailures
      }),
      followUpFailures
    );
    return { ...(packingResult || {}), balanceRolls: createdBalanceRolls };
  };

  const refreshAfterConsumptionRevert = async () => {
    const [goods, items, rolls, records, shipments] = await Promise.all([
      fetchSFGGoodsFromSupabase().catch(() => null),
      fetchInventory().catch(() => null),
      fetchInventoryRolls().catch(() => null),
      fetchProductionRecords().catch(() => null),
      fetchDispatchShipments().catch(() => null)
    ]);
    if (Array.isArray(goods)) setSfgGoods(goods);
    if (Array.isArray(items)) setInventory(items);
    if (Array.isArray(rolls)) setInventoryRolls(rolls);
    if (Array.isArray(records)) setProductionRecords(records);
    if (Array.isArray(shipments)) setDispatchShipments(shipments);
  };

  const handleProductionRecordCorrected = async (result) => {
    const [goods, items, rolls, records, ords, logs] = await Promise.all([
      fetchSFGGoodsFromSupabase().catch(() => null),
      fetchInventory().catch(() => null),
      fetchInventoryRolls().catch(() => null),
      fetchProductionRecords().catch(() => null),
      fetchOrders().catch(() => null),
      fetchAuditLogsFromSupabase().catch(() => null)
    ]);
    if (Array.isArray(goods)) setSfgGoods(goods);
    if (Array.isArray(items)) setInventory(items);
    if (Array.isArray(rolls)) setInventoryRolls(rolls);
    if (Array.isArray(records)) setProductionRecords(records);
    if (Array.isArray(ords)) setOrders(ords);
    if (Array.isArray(logs)) setAuditLogs(pruneOldAuditLogs(logs));
    if (Array.isArray(records) && result?.recordId) {
      return records.find((r) => r.id === result.recordId) || null;
    }
    return null;
  };

  const handleDeleteSFGGood = async (sfgId) => {
    assertSfgStoreEdit();
    requireDatabaseConnection('delete SFG item');
    await deleteSFGGoodFromSupabase(sfgId);
    setSfgGoods(prev => prev.filter(s => s.id !== sfgId && s.sfgBatchCode !== sfgId));
    logAudit('DELETE', 'SFG Store', `Deleted SFG record ${sfgId}`, sfgId);
  };


  const handlePunchOrderFromJobMaster = (jobMaster) => {
    setSelectedJobMasterForPunch(jobMaster);
    handleTabChange('job_punching', jobMaster?.id ? { jobMasterId: jobMaster.id } : {});
  };

  const isDataReady = databaseStatus !== 'checking' && (!isAuthenticated || isDataFetched || (!isDataLoading && !ordersLoading));

  // isSigningIn is cleared only by the loader's onComplete. The bar will not
  // pass 92% until isReady, so isReady must not require !isSigningIn.
  const showBootLoader = shouldShowBootLoader({
    isAuthReady,
    isSigningIn,
    isAuthenticated,
    isDataReady,
  });
  if (showBootLoader) {
    return (
      <Preloader
        isReady={bootLoaderIsReady({ isAuthReady, isDataReady })}
        statusText={
          databaseStatus === 'checking'
            ? 'Connecting to Cloud Database...'
            : (isDataLoading || ordersLoading)
              ? 'Loading Job Masters, Inventory & Production Records...'
              : undefined
        }
        onComplete={() => {
          setIsSigningIn(false);
        }}
      />
    );
  }

  // Render Authentication Screen if user is not signed in
  if (mustSetPassword || !isAuthenticated || !currentUser) {
    return (
      <div data-module="login" data-section={mustSetPassword ? 'recovery' : (routeInfo.section || 'signin')}>
        <AuthScreen
          onLogin={handleLogin}
          recoveryMode={mustSetPassword}
          linkError={authLinkError}
          initialView={routeInfo.section === 'forgot-password' ? 'forgot_password' : 'signin'}
          onViewChange={(mode) => {
            const section = mode === 'forgot_password' ? 'forgot-password' : 'signin';
            const href = pushSlugState('login', { section });
            setRouteInfo({ tab: 'login', section, params: { section }, unknown: false, canonical: href });
          }}
          onPasswordUpdated={async () => {
            recoveryHandledRef.current = true;
            passwordRecoveryRef.current = false;
            if (typeof window !== 'undefined') {
              window.history.replaceState({ tab: 'dashboard' }, '', '/dashboard');
            }
            setMustSetPassword(false);
            const profile = await fetchSessionProfile();
            if (profile && !profile.pending && !profile.inactive) {
              applyAuthenticatedProfile(profile);
            }
          }}
        />
      </div>
    );
  }

  const lowInkCount = (inks || []).filter((ink) => (parseFloat(ink.stockQtyKg) || 0) < (parseFloat(ink.reorderLevelKg) || 0)).length;
  const railCollapsed = sidebarCollapsed && !isCompactNav;
  const shortcutHint = sidebarShortcutLabel(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const placeRailTooltip = (target) => {
    if (!railCollapsed || !target || typeof target.getAttribute !== 'function') return;
    const label = target.getAttribute('data-nav-label');
    if (!label) return;
    const rect = target.getBoundingClientRect();
    const top = Math.max(18, Math.round(rect.top + rect.height / 2));
    const left = Math.round(rect.right + 12);
    setNavTooltip((prev) => {
      if (prev && prev.label === label && prev.top === top && prev.left === left) return prev;
      return { label, top, left };
    });
  };
  const moduleOpen = !routeInfo.unknown && isTabAllowed(activeTab);

  const mobileTabTitle = getMobileTabTitle(activeTab, urlParams);

  return (
    <div
      className="app-container"
      data-module={routeInfo.unknown ? 'not-found' : (activeTab || '')}
      data-section={routeInfo.unknown ? 'not-found' : (routeInfo.section || '')}
    >
      {/* Mobile Top Header Bar */}
      <div className="mobile-header-bar">
        <button
          type="button"
          className="hamburger-btn"
          onClick={() => setIsMobileMenuOpen(true)}
          aria-label="Open navigation menu"
          aria-expanded={isMobileMenuOpen}
          aria-controls="app-sidebar"
        >
          <Menu size={22} />
        </button>
        <div className="mobile-header-title">
          <img src="/samyak-logo.png" alt="Samyak Logo" className="mobile-header-logo-img" />
          <div className="mobile-header-text">
            <span className="mobile-header-app-name">FlexiERP</span>
            <span className="mobile-header-tab-pill">{mobileTabTitle}</span>
          </div>
        </div>
        <div className="mobile-header-actions">
          <button
            type="button"
            data-testid="pwa-notifications-bell-mobile"
            className="mobile-header-scan-btn"
            onClick={() => setIsNotificationsOpen(true)}
            aria-label={`Open notifications (${pwaNotificationsData.unreadCount} unread)`}
            title={`Action Notifications (${pwaNotificationsData.unreadCount} unread)`}
            style={{ position: 'relative' }}
          >
            <Bell size={19} />
            {pwaNotificationsData.unreadCount > 0 && (
              <span
                data-testid="pwa-notifications-badge-mobile"
                style={{
                  position: 'absolute',
                  top: '-3px',
                  right: '-3px',
                  background: '#dc2626',
                  color: '#ffffff',
                  fontSize: '0.62rem',
                  fontWeight: '800',
                  minWidth: '16px',
                  height: '16px',
                  borderRadius: '999px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '2px solid #ffffff',
                  lineHeight: 1
                }}
              >
                {pwaNotificationsData.unreadCount > 99 ? '99+' : pwaNotificationsData.unreadCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className="mobile-header-scan-btn"
            onClick={() => setIsBarcodeScannerOpen(true)}
            aria-label="Open barcode scanner"
            title="Quick Scan (Camera / USB)"
          >
            <ScanLine size={19} />
          </button>
          <button
            type="button"
            className="mobile-header-user-btn"
            onClick={() => setIsMobileMenuOpen(true)}
            aria-label="Open user profile menu"
            title={`${currentUser?.name || 'User'} (${assignedRolesOf(currentUser)[0] || 'User'})`}
          >
            <span className="mobile-user-initials">
              {currentUser?.name ? currentUser.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'U'}
            </span>
          </button>
        </div>
      </div>

      {isMobileMenuOpen && (
        <div className="sidebar-backdrop" onClick={() => setIsMobileMenuOpen(false)} />
      )}

      {/* Sidebar Navigation */}
      <aside
        id="app-sidebar"
        className={`sidebar${isMobileMenuOpen ? ' open' : ''}${railCollapsed ? ' collapsed' : ''}`}
        aria-label="Main navigation"
        data-sidebar-state={railCollapsed ? 'collapsed' : 'expanded'}
        onMouseOver={(event) => {
          const item = event.target?.closest?.('[data-nav-label]');
          if (!item || !event.currentTarget.contains(item)) return;
          placeRailTooltip(item);
        }}
        onMouseOut={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Element && event.currentTarget.contains(next) && next.closest('[data-nav-label]')) return;
          setNavTooltip(null);
        }}
        onFocus={(event) => {
          const item = event.target?.closest?.('[data-nav-label]');
          if (!item || !event.currentTarget.contains(item)) return;
          placeRailTooltip(item);
        }}
        onBlur={() => setNavTooltip(null)}
      >
        {/* Mobile-only drawer dismiss header */}
        <div className="mobile-sidebar-top-bar">
          <div className="mobile-sidebar-brand-meta">
            <img src="/samyak-logo.png" alt="Samyak Logo" style={{ height: '22px', objectFit: 'contain' }} />
            <span style={{ fontWeight: '800', fontSize: '0.9rem', color: '#0f172a' }}>FlexiERP Menu</span>
          </div>
          <button
            type="button"
            className="mobile-sidebar-close-btn"
            onClick={() => setIsMobileMenuOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={20} />
          </button>
        </div>

        <div className="sidebar-collapse-bar">
          <button
            type="button"
            className="sidebar-collapse-toggle"
            onClick={toggleSidebar}
            aria-expanded={!railCollapsed}
            aria-controls="app-sidebar"
            aria-keyshortcuts={'Control+\\ Meta+\\'}
            aria-label={railCollapsed ? `Expand sidebar (${shortcutHint})` : `Collapse sidebar (${shortcutHint})`}
            data-nav-label={railCollapsed ? `Expand sidebar (${shortcutHint})` : undefined}
            title={railCollapsed ? undefined : `Collapse sidebar (${shortcutHint})`}
          >
            {railCollapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
          </button>
        </div>

        <div className="sidebar-brand-header">
          <div className="sidebar-logo-container">
            <img src="/samyak-logo.png" alt="Samyak International Ltd" className="sidebar-logo-img" />
          </div>
          <div className="sidebar-brand-meta">
            <div className="sidebar-plant-badge">
              <span className="pulse-dot"></span>
              Indore Plant
            </div>
            <span className="sidebar-gstin">23AABCM3526F1ZY</span>
          </div>
        </div>

        {/* Quick Actions Bar: Scan Barcode, Revert Notices, Structure Changes as compact icons */}
        <div className="sidebar-quick-actions" data-testid="sidebar-quick-actions">
          <button
            type="button"
            className="sidebar-action-icon-btn sidebar-action-scan"
            onClick={() => setIsBarcodeScannerOpen(true)}
            data-nav-label="Scan Barcode (Alt+B)"
            title="Scan Barcode (Alt+B)"
            aria-label="Scan Barcode (Alt+B)"
          >
            <ScanBarcode size={17} aria-hidden="true" />
            <span className="sidebar-action-tooltip">Scan Barcode (Alt+B)</span>
          </button>

          <ConsumptionRevertNotices currentUser={currentUser} />
          <StructureChangeNotices currentUser={currentUser} />
          <StoreAdhesiveNotices currentUser={currentUser} />
        </div>

        <div className="nav-links" onScroll={() => setNavTooltip(null)}>
          {(isTabAllowed('dashboard') || isTabAllowed('sales') || isTabAllowed('scrap_analytics')) && (
            <>
              <div className="sidebar-section-header">Analytics & Executive</div>

              {isTabAllowed('dashboard') && (
                <SidebarNavItem
                  active={activeTab === 'dashboard'}
                  onClick={() => handleTabChange('dashboard')}
                  color="#0284c7"
                  icon={LayoutDashboard}
                  label="Executive Dashboard"
                />
              )}

              {isTabAllowed('sales') && (
                <SidebarNavItem
                  active={activeTab === 'sales'}
                  onClick={() => handleTabChange('sales')}
                  color="#2563eb"
                  icon={ShoppingBag}
                  label="Sales & Quotations"
                />
              )}

              {isTabAllowed('scrap_analytics') && (
                <SidebarNavItem
                  active={activeTab === 'scrap_analytics'}
                  onClick={() => handleTabChange('scrap_analytics')}
                  color="#dc2626"
                  icon={AlertTriangle}
                  label="Scrap & Wastage"
                />
              )}
            </>
          )}

          {(isTabAllowed('job_punching') || isTabAllowed('orders') || isTabAllowed('job_masters') || isTabAllowed('clients')) && (
            <>
              <div className="sidebar-section-header">Orders & Pre-Costing</div>

              {isTabAllowed('job_punching') && (
                <>
                  <SidebarNavItem
                    active={activeTab === 'job_punching' && urlParams.view !== 'ocns' && urlParams.section !== 'ocns'}
                    onClick={() => handleTabChange('job_punching', { view: 'form' })}
                    color="#d97706"
                    icon={Calculator}
                    label="Job Punching & Costing"
                  />

                  <SidebarNavItem
                    active={activeTab === 'job_punching' && (urlParams.view === 'ocns' || urlParams.section === 'ocns')}
                    onClick={() => handleTabChange('job_punching', { view: 'ocns' })}
                    color="#2563eb"
                    icon={FileCheck}
                    label="Order Confirmations (OCN)"
                  >
                    {ocns && ocns.length > 0 && (
                      <SidebarCountBadge tone="nav-badge-ocn" count={ocns.length} />
                    )}
                  </SidebarNavItem>
                </>
              )}

              {isTabAllowed('orders') && (
                <SidebarNavItem
                  active={activeTab === 'orders'}
                  onClick={() => handleTabChange('orders')}
                  color="#4f46e5"
                  icon={FileText}
                  label="Order Management"
                >
                  {delayedOrdersCount > 0 && (
                    <SidebarCountBadge tone="nav-badge-danger" count={delayedOrdersCount} extra="Delayed" />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('job_masters') && (
                <SidebarNavItem
                  active={activeTab === 'job_masters'}
                  onClick={() => handleTabChange('job_masters')}
                  color="#7c3aed"
                  icon={FileCode}
                  label="Job Master Directory"
                >
                  <SidebarCountBadge tone="nav-badge-neutral" count={(jobMasters || []).length} />
                </SidebarNavItem>
              )}

              {isTabAllowed('clients') && (
                <SidebarNavItem
                  active={activeTab === 'clients'}
                  onClick={() => handleTabChange('clients')}
                  color="#0891b2"
                  icon={Briefcase}
                  label="Clients Directory"
                >
                  <SidebarCountBadge tone="nav-badge-neutral" count={(clients || []).length} />
                </SidebarNavItem>
              )}
            </>
          )}

          {(isTabAllowed('printing_scheduler') || isTabAllowed('lamination') || isTabAllowed('production_records') || isTabAllowed('sfg_store') || isTabAllowed('cylinders')) && (
            <>
              <div className="sidebar-section-header">Plant Operations</div>

              {isTabAllowed('printing_scheduler') && (
                <SidebarNavItem
                  active={activeTab === 'printing_scheduler'}
                  onClick={() => handleTabChange('printing_scheduler')}
                  color="#2563eb"
                  icon={Printer}
                  label="Printing Scheduler"
                />
              )}

              {isTabAllowed('lamination') && (
                <SidebarNavItem
                  active={activeTab === 'lamination'}
                  onClick={() => handleTabChange('lamination')}
                  color="#0f766e"
                  icon={Layers}
                  label="Lamination"
                />
              )}

              {isTabAllowed('production_records') && (
                <SidebarNavItem
                  active={activeTab === 'production_records'}
                  onClick={() => handleTabChange('production_records')}
                  color="#059669"
                  icon={ClipboardList}
                  label="Production Records"
                >
                  {pendingProductionApprovalCount > 0 && (
                    <SidebarCountBadge tone="nav-badge-warning" count={pendingProductionApprovalCount} extra="Pending" />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('sfg_store') && (
                <SidebarNavItem
                  active={activeTab === 'sfg_store'}
                  onClick={() => handleTabChange('sfg_store')}
                  color="#8b5cf6"
                  icon={Layers}
                  label="SFG & FG Store"
                >
                  <SidebarCountBadge tone="nav-badge-neutral" count={(sfgGoods || []).length} />
                </SidebarNavItem>
              )}

              {isTabAllowed('cylinders') && (
                <SidebarNavItem
                  active={activeTab === 'cylinders'}
                  onClick={() => handleTabChange('cylinders')}
                  color="#475569"
                  icon={Layers}
                  label="Rotogravure Cylinders"
                />
              )}
            </>
          )}

          {(isTabAllowed('inventory') || isTabAllowed('purchase_orders') || isTabAllowed('ink_management') || isTabAllowed('material_indents') || isTabAllowed('vendors') || isTabAllowed('dispatch') || isTabAllowed('barcodes')) && (
            <>
              <div className="sidebar-section-header">Supply Chain & Store</div>

              {isTabAllowed('purchase_orders') && (
                <SidebarNavItem
                  active={activeTab === 'purchase_orders'}
                  onClick={() => handleTabChange('purchase_orders')}
                  color="#4f46e5"
                  icon={ShoppingBag}
                  label="Purchase Orders"
                >
                  {(purchaseOrders || []).length > 0 && (
                    <SidebarCountBadge tone="nav-badge-neutral" count={(purchaseOrders || []).length} />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('inventory') && (
                <SidebarNavItem
                  active={activeTab === 'inventory'}
                  onClick={() => handleTabChange('inventory')}
                  color="#0284c7"
                  icon={Package}
                  label="Inventory, GRN & QC"
                >
                  {pendingQCGRNsCount > 0 && (
                    <SidebarCountBadge tone="nav-badge-warning" count={pendingQCGRNsCount} extra="QC" />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('stock_count_corrections') && (
                <SidebarNavItem
                  active={activeTab === 'stock_count_corrections'}
                  onClick={() => handleTabChange('stock_count_corrections')}
                  color="#0369a1"
                  icon={ClipboardList}
                  label="Stock Count Corrections"
                />
              )}

              {isTabAllowed('ink_management') && (
                <SidebarNavItem
                  active={activeTab === 'ink_management'}
                  onClick={() => handleTabChange('ink_management')}
                  color="#6366f1"
                  icon={Droplet}
                  label="Ink Master & Costing"
                >
                  {lowInkCount > 0 && (
                    <SidebarCountBadge tone="nav-badge-danger" count={lowInkCount} extra="Alert" />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('material_indents') && (
                <SidebarNavItem
                  active={activeTab === 'material_indents'}
                  onClick={() => handleTabChange('material_indents')}
                  color="#0d9488"
                  icon={ClipboardList}
                  label="Material Indents & Store"
                />
              )}

              {isTabAllowed('pellet_fuel') && (
                <SidebarNavItem
                  active={activeTab === 'pellet_fuel'}
                  onClick={() => handleTabChange('pellet_fuel')}
                  color="#d97706"
                  icon={Flame}
                  label="Pellet Fuel Stock Management"
                />
              )}

              {isTabAllowed('barcodes') && (
                <SidebarNavItem
                  active={activeTab === 'barcodes'}
                  onClick={() => handleTabChange('barcodes')}
                  color="#0f766e"
                  icon={ScanBarcode}
                  label="Barcodes"
                />
              )}

              {isTabAllowed('vendors') && (
                <SidebarNavItem
                  active={activeTab === 'vendors'}
                  onClick={() => handleTabChange('vendors')}
                  color="#475569"
                  icon={Building2}
                  label="Vendor Directory"
                >
                  <SidebarCountBadge tone="nav-badge-neutral" count={(vendors || []).length} />
                </SidebarNavItem>
              )}

              {isTabAllowed('dispatch') && (
                <SidebarNavItem
                  active={activeTab === 'dispatch'}
                  onClick={() => handleTabChange('dispatch')}
                  color="#0284c7"
                  icon={Truck}
                  label="Dispatch & Challans"
                />
              )}
            </>
          )}

          {(isTabAllowed('employees') || userHasRole(currentUser, 'Admin') || userHasRole(currentUser, 'HR & Payroll Manager')) && (
            <>
              <div className="sidebar-section-header">Workforce & HR</div>

              {isTabAllowed('employees') && (
                <SidebarNavItem
                  active={activeTab === 'employees'}
                  onClick={() => handleTabChange('employees')}
                  color="#059669"
                  icon={UserCheck}
                  label="Employee Management"
                >
                  <SidebarCountBadge tone="nav-badge-neutral" count={(employees || []).length} />
                </SidebarNavItem>
              )}
            </>
          )}

          {(isTabAllowed('user_management') || isTabAllowed('supabase') || isTabAllowed('doc_settings') || isTabAllowed('changelog') || userHasRole(currentUser, 'Admin')) && (
            <>
              <div className="sidebar-section-header">System Admin</div>

              {isTabAllowed('user_management') && (
                <SidebarNavItem
                  active={activeTab === 'user_management'}
                  onClick={() => handleTabChange('user_management')}
                  color="#475569"
                  icon={Users}
                  label="User Access (RBAC)"
                />
              )}

              {isTabAllowed('supabase') && (
                <SidebarNavItem
                  active={activeTab === 'supabase'}
                  onClick={() => handleTabChange('supabase')}
                  color="#10b981"
                  icon={Database}
                  label="Supabase Connection"
                />
              )}

              {isTabAllowed('doc_settings') && (
                <SidebarNavItem
                  active={activeTab === 'doc_settings'}
                  onClick={() => handleTabChange('doc_settings')}
                  color="#6366f1"
                  icon={SettingsIcon}
                  label="System Settings"
                />
              )}

              {userHasRole(currentUser, 'Admin') && (
                <SidebarNavItem
                  active={activeTab === 'bug_reports'}
                  onClick={() => handleTabChange('bug_reports')}
                  color="#c2410c"
                  icon={Bug}
                  label="Bug Reports"
                >
                  {newBugCount > 0 && (
                    <SidebarCountBadge tone="nav-badge-warning" count={newBugCount} extra="New" />
                  )}
                </SidebarNavItem>
              )}

              {isTabAllowed('changelog') && (
                <SidebarNavItem
                  active={activeTab === 'changelog'}
                  onClick={() => handleTabChange('changelog')}
                  color="#0f766e"
                  icon={ScrollText}
                  label="Changelog"
                  testId="changelog-nav"
                />
              )}

              {userHasRole(currentUser, 'Admin') && (
                <SidebarNavItem
                  active={activeTab === 'audit_logs'}
                  onClick={() => handleTabChange('audit_logs')}
                  color="#ef4444"
                  icon={ShieldAlert}
                  label="System Audit Logs"
                />
              )}
            </>
          )}

        </div>

        <div className="sidebar-bug-wrap">
          {isTabAllowed('my_bug_reports') && (
            <SidebarNavItem
              active={activeTab === 'my_bug_reports'}
              onClick={() => handleTabChange('my_bug_reports')}
              color="#c2410c"
              icon={Bug}
              label="My Bug Reports"
              testId="my-bug-reports-nav"
            />
          )}
          <button
            type="button"
            className="sidebar-scan-btn sidebar-bug-btn"
            onClick={() => setBugReportOpen(true)}
            data-nav-label={`Report a Bug (${bugReportShortcutLabel()})`}
            title={railCollapsed ? undefined : `Report a Bug (${bugReportShortcutLabel()})`}
            aria-label={`Report a Bug (${bugReportShortcutLabel()})`}
            data-testid="report-bug-button"
          >
            <span className="sidebar-scan-btn-inner">
              <span className="sidebar-scan-icon">
                <Bug size={16} aria-hidden="true" />
              </span>
              <span className="nav-label">Report a Bug</span>
            </span>
            <span className="sidebar-scan-kbd">{bugReportShortcutLabel()}</span>
          </button>
        </div>

        <div
          className="sidebar-footer-card"
          data-nav-label={`${currentUser?.name || 'Logged User'} — ${rawRoleNames(currentUser).join(', ') || 'Guest'}`}
        >
          <span className="sidebar-user-mark" aria-hidden="true">
            {(currentUser?.name || 'U').trim().charAt(0) || 'U'}
          </span>
          <div className="sidebar-footer-copy">
            <div style={{ fontWeight: '700', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span className="pulse-dot"></span>
              {currentUser?.name || 'Logged User'}
            </div>
            <div style={{ color: '#64748b', fontSize: '0.72rem', marginTop: '1px' }}>
              Role: <b>{rawRoleNames(currentUser).join(', ') || 'Guest'}</b>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn-secondary"
            onClick={handleLogout}
            data-nav-label="Log out"
            title={railCollapsed ? undefined : 'Logout User Session'}
            aria-label="Logout User Session"
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: '4px' }}
          >
            <LogOut size={16} />
          </button>
        </div>
        <BugReportModal
          open={bugReportOpen}
          onClose={() => setBugReportOpen(false)}
          currentUser={currentUser}
          activeTab={activeTab}
          appVersion={import.meta.env.VITE_SENTRY_RELEASE || (typeof __SENTRY_RELEASE__ === 'string' ? __SENTRY_RELEASE__ : '')}
          onSubmitted={(saved) => {
            logAudit(
              'CREATE',
              'Bug Reports',
              `Reported a bug${saved?.title ? `: ${saved.title}` : ''} on ${saved?.pageUrl || ''}`,
              saved?.id
            );
            window.dispatchEvent(new CustomEvent('bug-reports-changed'));
          }}
        />
        {railCollapsed && navTooltip && typeof document !== 'undefined' && createPortal(
          <div
            className="sidebar-rail-tooltip"
            role="tooltip"
            aria-hidden="true"
            style={{ top: `${navTooltip.top}px`, left: `${navTooltip.left}px` }}
          >
            {navTooltip.label}
          </div>,
          document.body
        )}
      </aside>

      {/* Main Content Area */}
      <div className="main-content">
        {!isOnline && (
          <div className="offline-toast-banner" role="status">
            <AlertTriangle size={15} />
            <span>Offline Mode — Changes will sync when factory Wi-Fi / network is restored.</span>
          </div>
        )}
        <PwaInstallPrompt />
        <div className="header">
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <h1 style={{ fontSize: '1.42rem', fontWeight: '700', lineHeight: 1.25, margin: 0 }}>
              {routeInfo.unknown && 'Page not found'}
              {!routeInfo.unknown && !isTabAllowed(activeTab) && 'Access restricted'}
              {moduleOpen && activeTab === 'dashboard' && 'Executive Operations Dashboard'}
              {moduleOpen && activeTab === 'sales' && 'Sales Management Engine'}
              {moduleOpen && activeTab === 'production_records' && 'Job Production Records & Approval Workflow'}
              {moduleOpen && activeTab === 'job_punching' && (urlParams.view === 'ocns' || urlParams.section === 'ocns' ? 'Order Confirmations (OCN) Register & Amendments' : 'Order Confirmation & Job Punching')}
              {moduleOpen && activeTab === 'orders' && 'Order Management & PO Issuance'}
              {moduleOpen && activeTab === 'job_masters' && 'Job Master Technical Directory & Specs'}
              {moduleOpen && activeTab === 'clients' && 'Client Onboarding & Directory'}
              {moduleOpen && activeTab === 'vendors' && 'Vendor Onboarding & Directory'}
              {moduleOpen && activeTab === 'purchase_orders' && 'Purchase Order Management & Procurement Engine'}
              {moduleOpen && activeTab === 'inventory' && 'Raw Material Inventory, GRN & Quality Control'}
              {moduleOpen && activeTab === 'ink_management' && 'Ink Master Directory, Solid Costing & Stock Management'}
              {moduleOpen && activeTab === 'material_indents' && 'Material Indents Requisitions & Consumable Store'}
              {moduleOpen && activeTab === 'pellet_fuel' && 'Boiler Pellet Fuel Stock & Consumption Management'}
              {moduleOpen && activeTab === 'barcodes' && 'Barcodes'}
              {moduleOpen && activeTab === 'dispatch' && 'Finished Goods Dispatch, Delivery Challan & Quality CoA Hub'}
              {moduleOpen && activeTab === 'user_management' && 'Departmental User Management (RBAC)'}
              {moduleOpen && activeTab === 'cylinders' && 'Rotogravure Cylinder Database'}
              {moduleOpen && activeTab === 'printing_scheduler' && 'Printing Machine Production Scheduler & Time Board'}
              {moduleOpen && activeTab === 'lamination' && 'Solventless Lamination Queue & Roll Operations'}
              {moduleOpen && activeTab === 'supabase' && 'Supabase Cloud Database & API Service'}
              {moduleOpen && activeTab === 'doc_settings' && 'Letterhead Signature & Series Settings'}
              {moduleOpen && activeTab === 'bug_reports' && 'Bug Reports'}
              {moduleOpen && activeTab === 'my_bug_reports' && 'My Bug Reports'}
              {moduleOpen && activeTab === 'changelog' && 'Changelog'}
            </h1>



            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              Samyak International Ltd — Flexible Packaging Manufacturing OS
            </p>
          </div>

          {/* Top Bar Active User & Logout Controls (ACCOUNT / ROLE SWITCHER) */}
          <div data-testid="app-header-user" className="app-header-user-actions">
            {/* Database Health Badge - Concise Icon & Status Dot */}
            <div
              className="header-badge-db"
              onClick={() => runDatabaseHealthCheck()}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '5px',
                padding: '4px 8px',
                borderRadius: '20px',
                cursor: 'pointer',
                minHeight: '32px',
                background: databaseStatus === 'connected' ? '#ecfdf5' : (databaseStatus === 'checking' ? '#fef3c7' : '#fef2f2'),
                color: databaseStatus === 'connected' ? '#047857' : (databaseStatus === 'checking' ? '#b45309' : '#dc2626'),
                border: `1px solid ${databaseStatus === 'connected' ? '#a7f3d0' : (databaseStatus === 'checking' ? '#fde68a' : '#fecaca')}`,
                transition: 'all 0.2s ease',
                flexShrink: 0
              }}
              title={`Database Status: ${databaseStatus.toUpperCase()} (Supabase PostgreSQL). Click to test connection.`}
            >
              <Database size={15} style={{ color: databaseStatus === 'connected' ? '#059669' : (databaseStatus === 'checking' ? '#d97706' : '#dc2626') }} />
              <span style={{
                width: '7px',
                height: '7px',
                borderRadius: '50%',
                backgroundColor: databaseStatus === 'connected' ? '#10b981' : (databaseStatus === 'checking' ? '#f59e0b' : '#ef4444'),
                boxShadow: databaseStatus === 'connected' ? '0 0 6px #10b981' : 'none'
              }} />
            </div>

            {/* PWA Role-Based Notifications Bell */}
            <div
              data-testid="pwa-notifications-bell-desktop"
              className="header-badge-notifications"
              onClick={() => setIsNotificationsOpen(true)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
                gap: '6px',
                padding: '4px 10px',
                borderRadius: '20px',
                cursor: 'pointer',
                minHeight: '32px',
                background: pwaNotificationsData.unreadCount > 0 ? '#eff6ff' : '#f8fafc',
                color: pwaNotificationsData.unreadCount > 0 ? '#1d4ed8' : '#64748b',
                border: `1px solid ${pwaNotificationsData.unreadCount > 0 ? '#bfdbfe' : '#e2e8f0'}`,
                transition: 'all 0.2s ease',
                flexShrink: 0
              }}
              title={`Plant Action Notifications (${pwaNotificationsData.unreadCount} unread). Click to view.`}
            >
              <Bell size={15} style={{ color: pwaNotificationsData.unreadCount > 0 ? '#2563eb' : '#64748b' }} />
              {pwaNotificationsData.unreadCount > 0 ? (
                <span
                  data-testid="pwa-notifications-badge-desktop"
                  style={{
                    background: '#dc2626',
                    color: '#ffffff',
                    fontSize: '0.68rem',
                    fontWeight: '800',
                    padding: '1px 6px',
                    borderRadius: '999px',
                    lineHeight: '1.2'
                  }}
                >
                  {pwaNotificationsData.unreadCount}
                </span>
              ) : (
                <span style={{ fontSize: '0.74rem', fontWeight: '600', color: '#64748b' }}>
                  Alerts
                </span>
              )}
            </div>

            <WeighingScaleWidget />
            <div
              data-testid="active-user-control"
              className="active-user-control"
              title={`Active User: ${currentUser?.email || currentUser?.name || 'Select User'}`}
            >
              <UserCheck size={15} style={{ color: 'var(--primary-brand)', flexShrink: 0 }} />
              <span className="active-user-prefix" style={{ color: 'var(--text-muted)', fontWeight: '500' }}>Active User:</span>
              {canSwitchActiveUser ? (
                <SearchableSelect
                  id="active-user-switch"
                  className="active-user-switch-select"
                  triggerStyle={{
                    border: 'none',
                    background: 'transparent',
                    fontWeight: '600',
                    color: 'var(--text-primary)',
                    padding: '2px 22px 2px 2px',
                    minHeight: '26px'
                  }}
                  value={currentUser?.id || ''}
                  options={activeUserOptions}
                  onChange={e => {
                    const selectedId = e.target.value;
                    const selectedUser = activeUsersList.find(u => String(u.id) === String(selectedId))
                      || (String(sessionProfile?.id) === String(selectedId) ? sessionProfile : null);
                    const choice = chooseActiveUser(sessionProfile, selectedUser);
                    if (!choice.ok || !choice.user) return;
                    setCurrentUser(choice.user);
                    try {
                      if (choice.clearPreview) sessionStorage.removeItem(ACTIVE_USER_PREVIEW_KEY);
                      else sessionStorage.setItem(ACTIVE_USER_PREVIEW_KEY, JSON.stringify(choice.user));
                    } catch (err) { /* storage can be blocked */ }
                  }}
                />
              ) : (
                <span data-testid="active-user-label" className="active-user-readonly-label" style={{ fontWeight: '600', color: 'var(--text-primary)', padding: '2px 4px' }}>
                  {activeUserReadonlyLabel(currentUser)}
                </span>
              )}
            </div>

            <button className="btn-signout" onClick={handleLogout} title="Sign Out of Session">
              <LogOut size={15} /> <span className="btn-signout-text">Sign Out</span>
            </button>
          </div>
        </div>

        {/* Database Disconnected / Read-Only Banner */}
        {databaseStatus !== 'connected' && (
          <div style={{
            background: '#fef2f2',
            border: '1px solid #fecaca',
            borderRadius: '8px',
            padding: '12px 18px',
            margin: '0 0 16px 0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            boxShadow: '0 2px 4px rgba(239, 68, 68, 0.08)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <AlertTriangle size={20} style={{ color: '#dc2626', flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: '700', color: '#991b1b', fontSize: '0.9rem' }}>
                  DATABASE DISCONNECTED / READ-ONLY MODE
                </div>
                <div style={{ color: '#b91c1c', fontSize: '0.8rem', marginTop: '2px' }}>
                  Supabase PostgreSQL connection is unavailable. All write operations, forms, and updates are disabled to prevent data corruption.
                  {databaseErrorMessage && ` (${databaseErrorMessage})`}
                </div>
              </div>
            </div>
            <button
              onClick={() => runDatabaseHealthCheck()}
              style={{
                background: '#dc2626',
                color: '#ffffff',
                border: 'none',
                borderRadius: '6px',
                padding: '6px 14px',
                fontWeight: '700',
                fontSize: '0.8rem',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <RefreshCw size={14} className={databaseStatus === 'checking' ? 'spin' : ''} />
              {databaseStatus === 'checking' ? 'Testing...' : 'Retry Connection'}
            </button>
          </div>
        )}

        {routeInfo.unknown && (
          <div className="glass-panel" data-screen="not-found" style={{ padding: '40px', textAlign: 'center', margin: '20px 0' }}>
            <h2 style={{ fontSize: '1.3rem', fontWeight: '700' }}>This page is not in the ERP</h2>
            <p style={{ color: '#64748b', fontSize: '0.9rem', marginTop: '8px' }}>
              The address stays in the browser so the link can be checked. Nothing was redirected to the dashboard.
            </p>
            <button className="btn-primary" style={{ marginTop: '16px' }} onClick={() => handleTabChange('dashboard')}>
              Go to dashboard
            </button>
          </div>
        )}

        {!routeInfo.unknown && !isTabAllowed(activeTab) && (
          <div className="glass-panel" data-screen="forbidden" style={{ padding: '40px', textAlign: 'center', background: '#fffbeb', border: '1px solid #fde68a', margin: '20px 0' }}>
            {/* LockIcon, not window.Lock. The Web Locks API throws Illegal constructor when rendered as a component. */}
            <LockIcon size={48} style={{ color: '#d97706', marginBottom: '12px' }} />
            <h3 style={{ fontSize: '1.2rem', fontWeight: '700', color: '#b45309' }}>
              Module Access Restricted for Role ({rawRoleNames(currentUser).join(', ') || 'Guest'})
            </h3>
            <p style={{ color: '#92400e', fontSize: '0.85rem', marginTop: '6px', maxWidth: '500px', margin: '6px auto 16px auto' }}>
              Your assigned roles <b>{rawRoleNames(currentUser).join(', ') || 'Guest'}</b> have not been granted permission to view this module in the RBAC permissions matrix.
            </p>
            <button className="btn-primary" onClick={() => handleTabChange(firstAllowedModule(rolePermissions, assignedRolesOf(currentUser)))}>
              Open your workspace
            </button>
          </div>
        )}

        {/* TAB 1: EXECUTIVE DASHBOARD / OPERATOR DASHBOARD */}
        {moduleOpen && activeTab === 'dashboard' && hasOnlyRole(currentUser, 'Printing Operator') ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div className="glass-panel" style={{ padding: '20px', background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', color: '#ffffff', borderRadius: '12px' }}>
              <h2 style={{ fontSize: '1.35rem', fontWeight: '900', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Printer size={24} /> Printing Operator Station & Ready Queue
              </h2>
              <p style={{ opacity: 0.9, fontSize: '0.88rem', marginTop: '4px' }}>
                Welcome, {currentUser?.name || 'Printing Operator'}. Live press jobs, specifications, and execution queue.
              </p>
            </div>
            <ProductionScheduler
              orders={orders}
              inventory={inventory}
              inventoryRolls={inventoryRolls}
              machines={machines}
              schedules={schedules}
              jobMasters={jobMasters}
              cylinders={cylinders}
              inks={inks}
              productionRecords={productionRecords}
              sfgGoods={sfgGoods}
              deliveryChallans={deliveryChallans}
              dispatchShipments={dispatchShipments}
              orderCloseSettings={orderCloseSettings}
              currentUser={currentUser}
              extraPrintPercent={extraPrintPercent}
              initialPressQueueOrder={pressQueueOrder}
              initialPressMachineAssignments={pressMachineAssignments}
              initialPressActiveRunningJob={pressActiveRunningJob}
              onSaveMachine={handleSaveMachine}
              onUpdateMachine={handleUpdateMachine}
              onDeleteMachine={handleDeleteMachine}
              onSaveSchedule={handleSaveSchedule}
              onDeleteSchedule={handleDeleteSchedule}
              onUpdateOrder={handleUpdateOrder}
              onUpdateJobMaster={handleUpdateJobMaster}
              onStartJob={handleStartPrintingJob}
              onHoldJob={handleHoldPrintingJob}
              onRestartHeldJob={handleRestartHeldPrint}
              canHoldPrint={canHoldPrintJob(currentUser, rolePermissions)}
              onEndJob={handleEndPrintingJob}
              onAddRoll={handleAddRoll}
              onSaveInventoryItem={handleSaveInventoryItem}
              onReorderQueue={handleReorderQueue}
              onMachineAssignmentChange={handleMachineAssignmentsChange}
              onSavePrintProgress={handleSavePrintProgress}
              onActiveRunningJobChange={handleActiveRunningJobChange}
              canViewPrintAnalytics={canViewPrintRunAnalytics(currentUser, rolePermissions)}
            />
          </div>
        ) : moduleOpen && activeTab === 'dashboard' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', width: '100%', maxWidth: '100%', minWidth: 0 }}>
            {/* Metrics Overview Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '18px', width: '100%', maxWidth: '100%', minWidth: 0 }}>
              <div className="glass-card stats-card" style={{ cursor: 'pointer' }} onClick={() => handleTabChange('orders')}>
                <span className="stats-title">Active Orders</span>
                <span className="stats-value">{(orders || []).length}</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Total Qty: {(orders || []).reduce((a, b) => a + (b.orderQtyKg || 0), 0).toLocaleString()} kg
                </span>
              </div>

              <div className={`glass-card stats-card ${delayedOrdersCount > 0 ? 'card-alert-highlight' : ''}`} style={{ cursor: 'pointer' }} onClick={() => handleTabChange('orders')}>
                <span className="stats-title" style={{ color: delayedOrdersCount > 0 ? '#dc2626' : '' }}>Delayed Orders (Red)</span>
                <span className="stats-value" style={delayedOrdersCount > 0 ? { color: '#dc2626' } : {}}>
                  {delayedOrdersCount}
                </span>
                <span style={{ fontSize: '0.8rem', color: '#dc2626' }}>
                  Action required in Order Management
                </span>
              </div>

              <div className="glass-card stats-card" style={{ cursor: 'pointer' }} onClick={() => handleTabChange('inventory')}>
                <span className="stats-title">Available Film Stock</span>
                <span className="stats-value">
                  {(inventory || []).reduce((a, b) => a + (parseFloat(b.availableQtyKg) || 0), 0).toLocaleString()} <span style={{ fontSize: '1rem' }}>kg</span>
                </span>
                <span style={{ fontSize: '0.8rem', color: 'var(--success)' }}>Across {(inventory || []).length} film grades</span>
              </div>

              {/* Average Ink Cost (100% Solid Equivalent) Card */}
              {canSeeInkCosting(currentUser) && (
                <div className="glass-card stats-card" style={{ cursor: 'pointer', borderLeft: '4px solid #6366f1' }} onClick={() => handleTabChange('ink_management')}>
                  <span className="stats-title" style={{ color: '#4f46e5', fontWeight: '700' }}>Avg Ink Cost (100% Solid Eq.)</span>
                  <span className="stats-value" style={{ color: '#4f46e5', fontSize: '1.5rem', fontWeight: '800' }}>
                    ₹ {Number(avgSolidEqInkCost || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)' }}>/ kg</span>
                  </span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    Based on solid content % across {(inks || []).length} active ink{(inks || []).length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              {/* RBAC Protected Total Stock Purchase Valuation Card */}
              {(isTabAllowed('inventory') || userHasRole(currentUser, 'Admin') || userHasRole(currentUser, 'Plant Manager')) && (
                <div className="glass-card stats-card" style={{ cursor: 'pointer', borderLeft: '4px solid #047857' }} onClick={() => handleTabChange('inventory')}>
                  <span className="stats-title" style={{ color: '#047857', fontWeight: '700' }}>Total Stock Purchase Valuation</span>
                  <span className="stats-value" style={{ color: '#047857', fontSize: '1.5rem', fontWeight: '800' }}>
                    ₹ {(inventory || []).reduce((sum, item) => sum + ((!canSeeInkCosting(currentUser) && isInkCostItem(item)) ? 0 : ((parseFloat(item.availableQtyKg) || 0) * (parseFloat(item.unitPrice || item.purchaseRatePerKg) || 0))), 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Valuation across {(inventory || []).length} active inventory items
                  </span>
                </div>
              )}

              <div className="glass-card stats-card" style={{ cursor: 'pointer' }} onClick={() => handleTabChange('vendors')}>
                <span className="stats-title">Onboarded Vendors</span>
                <span className="stats-value">{(vendors || []).length}</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>GSTIN Verified Suppliers</span>
              </div>

              <div className="glass-card stats-card" style={{ cursor: 'pointer' }} onClick={() => handleTabChange('clients')}>
                <span className="stats-title">Client Directory</span>
                <span className="stats-value">{(clients || []).length}</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Registered Buyers</span>
              </div>

              <div className="glass-card stats-card" style={{ cursor: 'pointer' }} onClick={() => handleTabChange('scrap_analytics')} title="Click to view detailed Scrap & Wastage Analysis">
                <span className="stats-title">Average Scrap %</span>
                <span className="stats-value">
                  {scrapMetrics.formattedAvg}
                </span>
                <span style={{
                  fontSize: '0.8rem',
                  fontWeight: '700',
                  color: scrapMetrics.momDirection === 'up' ? '#dc2626' : (scrapMetrics.momDirection === 'down' ? '#059669' : 'var(--text-secondary)'),
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}>
                  {scrapMetrics.subText}
                </span>
              </div>
            </div>

            {/* Consolidated Executive Operational Warnings & Action Center */}
            <ExecutiveAlertsSection
              delayedOrders={delayedOrders}
              delayedOrdersCount={delayedOrdersCount}
              printingDeadlineReminders={printingDeadlineReminders}
              deadlineSummary={deadlineSummary}
              printingLeadDays={printingLeadDays}
              lowStockInks={lowStockInks}
              canPlanPrinting={isTabAllowed('printing_scheduler')}
              canManageDeadline={canManageOrderDeadline(currentUser)}
              onNavigateTab={(tab, params) => handleTabChange(tab, params || {})}
            />


            {/* Quick Actions & Recent Orders Split */}
            <div className="dashboard-orders-shortcuts-split">
              {/* Recent Orders Overview Table */}
              <div className="glass-panel" style={{ padding: '24px', minWidth: 0, maxWidth: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
                  <h3 style={{ fontSize: '1.1rem', fontWeight: '600' }}>Recent Active Orders & Target Deadlines</h3>
                  <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem' }} onClick={() => handleTabChange('orders')}>
                    View All Orders
                  </button>
                </div>

                <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch', maxWidth: '100%', width: '100%' }}>
                  <table className="data-table" style={{ width: '100%', minWidth: '600px' }}>
                    <thead>
                      <tr>
                        <th>Order ID</th>
                        <th>Job Name</th>
                        <th>Substrate Structure</th>
                        <th>Target Date</th>
                        <th>Production / SFG Stage</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(orders || []).map(o => {
                        if (!o) return null;
                        const statusInfo = getOrderStatusInfo(o);
                        const stageInfo = getOrderStageInfo(o, sfgGoods, productionRecords, {
                          challans: deliveryChallans,
                          shipments: dispatchShipments,
                          settings: orderCloseSettings,
                          jobMasters
                        });
                        const isOverdue = statusInfo.isOverdue;
                        const isNearing = statusInfo.isNearingDeadline;
                        // Derive substrate structure from the matching Job Master's layers, fallback to order.structure
                        const oJobName = String(o.jobName || '').toLowerCase().trim();
                        const matchedJM = (jobMasters || []).find(j =>
                          j && String(j.jobName || '').toLowerCase().trim() === oJobName
                        );
                        const substrateDisplay = matchedJM && matchedJM.layers && matchedJM.layers.length > 0
                          ? matchedJM.layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ')
                          : (o.structure || '—');
                        return (
                          <tr key={o.id} className={isOverdue ? 'row-delayed-highlight' : (isNearing ? 'row-nearing-highlight' : '')}>
                            <td style={{ fontWeight: '700', color: isOverdue ? '#dc2626' : (isNearing ? '#b45309' : 'var(--primary-brand)') }}>{o.id}</td>
                            <td style={{ fontWeight: '600' }}>{o.jobName}</td>
                            <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{substrateDisplay}</td>
                            <td style={{ color: isOverdue ? '#dc2626' : (isNearing ? '#b45309' : 'inherit'), fontWeight: (isOverdue || isNearing) ? '700' : 'normal' }}>
                              {o.targetDeliveryDate}
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                                <span
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    fontSize: '0.74rem',
                                    fontWeight: '800',
                                    whiteSpace: 'nowrap',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    ...stageInfo.badgeStyle
                                  }}
                                  title={`Current Stage: ${stageInfo.stage}`}
                                >
                                  {stageInfo.stageLabel}
                                </span>
                                {stageInfo.fgAvailableKg > 0 && (
                                  <span style={{ fontSize: '0.7rem', color: '#6d28d9', fontWeight: '700' }}>
                                    Ready for dispatch: {stageInfo.fgAvailableKg.toFixed(0)} kg
                                  </span>
                                )}
                              </div>
                            </td>
                            <td>
                              {isOverdue ? (
                                <span className="badge-delayed-tag">DELAYED</span>
                              ) : isNearing ? (
                                <span className="badge-delayed-tag" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }}>
                                  NEARING DEADLINE
                                </span>
                              ) : (
                                <span className="badge badge-us">{o.status}</span>
                              )}
                              {printingDeadlineReminders.some((item) => item.order.id === o.id) && (
                                <div style={{ marginTop: '6px' }}>
                                  <span className="badge-delayed-tag" style={{
                                    background: printingDeadlineReminders.find((item) => item.order.id === o.id)?.assessment.stage === 'overdue' ? '#fee2e2' : '#fff7ed',
                                    color: printingDeadlineReminders.find((item) => item.order.id === o.id)?.assessment.stage === 'overdue' ? '#991b1b' : '#c2410c',
                                    border: '1px solid #fdba74',
                                  }}>
                                    {printingDeadlineReminders.find((item) => item.order.id === o.id)?.assessment.stage === 'overdue' ? 'OVERDUE · PRINT NOT STARTED' : 'DUE BEFORE PRINTING'}
                                  </span>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Plant Quick Shortcuts Panel */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', minWidth: 0, maxWidth: '100%', width: '100%' }}>
                <div className="glass-card" style={{ minWidth: 0, maxWidth: '100%' }}>
                  <h3 style={{ fontSize: '1rem', fontWeight: '600', marginBottom: '12px' }}>⚙️ Plant Quick Shortcuts</h3>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('job_punching', { view: 'form' })}>
                      <Calculator size={16} style={{ color: 'var(--primary-brand)', flexShrink: 0 }} /> <span>Job Punching & Costing</span>
                    </button>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('job_punching', { view: 'ocns' })}>
                      <FileCheck size={16} style={{ color: '#2563eb', flexShrink: 0 }} /> <span>Saved OCNs Register ({ocns?.length || 0})</span>
                    </button>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('orders')}>
                      <ShoppingBag size={16} style={{ color: '#059669', flexShrink: 0 }} /> <span>Issue Bulk Purchase Orders (POs)</span>
                    </button>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('job_datasheet')}>
                      <FileSpreadsheet size={16} style={{ color: '#7c3aed', flexShrink: 0 }} /> <span>Actual Consumption & Pre/Post Costing</span>
                    </button>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('inventory')}>
                      <FileCheck size={16} style={{ color: '#d97706', flexShrink: 0 }} /> <span>Inward GRN & QC Approval</span>
                    </button>
                    <button className="btn-secondary" style={{ justifyContent: 'flex-start', width: '100%', whiteSpace: 'normal', textAlign: 'left', wordBreak: 'break-word' }} onClick={() => handleTabChange('clients')}>
                      <Briefcase size={16} style={{ color: '#2563eb', flexShrink: 0 }} /> <span>View Client Directory & Cylinders</span>
                    </button>
                  </div>
                </div>

                {/* Stock Level Quick Summary */}
                <div className="glass-card" style={{ minWidth: 0, maxWidth: '100%' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                    <h3 style={{ fontSize: '1rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
                      📦 Low Stock Warning
                    </h3>
                    <button className="btn-secondary" style={{ padding: '4px 8px', fontSize: '0.75rem', flexShrink: 0 }} onClick={() => handleTabChange('inventory')}>
                      Manage Inventory
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {(inventory || []).filter(i => {
                      // Only show items that have an explicit reorder level set AND are below it
                      const avail = i.availableQtyKg || 0;
                      const reorder = i.reorderLevelKg;
                      return reorder != null && reorder > 0 && avail <= reorder;
                    }).length === 0 ? (
                      <div style={{ fontSize: '0.85rem', color: '#059669', padding: '10px', background: '#ecfdf5', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                        ✓ All raw material items are above reorder threshold.
                      </div>
                    ) : (
                      (inventory || []).filter(i => {
                        const avail = i.availableQtyKg || 0;
                        const reorder = i.reorderLevelKg;
                        return reorder != null && reorder > 0 && avail <= reorder;
                      }).map(i => {
                        const category = i.category || 'Film Substrates';
                        const isFilm = category === 'Film Substrates' || category === 'Film' || category === 'Lamination Films' || Boolean(!i.category && i.filmType && FILM_DENSITIES[i.filmType]);
                        const unitStr = i.unit && i.unit !== '-' ? i.unit : (isFilm ? 'kg' : 'Pcs');
                        const displayName = i.itemName ||
                          (isFilm && i.filmType ? [i.filmType, (i.micron && i.micron !== '-') ? `${i.micron}µ` : ''].filter(Boolean).join(' ') : (i.filmType || `${category} Item`));

                        // Badge logic: Only film items with valid numeric micron show micron badge; other items show category/product type badge
                        const hasValidMicron = isFilm && i.micron && i.micron !== '-' && !isNaN(Number(i.micron));

                        // Render item-type specific specifications
                        const renderSpecs = () => {
                          if (isFilm) {
                            return (
                              <>
                                {i.filmType && <>Substrate: <strong>{i.filmType}</strong></>}
                                {i.widthMm && i.widthMm !== '-' ? <>{i.filmType ? ' | ' : ''}Width: <strong>{i.widthMm}mm</strong></> : null}
                              </>
                            );
                          }

                          // Doctor Blades & Wipers
                          if (category === 'Doctor Blades & Wipers' || category === 'Doctor Blades' || (i.itemName && i.itemName.toLowerCase().includes('blade'))) {
                            const gradeVal = i.grade || (i.filmType && i.filmType !== category && i.filmType !== 'PET' ? i.filmType : '');
                            const dimVal = i.dimensions || (i.widthMm && i.widthMm !== '-' ? `${i.widthMm}mm` : '');
                            return (
                              <>
                                {gradeVal && <>Grade: <strong>{gradeVal}</strong></>}
                                {dimVal && <>{gradeVal ? ' | ' : ''}Size: <strong>{dimVal}</strong></>}
                                {!gradeVal && !dimVal && <>Category: <strong>Doctor Blades</strong></>}
                              </>
                            );
                          }

                          // Printing Inks & Toners
                          if (category === 'Printing Inks & Toners' || category === 'Printing Inks' || category === 'Inks & Solvents' || (i.itemName && i.itemName.toLowerCase().includes('ink'))) {
                            const shadeVal = i.shade || i.subType || i.grade || (i.filmType && i.filmType !== category && i.filmType !== 'PET' ? i.filmType : '');
                            return (
                              <>
                                {shadeVal ? <>Shade: <strong>{shadeVal}</strong></> : <>Category: <strong>Printing Inks</strong></>}
                              </>
                            );
                          }

                          // Chemicals & Solvents
                          if (category === 'Chemicals & Solvents' || category === 'Solvents' || (i.itemName && (i.itemName.toLowerCase().includes('solvent') || i.itemName.toLowerCase().includes('acetate')))) {
                            const typeVal = i.subType || i.grade || (i.filmType && i.filmType !== category && i.filmType !== 'PET' ? i.filmType : '');
                            return (
                              <>
                                {typeVal ? <>Type: <strong>{typeVal}</strong></> : <>Category: <strong>Solvents</strong></>}
                              </>
                            );
                          }

                          // Adhesives & Hardener
                          if (category === 'Adhesives & Hardener' || category === 'Adhesives' || category === 'Lamination Adhesives' || (i.itemName && i.itemName.toLowerCase().includes('adhesive'))) {
                            const typeVal = i.subType || i.grade || (i.filmType && i.filmType !== category && i.filmType !== 'PET' ? i.filmType : '');
                            return (
                              <>
                                {typeVal ? <>Type: <strong>{typeVal}</strong></> : <>Category: <strong>Adhesives</strong></>}
                              </>
                            );
                          }

                          // Fallback for all other items (Rollers, Spares, Tapes, PPE, Packaging, etc.)
                          const specVal = i.dimensions || (i.widthMm && i.widthMm !== '-' ? `${i.widthMm}mm` : '');
                          const subVal = i.subType || i.grade || (i.filmType && i.filmType !== category && i.filmType !== 'PET' ? i.filmType : '');
                          return (
                            <>
                              <span>Category: <strong>{category}</strong></span>
                              {subVal && <span> | Type: <strong>{subVal}</strong></span>}
                              {specVal && <span> | Size: <strong>{specVal}</strong></span>}
                            </>
                          );
                        };

                        return (
                          <div key={i.id} style={{ display: 'flex', flexDirection: 'column', gap: '4px', padding: '10px 12px', background: '#fef2f2', borderRadius: '6px', border: '1px solid #fecaca', minWidth: 0, maxWidth: '100%' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                              <span style={{ fontWeight: '700', fontSize: '0.9rem', color: '#991b1b', wordBreak: 'break-word' }}>
                                {displayName}
                              </span>
                              {hasValidMicron ? (
                                <span style={{ fontSize: '0.75rem', fontWeight: '700', background: '#dc2626', color: '#ffffff', padding: '2px 6px', borderRadius: '4px', flexShrink: 0 }}>
                                  {i.micron} µ
                                </span>
                              ) : (
                                <span style={{ fontSize: '0.7rem', fontWeight: '700', background: '#fee2e2', color: '#991b1b', border: '1px solid #fca5a5', padding: '2px 8px', borderRadius: '4px', flexShrink: 0 }}>
                                  {category}
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', marginTop: '2px', flexWrap: 'wrap', gap: '6px' }}>
                              <span style={{ color: '#475569', wordBreak: 'break-word' }}>
                                {renderSpecs()}
                              </span>
                              <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                                <span style={{ color: '#b91c1c', fontWeight: '800' }}>
                                  Avail: {(i.availableQtyKg ?? 0).toLocaleString()} {unitStr}
                                </span>
                                {i.allocatedQtyKg > 0 && (
                                  <span style={{ color: '#64748b', fontSize: '0.75rem' }}>
                                    (Alloc: {i.allocatedQtyKg} {unitStr})
                                  </span>
                                )}
                                {/* Only show Min when a real reorder level exists */}
                                {i.reorderLevelKg != null && i.reorderLevelKg > 0 && (
                                  <span style={{ color: '#94a3b8', fontSize: '0.75rem' }}>
                                    [Min: {i.reorderLevelKg} {unitStr}]
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB: SALES MANAGEMENT & QUOTATION ENGINE */}
        {moduleOpen && activeTab === 'sales' && (
          <SalesManagement
            urlParams={urlParams}
            orders={orders}
            clients={clients}
            jobMasters={jobMasters}
            cylinders={cylinders}
            inks={inks}
            currentUser={currentUser}
            userRole={currentUser?.role}
            onAddOrder={handleAddOrder}
            onAddJobMaster={handleAddJobMaster}
            onAddClient={handleAddClient}
            onAddCylinder={handleAddCylinder}
            onSaveOcn={handleSaveOcn}
            onLogAudit={logAudit}
          />
        )}

        {/* TAB: PRODUCTION RECORDS & APPROVAL FLOW */}
        {moduleOpen && activeTab === 'production_records' && !['job-data-sheets', 'sheet', 'sheet-new'].includes(routeInfo.section) && (
          <ProductionRecordManagement
            urlParams={urlParams}
            productionRecords={productionRecords}
            orders={orders}
            inventory={inventory}
            inventoryRolls={inventoryRolls}
            sfgGoods={sfgGoods}
            dispatchShipments={dispatchShipments}
            deliveryChallans={deliveryChallans}
            orderCloseSettings={orderCloseSettings}
            jobMasters={jobMasters}
            cylinders={cylinders}
            inks={inks}
            machines={machines}
            currentUser={currentUser}
            storeIssueTransactions={storeIssueTransactions}
            onSaveProductionRecord={handleSaveProductionRecord}
            onRecordCorrected={handleProductionRecordCorrected}
            onSaveSFGGood={handleSaveSFGGood}
            onApproveProductionRecord={handleApproveProductionRecord}
            onUpdateJobMaster={handleUpdateJobMaster}
            onUpdateCylinder={handleUpdateCylinder}
            onAddRoll={handleAddRoll}
            extraPrintPercent={extraPrintPercent}
            wastageAllowances={wastageAllowances}
            gsmTolerancePct={laminationAdhesiveSettings.gsmVarianceTolerancePct}
          />
        )}

        {moduleOpen && activeTab === 'production_records' && ['job-data-sheets', 'sheet', 'sheet-new'].includes(routeInfo.section) && (
          <JobDataSheet
            urlParams={urlParams}
            orders={orders}
            jobDataSheets={jobDataSheets}
            jobMasters={jobMasters}
            sfgGoods={sfgGoods}
            extraPrintPercent={extraPrintPercent}
            currentUser={currentUser}
            onSaveJobDataSheet={handleAddJobDataSheet}
            onDeleteJobDataSheet={handleDeleteJobDataSheet}
          />
        )}

        {/* TAB: CLIENTS */}
        {moduleOpen && activeTab === 'clients' && (
          <ClientManagement
            urlParams={urlParams}
            clients={clients}
            orders={orders}
            cylinders={cylinders}
            inks={inks}
            jobMasters={jobMasters}
            onAddClient={handleAddClient}
            onUpdateClient={handleUpdateClient}
            onDeleteClient={handleDeleteClient}
          />
        )}

        {/* TAB: JOB MASTER DIRECTORY */}
        {moduleOpen && activeTab === 'job_masters' && (
          <JobMasterDirectory
            urlParams={urlParams}
            jobMasters={jobMasters}
            orders={orders}
            cylinders={cylinders}
            inks={inks}
            productionRecords={productionRecords}
            machines={machines}
            currentUser={currentUser}
            onAddJobMaster={handleAddJobMaster}
            onBatchAddJobMasters={handleBatchAddJobMasters}
            onUpdateJobMaster={handleUpdateJobMaster}
            onDeleteJobMaster={handleDeleteJobMaster}
            onAddCylinder={handleAddCylinder}
            onBatchAddCylinders={handleBatchAddCylinders}
            onUpdateCylinder={handleUpdateCylinder}
            onLinkCylinderToJobMaster={handleLinkCylinderToJobMaster}
            onCreateAndLinkPair={handleCreateAndLinkPair}
            onPunchOrderFromJobMaster={handlePunchOrderFromJobMaster}
            onOpenJobCardModal={handlePunchOrderFromJobMaster}
          />
        )}


        {/* TAB 1: JOB PUNCHING & PRE-COSTING */}
        {moduleOpen && activeTab === 'job_punching' && (
          <JobPunchingForm
            key={selectedJobMasterForPunch?.id || urlParams.jobMasterId || (urlParams.view === 'ocns' || urlParams.section === 'ocns' ? 'ocns' : 'punch')}
            onSaveOrder={handleAddOrder}
            onNavigateToDashboard={() => handleTabChange('dashboard')}
            initialJobMasterData={selectedJobMasterForPunch || (jobMasters || []).find((job) => String(job.id) === String(urlParams.jobMasterId)) || null}
            clients={clients}
            jobMasters={jobMasters}
            orders={orders}
            ocns={ocns}
            onSaveOcn={handleSaveOcn}
            onSaveOcnAmendment={handleSaveOcnAmendment}
            onRefreshOcns={async () => {
              const data = await fetchOrderConfirmations();
              if (!Array.isArray(data)) return;
              const clean = recordsAfterDataLoad(data);
              setOcns(clean);
              safeLocalStorageSet('samyak_cache_order_confirmations', clean);
            }}
            urlParams={urlParams}
            activeUsername={currentUser?.username || currentUser?.name || sessionProfile?.username || 'Staff'}
          />
        )}

        {/* TAB 2: ORDER MANAGEMENT */}
        {moduleOpen && activeTab === 'orders' && (
          <OrderManagement
            urlParams={urlParams}
            orders={orders}
            clients={clients}
            vendors={vendors}
            inventory={inventory}
            grns={grns}
            purchaseOrders={purchaseOrders}
            onSavePurchaseOrder={handleSavePurchaseOrder}
            onSaveConsolidatedPoWithIndent={handleSaveConsolidatedPoWithIndent}
            jobMasters={jobMasters}
            cylinders={cylinders}
            inks={inks}
            currentUser={currentUser}
            productionRecords={productionRecords}
            sfgGoods={sfgGoods}
            deliveryChallans={deliveryChallans}
            dispatchShipments={dispatchShipments}
            onUpdateOrder={handleUpdateOrder}
            onDeleteOrder={handleDeleteOrder}
            onUpdateCylinder={handleUpdateCylinder}
            onAddGRN={handleAddGRN}
            onNavigateToPunching={(params) => handleTabChange('job_punching', params || {})}
            onNavigateToProductionRecords={() => handleTabChange('production_records')}
            orderCloseSettings={orderCloseSettings}
            onSaveOrderCloseSettings={handleSaveOrderCloseSettings}
            onManualCloseOrder={handleManualCloseOrder}
            onManualReopenOrder={handleManualReopenOrder}
            canPlanPrinting={isTabAllowed('printing_scheduler')}
            onPlanPrinting={(order) => handleTabChange('printing_scheduler', { section: 'job', orderId: order.id })}
            onOrderDeadlineSaved={handleOrderDeadlineSaved}
            printingLeadDays={printingLeadDays}
            extraPrintPercent={extraPrintPercent}
            stockReservationEnabled={stockReservationEnabled}
            reminderContext={printingDeadlineContext}
            printingDeadlineSummary={deadlineSummary}
            inventoryRolls={inventoryRolls}
            storeIssueTransactions={storeIssueTransactions}
          />
        )}

        {/* TAB 5: VENDOR MANAGEMENT */}
        {moduleOpen && activeTab === 'vendors' && (
          <VendorManagement
            urlParams={urlParams}
            vendors={vendors}
            orders={orders}
            onAddVendor={handleAddVendor}
            onUpdateVendor={handleAddVendor}
            onDeleteVendor={handleDeleteVendor}
          />
        )}

        {/* TAB: PURCHASE ORDER MANAGEMENT */}
        {moduleOpen && activeTab === 'purchase_orders' && (
          <PurchaseOrderManagement
            urlParams={urlParams}
            purchaseOrders={purchaseOrders}
            onAddPurchaseOrder={handleSavePurchaseOrder}
            onUpdatePurchaseOrder={handleUpdatePurchaseOrder}
            onDeletePurchaseOrder={handleDeletePurchaseOrder}
            inventory={inventory}
            vendors={vendors}
            grns={grns}
            orders={orders}
            onUpdateOrder={handleUpdateOrder}
            currentUser={currentUser}
            onAddGRN={handleAddGRN}
            onUpdateGRN={handleUpdateGRN}
            onSaveInventoryItem={handleSaveInventoryItem}
            onUpdateInventory={handleUpdateInventory}
            onUpdateInventoryRolls={handleUpdateInventoryRolls}
            stockReservationEnabled={stockReservationEnabled}
          />
        )}

        {/* TAB 6: INVENTORY, GRN & QC */}
        {moduleOpen && activeTab === 'stock_count_corrections' && (
          <StockCountCorrections />
        )}

        {moduleOpen && activeTab === 'inventory' && (
          <InventoryManagement
            urlParams={urlParams}
            inventory={inventory}
            grns={grns}
            vendors={vendors}
            orders={orders}
            purchaseOrders={purchaseOrders}
            indents={indents}
            inks={inks}
            jobMasters={jobMasters}
            clients={clients}
            machines={machines}
            currentUser={currentUser}
            users={users}
            productionRecords={productionRecords}
            storeIssueTransactions={storeIssueTransactions}
            onStoreIssueReturn={handleStoreIssueReturn}
            onAddGRN={handleAddGRN}
            onUpdateGRN={handleUpdateGRN}
            onUpdateInventory={handleUpdateInventory}
            onSaveInventoryItem={handleSaveInventoryItem}
            onDeleteInventoryItem={handleDeleteInventoryItem}
            onArchiveInventoryItems={handleArchiveInventoryItems}
            onReactivateInventoryItems={handleReactivateInventoryItems}
            onWriteOffInventoryItems={handleWriteOffInventoryItems}
            onAddVendor={handleAddVendor}
            inventoryRolls={inventoryRolls}
            dispatchShipments={dispatchShipments}
            cylinders={cylinders}
            inks={inks}
            onUpdateCylinder={handleUpdateCylinder}
            onUpdateOrder={handleUpdateOrder}
            onAddRoll={handleAddRoll}
            onUpdateRoll={handleUpdateRoll}
            onUpdateInventoryRolls={handleUpdateInventoryRolls}
            onPatchInventoryRoll={handlePatchInventoryRollAvailability}
            onSaveSFGGood={handleSaveSFGGood}
            sfgGoods={sfgGoods}
            onInwardQcDeleted={handleInwardQcDeleted}
            onAddDispatchShipment={handleAddDispatchShipment}
            onSaveProductionRecord={handleSaveProductionRecord}
            canDirectSlit={roleHasModule(rolePermissions, assignedRolesOf(currentUser), 'direct_slitting')}
            canOverrideDirectSlit={assignedRolesOf(currentUser).some((role) => role === 'Admin' || role === 'Plant Manager')}
            canReverseDirectSlit={assignedRolesOf(currentUser).some((role) => role === 'Admin' || role === 'Plant Manager' || role === 'Store Manager')}
            onDirectSlitRefresh={async () => {
              const [items, rolls] = await Promise.all([
                fetchInventory().catch(() => null),
                fetchInventoryRolls().catch(() => null)
              ]);
              if (Array.isArray(items)) setInventory(items);
              if (Array.isArray(rolls)) setInventoryRolls(rolls);
            }}
            stockReservationEnabled={stockReservationEnabled}
          />
        )}

        {/* TAB: DEDICATED SFG STORE MANAGEMENT */}
        {moduleOpen && activeTab === 'sfg_store' && (
          <SFGStoreManagement
            urlParams={urlParams}
            previewScrapItems={e2eScrapPreview?.rows || null}
            sfgGoods={sfgGoods}
            inventory={inventory}
            inventoryRolls={inventoryRolls}
            orders={orders}
            jobMasters={jobMasters}
            productionRecords={productionRecords}
            machines={machines}
            deliveryChallans={deliveryChallans}
            dispatchShipments={dispatchShipments}
            currentUser={currentUser}
            onSaveSFGGood={handleSaveSFGGood}
            onSaveProductionRecord={handleSaveProductionRecord}
            onAddRoll={handleAddRoll}
            onConsumeSFG={handleConsumeSFG}
            onDeleteSFGGood={handleDeleteSFGGood}
            onConsumptionReverted={refreshAfterConsumptionRevert}
            canEditStore={roleCanEditSfgStore(rolePermissions, assignedRolesOf(currentUser))}
            canRevertConsumption={canRevertConsumption(currentUser)}
          />
        )}

        {/* TAB: INK MASTER & COSTING */}
        {moduleOpen && activeTab === 'ink_management' && (
          <InkManagement
            urlParams={urlParams}
            inks={inks}
            inventory={inventory}
            grns={grns}
            storeIssueTransactions={storeIssueTransactions}
            productionRecords={productionRecords}
            vendors={vendors}
            currentUser={currentUser}
            onAddInk={handleAddInk}
            onUpdateInk={handleUpdateInk}
            onDeleteInk={handleDeleteInk}
            onUpdateInkPrice={handleUpdateInkPrice}
            onSaveOrder={handleAddOrder}
            onNavigateTab={handleTabChange}
          />
        )}

        {/* TAB: MATERIAL INDENTS & CONSUMABLE STORE */}
        {moduleOpen && activeTab === 'material_indents' && (
          <ConsumablesAndIndents
            urlParams={urlParams}
            currentUser={currentUser}
            users={users}
            employees={employees}
            userRole={currentUser?.role || ""}
            userName={currentUser?.name || ""}
            vendors={vendors}
            orders={orders}
            onAddPO={handleSavePurchaseOrder}
            machines={machines}
            consumables={consumables}
            onUpdateConsumables={handleUpdateConsumables}
            indents={indents}
            onUpdateIndents={handleUpdateIndents}
            onCreateIndent={handleCreateMaterialIndent}
            machineIssues={machineIssues}
            onUpdateMachineIssues={handleUpdateMachineIssues}
            inventory={inventory}
            pelletUserName={fuelActorName(currentUser)}
            pelletLoadError={pelletLoadError}
            onAllocatePelletGrnNumber={handleAllocatePelletGrnNumber}
            pelletInwards={pelletInwards}
            pelletConsumptions={pelletConsumptions}
            onSavePelletInward={handleSavePelletInward}
            onDeletePelletInward={handleDeletePelletInward}
            onSavePelletConsumption={handleSavePelletConsumption}
            onDeletePelletConsumption={handleDeletePelletConsumption}
            onNavigateTab={handleTabChange}
          />
        )}

        {/* TAB: BOILER PELLET FUEL STOCK & CONSUMPTION */}
        {moduleOpen && activeTab === 'pellet_fuel' && (
          <PelletFuelManagement
            urlParams={urlParams}
            currentUser={currentUser}
            userRole={currentUser?.role || ""}
            userName={fuelActorName(currentUser)}
            vendors={vendors}
            machines={machines}
            inventory={inventory}
            loadError={pelletLoadError}
            onAllocatePelletGrnNumber={handleAllocatePelletGrnNumber}
            pelletInwards={pelletInwards}
            pelletConsumptions={pelletConsumptions}
            onSavePelletInward={handleSavePelletInward}
            onDeletePelletInward={handleDeletePelletInward}
            onSavePelletConsumption={handleSavePelletConsumption}
            onDeletePelletConsumption={handleDeletePelletConsumption}
          />
        )}

        {moduleOpen && activeTab === 'barcodes' && (
          <BarcodeRegistry
            serverRows={barcodeRegistryRows}
            inventoryRolls={inventoryRolls}
            inventory={inventory}
            grns={grns}
            sfgGoods={sfgGoods}
            dispatchShipments={dispatchShipments}
            deliveryChallans={deliveryChallans}
            productionRecords={productionRecords}
            cylinders={cylinders}
            pelletInwards={pelletInwards}
            inks={inks}
          />
        )}

        {/* TAB: DISPATCH, DELIVERY CHALLAN & COA HUB */}
        {moduleOpen && activeTab === 'dispatch' && (
          <DispatchManagement
            urlParams={urlParams}
            deliveryChallans={deliveryChallans}
            certificateOfAnalyses={certificateOfAnalyses}
            dispatchShipments={dispatchShipments}
            clients={clients}
            vendors={vendors}
            jobMasters={jobMasters}
            orders={orders}
            cylinders={cylinders}
            inks={inks}
            sfgGoods={sfgGoods}
            productionRecords={productionRecords}
            inventoryRolls={inventoryRolls}
            orderCloseSettings={orderCloseSettings}
            currentUser={currentUser}
            onSaveDeliveryChallan={handleSaveDeliveryChallan}
            onDeleteDeliveryChallan={handleDeleteDeliveryChallan}
            onSaveCoA={handleSaveCoA}
            onDeleteCoA={handleDeleteCoA}
            onAddDispatchShipment={handleAddDispatchShipment}
            onDeleteDispatchShipment={handleDeleteDispatchShipment}
          />
        )}

        {/* TAB 7: USER MANAGEMENT (RBAC) */}
        {moduleOpen && activeTab === 'user_management' && (
          <UserManagement
            users={users}
            currentUser={currentUser}
            rolePermissions={rolePermissions}
            onAddUser={handleAddUser}
            onUpdateUser={handleUpdateUser}
            onDeleteUser={handleDeleteUser}
            onUpdateRolePermissions={setRolePermissions}
            urlParams={urlParams}
          />
        )}

        {/* TAB: EMPLOYEE MANAGEMENT & PAYROLL HR */}
        {moduleOpen && activeTab === 'employees' && (
          <EmployeeManagement
            urlParams={urlParams}
            employees={employees}
            attendanceRecords={employeeAttendance}
            salaryAdvances={salaryAdvances}
            salaryPayments={salaryPayments}
            currentUser={currentUser}
            userRole={currentUser?.role}
            onAddEmployee={handleAddEmployee}
            onUpdateEmployee={handleUpdateEmployee}
            onDeleteEmployee={handleDeleteEmployee}
            onSaveAttendance={handleSaveAttendance}
            onSaveSalaryAdvance={handleSaveSalaryAdvance}
            onUpdateSalaryAdvance={handleUpdateSalaryAdvance}
            onSaveSalaryPayment={handleSaveSalaryPayment}
          />
        )}

        {/* TAB 8: CYLINDER DATABASE & UTILISATION */}
        {moduleOpen && activeTab === 'cylinders' && (
          <CylinderManagement
            urlParams={urlParams}
            cylinders={cylinders}
            inks={inks}
            clients={clients}
            onAddClient={handleAddClient}
            jobMasters={jobMasters}
            onAddJobMaster={handleAddJobMaster}
            onBatchAddJobMasters={handleBatchAddJobMasters}
            onUpdateJobMaster={handleUpdateJobMaster}
            currentUser={currentUser}
            onAddCylinder={handleAddCylinder}
            onBatchAddCylinders={handleBatchAddCylinders}
            onUpdateCylinder={handleUpdateCylinder}
            onDeleteCylinder={handleDeleteCylinder}
            onLinkCylinderToJobMaster={handleLinkCylinderToJobMaster}
            onCreateAndLinkPair={handleCreateAndLinkPair}
            productionRecords={productionRecords}
            orders={orders}
          />
        )}

        {/* TAB 9: PRINTING MACHINE PRODUCTION SCHEDULER */}
        {moduleOpen && activeTab === 'printing_scheduler' && (
          <ProductionScheduler
            orders={orders}
            inventory={inventory}
            inventoryRolls={inventoryRolls}
            machines={machines}
            schedules={schedules}
            jobMasters={jobMasters}
            cylinders={cylinders}
            inks={inks}
            productionRecords={productionRecords}
            sfgGoods={sfgGoods}
            deliveryChallans={deliveryChallans}
            dispatchShipments={dispatchShipments}
            orderCloseSettings={orderCloseSettings}
            currentUser={currentUser}
            extraPrintPercent={extraPrintPercent}
            initialPressQueueOrder={pressQueueOrder}
            initialPressMachineAssignments={pressMachineAssignments}
            initialPressActiveRunningJob={pressActiveRunningJob}
            onSaveMachine={handleSaveMachine}
            onUpdateMachine={handleUpdateMachine}
            onDeleteMachine={handleDeleteMachine}
            onSaveSchedule={handleSaveSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onUpdateOrder={handleUpdateOrder}
            onUpdateJobMaster={handleUpdateJobMaster}
            onStartJob={handleStartPrintingJob}
            onHoldJob={handleHoldPrintingJob}
            onRestartHeldJob={handleRestartHeldPrint}
            canHoldPrint={canHoldPrintJob(currentUser, rolePermissions)}
            onEndJob={handleEndPrintingJob}
            onAddRoll={handleAddRoll}
            onSaveInventoryItem={handleSaveInventoryItem}
            onReorderQueue={handleReorderQueue}
            onMachineAssignmentChange={handleMachineAssignmentsChange}
            onSavePrintProgress={handleSavePrintProgress}
            onActiveRunningJobChange={handleActiveRunningJobChange}
            canViewPrintAnalytics={canViewPrintRunAnalytics(currentUser, rolePermissions)}
            urlParams={urlParams}
          />
        )}

        {/* TAB: SOLVENTLESS LAMINATION */}
        {moduleOpen && activeTab === 'lamination' && (
          <LaminationQueue
            currentUser={currentUser}
            canEdit={roleCanEditLamination(rolePermissions, assignedRolesOf(currentUser))}
            section={routeInfo.section}
            focusOrderId={routeInfo.params?.orderId || ''}
            onSectionChange={(sec, ordId) => pushSlugState('lamination', { section: sec, ...(ordId ? { orderId: ordId } : {}) })}
            onOpenSfgStore={isTabAllowed('sfg_store') ? () => handleTabChange('sfg_store') : null}
            orders={orders}
            sfgGoods={sfgGoods}
            jobMasters={jobMasters}
            inventory={inventory}
            inventoryRolls={inventoryRolls}
            machines={machines}
            productionRecords={productionRecords}
            laminationRuns={laminationRuns}
            laminationStageCloses={laminationStageCloses}
            laminationOrderProgress={laminationOrderProgress}
            onPostRun={handlePostLaminationRun}
            onCloseStage={handleCloseLaminationStage}
            cylinders={cylinders}
            inks={inks}
            grns={grns}
            vendors={vendors}
            dispatchShipments={dispatchShipments}
            deliveryChallans={deliveryChallans}
            metersTolerancePct={metersVarianceTolerancePct}
          />
        )}

        {/* TAB 10: SUPABASE DATABASE INTEGRATION */}
        {moduleOpen && activeTab === 'supabase' && (
          <SupabaseManagement urlParams={urlParams} />
        )}

        {/* TAB 11: LETTERHEAD & SIGNATURE SETTINGS */}
        {moduleOpen && activeTab === 'doc_settings' && (
          <DocumentSettings
            machines={machines}
            onSaveMachine={handleSaveMachine}
            onDeleteMachine={handleDeleteMachine}
            urlParams={urlParams}
            currentUser={currentUser}
            printingLeadDays={printingLeadDays}
            onSavePrintingLeadDays={handleSavePrintingLeadDays}
            extraPrintPercent={extraPrintPercent}
            onSaveExtraPrintPercent={handleSaveExtraPrintPercent}
            stockReservationEnabled={stockReservationEnabled}
            onSaveStockReservation={handleSaveStockReservation}
            wastageAllowances={wastageAllowances}
            onSaveWastageAllowances={handleSaveWastageAllowances}
            metersVarianceTolerancePct={metersVarianceTolerancePct}
            onSaveMetersVarianceTolerance={handleSaveMetersVarianceTolerance}
            laminationAdhesiveSettings={laminationAdhesiveSettings}
            onSaveLaminationAdhesiveSettings={handleSaveLaminationAdhesiveSettings}
          />
        )}

        {/* TAB: SCRAP & WASTAGE ANALYSIS */}
        {moduleOpen && activeTab === 'scrap_analytics' && (
          <ScrapWastageAnalysis
            productionRecords={productionRecords}
            orders={orders}
            deliveryChallans={deliveryChallans}
            dispatchShipments={dispatchShipments}
          />
        )}

        {moduleOpen && activeTab === 'bug_reports' && userHasRole(currentUser, 'Admin') && (
          <BugReportsScreen
            mode="admin"
            onAudit={(updated, previousStatus) => {
              logAudit(
                'UPDATE',
                'Bug Reports',
                `Status ${previousStatus} -> ${updated.status}${updated.resolutionNote ? `. ${updated.resolutionNote}` : ''}`,
                updated.id
              );
            }}
          />
        )}

        {moduleOpen && activeTab === 'my_bug_reports' && (
          <BugReportsScreen mode="mine" />
        )}

        {moduleOpen && activeTab === 'changelog' && (
          <ChangelogScreen canEdit={userHasRole(currentUser, 'Admin')} />
        )}

        {/* TAB: SYSTEM AUDIT LOGS (ADMIN ONLY) */}
        {moduleOpen && activeTab === 'audit_logs' && (
          <AuditLogsManagement
            auditLogs={auditLogs}
            auditLogTotal={auditLogTotal}
            users={users}
            currentUser={currentUser}
            auditLogError={auditLogError}
            onRefreshLogs={() => fetchAuditLogsPage({ limit: 100, offset: 0 }).then(page => {
              const pruned = pruneOldAuditLogs(page.logs || []);
              auditFetchedCountRef.current = (page.logs || []).length;
              setAuditLogTotal(Number(page.total) || pruned.length);
              setAuditLogs(pruned);
              setAuditLogError('');
            }).catch((err) => {
              setAuditLogError(err?.message || 'Audit logs could not be loaded.');
            })}
            onLoadMoreLogs={() => fetchAuditLogsPage({ limit: 100, offset: auditFetchedCountRef.current }).then(page => {
              const next = pruneOldAuditLogs(page.logs || []);
              auditFetchedCountRef.current += (page.logs || []).length;
              setAuditLogTotal(Number(page.total) || auditFetchedCountRef.current);
              setAuditLogs(prev => {
                const map = new Map();
                [...(prev || []), ...next].forEach(log => { if (log && log.id) map.set(log.id, log); });
                return Array.from(map.values()).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
              });
              setAuditLogError('');
            }).catch((err) => {
              setAuditLogError(err?.message || 'Audit logs could not be loaded.');
            })}
            onPurgeOldLogs={() => {
              if (window.confirm("Are you sure you want to manually purge audit log entries older than 6 months (180 days)?")) {
                const pruned = pruneOldAuditLogs(auditLogs);
                setAuditLogs(pruned);
              }
            }}
          />
        )}
      </div>

      {/* Universal Barcode & 2D QR Inspector Modal */}
      <UniversalBarcodeScannerModal
        isOpen={isBarcodeScannerOpen}
        onClose={() => setIsBarcodeScannerOpen(false)}
        inventoryRolls={inventoryRolls}
        orders={orders}
        cylinders={cylinders}
        jobMasters={jobMasters}
        grns={grns}
        inks={inks}
        inventory={inventory}
        dispatchShipments={dispatchShipments}
        deliveryChallans={deliveryChallans}
        productionRecords={productionRecords}
        vendors={vendors}
        storeIssueTransactions={storeIssueTransactions}
        sfgGoods={sfgGoods}
        onNavigateToProductionRecord={(jobName, params) => {
          setIsBarcodeScannerOpen(false);
          const recordId = params?.id || params?.recordId;
          handleTabChange('production_records', {
            jobName,
            ...params,
            ...(recordId ? { id: recordId, section: params?.section || params?.tab || 'list' } : {}),
          });
        }}
      />

      {/* Mobile Bottom Navigation Bar for iOS & Android */}
      <MobileBottomNav
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onOpenScanner={() => setIsBarcodeScannerOpen(true)}
        onOpenMenu={() => setIsMobileMenuOpen(true)}
        isTabAllowed={isTabAllowed}
      />

      {/* PWA Role-Based Notifications Center Modal */}
      <NotificationsCenterModal
        isOpen={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        currentUser={currentUser}
        notifications={pwaNotificationsData.notifications}
        unreadCount={pwaNotificationsData.unreadCount}
        permission={notificationPermission}
        onPermissionChange={(perm) => setNotificationPermission(perm)}
        onNavigate={handleNotificationRedirect}
      />

      {/* Global Success Screen Modal across all forms and submissions */}
      <SuccessScreenModal />
    </div>
  );

}
