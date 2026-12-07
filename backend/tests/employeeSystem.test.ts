import assert from 'node:assert/strict';
import test from 'node:test';
import { AddressInfo } from 'node:net';
import {
  extractCompanyInitials,
  formatPermanentEmployeeCode,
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
function createTestHarness(options?: { failTransactionOnName?: string }) {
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

  // Seed existing Super Admin dp7037506@gmail.com & GLC-001 so preservation is verified
  const superAdminUid = 'super_admin_uid_1';
  authUsers.set(superAdminUid, {
    uid: superAdminUid,
    email: 'dp7037506@gmail.com',
    displayName: 'Company Super Admin',
    emailVerified: true,
    disabled: false,
  });
  ensureCol('admins').set(superAdminUid, {
    uid: superAdminUid,
    email: 'dp7037506@gmail.com',
    role: 'Super Admin',
  });
  ensureCol('users').set(superAdminUid, {
    uid: superAdminUid,
    email: 'dp7037506@gmail.com',
    displayName: 'Company Super Admin',
    role: 'Super Admin',
    isActive: true,
  });
  ensureCol('employees').set(`emp_${superAdminUid}`, {
    id: `emp_${superAdminUid}`,
    uid: superAdminUid,
    employeeCode: 'GLC-001',
    fullName: 'Company Super Admin',
    email: 'dp7037506@gmail.com',
    role: 'Super Admin',
    department: 'Executive Administration',
    status: 'Active',
  });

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
        // Snapshot isolation copy-on-write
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
      if (idToken === 'super-admin-token') {
        const res: DecodedToken = {
          uid: superAdminUid,
          email: 'dp7037506@gmail.com',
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

  const service = new EmployeeService(store, auth);
  return { service, store, auth, collections, authUsers, superAdminUid };
}

test('ID extraction & formatting rules strictly follow GR-XX-NNN', () => {
  assert.equal(extractCompanyInitials('Manish Sharma'), 'MS');
  assert.equal(extractCompanyInitials('Deepak Kushwah'), 'DK');
  assert.equal(extractCompanyInitials('  anita   ramesh   patel '), 'AP');
  assert.equal(formatPermanentEmployeeCode('MS', 1), 'GR-MS-001');
  assert.equal(formatPermanentEmployeeCode('DK', 2), 'GR-DK-002');
  assert.equal(formatPermanentEmployeeCode('RK', 3), 'GR-RK-003');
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

test('Initial employee accounts, sequential global IDs, concurrency safety, and non-reuse', async () => {
  const { service, collections, superAdminUid } = createTestHarness();
  const actor = { uid: superAdminUid, email: 'dp7037506@gmail.com', displayName: 'Super Admin' };

  // 1. Manish Sharma -> GR-MS-001 (preserving existing GLC-001 Super Admin)
  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      username: 'MANISH@GR001',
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

  // 2. Deepak Kushwah -> GR-DK-002
  const deepak = await service.createEmployeeAtomic(
    {
      fullName: 'Deepak Kushwah',
      username: 'DEEPAK@GR002',
      designation: 'Marketing Executive',
      department: 'Marketing',
      role: 'ME',
      expectedEmployeeCode: 'GR-DK-002',
    },
    actor
  );
  assert.equal(deepak.employeeCode, 'GR-DK-002');
  assert.equal(deepak.username, 'DEEPAK@GR002');
  assert.equal(deepak.role, 'Marketing Executive (ME)');
  assert.equal(manish.role, deepak.role);

  // Super Admin GLC-001 preserved intact
  const glcAdmin = collections.get('employees')?.get(`emp_${superAdminUid}`);
  assert.equal(glcAdmin?.employeeCode, 'GLC-001');

  // 3. 3rd employee in DIFFERENT department must get 003 (global sequence, never restarted)
  const third = await service.createEmployeeAtomic(
    {
      fullName: 'Rohan Verma',
      username: 'ROHAN@GR003',
      department: 'Zonal Sales',
      role: 'Area Sales Manager (ASM)',
    },
    actor
  );
  assert.equal(third.employeeCode, 'GR-RV-003');

  // 4. Conflict stops without overwriting existing account
  await assert.rejects(
    () =>
      service.createEmployeeAtomic(
        {
          fullName: 'Another Manish',
          username: 'MANISH@GR001',
          role: 'ME',
        },
        actor
      ),
    (err: any) => err instanceof HttpError && err.status === 409
  );

  // 5. Concurrent employee creation (8 parallel creations) -> zero duplicate numbers (004..011)
  const batch = await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
      service.createEmployeeAtomic(
        {
          fullName: `TestUser${idx} Kumar`,
          username: `USER${idx}@GR0${idx + 4}`,
          role: 'ME',
          department: idx % 2 === 0 ? 'Marketing' : 'Central Warehouse',
        },
        actor
      )
    )
  );
  const seqNums = batch.map((b) => parseGrSequenceNumber(b.employeeCode)).sort((a, b) => a! - b!);
  assert.deepEqual(seqNums, [4, 5, 6, 7, 8, 9, 10, 11]);

  // 6. Deactivate & simulate deletion of #3 -> next ID must be 012, NEVER reusing 003
  await service.setEmployeeStatus(third.employeeId, 'Inactive', actor);
  collections.get('employees')?.delete(third.employeeId);

  const twelfth = await service.createEmployeeAtomic(
    {
      fullName: 'Priya Nair',
      username: 'PRIYA@GR012',
      role: 'ME',
    },
    actor
  );
  assert.equal(twelfth.employeeCode, 'GR-PN-012');

  // 7. Department/designation edit preserves permanent GR-MS-001 ID
  await service.updateEmployeeProfile(
    manish.employeeId,
    { department: 'Field Operations', designation: 'Senior Marketing Executive' },
    actor
  );
  const updatedManish = collections.get('employees')?.get(manish.employeeId);
  assert.equal(updatedManish?.employeeCode, 'GR-MS-001');
  assert.equal(updatedManish?.department, 'Field Operations');
});

test('Failed creation rolls back Auth user and never consumes a sequence number', async () => {
  const { service, authUsers } = createTestHarness({
    failTransactionOnName: 'Broken Transaction',
  });
  const actor = { uid: 'super_admin_uid_1', email: 'dp7037506@gmail.com' };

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

  // Auth user rolled back
  assert.equal(authUsers.size, initialAuthCount);

  // Sequence was NOT burned; Manish Sharma still gets 001!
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

test('Username login, first-login forced password change, self-reset prevention, and Super Admin reset', async () => {
  const { service, collections } = createTestHarness();
  const actor = { uid: 'super_admin_uid_1', email: 'dp7037506@gmail.com' };

  const manish = await service.createEmployeeAtomic(
    {
      fullName: 'Manish Sharma',
      username: 'MANISH@GR001',
      role: 'ME',
      department: 'Marketing',
    },
    actor
  );

  // Stored secret must NEVER contain plaintext password
  const storedAuth = collections.get('employeeAuth')?.get(manish.uid);
  assert.ok(storedAuth?.passwordHash.startsWith('scrypt$'));
  assert.notEqual(storedAuth?.passwordHash, manish.temporaryPassword);

  // Login with temporary password succeeds & flags mustChangePassword = true
  const login1 = await service.loginWithUsernamePassword('manish@gr001', manish.temporaryPassword);
  assert.equal(login1.mustChangePassword, true);
  assert.equal(login1.user.employeeCode, 'GR-MS-001');

  // Employee completes forced first-login password change
  await service.changeFirstLoginPassword({
    authHeader: `Bearer user-token:${manish.uid}`,
    currentPassword: manish.temporaryPassword,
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

  // Login with new password has mustChangePassword = false
  const login2 = await service.loginWithUsernamePassword('MANISH@GR001', 'Glacetor@2026New!');
  assert.equal(login2.mustChangePassword, false);

  // Deactivated employee cannot log in
  await service.setEmployeeStatus(manish.employeeId, 'Inactive', actor);
  await assert.rejects(
    () => service.loginWithUsernamePassword('MANISH@GR001', 'Glacetor@2026New!'),
    (err: any) => err instanceof HttpError && err.status === 403
  );

  // Re-activate & Super Admin password reset forces mustChangePassword = true again
  await service.setEmployeeStatus(manish.employeeId, 'Active', actor);
  const resetRes = await service.adminResetPassword(manish.employeeId, undefined, actor);
  const login3 = await service.loginWithUsernamePassword('MANISH@GR001', resetRes.temporaryPassword);
  assert.equal(login3.mustChangePassword, true);
});

test('HTTP Express endpoints enforce Super Admin bearer auth and reject non-Super-Admin tokens', async () => {
  const { service } = createTestHarness();
  const app = createCloudRunApp(service);
  const server = app.listen(0);
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    // Unauthenticated create -> 401
    const unauthRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Test User', username: 'TEST@GR001', role: 'ME' }),
    });
    assert.equal(unauthRes.status, 401);

    // Super Admin creates Manish Sharma via HTTP -> 201
    const createRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer super-admin-token',
      },
      body: JSON.stringify({
        fullName: 'Manish Sharma',
        username: 'MANISH@GR001',
        role: 'ME',
        department: 'Marketing',
        designation: 'Marketing Executive',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as any;
    assert.equal(createdJson.employeeCode, 'GR-MS-001');

    // ME token trying to create employee -> 403 Forbidden
    const meCreateRes = await fetch(`${baseUrl}/api/admin/employees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer user-token:${createdJson.uid}`,
      },
      body: JSON.stringify({ fullName: 'Blocked Rep', username: 'BLOCK@GR002', role: 'ME' }),
    });
    assert.equal(meCreateRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
