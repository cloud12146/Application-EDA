import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INVENTORY_ADVISORY_ALLOWED_ROLES = new Set<string>([
  'Super Admin',
  'Admin',
  'Zonal Sales Manager (ZSM)',
  'Regional Sales Manager (RSM)',
  'Area Sales Manager (ASM)',
  'Zonal Sales Manager',
  'Area Sales Manager',
  'RSM (Zonal Sales Manager)',
  'Manager',
  'Stock Manager',
]);

function loadFirebaseIdentifiers(): { projectId: string; firestoreDatabaseId: string } {
  let fileProjectId = '';
  let fileDbId = '';
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      fileProjectId = String(parsed?.projectId || '');
      fileDbId = String(parsed?.firestoreDatabaseId || '');
    }
  } catch {
    // fallback to env / defaults below
  }
  return {
    projectId: (process.env.FIREBASE_PROJECT_ID || fileProjectId || 'ethereal-anthem-x53bd').trim(),
    firestoreDatabaseId: (
      process.env.FIRESTORE_DATABASE_ID ||
      fileDbId ||
      'ai-studio-45292b3d-59bf-4bfa-a83d-af755d677316'
    ).trim(),
  };
}

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedCerts: { certs: Record<string, string>; expiresAtMs: number } | null = null;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.certs;
  }
  const res = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error('Unable to load authentication signing certificates.');
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 300;
  cachedCerts = { certs, expiresAtMs: now + ttlSec * 1000 };
  return certs;
}

function decodeBase64UrlJson(segment: string): Record<string, any> {
  const json = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(json) as Record<string, any>;
}

async function verifyFirebaseIdToken(
  token: string,
  projectId: string
): Promise<{ uid: string; emailVerified: boolean }> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed authentication token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported token signing algorithm.');
  }

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Unknown token signing key.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = Buffer.from(sigB64, 'base64url');
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Invalid token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer || payload.aud !== projectId) {
    throw new Error('Token issuer or audience mismatch.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Authentication token expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Authentication token issued-at time is invalid.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw new Error('Authentication token subject is invalid.');
  }
  if (payload.email_verified === false) {
    throw new Error('Authentication account is not verified.');
  }

  return { uid: payload.sub, emailVerified: payload.email_verified === true };
}

async function fetchUserProfileForAuth(params: {
  idToken: string;
  uid: string;
  projectId: string;
  firestoreDatabaseId: string;
}): Promise<{ isActive: boolean; role: string } | null> {
  const dbPath = encodeURIComponent(params.firestoreDatabaseId || '(default)');
  const uidPath = encodeURIComponent(params.uid);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    params.projectId
  )}/databases/${dbPath}/documents/users/${uidPath}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${params.idToken}` },
    signal: AbortSignal.timeout(5000),
  });
  if (res.status === 404 || res.status === 403) {
    return null;
  }
  if (!res.ok) {
    throw new Error('Unable to verify user authorization status.');
  }
  const docJson = (await res.json()) as { fields?: Record<string, any> };
  const fields = docJson?.fields || {};
  return {
    isActive: fields.isActive?.booleanValue === true,
    role: typeof fields.role?.stringValue === 'string' ? fields.role.stringValue : '',
  };
}

function clampFiniteNumber(val: unknown, min: number, max: number, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeProductSnapshot(raw: any): ProductDemandSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const productId = sanitizeText(raw.productId, 128);
  const name = sanitizeText(raw.name, 160);
  const sku = sanitizeText(raw.sku, 64);
  if (!productId || !name || !sku) return null;

  const notes = Array.isArray(raw.recentMovementNotes)
    ? raw.recentMovementNotes
        .slice(0, 10)
        .map((n: unknown) => sanitizeText(n, 200))
        .filter(Boolean)
    : [];

  return {
    productId,
    name,
    sku,
    category: sanitizeText(raw.category, 80),
    unit: sanitizeText(raw.unit, 40),
    availableStock: clampFiniteNumber(raw.availableStock, 0, 10_000_000),
    minStockLevel: clampFiniteNumber(raw.minStockLevel, 0, 10_000_000),
    damagedStock: clampFiniteNumber(raw.damagedStock, 0, 10_000_000),
    expiryDate: sanitizeText(raw.expiryDate, 32),
    purchasePrice: clampFiniteNumber(raw.purchasePrice, 0, 10_000_000),
    sellingPrice: clampFiniteNumber(raw.sellingPrice, 0, 10_000_000),
    warehouse: sanitizeText(raw.warehouse, 120),
    unitsSoldTotal: clampFiniteNumber(raw.unitsSoldTotal, 0, 10_000_000),
    unitsSoldLast30Days: clampFiniteNumber(raw.unitsSoldLast30Days, 0, 10_000_000),
    orderCountTotal: clampFiniteNumber(raw.orderCountTotal, 0, 1_000_000),
    orderCountLast30Days: clampFiniteNumber(raw.orderCountLast30Days, 0, 1_000_000),
    salesRevenueTotal: clampFiniteNumber(raw.salesRevenueTotal, 0, 1_000_000_000),
    stockInQty: clampFiniteNumber(raw.stockInQty, 0, 10_000_000),
    stockOutQty: clampFiniteNumber(raw.stockOutQty, 0, 10_000_000),
    allocatedQty: clampFiniteNumber(raw.allocatedQty, 0, 10_000_000),
    returnedQty: clampFiniteNumber(raw.returnedQty, 0, 10_000_000),
    damagedOrExpiredQty: clampFiniteNumber(raw.damagedOrExpiredQty, 0, 10_000_000),
    recentMovementNotes: notes,
  };
}

/**
 * Single-instance sliding-window rate limiter using Express req.ip (safe with trust proxy: 1).
 * For multi-instance deployments, enforce limits at Cloud Armor / Redis Memorystore.
 */
function createSimpleRateLimiter(windowMs: number, maxRequests: number, maxBuckets = 10_000) {
  const buckets = new Map<string, number[]>();
  const timer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of buckets.entries()) {
      const next = list.filter((t) => t > cutoff);
      if (next.length === 0) buckets.delete(key);
      else buckets.set(key, next);
    }
  }, Math.max(30_000, Math.min(windowMs, 300_000)));
  timer.unref?.();

  return (key: string): { allowed: boolean; retryAfterSec: number } => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const existing = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (existing.length >= maxRequests) {
      const oldest = existing[0] || now;
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    if (!buckets.has(key) && buckets.size >= maxBuckets) {
      const firstKey = buckets.keys().next().value;
      if (firstKey !== undefined) buckets.delete(firstKey);
    }
    existing.push(now);
    buckets.set(key, existing);
    return { allowed: true, retryAfterSec: 0 };
  };
}

interface ProductDemandSnapshot {
  productId: string;
  name: string;
  sku: string;
  category: string;
  unit: string;
  availableStock: number;
  minStockLevel: number;
  damagedStock: number;
  expiryDate: string;
  purchasePrice: number;
  sellingPrice: number;
  warehouse: string;
  unitsSoldTotal: number;
  unitsSoldLast30Days: number;
  orderCountTotal: number;
  orderCountLast30Days: number;
  salesRevenueTotal: number;
  stockInQty: number;
  stockOutQty: number;
  allocatedQty: number;
  returnedQty: number;
  damagedOrExpiredQty: number;
  recentMovementNotes: string[];
}

interface ReorderRequestBody {
  products: ProductDemandSnapshot[];
  leadTimeDays?: number;
  safetyDays?: number;
  analysisWindowDays?: number;
}

const REORDER_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    executiveSummary: {
      type: Type.STRING,
      description:
        'A concise 2-3 sentence summary of overall inventory health, fast-moving demand risks, and immediate procurement priorities.',
    },
    suggestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          productId: {
            type: Type.STRING,
            description: 'Exact productId from the input catalog.',
          },
          sku: {
            type: Type.STRING,
            description: 'Exact SKU from the input catalog.',
          },
          productName: {
            type: Type.STRING,
            description: 'Exact product name from the input catalog.',
          },
          currentMinStockLevel: {
            type: Type.INTEGER,
            description: 'Current configured minStockLevel.',
          },
          suggestedReorderPoint: {
            type: Type.INTEGER,
            description:
              'Recommended minimum stock alert / reorder point in units based on demand velocity, lead time, and safety buffer.',
          },
          suggestedOrderQty: {
            type: Type.INTEGER,
            description:
              'Recommended purchase/replenishment order quantity now (0 if stock is currently healthy and well above reorder point).',
          },
          urgency: {
            type: Type.STRING,
            description: 'One of: Critical, High, Moderate, Healthy.',
          },
          estimatedDaysOfStock: {
            type: Type.INTEGER,
            description:
              'Estimated days of cover remaining at current demand velocity (cap at 365 if minimal movement).',
          },
          trendSummary: {
            type: Type.STRING,
            description:
              'Short 1-line demand & movement trend summary (e.g. "High velocity: ~4.2 units/day across 9 orders").',
          },
          rationale: {
            type: Type.STRING,
            description:
              'Concise justification referencing sales orders, stock movements, and expiry considerations.',
          },
        },
        required: [
          'productId',
          'sku',
          'productName',
          'currentMinStockLevel',
          'suggestedReorderPoint',
          'suggestedOrderQty',
          'urgency',
          'estimatedDaysOfStock',
          'trendSummary',
          'rationale',
        ],
      },
    },
  },
  required: ['executiveSummary', 'suggestions'],
};

async function callGeminiWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      const status = Number(error?.status || error?.statusCode || 0);
      const message = String(error?.message || '');
      const isRetryable =
        status === 429 ||
        status >= 500 ||
        message.includes('429') ||
        message.includes('RESOURCE_EXHAUSTED') ||
        message.includes('UNAVAILABLE');
      if (!isRetryable || attempt === maxRetries) {
        throw error;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '512kb' }));

  const firebaseIds = loadFirebaseIdentifiers();
  const checkReorderRateLimit = createSimpleRateLimiter(5 * 60 * 1000, 10);

  const configuredOrigin = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowedOrigins = new Set<string>([
    'https://app.glacetorremedies.co.in',
    'https://ethereal-anthem-x53bd.web.app',
    'https://ethereal-anthem-x53bd.firebaseapp.com',
    'https://localhost',
    'capacitor://localhost',
    'http://localhost',
    'http://localhost:3000',
    'http://localhost:5173',
    ...envOrigins,
  ]);
  if (configuredOrigin) {
    allowedOrigins.add(configuredOrigin);
  }

  app.use((req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Vary', 'Origin');
    const rawOrigin = req.headers.origin;
    const origin = rawOrigin !== undefined ? String(rawOrigin).trim().replace(/\/+$/, '') : '';
    const isAllowedCloudRunPreview =
      Boolean(origin) && /^https:\/\/ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(origin);

    if (rawOrigin !== undefined) {
      if (!origin || (!allowedOrigins.has(origin) && !isAllowedCloudRunPreview)) {
        if (req.path.startsWith('/api/') || req.method === 'OPTIONS') {
          res.status(403).json({
            error: 'CORS policy: Origin is not allowed.',
            code: 'CORS_ORIGIN_FORBIDDEN',
          });
          return;
        }
      } else {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization'
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'glacetor-bms-backend' });
  });

  app.post('/api/inventory/reorder-suggestions', async (req: Request, res: Response) => {
    // 1. Authenticate caller via verified Firebase ID token (fail closed)
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required to run inventory reorder analysis.' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      res.status(401).json({ error: 'Authentication token is empty.' });
      return;
    }

    let uid = '';
    try {
      const verified = await verifyFirebaseIdToken(idToken, firebaseIds.projectId);
      uid = verified.uid;
    } catch {
      res.status(401).json({ error: 'Invalid or expired authentication session.' });
      return;
    }

    // 2. Authorize caller against active Firestore users/{uid} record (evaluated under firestore.rules)
    try {
      const profile = await fetchUserProfileForAuth({
        idToken,
        uid,
        projectId: firebaseIds.projectId,
        firestoreDatabaseId: firebaseIds.firestoreDatabaseId,
      });
      if (!profile || !profile.isActive) {
        res.status(403).json({ error: 'Forbidden: Active employee account required.' });
        return;
      }
      if (!INVENTORY_ADVISORY_ALLOWED_ROLES.has(profile.role)) {
        res.status(403).json({
          error: 'Forbidden: Only authorized management or Stock Manager roles can run reorder intelligence.',
        });
        return;
      }
    } catch (err) {
      console.error('[reorder-suggestions] Authorization lookup error:', err instanceof Error ? err.message : err);
      res.status(503).json({ error: 'Unable to verify authorization right now. Please try again.' });
      return;
    }

    // 3. Rate limit per verified user + Express client IP
    const clientIp = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
    const limitResult = checkReorderRateLimit(`${uid}:${clientIp}`);
    if (!limitResult.allowed) {
      res.setHeader('Retry-After', String(limitResult.retryAfterSec));
      res.status(429).json({
        error: `Too many reorder analysis requests. Please wait ${limitResult.retryAfterSec} seconds before retrying.`,
      });
      return;
    }

    // 4. Verify server-side Gemini API key availability
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(503).json({
        error: 'Inventory advisory service is not configured on the server.',
      });
      return;
    }

    // 5. Strictly validate & sanitize payload
    const body = (req.body || {}) as ReorderRequestBody;
    const rawProducts = Array.isArray(body.products) ? body.products : [];
    const sanitizedProducts = rawProducts
      .slice(0, 60)
      .map(sanitizeProductSnapshot)
      .filter((p): p is ProductDemandSnapshot => p !== null);

    if (sanitizedProducts.length === 0) {
      res.status(400).json({
        error: 'Provide at least one valid product record in the inventory dataset to analyze.',
      });
      return;
    }

    const leadTimeDays = Math.round(clampFiniteNumber(body.leadTimeDays, 1, 90, 7));
    const safetyDays = Math.round(clampFiniteNumber(body.safetyDays, 1, 60, 7));
    const windowDays = Math.round(clampFiniteNumber(body.analysisWindowDays, 7, 365, 30));

    try {
      const ai = new GoogleGenAI({ apiKey });

      const prompt = [
        `Analyze Glacetor Remedies pharmaceutical warehouse inventory, historical sales order velocity, and stock movement trends.`,
        `Assumed supplier replenishment lead time: ${leadTimeDays} days. Target safety buffer: ${safetyDays} days. Sales trend window: ${windowDays} days.`,
        `For every product provided, compute an appropriate reorder point (suggestedReorderPoint) and immediate replenishment order quantity (suggestedOrderQty), accounting for:`,
        `1) Historical sales demand (unitsSoldLast30Days, unitsSoldTotal, orderCountLast30Days).`,
        `2) Stock movement depletion (stockOutQty, allocatedQty, damagedOrExpiredQty vs stockInQty, returnedQty).`,
        `3) Expiry risk (avoid over-ordering if expiryDate is soon while maintaining availability for active demand).`,
        `4) Set urgency to "Critical" if availableStock <= suggestedReorderPoint * 0.5 or <= 3 days of cover, "High" if availableStock <= suggestedReorderPoint, "Moderate" if within 1.35x of reorder point, else "Healthy".`,
        `Inventory & Historical Demand JSON:`,
        JSON.stringify(sanitizedProducts),
      ].join('\n\n');

      const timeoutPromise = new Promise<never>((_, reject) => {
        const timer = setTimeout(() => {
          const timeoutErr: any = new Error('Inventory analysis timed out.');
          timeoutErr.status = 504;
          reject(timeoutErr);
        }, 30_000);
        timer.unref?.();
      });

      const response = await Promise.race([
        callGeminiWithRetry(() =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: {
              systemInstruction:
                'You are a pharmaceutical supply chain and inventory optimization specialist for Glacetor Remedies. Return concise, practical JSON reorder point recommendations grounded strictly in the provided sales order and stock movement numbers. Keep executiveSummary under 60 words and each rationale under 30 words.',
              responseMimeType: 'application/json',
              responseSchema: REORDER_RESPONSE_SCHEMA,
            },
          })
        ),
        timeoutPromise,
      ]);

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Inventory advisory service returned an empty response. Please try again.',
        });
        return;
      }

      const parsed = JSON.parse(rawText);
      res.json({
        model: 'gemini-4-hydrogen',
        leadTimeDays,
        safetyDays,
        generatedAt: new Date().toISOString(),
        executiveSummary: sanitizeText(parsed.executiveSummary, 500),
        suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 60) : [],
      });
    } catch (error: any) {
      const status = Number(error?.status || error?.statusCode || 500);
      const rawMessage = String(error?.message || '');
      console.error('[reorder-suggestions] Upstream error:', status, rawMessage);

      let friendly = 'Inventory advisory analysis is temporarily unavailable. Please try again.';
      let httpStatus = 500;

      if (status === 504) {
        friendly = 'Inventory advisory analysis timed out. Try analyzing fewer products.';
        httpStatus = 504;
      } else if (status === 403 || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
        friendly = 'Inventory advisory service authorization failed. Contact system administration.';
        httpStatus = 503;
      } else if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
        friendly = 'Inventory advisory quota is temporarily busy. Wait a moment and try again.';
        httpStatus = 429;
      } else if (status === 404 || rawMessage.includes('NOT_FOUND')) {
        friendly = 'Configured advisory model is currently unavailable.';
        httpStatus = 503;
      }

      res.status(httpStatus).json({ error: friendly });
    }
  });

  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error: `Endpoint /api${req.path} is hosted on the dedicated Cloud Run Auth Backend. Deploy backend/ and configure VITE_AUTH_API_BASE_URL (or Auth Backend URL in Company Settings).`,
    });
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const enableHmr = process.env.ENABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: enableHmr ? undefined : false,
        ws: enableHmr ? undefined : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Glacetor Remedies server listening on port ${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
