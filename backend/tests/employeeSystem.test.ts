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

test('First-time atomic Super Admin bootstrap initializes GR-XX-001 and permanently locks duplicate bootstrap', async () => {
  const { service, collections } = createTestHarness({
    emptyState: true,
    bootstrapSetupSecret: 'SecretBoot#2026',
  });

  const before = await service.getBootstrapStatus();
  assert.equal(before.needsBootstrap, true);
  assert.equal(before.setupSecretRequired, true);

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

  // Valid bootstrap -> creates GR-VP-001 & VIKRAM@GR001 and returns custom token
  const bootstrapped = await service.bootstrapSuperAdmin({
    fullName: 'Vikram Patel',
    password: 'SuperAdmin@2026!',
    setupSecret: 'SecretBoot#2026',
  });
  assert.equal(bootstrapped.user.employeeCode, 'GR-VP-001');
  assert.equal(bootstrapped.user.username, 'VIKRAM@GR001');
  assert.equal(bootstrapped.user.role, 'Super Admin');
  assert.equal(bootstrapped.mustChangePassword, false);
  assert.ok(collections.get('settings')?.get('company'));
  assert.equal(collections.get('admins')?.get(bootstrapped.user.uid)?.role, 'Super Admin');

  // Bootstrap status must now be permanently locked
  const after = await service.getBootstrapStatus();
  assert.equal(after.needsBootstrap, false);

  // Second bootstrap attempt -> 409 Conflict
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

test('HTTP Express endpoints enforce RBAC, bootstrap routes, and reject non-Super-Admin tokens', async () => {
  const { service } = createTestHarness({ emptyState: true });
  const app = createCloudRunApp(service);
  const server = app.listen(0);
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    // 1. Bootstrap status reports true on empty state
    const status1 = (await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json()) as any;
    assert.equal(status1.needsBootstrap, true);

    // 2. Initialize Super Admin via HTTP
    const bootRes = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Vikram Patel',
        password: 'SuperAdmin@2026!',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootJson = (await bootRes.json()) as any;
    assert.equal(bootJson.user.employeeCode, 'GR-VP-001');
    assert.equal(bootJson.user.username, 'VIKRAM@GR001');

    // 3. Subsequent bootstrap blocked (409)
    const boot2Res = await fetch(`${baseUrl}/api/auth/bootstrap-super-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Attacker',
        password: 'Attacker@2026!',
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

    // 5. Super Admin creates Manish Sharma (sequence 002 because Super Admin took 001 in fresh empty bootstrap)
    const createRes = await fetch(`${baseUrl}/api/admin/employees`, {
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
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as any;
    assert.equal(createdJson.employeeCode, 'GR-MS-002');
    assert.equal(createdJson.username, 'MANISH@GR002');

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

    for (const nonSuperUid of [createdJson.uid, regularAdmin.uid]) {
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
        `${baseUrl}/api/admin/employees/${createdJson.employeeId}/reset-password`,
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
