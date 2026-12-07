import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Boxes,
  Building2,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock,
  CreditCard,
  IndianRupee,
  Info,
  MapPin,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  TrendingUp,
  Truck,
  Users,
} from 'lucide-react';
import {
  ActivityLog,
  AdminTab,
  AttendanceRecord,
  CompanySettings,
  Customer,
  Distributor,
  DoctorCallRecord,
  Employee,
  ExpenseClaim,
  LeaveRequest,
  LocationPing,
  PaymentRecord,
  Product,
  SalesOrder,
  StockMovement,
  TaskItem,
  TourPlanEntry,
  UserAccount,
} from '../types/erp';
import {
  currentMonthKey,
  daysUntilDate,
  formatCurrency,
  formatTimestamp,
  todayIsoDate,
  tsToMs,
} from '../lib/utils';
import {
  BreakdownProgressCard,
  PerformanceTrendDatum,
  PerformanceTrendsCard,
  RevenueBarChart,
} from '../components/DashboardCharts';
import { BrandMark } from '../components/BrandMark';
import { getLatestLocationsByUser } from '../lib/mapClustering';
import { getLivePingStatusInfo } from '../lib/liveLocation';
import { getRoleDisplayLabel } from '../lib/roles';

interface AdminDashboardProps {
  currentUser?: UserAccount | null;
  employees: Employee[];
  users?: UserAccount[];
  attendance: AttendanceRecord[];
  locations: LocationPing[];
  doctorCalls?: DoctorCallRecord[];
  tasks: TaskItem[];
  products: Product[];
  salesOrders: SalesOrder[];
  payments?: PaymentRecord[];
  distributors?: Distributor[];
  customers?: Customer[];
  leaveRequests: LeaveRequest[];
  expenses?: ExpenseClaim[];
  tourPlans?: TourPlanEntry[];
  stockMovements: StockMovement[];
  activities?: ActivityLog[];
  settings: CompanySettings | null;
  onNavigate: (tab: AdminTab) => void;
  onCheckLiveLocation?: (employeeUid: string) => void;
}

type CommandSection =
  | 'overview'
  | 'company'
  | 'workforce'
  | 'inventory'
  | 'commercial'
  | 'finance'
  | 'governance';

const COMMAND_SECTIONS: { id: CommandSection; label: string }[] = [
  { id: 'overview', label: 'All Domains' },
  { id: 'company', label: 'Company Profile' },
  { id: 'workforce', label: 'Staff & Managers' },
  { id: 'inventory', label: 'Inventory & Expiry' },
  { id: 'commercial', label: 'Sales & Supply' },
  { id: 'finance', label: 'Finance & Reports' },
  { id: 'governance', label: 'Roles & Audit' },
];

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  currentUser,
  employees,
  users = [],
  attendance,
  locations,
  doctorCalls = [],
  tasks,
  products,
  salesOrders,
  payments = [],
  distributors = [],
  customers = [],
  leaveRequests,
  expenses = [],
  tourPlans = [],
  stockMovements,
  activities = [],
  settings,
  onNavigate,
  onCheckLiveLocation,
}) => {
  const [section, setSection] = useState<CommandSection>('overview');

  const today = todayIsoDate();
  const monthKey = currentMonthKey();
  const expiryThresholdDays = settings?.expiryAlertDays || 90;
  const isSuperAdmin = currentUser?.role === 'Super Admin';

  // 1. Workforce & Attendance metrics
  const totalEmployees = employees.length;
  const activeEmployees = employees.filter((e) => e.status === 'Active').length;
  const pendingUserApprovals = users.filter((u) => u.role === 'Pending').length;
  const todayAtt = attendance.filter((a) => a.date === today);
  const presentEmployees = todayAtt.filter(
    (a) => a.status === 'Present' || a.status === 'Late'
  ).length;
  const absentEmployees = Math.max(0, activeEmployees - presentEmployees);
  const onDutyEmployees = todayAtt.filter((a) => a.checkInTime && !a.checkOutTime).length;

  const nowMs = Date.now();
  const latestNonDemoPings = getLatestLocationsByUser(
    locations.filter((l) => !l.isDemo)
  );
  const liveEmployeePings = latestNonDemoPings.filter(
    (l) => l.trackingActive && l.status !== 'Checked Out'
  );
  const trackingCount = liveEmployeePings.length;

  const roleCounts = useMemo(() => {
    const map = new Map<string, number>();
    employees.forEach((emp) => {
      const label = getRoleDisplayLabel(emp.role);
      map.set(label, (map.get(label) || 0) + 1);
    });
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [employees]);

  // 2. Tasks metrics
  const todaysTasks = tasks.filter(
    (t) => t.startDate === today || t.deadline === today
  ).length;
  const pendingTasks = tasks.filter((t) =>
    ['Assigned', 'Accepted', 'In Progress', 'Pending Approval'].includes(t.status)
  ).length;
  const completedTasks = tasks.filter((t) =>
    ['Completed', 'Approved'].includes(t.status)
  ).length;
  const overdueTasks = tasks.filter(
    (t) =>
      t.status === 'Overdue' ||
      (t.deadline < today &&
        !['Completed', 'Approved', 'Cancelled'].includes(t.status))
  ).length;

  // 3. Inventory, Batch Valuation & Expiry metrics
  const totalProducts = products.length;
  const totalStockUnits = products.reduce(
    (sum, p) => sum + (Number(p.availableStock) || 0),
    0
  );
  const stockCostValuation = products.reduce(
    (sum, p) => sum + (Number(p.availableStock) || 0) * (Number(p.purchasePrice) || 0),
    0
  );
  const stockSellingValuation = products.reduce(
    (sum, p) => sum + (Number(p.availableStock) || 0) * (Number(p.sellingPrice) || 0),
    0
  );
  const lowStockList = useMemo(
    () =>
      products.filter(
        (p) => (Number(p.availableStock) || 0) <= (Number(p.minStockLevel) || 0)
      ),
    [products]
  );
  const expiringList = useMemo(
    () =>
      products
        .map((p) => ({ product: p, daysLeft: daysUntilDate(p.expiryDate) }))
        .filter((item) => item.daysLeft <= expiryThresholdDays)
        .sort((a, b) => a.daysLeft - b.daysLeft),
    [products, expiryThresholdDays]
  );

  // 4. Commercial, Distributor Purchases & Financial metrics
  const activeOrders = salesOrders.filter((o) => o.orderStatus !== 'Cancelled');
  const customerSalesOrders = activeOrders.filter(
    (o) => o.orderType === 'Customer Sale'
  );
  const distributorPurchaseOrders = activeOrders.filter(
    (o) => o.orderType === 'Distributor Purchase'
  );

  const todaySales = activeOrders
    .filter((o) => {
      const ms = tsToMs(o.createdAt);
      return ms > 0 && new Date(ms).toISOString().slice(0, 10) === today;
    })
    .reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

  const monthlySales = activeOrders
    .filter((o) => {
      const ms = tsToMs(o.createdAt);
      return ms > 0 && new Date(ms).toISOString().slice(0, 7) === monthKey;
    })
    .reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

  const totalBilled = activeOrders.reduce(
    (sum, o) => sum + (Number(o.totalAmount) || 0),
    0
  );
  const totalPaidOnOrders = activeOrders.reduce(
    (sum, o) => sum + (Number(o.paidAmount) || 0),
    0
  );
  const totalRecordedPayments = payments.reduce(
    (sum, p) => sum + (Number(p.amount) || 0),
    0
  );
  const totalCollected = Math.max(totalPaidOnOrders, totalRecordedPayments);
  const pendingPaymentsAmount = activeOrders.reduce(
    (sum, o) => sum + (Number(o.pendingAmount) || 0),
    0
  );

  const stockInMovements = stockMovements.filter(
    (m) => m.movementType === 'Stock In' && m.status === 'Approved'
  );
  const stockInTotalUnits = stockInMovements.reduce(
    (sum, m) => sum + (Number(m.quantity) || 0),
    0
  );

  // Expenses metrics
  const pendingExpenses = expenses.filter(
    (e) => e.status === 'Pending Approval'
  );
  const pendingExpenseAmount = pendingExpenses.reduce(
    (sum, e) => sum + (Number(e.amount) || 0),
    0
  );
  const approvedExpenseTotal = expenses
    .filter((e) => e.status === 'Approved' || e.status === 'Reimbursed')
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

  // Pending approvals across all 6 operational queues
  const pendingLeaves = leaveRequests.filter((l) => l.status === 'Pending').length;
  const pendingStockApprovals = stockMovements.filter(
    (m) => m.status === 'Pending Approval'
  ).length;
  const tasksAwaitingApproval = tasks.filter(
    (t) => t.status === 'Pending Approval' || t.status === 'Completed'
  ).length;
  const pendingTourPlans = tourPlans.filter(
    (t) => t.approvalStatus === 'Submitted'
  ).length;
  const pendingOrders = salesOrders.filter((o) => o.orderStatus === 'Pending').length;

  // Chart series (last 6 months)
  const monthBuckets = new Map<string, { billed: number; collected: number }>();
  for (let i = 5; i >= 0; i--) {
    const d = new Date();
    d.setMonth(d.getMonth() - i);
    const key = d.toISOString().slice(0, 7);
    monthBuckets.set(key, { billed: 0, collected: 0 });
  }
  activeOrders.forEach((o) => {
    const ms = tsToMs(o.createdAt);
    const key = ms ? new Date(ms).toISOString().slice(0, 7) : monthKey;
    if (monthBuckets.has(key)) {
      const prev = monthBuckets.get(key)!;
      prev.billed += Number(o.totalAmount) || 0;
      prev.collected += Number(o.paidAmount) || 0;
    }
  });
  const chartData = Array.from(monthBuckets.entries()).map(([k, v]) => ({
    label: k.slice(5) + '/' + k.slice(2, 4),
    value: v.billed,
    secondary: v.collected,
  }));

  // Last 7 days daily sales & total visit counts
  const sevenDayBuckets = new Map<string, PerformanceTrendDatum>();
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    const dayLabel =
      i === 0
        ? 'Today'
        : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
    sevenDayBuckets.set(iso, {
      date: iso,
      dayLabel,
      sales: 0,
      visits: 0,
      customerVisits: 0,
      doctorCalls: 0,
    });
  }

  activeOrders.forEach((o) => {
    const ms = tsToMs(o.createdAt);
    if (!ms) return;
    const key = new Date(ms).toISOString().slice(0, 10);
    const bucket = sevenDayBuckets.get(key);
    if (bucket) {
      bucket.sales += Number(o.totalAmount) || 0;
    }
  });

  locations.forEach((l) => {
    if (l.status !== 'Customer Visit') return;
    const ms = tsToMs(l.recordedAt);
    if (!ms) return;
    const key = new Date(ms).toISOString().slice(0, 10);
    const bucket = sevenDayBuckets.get(key);
    if (bucket) {
      bucket.customerVisits += 1;
      bucket.visits += 1;
    }
  });

  doctorCalls.forEach((c) => {
    const key =
      c.callDate ||
      (tsToMs(c.createdAt) ? new Date(tsToMs(c.createdAt)).toISOString().slice(0, 10) : '');
    const bucket = key ? sevenDayBuckets.get(key) : undefined;
    if (bucket) {
      bucket.doctorCalls += 1;
      bucket.visits += 1;
    }
  });

  const performance7dData = Array.from(sevenDayBuckets.values());

  const showAll = section === 'overview';

  return (
    <div className="space-y-6">
      {/* Executive Command Header */}
      <div className="bg-gradient-to-r from-[#0F2744] via-[#152E52] to-[#1D2856] text-white rounded-2xl p-5 md:p-6 border border-[#0B1D33] shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-4">
          <BrandMark size={48} className="hidden sm:flex shrink-0" />
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#35B5C7]">
              {settings?.companyName || 'Glacetor Remedies Pvt. Ltd.'} ·{' '}
              {isSuperAdmin ? 'Super Admin Executive Suite' : 'Management Command Center'}
            </div>
            <h2 className="text-lg md:text-xl font-bold tracking-tight mt-0.5">
              {currentUser?.displayName
                ? `Welcome, ${currentUser.displayName}`
                : 'Company Operations Overview'}
            </h2>
            <p className="text-xs text-slate-300 mt-1">
              Ledger Date: <span className="font-mono tabular-nums">{today}</span> ·{' '}
              {totalEmployees} Staff · {totalProducts} Pharma SKUs ·{' '}
              {distributors.length} Distributors · {customers.length} Accounts
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('live-location')}
            className="px-3.5 py-2 text-xs font-medium bg-white/10 hover:bg-white/20 text-white rounded-lg transition-colors whitespace-nowrap inline-flex items-center gap-1.5"
          >
            <MapPin className="w-3.5 h-3.5 text-[#35B5C7]" />
            <span>Live GPS ({trackingCount})</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="px-3.5 py-2 text-xs font-semibold bg-[#0EA5B7] hover:bg-[#0B8E9E] text-white rounded-lg transition-colors whitespace-nowrap"
          >
            Assign Task
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="px-3.5 py-2 text-xs font-medium bg-white/10 hover:bg-white/20 text-white rounded-lg transition-colors whitespace-nowrap"
          >
            Reports
          </button>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="px-3 py-2 text-xs font-medium bg-white/10 hover:bg-white/20 text-white rounded-lg transition-colors whitespace-nowrap inline-flex items-center gap-1.5"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Settings</span>
          </button>
        </div>
      </div>

      {/* Super Admin Domain Switcher Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 flex items-center gap-1 overflow-x-auto">
        {COMMAND_SECTIONS.map((item) => {
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'bg-[#0F2744] text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Pillar 1: Workforce & Field Attendance */}
      {(showAll || section === 'workforce') && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                01. Employees, Managers &amp; Field Attendance
              </h3>
              <p className="text-xs text-slate-500">
                Directory strength, daily attendance, role distribution &amp; live GPS tracking
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('employees')}
                className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
              >
                Employee Directory <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
              >
                Attendance Register <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            <KpiTile label="Total Staff" value={totalEmployees} icon={Users} />
            <KpiTile label="Active Staff" value={activeEmployees} icon={CheckCircle2} tone="green" />
            <KpiTile label="Present Today" value={presentEmployees} icon={CalendarCheck} tone="green" />
            <KpiTile label="Absent Today" value={absentEmployees} icon={Clock} tone="amber" />
            <KpiTile label="Currently On Duty" value={onDutyEmployees} icon={Clock} tone="navy" />
            <KpiTile
              label="Tracking GPS"
              value={trackingCount}
              icon={MapPin}
              tone="teal"
              onClick={() => onNavigate('live-location')}
            />
            <KpiTile
              label="Pending Accounts"
              value={pendingUserApprovals}
              icon={ShieldCheck}
              tone={pendingUserApprovals > 0 ? 'amber' : 'default'}
              onClick={() => onNavigate('employees')}
            />
          </div>

          {liveEmployeePings.length > 0 && (
            <div className="bg-white border border-emerald-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#15803D]">
                <span className="w-2 h-2 rounded-full bg-[#15803D] animate-pulse" />
                <span>Live Employees Sharing GPS ({liveEmployeePings.length}):</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {liveEmployeePings.slice(0, 8).map((ping) => {
                  const info = getLivePingStatusInfo(ping, nowMs);
                  return (
                    <button
                      key={ping.userId}
                      type="button"
                      onClick={() =>
                        onCheckLiveLocation
                          ? onCheckLiveLocation(ping.userId)
                          : onNavigate('live-location')
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold bg-emerald-50 hover:bg-emerald-100 text-[#0F2744] border border-emerald-200 rounded-lg transition-colors"
                    >
                      <MapPin className="w-3 h-3 text-[#15803D]" />
                      <span>{ping.employeeName}</span>
                      <span className="text-[10px] font-mono tabular-nums text-emerald-700">
                        {info.ageLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {section === 'workforce' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Staff Breakdown by Designation / Hierarchy Role
                </h4>
                <button
                  type="button"
                  onClick={() => onNavigate('employees')}
                  className="text-xs font-medium text-[#0E94B4] hover:underline"
                >
                  Manage Roles &amp; Staff
                </button>
              </div>
              {roleCounts.length === 0 ? (
                <p className="text-xs text-slate-400">No employee records created yet.</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {roleCounts.map(([roleName, count]) => (
                    <div
                      key={roleName}
                      className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-medium text-slate-700 truncate">
                        {roleName}
                      </span>
                      <span className="text-sm font-bold font-mono tabular-nums text-[#0F2744]">
                        {count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Pillar 2: Tasks & Operational Approvals */}
      {(showAll || section === 'workforce' || section === 'finance') && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              02. Field Tasks &amp; Operational Approvals Queue
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
            >
              Manage Tasks <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiTile label="Today's Assigned Tasks" value={todaysTasks} icon={ClipboardList} />
            <KpiTile label="Active / Pending Tasks" value={pendingTasks} icon={Clock} tone="amber" />
            <KpiTile label="Completed Tasks" value={completedTasks} icon={CheckCircle2} tone="green" />
            <KpiTile label="Overdue Tasks" value={overdueTasks} icon={AlertTriangle} tone="red" />
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-900">
                Action Required: Live Approval Queues
              </h4>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {pendingLeaves +
                  tasksAwaitingApproval +
                  pendingExpenses.length +
                  pendingTourPlans +
                  pendingStockApprovals +
                  pendingOrders}{' '}
                total pending
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <ApprovalRow
                title="Leave Requests"
                sub="Employee leave queue"
                count={pendingLeaves}
                icon={CalendarCheck}
                onClick={() => onNavigate('attendance')}
              />
              <ApprovalRow
                title="Task Completions"
                sub="Awaiting review"
                count={tasksAwaitingApproval}
                icon={ClipboardList}
                onClick={() => onNavigate('tasks')}
              />
              <ApprovalRow
                title="Expense Claims"
                sub={
                  pendingExpenseAmount > 0
                    ? `${formatCurrency(pendingExpenseAmount)} awaiting approval`
                    : 'No pending claims'
                }
                count={pendingExpenses.length}
                icon={Receipt}
                onClick={() => onNavigate('expenses')}
              />
              <ApprovalRow
                title="Tour Plans"
                sub="Submitted monthly STP"
                count={pendingTourPlans}
                icon={CalendarDays}
                onClick={() => onNavigate('tour-plan')}
              />
              <ApprovalRow
                title="Stock Adjustments"
                sub="Inventory movement approvals"
                count={pendingStockApprovals}
                icon={Boxes}
                onClick={() => onNavigate('stock-movements')}
              />
              <ApprovalRow
                title="Pending Orders"
                sub="Sales & distributor queue"
                count={pendingOrders}
                icon={ShoppingCart}
                onClick={() => onNavigate('orders')}
              />
            </div>
          </div>
        </section>
      )}

      {/* Pillar 3 & 4: Inventory, Batches & Expiry + Commercial Sales & Purchases */}
      {(showAll || section === 'inventory' || section === 'commercial') && (
        <div
          className={`grid grid-cols-1 ${
            showAll ? 'lg:grid-cols-2' : ''
          } gap-6`}
        >
          {(showAll || section === 'inventory') && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  03. Inventory, Batches &amp; Expiry Tracking
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('inventory')}
                  className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
                >
                  Batch Ledger <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <KpiTile label="Catalog SKUs" value={totalProducts} icon={Package} />
                <KpiTile label="Available Units" value={totalStockUnits} icon={Boxes} tone="navy" />
                <KpiTile
                  label="Stock Cost Value"
                  value={formatCurrency(stockCostValuation)}
                  icon={IndianRupee}
                  tone="teal"
                />
                <KpiTile
                  label="MRP / Selling Value"
                  value={formatCurrency(stockSellingValuation)}
                  icon={TrendingUp}
                  tone="green"
                />
                <KpiTile
                  label="Low-Stock SKUs"
                  value={lowStockList.length}
                  icon={AlertTriangle}
                  tone={lowStockList.length > 0 ? 'amber' : 'default'}
                  onClick={() => onNavigate('inventory')}
                />
                <KpiTile
                  label={`Expiring <= ${expiryThresholdDays}d`}
                  value={expiringList.length}
                  icon={AlertTriangle}
                  tone={expiringList.length > 0 ? 'red' : 'default'}
                  onClick={() => onNavigate('inventory')}
                />
              </div>

              {section === 'inventory' && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Urgent Expiry Watchlist ({expiringList.length} Batches)
                    </h4>
                    <button
                      type="button"
                      onClick={() => onNavigate('products')}
                      className="text-xs font-medium text-[#0E94B4] hover:underline"
                    >
                      Open Products &amp; AI Reorder Advisor
                    </button>
                  </div>
                  {expiringList.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3">
                      No product batches expiring within the next {expiryThresholdDays} days.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500">
                            <th className="py-2 pr-3 font-medium">Product</th>
                            <th className="py-2 pr-3 font-medium">Batch</th>
                            <th className="py-2 pr-3 font-medium">Expiry</th>
                            <th className="py-2 pr-3 font-medium text-right">Stock</th>
                            <th className="py-2 font-medium text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {expiringList.slice(0, 8).map(({ product, daysLeft }) => (
                            <tr key={product.id}>
                              <td className="py-2 pr-3 font-medium text-slate-900">
                                {product.name}
                              </td>
                              <td className="py-2 pr-3 font-mono text-slate-600">
                                {product.batchNumber}
                              </td>
                              <td className="py-2 pr-3 font-mono tabular-nums text-slate-600">
                                {product.expiryDate}
                              </td>
                              <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-900">
                                {product.availableStock} {product.unit}
                              </td>
                              <td
                                className={`py-2 font-mono tabular-nums text-right font-semibold ${
                                  daysLeft <= 0
                                    ? 'text-red-700'
                                    : daysLeft <= 30
                                    ? 'text-amber-700'
                                    : 'text-slate-700'
                                }`}
                              >
                                {daysLeft <= 0 ? 'Expired' : `${daysLeft}d left`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {(showAll || section === 'commercial') && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  04. Sales, Purchases &amp; Distributors
                </h3>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onNavigate('orders')}
                    className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
                  >
                    Orders <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('distributors')}
                    className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
                  >
                    Distributors <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <KpiTile
                  label="Today's Billed Sales"
                  value={formatCurrency(todaySales)}
                  icon={IndianRupee}
                  tone="green"
                />
                <KpiTile
                  label="Monthly Revenue"
                  value={formatCurrency(monthlySales)}
                  icon={IndianRupee}
                  tone="navy"
                />
                <KpiTile
                  label="Pending Receivables"
                  value={formatCurrency(pendingPaymentsAmount)}
                  icon={CreditCard}
                  tone="red"
                  onClick={() => onNavigate('payments')}
                />
                <KpiTile
                  label="Customer Sales Orders"
                  value={customerSalesOrders.length}
                  icon={ShoppingCart}
                  onClick={() => onNavigate('sales')}
                />
                <KpiTile
                  label="Distributor Purchases"
                  value={distributorPurchaseOrders.length}
                  icon={Truck}
                  tone="teal"
                  onClick={() => onNavigate('orders')}
                />
                <KpiTile
                  label="Approved Stock-In Units"
                  value={stockInTotalUnits}
                  icon={Boxes}
                  onClick={() => onNavigate('stock-movements')}
                />
              </div>

              {/* Honest Identification of Missing Standalone Vendor/Supplier Backend */}
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
                <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">
                    Supplier &amp; Vendor Purchase Order Notice:
                  </span>{' '}
                  Warehouse receipts (<span className="font-mono">Stock In</span> movements:{' '}
                  <span className="font-mono tabular-nums font-semibold">
                    {stockInMovements.length}
                  </span>
                  ) and distributor purchase orders ({distributorPurchaseOrders.length}) are tracked live above. Standalone external{' '}
                  <strong>Vendor/Supplier Master</strong> and <strong>Vendor PO</strong> workflows require adding dedicated{' '}
                  <code className="font-mono text-[11px] bg-amber-100 px-1 rounded">
                    suppliers
                  </code>{' '}
                  /{' '}
                  <code className="font-mono text-[11px] bg-amber-100 px-1 rounded">
                    purchaseOrders
                  </code>{' '}
                  collections and security rules to the Firebase schema.
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Pillar 5: Financial Reports & Business Analytics */}
      {(showAll || section === 'finance') && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              05. Financial Reports &amp; Business Analytics
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
            >
              Full Export &amp; Printable Reports <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiTile
              label="Total Billed (Active)"
              value={formatCurrency(totalBilled)}
              icon={IndianRupee}
              tone="navy"
            />
            <KpiTile
              label="Total Collected"
              value={formatCurrency(totalCollected)}
              icon={CreditCard}
              tone="green"
              onClick={() => onNavigate('payments')}
            />
            <KpiTile
              label="Approved / Paid Expenses"
              value={formatCurrency(approvedExpenseTotal)}
              icon={Receipt}
              tone="amber"
              onClick={() => onNavigate('expenses')}
            />
            <KpiTile
              label="Active Distributors"
              value={distributors.filter((d) => d.status === 'Active').length}
              icon={BarChart3}
              tone="teal"
              onClick={() => onNavigate('distributors')}
            />
          </div>

          <PerformanceTrendsCard data={performance7dData} />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <RevenueBarChart
                title="Monthly Sales vs. Collections (6-Month Trend)"
                data={chartData}
              />
            </div>
            <BreakdownProgressCard
              title="Task Execution Breakdown"
              items={[
                { label: 'Completed / Approved', count: completedTasks, colorClass: 'bg-[#16A34A]' },
                { label: 'Active / Pending', count: pendingTasks, colorClass: 'bg-[#0F2744]' },
                { label: 'Overdue', count: overdueTasks, colorClass: 'bg-red-600' },
              ]}
            />
          </div>
        </section>
      )}

      {/* Pillar 6: Company Profile & Settings Summary */}
      {(showAll || section === 'company') && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-4 h-4 text-[#0EA5B7]" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  06. Company Profile &amp; Operational Policies
                </h3>
                <p className="text-xs text-slate-500">
                  Live corporate parameters stored in Firestore settings/company
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors"
            >
              Configure Settings
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <PolicyTile
              label="Legal Entity"
              value={settings?.companyName || 'Glacetor Remedies Pvt. Ltd.'}
            />
            <PolicyTile
              label="Super Admin Email"
              value={settings?.ownerEmail || 'Configured via Bootstrap'}
            />
            <PolicyTile
              label="HQ Geofence"
              value={
                settings
                  ? `${settings.officeRadiusM} m (${settings.officeLat.toFixed(3)}, ${settings.officeLng.toFixed(3)})`
                  : 'Default HQ'
              }
              mono
            />
            <PolicyTile
              label="Shift Window"
              value={`${settings?.workStartTime || '09:30'} – ${settings?.workEndTime || '18:30'}`}
              mono
            />
            <PolicyTile
              label="Expiry Alert Window"
              value={`${expiryThresholdDays} days`}
              mono
            />
            <PolicyTile
              label="Low-Stock Threshold"
              value={`${settings?.lowStockDefault ?? 100} units`}
              mono
            />
          </div>
        </section>
      )}

      {/* Pillar 7: Roles, Permissions & Audit Logs */}
      {(showAll || section === 'governance') && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0EA5B7]" />
                <h3 className="text-sm font-semibold text-slate-900">
                  07. Roles &amp; Firestore Permission Matrix
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('employees')}
                className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
              >
                Manage Access <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {[
                {
                  role: 'Super Admin',
                  scope: 'Full executive ERP control, company settings, employee roles & financial approvals',
                  count: users.filter((u) => u.role === 'Super Admin').length,
                },
                {
                  role: 'Admin / ZSM / RSM / ASM',
                  scope: 'Workforce supervision, live GPS map, field tasks, sales, orders & expense review',
                  count: users.filter((u) =>
                    [
                      'Admin',
                      'Zonal Sales Manager (ZSM)',
                      'Regional Sales Manager (RSM)',
                      'Area Sales Manager (ASM)',
                      'Zonal Sales Manager',
                      'Area Sales Manager',
                      'RSM (Zonal Sales Manager)',
                      'Manager',
                    ].includes(u.role)
                  ).length,
                },
                {
                  role: 'Stock Manager',
                  scope: 'Warehouse catalog, batch expiry tracking, GRN stock-in & order dispatch',
                  count: users.filter((u) => u.role === 'Stock Manager').length,
                },
                {
                  role: 'Marketing Executive (ME)',
                  scope: 'Personal attendance, live GPS visits, doctor calls, tour plans, orders & expense claims',
                  count: users.filter(
                    (u) =>
                      u.role === 'Marketing Executive (ME)' ||
                      u.role === 'Field Sales Employee'
                  ).length,
                },
                {
                  role: 'Distributor',
                  scope: 'Allocated stock balances, distributor purchase orders & invoice payment history',
                  count: users.filter((u) => u.role === 'Distributor').length,
                },
              ].map((item) => (
                <div
                  key={item.role}
                  className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start justify-between gap-3"
                >
                  <div>
                    <div className="font-semibold text-[#0F2744]">{item.role}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5">{item.scope}</div>
                  </div>
                  <span className="font-mono tabular-nums text-xs font-bold text-slate-900 shrink-0">
                    {item.count} acct
                  </span>
                </div>
              ))}
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Role boundaries are enforced server-side by <code className="font-mono">firestore.rules</code>. Granular per-user custom permission flags or username/password account provisioning require backend Firebase Admin Cloud Functions.
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#0EA5B7]" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Recent Audit &amp; Activity Stream
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('activity')}
                className="text-xs font-medium text-[#0F2744] hover:underline inline-flex items-center gap-1"
              >
                Full Audit Log <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {activities.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                No operational audit events recorded yet.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {activities.slice(0, 7).map((act) => (
                  <li
                    key={act.id}
                    className="py-2.5 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">
                        {act.action} ·{' '}
                        <span className="font-medium text-[#0E94B4]">
                          {act.employeeName}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                        {act.details}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
                      {formatTimestamp(act.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

const KpiTile: React.FC<{
  label: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'default' | 'navy' | 'teal' | 'green' | 'amber' | 'red';
  onClick?: () => void;
}> = ({ label, value, icon: Icon, tone = 'default', onClick }) => {
  const toneClasses: Record<string, string> = {
    default: 'text-slate-900',
    navy: 'text-[#0F2744]',
    teal: 'text-[#0E94B4]',
    green: 'text-[#15803D]',
    amber: 'text-amber-700',
    red: 'text-red-700',
  };

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="bg-white border border-slate-200 hover:border-[#0EA5B7] rounded-xl p-4 flex flex-col justify-between text-left transition-colors"
      >
        <div className="flex items-center justify-between gap-2 mb-2 w-full">
          <span className="text-xs font-medium text-slate-500 leading-tight">{label}</span>
          <Icon className="w-4 h-4 text-slate-400 shrink-0" />
        </div>
        <div className={`text-lg md:text-xl font-bold font-mono tabular-nums ${toneClasses[tone]}`}>
          {value}
        </div>
      </button>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-medium text-slate-500 leading-tight">{label}</span>
        <Icon className="w-4 h-4 text-slate-400 shrink-0" />
      </div>
      <div className={`text-lg md:text-xl font-bold font-mono tabular-nums ${toneClasses[tone]}`}>
        {value}
      </div>
    </div>
  );
};

const ApprovalRow: React.FC<{
  title: string;
  sub: string;
  count: number;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}> = ({ title, sub, count, icon: Icon, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex items-center justify-between p-3.5 rounded-lg border border-slate-200 hover:border-[#0EA5B7] hover:bg-slate-50 transition-colors text-left"
  >
    <div className="flex items-start gap-2.5 min-w-0">
      <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-[#0F2744] shrink-0 mt-0.5">
        <Icon className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <div className="text-xs font-semibold text-slate-900 truncate">{title}</div>
        <div className="text-[11px] text-slate-500 truncate">{sub}</div>
      </div>
    </div>
    <div className="flex items-center gap-2 shrink-0 ml-2">
      <span
        className={`text-lg font-bold font-mono tabular-nums ${
          count > 0 ? 'text-[#0EA5B7]' : 'text-slate-400'
        }`}
      >
        {count}
      </span>
      <ArrowRight className="w-4 h-4 text-slate-400" />
    </div>
  </button>
);

const PolicyTile: React.FC<{
  label: string;
  value: string;
  mono?: boolean;
}> = ({ label, value, mono = false }) => (
  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
    <div className="text-[11px] text-slate-500">{label}</div>
    <div
      className={`text-xs font-semibold text-slate-900 mt-1 truncate ${
        mono ? 'font-mono tabular-nums' : ''
      }`}
      title={value}
    >
      {value}
    </div>
  </div>
);
