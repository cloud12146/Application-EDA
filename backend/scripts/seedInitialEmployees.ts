import 'dotenv/config';
import {
  createFirebaseAuthAdapter,
  createFirestoreStoreAdapter,
  EmployeeService,
} from '../src/employeeService.js';
import { getFirebaseAdminHandles } from '../src/firebaseAdmin.js';

const INITIAL_EMPLOYEES = [
  {
    fullName: 'Manish Sharma',
    username: 'MANISH@GR001',
    expectedEmployeeCode: 'GR-MS-001',
    designation: 'Marketing Executive',
    department: 'Marketing',
    role: 'Marketing Executive (ME)',
    status: 'Active' as const,
  },
  {
    fullName: 'Deepak Kushwah',
    username: 'DEEPAK@GR002',
    expectedEmployeeCode: 'GR-DK-002',
    designation: 'Marketing Executive',
    department: 'Marketing',
    role: 'Marketing Executive (ME)',
    status: 'Active' as const,
  },
];

async function main() {
  const isConfirmed = process.argv.includes('--confirm');
  const handles = getFirebaseAdminHandles();
  const store = createFirestoreStoreAdapter(handles.db);
  const auth = createFirebaseAuthAdapter(handles.auth);
  const service = new EmployeeService(store, auth);

  console.log(`Target Project: ${handles.projectId}`);
  console.log(`Target Firestore DB: ${handles.firestoreDatabaseId}`);
  console.log('Mode:', isConfirmed ? 'COMMIT (--confirm)' : 'DRY-RUN CHECK ONLY (pass --confirm to write)');

  // 1. Verify Super Admin actor context from Firestore admins/users (read-only)
  const admins = await store.listCollection('admins');
  const superAdmin = admins.find((a) => a.data.role === 'Super Admin');
  if (!superAdmin) {
    throw new Error(
      'No Super Admin record exists yet in Firestore. Complete first-time Super Admin bootstrap (or run scripts/bootstrapOrMigrateSuperAdmin.ts --confirm) before seeding employees.'
    );
  }
  const actorUid = superAdmin.id;
  const actorEmail = String(superAdmin.data.username || superAdmin.data.email || superAdmin.id);

  // 2. Verify existing GR sequence status & conflict checks before any mutation
  const seqStatus = await service.getSequenceStatus();
  console.log('Current GR sequence status:', seqStatus);

  for (const emp of INITIAL_EMPLOYEES) {
    await service.assertNoConflicts({
      displayUsername: emp.username,
      normalizedUsername: emp.username.toLowerCase(),
      expectedEmployeeCode: emp.expectedEmployeeCode,
    });
  }
  console.log('Conflict check PASSED: No existing records conflict with GR-MS-001 / GR-DK-002 or usernames.');

  if (!isConfirmed) {
    console.log('Dry-run completed safely. Re-run with --confirm after Cloud Run/IAM authorization to create accounts.');
    return;
  }

  // 3. Create both Marketing Executives atomically in order 001 -> 002
  for (const emp of INITIAL_EMPLOYEES) {
    const created = await service.createEmployeeAtomic(emp, {
      uid: actorUid,
      email: actorEmail,
      displayName: 'Super Admin Provisioning',
    });
    // Print one-time temporary password to operator terminal ONLY (never stored in plaintext)
    console.log(
      JSON.stringify({
        employeeCode: created.employeeCode,
        username: created.username,
        fullName: created.fullName,
        role: created.role,
        department: created.department,
        designation: created.designation,
        temporaryPassword: created.temporaryPassword,
        mustChangePassword: created.mustChangePassword,
      })
    );
  }

  const finalSeq = await service.getSequenceStatus();
  console.log('Updated GR sequence status (next employee will receive):', finalSeq);
}

main().catch((err) => {
  console.error('Provisioning aborted:', err instanceof Error ? err.message : err);
  process.exit(1);
});
