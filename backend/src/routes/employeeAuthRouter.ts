import { Router, type Request, type Response } from 'express';
import { EmployeeService, HttpError } from '../employeeService.js';
import { createRateLimiter } from '../rateLimiter.js';

function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
    return;
  }
  // Log full diagnostic error server-side only; never leak stack traces or internal details to clients
  console.error('[employeeAuthRouter] Unexpected error:', err instanceof Error ? err.message : err);
  res.status(500).json({ error: 'Internal server error.' });
}

export function createEmployeeAuthRouter(service: EmployeeService): Router {
  const router = Router();

  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 20,
    keyPrefix: 'emp-login',
    message: 'Too many login attempts from this network. Please wait before retrying.',
  });

  const loginUserLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 12,
    keyPrefix: 'emp-login-user',
    keyExtractor: (req) => String((req.body as { username?: unknown } | undefined)?.username || '')
      .trim()
      .toUpperCase()
      .slice(0, 48),
    message: 'Too many login attempts for this username. Please wait before retrying.',
  });

  const passwordChangeLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 15,
    keyPrefix: 'emp-pw-change',
  });

  const adminWriteLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    maxRequests: 80,
    keyPrefix: 'admin-emp-write',
  });

  const bootstrapLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 10,
    keyPrefix: 'bootstrap-super-admin',
    message: 'Too many bootstrap attempts. Please wait before retrying.',
  });

  // Public read-only status check: reveals only whether first-time Super Admin setup is required
  router.get('/auth/bootstrap-status', async (_req: Request, res: Response) => {
    try {
      const status = await service.getBootstrapStatus();
      res.json(status);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Atomic one-time Super Admin bootstrap (locked permanently once initialized)
  router.post(
    '/auth/bootstrap-super-admin',
    bootstrapLimiter,
    async (req: Request, res: Response) => {
      try {
        const result = await service.bootstrapSuperAdmin(req.body || {});
        res.status(201).json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Public employee username + password login -> returns short-lived Firebase Custom Token
  router.post(
    '/auth/employee-login',
    loginLimiter,
    loginUserLimiter,
    async (req: Request, res: Response) => {
      try {
        const { username, password } = (req.body || {}) as {
          username?: string;
          password?: string;
        };
        const result = await service.loginWithUsernamePassword(username || '', password || '');
        res.json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Authenticated employee mandatory first-login password change
  router.post(
    '/auth/change-first-password',
    passwordChangeLimiter,
    async (req: Request, res: Response) => {
      try {
        const { currentPassword, newPassword } = (req.body || {}) as {
          currentPassword?: string;
          newPassword?: string;
        };
        const result = await service.changeFirstLoginPassword({
          authHeader: req.headers.authorization,
          currentPassword: currentPassword || '',
          newPassword: newPassword || '',
        });
        res.json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Super Admin only: inspect current atomic sequence
  router.get('/admin/employees/sequence-status', async (req: Request, res: Response) => {
    try {
      await service.verifySuperAdminBearer(req.headers.authorization);
      const status = await service.getSequenceStatus();
      res.json(status);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Super Admin only: view immutable employee ID assignment history
  router.get('/admin/employee-creation-logs', async (req: Request, res: Response) => {
    try {
      await service.verifySuperAdminBearer(req.headers.authorization);
      const logs = await service.getCreationLogs();
      res.json({ logs });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Super Admin only: create employee with atomic GR-XX-NNN ID & scrypt temp password
  router.post('/admin/employees', adminWriteLimiter, async (req: Request, res: Response) => {
    try {
      const actor = await service.verifySuperAdminBearer(req.headers.authorization);
      const created = await service.createEmployeeAtomic(req.body || {}, actor);
      res.status(201).json(created);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Super Admin only: reset employee temporary password
  router.post(
    '/admin/employees/:employeeId/reset-password',
    adminWriteLimiter,
    async (req: Request, res: Response) => {
      try {
        const actor = await service.verifySuperAdminBearer(req.headers.authorization);
        const employeeId = String(req.params.employeeId || '').trim();
        const { temporaryPassword } = (req.body || {}) as { temporaryPassword?: string };
        const result = await service.adminResetPassword(employeeId, temporaryPassword, actor);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Super Admin only: activate/deactivate employee account without reusing permanent ID
  router.patch(
    '/admin/employees/:employeeId/status',
    adminWriteLimiter,
    async (req: Request, res: Response) => {
      try {
        const actor = await service.verifySuperAdminBearer(req.headers.authorization);
        const employeeId = String(req.params.employeeId || '').trim();
        const { status } = (req.body || {}) as {
          status?: 'Active' | 'Inactive' | 'On Leave';
        };
        if (status !== 'Active' && status !== 'Inactive' && status !== 'On Leave') {
          throw new HttpError(400, 'Status must be Active, Inactive, or On Leave.');
        }
        const result = await service.setEmployeeStatus(employeeId, status, actor);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Super Admin only: update department/designation/territory while preserving permanent ID
  router.patch(
    '/admin/employees/:employeeId/profile',
    adminWriteLimiter,
    async (req: Request, res: Response) => {
      try {
        const actor = await service.verifySuperAdminBearer(req.headers.authorization);
        const employeeId = String(req.params.employeeId || '').trim();
        const result = await service.updateEmployeeProfile(employeeId, req.body || {}, actor);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  return router;
}
