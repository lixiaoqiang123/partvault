import React, { useState } from 'react';
import {
  AlertTriangle,
  BookX,
  Cpu,
  HelpCircle,
  History,
  LogOut,
  Menu,
  Moon,
  Package,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { InventorySummary } from '@partvault/shared';

export type NavSection = 'inventory' | 'audit' | 'trash' | 'settings';

interface LayoutProps {
  activeNav: NavSection;
  summary: InventorySummary | null;
  dark: boolean;
  onToggleDark: () => void;
  onNavigate: (section: NavSection, quickFilter?: 'lowStock' | 'missingDatasheet' | 'needsVerification') => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  activeNav,
  summary,
  dark,
  onToggleDark,
  onNavigate,
  onLogout,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'inventory', label: '元件库存', icon: <Package className="w-4 h-4" />, badge: summary?.totalComponents },
    { id: 'audit', label: '操作日志', icon: <History className="w-4 h-4" /> },
    { id: 'trash', label: '回收站', icon: <Trash2 className="w-4 h-4" />, badge: summary && summary.trashCount > 0 ? summary.trashCount : undefined },
    { id: 'settings', label: '系统设置', icon: <Settings className="w-4 h-4" /> },
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="h-14 px-4 flex items-center justify-between border-b border-[var(--border-color)]">
        <button
          type="button"
          onClick={() => {
            onNavigate('inventory');
            setMobileMenuOpen(false);
          }}
          className="flex items-center gap-2.5 text-left"
        >
          <span className="w-7 h-7 rounded-md bg-[var(--accent)] text-white dark:text-[#08131f] flex items-center justify-center">
            <Cpu className="w-4 h-4" />
          </span>
          <div>
            <div className="text-sm font-semibold leading-tight text-[var(--ink-primary)]">PartVault</div>
            <div className="text-[11px] text-[var(--ink-muted)] leading-tight">元件与官方手册库</div>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-hover)]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="p-2.5 space-y-0.5">
        {navItems.map((item) => {
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigate(item.id);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-sm transition-colors ${
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined && (
                <span className="font-mono-tech text-xs px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {summary && (
        <div className="px-3 pt-3 mt-1 border-t border-[var(--border-color)] space-y-1.5">
          <div className="px-1.5 text-xs font-medium text-[var(--ink-muted)]">快捷状态筛选</div>
          <button
            type="button"
            onClick={() => {
              onNavigate('inventory', 'lowStock');
              setMobileMenuOpen(false);
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)]"
          >
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--warn-ink)]" />
              低库存预警
            </span>
            <span
              className={`font-mono-tech px-1.5 py-0.5 rounded ${
                summary.lowStockCount > 0 ? 'bg-[var(--warn-bg)] text-[var(--warn-ink)] font-medium' : 'text-[var(--ink-muted)]'
              }`}
            >
              {summary.lowStockCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigate('inventory', 'missingDatasheet');
              setMobileMenuOpen(false);
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)]"
          >
            <span className="flex items-center gap-2">
              <BookX className="w-3.5 h-3.5 text-[var(--accent)]" />
              缺数据手册
            </span>
            <span className="font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
              {summary.missingDatasheetCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigate('inventory', 'needsVerification');
              setMobileMenuOpen(false);
            }}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)]"
          >
            <span className="flex items-center gap-2">
              <HelpCircle className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
              待核实型号
            </span>
            <span className="font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
              {summary.needsVerificationCount}
            </span>
          </button>

          <div className="pt-2 px-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
            <span>已收录手册</span>
            <span className="font-mono-tech">{summary.totalDatasheets} 份</span>
          </div>
          <div className="px-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
            <span>实物/订单图</span>
            <span className="font-mono-tech">{summary.totalImages} 张</span>
          </div>
        </div>
      )}

      <div className="mt-auto p-3 border-t border-[var(--border-color)] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggleDark}
          className="pv-btn-ghost flex-1 py-1.5 px-2.5 text-xs flex items-center justify-center gap-1.5"
        >
          {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          {dark ? '浅色模式' : '深色模式'}
        </button>
        <button
          type="button"
          onClick={onLogout}
          className="pv-btn-ghost p-1.5 text-[var(--ink-muted)] hover:text-[var(--danger-ink)]"
          title="锁定退出"
        >
          <LogOut className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-screen flex flex-col lg:flex-row overflow-hidden bg-[var(--bg-canvas)]">
      {/* Mobile Topbar */}
      <header className="lg:hidden h-12 px-3 flex items-center justify-between border-b border-[var(--border-color)] bg-[var(--bg-surface)] shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] text-[var(--ink-primary)]"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="text-sm font-semibold text-[var(--ink-primary)]">PartVault 元件库</span>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={onToggleDark} className="p-1.5 rounded-md text-[var(--ink-secondary)]">
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button type="button" onClick={onLogout} className="p-1.5 rounded-md text-[var(--ink-secondary)]">
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-black/45" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[82vw] h-full bg-[var(--bg-surface)] border-r border-[var(--border-color)] z-10">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Desktop Rail */}
      <aside className="hidden lg:flex lg:flex-col w-56 shrink-0 bg-[var(--bg-surface)] border-r border-[var(--border-color)]">
        {sidebarContent}
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">{children}</main>
    </div>
  );
};
