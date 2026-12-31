import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { ApiToken, TokenPermission } from '@partvault/shared';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/connection.js';

export interface AuthActor {
  type: 'admin' | 'agent';
  name: string;
  permission: TokenPermission;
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

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

interface LoginAttemptRecord {
  timestamps: number[];
  consecutiveFailures: number;
  lockedUntil: number;
}

export class LoginRateLimiter {
  private readonly ipAttempts = new Map<string, LoginAttemptRecord>();
  private globalTimestamps: number[] = [];

  constructor(
    private readonly perIpWindowMs = 60_000,
    private readonly perIpMaxAttempts = 10,
    private readonly globalWindowMs = 60_000,
    private readonly globalMaxAttempts = 40,
  ) {}

  public check(ip: string): { allowed: boolean; retryAfterSec: number; reason?: string } {
    const now = Date.now();
    this.globalTimestamps = this.globalTimestamps.filter((t) => now - t < this.globalWindowMs);
    if (this.globalTimestamps.length >= this.globalMaxAttempts) {
      const oldest = this.globalTimestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((this.globalWindowMs - (now - oldest)) / 1000));
      return { allowed: false, retryAfterSec, reason: `全局登录请求过于频繁，请 ${retryAfterSec} 秒后再试` };
    }

    const rec = this.ipAttempts.get(ip);
    if (rec) {
      if (rec.lockedUntil > now) {
        const retryAfterSec = Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000));
        return { allowed: false, retryAfterSec, reason: `密码连续错误次数过多，请 ${retryAfterSec} 秒后再试` };
      }
      rec.timestamps = rec.timestamps.filter((t) => now - t < this.perIpWindowMs);
      if (rec.timestamps.length >= this.perIpMaxAttempts) {
        const oldest = rec.timestamps[0] ?? now;
        const retryAfterSec = Math.max(1, Math.ceil((this.perIpWindowMs - (now - oldest)) / 1000));
        return { allowed: false, retryAfterSec, reason: `请求过于频繁，请 ${retryAfterSec} 秒后再试` };
      }
    }

    this.globalTimestamps.push(now);
    const nextRec: LoginAttemptRecord = rec ?? { timestamps: [], consecutiveFailures: 0, lockedUntil: 0 };
    nextRec.timestamps.push(now);
    this.ipAttempts.set(ip, nextRec);

    // Opportunistic cleanup to keep map bounded
    if (this.ipAttempts.size > 2000) {
      for (const [k, v] of this.ipAttempts.entries()) {
        if (v.lockedUntil <= now && v.timestamps.every((t) => now - t >= this.perIpWindowMs)) {
          this.ipAttempts.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  public recordFailure(ip: string): void {
    const now = Date.now();
    const rec = this.ipAttempts.get(ip) ?? { timestamps: [now], consecutiveFailures: 0, lockedUntil: 0 };
    rec.consecutiveFailures += 1;
    // Exponential backoff starting from 5th consecutive failure: 5s, 10s, 20s, 40s ... capped at 15 min
    if (rec.consecutiveFailures >= 5) {
      const backoffSec = Math.min(900, 5 * 2 ** (rec.consecutiveFailures - 5));
      rec.lockedUntil = now + backoffSec * 1000;
    }
    this.ipAttempts.set(ip, rec);
  }

  public recordSuccess(ip: string): void {
    this.ipAttempts.delete(ip);
  }
}

export class AuthService {
  public readonly loginLimiter = new LoginRateLimiter();

  constructor(
    private readonly db: AppDatabase,
    private readonly config: AppConfig,
  ) {
    this.initFromEnvIfNeeded();
  }

  private initFromEnvIfNeeded(): void {
    const initial = this.config.initialAdminPassword.trim();
    if (!this.isInitialized() && initial.length >= 6 && initial.length <= 200) {
      const hashed = hashPasswordSync(initial);
      const now = new Date().toISOString();
      this.db.transaction(() => {
        this.db.run(
          `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
          'admin_password_hash',
          hashed,
          now,
        );
      });
    }
  }

  public isInitialized(): boolean {
    return Boolean(this.getPasswordHash());
  }

  public getPasswordHash(): string | null {
    const row = this.db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', 'admin_password_hash');
    return row?.value ?? null;
  }

  private persistPasswordHash(hashed: string): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        'admin_password_hash',
        hashed,
        now,
      );
      // Invalidate old sessions when password changes
      this.db.run('DELETE FROM admin_sessions');
    });
  }

  public async initializeAdminPassword(newPassword: string): Promise<void> {
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new Error('密码长度须在 6 到 200 位之间');
    }
    if (this.isInitialized()) {
      throw new Error('系统已经初始化过主密码，请直接登录');
    }
    const hashed = await hashPassword(newPassword);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const res = this.db.run(
        `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
        'admin_password_hash',
        hashed,
        now,
      );
      if (Number(res.changes) !== 1) {
        throw new Error('系统已经初始化过主密码，请直接登录');
      }
      this.db.run('DELETE FROM admin_sessions');
    });
  }

  public setAdminPasswordSync(newPassword: string): void {
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new Error('密码长度须在 6 到 200 位之间');
    }
    this.persistPasswordHash(hashPasswordSync(newPassword));
  }

  public async setAdminPassword(newPassword: string): Promise<void> {
    if (newPassword.length < 6 || newPassword.length > 200) {
      throw new Error('密码长度须在 6 到 200 位之间');
    }
    const hashed = await hashPassword(newPassword);
    this.persistPasswordHash(hashed);
  }

  public async verifyAdminPassword(password: string): Promise<boolean> {
    if (password.length > 200) return false;
    const stored = this.getPasswordHash();
    if (!stored) return false;
    return verifyPassword(password, stored);
  }

  public createSession(): { rawToken: string; expiresAt: string } {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    this.db.run(
      'INSERT INTO admin_sessions (id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)',
      crypto.randomUUID(),
      tokenHash,
      expiresAt,
      now.toISOString(),
    );
    this.db.run('DELETE FROM admin_sessions WHERE expires_at < ?', now.toISOString());
    return { rawToken, expiresAt };
  }

  public validateSession(rawToken: string | undefined): boolean {
    if (!rawToken) return false;
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const session = this.db.get<{ id: string; expires_at: string }>(
      'SELECT id, expires_at FROM admin_sessions WHERE token_hash = ?',
      tokenHash,
    );
    if (!session) return false;
    if (session.expires_at < nowIso) {
      this.db.run('DELETE FROM admin_sessions WHERE id = ?', session.id);
      return false;
    }
    return true;
  }

  public deleteSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    this.db.run('DELETE FROM admin_sessions WHERE token_hash = ?', sha256Hex(rawToken));
  }

  public createApiToken(name: string, permission: TokenPermission): { token: ApiToken; plainToken: string } {
    const rawSecret = crypto.randomBytes(24).toString('base64url');
    const plainToken = `pv_${rawSecret}`;
    const tokenPrefix = plainToken.slice(0, 10);
    const tokenHash = sha256Hex(plainToken);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO api_tokens (id, name, token_prefix, token_hash, permission, last_used_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      id,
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

  public listApiTokens(): ApiToken[] {
    const rows = this.db.all<{
      id: string;
      name: string;
      token_prefix: string;
      permission: TokenPermission;
      last_used_at: string | null;
      revoked_at: string | null;
      created_at: string;
    }>('SELECT id, name, token_prefix, permission, last_used_at, revoked_at, created_at FROM api_tokens ORDER BY created_at DESC');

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

  public revokeApiToken(id: string): boolean {
    const now = new Date().toISOString();
    const res = this.db.run('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, id);
    return Number(res.changes) > 0;
  }

  public authenticateBearerToken(rawToken: string): AuthActor | null {
    const tokenHash = sha256Hex(rawToken);
    const row = this.db.get<{
      id: string;
      name: string;
      permission: TokenPermission;
      revoked_at: string | null;
    }>('SELECT id, name, permission, revoked_at FROM api_tokens WHERE token_hash = ?', tokenHash);

    if (!row || row.revoked_at) return null;
    this.db.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', new Date().toISOString(), row.id);
    return {
      type: 'agent',
      name: row.name,
      permission: row.permission,
      tokenId: row.id,
    };
  }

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
    if (this.validateSession(sessionCookie)) {
      return {
        type: 'admin',
        name: '管理员',
        permission: 'read_write',
      };
    }
    return null;
  }

  public requireAuth(options: { write?: boolean; adminOnly?: boolean } = {}) {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!this.isInitialized()) {
        res.status(401).json({ error: '系统尚未初始化主密码', code: 'NOT_INITIALIZED' });
        return;
      }
      const actor = this.resolveRequestActor(req);
      if (!actor) {
        res.status(401).json({ error: '未授权访问，请先登录或提供有效的智能体密钥', code: 'UNAUTHORIZED' });
        return;
      }
      if (options.adminOnly && actor.type !== 'admin') {
        res.status(403).json({ error: '该操作仅限管理员在网页端执行', code: 'ADMIN_ONLY' });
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
