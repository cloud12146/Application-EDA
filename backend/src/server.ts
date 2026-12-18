import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import {
  createFirebaseAuthAdapter,
  createFirestoreStoreAdapter,
  EmployeeService,
} from './employeeService.js';
import { getFirebaseAdminHandles } from './firebaseAdmin.js';
import { createEmployeeAuthRouter } from './routes/employeeAuthRouter.js';

export interface CloudRunAppOptions {
  allowedOrigins?: string[];
}

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://app.glacetorremedies.co.in',
  'https://ethereal-anthem-x53bd.web.app',
  'https://ethereal-anthem-x53bd.firebaseapp.com',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://localhost:3000',
  'http://localhost:5173',
] as const;

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '');
}

export function createCloudRunApp(
  serviceOverride?: EmployeeService,
  options?: CloudRunAppOptions
) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '512kb' }));

  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

  const customOrigins = (options?.allowedOrigins || [])
    .map(normalizeOrigin)
    .filter(Boolean);

  const allowedOrigins = new Set<string>([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...envOrigins,
    ...customOrigins,
  ]);

  app.use((req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Vary', 'Origin');

    const rawOrigin = req.headers.origin;
    if (rawOrigin !== undefined) {
      const origin = normalizeOrigin(String(rawOrigin));
      const isAllowed = Boolean(origin) && allowedOrigins.has(origin);

      if (!isAllowed) {
        res.status(403).json({
          error: 'CORS policy: Origin is not allowed.',
          code: 'CORS_ORIGIN_FORBIDDEN',
        });
        return;
      }

      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    } else if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  });

  let service = serviceOverride;
  let projectId = process.env.FIREBASE_PROJECT_ID || 'ethereal-anthem-x53bd';
  let firestoreDatabaseId =
    process.env.FIRESTORE_DATABASE_ID || 'ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316';

  if (!service) {
    const handles = getFirebaseAdminHandles();
    projectId = handles.projectId;
    firestoreDatabaseId = handles.firestoreDatabaseId;
    service = new EmployeeService(
      createFirestoreStoreAdapter(handles.db),
      createFirebaseAuthAdapter(handles.auth)
    );
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'glacetor-auth-backend',
      projectId,
      firestoreDatabaseId,
    });
  });

  app.use('/api', createEmployeeAuthRouter(service));

  return app;
}

const isDirectEntry =
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('server.js') ||
  process.argv[1]?.endsWith('server.ts');

if (isDirectEntry) {
  const port = Number(process.env.PORT) || 8080;
  const app = createCloudRunApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`glacetor-auth-backend listening on port ${port}`);
  });
}
