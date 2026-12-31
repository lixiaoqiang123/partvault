import { Router } from 'express';
import { z } from 'zod';
import { registerWithInviteSchema, tokenCreateSchema, usernameSchema } from '@partvault/shared';
import { HttpError } from '../errors.js';
import type { AuditService } from '../services/audit.js';
import { AuthOverloadError, SESSION_COOKIE_NAME, type AuthService } from '../services/auth.js';

const setupAdminSchema = z.object({
  username: usernameSchema.optional().default('admin'),
  displayName: z.string().trim().max(60).optional(),
  password: z.string().min(6, '密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
});

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64).optional().default('admin'),
  password: z.string().min(1, '请输入密码').max(200, '密码长度不能超过 200 位'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(200, '密码长度不能超过 200 位'),
  newPassword: z.string().min(6, '新密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
});

export function createAuthRouter(auth: AuthService, audit: AuditService): Router {
  const router = Router();

  router.get('/status', (req, res) => {
    const initialized = auth.isInitialized();
    const actor = initialized ? auth.resolveRequestActor(req) : null;
    res.json({
      initialized,
      authenticated: Boolean(actor),
      actor: actor
        ? {
            type: actor.type,
            userId: actor.userId,
            username: actor.username,
            role: actor.role,
            name: actor.name,
            permission: actor.permission,
          }
        : null,
    });
  });

  router.post('/setup', async (req, res) => {
    if (auth.isInitialized()) {
      res.status(400).json({ error: '系统已经初始化过管理员账号，请直接登录' });
      return;
    }
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    let user;
    try {
      user = await auth.initializeFirstAdmin(parsed.data);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '初始化账号失败' });
      return;
    }

    const session = auth.createSession(user.id);
    auth.setSessionCookie(req, res, session.rawToken);
    audit.record({
      userId: user.id,
      actor: {
        type: 'user',
        userId: user.id,
        username: user.username,
        role: user.role,
        name: user.displayName,
        permission: 'read_write',
      },
      action: 'settings.setup_password',
      entityType: 'settings',
      entityId: user.id,
      entityLabel: user.username,
      summary: `首次初始化超级管理员账号「${user.username}」`,
      reversible: false,
    });
    res.json({ ok: true, user });
  });

  router.post('/login', async (req, res) => {
    if (!auth.isInitialized()) {
      res.status(400).json({ error: '请先初始化管理员账号', code: 'NOT_INITIALIZED' });
      return;
    }
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '登录参数无效' });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const loginAccountKey = parsed.data.username.trim().toLowerCase();
    const limit = auth.loginLimiter.check(clientIp, loginAccountKey);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: limit.reason || '登录请求过于频繁，请稍后再试', code: 'RATE_LIMITED' });
      return;
    }

    let result;
    try {
      result = await auth.authenticateCredentials(parsed.data.username, parsed.data.password);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      throw err;
    }

    if (!result.ok) {
      auth.loginLimiter.recordFailure(clientIp, loginAccountKey);
      if (result.reason === 'ACCOUNT_DISABLED') {
        res.status(403).json({ error: '该账号已被管理员禁用', code: 'ACCOUNT_DISABLED' });
        return;
      }
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }

    auth.loginLimiter.recordSuccess(clientIp, loginAccountKey);
    const session = auth.createSession(result.user.id);
    auth.setSessionCookie(req, res, session.rawToken);
    res.json({ ok: true, user: result.user });
  });

  router.post('/register', async (req, res) => {
    if (!auth.isInitialized()) {
      res.status(400).json({ error: '系统尚未初始化，请先由管理员完成初始化', code: 'NOT_INITIALIZED' });
      return;
    }
    const parsed = registerWithInviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '注册参数无效' });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = auth.registerLimiter.check(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: limit.reason || '注册请求过于频繁，请稍后再试', code: 'RATE_LIMITED' });
      return;
    }

    let user;
    try {
      user = await auth.registerWithInvite(parsed.data);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      auth.registerLimiter.recordFailure(clientIp);
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '注册失败' });
      return;
    }

    auth.registerLimiter.recordSuccess(clientIp);
    const session = auth.createSession(user.id);
    auth.setSessionCookie(req, res, session.rawToken);
    audit.record({
      userId: user.id,
      actor: {
        type: 'user',
        userId: user.id,
        username: user.username,
        role: user.role,
        name: user.displayName,
        permission: 'read_write',
      },
      action: 'user.register',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.username,
      summary: `通过邀请码注册账号「${user.username}」`,
      reversible: false,
    });
    res.status(201).json({ ok: true, user });
  });

  router.post('/logout', (req, res) => {
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    auth.deleteSession(cookieToken);
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.post('/password', auth.requireAuth({ webOnly: true }), async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      await auth.changeOwnPassword(req.actor!.userId, parsed.data.currentPassword, parsed.data.newPassword);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '修改密码失败' });
      return;
    }
    const session = auth.createSession(req.actor!.userId);
    auth.setSessionCookie(req, res, session.rawToken);
    audit.record({
      actor: req.actor!,
      action: 'settings.change_password',
      entityType: 'settings',
      entityId: req.actor!.userId,
      entityLabel: req.actor!.username,
      summary: '修改当前账号登录密码',
      reversible: false,
    });
    res.json({ ok: true });
  });

  router.get('/tokens', auth.requireAuth({ webOnly: true }), (req, res) => {
    res.json({ items: auth.listApiTokens(req.actor!.userId) });
  });

  router.post('/tokens', auth.requireAuth({ webOnly: true }), (req, res) => {
    const parsed = tokenCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    const created = auth.createApiToken(req.actor!.userId, parsed.data.name, parsed.data.permission);
    audit.record({
      actor: req.actor!,
      action: 'settings.token_create',
      entityType: 'settings',
      entityId: created.token.id,
      entityLabel: created.token.name,
      summary: `创建智能体密钥「${created.token.name}」（${created.token.permission === 'read_write' ? '读写' : '只读'}）`,
      afterSnapshot: created.token,
      reversible: false,
    });
    res.status(201).json(created);
  });

  router.delete('/tokens/:id', auth.requireAuth({ webOnly: true }), (req, res) => {
    const id = String(req.params.id);
    const ok = auth.revokeApiToken(req.actor!.userId, id);
    if (!ok) {
      res.status(404).json({ error: '密钥不存在或已吊销' });
      return;
    }
    audit.record({
      actor: req.actor!,
      action: 'settings.token_revoke',
      entityType: 'settings',
      entityId: id,
      entityLabel: id,
      summary: `吊销智能体密钥 (${id})`,
      reversible: false,
    });
    res.json({ ok: true });
  });

  return router;
}
