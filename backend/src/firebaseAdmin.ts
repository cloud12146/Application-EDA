import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const DEFAULT_FIREBASE_PROJECT_ID = 'ethereal-anthem-x53bd';
export const DEFAULT_FIRESTORE_DATABASE_ID = 'ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316';

export interface FirebaseAdminHandles {
  app: App;
  auth: Auth;
  db: Firestore;
  projectId: string;
  firestoreDatabaseId: string;
}

/**
 * Initializes Firebase Admin SDK once using Application Default Credentials (ADC).
 * Never reads or requires downloadable JSON private key files.
 */
export function getFirebaseAdminHandles(): FirebaseAdminHandles {
  const projectId = (process.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const firestoreDatabaseId = (
    process.env.FIRESTORE_DATABASE_ID || DEFAULT_FIRESTORE_DATABASE_ID
  ).trim();

  const app = getApps().length
    ? getApp()
    : initializeApp({
        projectId,
      });

  const auth = getAuth(app);
  const db =
    firestoreDatabaseId && firestoreDatabaseId !== '(default)'
      ? getFirestore(app, firestoreDatabaseId)
      : getFirestore(app);

  return {
    app,
    auth,
    db,
    projectId,
    firestoreDatabaseId,
  };
}
