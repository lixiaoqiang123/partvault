import React, { useCallback, useEffect, useState } from 'react';
import type { AuthActorInfo, Category, InventorySummary, UserAccount } from '@partvault/shared';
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
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('pv_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const [authChecked, setAuthChecked] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [actor, setActor] = useState<AuthActorInfo | null>(null);

  const [nav, setNav] = useState<NavSection>('inventory');
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [initialDatasheetId, setInitialDatasheetId] = useState<string | null>(null);
  const [inventoryRefreshSeq, setInventoryRefreshSeq] = useState(0);

  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  const clearSessionState = useCallback(() => {
    setAuthenticated(false);
    setActor(null);
    setSummary(null);
    setCategories([]);
    setSelectedComponentId(null);
    setInitialDatasheetId(null);
    setNav('inventory');
    if (window.location.hash.startsWith('#/component/')) {
      window.location.hash = '';
    }
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setInitialized(status.initialized);
      setAuthenticated(status.authenticated);
      setActor(status.actor);
    } catch {
      clearSessionState();
    } finally {
      setAuthChecked(true);
    }
  }, [clearSessionState]);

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
      clearSessionState();
    });
    checkAuth();
    return () => setUnauthorizedHandler(null);
  }, [checkAuth, clearSessionState]);

  useEffect(() => {
    if (authenticated && actor) {
      refreshGlobal();
    }
  }, [authenticated, actor, refreshGlobal]);

  // Sync URL hash for deep links & browser back/forward on component detail drawer
  useEffect(() => {
    function syncFromHash() {
      const h = window.location.hash;
      const m = h.match(/^#\/component\/([^?]+)/);
      if (m) {
        setNav('inventory');
        setSelectedComponentId(decodeURIComponent(m[1]));
      } else {
        setSelectedComponentId(null);
        setInitialDatasheetId(null);
      }
    }
    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);

  const openComponent = useCallback((id: string, datasheetId?: string | null) => {
    setSelectedComponentId(id);
    setInitialDatasheetId(datasheetId ?? null);
    window.location.hash = `#/component/${encodeURIComponent(id)}`;
  }, []);

  const closeComponent = useCallback(() => {
    setSelectedComponentId(null);
    setInitialDatasheetId(null);
    if (window.location.hash.startsWith('#/component/')) {
      window.location.hash = '';
    }
  }, []);

  function handleNavigate(section: NavSection) {
    setNav(section);
    closeComponent();
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    clearSessionState();
  }

  function handleAuthenticated(user: UserAccount) {
    setInitialized(true);
    setAuthenticated(true);
    setActor({
      type: 'user',
      userId: user.id,
      username: user.username,
      role: user.role,
      name: user.displayName,
      permission: 'read_write',
    });
    setNav('inventory');
    setSelectedComponentId(null);
    setInitialDatasheetId(null);
    if (window.location.hash.startsWith('#/component/')) {
      window.location.hash = '';
    }
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-sm text-[var(--text-muted)]">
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
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <Layout
      key={actor?.userId ?? 'anon'}
      actor={actor}
      activeNav={nav}
      summary={summary}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
      onNavigate={handleNavigate}
      onLogout={handleLogout}
    >
      {nav === 'inventory' ? (
        <div className="relative flex-1 min-h-0 flex overflow-hidden">
          {/* Keep InventoryPage mounted while detail drawer is open to preserve exact scroll & filter state */}
          <InventoryPage
            categories={categories}
            summary={summary}
            selectedComponentId={selectedComponentId}
            refreshSeq={inventoryRefreshSeq}
            onSelectComponent={openComponent}
            onDataChanged={refreshGlobal}
          />

          {/* Right Slide-Over Component Detail & Datasheet Reader Drawer */}
          {selectedComponentId && (
            <div className="fixed inset-0 z-30 flex justify-end">
              <div
                className="fixed inset-0 bg-[var(--overlay-scrim)]"
                onClick={closeComponent}
              />
              <div className="relative z-10 w-full lg:w-[min(90vw,1160px)] h-full bg-[var(--surface)] border-l border-[var(--border)] flex flex-col overflow-hidden shadow-2xl">
                <ComponentDetailPage
                  mode="drawer"
                  componentId={selectedComponentId}
                  initialDatasheetId={initialDatasheetId}
                  categories={categories}
                  onBack={closeComponent}
                  onDataChanged={() => {
                    void refreshGlobal();
                    setInventoryRefreshSeq((n) => n + 1);
                  }}
                />
              </div>
            </div>
          )}
        </div>
      ) : nav === 'audit' ? (
        <AuditLogPage onDataChanged={refreshGlobal} />
      ) : nav === 'trash' ? (
        <TrashPage onDataChanged={refreshGlobal} />
      ) : (
        <SettingsPage actor={actor} categories={categories} onDataChanged={refreshGlobal} />
      )}
    </Layout>
  );
};
