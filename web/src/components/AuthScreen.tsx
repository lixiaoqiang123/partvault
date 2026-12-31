import React, { useState } from 'react';
import { BadgeCheck, Cpu, KeyRound, Moon, ShieldCheck, Sun, Ticket, User, UserPlus } from 'lucide-react';
import type { UserAccount } from '@partvault/shared';
import { api } from '../api/client';

interface AuthScreenProps {
  initialized: boolean;
  dark: boolean;
  onToggleDark: () => void;
  onAuthenticated: (user: UserAccount) => void;
}

type AuthMode = 'login' | 'register';

export const AuthScreen: React.FC<AuthScreenProps> = ({ initialized, dark, onToggleDark, onAuthenticated }) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState(() => (initialized ? '' : 'admin'));
  const [displayName, setDisplayName] = useState(() => (initialized ? '' : '管理员'));
  const [inviteCode, setInviteCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  function switchMode(next: AuthMode) {
    setMode(next);
    setError('');
    setPassword('');
    setConfirm('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    const cleanUser = username.trim().toLowerCase();
    if (!cleanUser) {
      setError('请输入用户名');
      return;
    }

    if (!initialized || mode === 'register') {
      if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(cleanUser)) {
        setError('用户名需为 2-32 位小写字母、数字、点、下划线或连字符，且以字母或数字开头');
        return;
      }
      if (password.length < 6) {
        setError('密码长度至少为 6 位');
        return;
      }
      if (password !== confirm) {
        setError('两次输入的密码不一致');
        return;
      }
      if (initialized && mode === 'register' && !inviteCode.trim()) {
        setError('请输入管理员提供的邀请码');
        return;
      }
    }

    setLoading(true);
    try {
      if (!initialized) {
        const res = await api.setupAdmin({
          username: cleanUser,
          displayName: displayName.trim() || undefined,
          password,
        });
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const res = await api.register({
          inviteCode: inviteCode.trim(),
          username: cleanUser,
          displayName: displayName.trim() || undefined,
          password,
        });
        onAuthenticated(res.user);
      } else {
        const res = await api.login(cleanUser, password);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-[var(--bg-canvas)] relative">
      <button
        type="button"
        onClick={onToggleDark}
        className="pv-btn-ghost fixed top-4 right-4 p-2"
        title={dark ? '切换浅色主题' : '切换深色主题'}
      >
        {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
      </button>

      <div className="w-full max-w-sm pv-card p-6 sm:p-7">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-lg bg-[var(--accent)] text-[var(--on-accent)] flex items-center justify-center shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">PartVault 元件库</h1>
            <p className="text-xs text-[var(--ink-muted)]">
              {!initialized
                ? '首次启动，请创建超级管理员账号'
                : mode === 'login'
                  ? '登录你的独立元件库与 MCP 空间'
                  : '使用管理员签发的邀请码注册新账号'}
            </p>
          </div>
        </div>

        {initialized && (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg)] border border-[var(--border)] mb-4 text-xs">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`py-1.5 rounded-md font-medium transition-colors ${
                mode === 'login'
                  ? 'bg-[var(--surface-2)] text-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              账号登录
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`py-1.5 rounded-md font-medium transition-colors flex items-center justify-center gap-1 ${
                mode === 'register'
                  ? 'bg-[var(--surface-2)] text-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" /> 邀请码注册
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {initialized && mode === 'register' && (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">邀请码</label>
              <div className="relative">
                <Ticket className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  required
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="请输入 pvi_... 邀请码"
                  className="pv-input w-full pl-9 pr-3 py-2 text-sm font-mono-tech"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
              {!initialized ? '管理员用户名' : '用户名'}
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus={!initialized || mode === 'login'}
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={!initialized ? 'admin' : mode === 'login' ? '请输入用户名（默认管理员为 admin）' : '2-32位小写字母/数字（如 zhangsan）'}
                className="pv-input w-full pl-9 pr-3 py-2 text-sm font-mono-tech"
              />
            </div>
          </div>

          {(!initialized || mode === 'register') && (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">显示名称（选填）</label>
              <div className="relative">
                <BadgeCheck className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={!initialized ? '管理员' : '如：张三 / 硬件研发'}
                  className="pv-input w-full pl-9 pr-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
              {!initialized ? '设置密码（至少 6 位）' : mode === 'register' ? '设置登录密码（至少 6 位）' : '密码'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoComplete={mode === 'login' && initialized ? 'current-password' : 'new-password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={!initialized || mode === 'register' ? '请输入至少 6 位密码' : '请输入密码'}
                className="pv-input w-full pl-9 pr-3 py-2 text-sm"
              />
            </div>
          </div>

          {(!initialized || mode === 'register') && (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">确认密码</label>
              <div className="relative">
                <ShieldCheck className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="再次输入密码"
                  className="pv-input w-full pl-9 pr-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          {error && (
            <div className="text-xs px-3 py-2 rounded-md bg-[var(--danger-bg)] text-[var(--danger-ink)]">
              {error}
            </div>
          )}

          <button type="submit" disabled={loading} className="pv-btn-primary w-full py-2.5 text-sm">
            {loading
              ? '正在提交...'
              : !initialized
                ? '初始化管理员并进入'
                : mode === 'register'
                  ? '完成注册并进入'
                  : '登录进入工作台'}
          </button>
        </form>

        <p className="mt-4 text-xs leading-relaxed text-[var(--ink-muted)]">
          {!initialized
            ? '初始化后可在「系统设置 → 账号与邀请码」中为团队成员创建账号或签发邀请码；每个账号的元件库、数据手册与 MCP 密钥严格隔离。'
            : mode === 'register'
              ? '注册成功后系统会自动为你初始化独立的元件分类树与官方域名表，你的库存与 MCP 密钥与其他账号完全隔离。'
              : '每个账号的数据严格隔离；登录后可在「系统设置」生成绑定本账号的专属 MCP / API 密钥。'}
        </p>
      </div>
    </div>
  );
};
