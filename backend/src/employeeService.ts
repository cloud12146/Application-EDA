import crypto from 'node:crypto';
import type { Auth } from 'firebase-admin/auth';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  extractCompanyInitials,
  formatPermanentEmployeeCode,
  generateCompanyUsername,
  generateSuperAdminUsername,
  normalizeCompanyUsername,
  parseGrSequenceNumber,
  usernameToDocKey,
  usernameToInternalEmail,
} from './employeeIdGenerator.js';
import {
  generateTemporaryPassword,
  hashPasswordScrypt,
  validateStrongPassword,
  verifyPasswordScrypt,
} from './passwordCrypto.js';

export type CanonicalRole =
  | 'Super Admin'
  | 'Admin'
  | 'Zonal Sales Manager (ZSM)'
  | 'Regional Sales Manager (RSM)'
  | 'Area Sales Manager (ASM)'
  | 'Marketing Executive (ME)'
  | 'Stock Manager'
  | 'Distributor';

export const ALLOWED_CREATION_ROLES: readonly CanonicalRole[] = [
  'Marketing Executive (ME)',
  'Area Sales Manager (ASM)',
  'Regional Sales Manager (RSM)',
  'Zonal Sales Manager (ZSM)',
  'Stock Manager',
  'Distributor',
  'Admin',
  'Super Admin',
];

export function normalizeIncomingRole(rawRole?: string): CanonicalRole {
  const clean = (rawRole || 'Marketing Executive (ME)').trim();
  const aliasMap: Record<string, CanonicalRole> = {
    ME: 'Marketing Executive (ME)',
    'ME (Marketing Executive)': 'Marketing Executive (ME)',
    'Marketing Executive': 'Marketing Executive (ME)',
    'Marketing Executive (ME)': 'Marketing Executive (ME)',
    'Field Sales Employee': 'Marketing Executive (ME)',
    ASM: 'Area Sales Manager (ASM)',
    'Area Sales Manager': 'Area Sales Manager (ASM)',
    'Area Sales Manager (ASM)': 'Area Sales Manager (ASM)',
    Manager: 'Area Sales Manager (ASM)',
    RSM: 'Regional Sales Manager (RSM)',
    'Regional Sales Manager': 'Regional Sales Manager (RSM)',
    'Regional Sales Manager (RSM)': 'Regional Sales Manager (RSM)',
    ZSM: 'Zonal Sales Manager (ZSM)',
    'Zonal Sales Manager': 'Zonal Sales Manager (ZSM)',
    'Zonal Sales Manager (ZSM)': 'Zonal Sales Manager (ZSM)',
    'Stock Manager': 'Stock Manager',
    Distributor: 'Distributor',
    Admin: 'Admin',
    'Super Admin': 'Super Admin',
  };
  const mapped = aliasMap[clean];
  if (!mapped) {
    throw new HttpError(400, `Unsupported employee role: "${clean}".`);
  }
  return mapped;
}

export class HttpError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface StoreTransaction {
  get(collection: string, id: string): Promise<Record<string, any> | null>;
  listCollection(collection: string): Promise<Array<{ id: string; data: Record<string, any> }>>;
  set(collection: string, id: string, data: Record<string, any>): void;
  update(collection: string, id: string, data: Record<string, any>): void;
  delete(collection: string, id: string): void;
}

export interface StoreBackend {
  serverTimestamp(): unknown;
  getDoc(collection: string, id: string): Promise<Record<string, any> | null>;
  listCollection(collection: string): Promise<Array<{ id: string; data: Record<string, any> }>>;
  setDoc(collection: string, id: string, data: Record<string, any>): Promise<void>;
  updateDoc(collection: string, id: string, data: Record<string, any>): Promise<void>;
  runTransaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T>;
}

export interface AuthUserRecord {
  uid: string;
  email?: string;
  displayName?: string;
  emailVerified: boolean;
  disabled: boolean;
}

export interface DecodedToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
  authMethod?: string;
}

export interface AuthBackend {
  createUser(params: {
    email: string;
    displayName: string;
    emailVerified: boolean;
    disabled: boolean;
  }): Promise<AuthUserRecord>;
  getUserByEmail(email: string): Promise<AuthUserRecord | null>;
  updateUser(
    uid: string,
    params: { disabled?: boolean; displayName?: string; emailVerified?: boolean }
  ): Promise<void>;
  deleteUser(uid: string): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
  createCustomToken(uid: string, claims?: Record<string, unknown>): Promise<string>;
  verifyIdToken(idToken: string, checkRevoked?: boolean): Promise<DecodedToken>;
}

export function createFirestoreStoreAdapter(db: Firestore): StoreBackend {
  return {
    serverTimestamp: () => FieldValue.serverTimestamp(),
    async getDoc(col: string, id: string) {
      const snap = await db.collection(col).doc(id).get();
      return snap.exists ? (snap.data() as Record<string, any>) : null;
    },
    async listCollection(col: string) {
      const snap = await db.collection(col).get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
    },
    async setDoc(col: string, id: string, data: Record<string, any>) {
      await db.collection(col).doc(id).set(data);
    },
    async updateDoc(col: string, id: string, data: Record<string, any>) {
      await db.collection(col).doc(id).update(data);
    },
    async runTransaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T> {
      return db.runTransaction(async (fsTx: Transaction) => {
        const adapter: StoreTransaction = {
          async get(col: string, id: string) {
            const snap = await fsTx.get(db.collection(col).doc(id));
            return snap.exists ? (snap.data() as Record<string, any>) : null;
          },
          async listCollection(col: string) {
            const snap = await fsTx.get(db.collection(col));
            return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> }));
          },
          set(col: string, id: string, data: Record<string, any>) {
            fsTx.set(db.collection(col).doc(id), data);
          },
          update(col: string, id: string, data: Record<string, any>) {
            fsTx.update(db.collection(col).doc(id), data);
          },
          delete(col: string, id: string) {
            fsTx.delete(db.collection(col).doc(id));
          },
        };
        return fn(adapter);
      });
    },
  };
}

export function createFirebaseAuthAdapter(auth: Auth): AuthBackend {
  return {
    async createUser(params) {
      const user = await auth.createUser({
        email: params.email,
        displayName: params.displayName,
        emailVerified: params.emailVerified,
        disabled: params.disabled,
      });
      return {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        emailVerified: user.emailVerified,
        disabled: user.disabled,
      };
    },
    async getUserByEmail(email: string) {
      try {
        const user = await auth.getUserByEmail(email);
        return {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          emailVerified: user.emailVerified,
          disabled: user.disabled,
        };
      } catch (err: any) {
        if (err?.code === 'auth/user-not-found') {
          return null;
        }
        throw err;
      }
    },
    async updateUser(uid, params) {
      await auth.updateUser(uid, params);
    },
    async deleteUser(uid) {
      await auth.deleteUser(uid);
    },
    async revokeRefreshTokens(uid) {
      await auth.revokeRefreshTokens(uid);
    },
    async createCustomToken(uid, claims) {
      return auth.createCustomToken(uid, claims);
    },
    async verifyIdToken(idToken, checkRevoked = true) {
      const decoded = await auth.verifyIdToken(idToken, checkRevoked);
      return {
        uid: decoded.uid,
        email: decoded.email,
        email_verified: decoded.email_verified,
        authMethod: typeof decoded.authMethod === 'string' ? decoded.authMethod : undefined,
      };
    },
  };
}

export interface ActorContext {
  uid: string;
  username?: string;
  email: string;
  displayName?: string;
}

export interface BootstrapSuperAdminInput {
  fullName: string;
  username?: string;
  password: string;
  setupSecret?: string;
  phone?: string;
  territory?: string;
  officeLat?: number;
  officeLng?: number;
  officeRadiusM?: number;
}

export interface CreateEmployeeInput {
  fullName: string;
  /** Optional: omit or pass "AUTO" to auto-generate NAME@GRNNN from fullName + atomic sequence. */
  username?: string;
  role?: string;
  department?: string;
  designation?: string;
  territory?: string;
  phone?: string;
  assignedWarehouse?: string;
  geofenceLat?: number;
  geofenceLng?: number;
  geofenceRadiusM?: number;
  status?: 'Active' | 'Inactive' | 'On Leave';
  temporaryPassword?: string;
  /** Optional strict verification guard (e.g. for initial seeding GR-MS-001 / GR-DK-002). */
  expectedEmployeeCode?: string;
}

export interface CreateEmployeeResult {
  employeeId: string;
  uid: string;
  employeeCode: string;
  sequenceNumber: number;
  username: string;
  fullName: string;
  role: CanonicalRole;
  department: string;
  designation: string;
  status: 'Active' | 'Inactive' | 'On Leave';
  temporaryPassword: string;
  mustChangePassword: true;
}

export interface LoginResult {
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

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const SUPER_ADMIN_EXECUTIVE_CODE = 'GLC-001';

interface ReservedInitialSlot {
  sequenceNumber: number;
  normalizedFullName: string;
  employeeCode: string;
  username: string;
}

const RESERVED_INITIAL_SLOTS: readonly ReservedInitialSlot[] = [
  {
    sequenceNumber: 1,
    normalizedFullName: 'manish sharma',
    employeeCode: 'GR-MS-001',
    username: 'MANISH@GR001',
  },
  {
    sequenceNumber: 2,
    normalizedFullName: 'deepak kushwah',
    employeeCode: 'GR-DK-002',
    username: 'DEEPAK@GR002',
  },
];

function timingSafeEqualsStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Precomputed dummy scrypt hash used to equalize login response timing when username does not exist
const DUMMY_CREDENTIAL = hashPasswordScrypt('Glacetor#TimingDummy2026!');

export class EmployeeService {
  private readonly bootstrapSetupSecret: string;

  constructor(
    private readonly store: StoreBackend,
    private readonly auth: AuthBackend,
    options?: { bootstrapSetupSecret?: string }
  ) {
    this.bootstrapSetupSecret = (
      options?.bootstrapSetupSecret ??
      process.env.BOOTSTRAP_SETUP_SECRET ??
      ''
    ).trim();
  }

  /**
   * Returns whether initial first-time Super Admin bootstrap is still available.
   * Returns false once settings/company OR any Super Admin exists in admins/users.
   * setupSecretRequired is always true; bootstrapConfigured indicates whether
   * BOOTSTRAP_SETUP_SECRET is present on the server (fail-closed when false).
   */
  async getBootstrapStatus(): Promise<{
    needsBootstrap: boolean;
    setupSecretRequired: boolean;
    bootstrapConfigured: boolean;
  }> {
    const [settingsDoc, admins, users] = await Promise.all([
      this.store.getDoc('settings', 'company'),
      this.store.listCollection('admins'),
      this.store.listCollection('users'),
    ]);

    const hasSuperAdmin =
      admins.some((a) => a.data.role === 'Super Admin') ||
      users.some((u) => u.data.role === 'Super Admin');

    return {
      needsBootstrap: !settingsDoc && !hasSuperAdmin,
      setupSecretRequired: true,
      bootstrapConfigured: Boolean(this.bootstrapSetupSecret),
    };
  }

  /**
   * Atomic, one-time initial Super Admin bootstrap.
   * Fails closed if BOOTSTRAP_SETUP_SECRET is not configured.
   * Assigns executive code GLC-001 and @GR000 username so GR-MS-001 & GR-DK-002
   * reserved sequences remain untouched. Permanently locks after first completion.
   */
  async bootstrapSuperAdmin(input: BootstrapSuperAdminInput): Promise<LoginResult> {
    if (!this.bootstrapSetupSecret) {
      throw new HttpError(
        503,
        'Super Admin bootstrap is disabled until BOOTSTRAP_SETUP_SECRET is configured on the backend server.',
        'BOOTSTRAP_SECRET_NOT_CONFIGURED'
      );
    }

    const provided = (input.setupSecret || '').trim();
    if (!provided || !timingSafeEqualsStrings(provided, this.bootstrapSetupSecret)) {
      throw new HttpError(403, 'Invalid or missing Super Admin bootstrap setup secret.');
    }

    const fullName = (input.fullName || '').trim();
    if (fullName.length < 2 || fullName.length > 120) {
      throw new HttpError(400, 'Full name must be between 2 and 120 characters.');
    }

    const pwError = validateStrongPassword(input.password || '');
    if (pwError) {
      throw new HttpError(400, `Password invalid: ${pwError}`);
    }

    const status = await this.getBootstrapStatus();
    if (!status.needsBootstrap) {
      throw new HttpError(
        409,
        'Super Admin and company setup are already initialized. Sign in with your Company Username and Password.',
        'BOOTSTRAP_ALREADY_INITIALIZED'
      );
    }

    const rawUsername =
      input.username && input.username.trim() && input.username.trim().toUpperCase() !== 'AUTO'
        ? input.username
        : generateSuperAdminUsername(fullName);

    const { displayUsername, normalizedKey } = normalizeCompanyUsername(rawUsername);
    if (/@GR00[12]$/i.test(displayUsername)) {
      throw new HttpError(
        400,
        'Super Admin bootstrap cannot consume reserved employee sequence suffixes (@GR001 or @GR002). Use @GR000 (for example ADMIN@GR000).',
        'RESERVED_SEQUENCE_CONFLICT'
      );
    }

    const usernameKey = usernameToDocKey(normalizedKey);
    const internalEmail = usernameToInternalEmail(normalizedKey);

    await this.assertNoConflicts({
      displayUsername,
      normalizedUsername: normalizedKey,
      expectedEmployeeCode: SUPER_ADMIN_EXECUTIVE_CODE,
    });

    const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(input.password);
    const authUser = await this.auth.createUser({
      email: internalEmail,
      displayName: fullName,
      emailVerified: true,
      disabled: false,
    });

    const uid = authUser.uid;
    const employeeId = `emp_${uid}`;
    const logId = `cre_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const officeLat = Number.isFinite(Number(input.officeLat)) ? Number(input.officeLat) : 19.076;
    const officeLng = Number.isFinite(Number(input.officeLng)) ? Number(input.officeLng) : 72.8777;
    const officeRadiusM = Math.max(50, Number(input.officeRadiusM) || 500);
    const territory = (input.territory || 'Corporate HQ').trim().slice(0, 120) || 'Corporate HQ';
    const phone = (input.phone || '').trim().slice(0, 32);

    try {
      const committed = await this.store.runTransaction(async (tx) => {
        const [settingsSnap, admins, users, counterDoc, usernameSnap, employees, logs] =
          await Promise.all([
            tx.get('settings', 'company'),
            tx.listCollection('admins'),
            tx.listCollection('users'),
            tx.get('counters', 'employees'),
            tx.get('usernames', usernameKey),
            tx.listCollection('employees'),
            tx.listCollection('employeeCreationLogs'),
          ]);

        const superAdminExists =
          Boolean(settingsSnap) ||
          admins.some((a) => a.data.role === 'Super Admin') ||
          users.some((u) => u.data.role === 'Super Admin');

        if (superAdminExists) {
          throw new HttpError(
            409,
            'Super Admin has already been initialized. Bootstrap is permanently locked.',
            'BOOTSTRAP_ALREADY_INITIALIZED'
          );
        }

        if (usernameSnap) {
          throw new HttpError(409, `Conflict: Username "${displayUsername}" is already reserved.`);
        }

        const existingExecCode = employees.find(
          (e) =>
            typeof e.data.employeeCode === 'string' &&
            e.data.employeeCode.trim().toUpperCase() === SUPER_ADMIN_EXECUTIVE_CODE
        );
        if (existingExecCode) {
          throw new HttpError(
            409,
            `Conflict: Executive Employee ID "${SUPER_ADMIN_EXECUTIVE_CODE}" is already assigned.`
          );
        }

        const highestAssigned = this.computeHighestGrSequence(counterDoc, employees, logs);
        const employeeCode = SUPER_ADMIN_EXECUTIVE_CODE;
        const nowTs = this.store.serverTimestamp();
        const today = new Date().toISOString().slice(0, 10);

        tx.set('settings', 'company', {
          companyName: 'Glacetor Remedies Pvt. Ltd.',
          ownerUid: uid,
          ownerEmail: internalEmail,
          officeLat,
          officeLng,
          officeRadiusM,
          workStartTime: '09:30',
          workEndTime: '18:30',
          lowStockDefault: 100,
          expiryAlertDays: 90,
          currencySymbol: '₹',
          updatedAt: nowTs,
        });

        tx.set('admins', uid, {
          uid,
          email: internalEmail,
          role: 'Super Admin',
          grantedAt: nowTs,
          grantedBy: 'first-admin-bootstrap',
        });

        // Preserve any existing GR employee counter without consuming 001/002
        if (!counterDoc) {
          tx.set('counters', 'employees', {
            highestAssigned,
            nextSequence: highestAssigned + 1,
            initializedFromExisting: true,
            updatedByUid: uid,
            updatedAt: nowTs,
          });
        }

        tx.set('usernames', usernameKey, {
          uid,
          employeeId,
          employeeCode,
          username: displayUsername,
          createdAt: nowTs,
        });

        tx.set('employeeAuth', uid, {
          uid,
          employeeId,
          employeeCode,
          username: displayUsername,
          usernameNormalized: normalizedKey,
          passwordHash,
          passwordSalt,
          hashAlgorithm,
          mustChangePassword: false,
          isActive: true,
          failedAttempts: 0,
          lockedUntilMs: 0,
          passwordUpdatedAt: nowTs,
          updatedByUid: uid,
          createdAt: nowTs,
          updatedAt: nowTs,
        });

        tx.set('employees', employeeId, {
          id: employeeId,
          uid,
          employeeCode,
          username: displayUsername,
          fullName,
          email: internalEmail,
          phone,
          role: 'Super Admin',
          department: 'Executive Administration',
          designation: 'Super Administrator',
          territory,
          assignedWarehouse: 'Central Warehouse',
          geofenceLat: officeLat,
          geofenceLng: officeLng,
          geofenceRadiusM: officeRadiusM,
          status: 'Active',
          joiningDate: today,
          mustChangePassword: false,
          authMethod: 'internal_username',
          createdAt: nowTs,
          updatedAt: nowTs,
        });

        tx.set('users', uid, {
          uid,
          email: internalEmail,
          username: displayUsername,
          displayName: fullName,
          role: 'Super Admin',
          employeeId,
          isActive: true,
          phone,
          department: 'Executive Administration',
          designation: 'Super Administrator',
          territory,
          fcmEnabled: false,
          mustChangePassword: false,
          authMethod: 'internal_username',
          createdAt: nowTs,
          updatedAt: nowTs,
        });

        tx.set('employeeCreationLogs', logId, {
          id: logId,
          employeeId,
          uid,
          employeeCode,
          sequenceNumber: 0,
          username: displayUsername,
          fullName,
          role: 'Super Admin',
          department: 'Executive Administration',
          designation: 'Super Administrator',
          createdByUid: uid,
          createdByEmail: displayUsername,
          createdAt: nowTs,
        });

        return { employeeCode };
      });

      const customToken = await this.auth.createCustomToken(uid, {
        authMethod: 'internal_username',
        employeeCode: committed.employeeCode,
        username: displayUsername,
      });

      return {
        customToken,
        mustChangePassword: false,
        user: {
          uid,
          employeeId,
          employeeCode: committed.employeeCode,
          username: displayUsername,
          displayName: fullName,
          role: 'Super Admin',
          department: 'Executive Administration',
          designation: 'Super Administrator',
        },
      };
    } catch (err) {
      await this.auth.deleteUser(uid).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Verifies caller Firebase ID token and ensures caller is an active Super Admin.
   */
  async verifySuperAdminBearer(authHeader?: string): Promise<ActorContext> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new HttpError(401, 'Missing Authorization Bearer token.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new HttpError(401, 'Empty Authorization Bearer token.');
    }

    let decoded: DecodedToken;
    try {
      decoded = await this.auth.verifyIdToken(token, true);
    } catch (err: any) {
      if (err?.code === 'auth/id-token-revoked') {
        throw new HttpError(401, 'Session revoked. Please sign in again.');
      }
      throw new HttpError(401, 'Invalid or expired Firebase authentication token.');
    }

    if (decoded.email_verified === false) {
      throw new HttpError(401, 'Authentication token is not verified.');
    }

    const [userDoc, adminDoc, authSecret] = await Promise.all([
      this.store.getDoc('users', decoded.uid),
      this.store.getDoc('admins', decoded.uid),
      this.store.getDoc('employeeAuth', decoded.uid),
    ]);

    if (!userDoc || userDoc.isActive !== true) {
      throw new HttpError(403, 'Your account is deactivated or no longer exists.');
    }

    if (authSecret && authSecret.isActive === false) {
      throw new HttpError(403, 'Your account is deactivated.');
    }

    // Fail closed: require active users/{uid}.role === 'Super Admin'.
    // Stale admins/{uid} documents alone NEVER grant Super Admin privileges.
    const isUserTableSuperAdmin = userDoc.role === 'Super Admin' && userDoc.isActive === true;
    const isAdminTableConsistent = !adminDoc || adminDoc.role === 'Super Admin';

    if (!isUserTableSuperAdmin || !isAdminTableConsistent) {
      throw new HttpError(
        403,
        'Forbidden: Only an active Super Admin can manage employee accounts and credentials.'
      );
    }

    return {
      uid: decoded.uid,
      username: userDoc?.username || authSecret?.username,
      email: String(decoded.email || userDoc?.email || adminDoc?.email || ''),
      displayName: userDoc?.displayName || 'Super Admin',
    };
  }

  async verifyAuthenticatedBearer(authHeader?: string): Promise<DecodedToken> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new HttpError(401, 'Missing Authorization Bearer token.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    try {
      return await this.auth.verifyIdToken(token, true);
    } catch {
      throw new HttpError(401, 'Invalid or expired authentication session.');
    }
  }

  /**
   * Computes highest previously assigned GR-XX-NNN number across employees & creation logs.
   * Legacy non-GR codes like GLC-001 are preserved untouched and do not advance GR-XX-NNN.
   */
  private computeHighestGrSequence(
    counterDoc: Record<string, any> | null,
    employees: Array<{ id: string; data: Record<string, any> }>,
    creationLogs: Array<{ id: string; data: Record<string, any> }>
  ): number {
    let highest = 0;

    if (counterDoc && typeof counterDoc.highestAssigned === 'number') {
      highest = Math.max(highest, Math.floor(counterDoc.highestAssigned));
    }
    if (counterDoc && typeof counterDoc.nextSequence === 'number') {
      highest = Math.max(highest, Math.floor(counterDoc.nextSequence) - 1);
    }

    for (const emp of employees) {
      const seq = parseGrSequenceNumber(emp.data.employeeCode);
      if (seq !== null) {
        highest = Math.max(highest, seq);
      }
    }

    for (const log of creationLogs) {
      const seqFromCode = parseGrSequenceNumber(log.data.employeeCode);
      const seqFromNum =
        typeof log.data.sequenceNumber === 'number' ? log.data.sequenceNumber : null;
      if (seqFromCode !== null) highest = Math.max(highest, seqFromCode);
      if (seqFromNum !== null) highest = Math.max(highest, Math.floor(seqFromNum));
    }

    return highest;
  }

  private isReservedSlotConsumed(
    slot: ReservedInitialSlot,
    employees: Array<{ id: string; data: Record<string, any> }>,
    creationLogs: Array<{ id: string; data: Record<string, any> }>
  ): boolean {
    const matchRecord = (data: Record<string, any>): boolean => {
      const code = typeof data.employeeCode === 'string' ? data.employeeCode.trim().toUpperCase() : '';
      const uname = typeof data.username === 'string' ? data.username.trim().toUpperCase() : '';
      const seq =
        parseGrSequenceNumber(data.employeeCode) ??
        (typeof data.sequenceNumber === 'number' ? data.sequenceNumber : null);
      return (
        code === slot.employeeCode ||
        uname === slot.username ||
        seq === slot.sequenceNumber
      );
    };
    return employees.some((e) => matchRecord(e.data)) || creationLogs.some((l) => matchRecord(l.data));
  }

  private resolveSequenceForEmployeeInput(params: {
    fullName: string;
    explicitRawUsername: string;
    expectedEmployeeCode?: string;
    counterDoc: Record<string, any> | null;
    employees: Array<{ id: string; data: Record<string, any> }>;
    creationLogs: Array<{ id: string; data: Record<string, any> }>;
  }): {
    targetSequence: number;
    highestAssignedAfter: number;
    matchedReservedSlot: ReservedInitialSlot | null;
  } {
    const normalizedName = params.fullName.trim().toLowerCase().replace(/\s+/g, ' ');
    const explicitUpperUser = params.explicitRawUsername.trim().toUpperCase();
    const expectedUpperCode = (params.expectedEmployeeCode || '').trim().toUpperCase();

    // Check if incoming request corresponds to an unconsumed reserved initial slot (GR-MS-001 or GR-DK-002)
    const matchedSlot =
      RESERVED_INITIAL_SLOTS.find((slot) => {
        if (this.isReservedSlotConsumed(slot, params.employees, params.creationLogs)) {
          return false;
        }
        if (expectedUpperCode && expectedUpperCode === slot.employeeCode) return true;
        if (explicitUpperUser && explicitUpperUser === slot.username) return true;
        if (
          !expectedUpperCode &&
          (!explicitUpperUser || explicitUpperUser === 'AUTO') &&
          normalizedName === slot.normalizedFullName
        ) {
          return true;
        }
        return false;
      }) || null;

    const currentHighest = this.computeHighestGrSequence(
      params.counterDoc,
      params.employees,
      params.creationLogs
    );

    if (matchedSlot) {
      return {
        targetSequence: matchedSlot.sequenceNumber,
        highestAssignedAfter: Math.max(currentHighest, matchedSlot.sequenceNumber),
        matchedReservedSlot: matchedSlot,
      };
    }

    // For all other employees, skip any unconsumed reserved slots (001 / 002) so they cannot be stolen
    const unconsumedReservedNumbers = new Set(
      RESERVED_INITIAL_SLOTS.filter(
        (slot) => !this.isReservedSlotConsumed(slot, params.employees, params.creationLogs)
      ).map((slot) => slot.sequenceNumber)
    );

    let nextSeq = currentHighest + 1;
    while (unconsumedReservedNumbers.has(nextSeq)) {
      nextSeq += 1;
    }

    return {
      targetSequence: nextSeq,
      highestAssignedAfter: Math.max(currentHighest, nextSeq),
      matchedReservedSlot: null,
    };
  }

  /**
   * Checks for conflicts before allocating an Auth account or writing to Firestore.
   * Never overwrites existing accounts or IDs.
   */
  async assertNoConflicts(params: {
    displayUsername: string;
    normalizedUsername: string;
    expectedEmployeeCode?: string;
  }): Promise<void> {
    const usernameKey = usernameToDocKey(params.normalizedUsername);
    const internalEmail = usernameToInternalEmail(params.normalizedUsername);

    const [existingReservation, existingAuthUser, employees, users, logs] = await Promise.all([
      this.store.getDoc('usernames', usernameKey),
      this.auth.getUserByEmail(internalEmail),
      this.store.listCollection('employees'),
      this.store.listCollection('users'),
      this.store.listCollection('employeeCreationLogs'),
    ]);

    if (existingReservation) {
      throw new HttpError(
        409,
        `Conflict: Username "${params.displayUsername}" is already reserved (Employee ID ${existingReservation.employeeCode}).`,
        'USERNAME_CONFLICT'
      );
    }

    if (existingAuthUser) {
      throw new HttpError(
        409,
        `Conflict: Firebase Auth account already exists for username "${params.displayUsername}" (uid ${existingAuthUser.uid}).`,
        'AUTH_USER_CONFLICT'
      );
    }

    const empUsernameConflict = employees.find(
      (e) =>
        typeof e.data.username === 'string' &&
        e.data.username.trim().toUpperCase() === params.displayUsername
    );
    if (empUsernameConflict) {
      throw new HttpError(
        409,
        `Conflict: Existing employee "${empUsernameConflict.data.fullName}" already owns username "${params.displayUsername}".`,
        'EMPLOYEE_USERNAME_CONFLICT'
      );
    }

    const userUsernameConflict = users.find(
      (u) =>
        (typeof u.data.username === 'string' &&
          u.data.username.trim().toUpperCase() === params.displayUsername) ||
        (typeof u.data.email === 'string' && u.data.email.trim().toLowerCase() === internalEmail)
    );
    if (userUsernameConflict) {
      throw new HttpError(
        409,
        `Conflict: Existing user record (${userUsernameConflict.id}) conflicts with username "${params.displayUsername}".`,
        'USER_CONFLICT'
      );
    }

    if (params.expectedEmployeeCode) {
      const targetCode = params.expectedEmployeeCode.trim().toUpperCase();
      const codeConflict = employees.find(
        (e) =>
          typeof e.data.employeeCode === 'string' &&
          e.data.employeeCode.trim().toUpperCase() === targetCode
      );
      if (codeConflict) {
        throw new HttpError(
          409,
          `Conflict: Employee ID "${targetCode}" is already assigned to "${codeConflict.data.fullName}" (${codeConflict.id}).`,
          'EMPLOYEE_ID_CONFLICT'
        );
      }
      const logConflict = logs.find(
        (l) =>
          typeof l.data.employeeCode === 'string' &&
          l.data.employeeCode.trim().toUpperCase() === targetCode
      );
      if (logConflict) {
        throw new HttpError(
          409,
          `Conflict: Employee ID "${targetCode}" already exists in creation history (${logConflict.id}).`,
          'EMPLOYEE_ID_HISTORY_CONFLICT'
        );
      }
    }
  }

  /**
   * Atomically generates permanent GR-XX-NNN ID and NAME@GRNNN username (if omitted/"AUTO"),
   * hashes temporary password via scrypt, provisions Firebase Auth user, and commits all
   * Firestore documents in one transaction. Rolls back Auth user on failure.
   */
  async createEmployeeAtomic(
    input: CreateEmployeeInput,
    actor: ActorContext
  ): Promise<CreateEmployeeResult> {
    const fullName = (input.fullName || '').trim();
    if (fullName.length < 2 || fullName.length > 120) {
      throw new HttpError(400, 'Full name must be between 2 and 120 characters.');
    }

    const initials = extractCompanyInitials(fullName);
    const role = normalizeIncomingRole(input.role);
    const department = (input.department || 'Marketing').trim().slice(0, 80) || 'Marketing';
    const designation =
      (input.designation || (role === 'Marketing Executive (ME)' ? 'Marketing Executive' : role))
        .trim()
        .slice(0, 80);
    const status: 'Active' | 'Inactive' | 'On Leave' =
      input.status === 'Inactive' || input.status === 'On Leave' ? input.status : 'Active';

    const tempPassword = (input.temporaryPassword || '').trim() || generateTemporaryPassword(12);
    if (input.temporaryPassword && input.temporaryPassword.trim().length > 0) {
      const pwErr = validateStrongPassword(tempPassword);
      if (pwErr) {
        throw new HttpError(400, `Temporary password invalid: ${pwErr}`);
      }
    }

    const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(tempPassword);
    const explicitRawUsername = (input.username || '').trim();
    const isAutoUsername =
      !explicitRawUsername || explicitRawUsername.toUpperCase() === 'AUTO';

    const maxAttempts = isAutoUsername ? 12 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let targetSequenceHint: number | null = null;
      let rawUsernameToUse = explicitRawUsername;

      if (isAutoUsername) {
        const [counterDoc, employees, logs] = await Promise.all([
          this.store.getDoc('counters', 'employees'),
          this.store.listCollection('employees'),
          this.store.listCollection('employeeCreationLogs'),
        ]);
        const resolved = this.resolveSequenceForEmployeeInput({
          fullName,
          explicitRawUsername,
          expectedEmployeeCode: input.expectedEmployeeCode,
          counterDoc,
          employees,
          creationLogs: logs,
        });
        targetSequenceHint = resolved.targetSequence;
        rawUsernameToUse = resolved.matchedReservedSlot
          ? resolved.matchedReservedSlot.username
          : generateCompanyUsername(fullName, targetSequenceHint);
      }

      const { displayUsername, normalizedKey } = normalizeCompanyUsername(rawUsernameToUse);
      const usernameKey = usernameToDocKey(normalizedKey);
      const internalEmail = usernameToInternalEmail(normalizedKey);

      // Guard reserved @GR001 / @GR002 usernames if explicitly supplied for another employee
      const explicitReservedOwner = RESERVED_INITIAL_SLOTS.find(
        (slot) => slot.username === displayUsername
      );
      if (explicitReservedOwner) {
        const normalizedIncomingName = fullName.trim().toLowerCase().replace(/\s+/g, ' ');
        if (normalizedIncomingName !== explicitReservedOwner.normalizedFullName) {
          throw new HttpError(
            409,
            `Username "${displayUsername}" is reserved for ${explicitReservedOwner.employeeCode}.`,
            'RESERVED_USERNAME_CONFLICT'
          );
        }
      }

      try {
        await this.assertNoConflicts({
          displayUsername,
          normalizedUsername: normalizedKey,
          expectedEmployeeCode: input.expectedEmployeeCode,
        });
      } catch (conflictErr) {
        if (
          isAutoUsername &&
          attempt < maxAttempts &&
          conflictErr instanceof HttpError &&
          conflictErr.status === 409 &&
          conflictErr.code !== 'EMPLOYEE_ID_CONFLICT' &&
          conflictErr.code !== 'EMPLOYEE_ID_HISTORY_CONFLICT' &&
          conflictErr.code !== 'RESERVED_USERNAME_CONFLICT'
        ) {
          continue;
        }
        throw conflictErr;
      }

      let authUser: AuthUserRecord;
      try {
        authUser = await this.auth.createUser({
          email: internalEmail,
          displayName: fullName,
          emailVerified: true,
          disabled: status !== 'Active',
        });
      } catch (authErr: any) {
        if (
          isAutoUsername &&
          attempt < maxAttempts &&
          authErr?.code === 'auth/email-already-exists'
        ) {
          continue;
        }
        throw authErr;
      }

      const uid = authUser.uid;
      const employeeId = `emp_${uid}`;
      const logId = `cre_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

      try {
        const committed = await this.store.runTransaction(async (tx) => {
          const [counterDoc, usernameSnap, employees, creationLogs] = await Promise.all([
            tx.get('counters', 'employees'),
            tx.get('usernames', usernameKey),
            tx.listCollection('employees'),
            tx.listCollection('employeeCreationLogs'),
          ]);

          if (usernameSnap) {
            throw new HttpError(
              409,
              `Conflict: Username "${displayUsername}" was claimed concurrently.`,
              'USERNAME_RACE'
            );
          }

          const resolved = this.resolveSequenceForEmployeeInput({
            fullName,
            explicitRawUsername,
            expectedEmployeeCode: input.expectedEmployeeCode,
            counterDoc,
            employees,
            creationLogs,
          });
          const nextSequence = resolved.targetSequence;
          const highestAssignedAfter = resolved.highestAssignedAfter;

          if (isAutoUsername && targetSequenceHint !== null && nextSequence !== targetSequenceHint) {
            throw new HttpError(
              409,
              `Concurrent employee creation advanced sequence to ${nextSequence}; retrying auto username allocation.`,
              'SEQUENCE_RACE'
            );
          }

          const employeeCode = formatPermanentEmployeeCode(initials, nextSequence);

          if (
            input.expectedEmployeeCode &&
            employeeCode !== input.expectedEmployeeCode.trim().toUpperCase()
          ) {
            throw new HttpError(
              409,
              `Sequence mismatch: expected "${input.expectedEmployeeCode}", computed "${employeeCode}" (highest existing sequence is ${highestAssignedAfter}).`,
              'SEQUENCE_MISMATCH'
            );
          }

          const duplicateCode = employees.find(
            (e) =>
              typeof e.data.employeeCode === 'string' &&
              e.data.employeeCode.trim().toUpperCase() === employeeCode
          );
          if (duplicateCode) {
            throw new HttpError(409, `Duplicate employeeCode "${employeeCode}" detected.`);
          }

          const duplicateLoggedCode = creationLogs.find(
            (l) =>
              typeof l.data.employeeCode === 'string' &&
              l.data.employeeCode.trim().toUpperCase() === employeeCode
          );
          if (duplicateLoggedCode) {
            throw new HttpError(
              409,
              `Permanent Employee ID "${employeeCode}" already exists in creation history and cannot be reused.`
            );
          }

          const nowTs = this.store.serverTimestamp();
          const today = new Date().toISOString().slice(0, 10);

          tx.set('counters', 'employees', {
            highestAssigned: highestAssignedAfter,
            nextSequence: highestAssignedAfter + 1,
            initializedFromExisting: true,
            updatedByUid: actor.uid,
            updatedAt: nowTs,
          });

          tx.set('usernames', usernameKey, {
            uid,
            employeeId,
            employeeCode,
            username: displayUsername,
            createdAt: nowTs,
          });

          tx.set('employeeAuth', uid, {
            uid,
            employeeId,
            employeeCode,
            username: displayUsername,
            usernameNormalized: normalizedKey,
            passwordHash,
            passwordSalt,
            hashAlgorithm,
            mustChangePassword: true,
            isActive: status === 'Active',
            failedAttempts: 0,
            lockedUntilMs: 0,
            passwordUpdatedAt: nowTs,
            updatedByUid: actor.uid,
            createdAt: nowTs,
            updatedAt: nowTs,
          });

          tx.set('employees', employeeId, {
            id: employeeId,
            uid,
            employeeCode,
            username: displayUsername,
            fullName,
            email: internalEmail,
            phone: (input.phone || '').trim().slice(0, 32),
            role,
            department,
            designation,
            territory: (input.territory || '').trim().slice(0, 120),
            assignedWarehouse: (input.assignedWarehouse || 'Central Warehouse').trim().slice(0, 120),
            geofenceLat: Number.isFinite(Number(input.geofenceLat)) ? Number(input.geofenceLat) : 19.076,
            geofenceLng: Number.isFinite(Number(input.geofenceLng)) ? Number(input.geofenceLng) : 72.8777,
            geofenceRadiusM: Math.max(50, Number(input.geofenceRadiusM) || 2500),
            status,
            joiningDate: today,
            mustChangePassword: true,
            authMethod: 'internal_username',
            createdAt: nowTs,
            updatedAt: nowTs,
          });

          tx.set('users', uid, {
            uid,
            email: internalEmail,
            username: displayUsername,
            displayName: fullName,
            role,
            employeeId,
            isActive: status === 'Active',
            phone: (input.phone || '').trim().slice(0, 32),
            department,
            designation,
            territory: (input.territory || '').trim().slice(0, 120),
            fcmEnabled: false,
            mustChangePassword: true,
            authMethod: 'internal_username',
            createdAt: nowTs,
            updatedAt: nowTs,
          });

          if (role === 'Super Admin' || role === 'Admin') {
            tx.set('admins', uid, {
              uid,
              email: internalEmail,
              role,
              grantedAt: nowTs,
              grantedBy: actor.uid,
            });
          }

          tx.set('employeeCreationLogs', logId, {
            id: logId,
            employeeId,
            uid,
            employeeCode,
            sequenceNumber: nextSequence,
            username: displayUsername,
            fullName,
            role,
            department,
            designation,
            createdByUid: actor.uid,
            createdByEmail: actor.username || actor.email,
            createdAt: nowTs,
          });

          return { employeeCode, nextSequence };
        });

        return {
          employeeId,
          uid,
          employeeCode: committed.employeeCode,
          sequenceNumber: committed.nextSequence,
          username: displayUsername,
          fullName,
          role,
          department,
          designation,
          status,
          temporaryPassword: tempPassword,
          mustChangePassword: true,
        };
      } catch (err) {
        // Critical invariant: failed creation must never leave orphaned Auth user or consume an ID
        await this.auth.deleteUser(uid).catch(() => undefined);
        if (
          isAutoUsername &&
          attempt < maxAttempts &&
          err instanceof HttpError &&
          (err.code === 'SEQUENCE_RACE' || err.code === 'USERNAME_RACE')
        ) {
          continue;
        }
        throw err;
      }
    }

    throw new HttpError(
      409,
      'Could not allocate a unique employee sequence after concurrent retries. Please retry.'
    );
  }

  /**
   * Authenticates internal company username + password and mints a Firebase Custom Token.
   */
  async loginWithUsernamePassword(usernameInput: string, password: string): Promise<LoginResult> {
    if (!usernameInput || !password) {
      throw new HttpError(400, 'Company username and password are required.');
    }

    let displayUsername: string;
    let normalizedKey: string;
    try {
      const normalized = normalizeCompanyUsername(usernameInput);
      displayUsername = normalized.displayUsername;
      normalizedKey = normalized.normalizedKey;
    } catch {
      verifyPasswordScrypt(password, DUMMY_CREDENTIAL.passwordHash, DUMMY_CREDENTIAL.passwordSalt);
      throw new HttpError(401, 'Invalid company username or password.');
    }

    const usernameKey = usernameToDocKey(normalizedKey);
    const reservation = await this.store.getDoc('usernames', usernameKey);
    if (!reservation || !reservation.uid) {
      verifyPasswordScrypt(password, DUMMY_CREDENTIAL.passwordHash, DUMMY_CREDENTIAL.passwordSalt);
      throw new HttpError(401, 'Invalid company username or password.');
    }

    const uid = String(reservation.uid);
    const [authSecret, userDoc, empDoc] = await Promise.all([
      this.store.getDoc('employeeAuth', uid),
      this.store.getDoc('users', uid),
      this.store.getDoc('employees', String(reservation.employeeId || `emp_${uid}`)),
    ]);

    if (!authSecret || !userDoc || !empDoc) {
      verifyPasswordScrypt(password, DUMMY_CREDENTIAL.passwordHash, DUMMY_CREDENTIAL.passwordSalt);
      throw new HttpError(401, 'Invalid company username or password.');
    }

    const nowMs = Date.now();
    const lockedUntilMs = Number(authSecret.lockedUntilMs || 0);
    if (lockedUntilMs > nowMs) {
      const minsLeft = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 60000));
      throw new HttpError(
        429,
        `Account temporarily locked due to repeated failed attempts. Try again in ${minsLeft} minute(s) or contact Super Admin.`
      );
    }

    const valid = verifyPasswordScrypt(
      password,
      String(authSecret.passwordHash || ''),
      String(authSecret.passwordSalt || '')
    );

    if (!valid) {
      const nextAttempts = Number(authSecret.failedAttempts || 0) + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      await this.store.updateDoc('employeeAuth', uid, {
        failedAttempts: nextAttempts,
        lockedUntilMs: shouldLock ? nowMs + LOCKOUT_MS : 0,
        updatedAt: this.store.serverTimestamp(),
      });
      throw new HttpError(
        401,
        shouldLock
          ? 'Too many incorrect password attempts. Account locked for 15 minutes.'
          : 'Invalid company username or password.'
      );
    }

    // Check deactivation only AFTER verifying the password to prevent username enumeration
    if (authSecret.isActive === false || userDoc.isActive === false || empDoc.status !== 'Active') {
      throw new HttpError(
        403,
        'Your account has been deactivated by Super Admin. Contact administration.'
      );
    }

    // Reset lockout counters on success
    if (Number(authSecret.failedAttempts || 0) > 0 || lockedUntilMs > 0) {
      await this.store.updateDoc('employeeAuth', uid, {
        failedAttempts: 0,
        lockedUntilMs: 0,
        updatedAt: this.store.serverTimestamp(),
      });
    }

    const customToken = await this.auth.createCustomToken(uid, {
      authMethod: 'internal_username',
      employeeCode: empDoc.employeeCode,
      username: displayUsername,
    });

    return {
      customToken,
      mustChangePassword: Boolean(authSecret.mustChangePassword),
      user: {
        uid,
        employeeId: empDoc.id || `emp_${uid}`,
        employeeCode: empDoc.employeeCode,
        username: displayUsername,
        displayName: userDoc.displayName || empDoc.fullName,
        role: userDoc.role,
        department: userDoc.department || empDoc.department,
        designation: userDoc.designation || empDoc.designation || '',
      },
    };
  }

  /**
   * Mandatory password change on first login (or after Super Admin reset).
   * Once mustChangePassword becomes false, self-service password change is disabled
   * so only Super Admin can reset passwords.
   */
  async changeFirstLoginPassword(params: {
    authHeader?: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<{ ok: true }> {
    const decoded = await this.verifyAuthenticatedBearer(params.authHeader);
    const uid = decoded.uid;

    const authSecret = await this.store.getDoc('employeeAuth', uid);
    if (!authSecret) {
      throw new HttpError(404, 'Internal credential record not found for this account.');
    }

    if (authSecret.isActive === false) {
      throw new HttpError(403, 'Account is deactivated.');
    }

    if (authSecret.mustChangePassword !== true) {
      throw new HttpError(
        403,
        'Password has already been initialized. Only Super Admin can reset employee passwords.'
      );
    }

    if (!params.currentPassword || !params.newPassword) {
      throw new HttpError(400, 'Current temporary password and new password are required.');
    }

    if (params.currentPassword === params.newPassword) {
      throw new HttpError(400, 'New password must be different from your temporary password.');
    }

    const strengthError = validateStrongPassword(params.newPassword);
    if (strengthError) {
      throw new HttpError(400, strengthError);
    }

    const matchesCurrent = verifyPasswordScrypt(
      params.currentPassword,
      String(authSecret.passwordHash || ''),
      String(authSecret.passwordSalt || '')
    );
    if (!matchesCurrent) {
      throw new HttpError(401, 'Current temporary password is incorrect.');
    }

    const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(params.newPassword);
    const nowTs = this.store.serverTimestamp();
    const employeeId = String(authSecret.employeeId || `emp_${uid}`);

    await this.store.runTransaction(async (tx) => {
      tx.update('employeeAuth', uid, {
        passwordHash,
        passwordSalt,
        hashAlgorithm,
        mustChangePassword: false,
        failedAttempts: 0,
        lockedUntilMs: 0,
        passwordUpdatedAt: nowTs,
        updatedByUid: uid,
        updatedAt: nowTs,
      });
      tx.update('users', uid, {
        mustChangePassword: false,
        updatedAt: nowTs,
      });
      tx.update('employees', employeeId, {
        mustChangePassword: false,
        updatedAt: nowTs,
      });
    });

    return { ok: true };
  }

  /**
   * Super Admin resets an employee's password with a new temporary password and forces change on next login.
   */
  async adminResetPassword(
    employeeId: string,
    newTemporaryPassword: string | undefined,
    actor: ActorContext
  ): Promise<{
    employeeId: string;
    employeeCode: string;
    username: string;
    temporaryPassword: string;
  }> {
    const empDoc = await this.store.getDoc('employees', employeeId);
    if (!empDoc) {
      throw new HttpError(404, `Employee "${employeeId}" not found.`);
    }
    if (!empDoc.uid) {
      throw new HttpError(400, 'This employee does not have a linked authentication account yet.');
    }

    const uid = String(empDoc.uid);
    const authSecret = await this.store.getDoc('employeeAuth', uid);
    if (!authSecret) {
      throw new HttpError(
        400,
        'This employee account does not yet have internal company username credentials provisioned.'
      );
    }

    const tempPassword =
      (newTemporaryPassword || '').trim() || generateTemporaryPassword(12);
    if (newTemporaryPassword && newTemporaryPassword.trim().length > 0) {
      const err = validateStrongPassword(tempPassword);
      if (err) {
        throw new HttpError(400, `Temporary password invalid: ${err}`);
      }
    }

    const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(tempPassword);
    const nowTs = this.store.serverTimestamp();

    await this.store.runTransaction(async (tx) => {
      tx.update('employeeAuth', uid, {
        passwordHash,
        passwordSalt,
        hashAlgorithm,
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntilMs: 0,
        passwordUpdatedAt: nowTs,
        updatedByUid: actor.uid,
        updatedAt: nowTs,
      });
      tx.update('users', uid, {
        mustChangePassword: true,
        updatedAt: nowTs,
      });
      tx.update('employees', employeeId, {
        mustChangePassword: true,
        updatedAt: nowTs,
      });
    });

    await this.auth.revokeRefreshTokens(uid);

    return {
      employeeId,
      employeeCode: empDoc.employeeCode,
      username: empDoc.username || authSecret.username,
      temporaryPassword: tempPassword,
    };
  }

  /**
   * Super Admin activates or deactivates an employee without altering or reusing their permanent ID.
   */
  async setEmployeeStatus(
    employeeId: string,
    nextStatus: 'Active' | 'Inactive' | 'On Leave',
    actor: ActorContext
  ): Promise<{ employeeId: string; employeeCode: string; status: string }> {
    const empDoc = await this.store.getDoc('employees', employeeId);
    if (!empDoc) {
      throw new HttpError(404, `Employee "${employeeId}" not found.`);
    }
    if (empDoc.uid && empDoc.uid === actor.uid && nextStatus !== 'Active') {
      throw new HttpError(400, 'Super Admin cannot deactivate their own active account.');
    }

    const isActive = nextStatus === 'Active';
    const nowTs = this.store.serverTimestamp();

    await this.store.runTransaction(async (tx) => {
      if (!isActive && empDoc.role === 'Super Admin') {
        const users = await tx.listCollection('users');
        const remainingActiveSuperAdmins = users.filter(
          (u) =>
            u.id !== String(empDoc.uid || '') &&
            u.data.role === 'Super Admin' &&
            u.data.isActive === true
        );
        if (remainingActiveSuperAdmins.length === 0) {
          throw new HttpError(
            400,
            'Cannot deactivate the last active Super Admin account.',
            'LAST_SUPER_ADMIN_PROTECTED'
          );
        }
      }

      tx.update('employees', employeeId, {
        status: nextStatus,
        updatedAt: nowTs,
      });
      if (empDoc.uid) {
        const uid = String(empDoc.uid);
        const userDoc = await tx.get('users', uid);
        if (userDoc) {
          tx.update('users', uid, {
            isActive,
            updatedAt: nowTs,
          });
        }
        const authDoc = await tx.get('employeeAuth', uid);
        if (authDoc) {
          tx.update('employeeAuth', uid, {
            isActive,
            updatedByUid: actor.uid,
            updatedAt: nowTs,
          });
        }
      }
    });

    if (empDoc.uid) {
      await this.auth.updateUser(String(empDoc.uid), { disabled: !isActive }).catch(() => undefined);
      if (!isActive) {
        await this.auth.revokeRefreshTokens(String(empDoc.uid)).catch(() => undefined);
      }
    }

    return {
      employeeId,
      employeeCode: empDoc.employeeCode,
      status: nextStatus,
    };
  }

  /**
   * Super Admin updates employee department/designation/role/territory while strictly
   * enforcing immutability of permanent employeeCode and username.
   */
  async updateEmployeeProfile(
    employeeId: string,
    updates: {
      fullName?: string;
      phone?: string;
      role?: string;
      department?: string;
      designation?: string;
      territory?: string;
      assignedWarehouse?: string;
      geofenceLat?: number;
      geofenceLng?: number;
      geofenceRadiusM?: number;
      status?: 'Active' | 'Inactive' | 'On Leave';
      employeeCode?: string;
      username?: string;
    },
    actor: ActorContext
  ): Promise<{ employeeId: string; employeeCode: string }> {
    const empDoc = await this.store.getDoc('employees', employeeId);
    if (!empDoc) {
      throw new HttpError(404, `Employee "${employeeId}" not found.`);
    }

    if (updates.employeeCode && updates.employeeCode.trim() !== empDoc.employeeCode) {
      throw new HttpError(
        400,
        `Permanent Employee ID "${empDoc.employeeCode}" cannot be modified.`
      );
    }
    if (updates.username && empDoc.username && updates.username.trim().toUpperCase() !== empDoc.username) {
      throw new HttpError(400, `Assigned username "${empDoc.username}" cannot be modified.`);
    }

    const nextRole = updates.role ? normalizeIncomingRole(updates.role) : empDoc.role;
    const nextName = updates.fullName ? updates.fullName.trim().slice(0, 120) : empDoc.fullName;
    const nextDept = updates.department ? updates.department.trim().slice(0, 80) : empDoc.department;
    const nextDesignation =
      updates.designation !== undefined
        ? updates.designation.trim().slice(0, 80)
        : empDoc.designation || '';
    const nextStatus = updates.status || empDoc.status;
    const nowTs = this.store.serverTimestamp();

    const roleChanged = nextRole !== empDoc.role;
    const isDeactivating = nextStatus !== 'Active';

    await this.store.runTransaction(async (tx) => {
      const targetUid = empDoc.uid ? String(empDoc.uid) : '';
      const wasSuperAdmin = empDoc.role === 'Super Admin';
      const losesSuperAdmin = wasSuperAdmin && (nextRole !== 'Super Admin' || isDeactivating);

      if (losesSuperAdmin && targetUid) {
        const users = await tx.listCollection('users');
        const remainingActiveSuperAdmins = users.filter(
          (u) =>
            u.id !== targetUid &&
            u.data.role === 'Super Admin' &&
            u.data.isActive === true
        );
        if (remainingActiveSuperAdmins.length === 0) {
          throw new HttpError(
            400,
            'Cannot downgrade or deactivate the last active Super Admin account.',
            'LAST_SUPER_ADMIN_PROTECTED'
          );
        }
      }

      tx.update('employees', employeeId, {
        fullName: nextName,
        phone: updates.phone !== undefined ? updates.phone.trim().slice(0, 32) : empDoc.phone || '',
        role: nextRole,
        department: nextDept,
        designation: nextDesignation,
        territory:
          updates.territory !== undefined
            ? updates.territory.trim().slice(0, 120)
            : empDoc.territory || '',
        assignedWarehouse:
          updates.assignedWarehouse !== undefined
            ? updates.assignedWarehouse.trim().slice(0, 120)
            : empDoc.assignedWarehouse || 'Central Warehouse',
        geofenceLat: Number.isFinite(Number(updates.geofenceLat))
          ? Number(updates.geofenceLat)
          : empDoc.geofenceLat ?? 19.076,
        geofenceLng: Number.isFinite(Number(updates.geofenceLng))
          ? Number(updates.geofenceLng)
          : empDoc.geofenceLng ?? 72.8777,
        geofenceRadiusM: Number.isFinite(Number(updates.geofenceRadiusM))
          ? Math.max(50, Number(updates.geofenceRadiusM))
          : empDoc.geofenceRadiusM ?? 2500,
        status: nextStatus,
        updatedAt: nowTs,
      });

      if (targetUid) {
        const uid = targetUid;
        const userDoc = await tx.get('users', uid);
        if (userDoc) {
          tx.update('users', uid, {
            displayName: nextName,
            role: nextRole,
            department: nextDept,
            designation: nextDesignation,
            territory:
              updates.territory !== undefined
                ? updates.territory.trim().slice(0, 120)
                : userDoc.territory || '',
            phone:
              updates.phone !== undefined
                ? updates.phone.trim().slice(0, 32)
                : userDoc.phone || '',
            isActive: nextStatus === 'Active',
            updatedAt: nowTs,
          });
        }
        const authDoc = await tx.get('employeeAuth', uid);
        if (authDoc) {
          tx.update('employeeAuth', uid, {
            isActive: nextStatus === 'Active',
            updatedByUid: actor.uid,
            updatedAt: nowTs,
          });
        }
        // Keep admins/{uid} strictly synchronized with users/{uid}.role
        if (nextRole === 'Super Admin' || nextRole === 'Admin') {
          tx.set('admins', uid, {
            uid,
            email: empDoc.email || userDoc?.email || '',
            role: nextRole,
            grantedAt: nowTs,
            grantedBy: actor.uid,
          });
        } else {
          // Immediately remove stale admins/{uid} privilege record on downgrade
          tx.delete('admins', uid);
        }
      }
    });

    if (empDoc.uid) {
      await this.auth
        .updateUser(String(empDoc.uid), {
          displayName: nextName,
          disabled: isDeactivating,
        })
        .catch(() => undefined);
      if (isDeactivating || roleChanged) {
        await this.auth.revokeRefreshTokens(String(empDoc.uid)).catch(() => undefined);
      }
    }

    return {
      employeeId,
      employeeCode: empDoc.employeeCode,
    };
  }

  async getSequenceStatus(): Promise<{
    highestAssigned: number;
    nextSequence: number;
    sampleNextCode: string;
  }> {
    const [counterDoc, employees, logs] = await Promise.all([
      this.store.getDoc('counters', 'employees'),
      this.store.listCollection('employees'),
      this.store.listCollection('employeeCreationLogs'),
    ]);
    const highestAssigned = this.computeHighestGrSequence(counterDoc, employees, logs);
    const resolved = this.resolveSequenceForEmployeeInput({
      fullName: '',
      explicitRawUsername: 'AUTO',
      counterDoc,
      employees,
      creationLogs: logs,
    });
    const nextSequence = resolved.targetSequence;
    return {
      highestAssigned,
      nextSequence,
      sampleNextCode: formatPermanentEmployeeCode('XX', nextSequence),
    };
  }

  async getCreationLogs(): Promise<Array<{ id: string; [key: string]: any }>> {
    const logs = await this.store.listCollection('employeeCreationLogs');
    return logs
      .map((l): { id: string; [key: string]: any } => ({ id: l.id, ...l.data }))
      .sort((a, b) => Number(b.sequenceNumber || 0) - Number(a.sequenceNumber || 0));
  }
}
