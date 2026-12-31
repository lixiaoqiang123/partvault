import { Router } from 'express';
import { z } from 'zod';
import { tokenCreateSchema } from '@partvault/shared';
import type { AuditService } from '../services/audit.js';
import { AuthOverloadError, SESSION_COOKIE_NAME, type AuthService } from '../services/auth.js';

const setupPasswordSchema = z.object({
  password: z.string().min(6, '密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
});

const loginPasswordSchema = z.object({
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
      actor: actor ? { type: actor.type, name: actor.name, permission: actor.permission } : null,
    });
  });

  router.post('/setup', async (req, res) => {
    if (auth.isInitialized()) {
      res.status(400).json({ error: '系统已经初始化过主密码，请直接登录' });
      return;
    }
    const parsed = setupPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      await auth.initializeAdminPassword(parsed.data.password);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : '初始化密码失败' });
      return;
    }
    const session = auth.createSession();
    auth.setSessionCookie(req, res, session.rawToken);
    audit.record({
      actor: { type: 'admin', name: '管理员', permission: 'read_write' },
      action: 'settings.setup_password',
      entityType: 'settings',
      entityId: 'admin_password',
      entityLabel: '主密码',
      summary: '首次初始化管理员主密码',
      reversible: false,
    });
    res.json({ ok: true });
  });

  router.post('/login', async (req, res) => {
    if (!auth.isInitialized()) {
      res.status(400).json({ error: '请先设置初始管理员密码', code: 'NOT_INITIALIZED' });
      return;
    }
    const parsed = loginPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '密码格式无效' });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = auth.loginLimiter.check(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: limit.reason || '登录请求过于频繁，请稍后再试', code: 'RATE_LIMITED' });
      return;
    }

    let ok = false;
    try {
      ok = await auth.verifyAdminPassword(parsed.data.password);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      throw err;
    }

    if (!ok) {
      auth.loginLimiter.recordFailure(clientIp);
      res.status(401).json({ error: '密码错误' });
      return;
    }

    auth.loginLimiter.recordSuccess(clientIp);
    const session = auth.createSession();
    auth.setSessionCookie(req, res, session.rawToken);
    res.json({ ok: true });
  });

  router.post('/logout', (req, res) => {
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    auth.deleteSession(cookieToken);
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.post('/password', auth.requireAuth({ adminOnly: true }), async (req, res) => {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      const valid = await auth.verifyAdminPassword(parsed.data.currentPassword);
      if (!valid) {
        res.status(401).json({ error: '当前密码不正确' });
        return;
      }
      await auth.setAdminPassword(parsed.data.newPassword);
    } catch (err) {
      const status = err instanceof AuthOverloadError ? 429 : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '修改密码失败' });
      return;
    }
    const session = auth.createSession();
    auth.setSessionCookie(req, res, session.rawToken);
    audit.record({
      actor: req.actor!,
      action: 'settings.change_password',
      entityType: 'settings',
      entityId: 'admin_password',
      entityLabel: '主密码',
      summary: '修改管理员登录主密码',
      reversible: false,
    });
    res.json({ ok: true });
  });

  router.get('/tokens', auth.requireAuth({ adminOnly: true }), (_req, res) => {
    res.json({ items: auth.listApiTokens() });
  });

  router.post('/tokens', auth.requireAuth({ adminOnly: true }), (req, res) => {
    const parsed = tokenCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    const created = auth.createApiToken(parsed.data.name, parsed.data.permission);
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

  router.delete('/tokens/:id', auth.requireAuth({ adminOnly: true }), (req, res) => {
    const id = String(req.params.id);
    const ok = auth.revokeApiToken(id);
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
