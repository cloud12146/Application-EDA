import assert from 'node:assert/strict';
import test from 'node:test';
import { AddressInfo } from 'node:net';
import {
  extractCompanyInitials,
  formatPermanentEmployeeCode,
  generateCompanyUsername,
  normalizeCompanyUsername,
  parseGrSequenceNumber,
} from '../src/employeeIdGenerator.js';
import {
  AuthBackend,
  AuthUserRecord,
  DecodedToken,
  EmployeeService,
  HttpError,
  StoreBackend,
  StoreTransaction,
} from '../src/employeeService.js';
import {
  generateTemporaryPassword,
  hashPasswordScrypt,
  validateStrongPassword,
  verifyPasswordScrypt,
} from '../src/passwordCrypto.js';
import { createCloudRunApp } from '../src/server.js';

/**
 * Transactional in-memory Firestore + Auth test harness using the exact EmployeeService
 * business logic, concurrency mutex serialization, and scrypt hashing.
 */
function createTestHarness(options?: {
  failTransactionOnName?: string;
  emptyState?: boolean;
  bootstrapSetupSecret?: string;
}) {
  const collections = new Map<string, Map<string, Record<string, any>>>();
  const authUsers = new Map<string, AuthUserRecord & { revokedAt?: number }>();
  let uidCounter = 1;
  let txQueue = Promise.resolve();

  const ensureCol = (name: string) => {
    let col = collections.get(name);
    if (!col) {
      col = new Map();
      collections.set(name, col);
    }
    return col;
  };

  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

  const superAdminUid = 'super_admin_uid_1';

  if (!options?.emptyState) {
    // Seed existing Super Admin & legacy GLC-001 employee record (no hardcoded personal Gmail)
    authUsers.set(superAdminUid, {
      uid: superAdminUid,
      email: 'admin@gr001.internal.glacetor.local',
      displayName: 'Company Super Admin',
      emailVerified: true,
      disabled: false,
    });
    ensureCol('settings').set('company', {
      companyName: 'Glacetor Remedies Pvt. Ltd.',
      ownerUid: superAdminUid,
      ownerEmail: 'admin@gr001.internal.glacetor.local',
      officeLat: 19.076,
      officeLng: 72.8777,
      officeRadiusM: 500,
    });
    ensureCol('admins').set(superAdminUid, {
      uid: superAdminUid,
      email: 'admin@gr001.internal.glacetor.local',
      role: 'Super Admin',
    });
    ensureCol('users').set(superAdminUid, {
      uid: superAdminUid,
      email: 'admin@gr001.internal.glacetor.local',
      username: 'ADMIN@GR001',
      displayName: 'Company Super Admin',
      role: 'Super Admin',
      isActive: true,
      authMethod: 'internal_username',
    });
    ensureCol('employees').set(`emp_${superAdminUid}`, {
      id: `emp_${superAdminUid}`,
      uid: superAdminUid,
      employeeCode: 'GLC-001',
      username: 'ADMIN@GR001',
      fullName: 'Company Super Admin',
      email: 'admin@gr001.internal.glacetor.local',
      role: 'Super Admin',
      department: 'Executive Administration',
      status: 'Active',
      authMethod: 'internal_username',
    });
  }

  const store: StoreBackend = {
    serverTimestamp: () => new Date().toISOString(),
    async getDoc(col, id) {
      const doc = ensureCol(col).get(id);
      return doc ? clone(doc) : null;
    },
    async listCollection(col) {
      return Array.from(ensureCol(col).entries()).map(([id, data]) => ({
        id,
        data: clone(data),
      }));
    },
    async setDoc(col, id, data) {
      ensureCol(col).set(id, clone(data));
    },
    async updateDoc(col, id, data) {
      const existing = ensureCol(col).get(id);
      if (!existing) throw new Error(`Missing doc ${col}/${id}`);
      ensureCol(col).set(id, { ...existing, ...clone(data) });
    },
    async runTransaction<T>(fn: (tx: StoreTransaction) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => {
        const stagedSets: Array<{ col: string; id: string; data: Record<string, any> }> = [];
        const stagedUpdates: Array<{ col: string; id: string; data: Record<string, any> }> = [];
        const stagedDeletes: Array<{ col: string; id: string }> = [];

        const tx: StoreTransaction = {
          async get(col, id) {
            const doc = ensureCol(col).get(id);
            return doc ? clone(doc) : null;
          },
          async listCollection(col) {
            return Array.from(ensureCol(col).entries()).map(([id, data]) => ({
              id,
              data: clone(data),
            }));
          },
          set(col, id, data) {
            stagedSets.push({ col, id, data: clone(data) });
          },
          update(col, id, data) {
            stagedUpdates.push({ col, id, data: clone(data) });
          },
          delete(col, id) {
            stagedDeletes.push({ col, id });
          },
        };

        const result = await fn(tx);

        if (
          options?.failTransactionOnName &&
          stagedSets.some(
            (s) => s.col === 'employees' && s.data.fullName === options.failTransactionOnName
          )
        ) {
          throw new Error('Simulated Firestore transaction failure before commit');
        }

        for (const s of stagedSets) {
          ensureCol(s.col).set(s.id, s.data);
        }
        for (const u of stagedUpdates) {
          const existing = ensureCol(u.col).get(u.id);
          if (!existing) throw new Error(`Missing doc ${u.col}/${u.id}`);
          ensureCol(u.col).set(u.id, { ...existing, ...u.data });
        }
        for (const d of stagedDeletes) {
          ensureCol(d.col).delete(d.id);
        }
        return result;
      });
      txQueue = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };

  const auth: AuthBackend = {
    async createUser(params) {
      for (const existing of authUsers.values()) {
        if (existing.email === params.email) {
          const err: any = new Error('Email already exists');
          err.code = 'auth/email-already-exists';
          throw err;
        }
      }
      const uid = `uid_${uidCounter++}`;
      const record: AuthUserRecord = {
        uid,
        email: params.email,
        displayName: params.displayName,
        emailVerified: params.emailVerified,
        disabled: params.disabled,
      };
      authUsers.set(uid, record);
      return clone(record);
    },
    async getUserByEmail(email) {
      for (const user of authUsers.values()) {
        if (user.email === email) return clone(user);
      }
      return null;
    },
    async updateUser(uid, params) {
      const user = authUsers.get(uid);
      if (!user) throw new Error(`User ${uid} not found`);
      authUsers.set(uid, { ...user, ...params });
    },
    async deleteUser(uid) {
      authUsers.delete(uid);
    },
    async revokeRefreshTokens(uid) {
      const user = authUsers.get(uid);
      if (user) user.revokedAt = Date.now();
    },
    async createCustomToken(uid, claims) {
      return `custom-token:${uid}:${JSON.stringify(claims || {})}`;
    },
    async verifyIdToken(idToken) {
      if (idToken === 'super-admin-token' && authUsers.has(superAdminUid)) {
        const res: DecodedToken = {
          uid: superAdminUid,
          email: 'admin@gr001.internal.glacetor.local',
          email_verified: true,
        };
        return res;
      }
      if (idToken.startsWith('user-token:')) {
        const uid = idToken.slice('user-token:'.length);
        const u = authUsers.get(uid);
        if (!u) throw new Error('Invalid token');
        return {
          uid: u.uid,
          email: u.email,
          email_verified: u.emailVerified,
        };
      }
      throw new Error('Invalid token');
    },
  };

  const service = new EmployeeService(store, auth, {
    bootstrapSetupSecret: options?.bootstrapSetupSecret,
  });
  return { service, store, auth, collections, authUsers, superAdminUid };
}

test('ID extraction, GR-XX-NNN formatting, and NAME@GRNNN username rules', () => {
  assert.equal(extractCompanyInitials('Manish Sharma'), 'MS');
  assert.equal(extractCompanyInitials('Deepak Kushwah'), 'DK');
  assert.equal(extractCompanyInitials('  anita   ramesh   patel '), 'AP');
  assert.equal(formatPermanentEmployeeCode('MS', 1), 'GR-MS-001');
  assert.equal(formatPermanentEmployeeCode('DK', 2), 'GR-DK-002');
  assert.equal(formatPermanentEmployeeCode('RK', 3), 'GR-RK-003');
  assert.equal(generateCompanyUsername('Manish Sharma', 1), 'MANISH@GR001');
  assert.equal(generateCompanyUsername('Deepak Kushwah', 2), 'DEEPAK@GR002');
  assert.equal(generateCompanyUsername('Rohan Verma', 3), 'ROHAN@GR003');
  assert.equal(normalizeCompanyUsername('manish@gr001').displayUsername, 'MANISH@GR001');
  assert.throws(() => normalizeCompanyUsername('baduser@gmail.com'));
  assert.equal(parseGrSequenceNumber('GLC-001'), null);
  assert.equal(parseGrSequenceNumber('GR-MS-001'), 1);
  assert.equal(parseGrSequenceNumber('GR-DK-002'), 2);
});

test('scrypt hashing, constant-time verification, and password strength enforcement', () => {
  const temp = generateTemporaryPassword(12);
  assert.equal(validateStrongPassword(temp), null);

  const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(temp);
  assert.equal(hashAlgorithm, 'scrypt');
  assert.notEqual(passwordHash, temp);
  assert.equal(verifyPasswordScrypt(temp, passwordHash, passwordSalt), true);
  assert.equal(verifyPasswordScrypt('WrongPass1!', passwordHash, passwordSalt), false);
  assert.notEqual(validateStrongPassword('weak'), null);
});

test('Mandatory BOOTSTRAP_SETUP_SECRET fails closed when missing/wrong and allows one-time GLC-001/@GR000 bootstrap', async () => {
  // 1. Server configured WITHOUT BOOTSTRAP_SETUP_SECRET must fail closed (503)
  const previousEnvSecret = process.env.BOOTSTRAP_SETUP_SECRET;
  delete process.env.BOOTSTRAP_SETUP_SECRET;
  try {
    const unconfigured = createTestHarness({ emptyState: true });
    const unconfiguredStatus = await unconfigured.service.getBootstrapStatus();
    assert.equal(unconfiguredStatus.needsBootstrap, true);
    assert.equal(unconfiguredStatus.setupSecretRequired, true);
    assert.equal(unconfiguredStatus.bootstrapConfigured, false);

    await assert.rejects(
      () =>
        unconfigured.service.bootstrapSuperAdmin({
          fullName: 'Vikram Patel',
          password: 'SuperAdmin@2026!',
        }),
      (err: any) =>
        err instanceof HttpError &&
        err.status === 503 &&
        err.code === 'BOOTSTRAP_SECRET_NOT_CONFIGURED'
    );
  } finally {
    if (previousEnvSecret !== undefined) {
      process.env.BOOTSTRAP_SETUP_SECRET = previousEnvSecret;
    }
  }

  // 2. Server configured WITH BOOTSTRAP_SETUP_SECRET enforces secret & preserves 001/002
  const { service, collections } = createTestHarness({
    emptyState: true,
    bootstrapSetupSecret: 'SecretBoot#2026',
  });

  const before = await service.getBootstrapStatus();
  assert.equal(before.needsBootstrap, true);
  assert.equal(before.setupSecretRequired, true);
  assert.equal(before.bootstrapConfigured, true);

  // Missing client setup secret -> 403
  await assert.rejects(
    () =>
      service.bootstrapSuperAdmin({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
      }),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  // Wrong setup secret -> 403
  await assert.rejects(
    () =>
      service.bootstrapSuperAdmin({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
        setupSecret: 'wrong-secret',
      }),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  // Explicit @GR001 / @GR002 username on bootstrap must be rejected -> 400
  await assert.rejects(
    () =>
      service.bootstrapSuperAdmin({
        fullName: 'Vikram Patel',
        username: 'VIKRAM@GR001',
        password: 'SuperAdmin@2026!',
        setupSecret: 'SecretBoot#2026',
      }),
    (err: any) =>
      err instanceof HttpError && err.status === 400 && err.code === 'RESERVED_SEQUENCE_CONFLICT'
  );

  // Valid bootstrap -> creates GLC-001 & VIKRAM@GR000 without consuming 001/002
  const bootstrapped = await service.bootstrapSuperAdmin({
    fullName: 'Vikram Patel',
    password: 'SuperAdmin@2026!',
    setupSecret: 'SecretBoot#2026',
  });
  assert.equal(bootstrapped.user.employeeCode, 'GLC-001');
  assert.equal(bootstrapped.user.username, 'VIKRAM@GR000');
  assert.equal(bootstrapped.user.role, 'Super Admin');
  assert.equal(bootstrapped.mustChangePassword, false);
  assert.ok(collections.get('settings')?.get('company'));
  assert.equal(collections.get('admins')?.get(bootstrapped.user.uid)?.role, 'Super Admin');
  assert.equal(collections.get('counters')?.get('employees')?.highestAssigned, 0);
  assert.equal(collections.get('counters')?.get('employees')?.nextSequence, 1);

  // Bootstrap status must now be permanently locked
  const after = await service.getBootstrapStatus();
  assert.equal(after.needsBootstrap, false);

  // Already-used secret attempt -> 409 Conflict
  await assert.rejects(
    () =>
      service.bootstrapSuperAdmin({
        fullName: 'Attacker Admin',
        password: 'Attacker@2026!',
        setupSecret: 'SecretBoot#2026',
      }),
    (err: any) => err instanceof HttpError && err.status === 409
  );
});

test('Auto NAME@GRNNN generation, all 8 production roles, global sequence, and non-reuse', async () => {
  const { service, collections, superAdminUid } = createTestHarness();
  const actor = {
    uid: superAdminUid,
    email: 'admin@gr001.internal.glacetor.local',
    username: 'ADMIN@GR001',
    displayName: 'Super Admin',
  };

  // 1. Manish Sharma (auto username omitted -> MANISH@GR001)
  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      designation: 'Marketing Executive',
      department: 'Marketing',
      role: 'ME',
      expectedEmployeeCode: 'GR-MS-001',
    },
    actor
  );
  assert.equal(manish.employeeCode, 'GR-MS-001');
  assert.equal(manish.username, 'MANISH@GR001');
  assert.equal(manish.role, 'Marketing Executive (ME)');

  // 2. Deepak Kushwah -> GR-DK-002 / DEEPAK@GR002
  const deepak = await service.createEmployeeAtomic(
    {
      fullName: 'Deepak Kushwah',
      designation: 'Marketing Executive',
      department: 'Marketing',
      role: 'ME',
      expectedEmployeeCode: 'GR-DK-002',
    },
    actor
  );
  assert.equal(deepak.employeeCode, 'GR-DK-002');
  assert.equal(deepak.username, 'DEEPAK@GR002');

  // Super Admin GLC-001 preserved intact
  const glcAdmin = collections.get('employees')?.get(`emp_${superAdminUid}`);
  assert.equal(glcAdmin?.employeeCode, 'GLC-001');

  // Verify remaining roles (ZSM, RSM, ASM, Stock Manager, Distributor, Admin) auto-generate GR-XX-NNN & NAME@GRNNN
  const roleCases = [
    { fullName: 'Rohan Verma', role: 'ZSM', expectedRole: 'Zonal Sales Manager (ZSM)' },
    { fullName: 'Suresh Iyer', role: 'RSM', expectedRole: 'Regional Sales Manager (RSM)' },
    { fullName: 'Kavita Menon', role: 'ASM', expectedRole: 'Area Sales Manager (ASM)' },
    { fullName: 'Nitin Joshi', role: 'Stock Manager', expectedRole: 'Stock Manager' },
    { fullName: 'Rajesh Distributors', role: 'Distributor', expectedRole: 'Distributor' },
    { fullName: 'Pooja Deshpande', role: 'Admin', expectedRole: 'Admin' },
  ];

  for (let i = 0; i < roleCases.length; i++) {
    const c = roleCases[i];
    const seq = String(i + 3).padStart(3, '0');
    const created = await service.createEmployeeAtomic(
      {
        fullName: c.fullName,
        role: c.role,
      },
      actor
    );
    assert.equal(created.role, c.expectedRole);
    assert.ok(created.employeeCode.endsWith(`-${seq}`));
    assert.ok(created.username.endsWith(`@GR${seq}`));
  }

  // Unsupported role like 'Pending' must fail validation (400)
  await assert.rejects(
    () =>
      service.createEmployeeAtomic(
        {
          fullName: 'Pending Person',
          role: 'Pending',
        },
        actor
      ),
    (err: any) => err instanceof HttpError && err.status === 400
  );

  // Concurrent auto-generation (6 parallel creations) -> zero duplicate numbers or usernames
  const batch = await Promise.all(
    Array.from({ length: 6 }, (_, idx) =>
      service.createEmployeeAtomic(
        {
          fullName: `Alpha${idx} Kumar`,
          role: 'ME',
          department: idx % 2 === 0 ? 'Marketing' : 'Central Warehouse',
        },
        actor
      )
    )
  );
  const seqNums = batch.map((b) => parseGrSequenceNumber(b.employeeCode)).sort((a, b) => a! - b!);
  assert.deepEqual(seqNums, [9, 10, 11, 12, 13, 14]);
  assert.ok(batch.every((b) => /^[A-Z0-9]+@GR\d{3,}$/.test(b.username)));

  // Deactivate & delete record #9 -> next ID must be 015, NEVER reusing 009
  const targetNinth = batch.find((b) => b.sequenceNumber === 9)!;
  await service.setEmployeeStatus(targetNinth.employeeId, 'Inactive', actor);
  collections.get('employees')?.delete(targetNinth.employeeId);

  const fifteenth = await service.createEmployeeAtomic(
    {
      fullName: 'Priya Nair',
      role: 'ME',
    },
    actor
  );
  assert.equal(fifteenth.employeeCode, 'GR-PN-015');
  assert.equal(fifteenth.username, 'PRIYA@GR015');
});

test('Reserved GR-MS-001 & GR-DK-002 slots remain protected even if another employee is created first or deleted', async () => {
  const { service, collections } = createTestHarness({
    emptyState: true,
    bootstrapSetupSecret: 'SecretBoot#2026',
  });

  const boot = await service.bootstrapSuperAdmin({
    fullName: 'Vikram Patel',
    password: 'SuperAdmin@2026!',
    setupSecret: 'SecretBoot#2026',
  });
  const actor = {
    uid: boot.user.uid,
    email: 'vikram@gr000.internal.glacetor.local',
    username: boot.user.username,
    displayName: boot.user.displayName,
  };

  // Creating an unrelated employee BEFORE Manish/Deepak must skip reserved 001 & 002 -> gets 003
  const rohan = await service.createEmployeeAtomic(
    {
      fullName: 'Rohan Verma',
      role: 'ZSM',
    },
    actor
  );
  assert.equal(rohan.employeeCode, 'GR-RV-003');
  assert.equal(rohan.username, 'ROHAN@GR003');

  // Trying to hijack MANISH@GR001 for another name must fail with 409
  await assert.rejects(
    () =>
      service.createEmployeeAtomic(
        {
          fullName: 'Other Person',
          username: 'MANISH@GR001',
          role: 'ME',
        },
        actor
      ),
    (err: any) => err instanceof HttpError && err.status === 409
  );

  // Now creating Manish Sharma & Deepak Kushwah still assigns GR-MS-001 & GR-DK-002
  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      role: 'ME',
      department: 'Marketing',
    },
    actor
  );
  assert.equal(manish.employeeCode, 'GR-MS-001');
  assert.equal(manish.username, 'MANISH@GR001');

  const deepak = await service.createEmployeeAtomic(
    {
      fullName: 'Deepak Kushwah',
      role: 'ME',
      department: 'Marketing',
    },
    actor
  );
  assert.equal(deepak.employeeCode, 'GR-DK-002');
  assert.equal(deepak.username, 'DEEPAK@GR002');

  // Next hire continues safely from 004 without counter regression
  const fourth = await service.createEmployeeAtomic(
    {
      fullName: 'Suresh Iyer',
      role: 'RSM',
    },
    actor
  );
  assert.equal(fourth.employeeCode, 'GR-SI-004');
  assert.equal(fourth.username, 'SURESH@GR004');

  // Deleting Manish's employee doc must NEVER allow reusing GR-MS-001 / 001
  collections.get('employees')?.delete(manish.employeeId);
  const fifth = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      role: 'ME',
    },
    actor
  );
  assert.equal(fifth.employeeCode, 'GR-MS-005');
  assert.equal(fifth.username, 'MANISH@GR005');
});

test('Failed creation rolls back Auth user and never consumes a sequence number', async () => {
  const { service, authUsers, superAdminUid } = createTestHarness({
    failTransactionOnName: 'Broken Transaction',
  });
  const actor = { uid: superAdminUid, email: 'admin@gr001.internal.glacetor.local' };

  const initialAuthCount = authUsers.size;

  await assert.rejects(() =>
    service.createEmployeeAtomic(
      {
        fullName: 'Broken Transaction',
        username: 'BROKEN@GR001',
        role: 'ME',
      },
      actor
    )
  );

  assert.equal(authUsers.size, initialAuthCount);

  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      username: 'MANISH@GR001',
      role: 'ME',
    },
    actor
  );
  assert.equal(manish.employeeCode, 'GR-MS-001');
});

test('Username login, 5-attempt lockout, first-login forced password change, and Super Admin reset', async () => {
  const { service, collections, superAdminUid } = createTestHarness();
  const actor = { uid: superAdminUid, email: 'admin@gr001.internal.glacetor.local' };

  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      username: 'MANISH@GR001',
      role: 'ME',
      department: 'Marketing',
    },
    actor
  );

  const storedAuth = collections.get('employeeAuth')?.get(manish.uid);
  assert.ok(storedAuth?.passwordHash.startsWith('scrypt$'));
  assert.notEqual(storedAuth?.passwordHash, manish.temporaryPassword);

  // 5 consecutive wrong password attempts lock account for 15 minutes (429 on 6th)
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => service.loginWithUsernamePassword('MANISH@GR001', 'WrongPass@123!'),
      (err: any) => err instanceof HttpError && err.status === 401
    );
  }
  await assert.rejects(
    () => service.loginWithUsernamePassword('MANISH@GR001', manish.temporaryPassword),
    (err: any) => err instanceof HttpError && err.status === 429
  );

  // Super Admin password reset clears lockout and issues new temporary password
  const reset1 = await service.adminResetPassword(manish.employeeId, undefined, actor);
  const login1 = await service.loginWithUsernamePassword('manish@gr001', reset1.temporaryPassword);
  assert.equal(login1.mustChangePassword, true);
  assert.equal(login1.user.employeeCode, 'GR-MS-001');

  // Employee completes forced first-login password change
  await service.changeFirstLoginPassword({
    authHeader: `Bearer user-token:${manish.uid}`,
    currentPassword: reset1.temporaryPassword,
    newPassword: 'Glacetor@2026New!',
  });

  // Subsequent self-change MUST be blocked (403) — only Super Admin resets passwords
  await assert.rejects(
    () =>
      service.changeFirstLoginPassword({
        authHeader: `Bearer user-token:${manish.uid}`,
        currentPassword: 'Glacetor@2026New!',
        newPassword: 'Another@Password99',
      }),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  const login2 = await service.loginWithUsernamePassword('MANISH@GR001', 'Glacetor@2026New!');
  assert.equal(login2.mustChangePassword, false);

  // Deactivated employee cannot log in
  await service.setEmployeeStatus(manish.employeeId, 'Inactive', actor);
  await assert.rejects(
    () => service.loginWithUsernamePassword('MANISH@GR001', 'Glacetor@2026New!'),
    (err: any) => err instanceof HttpError && err.status === 403
  );
});

test('HTTP Express endpoints enforce bootstrap secret, reserved initial IDs, RBAC, and CORS allowlist', async () => {
  const { service } = createTestHarness({
    emptyState: true,
    bootstrapSetupSecret: 'HttpBootSecret#2026',
  });
  const app = createCloudRunApp(service, {
    allowedOrigins: ['https://custom-portal.glacetorremedies.co.in'],
  });
  const server = app.listen(0);
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 0. CORS preflight & actual request checks for allowed vs disallowed origins
    const allowedOriginsToTest = [
      'https://app.glacetorremedies.co.in',
      'https://ethereal-anthem-x53bd.web.app',
      'https://localhost',
      'capacitor://localhost',
      'http://localhost:3000',
      'https://custom-portal.glacetorremedies.co.in',
    ];

    for (const origin of allowedOriginsToTest) {
      const preflight = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, Authorization',
        },
      });
      assert.equal(preflight.status, 204, `Expected 204 preflight for ${origin}`);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.match(preflight.headers.get('vary') || '', /Origin/i);

      const actual = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: origin },
      });
      assert.equal(actual.status, 200, `Expected 200 actual request for ${origin}`);
      assert.equal(actual.headers.get('access-control-allow-origin'), origin);
    }

    const disallowedOriginsToTest = [
      'https://evil.example',
      'https://attacker.run.app',
      'http://app.glacetorremedies.co.in',
    ];
    for (const badOrigin of disallowedOriginsToTest) {
      const badPreflight = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
        method: 'OPTIONS',
        headers: {
          Origin: badOrigin,
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(badPreflight.status, 403, `Expected 403 preflight for ${badOrigin}`);
      assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);

      const badActual = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: badOrigin },
      });
      assert.equal(badActual.status, 403, `Expected 403 actual request for ${badOrigin}`);
      assert.equal(badActual.headers.get('access-control-allow-origin'), null);
    }

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    // 1. Bootstrap status reports true and configured on empty state
    const status1 = (await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json()) as any;
    assert.equal(status1.needsBootstrap, true);
    assert.equal(status1.setupSecretRequired, true);
    assert.equal(status1.bootstrapConfigured, true);

    // 1b. Missing or wrong setupSecret over HTTP -> 403
    const missingSecretBoot = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
      }),
    });
    assert.equal(missingSecretBoot.status, 403);

    const wrongSecretBoot = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
        setupSecret: 'wrong-secret',
      }),
    });
    assert.equal(wrongSecretBoot.status, 403);

    // 2. Initialize Super Admin via HTTP -> GLC-001 & VIKRAM@GR000
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.glacetorremedies.co.in',
      },
      body: JSON.stringify({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
        setupSecret: 'HttpBootSecret#2026',
      }),
    });
    assert.equal(bootRes.status, 201);
    assert.equal(
      bootRes.headers.get('access-control-allow-origin'),
      'https://app.glacetorremedies.co.in'
    );
    const bootJson = (await bootRes.json()) as any;
    assert.equal(bootJson.user.employeeCode, 'GLC-001');
    assert.equal(bootJson.user.username, 'VIKRAM@GR000');

    // 3. Subsequent bootstrap with already-used secret blocked (409)
    const boot2Res = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Attacker',
        password: 'Attacker@2026!',
        setupSecret: 'HttpBootSecret#2026',
      }),
    });
    assert.equal(boot2Res.status, 409);

    // 4. Unauthenticated create -> 401
    const unauthRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Test User', role: 'ME' }),
    });
    assert.equal(unauthRes.status, 401);

    // 5. Super Admin creates Manish Sharma (GR-MS-001 / MANISH@GR001) & Deepak Kushwah (GR-DK-002 / DEEPAK@GR002)
    const createManishRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer user-token:${bootJson.user.uid}`,
      },
      body: JSON.stringify({
        fullName: 'Manish Sharma',
        role: 'ME',
        department: 'Marketing',
        designation: 'Marketing Executive',
      }),
    });
    assert.equal(createManishRes.status, 201);
    const manishJson = (await createManishRes.json()) as any;
    assert.equal(manishJson.employeeCode, 'GR-MS-001');
    assert.equal(manishJson.username, 'MANISH@GR001');

    const createDeepakRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer user-token:${bootJson.user.uid}`,
      },
      body: JSON.stringify({
        fullName: 'Deepak Kushwah',
        role: 'ME',
        department: 'Marketing',
        designation: 'Marketing Executive',
      }),
    });
    assert.equal(createDeepakRes.status, 201);
    const deepakJson = (await createDeepakRes.json()) as any;
    assert.equal(deepakJson.employeeCode, 'GR-DK-002');
    assert.equal(deepakJson.username, 'DEEPAK@GR002');

    // 6. Admin role (non-Super Admin) & ME token trying to access Super Admin endpoints -> 403 Forbidden
    const adminCreateRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer user-token:${bootJson.user.uid}`,
      },
      body: JSON.stringify({ fullName: 'Regular Admin', role: 'Admin' }),
    });
    assert.equal(adminCreateRes.status, 201);
    const regularAdmin = (await adminCreateRes.json()) as any;
    assert.equal(regularAdmin.employeeCode, 'GR-RA-003');
    assert.equal(regularAdmin.username, 'REGULAR@GR003');

    for (const nonSuperUid of [manishJson.uid, regularAdmin.uid]) {
      const blockedCreate = await fetch(`${baseUrl}/api/admin/employees`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer user-token:${nonSuperUid}`,
        },
        body: JSON.stringify({ fullName: 'Blocked Rep', role: 'ME' }),
      });
      assert.equal(blockedCreate.status, 403);

      const blockedLogs = await fetch(`${baseUrl}/api/admin/employee-creation-logs`, {
        headers: { Authorization: `Bearer user-token:${nonSuperUid}` },
      });
      assert.equal(blockedLogs.status, 403);

      const blockedReset = await fetch(
        `${baseUrl}/api/admin/employees/${manishJson.employeeId}/reset-password`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer user-token:${nonSuperUid}` },
        }
      );
      assert.equal(blockedReset.status, 403);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Security regression: role downgrade revokes admins/{uid} & tokens, stale admins doc rejected, last Super Admin protected', async () => {
  const { service, collections, authUsers, superAdminUid } = createTestHarness();
  const rootActor = { uid: superAdminUid, email: 'admin@gr001.internal.glacetor.local' };

  // 1. Last active Super Admin cannot be downgraded or deactivated
  await assert.rejects(
    () =>
      service.updateEmployeeProfile(
        `emp_${superAdminUid}`,
        { role: 'Marketing Executive (ME)' },
        rootActor
      ),
    (err: any) =>
      err instanceof HttpError && err.status === 400 && err.code === 'LAST_SUPER_ADMIN_PROTECTED'
  );
  await assert.rejects(
    () =>
      service.setEmployeeStatus(`emp_${superAdminUid}`, 'Inactive', {
        uid: 'other_super_admin_actor',
        email: 'other@gr000.internal.glacetor.local',
      }),
    (err: any) =>
      err instanceof HttpError && err.status === 400 && err.code === 'LAST_SUPER_ADMIN_PROTECTED'
  );

  // 2. Promote ME -> Admin -> Super Admin -> Admin -> ME
  const emp = await service.createEmployeeAtomic(
    { fullName: 'Manish Sharma', role: 'ME' },
    rootActor
  );
  assert.equal(collections.get('admins')?.get(emp.uid), undefined);

  await service.updateEmployeeProfile(emp.employeeId, { role: 'Admin' }, rootActor);
  assert.equal(collections.get('admins')?.get(emp.uid)?.role, 'Admin');
  await assert.rejects(
    () => service.verifySuperAdminBearer(`Bearer user-token:${emp.uid}`),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  const revokedBeforeUpgrade = authUsers.get(emp.uid)?.revokedAt || 0;
  await service.updateEmployeeProfile(emp.employeeId, { role: 'Super Admin' }, rootActor);
  assert.equal(collections.get('admins')?.get(emp.uid)?.role, 'Super Admin');
  assert.ok((authUsers.get(emp.uid)?.revokedAt || 0) >= revokedBeforeUpgrade);
  const verified = await service.verifySuperAdminBearer(`Bearer user-token:${emp.uid}`);
  assert.equal(verified.uid, emp.uid);

  // Downgrade Super Admin -> Admin: loses Super Admin access immediately
  await service.updateEmployeeProfile(emp.employeeId, { role: 'Admin' }, rootActor);
  assert.equal(collections.get('admins')?.get(emp.uid)?.role, 'Admin');
  await assert.rejects(
    () => service.verifySuperAdminBearer(`Bearer user-token:${emp.uid}`),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  // Downgrade Admin -> ME: admins/{uid} MUST be deleted atomically
  await service.updateEmployeeProfile(emp.employeeId, { role: 'ME' }, rootActor);
  assert.equal(collections.get('admins')?.get(emp.uid), undefined);

  // 3. Stale admins/{uid} with role 'Super Admin' MUST NOT grant access if users/{uid} is downgraded or deleted
  collections.get('admins')?.set(emp.uid, {
    uid: emp.uid,
    email: 'manish@gr001.internal.glacetor.local',
    role: 'Super Admin',
  });
  await assert.rejects(
    () => service.verifySuperAdminBearer(`Bearer user-token:${emp.uid}`),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  collections.get('users')?.delete(emp.uid);
  await assert.rejects(
    () => service.verifySuperAdminBearer(`Bearer user-token:${emp.uid}`),
    (err: any) => err instanceof HttpError && err.status === 403
  );
});

test('Security regression: deactivated account does not enumerate via wrong password', async () => {
  const { service, superAdminUid } = createTestHarness();
  const actor = { uid: superAdminUid, email: 'admin@gr001.internal.glacetor.local' };

  const emp = await service.createEmployeeAtomic(
    { fullName: 'Manish Sharma', role: 'ME' },
    actor
  );
  await service.setEmployeeStatus(emp.employeeId, 'Inactive', actor);

  // Wrong password on deactivated account must return generic 401 (never reveal deactivation!)
  await assert.rejects(
    () => service.loginWithUsernamePassword('MANISH@GR001', 'WrongPass@2026!'),
    (err: any) => err instanceof HttpError && err.status === 401
  );

  // Correct password on deactivated account returns 403
  await assert.rejects(
    () => service.loginWithUsernamePassword('MANISH@GR001', emp.temporaryPassword),
    (err: any) => err instanceof HttpError && err.status === 403
  );
});

test('Security regression: spoofed X-Forwarded-For cannot bypass rate limiter and 500 errors stay generic', async () => {
  const { service, store } = createTestHarness({
    emptyState: true,
    bootstrapSetupSecret: 'RateLimitSecret#2026',
  });
  const app = createCloudRunApp(service);
  const server = app.listen(0);
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Spoofing a different X-Forwarded-For on every attempt MUST still hit 429 on bootstrapLimiter (max 10)
    const statuses: number[] = [];
    for (let i = 1; i <= 12; i++) {
      const res = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i}, 127.0.0.1`,
        },
        body: JSON.stringify({
          fullName: 'Probe User',
          password: 'WrongPassword@2026!',
          setupSecret: 'wrong',
        }),
      });
      statuses.push(res.status);
    }
    assert.ok(
      statuses.includes(429),
      `Expected rate limit 429 even with spoofed X-Forwarded-For headers, got: ${statuses.join(',')}`
    );

    // 2. Unexpected internal error MUST return generic 500 without leaking raw internal message
    const originalGetDoc = store.getDoc.bind(store);
    store.getDoc = async () => {
      throw new Error('SECRET_INTERNAL_DATABASE_DETAILS_XYZ');
    };
    const errRes = await fetch(`${baseUrl}/api/auth/bootstrap-status`);
    assert.equal(errRes.status, 500);
    const errBody = (await errRes.json()) as { error?: string };
    assert.equal(errBody.error, 'Internal server error.');
    assert.ok(!String(errBody.error).includes('SECRET_INTERNAL_DATABASE_DETAILS_XYZ'));
    store.getDoc = originalGetDoc;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
