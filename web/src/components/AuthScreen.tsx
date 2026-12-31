import React, { useState } from 'react';
import { Cpu, KeyRound, Moon, ShieldCheck, Sun } from 'lucide-react';
import { api } from '../api/client';

interface AuthScreenProps {
  initialized: boolean;
  dark: boolean;
  onToggleDark: () => void;
  onAuthenticated: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ initialized, dark, onToggleDark, onAuthenticated }) => {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!initialized) {
      if (password.length < 6) {
        setError('主密码至少需要 6 位字符');
        return;
      }
      if (password !== confirm) {
        setError('两次输入的密码不一致');
        return;
      }
    }
    setLoading(true);
    try {
      if (initialized) {
        await api.login(password);
      } else {
        await api.setupPassword(password);
      }
      onAuthenticated();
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
          <div className="w-10 h-10 rounded-lg bg-[var(--accent)] text-white dark:text-[#08131f] flex items-center justify-center shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[var(--ink-primary)]">PartVault 元件库</h1>
            <p className="text-xs text-[var(--ink-muted)]">
              {initialized ? '输入主密码进入工作台' : '首次启动，请先设置访问主密码'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">
              {initialized ? '管理员主密码' : '设置主密码（至少 6 位）'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoFocus
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={initialized ? '请输入主密码' : '请输入至少 6 位密码'}
                className="pv-input w-full pl-9 pr-3 py-2 text-sm"
              />
            </div>
          </div>

          {!initialized && (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1.5">确认主密码</label>
              <div className="relative">
                <ShieldCheck className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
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
            {loading ? '正在验证...' : initialized ? '解锁进入系统' : '初始化密码并进入'}
          </button>
        </form>

        {!initialized && (
          <p className="mt-4 text-xs leading-relaxed text-[var(--ink-muted)]">
            主密码用于网页登录与高危管理操作；登录后可在「系统设置」为外部智能体生成独立可吊销的 MCP / API 密钥。
          </p>
        )}
      </div>
    </div>
  );
};
