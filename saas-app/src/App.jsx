// Build: 2026-04-20
import { useEffect, useMemo, useRef, useState } from 'react';
import { ShieldCheck, CalendarDays, Send, Cloud, Users, FlaskConical, Plane, Award, Wrench, FileText, Navigation, FileBarChart, Settings2, User, X, LogOut, AlertTriangle, Activity, Search, Sun, Moon, Menu, ChevronsLeft, ChevronsRight, Briefcase, Mail, Wifi, WifiOff, Presentation } from 'lucide-react';
import { signOut } from 'firebase/auth';
import { doc, getDoc, setDoc, collection, getDocs, query, where } from 'firebase/firestore';
import Dashboard from './components/Dashboard.jsx';
import CustomersTab from './components/CustomersTab.jsx';
import ProductsTab from './components/ProductsTab.jsx';
import CertificationsTab from './components/CertificationsTab.jsx';
import MissionLogTab from './components/MissionLogTab.jsx';
import NotamTab from './components/NotamTab.jsx';
import MaintenanceTab from './components/MaintenanceTab.jsx';
import ScheduleTab from './components/ScheduleTab.jsx';
import DispatchTab from './components/DispatchTab.jsx';
import SmartWeatherTab from './components/SmartWeatherTab.jsx';
import SmartRouteTab from './components/SmartRouteTab.jsx';
import WorkOrdersTab from './components/WorkOrdersTab.jsx';
import FleetTab from './components/FleetTab.jsx';
import FaaReportTab from './components/FaaReportTab.jsx';
import CustomerReportTab from './components/CustomerReportTab.jsx';
import SettingsTab from './components/SettingsTab.jsx';
import ActivityLogTab from './components/ActivityLogTab.jsx';
import NotificationCenter from './components/NotificationCenter.jsx';
import GlobalSearch from './components/GlobalSearch.jsx';
import AuthPortal from './components/AuthPortal.jsx';
import { findUserForPasswordReset, loginUser, registerUser, registerManager, resetPassword } from './services/authService.js';
import { getOrCreateSubscription } from './services/subscriptionService.js';
import { deleteTenantRecord, loadTenantDataset, onPendingChange, subscribeToCollection, upsertTenantRecord } from './services/tenantDataService.js';
import { appId } from './utils/config';
import { splitMultiPolygonField } from './utils/geometry';
import { buildFlightLogBackfill } from './utils/flightLogBackfill';
import { auth, db } from './firebase.js';
import ErrorBoundary from './components/ErrorBoundary.jsx';

const DEFAULT_PFC_ITEMS = [
  { label: 'Battery fully charged & secured', done: true },
  { label: 'Propellers inspected, no damage', done: true },
  { label: 'Spray system primed & calibrated', done: true },
  { label: 'GPS / RTK signal verified', done: true },
  { label: 'Airspace authorization confirmed', done: true },
  { label: 'Wind within operational limits', done: true },
  { label: 'Emergency procedures reviewed', done: true },
  { label: 'Observers & crew briefed', done: true },
];

const defaultLogState = {
  isEditing: false,
  workOrderId: '',
  workOrderIds: [],
  originalWorkOrderStatuses: {},
  date: new Date().toLocaleDateString('en-CA'),
  startTime: '08:00',
  endTime: '10:00',
  selectedAircraft: [],
  picName: '',
  customer: '',
  locationName: '',
  operatingCity: '',
  operatingState: '',
  totalAcreage: '',
  treatedAcreage: '',
  whatWasTreated: 'Corn',
  customCrop: '',
  targetPest: '',
  nozzleDesc: 'Atomizer Sprinklers',
  targetDistance: '',
  swathWidth: '',
  pumpPressure: '',
  travelSpeed: '',
  speedUnit: 'mph',
  driftPractices: '',
  coordType: 'Decimal',
  latDec: '',
  lonDec: '',
  latDecDir: 'N',
  lonDecDir: 'W',
  latDMS: { d: '', m: '', s: '', dir: 'N' },
  lonDMS: { d: '', m: '', s: '', dir: 'W' },
  coordinates: '',
  chemical: '',
  chemicals: [],
  appRate: '',
  dispatcherEmail: '',
  windSpeed: '',
  windDirection: 'N',
  temp: '',
  tempUnit: 'F',
  humidity: '',
  takeoffLandingDamage: 'None',
  takeoffLandingDamageDetails: '',
  equipmentMalfunction: 'None',
  equipmentMalfunctionCategories: [],
  equipmentMalfunctionDetails: '',
  lostLinkEventCount: '0',
  lostLinkDurationMinutes: '0',
  lostLinkDetails: '',
  flightTimeValue: '',
  flightTimeUnit: 'Hours',
  flightTimeMinutes: '',
  kmlData: null,
  kmlFileName: '',
  attachedNotam: '',
  checklist: DEFAULT_PFC_ITEMS.map((item) => ({ ...item })),
};

const normalizeCompanyKey = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');

const defaultNotamState = {
  isEditing: false,
  date: new Date().toLocaleDateString('en-CA'),
  notamNumber: '',
  script: '',
  localStartTime: '08:00',
  duration: '4',
  radius: '0.5',
  coordType: 'Decimal',
  latDec: '',
  lonDec: '',
  latDecDir: 'N',
  lonDecDir: 'W',
  latDMS: { d: '', m: '', s: '', dir: 'N' },
  lonDMS: { d: '', m: '', s: '', dir: 'W' }
};

const defaultCustomerState = {
  id: '',
  isEditing: false,
  name: '',
  contactName: '',
  email: '',
  phone: '',
  address: '',
  city: '',
  state: '',
  zip: '',
  notes: '',
  assignedTo: []
};

const defaultProductState = {
  id: '',
  isEditing: false,
  name: '',
  pesticideType: '',
  defaultRate: '',
  inventory: '',
  description: ''
};

const defaultCertState = {
  id: '',
  isEditing: false,
  name: 'FAA Part 137',
  customName: '',
  licenseNumber: '',
  state: 'FEDERAL',
  expirationDate: ''
};

const formatToNotamDMS = (input, isLon = false) => {
  if (!input) return '000000';
  const parts = input.toString().trim().split(/\s+/);
  const decimal = parts.length >= 2
    ? Math.abs(parseFloat(parts[0]) || 0) + ((parseFloat(parts[1]) || 0) / 60) + ((parseFloat(parts[2]) || 0) / 3600)
    : Math.abs(parseFloat(input));
  if (isNaN(decimal)) return '000000';
  const degrees = Math.floor(decimal);
  const minutes = Math.floor((decimal - degrees) * 60);
  const seconds = Math.round((decimal - degrees - (minutes / 60)) * 3600);
  return `${degrees.toString().padStart(isLon ? 3 : 2, '0')}${minutes.toString().padStart(2, '0')}${seconds.toString().padStart(2, '0')}`;
};

const normalizeTenantId = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');

const getAllowedFleetCount = (subscriptionData) => {
  const included = Math.max(0, Number(subscriptionData?.includedDrones ?? 2) || 2);
  const extra = Math.max(0, Number(subscriptionData?.extraDrones ?? 0) || 0);
  return included + extra;
};

function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [logs, setLogs] = useState([]);
  const [notams, setNotams] = useState([]);
  const [customers, setCustomers] = useState([
    {
      id: 'c1',
      tenantId: 'sprayops',
      name: 'Blue Harvest Farms',
      contactName: 'Jen Farmer',
      email: 'jen@blueharvest.com',
      phone: '(555) 123-4567',
      address: '1207 Farmstead Lane',
      city: 'Aurora',
      state: 'TX',
      zip: '75801',
      notes: 'Repeat customer with spring wheat rotation.',
      assignedTo: ['Pilot01']
    }
  ]);
  const [products, setProducts] = useState([
    {
      id: 'p1',
      tenantId: 'sprayops',
      name: 'AeroGuard',
      defaultRate: '3.50',
      inventory: '128',
      description: 'Premium aerial spray formulation for field crop applications.'
    }
  ]);
  const [certifications, setCertifications] = useState([]);
  const [missionState, setMissionState] = useState(defaultLogState);
  const [bulkMissionQueue, setBulkMissionQueue] = useState([]);
  const [completionEmail, setCompletionEmail] = useState(null);
  const [notamState, setNotamState] = useState(defaultNotamState);
  const [customerState, setCustomerState] = useState(defaultCustomerState);
  const [productState, setProductState] = useState(defaultProductState);
  const [certState, setCertState] = useState(defaultCertState);
  const [toast, setToast] = useState(null);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const kmlRef = useRef(null);
  const overCapToastShownRef = useRef(false);
  const missionSavingRef = useRef(false);
  const flightLogBackfillTenantRef = useRef('');

  const [theme, setTheme] = useState(() => {
    return localStorage.getItem('sprayops-theme') || 'dark';
  });
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('sprayops-theme', theme);
  }, [theme]);
  const toggleTheme = () => setTheme((t) => t === 'dark' ? 'light' : 'dark');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('sprayops-sidebar') === 'collapsed');
  const toggleSidebar = () => setSidebarCollapsed((p) => { const next = !p; localStorage.setItem('sprayops-sidebar', next ? 'collapsed' : 'expanded'); return next; });

  const companyPilots = [
    { id: 'p1', username: 'Pilot01' },
    { id: 'p2', username: 'Pilot02' }
  ];

  // Auth state
  const [customUser, setCustomUser] = useState(null);
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ companyName: '', email: '', password: '', role: 'Pilot', inviteCode: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [resetUserDoc, setResetUserDoc] = useState(null);

  const [company, setCompany] = useState({
    name: 'SprayOps',
    supervisor: 'Lead Pilot',
    email: 'pilot01@sprayops.com',
    phone: '(555) 321-9876',
    address: '1207 Farmstead Lane, TX 75801',
    certNo: '137-192-84',
    exemption: 'US137-209',
    timezone: -6,
    fleet: [
      { id: 'N-1234', model: 'DJI Agras T40', sprayRate: 40, sn: 'AG-401' },
      { id: 'N-5678', model: 'DJI Agras T30', sprayRate: 32, sn: 'AG-302' }
    ]
  });
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [pendingWrites, setPendingWrites] = useState(0);

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  useEffect(() => onPendingChange(setPendingWrites), []);

  // Reset scroll when navigating between tabs
  useEffect(() => {
    const mainElement = document.querySelector('main');
    if (mainElement) mainElement.scrollTop = 0;
    window.scrollTo(0, 0);
  }, [activeTab]);

  const [workOrders, setWorkOrders] = useState([
    {
      id: 'w1',
      tenantId: 'sprayops',
      title: 'North Field Application',
      customer: 'Blue Harvest Farms',
      acres: '45',
      chemical: 'AeroGuard',
      appRate: '2.5',
      date: new Date().toISOString().slice(0, 10),
      status: 'Scheduled',
      isScheduled: true,
      selectedAircraft: ['N-1234'],
      estHoursMin: '1.5',
      estHoursMax: '2.0'
    }
  ]);

  const [maintenanceRecords, setMaintenanceRecords] = useState([
    {
      id: 'm1',
      tenantId: 'sprayops',
      date: new Date().toISOString().slice(0, 10),
      assetId: 'N-1234',
      workPerformed: 'Routine airframe inspection and rotor calibration',
      notes: 'Verified payload mount and flight controls.'
    }
  ]);

  const [equipmentList, setEquipmentList] = useState([
    { id: 'e1', tenantId: 'sprayops', name: 'DJI Agras T40', type: 'Drone', serialNumber: 'AG-401' },
    { id: 'e2', tenantId: 'sprayops', name: 'Field Support Trailer', type: 'Trailer', serialNumber: 'TR-902' }
  ]);

  const [reportMonth, setReportMonth] = useState(new Date().toISOString().slice(0, 7));
  const [showFormalReport, setShowFormalReport] = useState(false);
  const [faaReports, setFaaReports] = useState([]);
  const [subscription, setSubscription] = useState(null);
  const [activityLog, setActivityLog] = useState([]);
  const [teamMembers, setTeamMembers] = useState([]);

  const includedFleetSeats = Math.max(0, Number(subscription?.includedDrones ?? 2) || 2);
  const addonFleetSeats = Math.max(0, Number(subscription?.extraDrones ?? 0) || 0);
  const allowedFleetSeats = includedFleetSeats + addonFleetSeats;
  const currentFleetCount = Array.isArray(company?.fleet) ? company.fleet.length : 0;
  const isFleetOverCapacity = currentFleetCount > allowedFleetSeats;

  const currentTenantId = useMemo(
    () => normalizeTenantId(customUser?.tenantId || customUser?.companyName || company.name),
    [customUser?.tenantId, customUser?.companyName, company.name]
  );

  const stampTenant = (item) => ({
    ...item,
    tenantId: normalizeTenantId(item?.tenantId || item?.companyName || currentTenantId),
    companyName: item?.companyName || customUser?.companyName || item?.companyName || ''
  });

  const isTenantRecord = (item) => normalizeTenantId(item?.tenantId || item?.companyName) === currentTenantId;

  const tenantLogs = useMemo(() => logs.filter(isTenantRecord), [logs, currentTenantId]);
  // Pilots only see their own mission logs; Dispatchers/Managers see all
  const userLogs = useMemo(() => {
    if (customUser?.role !== 'Pilot') return tenantLogs;
    const uname = customUser?.username || '';
    return tenantLogs.filter((log) => log.picUsername === uname || !log.picUsername);
  }, [tenantLogs, customUser?.role, customUser?.username]);
  const tenantNotams = useMemo(() => notams.filter(isTenantRecord), [notams, currentTenantId]);
  // Restrict dispatchers to only see their own customers/products
  const tenantCustomers = useMemo(() => {
    if (customUser?.role !== 'Dispatcher') return customers.filter(isTenantRecord);
    const uname = customUser?.username || '';
    return customers.filter((c) => isTenantRecord(c) && (c.createdBy === uname));
  }, [customers, currentTenantId, customUser?.role, customUser?.username]);

  const tenantProducts = useMemo(() => products.filter(isTenantRecord), [products, currentTenantId]);
  const tenantCertifications = useMemo(() => certifications.filter(isTenantRecord), [certifications, currentTenantId]);
  const tenantWorkOrders = useMemo(() => workOrders.filter(isTenantRecord), [workOrders, currentTenantId]);
  // Dispatchers only see work orders they created; Pilots see orders assigned to them
  const dispatcherWorkOrders = useMemo(() => {
    if (customUser?.role !== 'Dispatcher') return tenantWorkOrders;
    const uname = customUser?.username || '';
    return tenantWorkOrders.filter((wo) => wo.createdBy === uname);
  }, [tenantWorkOrders, customUser?.role, customUser?.username]);
  const pilotWorkOrders = useMemo(() => {
    if (customUser?.role !== 'Pilot') return tenantWorkOrders;
    const uname = customUser?.username || '';
    return tenantWorkOrders.filter((wo) => wo.assignedPilot === uname || !wo.assignedPilot);
  }, [tenantWorkOrders, customUser?.role, customUser?.username]);
  const tenantMaintenanceRecords = useMemo(() => maintenanceRecords.filter(isTenantRecord), [maintenanceRecords, currentTenantId]);
  const tenantEquipmentList = useMemo(() => equipmentList.filter(isTenantRecord), [equipmentList, currentTenantId]);
  const tenantFaaReports = useMemo(() => faaReports.filter(isTenantRecord), [faaReports, currentTenantId]);

  const setTenantWorkOrders = (updater) => {
    setWorkOrders((prev) => {
      const tenantPrev = prev.filter((item) => isTenantRecord(item));
      const otherTenants = prev.filter((item) => !isTenantRecord(item));
      const next = typeof updater === 'function' ? updater(tenantPrev) : updater;
      if (!Array.isArray(next)) return prev;
      // Defensive pass: ensure every work order has a unique, non-empty id
      const stamped = next.map((item, idx) => {
        let id = item.id;
        if (!id || typeof id !== 'string' || !id.trim()) {
          id = `w-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${idx}`;
        }
        return stampTenant({ ...item, id });
      });
      const prevIds = new Set(tenantPrev.map((item) => item.id));
      const nextIds = new Set(stamped.map((item) => item.id));
      stamped.forEach((item) => persistRecord('work_orders', item));
      [...prevIds].filter((id) => !nextIds.has(id)).forEach((id) => {
        deleteTenantRecord('work_orders', id).catch((err) => notify(`Delete sync failed for work_orders: ${err.message}`, 'error'));
      });
      return [...otherTenants, ...stamped];
    });
  };

  // Work orders whose status is stuck (not Completed) despite an existing mission log for them —
  // matched by workOrderId when available, otherwise by customer+date, falling back to acres
  // proximity or a unique customer-name match (legacy logs may predate workOrderId linking).
  const staleCompletionCandidates = useMemo(() => {
    const woAcres = (wo) => parseFloat(wo.acres) || 0;
    const logAcres = (log) => parseFloat(log.treatedAcreage) || parseFloat(log.totalAcreage) || 0;
    const candidates = [];
    tenantWorkOrders.forEach((wo) => {
      if (wo.status === 'Completed') return;
      const exact = tenantLogs.find((log) =>
        (log.workOrderId && log.workOrderId === wo.id) ||
        (Array.isArray(log.workOrderIds) && log.workOrderIds.includes(wo.id))
      );
      if (exact) {
        candidates.push({ workOrder: wo, matchedLog: exact, matchType: 'exact' });
        return;
      }
      const woCustomer = (wo.customer || '').trim().toLowerCase();
      if (!woCustomer) return;
      const customerMatches = tenantLogs.filter((log) => (log.customer || '').trim().toLowerCase() === woCustomer);
      if (customerMatches.length === 0) return;

      const dateMatches = customerMatches.filter((log) => log.date === wo.date);
      if (dateMatches.length === 1) {
        candidates.push({ workOrder: wo, matchedLog: dateMatches[0], matchType: 'name + date' });
        return;
      }
      // Same customer + same date matched more than one log (e.g. multiple fields) — use acres to disambiguate.
      const pool = dateMatches.length > 1 ? dateMatches : customerMatches;
      if (pool.length === 1) {
        candidates.push({ workOrder: wo, matchedLog: pool[0], matchType: dateMatches.length === 1 ? 'name + date' : 'name-only' });
        return;
      }
      const targetAcres = woAcres(wo);
      if (targetAcres > 0) {
        const withDiff = pool.map((log) => ({ log, diff: Math.abs(logAcres(log) - targetAcres) }));
        withDiff.sort((a, b) => a.diff - b.diff);
        const closest = withDiff[0];
        // Only trust this if it's a close, unambiguous acreage match (within 10% or 2 acres).
        const tolerance = Math.max(2, targetAcres * 0.1);
        const isUnique = withDiff.length === 1 || withDiff[1].diff - closest.diff > 0.5;
        if (closest.diff <= tolerance && isUnique) {
          candidates.push({ workOrder: wo, matchedLog: closest.log, matchType: 'acres match' });
        }
      }
    });
    return candidates;
  }, [tenantWorkOrders, tenantLogs]);

  const applyStaleCompletionFixes = (workOrderIds) => {
    if (!workOrderIds || workOrderIds.length === 0) return;
    const idSet = new Set(workOrderIds);
    setTenantWorkOrders((prev) => prev.map((w) => (idSet.has(w.id) ? { ...w, status: 'Completed' } : w)));
    notify(`Updated ${idSet.size} work order${idSet.size === 1 ? '' : 's'} to Completed.`, 'success');
  };

  // Mission logs where a renamed drone's old (now-orphaned) N-number is still sitting alongside
  // its current N-number — safe to drop the orphaned one since a valid replacement is present.
  const staleAircraftIdCandidates = useMemo(() => {
    const validIds = new Set((company.fleet || []).map((d) => d.id));
    const candidates = [];
    tenantLogs.forEach((log) => {
      if (!Array.isArray(log.selectedAircraft) || log.selectedAircraft.length < 2) return;
      const orphanedIds = log.selectedAircraft.filter((id) => !validIds.has(id));
      const validSelectedIds = log.selectedAircraft.filter((id) => validIds.has(id));
      if (orphanedIds.length > 0 && validSelectedIds.length > 0) {
        candidates.push({ log, orphanedIds, validSelectedIds });
      }
    });
    return candidates;
  }, [tenantLogs, company.fleet]);

  const applyAircraftIdCleanup = (logIds) => {
    if (!logIds || logIds.length === 0) return;
    const idSet = new Set(logIds);
    const validIds = new Set((company.fleet || []).map((d) => d.id));
    setLogs((prev) => prev.map((l) => {
      if (!idSet.has(l.id)) return l;
      const cleaned = { ...l, selectedAircraft: (l.selectedAircraft || []).filter((a) => validIds.has(a)) };
      persistRecord('flight_logs', cleaned);
      return cleaned;
    }));
    notify(`Removed orphaned aircraft IDs from ${idSet.size} mission log${idSet.size === 1 ? '' : 's'}.`, 'success');
  };

  const setTenantMaintenanceRecords = (updater) => {
    setMaintenanceRecords((prev) => {
      const tenantPrev = prev.filter((item) => isTenantRecord(item));
      const otherTenants = prev.filter((item) => !isTenantRecord(item));
      const next = typeof updater === 'function' ? updater(tenantPrev) : updater;
      if (!Array.isArray(next)) return prev;
      const stamped = next.map((item) => stampTenant(item));
      const prevIds = new Set(tenantPrev.map((item) => item.id));
      const nextIds = new Set(stamped.map((item) => item.id));
      stamped.forEach((item) => persistRecord('maintenance_records', item));
      [...prevIds].filter((id) => !nextIds.has(id)).forEach((id) => {
        deleteTenantRecord('maintenance_records', id).catch((err) => notify(`Delete sync failed for maintenance_records: ${err.message}`, 'error'));
      });
      return [...otherTenants, ...stamped];
    });
  };

  const setTenantEquipmentList = (updater) => {
    setEquipmentList((prev) => {
      const tenantPrev = prev.filter((item) => isTenantRecord(item));
      const otherTenants = prev.filter((item) => !isTenantRecord(item));
      const next = typeof updater === 'function' ? updater(tenantPrev) : updater;
      if (!Array.isArray(next)) return prev;
      const stamped = next.map((item) => stampTenant(item));
      const prevIds = new Set(tenantPrev.map((item) => item.id));
      const nextIds = new Set(stamped.map((item) => item.id));
      stamped.forEach((item) => persistRecord('equipment', item));
      [...prevIds].filter((id) => !nextIds.has(id)).forEach((id) => {
        deleteTenantRecord('equipment', id).catch((err) => notify(`Delete sync failed for equipment: ${err.message}`, 'error'));
      });
      return [...otherTenants, ...stamped];
    });
  };

  const setTenantFaaReports = (updater) => {
    setFaaReports((prev) => {
      const tenantPrev = prev.filter((item) => isTenantRecord(item));
      const otherTenants = prev.filter((item) => !isTenantRecord(item));
      const next = typeof updater === 'function' ? updater(tenantPrev) : updater;
      if (!Array.isArray(next)) return prev;
      const stamped = next.map((item) => stampTenant(item));
      const prevIds = new Set(tenantPrev.map((item) => item.id));
      const nextIds = new Set(stamped.map((item) => item.id));
      stamped.forEach((item) => persistRecord('faa_reports', item));
      [...prevIds].filter((id) => !nextIds.has(id)).forEach((id) => {
        deleteTenantRecord('faa_reports', id).catch((err) => notify(`Delete sync failed for faa_reports: ${err.message}`, 'error'));
      });
      return [...otherTenants, ...stamped];
    });
  };

  const persistRecord = (collectionName, record) => {
    if (!record?.id || (typeof record.id === 'string' && !record.id.trim())) {
      console.error(`[persistRecord] Missing id for ${collectionName}:`, record);
    }
    upsertTenantRecord(collectionName, record).catch((err) => {
      console.error(`[persistRecord] Sync failed for ${collectionName}:`, record, err);
      notify(`Sync failed for ${collectionName}: ${err.message}`, 'error');
    });
  };

  useEffect(() => {
    if (!currentTenantId || flightLogBackfillTenantRef.current === currentTenantId || tenantLogs.length === 0) return;
    flightLogBackfillTenantRef.current = currentTenantId;
    let cancelled = false;

    const backfill = async () => {
      const updates = await buildFlightLogBackfill(tenantLogs, company.fleet || []);
      if (cancelled || updates.length === 0) return;

      const updateIds = new Set(updates.map((log) => log.id));
      setLogs((prev) => prev.map((log) => updateIds.has(log.id) ? updates.find((item) => item.id === log.id) : log));
      updates.forEach((log) => persistRecord('flight_logs', log));
      notify(`Updated ${updates.length} stored mission log${updates.length === 1 ? '' : 's'} with default FAA fields.`, 'success');
    };

    backfill().catch((error) => {
      console.error('Flight log FAA backfill failed:', error);
      notify('Some FAA log defaults could not be updated.', 'error');
    });

    return () => { cancelled = true; };
  }, [currentTenantId, tenantLogs, company.fleet]);

  const logActivity = (action, detail, { collection, recordId, snapshot } = {}) => {
    const entry = {
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tenantId: currentTenantId,
      action,
      detail: String(detail || ''),
      username: customUser?.username || customUser?.email || '',
      uid: customUser?.uid || customUser?.id || '',
      timestamp: new Date().toISOString(),
      // revert metadata (optional)
      collection: collection || null,
      recordId: recordId || null,
      snapshot: snapshot || null,
      revertable: !!(collection && recordId),
    };
    setActivityLog((prev) => [entry, ...prev]);
    upsertTenantRecord('activity_log', entry).catch(() => {});
  };

  useEffect(() => {
    if (!customUser || !currentTenantId) return;
    let cancelled = false;
    let unsubWorkOrders = null;
    let unsubProducts = null;
    let unsubCustomers = null;

    const load = async () => {
      try {
        const subscriptionData = await getOrCreateSubscription(currentTenantId);
        if (!cancelled) setSubscription(subscriptionData);

        const companyRef = doc(db, 'artifacts', appId, 'public', 'data', 'saas_companies', currentTenantId);
        const companySnap = await getDoc(companyRef);
        if (!cancelled && companySnap.exists()) {
          const companyData = companySnap.data() || {};
          setCompany((prev) => ({ ...prev, ...companyData }));
        }

        const data = await loadTenantDataset(currentTenantId);
        if (cancelled) return;

        setLogs(data.flight_logs);
        setNotams(data.notam_logs);
        setCertifications(data.certifications);
        setWorkOrders(data.work_orders.length ? data.work_orders : workOrders);
        setMaintenanceRecords(data.maintenance_records.length ? data.maintenance_records : maintenanceRecords);
        setEquipmentList(data.equipment.length ? data.equipment : equipmentList);
        setFaaReports(data.faa_reports);
        setActivityLog(data.activity_log || []);

        // Real-time listener for work orders — keeps all users in sync
        unsubWorkOrders = subscribeToCollection('work_orders', currentTenantId, (records) => {
          if (cancelled) return;
          setWorkOrders((prev) => {
            const otherTenants = prev.filter((item) => {
              const tid = String(item?.tenantId || item?.companyName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
              return tid !== currentTenantId;
            });
            return [...otherTenants, ...records];
          });
        });

        // Real-time listener for products — new items appear for all users instantly
        unsubProducts = subscribeToCollection('products', currentTenantId, (records) => {
          if (cancelled) return;
          setProducts((prev) => {
            const otherTenants = prev.filter((item) => {
              const tid = String(item?.tenantId || item?.companyName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
              return tid !== currentTenantId;
            });
            return [...otherTenants, ...(records.length ? records : prev.filter((i) => {
              const tid = String(i?.tenantId || i?.companyName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
              return tid === currentTenantId;
            }))];
          });
        });

        // Real-time listener for customers
        unsubCustomers = subscribeToCollection('customers', currentTenantId, (records) => {
          if (cancelled) return;
          setCustomers((prev) => {
            const otherTenants = prev.filter((item) => {
              const tid = String(item?.tenantId || item?.companyName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
              return tid !== currentTenantId;
            });
            return [...otherTenants, ...(records.length ? records : prev.filter((i) => {
              const tid = String(i?.tenantId || i?.companyName || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
              return tid === currentTenantId;
            }))];
          });
        });

        // Load team members roster for pilot assignment
        const usersRef = collection(db, 'artifacts', appId, 'public', 'data', 'saas_users');
        const q = query(usersRef, where('tenantId', '==', currentTenantId));
        const snap = await getDocs(q);
        if (!cancelled) {
          setTeamMembers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        }
      } catch (err) {
        if (!cancelled) notify(`Tenant data load failed: ${err.message}`, 'error');
      }
    };

    load();
    return () => {
      cancelled = true;
      if (unsubWorkOrders) unsubWorkOrders();
      if (unsubProducts) unsubProducts();
      if (unsubCustomers) unsubCustomers();
    };
  // Intentionally load per tenant session; default seeds are used only when Firestore has no data yet.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customUser?.id, currentTenantId]);

  const notify = (message, type = 'success', options = {}) => {
    const { actionLabel = '', onAction = null, durationMs = 2600 } = options || {};
    setToast({ message, type, show: true, actionLabel, onAction });
    if (durationMs > 0) {
      window.setTimeout(() => setToast(null), durationMs);
    }
  };

  useEffect(() => {
    const isManager = customUser?.role === 'Manager';
    if (!isManager) {
      overCapToastShownRef.current = false;
      return;
    }

    if (isFleetOverCapacity && !overCapToastShownRef.current) {
      const overBy = currentFleetCount - allowedFleetSeats;
      notify(
        `Fleet exceeds seats by ${overBy}. Open billing to increase add-on seats.`,
        'error',
        {
          actionLabel: 'Open Billing',
          onAction: () => {
            setActiveTab('settings');
            setToast(null);
          },
          durationMs: 8000,
        }
      );
      overCapToastShownRef.current = true;
      return;
    }

    if (!isFleetOverCapacity) {
      overCapToastShownRef.current = false;
    }
  }, [customUser?.role, isFleetOverCapacity, currentFleetCount, allowedFleetSeats]);

  // --- Trial expiration enforcement ---
  const trialExpired = useMemo(() => {
    if (!subscription) return false;
    if (subscription.status === 'active') return false;
    if (subscription.status === 'trialing') {
      const ends = subscription.trialEndsAt || subscription.currentPeriodEnd;
      if (ends && new Date(ends) < new Date()) return true;
    }
    if (subscription.status === 'canceled' || subscription.status === 'unpaid') return true;
    return false;
  }, [subscription]);

  const handleLogin = async (e, overrideCreds) => {
    e.preventDefault();
    try {
      const found = await loginUser(overrideCreds || authForm);
      if (found) {
        const usedForm = overrideCreds || authForm;
        const enteredCompany = normalizeCompanyKey(usedForm.companyName);
        const profileCompany = normalizeCompanyKey(found.companyName);
        if (enteredCompany && profileCompany && enteredCompany !== profileCompany) {
          await signOut(auth);
          notify('Company Code does not match this account.', 'error');
          return;
        }
        setCustomUser(found);
        setActiveTab(found.role === 'Dispatcher' ? 'dispatch' : 'dashboard');
        notify('Welcome back', 'success');
        logActivity('login', `${found.username || found.email} signed in`);
      } else {
        notify('Invalid credentials.', 'error');
      }
    } catch (err) {
      notify(`Database Error: ${err.message}`, 'error');
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    try {
      const result = await registerUser(authForm);
      if (result.error) return notify(result.error, 'error');
      setCustomUser(result.user);
      setActiveTab(result.user.role === 'Dispatcher' ? 'dispatch' : 'dashboard');
      notify('User created.', 'success');
      logActivity('register', `${result.user.username || result.user.email} joined as ${result.user.role}`);
    } catch (err) {
      notify(`Database Error: ${err.message}`, 'error');
    }
  };

  const handleRegisterManager = async (e) => {
    e.preventDefault();
    try {
      const result = await registerManager({ companyName: authForm.companyName, email: authForm.email, password: authForm.password });
      if (result.error) return notify(result.error, 'error');
      setCustomUser(result.user);
      setActiveTab('dashboard');
      notify('Company created! Configure join codes in Settings.', 'success');
      logActivity('create', `Company "${authForm.companyName}" created by ${result.user.email}`);
    } catch (err) {
      notify(`Database Error: ${err.message}`, 'error');
    }
  };

  const handleForgotPassword = async (e) => {
    e.preventDefault();
    try {
      const userDoc = await findUserForPasswordReset(authForm);

      if (userDoc) {
        setResetUserDoc(null);
        setAuthMode('login');
        notify('Password reset email sent. Check your inbox.', 'success');
      } else {
        notify('Please enter a valid email address.', 'error');
      }
    } catch (err) {
      notify(`Error: ${err.message}`, 'error');
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (!resetUserDoc || !authForm.password) return;
    try {
      await resetPassword({ userId: resetUserDoc.id, password: authForm.password });
      notify('Password updated successfully! You can now log in.', 'success');
      setAuthMode('login');
      setAuthForm({ ...authForm, password: '' });
      setResetUserDoc(null);
    } catch (err) {
      notify(`Error updating password: ${err.message}`, 'error');
    }
  };

  const handleLogout = () => {
    setCustomUser(null);
    setAuthForm({ companyName: '', email: '', password: '', role: 'Pilot', inviteCode: '' });
    setAuthMode('login');
    setResetUserDoc(null);
    notify('Logged out successfully.', 'info');
  };

  // Mirrors the splitMultiPolygonField expansion used when building the mission form's
  // sourceFields, so a work order's original (pre-split) field ids can be matched against
  // the split sub-field ids that mission logs actually reference in sourceFieldIds.
  const expandWorkOrderFieldIds = (workOrder) => {
    const rawFields = Array.isArray(workOrder?.fields) ? workOrder.fields : [];
    return rawFields
      .flatMap((field, index) => splitMultiPolygonField({ ...field, id: field.id || field._fid || `${workOrder.id}-field-${index + 1}` }))
      .map((field) => field.id || field._fid)
      .filter(Boolean);
  };

  const handleAddCustomer = (customerData) => {
    const uname = customUser?.username || '';
    const newCustomer = stampTenant({ ...customerData, id: `c-${Date.now()}`, createdBy: uname });
    setCustomers((prev) => [...prev, newCustomer]);
    persistRecord('customers', newCustomer);
    return newCustomer;
  };

  const handleAddProduct = (productData) => {
    const uname = customUser?.username || '';
    const newProduct = stampTenant({ ...productData, id: `p-${Date.now()}`, createdBy: uname });
    setProducts((prev) => [...prev, newProduct]);
    persistRecord('products', newProduct);
    return newProduct;
  };

  const handleLogMission = (jobOrJobs, sharedSettings = {}) => {
    setActiveTab('log');
    const jobs = Array.isArray(jobOrJobs) ? jobOrJobs : [jobOrJobs];
    const job = jobs[0];
    const isMerged = jobs.length > 1;
    const sourceFields = jobs.flatMap((item) => (
      Array.isArray(item.fields) && item.fields.length > 0
        ? item.fields.flatMap((field, index) => splitMultiPolygonField({ ...field, id: field.id || field._fid || `${item.id}-field-${index + 1}`, name: field.name || `${item.title || item.customer || 'Field'} ${index + 1}` }))
        : splitMultiPolygonField({ id: `${item.id}-field-1`, name: item.locationName || item.title || item.customer || 'Field', acres: item.acres, kmlData: item.kmlData, kmlFileName: item.kmlFileName, finalLat: item.finalLat || item.latDec, finalLon: item.finalLon || item.lonDec })
    ));
    const mappedFields = sourceFields.filter((field) => field.kmlData || (field.finalLat && field.finalLon) || (field.latDec && field.lonDec));
    const centeredFields = mappedFields.filter((field) => !Number.isNaN(parseFloat(field.finalLat || field.latDec)) && !Number.isNaN(parseFloat(field.finalLon || field.lonDec)));
    const combinedLat = centeredFields.length ? centeredFields.reduce((sum, field) => sum + parseFloat(field.finalLat || field.latDec), 0) / centeredFields.length : (job.latDec || job.finalLat || '');
    const combinedLon = centeredFields.length ? centeredFields.reduce((sum, field) => sum + parseFloat(field.finalLon || field.lonDec), 0) / centeredFields.length : (job.lonDec || job.finalLon || '');
    const combinedKml = mappedFields.map((field) => field.kmlData).filter(Boolean).join('\n');
    const firstProduct = Array.isArray(job.products)
      ? (job.products.find((p) => p && p.trim()) || '')
      : (job.chemical || '');
    const combinedAcres = sourceFields.reduce((sum, field) => sum + (parseFloat(field.acres) || 0), 0) || jobs.reduce((sum, item) => sum + (parseFloat(item.acres) || 0), 0);
    const combinedTitle = jobs.map((j) => j.title || j.customer).filter(Boolean).join(' + ');

    // Opening a work order (or merged batch of work orders) for logging optimistically marks it/them
    // Completed right away so the Work Order Archive reflects it; cancelling without saving reverts this.
    // Excluded: per-field jobs from the "Log Fields" bulk queue, since only one of several fields is
    // done at that point — marking Completed there would be wrong even after a real save.
    const canOptimisticallyComplete = jobs.every((j) => !j.isFieldLog && (!Array.isArray(j.fields) || j.fields.length <= 1));
    let originalWorkOrderStatuses = {};
    if (canOptimisticallyComplete) {
      const idsToFlip = jobs.map((j) => j.id).filter(Boolean);
      idsToFlip.forEach((id) => {
        const existing = tenantWorkOrders.find((w) => w.id === id);
        if (existing && existing.status !== 'Completed') originalWorkOrderStatuses[id] = existing.status;
      });
      if (Object.keys(originalWorkOrderStatuses).length > 0) {
        const idSet = new Set(Object.keys(originalWorkOrderStatuses));
        setTenantWorkOrders((prev) => prev.map((w) => (idSet.has(w.id) ? { ...w, status: 'Completed' } : w)));
        notify(`${idSet.size} work order${idSet.size === 1 ? '' : 's'} marked Completed — will revert if you close without saving.`, 'success');
      }
    }

    setMissionState({
      ...defaultLogState,
      ...sharedSettings,
      isEditing: true,
      id: `log-${Date.now()}`,
      workOrderId: job.id || '',
      workOrderIds: jobs.map((j) => j.id).filter(Boolean),
      originalWorkOrderStatuses,
      sourceFieldIds: mappedFields.map((field) => field.id).filter(Boolean),
      isFieldLog: !!job.isFieldLog,
      activeSourceFieldId: job.isFieldLog ? (mappedFields[0]?.id || '') : 'all',
      date: job.date || new Date().toISOString().slice(0, 10),
      customer: job.customer || '',
      locationName: isMerged ? combinedTitle : (job.title || job.customer || ''),
      combinedLocationName: isMerged ? combinedTitle : (job.title || job.customer || ''),
      totalAcreage: (isMerged ? combinedAcres : parseFloat(job.acres)) || job.acres || '',
      treatedAcreage: (isMerged ? combinedAcres : parseFloat(job.acres)) || job.acres || '',
      combinedAcreage: (isMerged ? combinedAcres : parseFloat(job.acres)) || job.acres || '',
      chemical: sharedSettings.chemical || firstProduct,
      chemicals: sharedSettings.chemicals || (Array.isArray(job.products) ? job.products.filter(Boolean) : (job.chemical ? [job.chemical] : [])),
      appRate: sharedSettings.appRate || job.appRate || '',
      selectedAircraft: sharedSettings.selectedAircraft || job.selectedAircraft || [],
      sourceFields: mappedFields,
      kmlData: combinedKml || job.kmlData || null,
      kmlFileName: mappedFields.length > 1 ? `${mappedFields.length} field boundaries` : (job.kmlFileName || ''),
      combinedKmlData: combinedKml || job.kmlData || null,
      combinedKmlFileName: mappedFields.length > 1 ? `${mappedFields.length} field boundaries` : (job.kmlFileName || ''),
      coordType: job.coordType || 'Decimal',
      latDec: combinedLat === '' ? '' : Math.abs(combinedLat).toFixed(6),
      lonDec: combinedLon === '' ? '' : Math.abs(combinedLon).toFixed(6),
      combinedLat: combinedLat === '' ? '' : Math.abs(combinedLat).toFixed(6),
      combinedLon: combinedLon === '' ? '' : Math.abs(combinedLon).toFixed(6),
      combinedLatDir: combinedLat < 0 ? 'S' : (job.latDecDir || 'N'),
      combinedLonDir: combinedLon < 0 ? 'W' : (job.lonDecDir || 'W'),
      latDecDir: combinedLat < 0 ? 'S' : (job.latDecDir || 'N'),
      lonDecDir: combinedLon < 0 ? 'W' : (job.lonDecDir || 'W'),
      latDMS: job.latDMS || { d: '', m: '', s: '', dir: 'N' },
      lonDMS: job.lonDMS || { d: '', m: '', s: '', dir: 'W' },
      flightTimeValue: job.estHoursMin || '',
      flightTimeUnit: 'Hours',
      dispatcherEmail: job.dispatcherEmail || '',
    });
    if (isMerged) notify(`Merged ${jobs.length} work orders into one mission log (${combinedAcres.toFixed(2)} AC total).`, 'success');
  };

  const startBulkMissionQueue = (jobs) => {
    if (!Array.isArray(jobs) || jobs.length === 0) return;
    setBulkMissionQueue(jobs.slice(1));
    handleLogMission(jobs[0]);
  };

  const startFieldMissionQueue = (workOrder) => {
    const rawFields = Array.isArray(workOrder?.fields) ? workOrder.fields : [];
    const fields = rawFields.flatMap((field, index) => splitMultiPolygonField({ ...field, id: field.id || field._fid || `${workOrder.id}-field-${index + 1}` }));
    if (fields.length === 0) return handleLogMission(workOrder);
    const fieldJobs = fields.map((field, index) => ({
      ...workOrder,
      title: field.name || `${workOrder.title || workOrder.customer || 'Field'} ${index + 1}`,
      acres: field.acres ?? '',
      fields: [{ ...field, id: field.id || field._fid || `${workOrder.id}-field-${index + 1}` }],
      isFieldLog: true,
      kmlData: field.kmlData || workOrder.kmlData || null,
      kmlFileName: field.kmlFileName || workOrder.kmlFileName || '',
      finalLat: field.finalLat || field.latDec || workOrder.finalLat || workOrder.latDec || '',
      finalLon: field.finalLon || field.lonDec || workOrder.finalLon || workOrder.lonDec || '',
      latDec: field.latDec || field.finalLat || workOrder.latDec || workOrder.finalLat || '',
      lonDec: field.lonDec || field.finalLon || workOrder.lonDec || workOrder.finalLon || '',
      chemical: field.chemical || workOrder.chemical || '',
      appRate: field.appRate || workOrder.appRate || '',
    }));
    startBulkMissionQueue(fieldJobs);
  };

  const handleKmlUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const kmlData = event.target?.result || null;
      if (kmlData) {
        setMissionState((prev) => ({ ...prev, kmlData, kmlFileName: file.name }));
        notify('Boundary file attached to mission log.', 'success');
      }
    };
    reader.readAsText(file);
  };

  const derived = useMemo(() => {
    const [hours, minutes] = (notamState.localStartTime || '00:00').split(':');
    const utcHourNum = ((parseInt(hours, 10) || 0) - (company.timezone || -6) + 24) % 24;
    const utcHour = String(utcHourNum).padStart(2, '0');
    return { utcStart: `${utcHour}${minutes || '00'}` };
  }, [notamState.localStartTime, company.timezone]);

  const generateNotamScript = () => {
    const exemptionCert = certifications.find((c) => c.name === 'FAA 44807');
    const exemptionNo = exemptionCert ? exemptionCert.licenseNumber : (company.exemption || 'N/A');

    const latDir = notamState.coordType === 'DMS' ? (notamState.latDMS?.dir || 'N') : (notamState.latDecDir || 'N');
    const lonDir = notamState.coordType === 'DMS' ? (notamState.lonDMS?.dir || 'W') : (notamState.lonDecDir || 'W');

    const latInput = notamState.coordType === 'DMS'
      ? `${notamState.latDMS?.d || 0} ${notamState.latDMS?.m || 0} ${notamState.latDMS?.s || 0}`
      : notamState.latDec;
    const lonInput = notamState.coordType === 'DMS'
      ? `${notamState.lonDMS?.d || 0} ${notamState.lonDMS?.m || 0} ${notamState.lonDMS?.s || 0}`
      : notamState.lonDec;

    const fLat = formatToNotamDMS(latInput, false);
    const fLon = formatToNotamDMS(lonInput, true);

    return `!FDC UAS ${notamState.notamNumber || 'XXXX'} AIRSPACE UAS OPS ${company.name || 'SPRAY OPS'} PART 137 ARIAL APPLICATION 0.5NM RADIUS OF ${fLat}${latDir}${fLon}${lonDir} SFC-200FT AGL. PURSUANT TO EXEMPTION ${exemptionNo}. ${notamState.date || 'YYYY-MM-DD'} ${derived.utcStart} UTC-${notamState.duration || '4'} HRS.`;
  };

  const handleDelete = (collection, id) => {
    const collectionMap = {
      flight_logs: 'flight_logs',
      notam_logs: 'notam_logs',
      customers: 'customers',
      products: 'products',
      certifications: 'certifications',
      maintenance_records: 'maintenance_records',
      equipment: 'equipment',
      faa_reports: 'faa_reports',
    };

    // Capture record snapshot before deleting so it can be reverted
    const snapshotLookup = {
      flight_logs: logs,
      notam_logs: notams,
      customers,
      products,
      certifications,
      maintenance_records: maintenanceRecords,
      equipment: equipmentList,
      faa_reports: faaReports,
    };
    const snapshot = (snapshotLookup[collection] || []).find((r) => r.id === id) || null;

    if (collectionMap[collection]) {
      deleteTenantRecord(collectionMap[collection], id).catch((err) => {
        notify(`Delete sync failed for ${collection}: ${err.message}`, 'error');
      });
      logActivity('delete', `Deleted ${collection.replace(/_/g, ' ')} record`, {
        collection,
        recordId: id,
        snapshot,
      });
    }

    if (collection === 'flight_logs') {
      setLogs((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'notam_logs') {
      setNotams((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'customers') {
      setCustomers((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'products') {
      setProducts((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'certifications') {
      setCertifications((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'maintenance_records') {
      setMaintenanceRecords((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'equipment') {
      setEquipmentList((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
    if (collection === 'faa_reports') {
      setFaaReports((prev) => prev.filter((item) => item.id !== id || !isTenantRecord(item)));
    }
  };

  const handleRevert = (event) => {
    const { action, collection, recordId, snapshot } = event;
    if (!collection || !recordId) return;

    // Map collection → state setter (upsert: replace if exists, else prepend)
    const upsertState = (col, rec) => {
      const replacer = (prev) => {
        const idx = prev.findIndex((r) => r.id === rec.id);
        if (idx !== -1) { const next = [...prev]; next[idx] = rec; return next; }
        return [rec, ...prev];
      };
      if (col === 'flight_logs') setLogs(replacer);
      else if (col === 'notam_logs') setNotams(replacer);
      else if (col === 'customers') setCustomers(replacer);
      else if (col === 'products') setProducts(replacer);
      else if (col === 'certifications') setCertifications(replacer);
      else if (col === 'maintenance_records') setMaintenanceRecords(replacer);
      else if (col === 'equipment') setEquipmentList(replacer);
      else if (col === 'faa_reports') setFaaReports(replacer);
      else if (col === 'work_orders') setWorkOrders(replacer);
    };

    const removeFromState = (col, id) => {
      const filter = (prev) => prev.filter((r) => r.id !== id);
      if (col === 'flight_logs') setLogs(filter);
      else if (col === 'notam_logs') setNotams(filter);
      else if (col === 'customers') setCustomers(filter);
      else if (col === 'products') setProducts(filter);
      else if (col === 'certifications') setCertifications(filter);
      else if (col === 'maintenance_records') setMaintenanceRecords(filter);
      else if (col === 'equipment') setEquipmentList(filter);
      else if (col === 'faa_reports') setFaaReports(filter);
      else if (col === 'work_orders') setWorkOrders(filter);
    };

    if (action === 'delete' && snapshot) {
      // Restore the deleted record
      upsertState(collection, snapshot);
      persistRecord(collection, snapshot);
      logActivity('revert', `Restored deleted ${collection.replace(/_/g, ' ')} record`);
      notify('Record restored successfully.', 'success');
    } else if (action === 'create') {
      // Undo the create — remove the record
      removeFromState(collection, recordId);
      deleteTenantRecord(collection, recordId).catch(() => {});
      logActivity('revert', `Undid creation of ${collection.replace(/_/g, ' ')} record`);
      notify('Create action undone.', 'success');
    } else if (action === 'update' && snapshot) {
      // Restore pre-update state
      upsertState(collection, snapshot);
      persistRecord(collection, snapshot);
      logActivity('revert', `Reverted ${collection.replace(/_/g, ' ')} record to previous state`);
      notify('Record reverted to previous state.', 'success');
    } else {
      notify('Cannot revert this action — no snapshot available.', 'error');
    }
    // Mark the activity log entry as reverted
    setActivityLog((prev) => prev.map((e) => e.id === event.id ? { ...e, reverted: true } : e));
  };

  const handleSmartRouteComplete = (job) => {
    const gpa = parseFloat(job.appRate) || 2;
    const acres = parseFloat(job.acres) || 0;
    const gallons = (gpa * acres).toFixed(2);
    setCompletionEmail({
      workOrderId: job.id,
      to: job.dispatcherEmail || '',
      customer: job.customer || '',
      location: job.locationName || job.title || '',
      date: job.date || new Date().toISOString().slice(0, 10),
      pilot: customUser?.username || '',
      chemical: job.chemical || job.product || '',
      chemRate: 0,
      ozApplied: null,
      fieldArea: acres,
      treatedAcreage: acres,
      gallons,
      gpa,
      // editable copies
      editFieldArea: String(acres),
      editTreatedAcres: String(acres),
      editGallons: gallons,
      completedTime: '',
    });
  };

  const handleMissionSubmit = async (e, newCustData, newProdData, sendEmail = false) => {
    if (e && e.preventDefault) e.preventDefault();

    // Guard against double-submission (e.g., double-click or onCancel race)
    if (missionSavingRef.current) return;
    missionSavingRef.current = true;
    window.setTimeout(() => { missionSavingRef.current = false; }, 1500);

    if (!missionState.picName) {
      notify('A Pilot-in-Command must be assigned before saving a mission.', 'error');
      missionSavingRef.current = false;
      return;
    }

    let c = missionState.customer;
    if (newCustData && newCustData.name) {
      c = newCustData.name;
      setCustomers((prev) => [...prev, stampTenant({ ...newCustData, id: `c-${Date.now()}`, timestamp: new Date().toISOString() })]);
    }

    let chemicals = Array.isArray(missionState.chemicals) && missionState.chemicals.length > 0
      ? missionState.chemicals
      : (missionState.chemical ? [missionState.chemical] : []);
    if (newProdData && newProdData.name) {
      chemicals = [...new Set([...chemicals, newProdData.name])];
      setProducts((prev) => [...prev, stampTenant({ ...newProdData, id: `p-${Date.now()}`, timestamp: new Date().toISOString() })]);
    }
    const p = chemicals.join(', ');

    let finalCrop = missionState.whatWasTreated;
    if (missionState.whatWasTreated === 'ADD_NEW') {
      finalCrop = missionState.customCrop;
    }

    // Deduct product inventory by chemical rate only: oz/ac * acres (independent of GPA).
    const treatedAcres = parseFloat(missionState.treatedAcreage) || parseFloat(missionState.totalAcreage) || 0;
    let chemRateOzPerAc = 0;
    if (chemicals.length > 0 && treatedAcres > 0) {
      const inventoryUpdates = new Map();
      chemicals.forEach((chemical) => {
        const prodDoc = tenantProducts.find((prod) => prod.name === chemical);
        if (!prodDoc?.id) return;
        const rateOzPerAc = parseFloat(prodDoc.defaultRate) || 0;
        if (!chemRateOzPerAc) chemRateOzPerAc = rateOzPerAc;
        if (rateOzPerAc > 0) inventoryUpdates.set(prodDoc.id, Math.max(0, (parseFloat(prodDoc.inventory) || 0) - ((rateOzPerAc * treatedAcres) / 128)));
      });
      if (inventoryUpdates.size > 0) setProducts((prev) => prev.map((prod) => inventoryUpdates.has(prod.id) ? { ...prod, inventory: inventoryUpdates.get(prod.id).toFixed(2) } : prod));
    }

    // Compute flight time in minutes
    let mins = parseFloat(missionState.flightTimeValue) || 0;
    if (missionState.flightTimeUnit === 'Hours') mins = mins * 60;

    // Compute coordinates
    let lat = 0, lon = 0;
    if (missionState.coordType === 'Decimal') {
      lat = Math.abs(parseFloat(missionState.latDec || 0)) * (missionState.latDecDir === 'S' ? -1 : 1);
      lon = Math.abs(parseFloat(missionState.lonDec || 0)) * (missionState.lonDecDir === 'E' ? 1 : -1);
    } else if (missionState.coordType === 'DMS') {
      lat = (parseFloat(missionState.latDMS.d || 0) + parseFloat(missionState.latDMS.m || 0) / 60 + parseFloat(missionState.latDMS.s || 0) / 3600) * (missionState.latDMS.dir === 'S' ? -1 : 1);
      lon = (parseFloat(missionState.lonDMS.d || 0) + parseFloat(missionState.lonDMS.m || 0) / 60 + parseFloat(missionState.lonDMS.s || 0) / 3600) * (missionState.lonDMS.dir === 'W' ? -1 : 1);
    }

    const finalState = {
      ...stampTenant(missionState),
      picUsername: customUser.username,
      flightTimeMinutes: mins,
      coordinates: missionState.coordType === 'Decimal' ? `${lat}, ${lon}` : `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
      finalLat: lat,
      finalLon: lon,
      whatWasTreated: finalCrop,
      customer: c,
      chemical: p,
      chemicals,
    };
    // Never persist the sub-log group builder state onto a saved log — otherwise re-opening
    // that log for a simple edit later would re-trigger the multi-entry creation branch below
    // and duplicate every sub log instead of updating the one record being edited.
    delete finalState.fieldLogGroups;
    // Never persist the creation-time work-order-revert map — otherwise re-opening a saved,
    // already-completed log for a later edit and cancelling would revert its work order to
    // whatever status it had before this log was first saved.
    delete finalState.originalWorkOrderStatuses;

    // Editing an already-saved log should always update that single record in place.
    const isUpdate = !!missionState.id && logs.some((l) => l.id === missionState.id);

    const fieldLogGroups = Array.isArray(missionState.fieldLogGroups) ? missionState.fieldLogGroups : [];
    if (fieldLogGroups.length > 0) {
      if (fieldLogGroups.some((group) => !group.date || !group.startTime || !(group.selectedAircraft || []).length)) {
        notify('Each log requires a date, start time, and aircraft assignment.', 'error');
        return;
      }
      const sourceFieldIds = new Set((missionState.sourceFieldIds || (missionState.sourceFields || []).map((field) => field.id)).filter(Boolean));
      const groupedFieldIds = new Set(fieldLogGroups.flatMap((group) => group.fieldIds || []).filter(Boolean));
      const unassignedFieldCount = [...sourceFieldIds].filter((id) => !groupedFieldIds.has(id)).length;
      if (isUpdate && unassignedFieldCount > 0) {
        notify(`Assign all ${sourceFieldIds.size} source fields to sub-logs before replacing this saved log. ${unassignedFieldCount} remain unassigned.`, 'error');
        return;
      }
      const entries = fieldLogGroups.map((group, index) => {
        const [startHour, startMinute] = group.startTime.split(':').map(Number);
        const [endHour, endMinute] = (group.endTime || group.startTime).split(':').map(Number);
        let minutes = ((endHour * 60 + endMinute) - (startHour * 60 + startMinute) + 1440) % 1440;
        if (minutes === 0 && group.endTime) minutes = 1440;
        const lat = parseFloat(group.latDec) * (group.latDecDir === 'S' ? -1 : 1);
        const lon = parseFloat(group.lonDec) * (group.lonDecDir === 'W' ? -1 : 1);
        return {
          ...finalState,
          id: isUpdate ? (fieldLogGroups.length === 1 ? missionState.id : `${missionState.id}-${group.id}`) : `log-${Date.now()}-${index}`,
          date: group.date,
          startTime: group.startTime,
          endTime: group.endTime || group.startTime,
          flightTimeMinutes: minutes,
          flightTimeValue: (minutes / 60).toFixed(1),
          flightTimeUnit: 'Hours',
          locationName: group.fieldName,
          totalAcreage: group.acres,
          treatedAcreage: group.acres,
          kmlData: group.kmlData,
          kmlFileName: `${group.fieldName} boundaries`,
          sourceFieldIds: group.fieldIds,
          sourceFields: (missionState.sourceFields || []).filter((field) => (group.fieldIds || []).includes(field.id)),
          isFieldLog: true,
          selectedAircraft: group.selectedAircraft,
          latDec: group.latDec,
          lonDec: group.lonDec,
          latDecDir: group.latDecDir,
          lonDecDir: group.lonDecDir,
          finalLat: lat,
          finalLon: lon,
          coordinates: `${lat}, ${lon}`,
          windSpeed: group.windSpeed,
          windDirection: group.windDirection,
          temp: group.temp,
          tempUnit: group.tempUnit,
          humidity: group.humidity,
          windMax: group.windMax,
          windGust: group.windGust,
          windGustOnSite: group.windGustOnSite,
          windSpeedText: group.windSpeedText,
          windDirectionText: group.windDirectionText,
          tempText: group.tempText,
          humidityText: group.humidityText,
          wxSource: group.wxSource,
          wxKey: group.wxKey,
        };
      });
      try {
        await Promise.all(entries.map((entry) => upsertTenantRecord('flight_logs', entry)));
        if (isUpdate && !entries.some((entry) => entry.id === missionState.id)) await deleteTenantRecord('flight_logs', missionState.id);
      } catch (err) {
        notify(isUpdate
          ? `Sub-log save failed; the original log was kept. ${err.message}`
          : `Sub-log save failed. ${err.message}`, 'error');
        return;
      }
      setLogs((prev) => [...entries, ...prev.filter((log) => !isUpdate || log.id !== missionState.id)]);
      const allNewFieldIds = new Set(entries.flatMap((entry) => entry.sourceFieldIds || []));
      const completedWorkOrderIds = (missionState.workOrderIds || []).filter((workOrderId) => {
        const workOrder = tenantWorkOrders.find((item) => item.id === workOrderId);
        const allFieldIds = expandWorkOrderFieldIds(workOrder);
        const priorFieldIds = logs.filter((log) => log.workOrderId === workOrderId).flatMap((log) => log.sourceFieldIds || []);
        return allFieldIds.length === 0 || allFieldIds.every((id) => allNewFieldIds.has(id) || priorFieldIds.includes(id));
      });
      if (completedWorkOrderIds.length > 0) {
        const idSet = new Set(completedWorkOrderIds);
        setTenantWorkOrders((prev) => prev.map((workOrder) => idSet.has(workOrder.id) ? { ...workOrder, status: 'Completed' } : workOrder));
      }
      setMissionState(defaultLogState);
      notify(`Saved ${entries.length} complete field log${entries.length === 1 ? '' : 's'}.`, 'success');
      logActivity('create', `Logged ${entries.length} field mission${entries.length === 1 ? '' : 's'}`, { collection: 'flight_logs' });
      return;
    }

    if (!finalState.date || !finalState.startTime) {
      notify('Date and start time are required.', 'error');
      return;
    }

    // Save per-crop settings to localStorage for future auto-fill
    if (finalCrop) {
      const cropKey = `sprayops_crop_${finalCrop.toLowerCase().replace(/\s+/g, '_')}`;
      const spraySettings = {
        targetPest: missionState.targetPest,
        nozzleDesc: missionState.nozzleDesc,
        targetDistance: missionState.targetDistance,
        swathWidth: missionState.swathWidth,
        pumpPressure: missionState.pumpPressure,
        travelSpeed: missionState.travelSpeed,
        speedUnit: missionState.speedUnit,
        driftPractices: missionState.driftPractices,
      };
      try {
        localStorage.setItem(cropKey, JSON.stringify(spraySettings));
        // Also save as last-used settings for auto-fill on next form open
        localStorage.setItem('sprayops_last_spray_settings', JSON.stringify({ ...spraySettings, whatWasTreated: finalCrop }));
        // Save custom crop to persistent list
        if (missionState.whatWasTreated === 'ADD_NEW' && finalCrop) {
          const existing = JSON.parse(localStorage.getItem('sprayops_custom_crops') || '[]');
          if (!existing.includes(finalCrop)) {
            localStorage.setItem('sprayops_custom_crops', JSON.stringify([...existing, finalCrop]));
          }
        }
      } catch (_) {}
    }

    // The log ID is always assigned when the form opens (handleLogMission or "Log Mission" button).
    // Use the existing ID if editing a saved log, or the pre-assigned new-log ID.
    const logId = missionState.id || `log-${Date.now()}`;
    const logEntry = { ...finalState, id: logId };
    if (Array.isArray(missionState.sourceFields) && missionState.sourceFields.length > 0) {
      logEntry.sourceFields = missionState.sourceFields;
      logEntry.sourceFieldIds = missionState.sourceFieldIds || missionState.sourceFields.map((field) => field.id).filter(Boolean);
      logEntry.isFieldLog = !!missionState.isFieldLog;
    }
    // Capture before-snapshot for revert
    const beforeFlight = isUpdate ? (logs.find((l) => l.id === logId) || null) : null;

    // Use functional updater so we always see current state — avoids stale closure duplicates.
    // If the ID already exists in the array, update in-place; otherwise prepend as new.
    setLogs((prev) => {
      const idx = prev.findIndex((l) => l.id === logId);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = logEntry;
        return next;
      }
      return [logEntry, ...prev];
    });

    // Firestore upsert is idempotent — safe to call for both create and update
    persistRecord('flight_logs', logEntry);

    // Complete a multi-field work order only after every field has its own mission log.
    const linkedWorkOrderIds = Array.isArray(missionState.workOrderIds) && missionState.workOrderIds.length > 0
      ? missionState.workOrderIds
      : (missionState.workOrderId ? [missionState.workOrderId] : []);
    const completedWorkOrderIds = linkedWorkOrderIds.filter((workOrderId) => {
      if (!missionState.isFieldLog) return true;
      const workOrder = tenantWorkOrders.find((item) => item.id === workOrderId);
      const fieldIds = expandWorkOrderFieldIds(workOrder);
      if (fieldIds.length === 0) return true;
      const loggedFieldIds = new Set([
        ...logs.filter((log) => log.workOrderId === workOrderId).flatMap((log) => log.sourceFieldIds || []),
        ...(missionState.sourceFieldIds || []),
      ]);
      return fieldIds.every((fieldId) => loggedFieldIds.has(fieldId));
    });
    if (completedWorkOrderIds.length > 0) {
      const idSet = new Set(completedWorkOrderIds);
      setTenantWorkOrders((prev) => prev.map((w) => (idSet.has(w.id) ? { ...w, status: 'Completed' } : w)));
    }

    // Build email payload for both create and update
    const emailPayload = (() => {
      const fieldArea = parseFloat(finalState.totalAcreage) || parseFloat(finalState.treatedAcreage) || 0;
      const treatedAcresEmail = parseFloat(finalState.treatedAcreage) || fieldArea;
      const gallons = (parseFloat(finalState.appRate) || 0) * treatedAcresEmail;
      const ozApplied = chemRateOzPerAc > 0 ? (chemRateOzPerAc * treatedAcresEmail).toFixed(2) : null;
      return {
        to: finalState.dispatcherEmail || '',
        customer: c || 'Unknown',
        location: finalState.locationName || '',
        date: finalState.date || '',
        pilot: customUser.username || '',
        chemical: p || '',
        chemRate: chemRateOzPerAc,
        ozApplied,
        fieldArea,
        treatedAcreage: treatedAcresEmail,
        gallons: gallons.toFixed(2),
      };
    })();

    if (sendEmail) {
      setCompletionEmail(emailPayload);
    }

    const nextQueuedJob = bulkMissionQueue[0];
    if (nextQueuedJob) {
      setBulkMissionQueue((queue) => queue.slice(1));
      handleLogMission(nextQueuedJob, {
        whatWasTreated: missionState.whatWasTreated,
        customCrop: missionState.customCrop,
        targetPest: missionState.targetPest,
        nozzleDesc: missionState.nozzleDesc,
        targetDistance: missionState.targetDistance,
        swathWidth: missionState.swathWidth,
        pumpPressure: missionState.pumpPressure,
        travelSpeed: missionState.travelSpeed,
        speedUnit: missionState.speedUnit,
        driftPractices: missionState.driftPractices,
        chemical: missionState.chemical,
        chemicals: missionState.chemicals,
        appRate: missionState.appRate,
        selectedAircraft: missionState.selectedAircraft,
        dispatcherEmail: missionState.dispatcherEmail,
      });
    } else {
      setMissionState(defaultLogState);
    }

    if (isUpdate) {
      notify('Flight log updated.', 'success');
      logActivity('update', `Flight updated: ${c || 'Unknown'} at ${finalState.locationName || 'Unknown'} (${finalState.treatedAcreage || 0} ac)`, { collection: 'flight_logs', recordId: logId, snapshot: beforeFlight });
    } else {
      notify('Flight logged successfully.', 'success');
      logActivity('create', `Flight logged: ${c || 'Unknown'} at ${finalState.locationName || 'Unknown'} (${finalState.treatedAcreage || 0} ac)`, { collection: 'flight_logs', recordId: logId });
    }
  };

  // Quick multi-row entry for catching up on a backlog of flights after a busy stretch —
  // skips the full form's weather/drift/coordinate detail and just records the essentials.
  const handleBulkMissionSubmit = (rows) => {
    const validRows = (rows || []).filter((r) => r.date && r.customer);
    if (validRows.length === 0) {
      notify('Add at least one row with a date and customer before saving.', 'error');
      return;
    }

    const newEntries = [];
    const linkedWorkOrderIds = [];

    validRows.forEach((row, idx) => {
      const acres = parseFloat(row.acres) || 0;
      if (row.chemical && acres > 0) {
        const prodDoc = tenantProducts.find((p) => p.name === row.chemical);
        if (prodDoc && prodDoc.id) {
          const rateOzPerAc = parseFloat(prodDoc.defaultRate) || 0;
          if (rateOzPerAc > 0) {
            const usedGallons = (rateOzPerAc * acres) / 128;
            const currentInv = parseFloat(prodDoc.inventory) || 0;
            const newInv = Math.max(0, currentInv - usedGallons);
            setProducts((prev) => prev.map((p) => (p.id === prodDoc.id ? { ...p, inventory: newInv.toFixed(2) } : p)));
          }
        }
      }
      const entry = stampTenant({
        id: `log-${Date.now()}-${idx}`,
        picUsername: customUser.username,
        date: row.date,
        startTime: row.startTime || '08:00',
        endTime: row.endTime || '10:00',
        customer: row.customer,
        locationName: row.locationName || row.customer,
        chemical: row.chemical || '',
        appRate: row.appRate || '',
        totalAcreage: row.acres || '',
        treatedAcreage: row.acres || '',
        selectedAircraft: row.aircraftId ? [row.aircraftId] : [],
        workOrderId: row.workOrderId || '',
        bulkLogged: true,
      });
      newEntries.push(entry);
      if (row.workOrderId) linkedWorkOrderIds.push(row.workOrderId);
    });

    setLogs((prev) => [...newEntries, ...prev]);
    newEntries.forEach((entry) => persistRecord('flight_logs', entry));

    if (linkedWorkOrderIds.length > 0) {
      const idSet = new Set(linkedWorkOrderIds);
      setTenantWorkOrders((prev) => prev.map((w) => (idSet.has(w.id) ? { ...w, status: 'Completed' } : w)));
    }

    notify(`Logged ${newEntries.length} mission${newEntries.length === 1 ? '' : 's'}.`, 'success');
    logActivity('create', `Bulk-logged ${newEntries.length} flight${newEntries.length === 1 ? '' : 's'}`, { collection: 'flight_logs' });
  };

  const handleNotamSubmit = () => {
    if (!notamState.date || !notamState.notamNumber) {
      notify('NOTAM date and number are required.', 'error');
      return;
    }
    const newNotam = { ...stampTenant(notamState), id: `notam-${Date.now()}` };
    setNotams((prev) => [newNotam, ...prev]);
    persistRecord('notam_logs', newNotam);
    setNotamState(defaultNotamState);
    notify('NOTAM archived successfully.', 'success');
    logActivity('create', `NOTAM ${notamState.notamNumber} archived`, { collection: 'notam_logs', recordId: newNotam.id });
  };

  const handleNotamCreateBubble = (record) => {
    const newNotam = { ...stampTenant(record), id: `notam-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` };
    setNotams((prev) => [newNotam, ...prev]);
    persistRecord('notam_logs', newNotam);
    logActivity('create', `NOTAM bubble drafted (${(record.workOrderIds || []).length} jobs)`, { collection: 'notam_logs', recordId: newNotam.id });
    return newNotam;
  };

  const handleNotamPatch = (id, patch) => {
    const existing = notams.find((n) => n.id === id);
    if (!existing) return;
    const updated = { ...existing, ...patch };
    setNotams((prev) => prev.map((n) => (n.id === id ? updated : n)));
    persistRecord('notam_logs', updated);
  };

  const handleCustomerSubmit = () => {
    if (!customerState.name) {
      notify('Customer name is required.', 'error');
      return;
    }
    const uname = customUser?.username || '';
    const beforeCustomer = customerState.id ? (customers.find((c) => c.id === customerState.id) || null) : null;
    let custId = customerState.id;
    if (customerState.id) {
      setCustomers((prev) => prev.map((item) => (item.id === customerState.id && isTenantRecord(item) ? stampTenant({ ...customerState, createdBy: item.createdBy }) : item)));
      persistRecord('customers', stampTenant({ ...customerState, createdBy: customerState.createdBy }));
    } else {
      const newCustomer = stampTenant({ ...customerState, id: `c-${Date.now()}`, createdBy: uname });
      custId = newCustomer.id;
      setCustomers((prev) => [...prev, newCustomer]);
      persistRecord('customers', newCustomer);
    }
    setCustomerState(defaultCustomerState);
    notify('Customer saved.', 'success');
    logActivity(customerState.id ? 'update' : 'create', `Customer ${customerState.name} ${customerState.id ? 'updated' : 'added'}`, { collection: 'customers', recordId: custId, snapshot: beforeCustomer });
  };

  const handleProductSubmit = () => {
    if (!productState.name) {
      notify('Product name is required.', 'error');
      return;
    }
    const uname = customUser?.username || '';
    const beforeProduct = productState.id ? (products.find((p) => p.id === productState.id) || null) : null;
    let prodId = productState.id;
    if (productState.id) {
      setProducts((prev) => prev.map((item) => (item.id === productState.id && isTenantRecord(item) ? stampTenant({ ...productState, createdBy: item.createdBy }) : item)));
      persistRecord('products', stampTenant({ ...productState, createdBy: productState.createdBy }));
    } else {
      const newProduct = stampTenant({ ...productState, id: `p-${Date.now()}`, createdBy: uname });
      prodId = newProduct.id;
      setProducts((prev) => [...prev, newProduct]);
      persistRecord('products', newProduct);
    }
    setProductState(defaultProductState);
    notify('Product saved.', 'success');
    logActivity(productState.id ? 'update' : 'create', `Product ${productState.name} ${productState.id ? 'updated' : 'added'}`, { collection: 'products', recordId: prodId, snapshot: beforeProduct });
  };

  const handleCertSubmit = () => {
    if (!certState.name) {
      notify('Certification type is required.', 'error');
      return;
    }
    const beforeCert = certState.id ? (certifications.find((c) => c.id === certState.id) || null) : null;
    let certId = certState.id;
    if (certState.id) {
      setCertifications((prev) => prev.map((item) => (item.id === certState.id && isTenantRecord(item) ? stampTenant(certState) : item)));
      persistRecord('certifications', stampTenant(certState));
    } else {
      const newCert = stampTenant({ ...certState, id: `cert-${Date.now()}` });
      certId = newCert.id;
      setCertifications((prev) => [...prev, newCert]);
      persistRecord('certifications', newCert);
    }
    setCertState(defaultCertState);
    notify('Certification saved.', 'success');
    logActivity(certState.id ? 'update' : 'create', `Certification ${certState.name} ${certState.id ? 'updated' : 'added'}`, { collection: 'certifications', recordId: certId, snapshot: beforeCert });
  };

  const handleExportInvoices = () => {
    if (tenantCustomers.length === 0) return notify('No customers to export.', 'error');
    if (!tenantLogs || tenantLogs.length === 0) return notify('No flight logs available to bill.', 'error');

    const headers = ['InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'ServiceDate', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity'];
    const csvRows = [headers.join(',')];
    const today = new Date();
    const invDate = today.toLocaleDateString('en-US');
    today.setDate(today.getDate() + 30);
    const dueDate = today.toLocaleDateString('en-US');

    let billedItemsCount = 0;
    tenantCustomers.forEach((customer) => {
      const customerLogs = tenantLogs.filter((log) => log.customer === customer.name);
      if (customerLogs.length > 0) {
        const invoiceNo = `INV-${customer.name.substring(0, 3).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
        customerLogs.forEach((log) => {
          const escapeCSV = (str) => `"${String(str || '').replace(/"/g, '""')}"`;
          const acres = parseFloat(log.treatedAcreage) || parseFloat(log.totalAcreage) || 0;
          const crop = log.whatWasTreated === 'ADD_NEW' ? log.customCrop : log.whatWasTreated;
          const desc = `Flight on ${log.date} at ${log.locationName || 'N/A'} - Crop: ${crop || 'N/A'} - Chemical: ${log.chemical || 'N/A'}`;

          csvRows.push([
            escapeCSV(invoiceNo),
            escapeCSV(customer.name),
            escapeCSV(invDate),
            escapeCSV(dueDate),
            escapeCSV(log.date),
            escapeCSV('Aerial Application'),
            escapeCSV(desc),
            escapeCSV(acres),
          ].join(','));
          billedItemsCount += 1;
        });
      }
    });

    if (billedItemsCount === 0) {
      return notify('None of your customers have completed flight logs to bill.', 'error');
    }

    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `QuickBooks_Invoices_${new Date().toISOString().slice(0, 10)}.csv`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    notify(`Exported ${billedItemsCount} billable flights!`, 'success');
  };

  const saveFleetToFirestore = async (fleetData) => {
    if (customUser?.role !== 'Manager' || !currentTenantId) return;
    try {
      const fleet = Array.isArray(fleetData) ? fleetData : [];
      const companyRef = doc(db, 'artifacts', appId, 'public', 'data', 'saas_companies', currentTenantId);
      await setDoc(companyRef, { fleet }, { merge: true });
      notify('Fleet saved.', 'success');
    } catch (err) {
      notify(`Fleet save failed: ${err.message}`, 'error');
    }
  };

  // When an aircraft's N-number (id) is edited, propagate the change to every work order and
  // mission log that referenced the old id — otherwise those records keep pointing at a dead id
  // and re-selecting the aircraft in the log form just appends the new id alongside the stale one.
  const renameAircraftReferences = (oldId, newId) => {
    if (!oldId || !newId || oldId === newId) return;
    const remap = (arr) => (Array.isArray(arr) ? [...new Set(arr.map((a) => (a === oldId ? newId : a)))] : arr);
    let woCount = 0;
    let logCount = 0;
    setTenantWorkOrders((prev) => prev.map((w) => {
      if (!Array.isArray(w.selectedAircraft) || !w.selectedAircraft.includes(oldId)) return w;
      woCount += 1;
      return { ...w, selectedAircraft: remap(w.selectedAircraft) };
    }));
    setLogs((prev) => prev.map((l) => {
      if (!isTenantRecord(l) || !Array.isArray(l.selectedAircraft) || !l.selectedAircraft.includes(oldId)) return l;
      logCount += 1;
      const updated = { ...l, selectedAircraft: remap(l.selectedAircraft) };
      persistRecord('flight_logs', updated);
      return updated;
    }));
    if (woCount > 0 || logCount > 0) {
      notify(`Updated aircraft ID on ${woCount} work order${woCount === 1 ? '' : 's'} and ${logCount} mission log${logCount === 1 ? '' : 's'}.`, 'success');
    }
  };

  // Lets the ledger table assign/change aircraft on a saved log without opening the full edit form
  const handleAssignAircraftToLog = (logId, selectedAircraft) => {
    setLogs((prev) => prev.map((l) => {
      if (l.id !== logId) return l;
      const updated = { ...l, selectedAircraft };
      persistRecord('flight_logs', updated);
      return updated;
    }));
  };

  const handleAssignPicToLog = (logId, picName) => {
    setLogs((prev) => prev.map((log) => {
      if (log.id !== logId) return log;
      const updated = { ...log, picName };
      persistRecord('flight_logs', updated);
      return updated;
    }));
  };

  const handleCompanySettingsSave = async (event) => {
    event?.preventDefault();
    if (customUser?.role !== 'Manager') {
      notify('Only managers can update company settings.', 'error');
      return;
    }

    if (!currentTenantId) {
      notify('Unable to resolve tenant for settings save.', 'error');
      return;
    }

    try {
      const latestSubscription = await getOrCreateSubscription(currentTenantId);
      setSubscription(latestSubscription);

      const fleet = Array.isArray(company?.fleet) ? company.fleet : [];
      const allowed = getAllowedFleetCount(latestSubscription);
      if (fleet.length > allowed) {
        notify(`Cannot save company settings: fleet has ${fleet.length} aircraft but plan allows ${allowed}.`, 'error');
        return;
      }

      const payload = {
        ...company,
        fleet,
        tenantId: currentTenantId,
      };

      const companyRef = doc(db, 'artifacts', appId, 'public', 'data', 'saas_companies', currentTenantId);
      await setDoc(companyRef, payload, { merge: true });
      notify('Command settings saved.', 'success');
      logActivity('settings', 'Company settings updated');
    } catch (err) {
      notify(`Command settings save failed: ${err.message}`, 'error');
    }
  };

  const handlePasswordChanged = () => {
    setCustomUser((prev) => (prev ? { ...prev } : prev));
  };

  const handleProfileNameChanged = (nextName) => {
    const trimmed = String(nextName || '').trim();
    if (!trimmed) return;
    setCustomUser((prev) => (prev ? { ...prev, username: trimmed } : prev));
  };

  const handleSubscriptionChanged = (nextSubscription) => {
    if (!nextSubscription) return;
    setSubscription(nextSubscription);
  };

  const displayName = customUser?.username || customUser?.email?.split('@')?.[0] || 'User';

  const userRole = customUser?.role;
  const tabs = [
    ...(userRole !== 'Dispatcher' ? [{ id: 'dashboard', icon: ShieldCheck, label: 'Dashboard' }] : []),
    ...(userRole !== 'Dispatcher' ? [{ id: 'schedule', icon: CalendarDays, label: 'Schedule' }] : [{ id: 'dispatch', icon: Send, label: 'My Orders' }]),
    ...(userRole !== 'Dispatcher' ? [{ id: 'smart-route', icon: Navigation, label: 'Smart Route' }] : []),
    { id: 'work-orders', icon: Briefcase, label: 'Work Order Archive' },
    { id: 'customers', icon: Users, label: 'Customers' },
    { id: 'products', icon: FlaskConical, label: 'Products' },
    ...(userRole !== 'Dispatcher' ? [
      { id: 'fleet', icon: Plane, label: 'Aircraft Fleet' },
      { id: 'certifications', icon: Award, label: 'Certifications' },
      { id: 'maintenance', icon: Wrench, label: 'Maintenance' },
      { id: 'log', icon: FileText, label: 'Mission Log' },
      { id: 'notam', icon: Navigation, label: 'NOTAM Tool' },
      { id: 'faa-report', icon: FileBarChart, label: 'FAA Report' },
      { id: 'customer-report', icon: Presentation, label: 'Customer Report' }
    ] : []),
    ...(userRole === 'Manager' ? [{ id: 'activity', icon: Activity, label: 'Activity Log' }] : []),
    { id: 'settings', icon: Settings2, label: 'Settings' }
  ];

  if (!customUser) {
    return (
      <AuthPortal
        toast={toast}
        authMode={authMode}
        setAuthMode={setAuthMode}
        authForm={authForm}
        setAuthForm={setAuthForm}
        showPassword={showPassword}
        setShowPassword={setShowPassword}
        resetUserDoc={resetUserDoc}
        handleLogin={handleLogin}
        handleRegister={handleRegister}
        handleRegisterManager={handleRegisterManager}
        handleForgotPassword={handleForgotPassword}
        handleResetPassword={handleResetPassword}
        setResetUserDoc={setResetUserDoc}
      />
    );
  }

  if (trialExpired && customUser?.role === 'Manager') {
    return (
      <div className="flex flex-col items-center justify-center min-h-full w-full bg-[#020617] p-8">
        <div className="glass-card border border-red-500/30 p-10 rounded-3xl max-w-lg w-full text-center space-y-6 shadow-[0_0_50px_rgba(239,68,68,0.15)]">
          <AlertTriangle size={48} className="mx-auto text-red-400" />
          <h2 className="text-2xl font-black uppercase tracking-widest text-red-400">Trial Expired</h2>
          <p className="text-sm text-slate-400 leading-relaxed">Your free trial has ended. Subscribe to continue using SprayOps.</p>
          <button onClick={() => { setActiveTab('settings'); }} className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-[#9cd33b] to-[#8ac22a] text-[#020617] font-black uppercase tracking-widest text-sm" type="button">Open Billing</button>
          <button onClick={handleLogout} className="w-full py-3 px-6 rounded-2xl border border-slate-700 text-slate-400 font-black uppercase tracking-widest text-xs hover:border-red-500/50 hover:text-red-400 transition-colors" type="button">Sign Out</button>
        </div>
      </div>
    );
  }

  if (trialExpired && customUser?.role !== 'Manager') {
    return (
      <div className="flex flex-col items-center justify-center min-h-full w-full bg-[#020617] p-8">
        <div className="glass-card border border-amber-500/30 p-10 rounded-3xl max-w-lg w-full text-center space-y-6 shadow-[0_0_50px_rgba(245,158,11,0.15)]">
          <AlertTriangle size={48} className="mx-auto text-amber-400" />
          <h2 className="text-2xl font-black uppercase tracking-widest text-amber-400">Account Inactive</h2>
          <p className="text-sm text-slate-400 leading-relaxed">Your company&apos;s subscription is inactive. Contact your manager to restore access.</p>
          <button onClick={handleLogout} className="w-full py-3 px-6 rounded-2xl border border-slate-700 text-slate-400 font-black uppercase tracking-widest text-xs hover:border-red-500/50 hover:text-red-400 transition-colors" type="button">Sign Out</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full bg-[#020617] overflow-hidden font-sans selection:bg-[#9cd33b] selection:text-[#020617] relative">
      <div className="bg-lightning-container"><div className="lightning-veins"></div></div>
      <div className="absolute top-0 left-0 w-full h-[30rem] bg-gradient-to-b from-[#9cd33b]/[0.02] to-transparent pointer-events-none"></div>

      {toast && (
        <>
          <div className="fixed inset-0 z-[249] bg-black/60 animate-fade-in" onClick={() => setToast(null)} />
          <div className={`fixed top-6 left-1/2 -translate-x-1/2 z-[250] px-6 py-3.5 rounded-2xl shadow-[0_10px_40px_rgba(0,0,0,0.7)] font-black uppercase tracking-widest text-[11px] flex items-center gap-3 animate-fade-in border ${
            toast.type === 'error'
              ? 'bg-red-950 border-red-500/70 text-red-400'
              : toast.type === 'success'
              ? 'bg-[#0a1a00] border-[#9cd33b]/70 text-[#9cd33b]'
              : 'bg-blue-950 border-blue-500/70 text-blue-400'
          }`}>
            {toast.type === 'error' ? <AlertTriangle size={16} /> : <ShieldCheck size={16} />}
            {toast.message}
            {toast.actionLabel && typeof toast.onAction === 'function' && (
              <button
                type="button"
                onClick={toast.onAction}
                className="ml-1 px-3 py-1 rounded-full border border-current/40 hover:bg-black/20 transition-colors"
              >
                {toast.actionLabel}
              </button>
            )}
          </div>
        </>
      )}

      {showProfileModal && (
        <div className="fixed inset-0 z-[200] bg-black/80 flex items-center justify-center p-4 animate-fade-in">
          <div className="glass-card border border-slate-800 p-6 max-w-md w-full relative">
            <button onClick={() => setShowProfileModal(false)} className="absolute top-6 right-6 text-slate-400 hover:text-white"><X size={20} /></button>
            <div className="flex items-center gap-4 mb-8 border-b border-slate-800 pb-6">
              <div className="w-16 h-16 rounded-full bg-slate-800 flex items-center justify-center"><User size={24} className="text-[#9cd33b]" /></div>
              <div className="min-w-0 flex-1">
                <h3 className="text-xl font-black uppercase text-white truncate">{displayName}</h3>
                <p className="text-[#9cd33b] text-xs font-bold uppercase tracking-widest">{customUser.role}</p>
              </div>
            </div>
            <div className="space-y-4">
              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800">
                <p className="text-[10px] text-slate-400 font-black uppercase tracking-widest pl-1 truncate">Company</p>
                <p className="text-sm font-black text-slate-200 truncate">{customUser.companyName}</p>
              </div>
              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800">
                <p className="text-[10px] text-slate-400 font-black uppercase tracking-widest pl-1 truncate">Email</p>
                <p className="text-sm font-black text-slate-200 truncate">{customUser.email}</p>
              </div>
            </div>
            <div className="pt-6 mt-6 border-t border-slate-800">
              <button onClick={() => { setShowProfileModal(false); setActiveTab('settings'); }} className="w-full px-5 py-4 rounded-2xl bg-gradient-to-r from-[#9cd33b] to-[#7ab02b] text-[#020617] font-black uppercase tracking-widest shadow-[0_0_15px_rgba(156,211,59,0.2)]">
                Change Password
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Header */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-xl border-b border-slate-800 flex items-center justify-between px-4 py-3">
        <button onClick={() => setMobileNavOpen(true)} className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/50 transition-all">
          <Menu size={20} />
        </button>
        <span className="text-[10px] font-['Orbitron'] text-[#9cd33b] font-black uppercase tracking-[0.3em]">Spray Ops</span>
        <NotificationCenter
          certifications={tenantCertifications}
          subscription={subscription}
          fleetCount={currentFleetCount}
          allowedSeats={allowedFleetSeats}
          isManager={customUser?.role === 'Manager'}
          products={tenantProducts}
          equipmentList={tenantEquipmentList}
        />
      </div>

      {/* Mobile Sidebar Overlay */}
      {mobileNavOpen && (
        <div className="md:hidden fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMobileNavOpen(false)} />
          <div className="absolute left-0 top-0 bottom-0 w-72 bg-slate-900 border-r border-slate-800 overflow-y-auto animate-fade-in">
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <span className="text-[10px] font-['Orbitron'] text-[#9cd33b] font-black uppercase tracking-[0.3em]">Spray Ops</span>
              <button onClick={() => setMobileNavOpen(false)} className="p-2 rounded-xl text-slate-400 hover:text-white"><X size={18} /></button>
            </div>
            <nav className="p-3 space-y-1">
              {tabs.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.id} onClick={() => { setActiveTab(t.id); setMobileNavOpen(false); }} className={`w-full flex items-center gap-3 p-3 rounded-xl text-[11px] uppercase tracking-widest font-bold transition-all ${activeTab === t.id ? 'bg-[#9cd33b] text-[#020617] font-black' : 'text-slate-400 hover:bg-slate-800/50'}`}>
                    <Icon size={16} /> {t.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-800 space-y-1">
              <button onClick={() => { setShowProfileModal(true); setMobileNavOpen(false); }} className="w-full flex items-center gap-3 p-3 rounded-xl text-[11px] text-slate-400 uppercase tracking-widest font-bold hover:bg-slate-800/50"><User size={16} /> Profile</button>
              <button onClick={toggleTheme} className="w-full flex items-center gap-3 p-3 rounded-xl text-[11px] text-slate-400 uppercase tracking-widest font-bold hover:bg-slate-800/50">{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />} {theme === 'dark' ? 'Light' : 'Dark'} Mode</button>
              <button onClick={handleLogout} className="w-full flex items-center gap-3 p-3 rounded-xl text-[11px] text-red-500/80 uppercase tracking-widest font-bold hover:bg-red-500/10"><LogOut size={16} /> Sign Out</button>
            </div>
          </div>
        </div>
      )}

      <aside className={`hidden md:flex ${sidebarCollapsed ? 'w-16' : 'w-20 lg:w-64'} bg-slate-900/80 backdrop-blur-2xl border-r border-slate-800 flex-col shrink-0 print:hidden z-30 shadow-[4px_0_24px_rgba(0,0,0,0.2)] relative transition-all duration-300`}>
        <div className="absolute top-0 left-0 w-full h-32 bg-gradient-to-b from-[#9cd33b]/5 to-transparent pointer-events-none"></div>
        <div className={`${sidebarCollapsed ? 'p-3' : 'p-4 lg:p-6'} border-b border-slate-800/50 min-w-0 flex flex-col items-center text-center relative z-10`}>
          {!sidebarCollapsed && (
            <div className="hidden lg:flex flex-col items-center w-full">
              <h1 className={`font-black text-transparent bg-clip-text bg-gradient-to-r from-white to-slate-400 uppercase tracking-tighter break-words leading-tight w-full drop-shadow-md ${
                (company.name?.length || 0) > 25 ? 'text-xs' : (company.name?.length || 0) > 15 ? 'text-sm' : 'text-lg'
              }`}>
                {customUser?.companyName || company.name || 'Organization'}
              </h1>
              <span className="text-[10px] font-['Orbitron'] text-[#9cd33b] font-black uppercase tracking-[0.3em] mt-1.5 drop-shadow-[0_0_10px_rgba(156,211,59,0.3)]">Spray Ops</span>
              {isOnline ? (
                <span className="text-[8px] bg-[#9cd33b]/10 border border-[#9cd33b]/30 text-[#9cd33b] px-2.5 py-1 rounded-full font-black uppercase tracking-widest mt-3 flex items-center gap-1.5 shadow-[0_0_10px_rgba(156,211,59,0.1)]">
                  <Wifi size={9} /> {pendingWrites > 0 ? `Syncing ${pendingWrites}…` : 'Online'}
                </span>
              ) : (
                <span className="text-[8px] bg-amber-500/10 border border-amber-500/30 text-amber-400 px-2.5 py-1 rounded-full font-black uppercase tracking-widest mt-3 flex items-center gap-1.5">
                  <WifiOff size={9} /> Offline{pendingWrites > 0 ? ` · ${pendingWrites} queued` : ''}
                </span>
              )}
              {customUser?.role === 'Manager' && (
                <span
                  className={`text-[8px] px-2.5 py-1 rounded-full font-black uppercase tracking-widest mt-2 border ${
                    isFleetOverCapacity
                      ? 'bg-red-500/10 border-red-500/30 text-red-400'
                      : 'bg-blue-500/10 border-blue-500/30 text-blue-300'
                  }`}
                >
                  Seats {currentFleetCount}/{allowedFleetSeats}
                </span>
              )}
            </div>
          )}
          <div className={`${sidebarCollapsed ? 'flex' : 'lg:hidden flex'} flex-col items-center gap-2`}>
            <ShieldCheck className="mx-auto text-[#9cd33b] shrink-0" size={sidebarCollapsed ? 20 : 24} strokeWidth={2.5} />
          </div>
        </div>
        <nav className={`flex-1 ${sidebarCollapsed ? 'p-2 space-y-1' : 'p-4 space-y-1.5'} overflow-y-auto relative z-10`}>
          <button
            type="button"
            onClick={() => setShowSearch(true)}
            className={`w-full flex items-center justify-center ${!sidebarCollapsed ? 'lg:justify-start' : ''} p-3 rounded-2xl text-slate-500 hover:bg-slate-800/50 hover:text-slate-300 transition-all min-w-0 group mb-2`}
            title="Search"
          >
            <Search size={16} className="shrink-0 group-hover:scale-110 transition-transform" />
            {!sidebarCollapsed && <span className="hidden lg:inline text-[10px] uppercase tracking-widest ml-4 font-bold truncate">Search</span>}
            {!sidebarCollapsed && <kbd className="hidden lg:inline ml-auto text-[8px] text-slate-600 font-mono bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700">⌘K</kbd>}
          </button>
          {tabs.map((t) => {
            const Icon = t.icon;
            // Badge: managers see unassigned count; pilots see newly assigned jobs
            const workOrderBadge = t.id === 'work-orders'
              ? (userRole === 'Manager'
                  ? tenantWorkOrders.filter((wo) => !wo.assignedPilot && wo.status !== 'Completed').length
                  : userRole === 'Pilot'
                  ? pilotWorkOrders.filter((wo) => wo.status === 'Pending Dispatch' || wo.status === 'Scheduled').length
                  : 0)
              : 0;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => { setActiveTab(t.id); setShowProfileModal(false); }}
                title={t.label}
                className={`w-full flex items-center justify-center ${!sidebarCollapsed ? 'lg:justify-start' : ''} ${sidebarCollapsed ? 'p-2.5' : 'p-3.5'} rounded-2xl transition-all duration-300 min-w-0 group relative ${
                  activeTab === t.id
                    ? 'bg-gradient-to-r from-[#9cd33b] to-[#8ac22a] text-[#020617] shadow-[0_0_20px_rgba(156,211,59,0.3)] font-black'
                    : 'hover:bg-slate-800/50 text-slate-300 hover:text-slate-100'
                }`}
              >
                <span className="relative shrink-0">
                  <Icon size={18} className={`transition-transform duration-300 ${activeTab === t.id ? 'scale-110' : 'group-hover:scale-110'}`} />
                  {sidebarCollapsed && workOrderBadge > 0 && activeTab !== t.id && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[14px] h-[14px] px-[3px] bg-amber-500 text-[#020617] text-[8px] font-black rounded-full flex items-center justify-center leading-none">
                      {workOrderBadge > 9 ? '9+' : workOrderBadge}
                    </span>
                  )}
                </span>
                {!sidebarCollapsed && <span className={`hidden lg:inline text-[11px] uppercase tracking-widest ml-4 truncate ${activeTab === t.id ? 'font-black' : 'font-bold'}`}>{t.label}</span>}
                {!sidebarCollapsed && workOrderBadge > 0 && activeTab !== t.id && (
                  <span className="hidden lg:flex ml-auto items-center justify-center min-w-[18px] h-[18px] px-1 bg-amber-500 text-[#020617] text-[8px] font-black rounded-full">
                    {workOrderBadge > 9 ? '9+' : workOrderBadge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className={`${sidebarCollapsed ? 'p-2' : 'p-4'} border-t border-slate-800/50 space-y-2 min-w-0 relative z-10`}>
          {!sidebarCollapsed && (
            <div className="hidden lg:flex flex-col min-w-0 mb-3 px-2">
              <span className="text-[10px] text-slate-300 font-black uppercase tracking-widest truncate">{displayName}</span>
              <span className="text-[9px] text-[#9cd33b] font-bold uppercase tracking-widest truncate mt-0.5 opacity-80">{customUser.role}</span>
            </div>
          )}
          <button onClick={() => setShowProfileModal(true)} className={`w-full p-3 flex items-center justify-center ${!sidebarCollapsed ? 'lg:justify-start' : ''} rounded-xl text-slate-400 hover:bg-slate-800/50 transition-all min-w-0 group`} title="My Profile">
            <User size={16} className="shrink-0 group-hover:text-white transition-colors" />
            {!sidebarCollapsed && <span className="hidden lg:inline text-[10px] font-black uppercase tracking-widest ml-3 truncate group-hover:text-white transition-colors">My Profile</span>}
          </button>
          <button onClick={toggleTheme} className={`w-full p-3 flex items-center justify-center ${!sidebarCollapsed ? 'lg:justify-start' : ''} rounded-xl text-slate-400 hover:bg-slate-800/50 transition-all min-w-0 group`} title={theme === 'dark' ? 'Light Mode' : 'Dark Mode'}>
            {theme === 'dark' ? <Sun size={16} className="shrink-0 group-hover:text-amber-400 transition-colors" /> : <Moon size={16} className="shrink-0 group-hover:text-blue-400 transition-colors" />}
            {!sidebarCollapsed && <span className="hidden lg:inline text-[10px] font-black uppercase tracking-widest ml-3 truncate group-hover:text-white transition-colors">{theme === 'dark' ? 'Light Mode' : 'Dark Mode'}</span>}
          </button>
          <button onClick={handleLogout} className={`w-full p-3 flex items-center justify-center ${!sidebarCollapsed ? 'lg:justify-start' : ''} rounded-xl text-red-500/80 hover:text-red-400 hover:bg-red-500/10 transition-all min-w-0 group`} title="Sign Out">
            <LogOut size={16} className="shrink-0 group-hover:scale-110 transition-transform" />
            {!sidebarCollapsed && <span className="hidden lg:inline text-[10px] font-black uppercase tracking-widest ml-3 truncate">Sign Out</span>}
          </button>
          <button onClick={toggleSidebar} className="w-full p-3 flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-800/50 hover:text-slate-300 transition-all min-w-0 group" title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            {sidebarCollapsed ? <ChevronsRight size={16} className="shrink-0" /> : <ChevronsLeft size={16} className="shrink-0" />}
            {!sidebarCollapsed && <span className="hidden lg:inline text-[10px] font-bold uppercase tracking-widest ml-3 truncate">Collapse</span>}
          </button>
        </div>
      </aside>

      <GlobalSearch
        open={showSearch}
        onClose={setShowSearch}
        customers={tenantCustomers}
        fleet={company.fleet || []}
        logs={tenantLogs}
        workOrders={tenantWorkOrders}
        certifications={tenantCertifications}
        products={tenantProducts}
        onNavigate={setActiveTab}
      />

      <main className="flex-1 h-full overflow-y-auto relative z-20 min-w-0 pt-14 md:pt-0 pb-24 md:pb-0">
        {/* Offline banner */}
        {!isOnline && (
          <div className="flex items-center gap-3 px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/30 text-amber-400 text-[10px] font-black uppercase tracking-widest sticky top-0 z-40 backdrop-blur-md">
            <WifiOff size={13} />
            Offline — edits are saved locally and will sync automatically when you reconnect.
            {pendingWrites > 0 && <span className="ml-auto text-amber-300">{pendingWrites} change{pendingWrites !== 1 ? 's' : ''} queued</span>}
          </div>
        )}
        {/* Persistent notification bar */}
        <div className="hidden md:flex items-center justify-between px-6 py-2.5 bg-slate-900/90 border-b border-slate-800/50 shrink-0 sticky top-0 z-30 backdrop-blur-md">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-widest truncate">{displayName} · {customUser?.role}</span>
          </div>
          <NotificationCenter
            certifications={tenantCertifications}
            subscription={subscription}
            fleetCount={currentFleetCount}
            allowedSeats={allowedFleetSeats}
            isManager={customUser?.role === 'Manager'}
            products={tenantProducts}
            equipmentList={tenantEquipmentList}
          />
        </div>
        <div className="glass-card min-h-full p-6 lg:p-10 shadow-[0_25px_80px_rgba(0,0,0,0.35)]">
          {activeTab === 'dashboard' && (
            <Dashboard
              fleet={company.fleet || []}
              company={company}
              customUser={customUser}
              logs={tenantLogs}
              maintRecords={tenantMaintenanceRecords}
              certifications={tenantCertifications}
              subscription={subscription}
              onNavigate={setActiveTab}
              workOrders={tenantWorkOrders}
              notams={tenantNotams}
              tzOffset={company.timezone}
              onLogMission={handleLogMission}
              onBulkQueue={startBulkMissionQueue}
              onNotamPatch={handleNotamPatch}
            />
          )}
          {activeTab === 'customers' && (
            <CustomersTab
              items={tenantCustomers}
              pilots={companyPilots}
              customUser={customUser}
              isEditing={customerState.isEditing}
              state={customerState}
              setState={setCustomerState}
              onCancel={() => setCustomerState(defaultCustomerState)}
              onSubmit={handleCustomerSubmit}
              onDelete={handleDelete}
              onExport={handleExportInvoices}
              logs={tenantLogs}
              company={company}
            />
          )}
          {activeTab === 'products' && (
            <ProductsTab
              items={tenantProducts}
              isEditing={productState.isEditing}
              state={productState}
              setState={setProductState}
              onCancel={() => setProductState(defaultProductState)}
              onSubmit={handleProductSubmit}
              onDelete={handleDelete}
            />
          )}
          {activeTab === 'certifications' && (
            <CertificationsTab
              items={tenantCertifications}
              isEditing={certState.isEditing}
              state={certState}
              setState={setCertState}
              onCancel={() => setCertState(defaultCertState)}
              onSubmit={handleCertSubmit}
              onDelete={handleDelete}
            />
          )}
          {activeTab === 'fleet' && (
            <FleetTab
              company={company}
              setCompany={setCompany}
              customUser={customUser}
              subscription={subscription}
              notify={notify}
              onManageBilling={() => setActiveTab('settings')}
              onSaveFleet={saveFleetToFirestore}
              onRenameAircraft={renameAircraftReferences}
            />
          )}
          {activeTab === 'maintenance' && (
            <MaintenanceTab
              maintenanceRecords={tenantMaintenanceRecords}
              setMaintenanceRecords={setTenantMaintenanceRecords}
              equipmentList={tenantEquipmentList}
              setEquipmentList={setTenantEquipmentList}
              fleet={company.fleet}
              notify={notify}
            />
          )}
          {activeTab === 'schedule' && (
            <div className="max-w-6xl mx-auto w-full h-full flex flex-col">
              <ScheduleTab
                notams={tenantNotams}
                tzOffset={company.timezone}
                workOrders={tenantWorkOrders}
                setWorkOrders={setTenantWorkOrders}
                customers={tenantCustomers}
                products={tenantProducts}
                fleet={company.fleet}
                notify={notify}
                onAddCustomer={handleAddCustomer}
                onAddProduct={handleAddProduct}
                onLogMission={handleLogMission}
                userRole={customUser?.role}
                defaultLat={company.defaultLat}
                defaultLon={company.defaultLon}
              />
            </div>
          )}
          {activeTab === 'dispatch' && (
            <div className="max-w-6xl mx-auto w-full">
              <ErrorBoundary>
                <DispatchTab
                  workOrders={dispatcherWorkOrders}
                  setWorkOrders={setTenantWorkOrders}
                  customers={tenantCustomers}
                  products={tenantProducts}
                  notify={notify}
                  customUser={customUser}
                  onAddCustomer={handleAddCustomer}
                  onAddProduct={handleAddProduct}
                  defaultLat={company.defaultLat}
                  defaultLon={company.defaultLon}
                />
              </ErrorBoundary>
            </div>
          )}
          {activeTab === 'smart-route' && (
            <div className="max-w-6xl mx-auto w-full">
              <ErrorBoundary>
                <SmartRouteTab workOrders={tenantWorkOrders} notify={notify} defaultLat={company.defaultLat} defaultLon={company.defaultLon} fleet={company.fleet || []} setWorkOrders={setTenantWorkOrders} onComplete={handleSmartRouteComplete} />
              </ErrorBoundary>
            </div>
          )}
          {activeTab === 'work-orders' && (
            <div className="max-w-6xl mx-auto w-full">
              <WorkOrdersTab
                workOrders={userRole === 'Dispatcher' ? dispatcherWorkOrders : userRole === 'Pilot' ? pilotWorkOrders : tenantWorkOrders}
                setWorkOrders={setTenantWorkOrders}
                notify={notify}
                onLogMission={userRole !== 'Dispatcher' ? handleLogMission : undefined}
                onBulkQueue={userRole !== 'Dispatcher' ? startBulkMissionQueue : undefined}
                onLogFields={userRole !== 'Dispatcher' ? startFieldMissionQueue : undefined}
                teamMembers={teamMembers}
                customUser={customUser}
                defaultLat={company.defaultLat}
                defaultLon={company.defaultLon}
                notams={tenantNotams}
                tzOffset={company.timezone}
              />
            </div>
          )}
          {activeTab === 'log' && (
            <MissionLogTab
              logs={userLogs}
              currentTenantId={currentTenantId}
              notams={tenantNotams}
              fleet={company.fleet || []}
              customers={tenantCustomers}
              products={tenantProducts}
              crops={[{ id: 'c1', name: 'Corn' }, { id: 'c2', name: 'Soybeans' }, { id: 'c3', name: 'Peanuts' }]}
              isEditing={missionState.isEditing}
              state={missionState}
              setState={setMissionState}
              defaultState={defaultLogState}
              onCancel={() => {
                // X always discards — no save prompt. Revert any work order optimistically marked
                // Completed when it was opened for logging, since nothing here gets saved.
                const revertMap = missionState.originalWorkOrderStatuses || {};
                const revertIds = Object.keys(revertMap);
                if (revertIds.length > 0) {
                  setTenantWorkOrders((prev) => prev.map((w) => (revertMap[w.id] !== undefined ? { ...w, status: revertMap[w.id] } : w)));
                  notify(`Discarded — ${revertIds.length} work order${revertIds.length === 1 ? '' : 's'} reverted to its prior status.`, 'info');
                }
                setBulkMissionQueue([]);
                setMissionState(defaultLogState);
              }}
              onSubmit={handleMissionSubmit}
              onBulkQueue={startBulkMissionQueue}
              workOrders={tenantWorkOrders.filter((w) => w.status !== 'Completed')}
              onDelete={handleDelete}
              onAssignAircraft={handleAssignAircraftToLog}
              onAssignPic={handleAssignPicToLog}
              kmlRef={kmlRef}
              handleKml={handleKmlUpload}
              notify={notify}
            />
          )}
          {activeTab === 'notam' && (
            <NotamTab
              notams={tenantNotams}
              isEditing={notamState.isEditing}
              state={notamState}
              setState={setNotamState}
              onCancel={() => {
                const dirty = notamState.notamNumber || notamState.script;
                if (dirty) {
                  if (window.confirm('Save changes before closing?')) { handleNotamSubmit(); return; }
                }
                setNotamState(defaultNotamState);
              }}
              onSubmit={handleNotamSubmit}
              onDelete={handleDelete}
              derived={derived}
              generate={generateNotamScript}
              notify={notify}
              company={company}
              workOrders={tenantWorkOrders}
              exemptionNo={(certifications.find((c) => c.name === 'FAA 44807') || {}).licenseNumber || company.exemption || ''}
              onCreateBubble={handleNotamCreateBubble}
              onPatch={handleNotamPatch}
            />
          )}
          {activeTab === 'faa-report' && (
            <FaaReportTab
              company={company}
              fleet={company.fleet}
              certifications={tenantCertifications}
              reportMonth={reportMonth}
              setReportMonth={setReportMonth}
              showFormalReport={showFormalReport}
              setShowFormalReport={setShowFormalReport}
              notify={notify}
              logs={tenantLogs}
              workOrders={tenantWorkOrders}
              faaReports={tenantFaaReports}
              setFaaReports={setTenantFaaReports}
              onDelete={handleDelete}
            />
          )}
          {activeTab === 'customer-report' && (
            <CustomerReportTab
              company={company}
              customers={tenantCustomers}
              logs={tenantLogs}
              products={tenantProducts}
              currentTenantId={currentTenantId}
              notify={notify}
            />
          )}
          {activeTab === 'activity' && (
            <ActivityLogTab activityLog={activityLog} customUser={customUser} onRevert={handleRevert} />
          )}
          {activeTab === 'settings' && (
            <SettingsTab
              company={company}
              setCompany={setCompany}
              handleCompanySettingsSave={handleCompanySettingsSave}
              customUser={customUser}
              tenantId={currentTenantId}
              subscription={subscription}
              notify={notify}
              onPasswordChanged={handlePasswordChanged}
              onProfileNameChanged={handleProfileNameChanged}
              onSubscriptionChanged={handleSubscriptionChanged}
              staleCompletionCandidates={staleCompletionCandidates}
              onApplyStaleCompletionFixes={applyStaleCompletionFixes}
              staleAircraftIdCandidates={staleAircraftIdCandidates}
              onApplyAircraftIdCleanup={applyAircraftIdCleanup}
              tenantData={{
                flightLogs: tenantLogs,
                workOrders: tenantWorkOrders,
                customers: tenantCustomers,
                products: tenantProducts,
                certifications: tenantCertifications,
                maintenanceRecords: tenantMaintenanceRecords,
                equipmentList: tenantEquipmentList,
              }}
            />
          )}
        </div>
      </main>

      {/* Completion Email Modal */}
      {completionEmail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-[2.5rem] shadow-2xl w-full max-w-lg p-8 space-y-5 animate-fade-in overflow-y-auto max-h-[95vh]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-[#9cd33b]/10 rounded-xl text-[#9cd33b]"><Mail size={20} /></div>
                <h3 className="text-lg font-black uppercase tracking-tight text-slate-100">Complete & Notify Dispatcher</h3>
              </div>
              <button type="button" onClick={() => setCompletionEmail(null)} className="p-2 rounded-xl text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"><X size={16} /></button>
            </div>
            {/* Dispatcher email */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[9px] font-black uppercase tracking-widest text-slate-400">Dispatcher Email</label>
                {completionEmail.to && !completionEmail.manualEmail && (
                  <span className="text-[9px] font-black uppercase tracking-widest text-[#9cd33b] bg-[#9cd33b]/10 border border-[#9cd33b]/30 px-2 py-0.5 rounded-full">Auto-filled</span>
                )}
              </div>
              <input
                type="email"
                placeholder="dispatcher@example.com"
                className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60 placeholder:text-slate-600"
                value={completionEmail.manualEmail !== undefined ? completionEmail.manualEmail : completionEmail.to}
                onChange={(e) => setCompletionEmail((prev) => ({ ...prev, manualEmail: e.target.value }))}
              />
            </div>
            {/* Time Completed */}
            <div className="space-y-2">
              <label className="text-[9px] font-black uppercase tracking-widest text-slate-400">Time Completed</label>
              <input
                type="time"
                className="w-full bg-slate-800 border border-slate-700 rounded-xl px-4 py-3 text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60"
                value={completionEmail.completedTime || ''}
                onChange={(e) => setCompletionEmail((prev) => ({ ...prev, completedTime: e.target.value }))}
              />
              {completionEmail.completedTime && <p className="text-[9px] text-[#9cd33b] font-black">✓ Remaining jobs in today's route will re-anchor from this time on next generate.</p>}
            </div>
            {/* Editable field data */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-widest text-slate-400">Treated Acres</label>
                <input
                  type="number" step="0.1" min="0"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60"
                  value={completionEmail.editTreatedAcres ?? completionEmail.treatedAcreage}
                  onChange={(e) => {
                    const ac = e.target.value;
                    const gal = (parseFloat(ac) * (completionEmail.gpa || 2)).toFixed(2);
                    setCompletionEmail((prev) => ({ ...prev, editTreatedAcres: ac, editGallons: gal }));
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-widest text-slate-400">Field Area (AC)</label>
                <input
                  type="number" step="0.1" min="0"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60"
                  value={completionEmail.editFieldArea ?? completionEmail.fieldArea}
                  onChange={(e) => setCompletionEmail((prev) => ({ ...prev, editFieldArea: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[9px] font-black uppercase tracking-widest text-slate-400">Gallons Applied</label>
                <input
                  type="number" step="0.1" min="0"
                  className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-[#9cd33b] font-black outline-none focus:border-[#9cd33b]/60 bg-[#9cd33b]/5 border-[#9cd33b]/20"
                  value={completionEmail.editGallons ?? completionEmail.gallons}
                  onChange={(e) => setCompletionEmail((prev) => ({ ...prev, editGallons: e.target.value }))}
                />
              </div>
            </div>
            {/* Static info */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2.5 text-xs">
              <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Customer</span><span className="text-slate-200">{completionEmail.customer}</span></div>
              <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Date</span><span className="text-slate-200">{completionEmail.date}</span></div>
              <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Chemical</span><span className="text-slate-200">{completionEmail.chemical || '—'}</span></div>
              {completionEmail.chemRate > 0 && (
                <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Chemical Rate</span><span className="text-slate-200 font-mono">{completionEmail.chemRate} oz/ac</span></div>
              )}
              {completionEmail.ozApplied && (
                <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Oz Applied</span><span className="text-slate-200 font-black">{completionEmail.ozApplied} oz</span></div>
              )}
              <div className="flex justify-between"><span className="text-slate-500 font-black uppercase tracking-widest">Pilot</span><span className="text-slate-200">{completionEmail.pilot}</span></div>
            </div>
            <div className="flex gap-3">
              <a
                href={(() => {
                  const emailTo = completionEmail.manualEmail !== undefined ? completionEmail.manualEmail : completionEmail.to;
                  const fa = completionEmail.editFieldArea ?? completionEmail.fieldArea;
                  const ta = completionEmail.editTreatedAcres ?? completionEmail.treatedAcreage;
                  const gal = completionEmail.editGallons ?? completionEmail.gallons;
                  const ct = completionEmail.completedTime ? `\nTime Completed: ${completionEmail.completedTime}` : '';
                  return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(emailTo)}&su=${encodeURIComponent(`Mission Completed – ${completionEmail.customer} – ${completionEmail.date}`)}&body=${encodeURIComponent(`Hi,\n\nThe following mission has been completed:\n\nCustomer: ${completionEmail.customer}\nLocation: ${completionEmail.location}\nDate: ${completionEmail.date}${ct}\nChemical Applied: ${completionEmail.chemical}${completionEmail.chemRate > 0 ? `\nChemical Rate: ${completionEmail.chemRate} oz/ac` : ''}${completionEmail.ozApplied ? `\nOz Applied: ${completionEmail.ozApplied} oz` : ''}\nField Area: ${fa} acres\nTreated Acres: ${ta} acres\nGallons Applied: ${gal} gallons\nPilot: ${completionEmail.pilot}\n\nThank you,\nSprayOps`)}`;
                })()}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  // Save completedTime and updated acres back to work order
                  if (completionEmail.workOrderId) {
                    const ct = completionEmail.completedTime || '';
                    const ta = completionEmail.editTreatedAcres ?? String(completionEmail.treatedAcreage);
                    setTenantWorkOrders((prev) => prev.map((w) =>
                      w.id === completionEmail.workOrderId
                        ? { ...w, status: 'Completed', completedTime: ct, treatedAcres: ta }
                        : w
                    ));
                  }
                  setCompletionEmail(null);
                }}
                className="flex-1 flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#9cd33b] text-[#020617] font-black uppercase text-[10px] tracking-widest hover:bg-[#8ac22a] transition-colors"
              >
                <Mail size={13} /> Send & Complete
              </a>
              <button
                type="button"
                onClick={() => {
                  // Save without opening email
                  if (completionEmail.workOrderId) {
                    const ct = completionEmail.completedTime || '';
                    const ta = completionEmail.editTreatedAcres ?? String(completionEmail.treatedAcreage);
                    setTenantWorkOrders((prev) => prev.map((w) =>
                      w.id === completionEmail.workOrderId
                        ? { ...w, status: 'Completed', completedTime: ct, treatedAcres: ta }
                        : w
                    ));
                  }
                  setCompletionEmail(null);
                }}
                className="px-5 py-3 rounded-xl bg-slate-800 text-slate-300 font-black uppercase text-[10px] tracking-widest hover:bg-slate-700 transition-colors"
              >
                Save Only
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Tab Bar */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 backdrop-blur-xl border-t border-slate-800 flex items-center justify-around px-1 pt-2 pb-safe">
        {tabs.slice(0, 5).map((t) => {
          const Icon = t.icon;
          const workOrderBadge = t.id === 'work-orders'
            ? (userRole === 'Manager'
                ? tenantWorkOrders.filter((wo) => !wo.assignedPilot && wo.status !== 'Completed').length
                : userRole === 'Pilot'
                ? pilotWorkOrders.filter((wo) => wo.status === 'Pending Dispatch' || wo.status === 'Scheduled').length
                : 0)
            : 0;
          return (
            <button key={t.id} onClick={() => setActiveTab(t.id)} className={`flex flex-col items-center gap-1 p-2 rounded-xl min-w-0 flex-1 transition-all relative ${activeTab === t.id ? 'text-[#9cd33b] bg-[#9cd33b]/10' : 'text-slate-500'}`}>
              <span className="relative">
                <Icon size={20} />
                {workOrderBadge > 0 && activeTab !== t.id && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[14px] h-[14px] px-[3px] bg-amber-500 text-[#020617] text-[8px] font-black rounded-full flex items-center justify-center leading-none">
                    {workOrderBadge > 9 ? '9+' : workOrderBadge}
                  </span>
                )}
              </span>
              <span className="text-[8px] font-black uppercase tracking-wider truncate w-full text-center">{t.label}</span>
            </button>
          );
        })}
        <button onClick={() => setMobileNavOpen(true)} className="flex flex-col items-center gap-1 p-2 rounded-xl min-w-0 flex-1 text-slate-500 transition-all">
          <Menu size={20} />
          <span className="text-[8px] font-black uppercase tracking-wider">More</span>
        </button>
      </div>
    </div>
  );
}

export default App;
