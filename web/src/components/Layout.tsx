import React, { useEffect, useState } from 'react';
import {
  Cpu,
  History,
  LogOut,
  Menu,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Shield,
  Sun,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { AuthActorInfo, InventorySummary } from '@partvault/shared';

export type NavSection = 'inventory' | 'audit' | 'trash' | 'settings';

interface LayoutProps {
  actor: AuthActorInfo | null;
  activeNav: NavSection;
  summary: InventorySummary | null;
  dark: boolean;
  onToggleDark: () => void;
  onNavigate: (section: NavSection) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  actor,
  activeNav,
  summary,
  dark,
  onToggleDark,
  onNavigate,
  onLogout,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('pv_nav_collapsed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('pv_nav_collapsed', collapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [collapsed]);

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'inventory', label: '元件库存', icon: <Package className="w-4 h-4 shrink-0" />, badge: summary?.totalComponents },
    { id: 'audit', label: '操作日志', icon: <History className="w-4 h-4 shrink-0" /> },
    {
      id: 'trash',
      label: '回收站',
      icon: <Trash2 className="w-4 h-4 shrink-0" />,
      badge: summary && summary.trashCount > 0 ? summary.trashCount : undefined,
    },
    { id: 'settings', label: '系统设置', icon: <Settings className="w-4 h-4 shrink-0" /> },
  ];

  const renderSidebar = (isCompact: boolean, isMobileDrawer: boolean) => (
    <div className="flex flex-col h-full bg-[var(--surface)]">
      {/* Brand + Collapse Header */}
      <div
        className={`h-12 border-b border-[var(--border)] flex items-center shrink-0 ${
          isCompact ? 'justify-center px-2' : 'justify-between px-3'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onNavigate('inventory');
            setMobileMenuOpen(false);
          }}
          title="PartVault · 元件与官方手册库"
          className={`flex items-center gap-2 text-left min-w-0 ${isCompact ? 'justify-center' : ''}`}
        >
          <span className="w-7 h-7 rounded-md bg-[var(--accent)] text-[var(--on-accent)] flex items-center justify-center shrink-0">
            <Cpu className="w-4 h-4" />
          </span>
          {!isCompact && (
            <div className="min-w-0">
              <div className="text-sm font-semibold leading-tight text-[var(--text)] truncate">PartVault</div>
              <div className="text-[11px] text-[var(--text-muted)] leading-tight truncate">元件与手册库</div>
            </div>
          )}
        </button>

        {isMobileDrawer ? (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            title="关闭导航"
          >
            <X className="w-4 h-4" />
          </button>
        ) : !isCompact ? (
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] shrink-0"
            title="收起为图标栏"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        ) : null}
      </div>

      {/* Primary Nav */}
      <nav className={`p-2 space-y-1 ${isCompact ? 'flex flex-col items-center' : ''}`}>
        {navItems.map((item) => {
          const active = activeNav === item.id;
          const tooltipText = item.badge !== undefined ? `${item.label} (${item.badge})` : item.label;
          return (
            <button
              key={item.id}
              type="button"
              title={tooltipText}
              onClick={() => {
                onNavigate(item.id);
                setMobileMenuOpen(false);
              }}
              className={`relative rounded-md text-sm transition-colors flex items-center ${
                isCompact
                  ? 'w-10 h-10 justify-center'
                  : 'w-full justify-between px-2.5 h-9'
              } ${
                active
                  ? 'bg-[var(--surface-2)] text-[var(--accent)] font-medium'
                  : 'text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {item.icon}
                {!isCompact && <span className="truncate">{item.label}</span>}
              </span>
              {!isCompact && item.badge !== undefined && (
                <span className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg)] text-[var(--text-muted)] pv-tabular">
                  {item.badge}
                </span>
              )}
              {isCompact && item.id === 'trash' && item.badge !== undefined && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--danger)]" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Expand toggle when compact */}
      {!isMobileDrawer && isCompact && (
        <div className="px-2 pt-1 flex justify-center">
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="w-10 h-9 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] transition-colors"
            title="展开导航栏"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Account & Controls Footer */}
      <div className={`mt-auto border-t border-[var(--border)] ${isCompact ? 'p-2 flex flex-col items-center gap-1.5' : 'p-2.5 space-y-2'}`}>
        {actor &&
          (isCompact ? (
            <div
              title={`${actor.name} (@${actor.username})${actor.role === 'admin' ? ' · 管理员' : ''}`}
              className="w-9 h-9 rounded-md bg-[var(--surface-2)] text-[var(--text-muted)] flex items-center justify-center"
            >
              {actor.role === 'admin' ? <Shield className="w-4 h-4" /> : <User className="w-4 h-4" />}
            </div>
          ) : (
            <div className="flex items-center gap-2 px-2 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)]">
              <span className="w-7 h-7 rounded-md bg-[var(--surface-2)] text-[var(--text-muted)] flex items-center justify-center shrink-0">
                {actor.role === 'admin' ? <Shield className="w-3.5 h-3.5" /> : <User className="w-3.5 h-3.5" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-[var(--text)] truncate" title={actor.name}>
                    {actor.name}
                  </span>
                  {actor.role === 'admin' && (
                    <span className="text-[10px] px-1 py-0.2 rounded pv-badge-neutral shrink-0">管理员</span>
                  )}
                </div>
                <div className="font-mono-tech text-[11px] text-[var(--text-muted)] truncate">@{actor.username}</div>
              </div>
            </div>
          ))}

        {isCompact ? (
          <>
            <button
              type="button"
              onClick={onToggleDark}
              className="w-10 h-9 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] transition-colors"
              title={dark ? '切换浅色模式' : '切换深色模式'}
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="w-10 h-9 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors"
              title="退出当前账号"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggleDark}
              className="pv-btn-ghost flex-1 h-8 px-2 text-xs flex items-center justify-center gap-1.5"
            >
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {dark ? '浅色' : '深色'}
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="pv-btn-ghost h-8 px-2 text-[var(--text-muted)] hover:text-[var(--danger)]"
              title="退出当前账号"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="h-screen flex flex-col lg:flex-row overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* Mobile Topbar */}
      <header className="lg:hidden h-12 px-3 flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="p-1.5 rounded-md hover:bg-[var(--surface-2)] text-[var(--text)]"
            title="打开主导航"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="text-sm font-semibold text-[var(--text)]">PartVault</span>
        </div>
        <div className="flex items-center gap-1.5">
          {actor && (
            <span className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded pv-badge-neutral max-w-[96px] truncate">
              @{actor.username}
            </span>
          )}
          <button
            type="button"
            onClick={onToggleDark}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
            title={dark ? '切换浅色模式' : '切换深色模式'}
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--danger)]"
            title="退出当前账号"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Mobile Nav Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-[var(--overlay-scrim)]" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-56 max-w-[80vw] h-full bg-[var(--surface)] border-r border-[var(--border)] z-10">
            {renderSidebar(false, true)}
          </aside>
        </div>
      )}

      {/* Desktop Primary Rail (Expanded 200px or Collapsed 64px) */}
      <aside
        className={`hidden lg:flex lg:flex-col shrink-0 bg-[var(--surface)] border-r border-[var(--border)] transition-[width] duration-150 ${
          collapsed ? 'w-16' : 'w-[200px]'
        }`}
      >
        {renderSidebar(collapsed, false)}
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">{children}</main>
    </div>
  );
};
