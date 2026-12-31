import React, { useCallback, useEffect, useState } from 'react';
import type { Category, InventorySummary } from '@partvault/shared';
import { api, setUnauthorizedHandler } from './api/client';
import { AuthScreen } from './components/AuthScreen';
import { Layout, type NavSection } from './components/Layout';
import { AuditLogPage } from './pages/AuditLogPage';
import { ComponentDetailPage } from './pages/ComponentDetailPage';
import { InventoryPage } from './pages/InventoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { TrashPage } from './pages/TrashPage';

export const App: React.FC = () => {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('pv_theme');
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('pv_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const [authChecked, setAuthChecked] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  const [nav, setNav] = useState<NavSection>('inventory');
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [quickFilterSignal, setQuickFilterSignal] = useState<{
    filter: 'lowStock' | 'missingDatasheet' | 'needsVerification' | null;
    seq: number;
  }>({ filter: null, seq: 0 });

  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setInitialized(status.initialized);
      setAuthenticated(status.authenticated);
    } catch {
      setAuthenticated(false);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  const refreshGlobal = useCallback(async () => {
    try {
      const [sum, cats] = await Promise.all([api.getSummary(), api.listCategories()]);
      setSummary(sum);
      setCategories(cats.items);
    } catch {
      // Handled by 401 listener if session expired
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthenticated(false);
    });
    checkAuth();
    return () => setUnauthorizedHandler(null);
  }, [checkAuth]);

  useEffect(() => {
    if (authenticated) {
      refreshGlobal();
    }
  }, [authenticated, refreshGlobal]);

  // Sync URL hash for clean browser back/forward on component detail
  useEffect(() => {
    function syncFromHash() {
      const h = window.location.hash;
      const m = h.match(/^#\/component\/(.+)$/);
      if (m) {
        setNav('inventory');
        setSelectedComponentId(decodeURIComponent(m[1]));
      } else {
        setSelectedComponentId(null);
      }
    }
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  function openComponent(id: string) {
    setSelectedComponentId(id);
    window.location.hash = `#/component/${encodeURIComponent(id)}`;
  }

  function closeComponent() {
    setSelectedComponentId(null);
    if (window.location.hash.startsWith('#/component/')) {
      window.location.hash = '';
    }
  }

  function handleNavigate(
    section: NavSection,
    quickFilter?: 'lowStock' | 'missingDatasheet' | 'needsVerification',
  ) {
    setNav(section);
    closeComponent();
    if (section === 'inventory' && quickFilter) {
      setQuickFilterSignal((prev) => ({ filter: quickFilter, seq: prev.seq + 1 }));
    }
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    setAuthenticated(false);
    setSummary(null);
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-sm text-[var(--ink-muted)]">
        正在连接元件管理系统...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthScreen
        initialized={initialized}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        onAuthenticated={() => {
          setInitialized(true);
          setAuthenticated(true);
        }}
      />
    );
  }

  return (
    <Layout
      activeNav={nav}
      summary={summary}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
      onNavigate={handleNavigate}
      onLogout={handleLogout}
    >
      {nav === 'inventory' && selectedComponentId ? (
        <ComponentDetailPage
          componentId={selectedComponentId}
          categories={categories}
          onBack={closeComponent}
          onDataChanged={refreshGlobal}
        />
      ) : nav === 'inventory' ? (
        <InventoryPage
          categories={categories}
          quickFilterSignal={quickFilterSignal}
          onSelectComponent={openComponent}
          onDataChanged={refreshGlobal}
        />
      ) : nav === 'audit' ? (
        <AuditLogPage onDataChanged={refreshGlobal} />
      ) : nav === 'trash' ? (
        <TrashPage onDataChanged={refreshGlobal} />
      ) : (
        <SettingsPage categories={categories} onDataChanged={refreshGlobal} />
      )}
    </Layout>
  );
};
