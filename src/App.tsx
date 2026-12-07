import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  onSnapshotsInSync,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  Boxes,
  Building2,
  CalendarCheck,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CreditCard,
  Fingerprint,
  LayoutDashboard,
  Lock,
  LogOut,
  MapPin,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Stethoscope,
  TrendingUp,
  Truck,
  User as UserIcon,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  isFirebaseConfigured,
  OperationType,
  testConnection,
} from './lib/firebase';
import { calculateHaversineMeters, emailToKey, todayIsoDate, tsToMs } from './lib/utils';
import { logActivity } from './lib/erpActions';
import {
  LIVE_TRACKING_CONSENT_PREFIX,
  LIVE_TRACKING_DUTY_STORAGE_PREFIX,
  LivePositionInput,
  LiveTrackingController,
  LiveTrackingCoords,
  writeValidatedLocationPing,
} from './lib/liveLocation';
import {
  clearUnifiedWatch,
  ensureNativeLocationPermission,
  getUnifiedCurrentPosition,
  watchUnifiedPosition,
} from './lib/nativeGeolocation';
import {
  getMissingOfficialCatalogProducts,
  getProductsNeedingV2CleanMigration,
  OFFICIAL_CATALOG_STORAGE_KEY,
  syncOfficialGlacetorCatalog,
} from './lib/glacetorCatalog';
import {
  getRoleDisplayLabel,
  isManagementRole,
  isStockAuthorizedRole,
} from './lib/roles';
import {
  getDeviceBiometricBinding,
  getSessionLockFlag,
  SENSITIVE_MODULE_TABS,
  setSessionLockFlag,
  touchBiometricLastUsed,
  verifyDeviceBiometrics,
} from './lib/biometrics';
import { AuthPortal } from './components/AuthPortal';
import { BrandLoader, BrandMark, BrandWordmark } from './components/BrandMark';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { QuickActionMenu } from './components/QuickActionMenu';
import {
  CollectionSyncState,
  SyncStatusIndicator,
} from './components/SyncStatusIndicator';
import { AdminDashboard } from './modules/AdminDashboard';
import { EmployeeDashboard } from './modules/EmployeeDashboard';
import {
  DistributorDashboard,
  StockManagerDashboard,
} from './modules/DistributorStockPanels';
import { EmployeesModule } from './modules/EmployeesModule';
import { LocationTrackingModule } from './modules/LocationTrackingModule';
import { AttendanceModule } from './modules/AttendanceModule';
import { TasksModule } from './modules/TasksModule';
import { ActivityModule } from './modules/ActivityModule';
import { InventoryModule } from './modules/InventoryModule';
import { SalesCustomersModule } from './modules/SalesCustomersModule';
import { ReportsModule } from './modules/ReportsModule';
import { NotificationsModule } from './modules/NotificationsModule';
import { ProfileModule, SettingsModule } from './modules/SettingsProfileModule';
import { TourPlanModule } from './modules/TourPlanModule';
import { DoctorsModule } from './modules/DoctorsModule';
import { ExpensesModule } from './modules/ExpensesModule';
import {
  ActivityLog,
  AdminTab,
  AppTab,
  AttendanceRecord,
  BiometricCredential,
  CompanySettings,
  Customer,
  Distributor,
  Doctor,
  DoctorCallRecord,
  Employee,
  EmployeeTab,
  ExpenseClaim,
  LeaveRequest,
  LocationPing,
  NotificationItem,
  PaymentRecord,
  Product,
  SalesOrder,
  StockAllocation,
  StockMovement,
  TaskItem,
  TaskUpdate,
  TourPlanEntry,
  UserAccount,
} from './types/erp';

interface NavItem {
  id: AppTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

const ADMIN_NAV_GROUPS: NavGroup[] = [
  {
    key: 'executive',
    label: 'Executive Suite',
    items: [
      { id: 'dashboard', label: 'Command Center', icon: LayoutDashboard },
      { id: 'reports', label: 'Reports & Analytics', icon: BarChart3 },
    ],
  },
  {
    key: 'field',
    label: 'Workforce & Field Force',
    items: [
      { id: 'employees', label: 'Employees & Managers', icon: Users },
      { id: 'live-location', label: 'Live GPS Map', icon: MapPin },
      { id: 'attendance', label: 'Attendance & Leaves', icon: CalendarCheck },
      { id: 'tour-plan', label: 'Tour Plans', icon: CalendarDays },
      { id: 'tasks', label: 'Tasks', icon: ClipboardList },
      { id: 'activity', label: 'Audit & Activity', icon: Activity },
    ],
  },
  {
    key: 'inventory',
    label: 'Pharma Inventory',
    items: [
      { id: 'products', label: 'Products Catalog', icon: Package },
      { id: 'inventory', label: 'Batches & Expiry', icon: Boxes },
      { id: 'stock-movements', label: 'Stock Movements', icon: ArrowLeftRight },
    ],
  },
  {
    key: 'commercial',
    label: 'Commercial & CRM',
    items: [
      { id: 'customers', label: 'Customers', icon: Building2 },
      { id: 'doctors', label: 'Doctors & Calls', icon: Stethoscope },
      { id: 'sales', label: 'Sales', icon: TrendingUp },
      { id: 'orders', label: 'Orders', icon: ShoppingCart },
      { id: 'distributors', label: 'Distributors', icon: Truck },
    ],
  },
  {
    key: 'governance',
    label: 'Finance & Admin',
    items: [
      { id: 'payments', label: 'Payments & Ledger', icon: CreditCard },
      { id: 'expenses', label: 'Expenses', icon: Receipt },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'settings', label: 'Company Settings', icon: Settings },
    ],
  },
];

const STOCK_MANAGER_NAV_GROUPS: NavGroup[] = [
  {
    key: 'warehouse',
    label: 'Warehouse & Stock',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'products', label: 'Products', icon: Package },
      { id: 'inventory', label: 'Inventory & Batches', icon: Boxes },
      { id: 'stock-movements', label: 'Stock Movements', icon: ArrowLeftRight },
    ],
  },
  {
    key: 'dispatch',
    label: 'Dispatch & Reports',
    items: [
      { id: 'orders', label: 'Orders', icon: ShoppingCart },
      { id: 'distributors', label: 'Distributors', icon: Truck },
      { id: 'reports', label: 'Reports', icon: BarChart3 },
    ],
  },
  {
    key: 'account',
    label: 'Account & Alerts',
    items: [
      { id: 'my-expenses', label: 'My Expenses', icon: Receipt },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'my-profile', label: 'My Profile', icon: UserIcon },
    ],
  },
];

const EMPLOYEE_NAV_GROUPS: NavGroup[] = [
  {
    key: 'desk',
    label: 'Field Operations',
    items: [
      { id: 'my-dashboard', label: 'My Dashboard', icon: LayoutDashboard },
      { id: 'my-attendance', label: 'My Attendance', icon: CalendarCheck },
      { id: 'my-visits', label: 'My Visits & GPS', icon: MapPin },
      { id: 'my-tour-plan', label: 'My Tour Plan', icon: CalendarDays },
      { id: 'my-tasks', label: 'My Tasks', icon: ClipboardList },
    ],
  },
  {
    key: 'crm',
    label: 'CRM & Sales',
    items: [
      { id: 'my-customers', label: 'My Customers', icon: Building2 },
      { id: 'my-doctors', label: 'My Doctors', icon: Stethoscope },
      { id: 'my-stock', label: 'My Stock', icon: Package },
      { id: 'my-sales', label: 'My Sales', icon: TrendingUp },
      { id: 'my-orders', label: 'My Orders', icon: ShoppingCart },
    ],
  },
  {
    key: 'account',
    label: 'Claims & Profile',
    items: [
      { id: 'my-expenses', label: 'My Expenses', icon: Receipt },
      { id: 'my-activity', label: 'My Activity', icon: Activity },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'my-profile', label: 'My Profile', icon: UserIcon },
    ],
  },
];

const DISTRIBUTOR_NAV_GROUPS: NavGroup[] = [
  {
    key: 'portal',
    label: 'Distributor Portal',
    items: [
      { id: 'my-dashboard', label: 'My Dashboard', icon: LayoutDashboard },
      { id: 'my-stock', label: 'My Stock', icon: Package },
      { id: 'my-orders', label: 'My Orders', icon: ShoppingCart },
      { id: 'notifications', label: 'Notifications', icon: Bell },
      { id: 'my-profile', label: 'My Profile', icon: UserIcon },
    ],
  },
];

function WorkspaceApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [needsFirstAdminSetup, setNeedsFirstAdminSetup] = useState(false);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    executive: true,
    field: true,
    inventory: true,
    commercial: true,
    governance: true,
    warehouse: true,
    dispatch: true,
    desk: true,
    crm: true,
    account: true,
    portal: true,
  });
  const [topQuickMenuOpen, setTopQuickMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const topQuickMenuRef = useRef<HTMLDivElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const [bootstrapTick, setBootstrapTick] = useState(0);
  const [biometricBindingTick, setBiometricBindingTick] = useState(0);
  const [biometricLocked, setBiometricLocked] = useState<boolean>(() =>
    getSessionLockFlag()
  );
  const [sensitiveModulesUnlocked, setSensitiveModulesUnlocked] = useState(false);
  const [unlockingSensitive, setUnlockingSensitive] = useState(false);
  const [sensitiveUnlockError, setSensitiveUnlockError] = useState('');
  const initialAuthRestoreHandledRef = React.useRef(false);

  // Operational Firestore state
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [locations, setLocations] = useState<LocationPing[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [taskUpdates, setTaskUpdates] = useState<TaskUpdate[]>([]);
  const [activities, setActivities] = useState<ActivityLog[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stockMovements, setStockMovements] = useState<StockMovement[]>([]);
  const [allocations, setAllocations] = useState<StockAllocation[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [salesOrders, setSalesOrders] = useState<SalesOrder[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [tourPlans, setTourPlans] = useState<TourPlanEntry[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorCalls, setDoctorCalls] = useState<DoctorCallRecord[]>([]);
  const [expenses, setExpenses] = useState<ExpenseClaim[]>([]);
  const [biometricCredentials, setBiometricCredentials] = useState<BiometricCredential[]>([]);
  const [syncMap, setSyncMap] = useState<Record<string, CollectionSyncState>>({});
  const [snapshotsInSyncTick, setSnapshotsInSyncTick] = useState(0);

  // Persistent App-Level Live GPS Tracking state (survives tab switches)
  const [isLiveTracking, setIsLiveTracking] = useState(false);
  const [livePermissionState, setLivePermissionState] = useState<string>('prompt');
  const [liveTrackingError, setLiveTrackingError] = useState('');
  const [lastLivePingAtMs, setLastLivePingAtMs] = useState<number | null>(null);
  const [liveTrackingCoords, setLiveTrackingCoords] = useState<LiveTrackingCoords | null>(null);
  const [focusedLiveEmployeeUid, setFocusedLiveEmployeeUid] = useState<string | null>(null);

  const liveWatchIdRef = useRef<string | number | null>(null);
  const lastLivePingWriteRef = useRef<number>(0);
  const lastLivePingCoordsRef = useRef<{ lat: number; lng: number } | null>(null);
  const liveNoteRef = useRef<string>('Authorized work-hour live GPS tracking');
  const latestTrackingContextRef = useRef<{
    currentUser: UserAccount | null;
    employees: Employee[];
    settings: CompanySettings | null;
  }>({ currentUser: null, employees: [], settings: null });
  latestTrackingContextRef.current = { currentUser, employees, settings };

  useEffect(() => {
    if (isFirebaseConfigured) {
      testConnection();
    }
  }, []);

  // Auth & Role Resolution
  useEffect(() => {
    if (!isFirebaseConfigured) {
      setAuthReady(true);
      return;
    }

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        initialAuthRestoreHandledRef.current = true;
        setSessionLockFlag(false);
        setBiometricLocked(false);
        setCurrentUser(null);
        setNeedsFirstAdminSetup(false);
        setAuthReady(true);
        return;
      }

      try {
        const settingsSnap = await getDoc(doc(db, 'settings', 'company'));
        if (!settingsSnap.exists()) {
          setNeedsFirstAdminSetup(true);
          setCurrentUser(null);
          setAuthReady(true);
          return;
        }
        setNeedsFirstAdminSetup(false);
        setSettings(settingsSnap.data() as CompanySettings);

        const userRef = doc(db, 'users', fbUser.uid);
        let userSnap = await getDoc(userRef);

        if (!userSnap.exists()) {
          const cleanEmail = (fbUser.email || '').toLowerCase();
          const inviteSnap = cleanEmail
            ? await getDoc(doc(db, 'invites', emailToKey(cleanEmail)))
            : null;
          const isBootstrapOwner = cleanEmail === 'dp7037506@gmail.com' && fbUser.emailVerified;

          let resolvedRole: UserAccount['role'] = 'Pending';
          let dept = 'Field Sales';
          let desig = '';
          let terr = '';
          let empId = '';

          if (isBootstrapOwner) {
            resolvedRole = 'Super Admin';
            dept = 'Executive Administration';
            desig = 'Super Administrator';
            terr = 'Corporate HQ';
            await setDoc(doc(db, 'admins', fbUser.uid), {
              uid: fbUser.uid,
              email: cleanEmail,
              role: 'Super Admin',
              grantedAt: serverTimestamp(),
              grantedBy: 'owner-bootstrap',
            });
          } else if (inviteSnap && inviteSnap.exists()) {
            const inv = inviteSnap.data();
            resolvedRole = inv.role;
            dept = inv.department || 'General';
            desig = inv.designation || '';
            terr = inv.territory || '';
            empId = inv.employeeId || '';
            if (empId) {
              try {
                await updateDoc(doc(db, 'employees', empId), {
                  uid: fbUser.uid,
                  updatedAt: serverTimestamp(),
                });
              } catch {
                // optional link
              }
            }
          }

          await setDoc(userRef, {
            uid: fbUser.uid,
            email: cleanEmail,
            displayName: fbUser.displayName || cleanEmail.split('@')[0] || 'User',
            role: resolvedRole,
            ...(empId ? { employeeId: empId } : {}),
            isActive: true,
            department: dept,
            ...(desig ? { designation: desig } : {}),
            ...(terr ? { territory: terr } : {}),
            fcmEnabled: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          userSnap = await getDoc(userRef);
        }

        const account = userSnap.data() as UserAccount;
        setCurrentUser(account);

        if (!initialAuthRestoreHandledRef.current) {
          initialAuthRestoreHandledRef.current = true;
          const binding = getDeviceBiometricBinding();
          if (
            account.isActive &&
            account.role !== 'Pending' &&
            binding &&
            binding.userId === account.uid &&
            (binding.lockOnReopen || getSessionLockFlag())
          ) {
            setSessionLockFlag(true);
            setBiometricLocked(true);
          }
        } else {
          setSessionLockFlag(false);
          setBiometricLocked(false);
        }

        if (
          !isManagementRole(account.role) &&
          account.role !== 'Stock Manager' &&
          account.role !== 'Pending'
        ) {
          setActiveTab('my-dashboard');
        } else {
          setActiveTab('dashboard');
        }

        if (account.isActive && account.role !== 'Pending') {
          await logActivity({
            userId: account.uid,
            employeeName: account.displayName,
            action: 'Login',
            details: `Signed in as ${account.role}`,
          });
        }
      } catch (error) {
        console.error('Auth initialization error:', error);
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsub();
  }, [bootstrapTick]);

  // Scoped Real-Time Firestore Listeners + Offline Sync Metadata Tracking
  useEffect(() => {
    if (
      !currentUser ||
      !currentUser.isActive ||
      currentUser.role === 'Pending' ||
      currentUser.mustChangePassword === true
    ) {
      setSyncMap({});
      return;
    }

    const uid = currentUser.uid;
    const isAdminOrMgr = isManagementRole(currentUser.role);
    const isStockMgr = currentUser.role === 'Stock Manager';
    const isDistributor = currentUser.role === 'Distributor';

    const unsubs: (() => void)[] = [];

    const updateColSync = (colName: string, pendingWrites: number, fromCache: boolean) => {
      setSyncMap((prev) => {
        const existing = prev[colName];
        if (
          existing &&
          existing.pendingWrites === pendingWrites &&
          existing.fromCache === fromCache
        ) {
          return prev;
        }
        return { ...prev, [colName]: { pendingWrites, fromCache } };
      });
    };

    const subscribe = <T,>(
      colName: string,
      qRef: any,
      setter: React.Dispatch<React.SetStateAction<T[]>>,
      sortByTimeField?: string
    ) => {
      const u = onSnapshot(
        qRef,
        { includeMetadataChanges: true },
        (snap: any) => {
          let pendingWrites = 0;
          const items = snap.docs.map((d: any) => {
            if (d.metadata?.hasPendingWrites) pendingWrites += 1;
            return { id: d.id, ...d.data() };
          }) as T[];
          if (pendingWrites === 0 && snap.metadata?.hasPendingWrites) {
            pendingWrites = 1;
          }
          updateColSync(colName, pendingWrites, Boolean(snap.metadata?.fromCache));

          if (sortByTimeField) {
            items.sort(
              (a: any, b: any) => tsToMs(b[sortByTimeField]) - tsToMs(a[sortByTimeField])
            );
          }
          setter(items);
        },
        (err: unknown) => handleFirestoreError(err, OperationType.LIST, colName)
      );
      unsubs.push(u);
    };

    unsubs.push(
      onSnapshotsInSync(db, () => {
        setSnapshotsInSyncTick((t) => t + 1);
      })
    );

    // Company Settings listener
    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'company'),
        { includeMetadataChanges: true },
        (snap) => {
          updateColSync(
            'settings',
            snap.metadata.hasPendingWrites ? 1 : 0,
            snap.metadata.fromCache
          );
          if (snap.exists()) setSettings(snap.data() as CompanySettings);
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'settings/company')
      )
    );

    // Products available to all active roles
    subscribe<Product>('products', collection(db, 'products'), setProducts);

    // Notifications scoped to user or broadcast
    subscribe<NotificationItem>(
      'notifications',
      isAdminOrMgr
        ? collection(db, 'notifications')
        : query(collection(db, 'notifications'), where('recipientUid', 'in', [uid, 'ALL'])),
      setNotifications,
      'createdAt'
    );

    // Registered Biometric Passkeys (Super Admin / Admin see company-wide; others see own only)
    const isAdminOnly = ['Super Admin', 'Admin'].includes(currentUser.role);
    subscribe<BiometricCredential>(
      'biometricCredentials',
      isAdminOnly
        ? collection(db, 'biometricCredentials')
        : query(collection(db, 'biometricCredentials'), where('userId', '==', uid)),
      setBiometricCredentials,
      'createdAt'
    );

    if (isAdminOrMgr) {
      subscribe<UserAccount>('users', collection(db, 'users'), setUsers);
      subscribe<Employee>('employees', collection(db, 'employees'), setEmployees);
      subscribe<AttendanceRecord>('attendance', collection(db, 'attendance'), setAttendance, 'createdAt');
      subscribe<LeaveRequest>('leaveRequests', collection(db, 'leaveRequests'), setLeaveRequests, 'createdAt');
      subscribe<LocationPing>('locations', query(collection(db, 'locations'), orderBy('recordedAt', 'desc')), setLocations);
      subscribe<TaskItem>('tasks', collection(db, 'tasks'), setTasks, 'createdAt');
      subscribe<TaskUpdate>('taskUpdates', collection(db, 'taskUpdates'), setTaskUpdates, 'createdAt');
      subscribe<ActivityLog>('activityLogs', query(collection(db, 'activityLogs'), orderBy('createdAt', 'desc')), setActivities);
      subscribe<StockMovement>('stockMovements', collection(db, 'stockMovements'), setStockMovements, 'createdAt');
      subscribe<StockAllocation>('stockAllocations', collection(db, 'stockAllocations'), setAllocations);
      subscribe<Customer>('customers', collection(db, 'customers'), setCustomers);
      subscribe<SalesOrder>('salesOrders', collection(db, 'salesOrders'), setSalesOrders, 'createdAt');
      subscribe<PaymentRecord>('payments', collection(db, 'payments'), setPayments, 'createdAt');
      subscribe<Distributor>('distributors', collection(db, 'distributors'), setDistributors);
      subscribe<TourPlanEntry>('tourPlans', collection(db, 'tourPlans'), setTourPlans);
      subscribe<Doctor>('doctors', collection(db, 'doctors'), setDoctors);
      subscribe<DoctorCallRecord>('doctorCalls', collection(db, 'doctorCalls'), setDoctorCalls, 'createdAt');
      subscribe<ExpenseClaim>('expenses', collection(db, 'expenses'), setExpenses, 'createdAt');
    } else if (isStockMgr) {
      subscribe<StockMovement>('stockMovements', collection(db, 'stockMovements'), setStockMovements, 'createdAt');
      subscribe<StockAllocation>('stockAllocations', collection(db, 'stockAllocations'), setAllocations);
      subscribe<SalesOrder>('salesOrders', collection(db, 'salesOrders'), setSalesOrders, 'createdAt');
      subscribe<Distributor>('distributors', collection(db, 'distributors'), setDistributors);
      subscribe<AttendanceRecord>(
        'attendance',
        query(collection(db, 'attendance'), where('userId', '==', uid)),
        setAttendance,
        'createdAt'
      );
      subscribe<TaskItem>(
        'tasks',
        query(collection(db, 'tasks'), where('assignedToUid', '==', uid)),
        setTasks,
        'createdAt'
      );
      subscribe<ExpenseClaim>(
        'expenses',
        query(collection(db, 'expenses'), where('userId', '==', uid)),
        setExpenses,
        'createdAt'
      );
    } else if (isDistributor) {
      subscribe<StockAllocation>(
        'stockAllocations',
        query(collection(db, 'stockAllocations'), where('holderUid', '==', uid)),
        setAllocations
      );
      subscribe<SalesOrder>(
        'salesOrders',
        query(collection(db, 'salesOrders'), where('createdByUid', '==', uid)),
        setSalesOrders,
        'createdAt'
      );
      subscribe<PaymentRecord>(
        'payments',
        query(collection(db, 'payments'), where('payerUid', '==', uid)),
        setPayments,
        'createdAt'
      );
      subscribe<Distributor>(
        'distributors',
        query(collection(db, 'distributors'), where('uid', '==', uid)),
        setDistributors
      );
    } else {
      // Field Sales Employee — strictly scoped to own data
      subscribe<AttendanceRecord>(
        'attendance',
        query(collection(db, 'attendance'), where('userId', '==', uid)),
        setAttendance,
        'createdAt'
      );
      subscribe<LeaveRequest>(
        'leaveRequests',
        query(collection(db, 'leaveRequests'), where('userId', '==', uid)),
        setLeaveRequests,
        'createdAt'
      );
      subscribe<LocationPing>(
        'locations',
        query(collection(db, 'locations'), where('userId', '==', uid)),
        setLocations,
        'recordedAt'
      );
      subscribe<TaskItem>(
        'tasks',
        query(collection(db, 'tasks'), where('assignedToUid', '==', uid)),
        setTasks,
        'createdAt'
      );
      subscribe<TaskUpdate>(
        'taskUpdates',
        query(collection(db, 'taskUpdates'), where('authorUid', '==', uid)),
        setTaskUpdates,
        'createdAt'
      );
      subscribe<ActivityLog>(
        'activityLogs',
        query(collection(db, 'activityLogs'), where('userId', '==', uid)),
        setActivities,
        'createdAt'
      );
      subscribe<StockAllocation>(
        'stockAllocations',
        query(collection(db, 'stockAllocations'), where('holderUid', '==', uid)),
        setAllocations
      );
      subscribe<Customer>(
        'customers',
        query(collection(db, 'customers'), where('assignedEmployeeUid', '==', uid)),
        setCustomers
      );
      subscribe<SalesOrder>(
        'salesOrders',
        query(collection(db, 'salesOrders'), where('createdByUid', '==', uid)),
        setSalesOrders,
        'createdAt'
      );
      subscribe<PaymentRecord>(
        'payments',
        query(collection(db, 'payments'), where('collectedByUid', '==', uid)),
        setPayments,
        'createdAt'
      );
      subscribe<TourPlanEntry>(
        'tourPlans',
        query(collection(db, 'tourPlans'), where('employeeUid', '==', uid)),
        setTourPlans
      );
      subscribe<Doctor>(
        'doctors',
        query(collection(db, 'doctors'), where('assignedEmployeeUid', '==', uid)),
        setDoctors
      );
      subscribe<DoctorCallRecord>(
        'doctorCalls',
        query(collection(db, 'doctorCalls'), where('employeeUid', '==', uid)),
        setDoctorCalls,
        'createdAt'
      );
      subscribe<ExpenseClaim>(
        'expenses',
        query(collection(db, 'expenses'), where('userId', '==', uid)),
        setExpenses,
        'createdAt'
      );
    }

    return () => unsubs.forEach((fn) => fn());
  }, [currentUser]);

  const catalogAutoSyncedRef = useRef(false);
  useEffect(() => {
    if (!currentUser || catalogAutoSyncedRef.current) return;
    if (!isStockAuthorizedRole(currentUser.role)) {
      return;
    }
    const productsSync = syncMap.products;
    if (!productsSync || productsSync.fromCache) return;

    try {
      if (localStorage.getItem(OFFICIAL_CATALOG_STORAGE_KEY) === '1') {
        catalogAutoSyncedRef.current = true;
        return;
      }
    } catch {
      // ignore storage read issues
    }

    const missing = getMissingOfficialCatalogProducts(products);
    const needsClean = getProductsNeedingV2CleanMigration(products);
    catalogAutoSyncedRef.current = true;
    if (missing.length === 0 && needsClean.length === 0) {
      try {
        localStorage.setItem(OFFICIAL_CATALOG_STORAGE_KEY, '1');
      } catch {
        // ignore
      }
      return;
    }

    void syncOfficialGlacetorCatalog(products, true).then((updated) => {
      if (updated > 0) {
        try {
          localStorage.setItem(OFFICIAL_CATALOG_STORAGE_KEY, '1');
        } catch {
          // ignore
        }
      }
    });
  }, [currentUser, syncMap.products, products]);

  const navGroups = useMemo(() => {
    if (!currentUser) return [];
    if (isManagementRole(currentUser.role)) return ADMIN_NAV_GROUPS;
    if (currentUser.role === 'Stock Manager') return STOCK_MANAGER_NAV_GROUPS;
    if (currentUser.role === 'Distributor') return DISTRIBUTOR_NAV_GROUPS;
    return EMPLOYEE_NAV_GROUPS;
  }, [currentUser]);

  const navItems = useMemo(
    () => navGroups.flatMap((g) => g.items),
    [navGroups]
  );

  // Auto-expand sidebar group containing activeTab
  useEffect(() => {
    const ownerGroup = navGroups.find((g) =>
      g.items.some((item) => item.id === activeTab)
    );
    if (ownerGroup) {
      setExpandedGroups((prev) =>
        prev[ownerGroup.key] ? prev : { ...prev, [ownerGroup.key]: true }
      );
    }
  }, [activeTab, navGroups]);

  // Close top bar dropdown popovers on outside click
  useEffect(() => {
    if (!topQuickMenuOpen && !profileMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        topQuickMenuOpen &&
        topQuickMenuRef.current &&
        !topQuickMenuRef.current.contains(e.target as Node)
      ) {
        setTopQuickMenuOpen(false);
      }
      if (
        profileMenuOpen &&
        profileMenuRef.current &&
        !profileMenuRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [topQuickMenuOpen, profileMenuOpen]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  // Monitor device/browser geolocation permission state & clean up watch on unmount
  useEffect(() => {
    void ensureNativeLocationPermission().then((state) => {
      setLivePermissionState(state);
    });
    return () => {
      if (liveWatchIdRef.current !== null) {
        void clearUnifiedWatch(liveWatchIdRef.current);
        liveWatchIdRef.current = null;
      }
    };
  }, []);

  const persistTrackingFlags = (uid: string, active: boolean) => {
    try {
      const today = todayIsoDate();
      if (active) {
        localStorage.setItem(`${LIVE_TRACKING_DUTY_STORAGE_PREFIX}${uid}`, today);
        localStorage.setItem(`${LIVE_TRACKING_CONSENT_PREFIX}${uid}`, '1');
      } else {
        localStorage.removeItem(`${LIVE_TRACKING_DUTY_STORAGE_PREFIX}${uid}`);
      }
    } catch {
      // ignore storage errors
    }
  };

  const stopAppLiveTracking = async (options?: {
    recordCheckoutPing?: boolean;
    finalPosition?: LivePositionInput;
    note?: string;
  }) => {
    if (liveWatchIdRef.current !== null) {
      const id = liveWatchIdRef.current;
      liveWatchIdRef.current = null;
      await clearUnifiedWatch(id);
    }
    setIsLiveTracking(false);
    const ctx = latestTrackingContextRef.current;
    if (ctx.currentUser) {
      persistTrackingFlags(ctx.currentUser.uid, false);
    }

    if (options?.recordCheckoutPing && ctx.currentUser && ctx.currentUser.isActive) {
      const writeCheckout = async (coords: {
        latitude: number;
        longitude: number;
        accuracy?: number | null;
      }) => {
        if (!ctx.currentUser) return;
        await writeValidatedLocationPing({
          currentUser: ctx.currentUser,
          employees: ctx.employees,
          settings: ctx.settings,
          coords,
          status: 'Checked Out',
          trackingActive: false,
          note: options?.note || 'Checked out / stopped live tracking',
        });
      };

      if (options.finalPosition) {
        await writeCheckout(options.finalPosition.coords);
      } else {
        try {
          const pos = await getUnifiedCurrentPosition({
            enableHighAccuracy: true,
            timeout: 8000,
          });
          await writeCheckout(pos.coords);
        } catch {
          // non-blocking
        }
      }
    }
  };

  const startAppLiveTracking = (options?: {
    initialPosition?: LivePositionInput;
    note?: string;
    silentIfUnavailable?: boolean;
  }) => {
    const ctx = latestTrackingContextRef.current;
    if (!ctx.currentUser || !ctx.currentUser.isActive || ctx.currentUser.role === 'Pending') {
      return;
    }

    setLiveTrackingError('');
    if (options?.note) {
      liveNoteRef.current = options.note;
    }

    const handleNewPosition = async (pos: LivePositionInput, forceWrite = false) => {
      const activeCtx = latestTrackingContextRef.current;
      if (!activeCtx.currentUser || !activeCtx.currentUser.isActive) return;

      const now = Date.now();
      setIsLiveTracking(true);
      setLivePermissionState('granted');
      setLiveTrackingCoords({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Math.round(pos.coords.accuracy || 0),
        capturedAtMs: now,
      });
      persistTrackingFlags(activeCtx.currentUser.uid, true);

      const elapsed = now - lastLivePingWriteRef.current;
      const movedMeters = lastLivePingCoordsRef.current
        ? calculateHaversineMeters(
            lastLivePingCoordsRef.current.lat,
            lastLivePingCoordsRef.current.lng,
            pos.coords.latitude,
            pos.coords.longitude
          )
        : Infinity;

      // Immediate write on first ping, or every 20s, or on >= 40m movement after 8s
      if (forceWrite || elapsed >= 20000 || (movedMeters >= 40 && elapsed >= 8000)) {
        lastLivePingWriteRef.current = now;
        lastLivePingCoordsRef.current = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        };
        setLastLivePingAtMs(now);
        await writeValidatedLocationPing({
          currentUser: activeCtx.currentUser,
          employees: activeCtx.employees,
          settings: activeCtx.settings,
          coords: pos.coords,
          status: 'On Duty',
          trackingActive: true,
          note: liveNoteRef.current,
        });
      }
    };

    if (options?.initialPosition) {
      void handleNewPosition(options.initialPosition, true);
    }

    if (liveWatchIdRef.current !== null) {
      return;
    }

    setIsLiveTracking(true);
    persistTrackingFlags(ctx.currentUser.uid, true);

    void watchUnifiedPosition(
      (pos) => {
        void handleNewPosition(pos);
      },
      (err) => {
        setIsLiveTracking(false);
        if (err.code === 1) {
          setLivePermissionState('denied');
          if (latestTrackingContextRef.current.currentUser) {
            persistTrackingFlags(latestTrackingContextRef.current.currentUser.uid, false);
          }
          if (!options?.silentIfUnavailable) {
            setLiveTrackingError(
              'Location permission was denied. Enable GPS access in your browser/Android site settings.'
            );
          }
        } else if (!options?.silentIfUnavailable) {
          if (err.code === 2) {
            setLiveTrackingError('GPS signal unavailable. Ensure device location/GPS is turned on.');
          } else {
            setLiveTrackingError('Location request timed out. Move to an open area and try again.');
          }
        }
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    )
      .then((watchId) => {
        liveWatchIdRef.current = watchId;
      })
      .catch((err) => {
        setIsLiveTracking(false);
        if (!options?.silentIfUnavailable) {
          setLiveTrackingError(
            err?.message || 'Geolocation is not supported by this browser or device.'
          );
        }
      });
  };

  // Auto-resume live GPS tracking across page reloads if employee consented & is still checked in today
  const autoResumedUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentUser || !currentUser.isActive || currentUser.role === 'Pending') {
      autoResumedUidRef.current = null;
      return;
    }
    if (autoResumedUidRef.current === currentUser.uid) return;
    if (liveWatchIdRef.current !== null) return;

    const today = todayIsoDate();
    let storedDutyToday = false;
    try {
      storedDutyToday =
        localStorage.getItem(`${LIVE_TRACKING_DUTY_STORAGE_PREFIX}${currentUser.uid}`) ===
        today;
    } catch {
      storedDutyToday = false;
    }

    const checkedInToday = attendance.some(
      (a) =>
        a.userId === currentUser.uid &&
        a.date === today &&
        Boolean(a.checkInTime) &&
        !a.checkOutTime
    );

    if (checkedInToday && storedDutyToday && livePermissionState === 'granted') {
      autoResumedUidRef.current = currentUser.uid;
      startAppLiveTracking({
        silentIfUnavailable: true,
        note: 'Resumed active duty GPS tracking',
      });
    }
  }, [currentUser, attendance, livePermissionState]);

  const recordManualLivePing = useCallback<LiveTrackingController['recordManualPing']>(
    async ({ coords, status, trackingActive, customer, note }) => {
      const activeCtx = latestTrackingContextRef.current;
      if (!activeCtx.currentUser) return;
      const now = Date.now();
      setLastLivePingAtMs(now);
      setLiveTrackingCoords({
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: Math.round(coords.accuracy || 0),
        capturedAtMs: now,
      });
      await writeValidatedLocationPing({
        currentUser: activeCtx.currentUser,
        employees: activeCtx.employees,
        settings: activeCtx.settings,
        coords,
        status,
        trackingActive,
        customer,
        note,
      });
    },
    []
  );

  const clearLiveTrackingError = useCallback(() => {
    setLiveTrackingError('');
  }, []);

  const liveTrackingController: LiveTrackingController = useMemo(
    () => ({
      isTracking: isLiveTracking,
      permissionState: livePermissionState,
      trackingError: liveTrackingError,
      lastPingAtMs: lastLivePingAtMs,
      currentCoords: liveTrackingCoords,
      startLiveTracking: startAppLiveTracking,
      stopLiveTracking: stopAppLiveTracking,
      recordManualPing: recordManualLivePing,
      clearTrackingError: clearLiveTrackingError,
    }),
    [
      isLiveTracking,
      livePermissionState,
      liveTrackingError,
      lastLivePingAtMs,
      liveTrackingCoords,
      recordManualLivePing,
      clearLiveTrackingError,
    ]
  );

  const handleShiftCheckIn = async (
    pos: LivePositionInput,
    workMode: 'Field' | 'Office'
  ) => {
    startAppLiveTracking({
      initialPosition: pos,
      note: `${workMode} Attendance Check-In (Live)`,
      silentIfUnavailable: false,
    });
  };

  const handleShiftCheckOut = async (pos: LivePositionInput) => {
    await stopAppLiveTracking({
      recordCheckoutPing: true,
      finalPosition: pos,
      note: 'Attendance Check-Out',
    });
  };

  const handleCheckEmployeeLiveLocation = useCallback(
    (employeeUid: string) => {
      setFocusedLiveEmployeeUid(employeeUid);
      setActiveTab(isManagementRole(currentUser?.role) ? 'live-location' : 'my-visits');
    },
    [currentUser?.role]
  );

  const handleClearInitialLiveFocus = useCallback(() => {
    setFocusedLiveEmployeeUid(null);
  }, []);

  const handleLogout = async () => {
    await stopAppLiveTracking({ recordCheckoutPing: false });
    setSessionLockFlag(false);
    setBiometricLocked(false);
    setSensitiveModulesUnlocked(false);
    if (currentUser) {
      try {
        await logActivity({
          userId: currentUser.uid,
          employeeName: currentUser.displayName,
          action: 'Logout',
          details: 'Signed out of Glacetor Remedies BMS',
        });
      } catch {
        // non-blocking
      }
    }
    await signOut(auth);
  };

  const deviceBinding = useMemo(() => {
    void biometricBindingTick;
    return getDeviceBiometricBinding();
  }, [biometricBindingTick, currentUser?.uid]);

  const hasDeviceBiometric = Boolean(
    currentUser && deviceBinding && deviceBinding.userId === currentUser.uid
  );
  const showBiometricLockScreen = Boolean(biometricLocked && hasDeviceBiometric);

  const handleLockWithBiometrics = () => {
    if (!hasDeviceBiometric) return;
    setSessionLockFlag(true);
    setBiometricLocked(true);
    setSensitiveModulesUnlocked(false);
    setMobileMenuOpen(false);
  };

  const handleUnlockSensitiveModules = async () => {
    if (!deviceBinding) return;
    setUnlockingSensitive(true);
    setSensitiveUnlockError('');
    try {
      const res = await verifyDeviceBiometrics(deviceBinding.credentialId);
      await touchBiometricLastUsed(res.credentialId);
      setSensitiveModulesUnlocked(true);
    } catch (err: any) {
      setSensitiveUnlockError(
        err?.message || 'Could not verify Fingerprint / Face ID.'
      );
    } finally {
      setUnlockingSensitive(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <BrandLoader
          size={80}
          showFullLogo
          label="Loading Glacetor Remedies ERP..."
        />
      </div>
    );
  }

  if (
    !isFirebaseConfigured ||
    !firebaseUser ||
    needsFirstAdminSetup ||
    !currentUser ||
    currentUser.role === 'Pending' ||
    !currentUser.isActive ||
    currentUser.mustChangePassword === true ||
    showBiometricLockScreen
  ) {
    return (
      <>
        <AuthPortal
          firebaseUser={firebaseUser}
          currentUser={currentUser}
          needsFirstAdminSetup={needsFirstAdminSetup}
          pendingApproval={Boolean(currentUser && currentUser.role === 'Pending')}
          accountDeactivated={Boolean(currentUser && !currentUser.isActive)}
          forcePasswordChange={Boolean(currentUser && currentUser.mustChangePassword === true)}
          biometricLocked={showBiometricLockScreen}
          onBootstrapComplete={() => setBootstrapTick((t) => t + 1)}
          onPasswordChangeComplete={() => setBootstrapTick((t) => t + 1)}
          onBiometricUnlock={() => {
            setSessionLockFlag(false);
            setBiometricLocked(false);
            setSensitiveModulesUnlocked(true);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const isAdminPanel = isManagementRole(currentUser.role);
  const isStockManager = currentUser.role === 'Stock Manager';
  const isDistributor = currentUser.role === 'Distributor';
  const activeNavGroup = navGroups.find((g) =>
    g.items.some((i) => i.id === activeTab)
  );
  const activeNavLabel =
    navItems.find((i) => i.id === activeTab)?.label || 'Workspace';

  const quickHeaderActions: NavItem[] = isAdminPanel
    ? [
        { id: 'employees', label: 'Manage Employees', icon: Users },
        { id: 'tasks', label: 'Assign Field Task', icon: ClipboardList },
        { id: 'live-location', label: 'Live Field GPS Map', icon: MapPin },
        { id: 'expenses', label: 'Approve Expenses', icon: Receipt },
        { id: 'inventory', label: 'Batches & Expiry', icon: Boxes },
        { id: 'reports', label: 'Financial Reports', icon: BarChart3 },
        { id: 'settings', label: 'Company Settings', icon: Settings },
      ]
    : isStockManager
    ? [
        { id: 'inventory', label: 'Batches & Expiry', icon: Boxes },
        { id: 'stock-movements', label: 'Stock Movements', icon: ArrowLeftRight },
        { id: 'orders', label: 'Dispatch Orders', icon: ShoppingCart },
        { id: 'reports', label: 'Inventory Reports', icon: BarChart3 },
      ]
    : isDistributor
    ? [
        { id: 'my-stock', label: 'My Stock', icon: Package },
        { id: 'my-orders', label: 'My Orders', icon: ShoppingCart },
      ]
    : [
        { id: 'my-attendance', label: 'Shift Check-In / Out', icon: CalendarCheck },
        { id: 'my-visits', label: 'Log Field Visit', icon: MapPin },
        { id: 'my-doctors', label: 'Record Doctor Call', icon: Stethoscope },
        { id: 'my-sales', label: 'Create Sales Order', icon: ShoppingCart },
        { id: 'my-expenses', label: 'Submit Expense', icon: Receipt },
      ];

  const userInitials = (currentUser.displayName || 'GR')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const mobileQuickTabs = navItems.slice(0, 4);

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        if (isStockManager) {
          return (
            <StockManagerDashboard
              products={products}
              stockMovements={stockMovements}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          );
        }
        return (
          <AdminDashboard
            currentUser={currentUser}
            employees={employees}
            users={users}
            attendance={attendance}
            locations={locations}
            doctorCalls={doctorCalls}
            tasks={tasks}
            products={products}
            salesOrders={salesOrders}
            payments={payments}
            distributors={distributors}
            customers={customers}
            leaveRequests={leaveRequests}
            expenses={expenses}
            tourPlans={tourPlans}
            stockMovements={stockMovements}
            activities={activities}
            settings={settings}
            onNavigate={(tab: AdminTab) => setActiveTab(tab)}
            onCheckLiveLocation={handleCheckEmployeeLiveLocation}
          />
        );
      case 'my-dashboard':
        if (isDistributor) {
          const distProfile = distributors.find(
            (d) =>
              d.uid === currentUser.uid ||
              d.email.toLowerCase() === currentUser.email.toLowerCase()
          );
          return (
            <DistributorDashboard
              currentUser={currentUser}
              distributorProfile={distProfile}
              allocations={allocations}
              orders={salesOrders}
              payments={payments}
              products={products}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          );
        }
        return (
          <EmployeeDashboard
            currentUser={currentUser}
            attendance={attendance}
            tasks={tasks}
            activities={activities}
            customers={customers}
            allocations={allocations}
            salesOrders={salesOrders}
            leaveRequests={leaveRequests}
            locations={locations}
            notifications={notifications}
            isLiveTrackingActive={isLiveTracking}
            onNavigate={(tab: EmployeeTab) => setActiveTab(tab)}
          />
        );
      case 'employees':
        return (
          <EmployeesModule
            currentUser={currentUser}
            employees={employees}
            users={users}
            onCheckLiveLocation={handleCheckEmployeeLiveLocation}
          />
        );
      case 'live-location':
      case 'my-visits':
        return (
          <LocationTrackingModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            locations={locations}
            employees={employees}
            customers={customers}
            doctorCalls={doctorCalls}
            settings={settings}
            liveTracking={liveTrackingController}
            initialFocusEmployeeUid={focusedLiveEmployeeUid}
            onClearInitialFocus={handleClearInitialLiveFocus}
          />
        );
      case 'attendance':
      case 'my-attendance':
        return (
          <AttendanceModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            attendance={attendance}
            leaveRequests={leaveRequests}
            employees={employees}
            settings={settings}
            onShiftCheckIn={handleShiftCheckIn}
            onShiftCheckOut={handleShiftCheckOut}
          />
        );
      case 'tour-plan':
      case 'my-tour-plan':
        return (
          <TourPlanModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            tourPlans={tourPlans}
            employees={employees}
            customers={customers}
          />
        );
      case 'tasks':
      case 'my-tasks':
        return (
          <TasksModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            tasks={tasks}
            taskUpdates={taskUpdates}
            employees={employees}
          />
        );
      case 'activity':
      case 'my-activity':
        return (
          <ActivityModule
            isAdminView={isAdminPanel}
            activities={activities}
            employees={employees}
          />
        );
      case 'products':
      case 'inventory':
      case 'stock-movements':
      case 'my-stock':
        return (
          <InventoryModule
            currentUser={currentUser}
            mode={activeTab}
            isStockAuthorized={isAdminPanel || isStockManager}
            products={products}
            stockMovements={stockMovements}
            salesOrders={salesOrders}
            allocations={allocations}
            employees={employees}
            distributors={distributors}
          />
        );
      case 'doctors':
      case 'my-doctors':
        return (
          <DoctorsModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            doctors={doctors}
            doctorCalls={doctorCalls}
            products={products}
            employees={employees}
            settings={settings}
          />
        );
      case 'customers':
      case 'sales':
      case 'orders':
      case 'distributors':
      case 'payments':
      case 'my-customers':
      case 'my-sales':
      case 'my-orders':
        return (
          <SalesCustomersModule
            currentUser={currentUser}
            mode={activeTab}
            isAdminView={isAdminPanel || isStockManager}
            customers={customers}
            products={products}
            orders={salesOrders}
            payments={payments}
            distributors={distributors}
            employees={employees}
            onOpenExpenses={() =>
              setActiveTab(isAdminPanel ? 'expenses' : 'my-expenses')
            }
          />
        );
      case 'expenses':
      case 'my-expenses':
        return (
          <ExpensesModule
            currentUser={currentUser}
            isAdminView={isAdminPanel}
            expenses={expenses}
            employees={employees}
          />
        );
      case 'reports':
        return (
          <ReportsModule
            employees={employees}
            attendance={attendance}
            activities={activities}
            tasks={tasks}
            locations={locations}
            doctorCalls={doctorCalls}
            salesOrders={salesOrders}
            products={products}
            customers={customers}
            distributors={distributors}
            payments={payments}
          />
        );
      case 'notifications':
        return <NotificationsModule notifications={notifications} />;
      case 'settings':
        return (
          <SettingsModule
            currentUser={currentUser}
            settings={settings}
            biometricCredentials={biometricCredentials}
            onLockWithBiometrics={handleLockWithBiometrics}
            onBiometricBindingChange={() =>
              setBiometricBindingTick((t) => t + 1)
            }
            onEnrolledHere={() => setSensitiveModulesUnlocked(true)}
          />
        );
      case 'my-profile':
        return (
          <ProfileModule
            currentUser={currentUser}
            biometricCredentials={biometricCredentials}
            onLockWithBiometrics={handleLockWithBiometrics}
            onBiometricBindingChange={() =>
              setBiometricBindingTick((t) => t + 1)
            }
            onEnrolledHere={() => setSensitiveModulesUnlocked(true)}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FA] flex flex-col md:flex-row">
      {/* Desktop Fixed Sidebar (264px expanded / 72px compact rail) */}
      <aside
        className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 bg-gradient-to-b from-[#0F2744] via-[#122949] to-[#162C50] text-white z-30 no-print border-r border-slate-800/40 transition-all duration-200 ${
          sidebarCollapsed ? 'md:w-[72px]' : 'md:w-64'
        }`}
      >
        <div
          className={`px-3.5 py-3.5 border-b border-white/10 flex items-center ${
            sidebarCollapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
        >
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={() => setActiveTab(isAdminPanel || isStockManager ? 'dashboard' : 'my-dashboard')}
              title="Glacetor Remedies Pvt. Ltd."
              className="focus:outline-none"
            >
              <BrandMark size={36} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab(isAdminPanel || isStockManager ? 'dashboard' : 'my-dashboard')}
              className="flex items-center gap-2.5 min-w-0 text-left group"
            >
              <BrandMark size={36} />
              <div className="min-w-0">
                <div className="text-[13px] font-bold tracking-tight truncate text-white group-hover:text-[#35B5C7] transition-colors">
                  Glacetor Remedies
                </div>
                <div className="text-[11px] text-slate-300/90 truncate">
                  {getRoleDisplayLabel(currentUser.role)}
                </div>
              </div>
            </button>
          )}
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              title="Collapse Sidebar"
              className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              aria-label="Collapse navigation sidebar"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {sidebarCollapsed && (
          <div className="px-2 pt-2.5 flex justify-center">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="Expand Sidebar"
              className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
              aria-label="Expand navigation sidebar"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        <nav className="flex-1 overflow-y-auto sidebar-scroll px-2.5 py-3 space-y-3">
          {navGroups.map((group) => {
            const isExpanded = expandedGroups[group.key] !== false;
            return (
              <div key={group.key} className="space-y-0.5">
                {!sidebarCollapsed && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedGroups((prev) => ({
                        ...prev,
                        [group.key]: !isExpanded,
                      }))
                    }
                    className="w-full flex items-center justify-between px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200 transition-colors"
                  >
                    <span className="truncate">{group.label}</span>
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>
                )}

                {(sidebarCollapsed || isExpanded) && (
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = activeTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={sidebarCollapsed ? item.label : undefined}
                          onClick={() => setActiveTab(item.id)}
                          className={`w-full flex items-center ${
                            sidebarCollapsed
                              ? 'justify-center px-2 py-2.5'
                              : 'justify-between px-3 py-2'
                          } rounded-lg text-xs font-medium transition-colors ${
                            active
                              ? 'bg-[#0EA5B7] text-white shadow-xs'
                              : 'text-slate-300 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <span
                            className={`flex items-center ${
                              sidebarCollapsed ? 'justify-center' : 'gap-2.5 truncate'
                            }`}
                          >
                            <Icon className="w-4 h-4 shrink-0" />
                            {!sidebarCollapsed && (
                              <span className="truncate">{item.label}</span>
                            )}
                          </span>
                          {!sidebarCollapsed &&
                            item.id === 'notifications' &&
                            unreadCount > 0 && (
                              <span className="font-mono text-[10px] font-bold bg-white text-[#0F2744] px-1.5 py-0.5 rounded">
                                {unreadCount}
                              </span>
                            )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div className="p-2.5 border-t border-white/10 space-y-1">
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() =>
                setActiveTab(isAdminPanel ? 'settings' : 'my-profile')
              }
              className="w-full px-2.5 py-2 rounded-lg hover:bg-white/10 transition-colors text-left"
            >
              <div className="text-xs font-semibold text-white truncate">
                {currentUser.displayName}
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {currentUser.email}
              </div>
            </button>
          )}
          {hasDeviceBiometric && (
            <button
              type="button"
              onClick={handleLockWithBiometrics}
              title="Lock App"
              className={`w-full flex items-center ${
                sidebarCollapsed ? 'justify-center px-2' : 'gap-2 px-3'
              } py-2 text-xs font-medium text-emerald-300 hover:bg-white/10 hover:text-emerald-200 rounded-lg transition-colors`}
            >
              <Lock className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && <span>Lock App</span>}
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            title="Sign Out"
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'justify-center px-2' : 'gap-2 px-3'
            } py-2 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white rounded-lg transition-colors`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!sidebarCollapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div
        className={`flex-1 flex flex-col min-h-screen transition-all duration-200 ${
          sidebarCollapsed ? 'md:pl-[72px]' : 'md:pl-64'
        }`}
      >
        {/* Enterprise Top Navigation Bar */}
        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-3 sm:px-5 h-14 flex items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 -ml-1 text-slate-600 hover:text-[#0F2744] hover:bg-slate-100 rounded-lg"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="md:hidden shrink-0">
              <BrandMark size={30} surface="transparent" />
            </div>
            <div className="hidden lg:flex items-center pr-3 border-r border-slate-200 shrink-0">
              <BrandWordmark heightClass="h-7" />
            </div>
            <div className="min-w-0">
              <div className="text-xs text-slate-400 hidden sm:flex items-center gap-1.5 truncate">
                <span className="lg:hidden font-medium text-slate-600">
                  Glacetor Remedies
                </span>
                <span className="lg:hidden">/</span>
                {activeNavGroup && (
                  <>
                    <span>{activeNavGroup.label}</span>
                    <span>/</span>
                  </>
                )}
                <span className="font-semibold text-[#0F2744] truncate">
                  {activeNavLabel}
                </span>
              </div>
              <h1 className="text-sm font-bold text-slate-900 sm:hidden truncate">
                {activeNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isLiveTracking && (
              <button
                type="button"
                onClick={() =>
                  setActiveTab(isAdminPanel ? 'live-location' : 'my-visits')
                }
                title="Live GPS tracking is active across all tabs"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-[#15803D] bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg whitespace-nowrap"
              >
                <span className="w-2 h-2 rounded-full bg-[#15803D] animate-pulse shrink-0" />
                <span>GPS Live</span>
              </button>
            )}

            {/* Quick Actions Dropdown */}
            <div ref={topQuickMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setTopQuickMenuOpen((v) => !v);
                }}
                aria-expanded={topQuickMenuOpen}
                title="Quick Actions"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0F2744] bg-slate-100 hover:bg-slate-200/80 border border-slate-200 rounded-lg whitespace-nowrap min-h-[36px] transition-colors"
              >
                <Zap className="w-3.5 h-3.5 text-[#0EA5B7]" />
                <span className="hidden md:inline">Quick Actions</span>
              </button>

              {topQuickMenuOpen && (
                <div className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-50">
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 border-b border-slate-100">
                    Quick Navigation
                  </div>
                  {quickHeaderActions.map((qa) => {
                    const QIcon = qa.icon;
                    return (
                      <button
                        key={qa.id}
                        type="button"
                        onClick={() => {
                          setActiveTab(qa.id);
                          setTopQuickMenuOpen(false);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-[#0F2744] transition-colors text-left"
                      >
                        <QIcon className="w-4 h-4 text-[#0EA5B7] shrink-0" />
                        <span className="truncate">{qa.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <SyncStatusIndicator
              syncMap={syncMap}
              snapshotsInSyncTick={snapshotsInSyncTick}
            />
            <PWAInstallButton />
            {hasDeviceBiometric && (
              <button
                type="button"
                onClick={handleLockWithBiometrics}
                title="Lock with Fingerprint / Face ID"
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#15803D] bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap min-h-[36px]"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">Lock</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className="relative p-2 text-slate-600 hover:text-[#0F2744] hover:bg-slate-100 rounded-lg min-h-[38px] min-w-[38px] flex items-center justify-center"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 text-[10px] font-mono font-bold text-white bg-[#0EA5B7] rounded px-1 leading-tight">
                  {unreadCount}
                </span>
              )}
            </button>

            {/* Interactive User Profile Chip & Menu */}
            <div ref={profileMenuRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setTopQuickMenuOpen(false);
                  setProfileMenuOpen((v) => !v);
                }}
                aria-expanded={profileMenuOpen}
                className="inline-flex items-center gap-2 pl-1.5 pr-2 py-1 rounded-lg border border-slate-200 hover:border-slate-300 hover:bg-slate-50 transition-colors min-h-[36px]"
              >
                <span className="w-7 h-7 rounded-lg bg-[#0F2744] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                  {userInitials}
                </span>
                <span className="hidden xl:block text-left max-w-[130px]">
                  <span className="block text-xs font-semibold text-slate-900 truncate leading-tight">
                    {currentUser.displayName}
                  </span>
                  <span className="block text-[10px] text-slate-500 truncate leading-tight">
                    {getRoleDisplayLabel(currentUser.role)}
                  </span>
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-white border border-slate-200 rounded-xl shadow-lg p-3 z-50 space-y-2">
                  <div className="pb-2 border-b border-slate-100">
                    <div className="text-xs font-bold text-[#0F2744] truncate">
                      {currentUser.displayName}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {currentUser.email}
                    </div>
                    <div className="text-[11px] font-medium text-[#0E94B4] mt-0.5">
                      {currentUser.designation &&
                      currentUser.designation !== getRoleDisplayLabel(currentUser.role)
                        ? `${currentUser.designation} · ${getRoleDisplayLabel(currentUser.role)}`
                        : getRoleDisplayLabel(currentUser.role)}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab(isAdminPanel ? 'settings' : 'my-profile');
                      setProfileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-[#0F2744] rounded-lg transition-colors text-left"
                  >
                    {isAdminPanel ? (
                      <Settings className="w-4 h-4 text-slate-500" />
                    ) : (
                      <UserIcon className="w-4 h-4 text-slate-500" />
                    )}
                    <span>
                      {isAdminPanel ? 'Company Profile & Settings' : 'My Profile & Biometrics'}
                    </span>
                  </button>

                  {hasDeviceBiometric && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        handleLockWithBiometrics();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-[#15803D] hover:bg-emerald-50 rounded-lg transition-colors text-left"
                    >
                      <Lock className="w-4 h-4" />
                      <span>Lock Workspace Session</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      handleLogout();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-lg transition-colors text-left"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="flex-1 p-4 md:p-6 pb-24 md:pb-8 max-w-7xl w-full mx-auto">
          {hasDeviceBiometric &&
          deviceBinding?.protectSensitiveModules !== false &&
          SENSITIVE_MODULE_TABS.has(activeTab) &&
          !sensitiveModulesUnlocked ? (
            <div className="max-w-md mx-auto mt-10 bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-4 shadow-sm">
              <div className="w-12 h-12 rounded-xl bg-emerald-50 border border-emerald-200 text-[#15803D] flex items-center justify-center mx-auto">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Biometric Verification Required
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  <strong>{activeNavLabel}</strong> is protected on {deviceBinding?.deviceLabel}. Verify with Fingerprint or Face ID to view this module.
                </p>
              </div>
              {sensitiveUnlockError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs text-left">
                  {sensitiveUnlockError}
                </div>
              )}
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={unlockingSensitive}
                  onClick={handleUnlockSensitiveModules}
                  className="w-full py-3 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-xl flex items-center justify-center gap-2 min-h-[44px] disabled:opacity-60"
                >
                  <Fingerprint className="w-4 h-4" />
                  {unlockingSensitive
                    ? 'Verifying Hardware...'
                    : 'Unlock with Fingerprint / Face ID'}
                </button>
                <button
                  type="button"
                  onClick={handleLockWithBiometrics}
                  className="w-full py-2.5 px-4 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-xl flex items-center justify-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Entire App
                </button>
              </div>
            </div>
          ) : (
            renderContent()
          )}
        </main>
      </div>

      {/* Android / Mobile Bottom Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-slate-200 grid grid-cols-5 h-14 pb-safe no-print">
        {mobileQuickTabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setActiveTab(item.id);
                setMobileMenuOpen(false);
              }}
              className={`flex flex-col items-center justify-center min-h-[44px] ${
                active ? 'text-[#0EA5B7] font-semibold' : 'text-slate-500'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] mt-0.5 truncate max-w-[64px]">
                {item.label.replace('My ', '')}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className="flex flex-col items-center justify-center min-h-[44px] text-slate-600"
        >
          <Menu className="w-5 h-5" />
          <span className="text-[10px] mt-0.5">Menu</span>
        </button>
      </nav>

      {/* Mobile Full Navigation Drawer (Grouped) */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-0 z-40 bg-slate-900/50 flex flex-col justify-end no-print">
          <div className="bg-white rounded-t-2xl max-h-[82vh] overflow-y-auto p-5 pb-20 space-y-5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-3 min-w-0">
                <BrandMark size={34} />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[#0F2744] truncate">
                    {currentUser.displayName}
                  </div>
                  <div className="text-xs text-slate-500 truncate">
                    {currentUser.designation &&
                    currentUser.designation !== getRoleDisplayLabel(currentUser.role)
                      ? `${currentUser.designation} · ${getRoleDisplayLabel(currentUser.role)}`
                      : getRoleDisplayLabel(currentUser.role)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-500"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              {navGroups.map((group) => (
                <div key={group.key}>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    {group.label}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = activeTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setActiveTab(item.id);
                            setMobileMenuOpen(false);
                          }}
                          className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium text-left min-h-[44px] ${
                            active
                              ? 'bg-[#0F2744] text-white'
                              : 'bg-slate-50 text-slate-700 border border-slate-200'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              {hasDeviceBiometric && (
                <button
                  type="button"
                  onClick={handleLockWithBiometrics}
                  className="w-full py-3 text-xs font-semibold text-[#15803D] bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-center gap-2"
                >
                  <Lock className="w-4 h-4" />
                  Lock App (Fingerprint / Face ID)
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="w-full py-3 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl flex items-center justify-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {(activeTab === 'dashboard' || activeTab === 'my-dashboard') && !mobileMenuOpen && (
        <QuickActionMenu
          currentUser={currentUser}
          attendance={attendance}
          customers={customers}
          doctors={doctors}
          products={products}
          allocations={allocations}
          employees={employees}
          settings={settings}
          onNavigate={(tab) => setActiveTab(tab)}
          onShiftCheckIn={handleShiftCheckIn}
          onShiftCheckOut={handleShiftCheckOut}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  return (
    <ErrorBoundary>
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm no-print">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <WorkspaceApp />
    </ErrorBoundary>
  );
}
