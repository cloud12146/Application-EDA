import { buildAuthApiUrl } from './apiClient';
import { Employee, EmployeeCreationLog } from '../types/erp';

export interface BootstrapStatusResponse {
  needsBootstrap: boolean;
  setupSecretRequired: boolean;
  bootstrapConfigured?: boolean;
}

export interface BootstrapSuperAdminPayload {
  fullName: string;
  username?: string;
  password: string;
  officeLat?: number;
  officeLng?: number;
  officeRadiusM?: number;
  setupSecret?: string;
}

export interface BootstrapSuperAdminResponse {
  customToken: string;
  mustChangePassword: false;
  user: {
    uid: string;
    employeeId: string;
    employeeCode: string;
    username: string;
    displayName: string;
    role: string;
    department: string;
    designation: string;
  };
}

export interface EmployeeLoginResponse {
  customToken: string;
  mustChangePassword: boolean;
  user: {
    uid: string;
    employeeId: string;
    employeeCode: string;
    username: string;
    displayName: string;
    role: string;
    department: string;
    designation: string;
  };
}

export interface CreateEmployeeApiPayload {
  fullName: string;
  username?: string;
  role: string;
  department: string;
  designation: string;
  territory?: string;
  phone?: string;
  assignedWarehouse?: string;
  geofenceLat?: number;
  geofenceLng?: number;
  geofenceRadiusM?: number;
  status: Employee['status'];
  temporaryPassword?: string;
}

export interface CreateEmployeeApiResponse {
  employeeId: string;
  uid: string;
  employeeCode: string;
  sequenceNumber: number;
  username: string;
  fullName: string;
  role: string;
  department: string;
  designation: string;
  status: Employee['status'];
  temporaryPassword: string;
  mustChangePassword: boolean;
}

export interface ResetPasswordApiResponse {
  employeeId: string;
  employeeCode: string;
  username: string;
  temporaryPassword: string;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (
      res.status === 404 ||
      res.status >= 500 ||
      contentType.includes('text/html') ||
      res.status === 200
    ) {
      throw new Error(
        'Dedicated Cloud Run Auth Backend is not reachable. Configure VITE_AUTH_API_BASE_URL (or set the Auth Backend URL) after deploying backend/ to Cloud Run.'
      );
    }
    throw new Error(`Unexpected non-JSON response (HTTP ${res.status}).`);
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Request failed with HTTP ${res.status}.`);
  }
  return data as T;
}

export async function getBootstrapStatus(): Promise<BootstrapStatusResponse> {
  const res = await fetch(buildAuthApiUrl('/api/auth/bootstrap-status'), {
    method: 'GET',
  });
  return parseJsonOrThrow<BootstrapStatusResponse>(res);
}

export async function bootstrapSuperAdmin(
  payload: BootstrapSuperAdminPayload
): Promise<BootstrapSuperAdminResponse> {
  const res = await fetch(buildAuthApiUrl('/api/auth/bootstrap-super-admin'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<BootstrapSuperAdminResponse>(res);
}

export async function loginEmployeeWithUsername(
  username: string,
  password: string
): Promise<EmployeeLoginResponse> {
  const res = await fetch(buildAuthApiUrl('/api/auth/employee-login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: username.trim(), password }),
  });
  return parseJsonOrThrow<EmployeeLoginResponse>(res);
}

export async function submitFirstLoginPasswordChange(
  idToken: string,
  currentPassword: string,
  newPassword: string
): Promise<{ ok: true }> {
  const res = await fetch(buildAuthApiUrl('/api/auth/change-first-password'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  return parseJsonOrThrow<{ ok: true }>(res);
}

export async function adminCreateEmployee(
  idToken: string,
  payload: CreateEmployeeApiPayload
): Promise<CreateEmployeeApiResponse> {
  const res = await fetch(buildAuthApiUrl('/api/admin/employees'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<CreateEmployeeApiResponse>(res);
}

export async function adminResetEmployeePassword(
  idToken: string,
  employeeId: string,
  temporaryPassword?: string
): Promise<ResetPasswordApiResponse> {
  const res = await fetch(
    buildAuthApiUrl(`/api/admin/employees/${encodeURIComponent(employeeId)}/reset-password`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(temporaryPassword ? { temporaryPassword } : {}),
    }
  );
  return parseJsonOrThrow<ResetPasswordApiResponse>(res);
}

export async function adminSetEmployeeStatus(
  idToken: string,
  employeeId: string,
  status: Employee['status']
): Promise<{ employeeId: string; employeeCode: string; status: string }> {
  const res = await fetch(
    buildAuthApiUrl(`/api/admin/employees/${encodeURIComponent(employeeId)}/status`),
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ status }),
    }
  );
  return parseJsonOrThrow<{ employeeId: string; employeeCode: string; status: string }>(res);
}

export async function adminUpdateEmployeeProfile(
  idToken: string,
  employeeId: string,
  updates: Partial<CreateEmployeeApiPayload>
): Promise<{ employeeId: string; employeeCode: string }> {
  const res = await fetch(
    buildAuthApiUrl(`/api/admin/employees/${encodeURIComponent(employeeId)}/profile`),
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(updates),
    }
  );
  return parseJsonOrThrow<{ employeeId: string; employeeCode: string }>(res);
}

export async function adminGetEmployeeSequenceStatus(idToken: string): Promise<{
  highestAssigned: number;
  nextSequence: number;
  sampleNextCode: string;
}> {
  const res = await fetch(buildAuthApiUrl('/api/admin/employees/sequence-status'), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  return parseJsonOrThrow<{
    highestAssigned: number;
    nextSequence: number;
    sampleNextCode: string;
  }>(res);
}

export async function adminGetEmployeeCreationLogs(
  idToken: string
): Promise<{ logs: EmployeeCreationLog[] }> {
  const res = await fetch(buildAuthApiUrl('/api/admin/employee-creation-logs'), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  return parseJsonOrThrow<{ logs: EmployeeCreationLog[] }>(res);
}
