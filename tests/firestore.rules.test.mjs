import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

const projectId = 'demo-glacetor-bms-rules';
let testEnv;

before(async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: { rules },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

async function seedFixtures() {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (const uid of ['employee_a', 'employee_b', 'manager_a']) {
      await setDoc(doc(db, 'users', uid), {
        uid,
        email: `${uid}@internal.glacetor.local`,
        displayName: uid,
        role: uid === 'manager_a' ? 'Area Sales Manager (ASM)' : 'Marketing Executive (ME)',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    await setDoc(doc(db, 'employees', 'employee_b_record'), {
      uid: 'employee_b',
      employeeCode: 'GR-EB-002',
      fullName: 'Employee B',
    });
    await setDoc(doc(db, 'tasks', 'task_for_a'), {
      assignedToUid: 'employee_a',
      createdByUid: 'manager_a',
    });
    await setDoc(doc(db, 'tasks', 'task_for_b'), {
      assignedToUid: 'employee_b',
      createdByUid: 'manager_a',
    });
    await setDoc(doc(db, 'taskUpdates', 'manager_update_for_a'), {
      taskId: 'task_for_a',
      authorUid: 'manager_a',
      authorName: 'Manager A',
      actionType: 'comment',
      comment: 'Please review the task.',
      createdAt: new Date(),
    });
  });
}

function employeeDb(uid) {
  return testEnv.authenticatedContext(uid, { email_verified: true }).firestore();
}

test('task updates are limited to assigned employees and managers', async () => {
  await seedFixtures();
  const employeeA = employeeDb('employee_a');
  const employeeB = employeeDb('employee_b');

  // Assigned employee can see manager comments on their own task.
  const ownTaskUpdates = query(
    collection(employeeA, 'taskUpdates'),
    where('taskId', '==', 'task_for_a'),
  );
  const ownResult = await assertSucceeds(getDocs(ownTaskUpdates));
  assert.equal(ownResult.size, 1);

  // Another employee cannot list those task updates.
  const otherTaskUpdates = query(
    collection(employeeB, 'taskUpdates'),
    where('taskId', '==', 'task_for_a'),
  );
  await assertFails(getDocs(otherTaskUpdates));

  // Employee A may add an update to their own assigned task.
  await assertSucceeds(setDoc(doc(employeeA, 'taskUpdates', 'employee_update_for_a'), {
    taskId: 'task_for_a',
    authorUid: 'employee_a',
    authorName: 'Employee A',
    actionType: 'comment',
    comment: 'Work started.',
    createdAt: serverTimestamp(),
  }));

  // Employee A cannot write to Employee B's task, even if the task ID is known.
  await assertFails(setDoc(doc(employeeA, 'taskUpdates', 'forged_update_for_b'), {
    taskId: 'task_for_b',
    authorUid: 'employee_a',
    authorName: 'Employee A',
    actionType: 'comment',
    comment: 'Unauthorized cross-employee update.',
    createdAt: serverTimestamp(),
  }));

  // Manager can add an update to a subordinate's task.
  const manager = employeeDb('manager_a');
  await assertSucceeds(setDoc(doc(manager, 'taskUpdates', 'manager_update_for_b'), {
    taskId: 'task_for_b',
    authorUid: 'manager_a',
    authorName: 'Manager A',
    actionType: 'comment',
    comment: 'Manager review.',
    createdAt: serverTimestamp(),
  }));
});

test('employee PII and backend-only credential collections stay protected', async () => {
  await seedFixtures();
  const employeeA = employeeDb('employee_a');

  await assertFails(getDoc(doc(employeeA, 'employees', 'employee_b_record')));
  await assertFails(getDoc(doc(employeeA, 'employeeAuth', 'employee_b')));
  await assertFails(getDoc(doc(employeeA, 'usernames', 'employee_b')));
  await assertFails(getDoc(doc(employeeA, 'counters', 'employees')));
});
