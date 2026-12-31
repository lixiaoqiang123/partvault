import { Router } from 'express';
import {
  inviteCreateSchema,
  userCreateSchema,
  userResetPasswordSchema,
  userUpdateSchema,
} from '@partvault/shared';
import { HttpError } from '../errors.js';
import type { AuditService } from '../services/audit.js';
import { AuthOverloadError, type AuthService } from '../services/auth.js';
import type { FileStorage } from '../services/storage.js';

export function createUsersRouter(auth: AuthService, audit: AuditService, storage: FileStorage): Router {
  const router = Router();

  router.get('/', auth.requireAuth({ adminOnly: true }), (_req, res) => {
    res.json({ items: auth.listUsers() });
  });

  router.post('/', auth.requireAuth({ adminOnly: true }), async (req, res) => {
    const parsed = userCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      const created = await auth.createUserByAdmin(parsed.data);
      audit.record({
        actor: req.actor!,
        action: 'admin.user_create',
        entityType: 'user',
        entityId: created.id,
        entityLabel: created.username,
        summary: `创建账号「${created.displayName} (@${created.username})」（${created.role === 'admin' ? '管理员' : '普通用户'}）`,
        afterSnapshot: created,
        reversible: false,
      });
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '创建账号失败' });
    }
  });

  router.patch('/:id', auth.requireAuth({ adminOnly: true }), (req, res) => {
    const parsed = userUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      const updated = auth.updateUserByAdmin(String(req.params.id), parsed.data, req.actor!.userId);
      audit.record({
        actor: req.actor!,
        action: 'admin.user_update',
        entityType: 'user',
        entityId: updated.id,
        entityLabel: updated.username,
        summary: `更新账号「${updated.username}」（角色：${updated.role === 'admin' ? '管理员' : '普通用户'}，状态：${updated.disabledAt ? '已禁用' : '正常'}）`,
        afterSnapshot: updated,
        reversible: false,
      });
      res.json(updated);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '更新账号失败' });
    }
  });

  router.post('/:id/reset-password', auth.requireAuth({ adminOnly: true }), async (req, res) => {
    const parsed = userResetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      const user = await auth.resetUserPasswordByAdmin(String(req.params.id), parsed.data.newPassword, req.actor!.userId);
      audit.record({
        actor: req.actor!,
        action: 'admin.user_reset_password',
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.username,
        summary: `重置账号「${user.username}」的登录密码`,
        reversible: false,
      });
      res.json({ ok: true, user });
    } catch (err) {
      if (err instanceof AuthOverloadError) {
        res.setHeader('Retry-After', '2');
        res.status(429).json({ error: err.message, code: 'RATE_LIMITED' });
        return;
      }
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '重置密码失败' });
    }
  });

  router.delete('/:id', auth.requireAuth({ adminOnly: true }), (req, res) => {
    try {
      const deleted = auth.deleteUserByAdmin(String(req.params.id), req.actor!.userId, storage);
      audit.record({
        actor: req.actor!,
        action: 'admin.user_delete',
        entityType: 'user',
        entityId: deleted.id,
        entityLabel: deleted.username,
        summary: `删除账号「${deleted.displayName} (@${deleted.username})」及其全部隔离数据`,
        beforeSnapshot: deleted,
        reversible: false,
      });
      res.json({ ok: true });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : '删除账号失败' });
    }
  });

  return router;
}

export function createInvitesRouter(auth: AuthService, audit: AuditService): Router {
  const router = Router();

  router.get('/', auth.requireAuth({ adminOnly: true }), (_req, res) => {
    res.json({ items: auth.listInviteCodes() });
  });

  router.post('/', auth.requireAuth({ adminOnly: true }), (req, res) => {
    const parsed = inviteCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    const created = auth.createInviteCode(req.actor!.userId, parsed.data);
    audit.record({
      actor: req.actor!,
      action: 'admin.invite_create',
      entityType: 'invite',
      entityId: created.invite.id,
      entityLabel: created.invite.codePrefix,
      summary: `生成注册邀请码「${created.invite.codePrefix}••••」（可用 ${created.invite.maxUses} 次${created.invite.note ? `，备注：${created.invite.note}` : ''}）`,
      afterSnapshot: created.invite,
      reversible: false,
    });
    res.status(201).json(created);
  });

  router.delete('/:id', auth.requireAuth({ adminOnly: true }), (req, res) => {
    const id = String(req.params.id);
    const ok = auth.revokeInviteCode(id);
    if (!ok) {
      res.status(404).json({ error: '邀请码不存在或已吊销' });
      return;
    }
    audit.record({
      actor: req.actor!,
      action: 'admin.invite_revoke',
      entityType: 'invite',
      entityId: id,
      entityLabel: id,
      summary: `吊销注册邀请码 (${id})`,
      reversible: false,
    });
    res.json({ ok: true });
  });

  return router;
}
