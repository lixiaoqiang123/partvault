import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  usernameSchema,
  type ApiToken,
  type AuthActorInfo,
  type InviteCode,
  type TokenPermission,
  type UserAccount,
  type UserRole,
} from '@partvault/shared';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/connection.js';
import { LEGACY_ADMIN_USER_ID } from '../db/schema.js';
import { seedUserDefaults } from '../db/seed.js';
import { HttpError } from '../errors.js';
import type { FileStorage } from './storage.js';

export interface AuthActor extends AuthActorInfo {
  tokenId?: string;
}

declare global {
  namespace Express {
    interface Request {
      actor?: AuthActor;
    }
  }
}

export const SESSION_COOKIE_NAME = 'pv_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Bounded concurrency guard for async scrypt operations to prevent threadpool/memory exhaustion
const MAX_CONCURRENT_SCRYPT = 4;
let activeScryptOps = 0;

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  if (activeScryptOps >= MAX_CONCURRENT_SCRYPT) {
    return Promise.reject(new AuthOverloadError('当前登录校验繁忙，请稍后再试'));
  }
  activeScryptOps += 1;
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      activeScryptOps -= 1;
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export class AuthOverloadError extends Error {
  public readonly status = 429;
  constructor(message: string) {
    super(message);
    this.name = 'AuthOverloadError';
  }
}

export function hashPasswordSync(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)).toString('hex');
  return `${salt}:${derived}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = await scryptAsync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// Constant-time dummy hash used when login username does not exist to prevent timing-based user enumeration
const DUMMY_PASSWORD_HASH = hashPasswordSync('partvault-dummy-timing-guard');

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

interface LockRecord {
  consecutiveFailures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

export class LoginRateLimiter {
  private readonly ipTimestamps = new Map<string, number[]>();
  private readonly lockStates = new Map<string, LockRecord>();
  private globalTimestamps: number[] = [];

  constructor(
    private readonly perIpWindowMs = 60_000,
    private readonly perIpMaxAttempts = 10,
    private readonly globalWindowMs = 60_000,
    private readonly globalMaxAttempts = 40,
  ) {}

  private buildLockKey(ip: string, accountKey?: string): string {
    const normalized = accountKey?.trim().toLowerCase();
    return normalized ? `${ip}::${normalized}` : ip;
  }

  public check(ip: string, accountKey?: string): { allowed: boolean; retryAfterSec: number; reason?: string } {
    const now = Date.now();
    this.globalTimestamps = this.globalTimestamps.filter((t) => now - t < this.globalWindowMs);
    if (this.globalTimestamps.length >= this.globalMaxAttempts) {
      const oldest = this.globalTimestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((this.globalWindowMs - (now - oldest)) / 1000));
      return { allowed: false, retryAfterSec, reason: `全局请求过于频繁，请 ${retryAfterSec} 秒后再试` };
    }

    const lockKey = this.buildLockKey(ip, accountKey);
    const lockRec = this.lockStates.get(lockKey);
    if (lockRec && lockRec.lockedUntil > now) {
      const retryAfterSec = Math.max(1, Math.ceil((lockRec.lockedUntil - now) / 1000));
      return { allowed: false, retryAfterSec, reason: `连续失败次数过多，请 ${retryAfterSec} 秒后再试` };
    }

    const existingTs = this.ipTimestamps.get(ip);
    const activeTs = existingTs ? existingTs.filter((t) => now - t < this.perIpWindowMs) : [];
    if (activeTs.length >= this.perIpMaxAttempts) {
      this.ipTimestamps.set(ip, activeTs);
      const oldest = activeTs[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((this.perIpWindowMs - (now - oldest)) / 1000));
      return { allowed: false, retryAfterSec, reason: `请求过于频繁，请 ${retryAfterSec} 秒后再试` };
    }

    this.globalTimestamps.push(now);
    activeTs.push(now);
    this.ipTimestamps.set(ip, activeTs);

    if (this.ipTimestamps.size > 2000) {
      for (const [k, ts] of this.ipTimestamps.entries()) {
        if (ts.every((t) => now - t >= this.perIpWindowMs)) {
          this.ipTimestamps.delete(k);
        }
      }
    }
    if (this.lockStates.size > 4000) {
      const staleCutoff = now - Math.max(this.perIpWindowMs * 15, 900_000);
      for (const [k, v] of this.lockStates.entries()) {
        if (v.lockedUntil <= now && v.lastFailureAt <= staleCutoff) {
          this.lockStates.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  public recordFailure(ip: string, accountKey?: string): void {
    const now = Date.now();
    const lockKey = this.buildLockKey(ip, accountKey);
    const rec = this.lockStates.get(lockKey) ?? { consecutiveFailures: 0, lockedUntil: 0, lastFailureAt: now };
    rec.consecutiveFailures += 1;
    rec.lastFailureAt = now;
    if (rec.consecutiveFailures >= 5) {
      const backoffSec = Math.min(900, 5 * 2 ** (rec.consecutiveFailures - 5));
      rec.lockedUntil = now + backoffSec * 1000;
    }
    this.lockStates.set(lockKey, rec);
  }

  public recordSuccess(ip: string, accountKey?: string): void {
    // Only clear failure-backoff state for this (ip, account) pair; never erase per-IP sliding rate window
    const lockKey = this.buildLockKey(ip, accountKey);
    this.lockStates.delete(lockKey);
  }
}

interface RawUserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RawInviteRow {
  id: string;
  code_hash: string;
  code_prefix: string;
  note: string;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_by_name?: string | null;
  created_at: string;
}

function mapUser(row: RawUserRow): UserAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    disabledAt: row.disabled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInvite(row: RawInviteRow): InviteCode {
  return {
    id: row.id,
    codePrefix: row.code_prefix,
    note: row.note,
    maxUses: row.max_uses,
    usedCount: row.used_count,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdBy: row.created_by,
    createdByName: row.created_by_name ?? null,
    createdAt: row.created_at,
  };
}

export class AuthService {
  public readonly loginLimiter = new LoginRateLimiter();
  public readonly registerLimiter = new LoginRateLimiter(60_000, 10, 60_000, 30);

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
  ) {
    this.initFromEnvIfNeeded();
  }

  private initFromEnvIfNeeded(): void {
    const initial = this.config.initialAdminPassword.trim();
    if (!this.isInitialized() && initial.length >= 6 && initial.length <= 200) {
      const parsedUser = usernameSchema.safeParse(this.config.initialAdminUsername || 'admin');
      const username = parsedUser.success ? parsedUser.data : 'admin';
      const hashed = hashPasswordSync(initial);
      const now = new Date().toISOString();
      this.db.transaction(() => {
        const cnt = this.db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users')?.cnt ?? 0;
        if (cnt > 0) return;
        const userId = LEGACY_ADMIN_USER_ID;
        this.db.run(
          `INSERT INTO users (id, username, display_name, password_hash, role, disabled_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'admin', NULL, ?, ?)`,
          userId,
          username,
          '管理员',
          hashed,
          now,
          now,
        );
        seedUserDefaults(this.db, userId, true);
      });
    }
  }

  public isInitialized(): boolean {
    const row = this.db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
    return (row?.cnt ?? 0) > 0;
  }

  public getUserById(userId: string): UserAccount | null {
    const row = this.db.get<RawUserRow>('SELECT * FROM users WHERE id = ?', userId);
    return row ? mapUser(row) : null;
  }

  public getUserByUsername(username: string): UserAccount | null {
    const normalized = username.trim().toLowerCase();
    const row = this.db.get<RawUserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', normalized);
    return row ? mapUser(row) : null;
  }

  public async initializeFirstAdmin(input: {
    username?: string;
    displayName?: string;
    password: string;
  }): Promise<UserAccount> {
    if (input.password.length < 6 || input.password.length > 200) {
      throw new HttpError(400, '密码长度须在 6 到 200 位之间');
    }
    const parsedUser = usernameSchema.safeParse(input.username || 'admin');
    if (!parsedUser.success) {
      throw new HttpError(400, parsedUser.error.issues[0]?.message || '用户名格式无效');
    }
    if (this.isInitialized()) {
      throw new HttpError(400, '系统已经初始化过管理员账号，请直接登录');
    }

    const username = parsedUser.data;
    const displayName = (input.displayName ?? '').trim() || (username === 'admin' ? '管理员' : username);
    const hashed = await hashPassword(input.password);
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      const cnt = this.db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users')?.cnt ?? 0;
      if (cnt > 0) {
        throw new HttpError(400, '系统已经初始化过管理员账号，请直接登录');
      }
      const userId = LEGACY_ADMIN_USER_ID;
      this.db.run(
        `INSERT INTO users (id, username, display_name, password_hash, role, disabled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'admin', NULL, ?, ?)`,
        userId,
        username,
        displayName,
        hashed,
        now,
        now,
      );
      this.db.run('DELETE FROM user_sessions');
      seedUserDefaults(this.db, userId, true);
      return this.getUserById(userId)!;
    });
  }

  public async authenticateCredentials(
    username: string,
    password: string,
  ): Promise<{ ok: true; user: UserAccount } | { ok: false; reason: 'INVALID_CREDENTIALS' | 'ACCOUNT_DISABLED' }> {
    if (!username.trim() || password.length === 0 || password.length > 200) {
      return { ok: false, reason: 'INVALID_CREDENTIALS' };
    }
    const normalized = username.trim().toLowerCase();
    const row = this.db.get<RawUserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', normalized);
    if (!row) {
      await verifyPassword(password, DUMMY_PASSWORD_HASH);
      return { ok: false, reason: 'INVALID_CREDENTIALS' };
    }
    const valid = await verifyPassword(password, row.password_hash);
    if (!valid) {
      return { ok: false, reason: 'INVALID_CREDENTIALS' };
    }
    if (row.disabled_at) {
      return { ok: false, reason: 'ACCOUNT_DISABLED' };
    }
    return { ok: true, user: mapUser(row) };
  }

  public async changeOwnPassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new HttpError(400, '新密码长度须在 6 到 200 位之间');
    }
    const row = this.db.get<RawUserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!row || row.disabled_at) {
      throw new HttpError(401, '账号不存在或已被禁用');
    }
    const valid = await verifyPassword(currentPassword, row.password_hash);
    if (!valid) {
      throw new HttpError(401, '当前密码不正确');
    }
    const hashed = await hashPassword(newPassword);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashed, now, userId);
      this.db.run('DELETE FROM user_sessions WHERE user_id = ?', userId);
    });
  }

  /** Emergency CLI password reset (resets specified username, or the earliest admin account). */
  public resetPasswordSyncCli(newPassword: string, username?: string): UserAccount {
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new Error('密码长度须在 6 到 200 位之间');
    }
    const target = username
      ? this.db.get<RawUserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', username.trim().toLowerCase())
      : this.db.get<RawUserRow>("SELECT * FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1");
    if (!target) {
      throw new Error(username ? `未找到用户名为 "${username}" 的账号` : '尚未初始化管理员账号');
    }
    const hashed = hashPasswordSync(newPassword);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ?, disabled_at = NULL, updated_at = ? WHERE id = ?', hashed, now, target.id);
      this.db.run('DELETE FROM user_sessions WHERE user_id = ?', target.id);
    });
    return this.getUserById(target.id)!;
  }

  // ---- Sessions ----

  public createSession(userId: string): { rawToken: string; expiresAt: string } {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    this.db.run(
      'INSERT INTO user_sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      crypto.randomUUID(),
      userId,
      tokenHash,
      expiresAt,
      now.toISOString(),
    );
    this.db.run('DELETE FROM user_sessions WHERE expires_at < ?', now.toISOString());
    return { rawToken, expiresAt };
  }

  public validateSession(rawToken: string | undefined): AuthActor | null {
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const row = this.db.get<{
      session_id: string;
      expires_at: string;
      user_id: string;
      username: string;
      display_name: string;
      role: UserRole;
      disabled_at: string | null;
    }>(
      `SELECT s.id as session_id, s.expires_at, u.id as user_id, u.username, u.display_name, u.role, u.disabled_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      tokenHash,
    );
    if (!row) return null;
    if (row.expires_at < nowIso || row.disabled_at) {
      this.db.run('DELETE FROM user_sessions WHERE id = ?', row.session_id);
      return null;
    }
    return {
      type: 'user',
      userId: row.user_id,
      username: row.username,
      role: row.role,
      name: row.display_name,
      permission: 'read_write',
    };
  }

  public deleteSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    this.db.run('DELETE FROM user_sessions WHERE token_hash = ?', sha256Hex(rawToken));
  }

  // ---- Per-User API / MCP Tokens ----

  public createApiToken(userId: string, name: string, permission: TokenPermission): { token: ApiToken; plainToken: string } {
    const rawSecret = crypto.randomBytes(24).toString('base64url');
    const plainToken = `pv_${rawSecret}`;
    const tokenPrefix = plainToken.slice(0, 10);
    const tokenHash = sha256Hex(plainToken);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO api_tokens (id, user_id, name, token_prefix, token_hash, permission, last_used_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      id,
      userId,
      name,
      tokenPrefix,
      tokenHash,
      permission,
      now,
    );
    return {
      plainToken,
      token: {
        id,
        name,
        tokenPrefix,
        permission,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: now,
      },
    };
  }

  public listApiTokens(userId: string): ApiToken[] {
    const rows = this.db.all<{
      id: string;
      name: string;
      token_prefix: string;
      permission: TokenPermission;
      last_used_at: string | null;
      revoked_at: string | null;
      created_at: string;
    }>(
      'SELECT id, name, token_prefix, permission, last_used_at, revoked_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
      userId,
    );

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      tokenPrefix: r.token_prefix,
      permission: r.permission,
      lastUsedAt: r.last_used_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
    }));
  }

  public revokeApiToken(userId: string, id: string): boolean {
    const now = new Date().toISOString();
    const res = this.db.run(
      'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
      now,
      id,
      userId,
    );
    return Number(res.changes) > 0;
  }

  public authenticateBearerToken(rawToken: string): AuthActor | null {
    const tokenHash = sha256Hex(rawToken);
    const row = this.db.get<{
      id: string;
      user_id: string;
      name: string;
      permission: TokenPermission;
      revoked_at: string | null;
      username: string;
      role: UserRole;
      disabled_at: string | null;
    }>(
      `SELECT t.id, t.user_id, t.name, t.permission, t.revoked_at, u.username, u.role, u.disabled_at
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
      tokenHash,
    );

    if (!row || row.revoked_at || row.disabled_at) return null;
    this.db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', new Date().toISOString(), row.id);
    return {
      type: 'agent',
      userId: row.user_id,
      username: row.username,
      role: row.role,
      name: row.name,
      permission: row.permission,
      tokenId: row.id,
    };
  }

  // ---- Invite Codes & Self-Registration ----

  public createInviteCode(
    adminUserId: string,
    input: { note?: string; maxUses?: number; expiresInDays?: number | null },
  ): { invite: InviteCode; plainCode: string } {
    const rawSecret = crypto.randomBytes(12).toString('base64url');
    const plainCode = `pvi_${rawSecret}`;
    const codePrefix = plainCode.slice(0, 10);
    const codeHash = sha256Hex(plainCode);
    const id = crypto.randomUUID();
    const now = new Date();
    const nowIso = now.toISOString();
    const maxUses = Math.min(Math.max(input.maxUses ?? 1, 1), 100);
    const expiresAt =
      input.expiresInDays !== null && input.expiresInDays !== undefined
        ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
        : null;
    const note = (input.note ?? '').trim();

    this.db.run(
      `INSERT INTO invite_codes (id, code_hash, code_prefix, note, max_uses, used_count, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
      id,
      codeHash,
      codePrefix,
      note,
      maxUses,
      expiresAt,
      adminUserId,
      nowIso,
    );

    const row = this.db.get<RawInviteRow>(
      `SELECT ic.*, u.display_name as created_by_name
       FROM invite_codes ic
       LEFT JOIN users u ON u.id = ic.created_by
       WHERE ic.id = ?`,
      id,
    )!;
    return { invite: mapInvite(row), plainCode };
  }

  public listInviteCodes(): InviteCode[] {
    const rows = this.db.all<RawInviteRow>(
      `SELECT ic.*, u.display_name as created_by_name
       FROM invite_codes ic
       LEFT JOIN users u ON u.id = ic.created_by
       ORDER BY ic.created_at DESC`,
    );
    return rows.map(mapInvite);
  }

  public revokeInviteCode(id: string): boolean {
    const now = new Date().toISOString();
    const res = this.db.run('UPDATE invite_codes SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, id);
    return Number(res.changes) > 0;
  }

  public async registerWithInvite(input: {
    inviteCode: string;
    username: string;
    displayName?: string;
    password: string;
  }): Promise<UserAccount> {
    if (!this.isInitialized()) {
      throw new HttpError(400, '系统尚未完成初始化，请联系管理员先设置初始账号');
    }
    const parsedUser = usernameSchema.safeParse(input.username);
    if (!parsedUser.success) {
      throw new HttpError(400, parsedUser.error.issues[0]?.message || '用户名格式无效');
    }
    if (input.password.length < 6 || input.password.length > 200) {
      throw new HttpError(400, '密码长度须在 6 到 200 位之间');
    }

    const codeHash = sha256Hex(input.inviteCode.trim());
    const preNow = new Date().toISOString();
    const preInvite = this.db.get<RawInviteRow>(
      `SELECT * FROM invite_codes
       WHERE code_hash = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
         AND used_count < max_uses`,
      codeHash,
      preNow,
    );
    if (!preInvite) {
      throw new HttpError(400, '邀请码无效、已过期或已用完');
    }

    const username = parsedUser.data;
    const existing = this.db.get<{ id: string }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username);
    if (existing) {
      throw new HttpError(400, `用户名「${username}」已被占用`);
    }

    const displayName = (input.displayName ?? '').trim() || username;
    const hashed = await hashPassword(input.password);
    const now = new Date().toISOString();
    const newUserId = `u-${crypto.randomUUID()}`;

    return this.db.transaction(() => {
      const consumeRes = this.db.run(
        `UPDATE invite_codes
         SET used_count = used_count + 1
         WHERE code_hash = ?
           AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
           AND used_count < max_uses`,
        codeHash,
        now,
      );
      if (Number(consumeRes.changes) !== 1) {
        throw new HttpError(400, '邀请码无效、已过期或已用完');
      }

      const dup = this.db.get<{ id: string }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username);
      if (dup) {
        throw new HttpError(400, `用户名「${username}」已被占用`);
      }

      this.db.run(
        `INSERT INTO users (id, username, display_name, password_hash, role, disabled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'user', NULL, ?, ?)`,
        newUserId,
        username,
        displayName,
        hashed,
        now,
        now,
      );
      seedUserDefaults(this.db, newUserId, false);
      return this.getUserById(newUserId)!;
    });
  }

  // ---- Admin Account Management (metadata only; never accesses other users' inventory) ----

  public listUsers(): UserAccount[] {
    const rows = this.db.all<RawUserRow>('SELECT * FROM users ORDER BY created_at ASC');
    return rows.map(mapUser);
  }

  public async createUserByAdmin(input: {
    username: string;
    displayName?: string;
    password: string;
    role?: UserRole;
  }): Promise<UserAccount> {
    const parsedUser = usernameSchema.safeParse(input.username);
    if (!parsedUser.success) {
      throw new HttpError(400, parsedUser.error.issues[0]?.message || '用户名格式无效');
    }
    if (input.password.length < 6 || input.password.length > 200) {
      throw new HttpError(400, '密码长度须在 6 到 200 位之间');
    }
    const username = parsedUser.data;
    const dupPre = this.db.get<{ id: string }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username);
    if (dupPre) {
      throw new HttpError(400, `用户名「${username}」已存在`);
    }

    const displayName = (input.displayName ?? '').trim() || username;
    const role: UserRole = input.role === 'admin' ? 'admin' : 'user';
    const hashed = await hashPassword(input.password);
    const now = new Date().toISOString();
    const newUserId = `u-${crypto.randomUUID()}`;

    return this.db.transaction(() => {
      const dup = this.db.get<{ id: string }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username);
      if (dup) {
        throw new HttpError(400, `用户名「${username}」已存在`);
      }
      this.db.run(
        `INSERT INTO users (id, username, display_name, password_hash, role, disabled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        newUserId,
        username,
        displayName,
        hashed,
        role,
        now,
        now,
      );
      seedUserDefaults(this.db, newUserId, false);
      return this.getUserById(newUserId)!;
    });
  }

  public updateUserByAdmin(
    targetUserId: string,
    input: { displayName?: string; role?: UserRole; disabled?: boolean },
    actorUserId: string,
  ): UserAccount {
    return this.db.transaction(() => {
      const target = this.db.get<RawUserRow>('SELECT * FROM users WHERE id = ?', targetUserId);
      if (!target) {
        throw new HttpError(404, '目标账号不存在');
      }
      const nextRole = input.role !== undefined ? input.role : target.role;
      const nextDisabledAt =
        input.disabled !== undefined ? (input.disabled ? (target.disabled_at ?? new Date().toISOString()) : null) : target.disabled_at;

      if (targetUserId === actorUserId) {
        if (nextDisabledAt !== null) {
          throw new HttpError(400, '不能禁用当前正在登录的管理员账号');
        }
        if (nextRole !== 'admin') {
          throw new HttpError(400, '不能取消当前登录账号的管理员角色');
        }
      }

      const losingAdmin = target.role === 'admin' && !target.disabled_at && (nextRole !== 'admin' || nextDisabledAt !== null);
      if (losingAdmin) {
        const otherActiveAdmins =
          this.db.get<{ cnt: number }>(
            "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id != ?",
            targetUserId,
          )?.cnt ?? 0;
        if (otherActiveAdmins === 0) {
          throw new HttpError(400, '系统至少需要保留一个启用的管理员账号');
        }
      }

      const now = new Date().toISOString();
      const nextDisplayName = input.displayName !== undefined ? input.displayName.trim() || target.display_name : target.display_name;
      this.db.run(
        'UPDATE users SET display_name = ?, role = ?, disabled_at = ?, updated_at = ? WHERE id = ?',
        nextDisplayName,
        nextRole,
        nextDisabledAt,
        now,
        targetUserId,
      );

      if (nextDisabledAt !== null) {
        this.db.run('DELETE FROM user_sessions WHERE user_id = ?', targetUserId);
      }

      return this.getUserById(targetUserId)!;
    });
  }

  public async resetUserPasswordByAdmin(
    targetUserId: string,
    newPassword: string,
    actorUserId?: string,
  ): Promise<UserAccount> {
    if (actorUserId && targetUserId === actorUserId) {
      throw new HttpError(400, '请前往「密码安全」标签页验证当前密码后修改自己的密码');
    }
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new HttpError(400, '新密码长度须在 6 到 200 位之间');
    }
    const existing = this.getUserById(targetUserId);
    if (!existing) {
      throw new HttpError(404, '目标账号不存在');
    }
    const hashed = await hashPassword(newPassword);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const res = this.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashed, now, targetUserId);
      if (Number(res.changes) === 0) {
        throw new HttpError(404, '目标账号不存在');
      }
      this.db.run('DELETE FROM user_sessions WHERE user_id = ?', targetUserId);
    });
    return this.getUserById(targetUserId)!;
  }

  public deleteUserByAdmin(targetUserId: string, actorUserId: string, storage: FileStorage): UserAccount {
    if (targetUserId === actorUserId) {
      throw new HttpError(400, '不能删除当前正在登录的管理员账号');
    }

    const { deletedUser, dsHashes, imgBlobs } = this.db.transaction(() => {
      const target = this.db.get<RawUserRow>('SELECT * FROM users WHERE id = ?', targetUserId);
      if (!target) {
        throw new HttpError(404, '目标账号不存在');
      }
      if (target.role === 'admin' && !target.disabled_at) {
        const otherActiveAdmins =
          this.db.get<{ cnt: number }>(
            "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id != ?",
            targetUserId,
          )?.cnt ?? 0;
        if (otherActiveAdmins === 0) {
          throw new HttpError(400, '不能删除最后一个启用的管理员账号');
        }
      }

      const dsRows = this.db.all<{ sha256: string }>('SELECT DISTINCT sha256 FROM datasheets WHERE user_id = ?', targetUserId);
      const activeImgRows = this.db.all<{ sha256: string; mime_type: string }>(
        'SELECT sha256, mime_type FROM component_images WHERE user_id = ?',
        targetUserId,
      );
      const deletedImgRows = this.db.all<{ sha256: string | null; mime_type: string | null }>(
        `SELECT
           json_extract(before_snapshot_json, '$.sha256') as sha256,
           json_extract(before_snapshot_json, '$.mime_type') as mime_type
         FROM audit_logs
         WHERE user_id = ?
           AND action = 'image.delete'
           AND reversible = 1
           AND rolled_back_at IS NULL
           AND before_snapshot_json IS NOT NULL`,
        targetUserId,
      );

      // ON DELETE CASCADE cleans up sessions, tokens, categories, components, datasheets, notes, images, stock_tx, domains, audit_logs
      this.db.run('DELETE FROM users WHERE id = ?', targetUserId);

      const imgMap = new Map<string, string>();
      for (const img of [...activeImgRows, ...deletedImgRows]) {
        if (typeof img.sha256 === 'string' && img.sha256.length > 0 && !imgMap.has(img.sha256)) {
          imgMap.set(img.sha256, typeof img.mime_type === 'string' ? img.mime_type : 'image/png');
        }
      }

      return {
        deletedUser: mapUser(target),
        dsHashes: dsRows.map((d) => d.sha256),
        imgBlobs: Array.from(imgMap.entries()).map(([sha256, mime_type]) => ({ sha256, mime_type })),
      };
    });

    // Free disk blobs no longer referenced by any remaining user
    for (const sha256 of dsHashes) {
      storage.cleanupOrphanDatasheet(this.db, sha256);
    }
    for (const img of imgBlobs) {
      storage.cleanupOrphanImage(this.db, img.sha256, img.mime_type);
    }

    return deletedUser;
  }

  // ---- Request Authentication & Middleware ----

  public resolveRequestActor(req: Request): AuthActor | null {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token) {
        return this.authenticateBearerToken(token);
      }
    }
    const apiKeyHeader = req.headers['x-api-key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
      return this.authenticateBearerToken(apiKeyHeader.trim());
    }
    const sessionCookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    return this.validateSession(sessionCookie);
  }

  public requireAuth(options: { write?: boolean; webOnly?: boolean; adminOnly?: boolean } = {}) {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!this.isInitialized()) {
        res.status(401).json({ error: '系统尚未初始化管理员账号', code: 'NOT_INITIALIZED' });
        return;
      }
      const actor = this.resolveRequestActor(req);
      if (!actor) {
        res.status(401).json({ error: '未授权访问，请先登录或提供有效的智能体密钥', code: 'UNAUTHORIZED' });
        return;
      }
      if (options.adminOnly && (actor.type !== 'user' || actor.role !== 'admin')) {
        res.status(403).json({ error: '该操作仅限管理员在网页端执行', code: 'ADMIN_ONLY' });
        return;
      }
      if (options.webOnly && actor.type !== 'user') {
        res.status(403).json({ error: '该操作仅限账号本人在网页端执行', code: 'WEB_ONLY' });
        return;
      }
      if (options.write && actor.permission !== 'read_write') {
        res.status(403).json({ error: '当前智能体密钥为只读权限，禁止写入操作', code: 'READ_ONLY_TOKEN' });
        return;
      }
      req.actor = actor;
      next();
    };
  }

  public setSessionCookie(req: Request, res: Response, rawToken: string): void {
    const isHttps =
      this.config.cookieSecure === 'true'
        ? true
        : this.config.cookieSecure === 'false'
          ? false
          : req.secure;

    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps,
      maxAge: SESSION_TTL_MS,
      path: '/',
    });
  }

  public clearSessionCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  }
}
