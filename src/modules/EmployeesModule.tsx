import React, { useEffect, useMemo, useState } from 'react';
import { hasConfiguredAuthApiBaseUrl } from '../lib/apiClient';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  Check,
  Copy,
  Edit2,
  History,
  KeyRound,
  Lock,
  MapPin,
  Plus,
  Search,
  Shield,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { emailToKey, formatTimestamp, todayIsoDate } from '../lib/utils';
import { logActivity } from '../lib/erpActions';
import {
  adminCreateEmployee,
  adminGetEmployeeCreationLogs,
  adminResetEmployeePassword,
  adminSetEmployeeStatus,
  adminUpdateEmployeeProfile,
} from '../lib/employeeAuthApi';
import {
  ASSIGNABLE_ROLES,
  AssignableRole,
  EMPLOYEE_POST_OPTIONS,
  FIELD_EMPLOYEE_POST_OPTIONS,
  getDefaultDepartmentForRole,
  getDefaultPostForRole,
  getRoleDisplayLabel,
  normalizePostForEdit,
  normalizeRoleForEdit,
} from '../lib/roles';
import { Employee, EmployeeCreationLog, UserAccount } from '../types/erp';

interface EmployeesModuleProps {
  currentUser: UserAccount;
  employees: Employee[];
  users: UserAccount[];
  onCheckLiveLocation?: (employeeUid: string) => void;
}

export const EmployeesModule: React.FC<EmployeesModuleProps> = ({
  currentUser,
  employees,
  users,
  onCheckLiveLocation,
}) => {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [postFilter, setPostFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [viewMode, setViewMode] = useState<'directory' | 'history'>('directory');
  const [creationLogs, setCreationLogs] = useState<EmployeeCreationLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [historyError, setHistoryError] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [pendingPosts, setPendingPosts] = useState<Record<string, string>>({});

  // One-time credential reveal & password reset modals
  const [issuedCredentials, setIssuedCredentials] = useState<{
    title: string;
    fullName: string;
    employeeCode: string;
    username: string;
    temporaryPassword: string;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);
  const [resetTargetEmp, setResetTargetEmp] = useState<Employee | null>(null);
  const [resetCustomPassword, setResetCustomPassword] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);

  // Form fields
  const [employeeCode, setEmployeeCode] = useState('');
  const [username, setUsername] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<AssignableRole>('Marketing Executive (ME)');
  const [department, setDepartment] = useState('Marketing');
  const [designation, setDesignation] = useState('Marketing Executive (ME)');
  const [useCustomPost, setUseCustomPost] = useState(false);
  const [territory, setTerritory] = useState('');
  const [assignedWarehouse, setAssignedWarehouse] = useState('Central Warehouse');
  const [geofenceLat, setGeofenceLat] = useState('19.0760');
  const [geofenceLng, setGeofenceLng] = useState('72.8777');
  const [geofenceRadiusM, setGeofenceRadiusM] = useState('2500');
  const [status, setStatus] = useState<Employee['status']>('Active');

  const isSuperAdmin = currentUser.role === 'Super Admin';
  const canManageAdminRoles = isSuperAdmin;

  const previewInitials = useMemo(() => {
    const words = fullName
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/[^a-zA-Z]/g, ''))
      .filter(Boolean);
    if (words.length === 0) return 'XX';
    if (words.length === 1) {
      const s = words[0].toUpperCase();
      return s.length >= 2 ? s.slice(0, 2) : `${s[0]}${s[0]}`;
    }
    return `${words[0][0].toUpperCase()}${words[words.length - 1][0].toUpperCase()}`;
  }, [fullName]);

  const loadCreationHistory = async () => {
    if (!isSuperAdmin) return;
    setLoadingLogs(true);
    setHistoryError('');
    try {
      const snap = await getDocs(
        query(
          collection(db, 'employeeCreationLogs'),
          orderBy('sequenceNumber', 'desc'),
          limit(50)
        )
      );
      setCreationLogs(
        snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<EmployeeCreationLog, 'id'>) }))
      );
    } catch (firestoreErr: any) {
      if (hasConfiguredAuthApiBaseUrl()) {
        try {
          const fbUser = auth.currentUser;
          if (fbUser) {
            const token = await fbUser.getIdToken();
            const res = await adminGetEmployeeCreationLogs(token);
            setCreationLogs(res.logs || []);
            return;
          }
        } catch (backendErr: any) {
          setHistoryError(
            backendErr?.message ||
              'Could not load employee creation history from the Cloud Run Auth Backend.'
          );
          return;
        }
      }
      const msg = String(firestoreErr?.message || '');
      if (msg.toLowerCase().includes('permission')) {
        setHistoryError(
          'Creation history is not readable yet because updated Firestore rules or the Cloud Run Auth Backend have not been deployed.'
        );
      } else {
        setHistoryError(msg || 'Could not load employee ID creation history.');
      }
    } finally {
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    if (viewMode === 'history' && isSuperAdmin) {
      void loadCreationHistory();
    }
  }, [viewMode, isSuperAdmin]);

  const openCreate = () => {
    setEditingEmp(null);
    setEmployeeCode('AUTO (GR-XX-NNN)');
    setUsername('');
    setTemporaryPassword('');
    setFullName('');
    setEmail('');
    setPhone('');
    setRole('Marketing Executive (ME)');
    setDepartment('Marketing');
    setDesignation('Marketing Executive (ME)');
    setUseCustomPost(false);
    setTerritory('');
    setAssignedWarehouse('Central Warehouse');
    setGeofenceLat('19.0760');
    setGeofenceLng('72.8777');
    setGeofenceRadiusM('2500');
    setStatus('Active');
    setError('');
    setShowModal(true);
  };

  const openEdit = (emp: Employee) => {
    const normalizedRole = normalizeRoleForEdit(emp.role);
    const existingPost = normalizePostForEdit(
      emp.designation || getDefaultPostForRole(normalizedRole)
    );
    const isPreset = EMPLOYEE_POST_OPTIONS.includes(existingPost);

    setEditingEmp(emp);
    setEmployeeCode(emp.employeeCode);
    setUsername(emp.username || '');
    setTemporaryPassword('');
    setFullName(emp.fullName);
    setEmail(emp.email);
    setPhone(emp.phone || '');
    setRole(normalizedRole);
    setDepartment(emp.department);
    setDesignation(existingPost);
    setUseCustomPost(Boolean(existingPost && !isPreset));
    setTerritory(emp.territory || '');
    setAssignedWarehouse(emp.assignedWarehouse || 'Central Warehouse');
    setGeofenceLat(String(emp.geofenceLat ?? 19.076));
    setGeofenceLng(String(emp.geofenceLng ?? 72.8777));
    setGeofenceRadiusM(String(emp.geofenceRadiusM ?? 2500));
    setStatus(emp.status);
    setError('');
    setShowModal(true);
  };

  const handleRoleChange = (nextRole: AssignableRole) => {
    setRole(nextRole);
    if (!editingEmp) {
      setDesignation(getDefaultPostForRole(nextRole));
      setUseCustomPost(false);
      setDepartment(
        nextRole === 'Marketing Executive (ME)'
          ? 'Marketing'
          : getDefaultDepartmentForRole(nextRole)
      );
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!isSuperAdmin) {
      setError('Only Super Admin can create or modify employee accounts.');
      return;
    }

    const fbUser = auth.currentUser;
    if (!fbUser) {
      setError('Super Admin authentication session expired. Please sign in again.');
      return;
    }

    const cleanDesignation = (designation.trim() || getDefaultPostForRole(role)).slice(0, 80);

    if (!editingEmp) {
      if (!fullName.trim() || !username.trim()) {
        setError('Full name and company username (e.g. MANISH@GR001) are required.');
        return;
      }
      setSaving(true);
      try {
        const idToken = await fbUser.getIdToken();
        const created = await adminCreateEmployee(idToken, {
          fullName: fullName.trim(),
          username: username.trim().toUpperCase(),
          role,
          department: department.trim() || 'Marketing',
          designation: cleanDesignation,
          territory: territory.trim(),
          phone: phone.trim(),
          assignedWarehouse: assignedWarehouse.trim(),
          geofenceLat: Number(geofenceLat) || 19.076,
          geofenceLng: Number(geofenceLng) || 72.8777,
          geofenceRadiusM: Math.max(50, Number(geofenceRadiusM) || 2500),
          status,
          ...(temporaryPassword.trim() ? { temporaryPassword: temporaryPassword.trim() } : {}),
        });

        await logActivity({
          userId: currentUser.uid,
          employeeName: currentUser.displayName,
          action: 'Employee Created',
          entityType: 'employee',
          entityId: created.employeeId,
          details: `${created.fullName} (${created.employeeCode} · ${created.username} · ${created.role})`,
        });

        setShowModal(false);
        setCopiedCreds(false);
        setIssuedCredentials({
          title: 'Employee Account Provisioned',
          fullName: created.fullName,
          employeeCode: created.employeeCode,
          username: created.username,
          temporaryPassword: created.temporaryPassword,
        });
        setSuccess(
          `Created ${created.fullName} with permanent ID ${created.employeeCode} and username ${created.username}.`
        );
        if (viewMode === 'history') {
          void loadCreationHistory();
        }
      } catch (err: any) {
        setError(err?.message || 'Could not create employee account.');
      } finally {
        setSaving(false);
      }
      return;
    }

    // Editing existing employee (permanent employeeCode & username remain locked)
    setSaving(true);
    const empId = editingEmp.id;
    try {
      if (editingEmp.authMethod === 'internal_username') {
        const idToken = await fbUser.getIdToken();
        await adminUpdateEmployeeProfile(idToken, empId, {
          fullName: fullName.trim(),
          phone: phone.trim(),
          role,
          department: department.trim(),
          designation: cleanDesignation,
          territory: territory.trim(),
          assignedWarehouse: assignedWarehouse.trim(),
          geofenceLat: Number(geofenceLat) || 19.076,
          geofenceLng: Number(geofenceLng) || 72.8777,
          geofenceRadiusM: Math.max(50, Number(geofenceRadiusM) || 2500),
          status,
        });
      } else {
        const cleanEmail = email.trim().toLowerCase();
        const inviteKey = emailToKey(cleanEmail);
        const batch = writeBatch(db);
        batch.update(doc(db, 'employees', empId), {
          employeeCode: editingEmp.employeeCode,
          fullName: fullName.trim(),
          email: cleanEmail,
          phone: phone.trim(),
          role,
          department: department.trim(),
          designation: cleanDesignation,
          territory: territory.trim(),
          assignedWarehouse: assignedWarehouse.trim(),
          geofenceLat: Number(geofenceLat) || 19.076,
          geofenceLng: Number(geofenceLng) || 72.8777,
          geofenceRadiusM: Math.max(50, Number(geofenceRadiusM) || 2500),
          status,
          updatedAt: serverTimestamp(),
        });

        batch.set(doc(db, 'invites', inviteKey), {
          email: cleanEmail,
          role,
          employeeId: empId,
          fullName: fullName.trim(),
          department: department.trim(),
          designation: cleanDesignation,
          territory: territory.trim(),
          phone: phone.trim(),
          createdAt: serverTimestamp(),
        });

        const linkedUser = users.find(
          (u) => u.uid === editingEmp.uid || u.email.toLowerCase() === cleanEmail
        );
        if (linkedUser) {
          batch.update(doc(db, 'users', linkedUser.uid), {
            role,
            displayName: fullName.trim(),
            department: department.trim(),
            designation: cleanDesignation,
            territory: territory.trim(),
            phone: phone.trim(),
            isActive: status === 'Active',
            employeeId: empId,
            updatedAt: serverTimestamp(),
          });
          if (role === 'Super Admin' || role === 'Admin') {
            batch.set(doc(db, 'admins', linkedUser.uid), {
              uid: linkedUser.uid,
              email: cleanEmail,
              role,
              grantedAt: serverTimestamp(),
              grantedBy: currentUser.uid,
            });
          }
        }
        await batch.commit();
      }

      await logActivity({
        userId: currentUser.uid,
        employeeName: currentUser.displayName,
        action: 'Employee Updated',
        entityType: 'employee',
        entityId: empId,
        details: `${fullName.trim()} (${editingEmp.employeeCode} · ${role} · ${department.trim()})`,
      });

      setSuccess(
        `Updated ${fullName.trim()} (${editingEmp.employeeCode}) successfully. Permanent ID preserved.`
      );
      setShowModal(false);
    } catch (err: any) {
      if (editingEmp.authMethod === 'internal_username') {
        setError(err?.message || 'Unable to update employee record.');
      } else {
        handleFirestoreError(err, OperationType.WRITE, `employees/${empId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (emp: Employee) => {
    if (!isSuperAdmin) return;
    const nextStatus = emp.status === 'Active' ? 'Inactive' : 'Active';
    setError('');
    setSuccess('');

    if (emp.authMethod === 'internal_username') {
      try {
        const fbUser = auth.currentUser;
        if (!fbUser) throw new Error('Super Admin session expired.');
        const idToken = await fbUser.getIdToken();
        await adminSetEmployeeStatus(idToken, emp.id, nextStatus);
        await logActivity({
          userId: currentUser.uid,
          employeeName: currentUser.displayName,
          action: nextStatus === 'Active' ? 'Employee Activated' : 'Employee Deactivated',
          entityType: 'employee',
          entityId: emp.id,
          details: `${emp.fullName} (${emp.employeeCode}) marked ${nextStatus}`,
        });
        setSuccess(
          `${emp.fullName} (${emp.employeeCode}) marked as ${nextStatus}. Permanent ID remains reserved.`
        );
      } catch (err: any) {
        setError(err?.message || 'Could not update account status.');
      }
      return;
    }

    try {
      await updateDoc(doc(db, 'employees', emp.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      const linked = users.find(
        (u) => u.uid === emp.uid || u.email.toLowerCase() === emp.email.toLowerCase()
      );
      if (linked) {
        await updateDoc(doc(db, 'users', linked.uid), {
          isActive: nextStatus === 'Active',
          updatedAt: serverTimestamp(),
        });
      }
      setSuccess(`${emp.fullName} marked as ${nextStatus}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `employees/${emp.id}`);
    }
  };

  const handleConfirmPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetEmp || !isSuperAdmin) return;
    const fbUser = auth.currentUser;
    if (!fbUser) return;
    setResettingPassword(true);
    setError('');
    try {
      const idToken = await fbUser.getIdToken();
      const res = await adminResetEmployeePassword(
        idToken,
        resetTargetEmp.id,
        resetCustomPassword.trim() || undefined
      );
      await logActivity({
        userId: currentUser.uid,
        employeeName: currentUser.displayName,
        action: 'Employee Password Reset',
        entityType: 'employee',
        entityId: resetTargetEmp.id,
        details: `Super Admin reset temporary password for ${resetTargetEmp.fullName} (${res.employeeCode})`,
      });
      setResetTargetEmp(null);
      setResetCustomPassword('');
      setCopiedCreds(false);
      setIssuedCredentials({
        title: 'Temporary Password Reset',
        fullName: resetTargetEmp.fullName,
        employeeCode: res.employeeCode,
        username: res.username,
        temporaryPassword: res.temporaryPassword,
      });
      setSuccess(
        `Password reset for ${resetTargetEmp.fullName} (${res.employeeCode}). Employee must change it on next login.`
      );
    } catch (err: any) {
      setError(err?.message || 'Unable to reset employee password.');
    } finally {
      setResettingPassword(false);
    }
  };

  const assignPendingUser = async (
    pendingUser: UserAccount,
    assignedRole: AssignableRole,
    chosenPost?: string
  ) => {
    const empId = `emp_${pendingUser.uid}`;
    const inviteKey = emailToKey(pendingUser.email);
    const finalPost = (chosenPost || getDefaultPostForRole(assignedRole)).trim().slice(0, 80);
    const finalDept = getDefaultDepartmentForRole(assignedRole);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', pendingUser.uid), {
        role: assignedRole,
        department: finalDept,
        designation: finalPost,
        isActive: true,
        employeeId: empId,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'employees', empId), {
        id: empId,
        uid: pendingUser.uid,
        employeeCode: `GLC-${Math.floor(200 + Math.random() * 799)}`,
        fullName: pendingUser.displayName,
        email: pendingUser.email.toLowerCase(),
        role: assignedRole,
        department: finalDept,
        designation: finalPost,
        status: 'Active',
        joiningDate: todayIsoDate(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'invites', inviteKey), {
        email: pendingUser.email.toLowerCase(),
        role: assignedRole,
        employeeId: empId,
        fullName: pendingUser.displayName,
        department: finalDept,
        designation: finalPost,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      setSuccess(
        `Assigned ${pendingUser.displayName} as ${assignedRole} (${finalPost}).`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${pendingUser.uid}`);
    }
  };

  const pendingUsers = users.filter((u) => u.role === 'Pending');

  const availablePosts = useMemo(() => {
    const set = new Set<string>(EMPLOYEE_POST_OPTIONS);
    employees.forEach((e) => {
      if (e.designation?.trim()) set.add(normalizePostForEdit(e.designation));
    });
    return Array.from(set);
  }, [employees]);

  const filtered = useMemo(() => {
    return employees.filter((e) => {
      if (roleFilter !== 'ALL') {
        if (roleFilter === 'Marketing Executive (ME)') {
          if (
            e.role !== 'Marketing Executive (ME)' &&
            e.role !== 'Field Sales Employee'
          ) {
            return false;
          }
        } else if (roleFilter === 'Area Sales Manager (ASM)') {
          if (
            e.role !== 'Area Sales Manager (ASM)' &&
            e.role !== 'Area Sales Manager' &&
            e.role !== 'Manager'
          ) {
            return false;
          }
        } else if (roleFilter === 'Regional Sales Manager (RSM)') {
          if (
            e.role !== 'Regional Sales Manager (RSM)' &&
            e.role !== 'RSM (Zonal Sales Manager)'
          ) {
            return false;
          }
        } else if (roleFilter === 'Zonal Sales Manager (ZSM)') {
          if (
            e.role !== 'Zonal Sales Manager (ZSM)' &&
            e.role !== 'Zonal Sales Manager'
          ) {
            return false;
          }
        } else if (e.role !== roleFilter) {
          return false;
        }
      }
      if (
        postFilter !== 'ALL' &&
        normalizePostForEdit(e.designation || '').toLowerCase() !==
          postFilter.toLowerCase()
      ) {
        return false;
      }
      if (statusFilter !== 'ALL' && e.status !== statusFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          e.fullName.toLowerCase().includes(q) ||
          (e.username || '').toLowerCase().includes(q) ||
          e.email.toLowerCase().includes(q) ||
          e.employeeCode.toLowerCase().includes(q) ||
          getRoleDisplayLabel(e.role).toLowerCase().includes(q) ||
          normalizePostForEdit(e.designation || '').toLowerCase().includes(q) ||
          (e.territory || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [employees, roleFilter, postFilter, statusFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = filtered.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Employee &amp; Role Management
          </h2>
          <p className="text-xs text-slate-500">
            Provision internal username accounts with permanent GR-XX-NNN IDs, manage RBAC permissions, and monitor status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          {isSuperAdmin && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('directory')}
                className={`px-3 py-2 rounded-md font-semibold transition-colors ${
                  viewMode === 'directory'
                    ? 'bg-[#0F2744] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Directory
              </button>
              <button
                type="button"
                onClick={() => setViewMode('history')}
                className={`px-3 py-2 rounded-md font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  viewMode === 'history'
                    ? 'bg-[#0F2744] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                ID History
              </button>
            </div>
          )}

          {canManageAdminRoles && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg transition-colors min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              Add Employee
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
          {error}
        </div>
      )}

      {success && (
        <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
          {success}
        </div>
      )}

      {/* Pending Self-Registered Users awaiting Role Assignment */}
      {canManageAdminRoles && pendingUsers.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 mb-2">
            <Shield className="w-4 h-4" />
            Pending Access Requests ({pendingUsers.length})
          </div>
          <div className="space-y-2">
            {pendingUsers.map((pu) => {
              const selectedPost =
                pendingPosts[pu.uid] || 'Marketing Executive (ME)';
              return (
                <div
                  key={pu.uid}
                  className="bg-white border border-amber-200 rounded-lg p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs"
                >
                  <div>
                    <span className="font-semibold text-slate-900">{pu.displayName}</span>
                    <span className="text-slate-500 ml-2">{pu.email}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={selectedPost}
                      onChange={(e) =>
                        setPendingPosts((prev) => ({
                          ...prev,
                          [pu.uid]: e.target.value,
                        }))
                      }
                      aria-label="Employee Post"
                      className="px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-slate-50 text-slate-800"
                    >
                      {FIELD_EMPLOYEE_POST_OPTIONS.map((p) => (
                        <option key={p} value={p}>
                          Post: {p}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        assignPendingUser(pu, 'Marketing Executive (ME)', selectedPost)
                      }
                      className="px-2.5 py-1.5 bg-[#15803D] text-white rounded-md hover:bg-[#166534] font-medium"
                    >
                      Approve as ME
                    </button>
                    {(
                      [
                        'Area Sales Manager (ASM)',
                        'Regional Sales Manager (RSM)',
                        'Zonal Sales Manager (ZSM)',
                        'Stock Manager',
                        'Distributor',
                      ] as const
                    ).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => assignPendingUser(pu, r)}
                        className="px-2.5 py-1.5 bg-[#0F2744] text-white rounded-md hover:bg-[#16355C] font-medium"
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {viewMode === 'history' && isSuperAdmin ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Permanent Employee ID Assignment Audit Log
              </h3>
              <p className="text-[11px] text-slate-500">
                Immutable sequence history (GR-XX-NNN). Deleted or inactive IDs are never reused.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadCreationHistory()}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              {loadingLogs ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
          {historyError ? (
            <div className="p-6 text-xs text-amber-800 bg-amber-50 border-b border-amber-200">
              {historyError}
            </div>
          ) : creationLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              {loadingLogs
                ? 'Loading employee ID assignment history...'
                : 'No backend GR-XX-NNN creation logs recorded yet.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Seq #</th>
                    <th className="px-4 py-3 font-semibold">Employee ID</th>
                    <th className="px-4 py-3 font-semibold">Username</th>
                    <th className="px-4 py-3 font-semibold">Employee Name</th>
                    <th className="px-4 py-3 font-semibold">Role &amp; Department</th>
                    <th className="px-4 py-3 font-semibold">Provisioned By</th>
                    <th className="px-4 py-3 font-semibold">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {creationLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-slate-600">
                        #{String(log.sequenceNumber).padStart(3, '0')}
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-[#0F2744]">
                        {log.employeeCode}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-800">{log.username}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{log.fullName}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {log.role} · {log.department}
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {log.createdByEmail || log.createdByUid}
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {formatTimestamp(log.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Search & Filters */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by name, code, username, email, post, or territory..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F2744]"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="ALL">All Roles</option>
              {ASSIGNABLE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <select
              value={postFilter}
              onChange={(e) => {
                setPostFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="ALL">All Posts / Designations</option>
              {availablePosts.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              <option value="ALL">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
              <option value="On Leave">On Leave</option>
            </select>
          </div>

          {/* Directory Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {paginated.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                No employees match the selected filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Permanent ID</th>
                      <th className="px-4 py-3 font-semibold">Employee &amp; Username</th>
                      <th className="px-4 py-3 font-semibold">Role &amp; Post</th>
                      <th className="px-4 py-3 font-semibold">Territory / Geofence</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      {(canManageAdminRoles || onCheckLiveLocation) && (
                        <th className="px-4 py-3 font-semibold text-right">Actions</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginated.map((emp) => (
                      <tr key={emp.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono font-semibold text-[#0F2744]">
                          {emp.employeeCode}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {emp.fullName}
                            {emp.isDemo && (
                              <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                                (Demo)
                              </span>
                            )}
                            {emp.mustChangePassword && (
                              <span className="ml-1.5 text-[10px] font-medium text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                First Login Pending
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 font-mono">
                            {emp.username ? emp.username : emp.email}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-800">
                            {getRoleDisplayLabel(emp.role)}
                          </div>
                          <div className="text-slate-600">
                            {emp.designation
                              ? `${normalizePostForEdit(emp.designation)} · `
                              : ''}
                            <span className="text-slate-500">{emp.department}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-800">{emp.territory || 'General'}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            Radius: {emp.geofenceRadiusM || 2500}m
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`font-semibold ${
                              emp.status === 'Active'
                                ? 'text-[#15803D]'
                                : emp.status === 'Inactive'
                                ? 'text-red-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {emp.status}
                          </span>
                        </td>
                        {(canManageAdminRoles || onCheckLiveLocation) && (
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            {onCheckLiveLocation && (
                              <button
                                type="button"
                                onClick={() => onCheckLiveLocation(emp.uid || emp.id)}
                                className="px-2 py-1 text-[11px] font-semibold text-[#15803D] bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md inline-flex items-center gap-1 mr-1"
                                title="Check Live GPS Location"
                              >
                                <MapPin className="w-3 h-3" />
                                Live
                              </button>
                            )}
                            {canManageAdminRoles && (
                              <>
                                {emp.authMethod === 'internal_username' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResetTargetEmp(emp);
                                      setResetCustomPassword('');
                                    }}
                                    className="p-2 text-slate-600 hover:text-amber-700 rounded-lg inline-flex items-center"
                                    title="Reset temporary password"
                                  >
                                    <KeyRound className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openEdit(emp)}
                                  className="p-2 text-slate-600 hover:text-[#0F2744] rounded-lg inline-flex items-center"
                                  title="Edit employee (permanent ID preserved)"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void toggleStatus(emp)}
                                  className="p-2 text-slate-600 hover:text-red-700 rounded-lg inline-flex items-center ml-1"
                                  title={emp.status === 'Active' ? 'Deactivate' : 'Activate'}
                                >
                                  {emp.status === 'Active' ? (
                                    <UserX className="w-3.5 h-3.5" />
                                  ) : (
                                    <UserCheck className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Page {page} of {totalPages} ({filtered.length} records)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                    className="px-3 py-1 border border-slate-200 rounded disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-3 py-1 border border-slate-200 rounded disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Add / Edit Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">
                {editingEmp ? 'Edit Employee Record' : 'Provision New Employee Account'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                {error}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1 flex items-center gap-1">
                    <Lock className="w-3 h-3 text-slate-400" />
                    Permanent Employee ID
                  </label>
                  <input
                    type="text"
                    disabled
                    value={
                      editingEmp
                        ? editingEmp.employeeCode
                        : `GR-${previewInitials}-NNN (Atomic)`
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 bg-slate-50 text-slate-700 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Manish Sharma"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {!editingEmp ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Company Username (Used for Login)
                    </label>
                    <input
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toUpperCase())}
                      placeholder="MANISH@GR001"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Temporary Password (Blank = Auto-Generate)
                    </label>
                    <input
                      type="text"
                      value={temporaryPassword}
                      onChange={(e) => setTemporaryPassword(e.target.value)}
                      placeholder="Auto-generated if left blank"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {editingEmp.username ? 'Company Username (Locked)' : 'Corporate Email'}
                    </label>
                    <input
                      type="text"
                      disabled={Boolean(editingEmp.username)}
                      value={editingEmp.username || email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 bg-slate-50 text-slate-700 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="text"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              {!editingEmp && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Phone Number
                  </label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98XXXXXXXX"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Authorized Role
                  </label>
                  <select
                    value={role}
                    onChange={(e) => handleRoleChange(e.target.value as AssignableRole)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {ASSIGNABLE_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Department
                  </label>
                  <input
                    type="text"
                    required
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Account Status
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as Employee['status'])}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                    <option value="On Leave">On Leave</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assigned Territory
                  </label>
                  <input
                    type="text"
                    value={territory}
                    onChange={(e) => setTerritory(e.target.value)}
                    placeholder="e.g. Mumbai South & Dadar"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Employee Post / Designation
                  </label>
                  <select
                    value={useCustomPost ? '__CUSTOM__' : designation}
                    onChange={(e) => {
                      if (e.target.value === '__CUSTOM__') {
                        setUseCustomPost(true);
                      } else {
                        setUseCustomPost(false);
                        setDesignation(e.target.value);
                      }
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {EMPLOYEE_POST_OPTIONS.map((post) => (
                      <option key={post} value={post}>
                        {post}
                      </option>
                    ))}
                    <option value="__CUSTOM__">Custom Post...</option>
                  </select>
                  {useCustomPost && (
                    <input
                      type="text"
                      value={designation}
                      onChange={(e) => setDesignation(e.target.value)}
                      placeholder="Enter custom post / designation"
                      className="mt-2 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Geofence Lat
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={geofenceLat}
                    onChange={(e) => setGeofenceLat(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Geofence Lng
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={geofenceLng}
                    onChange={(e) => setGeofenceLng(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Radius (m)
                  </label>
                  <input
                    type="number"
                    min={50}
                    value={geofenceRadiusM}
                    onChange={(e) => setGeofenceRadiusM(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg disabled:opacity-60"
                >
                  {saving ? 'Saving...' : editingEmp ? 'Save Changes' : 'Create Employee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Super Admin Password Reset Modal */}
      {resetTargetEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Reset Temporary Password
              </h3>
              <button
                type="button"
                onClick={() => setResetTargetEmp(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Resetting password for <strong>{resetTargetEmp.fullName}</strong> (
              <span className="font-mono">{resetTargetEmp.employeeCode}</span> ·{' '}
              <span className="font-mono">{resetTargetEmp.username}</span>). Active sessions will be revoked and password change will be required on next login.
            </p>
            <form onSubmit={handleConfirmPasswordReset} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  New Temporary Password (Optional — blank auto-generates)
                </label>
                <input
                  type="text"
                  value={resetCustomPassword}
                  onChange={(e) => setResetCustomPassword(e.target.value)}
                  placeholder="Leave blank to auto-generate securely"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTargetEmp(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resettingPassword}
                  className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg disabled:opacity-60"
                >
                  {resettingPassword ? 'Resetting...' : 'Reset Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* One-Time Temporary Credentials Reveal Modal */}
      {issuedCredentials && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#0F2744]">
                {issuedCredentials.title}
              </h3>
              <button
                type="button"
                onClick={() => setIssuedCredentials(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
              Copy and share these credentials securely now. The temporary password is hashed with scrypt on the backend and <strong>will never be shown again</strong>.
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Employee:</span>
                <strong className="text-slate-900">{issuedCredentials.fullName}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Permanent ID:</span>
                <strong className="font-mono text-[#0F2744]">
                  {issuedCredentials.employeeCode}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Username:</span>
                <strong className="font-mono text-slate-900">
                  {issuedCredentials.username}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Temporary Password:</span>
                <strong className="font-mono text-emerald-700 select-all">
                  {issuedCredentials.temporaryPassword}
                </strong>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const text = `Glacetor Remedies ERP Login\nEmployee: ${issuedCredentials.fullName}\nEmployee ID: ${issuedCredentials.employeeCode}\nUsername: ${issuedCredentials.username}\nTemporary Password: ${issuedCredentials.temporaryPassword}\n(Change password required on first login)`;
                  void navigator.clipboard?.writeText(text);
                  setCopiedCreds(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0F2744] border border-slate-300 hover:bg-slate-50 rounded-lg"
              >
                {copiedCreds ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCreds ? 'Copied!' : 'Copy Credentials'}
              </button>
              <button
                type="button"
                onClick={() => setIssuedCredentials(null)}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F2744] hover:bg-[#16355C] rounded-lg"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
