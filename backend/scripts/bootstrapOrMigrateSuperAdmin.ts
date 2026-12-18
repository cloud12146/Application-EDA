import 'dotenv/config';
import {
  generateSuperAdminUsername,
  normalizeCompanyUsername,
  usernameToDocKey,
} from '../src/employeeIdGenerator.js';
import {
  createFirebaseAuthAdapter,
  createFirestoreStoreAdapter,
  EmployeeService,
} from '../src/employeeService.js';
import { getFirebaseAdminHandles } from '../src/firebaseAdmin.js';
import {
  generateTemporaryPassword,
  hashPasswordScrypt,
  validateStrongPassword,
} from '../src/passwordCrypto.js';

async function main() {
  const isConfirmed = process.argv.includes('--confirm');
  const handles = getFirebaseAdminHandles();
  const store = createFirestoreStoreAdapter(handles.db);
  const auth = createFirebaseAuthAdapter(handles.auth);
  const service = new EmployeeService(store, auth);

  console.log(`Target Project: ${handles.projectId}`);
  console.log(`Target Firestore DB: ${handles.firestoreDatabaseId}`);
  console.log('Mode:', isConfirmed ? 'COMMIT (--confirm)' : 'DRY-RUN CHECK ONLY (pass --confirm to write)');

  const [bootstrapStatus, admins, users, employees] = await Promise.all([
    service.getBootstrapStatus(),
    store.listCollection('admins'),
    store.listCollection('users'),
    store.listCollection('employees'),
  ]);

  if (bootstrapStatus.needsBootstrap) {
    console.log('Status: Database has no Super Admin or settings/company yet. Ready for first-time bootstrap.');
    if (!isConfirmed) {
      console.log('Pass --confirm with SUPER_ADMIN_FULL_NAME and optional SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD to initialize.');
      return;
    }

    const fullName = (process.env.SUPER_ADMIN_FULL_NAME || '').trim();
    if (fullName.length < 2) {
      throw new Error('Set SUPER_ADMIN_FULL_NAME before running with --confirm.');
    }
    const password = (process.env.SUPER_ADMIN_PASSWORD || '').trim() || generateTemporaryPassword(14);
    const pwErr = validateStrongPassword(password);
    if (pwErr) {
      throw new Error(`SUPER_ADMIN_PASSWORD invalid: ${pwErr}`);
    }

    const result = await service.bootstrapSuperAdmin({
      fullName,
      username: process.env.SUPER_ADMIN_USERNAME,
      password,
      setupSecret: process.env.BOOTSTRAP_SETUP_SECRET,
    });

    console.log(
      JSON.stringify({
        action: 'bootstrapped_new_super_admin',
        uid: result.user.uid,
        employeeCode: result.user.employeeCode,
        username: result.user.username,
        passwordSet: true,
        temporaryPasswordGenerated: !process.env.SUPER_ADMIN_PASSWORD ? password : '(provided via env)',
      })
    );
    return;
  }

  // Existing Super Admin migration path (preserves legacy uid & employeeCode such as GLC-001)
  const existingAdmin =
    admins.find((a) => {
      if (a.data.role !== 'Super Admin') return false;
      const u = users.find((x) => x.id === a.id);
      return !u || u.data.isActive !== false;
    }) ||
    users.find((u) => u.data.role === 'Super Admin' && u.data.isActive !== false);

  if (!existingAdmin) {
    throw new Error('settings/company already exists, but no active Super Admin document was found.');
  }

  const uid = existingAdmin.id;
  const [userDoc, authSecret, empDocs] = await Promise.all([
    store.getDoc('users', uid),
    store.getDoc('employeeAuth', uid),
    Promise.resolve(employees.filter((e) => e.data.uid === uid || e.id === `emp_${uid}`)),
  ]);
  const empDoc = empDocs[0] || null;

  if (authSecret && userDoc?.username) {
    console.log(
      `Status: Existing Super Admin (${uid} · ${empDoc?.data.employeeCode || 'no code'}) already has username credentials (${userDoc.username}). No changes needed.`
    );
    return;
  }

  const displayName = String(
    process.env.SUPER_ADMIN_FULL_NAME || userDoc?.displayName || empDoc?.data.fullName || 'Super Admin'
  ).trim();
  const rawUsername =
    process.env.SUPER_ADMIN_USERNAME || generateSuperAdminUsername(displayName);
  const { displayUsername, normalizedKey } = normalizeCompanyUsername(rawUsername);
  if (/@GR00[12]$/i.test(displayUsername)) {
    throw new Error(
      'Super Admin migration cannot consume reserved employee sequence suffixes (@GR001 or @GR002). Use @GR000 (for example ADMIN@GR000).'
    );
  }
  const usernameKey = usernameToDocKey(normalizedKey);

  console.log('Status: Existing legacy Super Admin found without internal username credentials.');
  console.log(
    JSON.stringify({
      uid,
      existingEmployeeCode: empDoc?.data.employeeCode || null,
      proposedUsername: displayUsername,
    })
  );

  if (!isConfirmed) {
    console.log('Dry-run complete. Re-run with --confirm (and optional SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD) to attach username login without changing existing employeeCode.');
    return;
  }

  const password = (process.env.SUPER_ADMIN_PASSWORD || '').trim() || generateTemporaryPassword(14);
  const pwErr = validateStrongPassword(password);
  if (pwErr) {
    throw new Error(`SUPER_ADMIN_PASSWORD invalid: ${pwErr}`);
  }

  const { passwordHash, passwordSalt, hashAlgorithm } = hashPasswordScrypt(password);
  const employeeId = empDoc?.id || `emp_${uid}`;
  const employeeCode = empDoc?.data.employeeCode || 'GLC-001';
  const nowTs = store.serverTimestamp();

  await store.runTransaction(async (tx) => {
    const existingUsername = await tx.get('usernames', usernameKey);
    if (existingUsername && existingUsername.uid !== uid) {
      throw new Error(`Username "${displayUsername}" is already reserved by another user.`);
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
      mustChangePassword: !process.env.SUPER_ADMIN_PASSWORD,
      isActive: true,
      failedAttempts: 0,
      lockedUntilMs: 0,
      passwordUpdatedAt: nowTs,
      updatedByUid: uid,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    if (userDoc) {
      tx.update('users', uid, {
        username: displayUsername,
        authMethod: 'internal_username',
        mustChangePassword: !process.env.SUPER_ADMIN_PASSWORD,
        updatedAt: nowTs,
      });
    }

    if (empDoc) {
      tx.update('employees', employeeId, {
        username: displayUsername,
        authMethod: 'internal_username',
        mustChangePassword: !process.env.SUPER_ADMIN_PASSWORD,
        updatedAt: nowTs,
      });
    }
  });

  await auth.updateUser(uid, { emailVerified: true }).catch(() => undefined);

  console.log(
    JSON.stringify({
      action: 'migrated_existing_super_admin_to_username_auth',
      uid,
      preservedEmployeeCode: employeeCode,
      username: displayUsername,
      temporaryPassword: !process.env.SUPER_ADMIN_PASSWORD ? password : '(provided via env)',
      mustChangePassword: !process.env.SUPER_ADMIN_PASSWORD,
    })
  );
}

main().catch((err) => {
  console.error('Bootstrap/migration aborted:', err instanceof Error ? err.message : err);
  process.exit(1);
});
