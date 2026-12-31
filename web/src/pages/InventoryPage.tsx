import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookX,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  Filter,
  FolderTree,
  HelpCircle,
  Minus,
  Plus,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  DOC_TYPE_LABELS,
  type Category,
  type ComponentImage,
  type ComponentItem,
  type Datasheet,
  type InventorySummary,
} from '@partvault/shared';
import { api, copyTextToClipboard, formatStockDisplay } from '../api/client';
import { ComponentFormModal } from '../components/ComponentFormModal';
import { DatasheetUploadModal } from '../components/DatasheetUploadModal';
import { ImageLightbox } from '../components/ImageLightbox';
import { StockAdjustModal } from '../components/StockAdjustModal';

interface InventoryPageProps {
  categories: Category[];
  summary: InventorySummary | null;
  selectedComponentId: string | null;
  refreshSeq: number;
  onSelectComponent: (id: string, datasheetId?: string | null) => void;
  onDataChanged: () => void;
}

interface DatasheetPopoverState {
  componentId: string;
  items: Datasheet[];
  loading: boolean;
  top: number;
  right: number;
  openUpward: boolean;
}

const INVENTORY_PAGE_SIZE = 100;

function buildSecondaryLine(item: ComponentItem): string {
  const parts: string[] = [];
  if (item.name) parts.push(item.name);
  if (item.manufacturer) parts.push(item.manufacturer);
  const specEntries = Object.entries(item.specs).slice(0, 3);
  for (const [k, v] of specEntries) {
    parts.push(`${k} ${v}`);
  }
  if (item.marking) parts.push(`丝印 ${item.marking}`);
  return parts.join(' · ');
}

export const InventoryPage: React.FC<InventoryPageProps> = ({
  categories,
  summary,
  selectedComponentId,
  refreshSeq,
  onSelectComponent,
  onDataChanged,
}) => {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [packageType, setPackageType] = useState<string>('');
  const [location, setLocation] = useState<string>('');
  const [specKey, setSpecKey] = useState<string>('');
  const [specValue, setSpecValue] = useState<string>('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [missingDatasheetOnly, setMissingDatasheetOnly] = useState(false);
  const [needsVerificationOnly, setNeedsVerificationOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'name' | 'quantity_asc' | 'quantity_desc'>('updated');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [showCatPanel, setShowCatPanel] = useState(true);
  const [catDrawerOpen, setCatDrawerOpen] = useState(false);
  const [collapsedRoots, setCollapsedRoots] = useState<Record<string, boolean>>({});

  const [items, setItems] = useState<ComponentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [facets, setFacets] = useState<{ packages: string[]; locations: string[]; tags: string[]; specKeys: string[] }>({
    packages: [],
    locations: [],
    tags: [],
    specKeys: [],
  });

  // Inline interactions state
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [editingLocVal, setEditingLocVal] = useState('');
  const [savingLocId, setSavingLocId] = useState<string | null>(null);

  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [editingStockVal, setEditingStockVal] = useState('');
  const [busyStockIds, setBusyStockIds] = useState<Record<string, boolean>>({});

  const [dsPopover, setDsPopover] = useState<DatasheetPopoverState | null>(null);
  const [dsOpeningId, setDsOpeningId] = useState<string | null>(null);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [stockTarget, setStockTarget] = useState<ComponentItem | null>(null);
  const [uploadDsTarget, setUploadDsTarget] = useState<ComponentItem | null>(null);
  const [lightboxImages, setLightboxImages] = useState<ComponentImage[] | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const hasLoadedOnceRef = useRef(false);
  const locSavingGuardRef = useRef(false);
  const stockSavingGuardRef = useRef(false);

  // Press "/" anywhere outside editable controls to focus search box
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (selectedComponentId || createModalOpen || stockTarget || uploadDsTarget || lightboxImages) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedComponentId, createModalOpen, stockTarget, uploadDsTarget, lightboxImages]);

  // Close multi-datasheet popover on Escape or viewport resize/scroll
  useEffect(() => {
    if (!dsPopover) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setDsPopover(null);
    }
    function onResize() {
      setDsPopover(null);
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [dsPopover]);

  // Debounce search query
  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed === debouncedQ) return;
    const t = setTimeout(() => {
      setDebouncedQ(trimmed);
      setPage(1);
    }, 180);
    return () => clearTimeout(t);
  }, [q, debouncedQ]);

  const loadFacets = useCallback(async () => {
    try {
      setFacets(await api.getFacets());
    } catch {
      // ignore transient error
    }
  }, []);

  const loadComponents = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++reqSeqRef.current;

      if (!opts.silent || !hasLoadedOnceRef.current) {
        setLoading(true);
      }
      setLoadError('');
      try {
        const res = await api.listComponents(
          {
            q: debouncedQ,
            categoryId,
            packageType,
            location,
            specKey,
            specValue,
            lowStockOnly,
            missingDatasheetOnly,
            needsVerificationOnly,
            sortBy,
            limit: INVENTORY_PAGE_SIZE,
            offset: (page - 1) * INVENTORY_PAGE_SIZE,
          },
          { signal: controller.signal },
        );
        if (seq !== reqSeqRef.current) return;
        hasLoadedOnceRef.current = true;
        setItems(res.items);
        setTotal(res.total);
      } catch (err) {
        if (controller.signal.aborted || seq !== reqSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : '加载元件列表失败');
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      debouncedQ,
      categoryId,
      packageType,
      location,
      specKey,
      specValue,
      lowStockOnly,
      missingDatasheetOnly,
      needsVerificationOnly,
      sortBy,
      page,
    ],
  );

  useEffect(() => {
    void loadComponents();
    return () => {
      reqSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [loadComponents]);

  const loadComponentsRef = useRef(loadComponents);
  loadComponentsRef.current = loadComponents;
  const lastRefreshSeqRef = useRef(refreshSeq);

  // Silent background refresh when data changes inside right detail drawer (preserves exact scrollTop)
  useEffect(() => {
    if (refreshSeq === 0 || refreshSeq === lastRefreshSeqRef.current) return;
    lastRefreshSeqRef.current = refreshSeq;
    void loadComponentsRef.current({ silent: true });
    void loadFacets();
  }, [refreshSeq, loadFacets]);

  useEffect(() => {
    void loadFacets();
  }, [loadFacets]);

  const rootCategories = useMemo(() => categories.filter((c) => !c.parentId), [categories]);
  const childrenByParent = useMemo(() => {
    const map = new Map<string, Category[]>();
    for (const c of categories) {
      if (c.parentId) {
        const list = map.get(c.parentId) ?? [];
        list.push(c);
        map.set(c.parentId, list);
      }
    }
    return map;
  }, [categories]);

  const activeCategoryName = useMemo(
    () => categories.find((c) => c.id === categoryId)?.name ?? '',
    [categories, categoryId],
  );

  const hasActiveFilters = Boolean(
    debouncedQ ||
      categoryId ||
      packageType ||
      location ||
      specKey ||
      specValue ||
      lowStockOnly ||
      missingDatasheetOnly ||
      needsVerificationOnly,
  );

  function updateCategory(nextId: string) {
    setCategoryId(nextId);
    setPage(1);
    setCatDrawerOpen(false);
  }

  function toggleRootCollapsed(rootId: string) {
    setCollapsedRoots((prev) => ({ ...prev, [rootId]: !prev[rootId] }));
  }

  function clearFilters() {
    setQ('');
    setDebouncedQ('');
    setCategoryId('');
    setPackageType('');
    setLocation('');
    setSpecKey('');
    setSpecValue('');
    setLowStockOnly(false);
    setMissingDatasheetOnly(false);
    setNeedsVerificationOnly(false);
    setPage(1);
  }

  function replaceRowItem(updated: ComponentItem) {
    setItems((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
  }

  function copyPartNumber(e: React.MouseEvent, item: ComponentItem) {
    e.stopPropagation();
    void copyTextToClipboard(item.partNumber).then((ok) => {
      if (!ok) return;
      setCopiedId(item.id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur));
      }, 1300);
    });
  }

  async function openRowImages(e: React.MouseEvent, compId: string) {
    e.stopPropagation();
    try {
      const res = await api.listImages(compId);
      if (res.items.length > 0) {
        setLightboxImages(res.items);
      }
    } catch {
      // ignore transient image fetch error
    }
  }

  // ---- Inline Location Edit ----
  function startEditLocation(e: React.MouseEvent, item: ComponentItem) {
    e.stopPropagation();
    locSavingGuardRef.current = false;
    setEditingLocId(item.id);
    setEditingLocVal(item.location);
  }

  function cancelEditLocation() {
    locSavingGuardRef.current = true;
    setEditingLocId(null);
    setEditingLocVal('');
  }

  async function commitEditLocation(item: ComponentItem) {
    if (locSavingGuardRef.current) return;
    locSavingGuardRef.current = true;
    const nextVal = editingLocVal.trim();
    setEditingLocId(null);
    if (nextVal === item.location.trim()) return;

    setSavingLocId(item.id);
    try {
      const updated = await api.updateComponent(item.id, { location: nextVal });
      replaceRowItem(updated);
      void loadFacets();
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '更新库位失败');
    } finally {
      setSavingLocId(null);
    }
  }

  // ---- Inline Stock Quick Step (-1 / +1) & Direct Number Edit ----
  async function stepStock(e: React.MouseEvent, item: ComponentItem, dir: 'in' | 'out') {
    e.stopPropagation();
    if (busyStockIds[item.id]) return;
    if (dir === 'out' && (item.quantity === null || item.quantity <= 0)) return;
    setBusyStockIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const updated = await api.adjustStock(item.id, { changeType: dir, amount: 1 });
      replaceRowItem(updated);
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '调整库存失败');
    } finally {
      setBusyStockIds((prev) => ({ ...prev, [item.id]: false }));
    }
  }

  function startEditStock(e: React.MouseEvent, item: ComponentItem) {
    e.stopPropagation();
    // Qualitative stock (e.g. "齐全") opens modal so user never accidentally clobbers stockNote
    if (item.quantity === null && item.stockNote) {
      setStockTarget(item);
      return;
    }
    stockSavingGuardRef.current = false;
    setEditingStockId(item.id);
    setEditingStockVal(item.quantity !== null ? String(item.quantity) : '');
  }

  function cancelEditStock() {
    stockSavingGuardRef.current = true;
    setEditingStockId(null);
    setEditingStockVal('');
  }

  async function commitEditStock(item: ComponentItem) {
    if (stockSavingGuardRef.current) return;
    stockSavingGuardRef.current = true;
    const raw = editingStockVal.trim();
    setEditingStockId(null);

    if (raw === '') return;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      alert('库存数量必须为非负整数');
      return;
    }
    if (parsed === item.quantity) return;

    setBusyStockIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const updated = await api.adjustStock(item.id, { changeType: 'set', amount: parsed });
      replaceRowItem(updated);
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '修改库存失败');
    } finally {
      setBusyStockIds((prev) => ({ ...prev, [item.id]: false }));
    }
  }

  // ---- Direct Datasheet Open / Multi-Datasheet Popover ----
  async function handleDatasheetClick(e: React.MouseEvent<HTMLButtonElement>, item: ComponentItem) {
    e.stopPropagation();
    if (item.datasheetCount === 0) {
      if (item.needsDatasheet) {
        setUploadDsTarget(item);
      }
      return;
    }

    if (item.datasheetCount === 1) {
      setDsOpeningId(item.id);
      try {
        const res = await api.listDatasheets(item.id);
        onSelectComponent(item.id, res.items[0]?.id ?? null);
      } catch {
        onSelectComponent(item.id, null);
      } finally {
        setDsOpeningId(null);
      }
      return;
    }

    // Multiple datasheets -> toggle anchored popover list
    if (dsPopover && dsPopover.componentId === item.id) {
      setDsPopover(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 220;
    const right = Math.max(12, window.innerWidth - rect.right);
    const top = openUpward ? Math.max(12, rect.top - 6) : rect.bottom + 6;

    setDsPopover({ componentId: item.id, items: [], loading: true, top, right, openUpward });
    try {
      const res = await api.listDatasheets(item.id);
      setDsPopover((cur) =>
        cur && cur.componentId === item.id ? { ...cur, items: res.items, loading: false } : cur,
      );
    } catch {
      setDsPopover(null);
      onSelectComponent(item.id, null);
    }
  }

  const renderCategoryTree = (isDrawer: boolean) => (
    <div className="flex flex-col h-full bg-[var(--surface)]">
      <div className="h-12 px-3 flex items-center justify-between border-b border-[var(--border)] shrink-0">
        <span className="text-xs font-semibold text-[var(--text)] flex items-center gap-1.5">
          <FolderTree className="w-3.5 h-3.5 text-[var(--text-muted)]" /> 元件分类
        </span>
        <div className="flex items-center gap-1.5">
          {categoryId && (
            <button
              type="button"
              onClick={() => updateCategory('')}
              className="text-[11px] text-[var(--accent)] hover:underline"
            >
              全部
            </button>
          )}
          {isDrawer && (
            <button
              type="button"
              onClick={() => setCatDrawerOpen(false)}
              className="p-1 rounded text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
              title="关闭分类栏"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        <button
          type="button"
          onClick={() => updateCategory('')}
          title="全部分类"
          className={`w-full flex items-center justify-between px-2.5 h-8 rounded-md text-xs transition-colors ${
            categoryId === ''
              ? 'bg-[var(--surface-2)] text-[var(--accent)] font-medium'
              : 'text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
          }`}
        >
          <span className="truncate">全部分类</span>
          {summary && (
            <span className="font-mono-tech text-[11px] text-[var(--text-muted)] pv-tabular">
              {summary.totalComponents}
            </span>
          )}
        </button>

        {rootCategories.map((root) => {
          const children = childrenByParent.get(root.id) ?? [];
          const rootCount =
            (root.componentCount ?? 0) + children.reduce((acc, c) => acc + (c.componentCount ?? 0), 0);
          const rootActive = categoryId === root.id;
          const isCollapsed = Boolean(collapsedRoots[root.id]);

          return (
            <div key={root.id} className="pt-0.5">
              <div
                className={`flex items-center rounded-md transition-colors ${
                  rootActive
                    ? 'bg-[var(--surface-2)] text-[var(--accent)]'
                    : 'text-[var(--text)] hover:bg-[var(--surface-2)]'
                }`}
              >
                {children.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggleRootCollapsed(root.id)}
                    className="w-6 h-8 flex items-center justify-center shrink-0 text-[var(--text-muted)] hover:text-[var(--text)]"
                    title={isCollapsed ? `展开「${root.name}」` : `收起「${root.name}」`}
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                ) : (
                  <span className="w-2 shrink-0" />
                )}

                <button
                  type="button"
                  onClick={() => updateCategory(root.id)}
                  title={root.name}
                  className="flex-1 min-w-0 h-8 pr-2 flex items-center justify-between gap-1.5 text-left text-xs font-medium"
                >
                  <span className="truncate">{root.name}</span>
                  {rootCount > 0 && (
                    <span className="font-mono-tech text-[11px] text-[var(--text-muted)] shrink-0 pv-tabular">
                      {rootCount}
                    </span>
                  )}
                </button>
              </div>

              {children.length > 0 && !isCollapsed && (
                <div className="pl-2 mt-0.5 space-y-0.5 border-l border-[var(--border)] ml-3">
                  {children.map((ch) => {
                    const active = categoryId === ch.id;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => updateCategory(ch.id)}
                        title={ch.name}
                        className={`w-full flex items-center justify-between gap-1.5 px-2 h-7 rounded-md text-xs transition-colors ${
                          active
                            ? 'bg-[var(--surface-2)] text-[var(--accent)] font-medium'
                            : 'text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span className="truncate">{ch.name}</span>
                        {(ch.componentCount ?? 0) > 0 && (
                          <span className="font-mono-tech text-[10px] text-[var(--text-muted)] shrink-0 pv-tabular">
                            {ch.componentCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  const lowStockCount = summary?.lowStockCount ?? 0;
  const missingDsCount = summary?.missingDatasheetCount ?? 0;
  const needsVerifCount = summary?.needsVerificationCount ?? 0;

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[var(--bg)]">
      {/* Desktop Category Tree Panel (~220px) */}
      {showCatPanel && (
        <aside className="hidden lg:flex lg:flex-col w-[220px] shrink-0 border-r border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          {renderCategoryTree(false)}
        </aside>
      )}

      {/* Narrow Screen Category Drawer (< lg) */}
      {catDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-[var(--overlay-scrim)]" onClick={() => setCatDrawerOpen(false)} />
          <aside className="relative z-10 w-[260px] max-w-[82vw] h-full bg-[var(--surface)] border-r border-[var(--border)]">
            {renderCategoryTree(true)}
          </aside>
        </div>
      )}

      {/* Main Inventory Workspace */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Search & Toolbar Header */}
        <div className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--surface)] space-y-2 shrink-0">
          {/* Top Row: Category toggle + Search + Advanced Filter + Primary CTA */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Desktop toggle */}
            <button
              type="button"
              onClick={() => setShowCatPanel((v) => !v)}
              className={`hidden lg:inline-flex pv-control px-2.5 items-center gap-1.5 ${
                showCatPanel ? '' : 'text-[var(--text-muted)]'
              }`}
              title={showCatPanel ? '收起分类栏' : '展开分类栏'}
            >
              <FolderTree className="w-3.5 h-3.5" />
            </button>

            {/* Narrow-screen category drawer trigger */}
            <button
              type="button"
              onClick={() => setCatDrawerOpen(true)}
              className={`lg:hidden pv-control px-2.5 inline-flex items-center gap-1.5 max-w-[160px] ${
                categoryId ? 'pv-control-active' : ''
              }`}
              title={activeCategoryName || '打开分类抽屉'}
            >
              <FolderTree className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{activeCategoryName || '分类'}</span>
            </button>

            {/* Search Input with "/" shortcut */}
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索型号、丝印、类型、封装、库位、参数（支持空格分词）"
                className="pv-input w-full h-8 pl-8 pr-10 text-xs"
              />
              {q ? (
                <button
                  type="button"
                  onClick={() => {
                    setQ('');
                    setDebouncedQ('');
                    setPage(1);
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text)]"
                  title="清空搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden sm:inline-flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 h-5 min-w-5 px-1 rounded border border-[var(--border)] bg-[var(--bg)] font-mono-tech text-[10px] text-[var(--text-muted)] pointer-events-none">
                  /
                </kbd>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className={`pv-control px-2.5 inline-flex items-center gap-1.5 ${
                showAdvancedFilters || packageType || location || specKey || specValue ? 'pv-control-active' : ''
              }`}
            >
              <Filter className="w-3.5 h-3.5" /> 筛选
            </button>

            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="pv-btn-primary h-8 px-3 text-xs inline-flex items-center gap-1.5 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> 新增元件
            </button>
          </div>

          {/* Second Row: Status Filter Chips with Counts + Count & Consistent Sort Dropdown */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setLowStockOnly((v) => !v);
                  setPage(1);
                }}
                className={`pv-control px-2.5 inline-flex items-center gap-1.5 ${
                  lowStockOnly ? 'pv-control-active' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <AlertTriangle
                  className={`w-3.5 h-3.5 ${!lowStockOnly && lowStockCount > 0 ? 'text-[var(--warning)]' : ''}`}
                />
                <span>低库存</span>
                <span
                  className={`font-mono-tech text-[11px] pv-tabular ${
                    lowStockOnly
                      ? 'text-[var(--accent)]'
                      : lowStockCount > 0
                        ? 'text-[var(--warning)] font-medium'
                        : 'text-[var(--text-muted)]'
                  }`}
                >
                  {lowStockCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMissingDatasheetOnly((v) => !v);
                  setPage(1);
                }}
                className={`pv-control px-2.5 inline-flex items-center gap-1.5 ${
                  missingDatasheetOnly ? 'pv-control-active' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <BookX
                  className={`w-3.5 h-3.5 ${!missingDatasheetOnly && missingDsCount > 0 ? 'text-[var(--danger)]' : ''}`}
                />
                <span>缺手册</span>
                <span
                  className={`font-mono-tech text-[11px] pv-tabular ${
                    missingDatasheetOnly
                      ? 'text-[var(--accent)]'
                      : missingDsCount > 0
                        ? 'text-[var(--danger)] font-medium'
                        : 'text-[var(--text-muted)]'
                  }`}
                >
                  {missingDsCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setNeedsVerificationOnly((v) => !v);
                  setPage(1);
                }}
                className={`pv-control px-2.5 inline-flex items-center gap-1.5 ${
                  needsVerificationOnly ? 'pv-control-active' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <HelpCircle
                  className={`w-3.5 h-3.5 ${!needsVerificationOnly && needsVerifCount > 0 ? 'text-[var(--warning)]' : ''}`}
                />
                <span>待核实</span>
                <span
                  className={`font-mono-tech text-[11px] pv-tabular ${
                    needsVerificationOnly
                      ? 'text-[var(--accent)]'
                      : needsVerifCount > 0
                        ? 'text-[var(--warning)] font-medium'
                        : 'text-[var(--text-muted)]'
                  }`}
                >
                  {needsVerifCount}
                </span>
              </button>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="px-2 h-8 text-xs text-[var(--text-muted)] hover:text-[var(--text)] underline"
                >
                  清空条件
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <span className="font-mono-tech pv-tabular">共 {total} 项</span>
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as typeof sortBy);
                  setPage(1);
                }}
                aria-label="排序方式"
                className="pv-control px-2.5 cursor-pointer"
              >
                <option value="updated">按最近更新</option>
                <option value="created">按最新录入</option>
                <option value="name">按名称排序</option>
                <option value="quantity_asc">库存从低到高</option>
                <option value="quantity_desc">库存从高到低</option>
              </select>
            </div>
          </div>

          {/* Expandable Advanced Facet & Spec Filters */}
          {showAdvancedFilters && (
            <div className="pt-2 border-t border-[var(--border)] grid grid-cols-2 lg:grid-cols-4 gap-2">
              <select
                value={packageType}
                onChange={(e) => {
                  setPackageType(e.target.value);
                  setPage(1);
                }}
                className="pv-control px-2.5"
              >
                <option value="">全部封装</option>
                {facets.packages.map((p) => (
                  <option key={p} value={p}>
                    封装：{p}
                  </option>
                ))}
              </select>

              <select
                value={location}
                onChange={(e) => {
                  setLocation(e.target.value);
                  setPage(1);
                }}
                className="pv-control px-2.5"
              >
                <option value="">全部库位</option>
                {facets.locations.map((loc) => (
                  <option key={loc} value={loc}>
                    库位：{loc}
                  </option>
                ))}
              </select>

              <select
                value={specKey}
                onChange={(e) => {
                  setSpecKey(e.target.value);
                  setPage(1);
                }}
                className="pv-control px-2.5"
              >
                <option value="">按规格参数名筛选</option>
                {facets.specKeys.map((k) => (
                  <option key={k} value={k}>
                    参数：{k}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={specValue}
                onChange={(e) => {
                  setSpecValue(e.target.value);
                  setPage(1);
                }}
                placeholder="参数值包含（如 3.3V、50V）"
                className="pv-input h-8 px-2.5 text-xs font-mono-tech"
              />
            </div>
          )}
        </div>

        {/* Scrollable Content Region (Sticky Table Header + Uniform 56px Rows) */}
        <div
          className="flex-1 min-h-0 overflow-auto"
          onScroll={() => {
            if (dsPopover) setDsPopover(null);
          }}
        >
          {loading ? (
            <div className="py-20 text-center text-sm text-[var(--text-muted)]">正在加载元件库...</div>
          ) : loadError ? (
            <div className="py-20 text-center space-y-3">
              <div className="text-sm font-medium text-[var(--danger)]">加载元件列表失败：{loadError}</div>
              <button
                type="button"
                onClick={() => void loadComponents()}
                className="pv-control px-3"
              >
                重新加载
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-20 text-center px-4">
              <div className="text-sm font-medium text-[var(--text)]">
                {hasActiveFilters ? '没有符合当前筛选条件的元件' : '元件库还是空的'}
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-1.5">
                {hasActiveFilters
                  ? '试试清空筛选条件或切换分类。'
                  : '可以点击右上角「新增元件」，或在「系统设置 → Excel 数据迁移」一键导入现有库存表。'}
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Compact Table (56px uniform row height, sticky header) */}
              <div className="hidden md:block bg-[var(--surface)] border-b border-[var(--border)]">
                <table className="w-full text-left border-collapse table-fixed">
                  <thead className="sticky top-0 z-10 bg-[var(--surface)] shadow-[inset_0_-1px_0_var(--border)]">
                    <tr className="h-9 text-[11px] font-semibold text-[var(--text-muted)]">
                      <th className="px-4 font-medium">型号与规格</th>
                      <th className="px-3 w-[140px] font-medium whitespace-nowrap">封装</th>
                      <th className="px-3 w-[140px] font-medium whitespace-nowrap">库位</th>
                      <th className="px-3 w-[170px] font-medium text-right whitespace-nowrap">库存</th>
                      <th className="px-3 w-[124px] font-medium text-right whitespace-nowrap">手册</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {items.map((item) => {
                      const isSelected = selectedComponentId === item.id;
                      const secondary = buildSecondaryLine(item);
                      const isEditingLoc = editingLocId === item.id;
                      const isEditingStock = editingStockId === item.id;
                      const isBusyStock = Boolean(busyStockIds[item.id]);
                      const canStepOut = item.quantity !== null && item.quantity > 0 && !isBusyStock;

                      return (
                        <tr
                          key={item.id}
                          onClick={() => onSelectComponent(item.id)}
                          className={`group h-[56px] cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[var(--surface-2)] shadow-[inset_3px_0_0_var(--accent)]'
                              : 'hover:bg-[var(--surface-2)]'
                          }`}
                        >
                          {/* Col 1: 40px Thumbnail + 2-Line Part Info */}
                          <td className="px-4 py-2 overflow-hidden">
                            <div className="flex items-center gap-3 min-w-0">
                              {/* 40px Thumbnail / Placeholder */}
                              {item.primaryImageId ? (
                                <button
                                  type="button"
                                  onClick={(e) => openRowImages(e, item.id)}
                                  title={`查看 ${item.imageCount} 张附图`}
                                  className="relative w-10 h-10 rounded-md overflow-hidden border border-[var(--border)] bg-[var(--bg)] shrink-0 hover:border-[var(--accent)] transition-colors"
                                >
                                  <img
                                    src={api.imageFileUrl(item.primaryImageId)}
                                    alt=""
                                    loading="lazy"
                                    className="w-full h-full object-cover"
                                  />
                                  {item.imageCount > 1 && (
                                    <span className="absolute bottom-0 right-0 px-1 text-[9px] leading-tight font-mono-tech bg-[var(--overlay-scrim)] text-[var(--lightbox-text)] pv-tabular">
                                      {item.imageCount}
                                    </span>
                                  )}
                                </button>
                              ) : (
                                <div
                                  className="w-10 h-10 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] flex items-center justify-center shrink-0"
                                  aria-hidden="true"
                                >
                                  <Cpu className="w-4 h-4 opacity-50" />
                                </div>
                              )}

                              {/* Two-line text block */}
                              <div className="min-w-0 flex-1">
                                {/* Line 1: Part Number (primary) + Copy + Verification Badge */}
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className="font-mono-tech text-[13px] font-semibold text-[var(--text)] truncate"
                                    title={item.partNumber}
                                  >
                                    {item.partNumber}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => copyPartNumber(e, item)}
                                    title={copiedId === item.id ? '已复制型号' : '复制型号'}
                                    className={`p-1 rounded shrink-0 transition-opacity ${
                                      copiedId === item.id
                                        ? 'opacity-100 text-[var(--accent)]'
                                        : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg)]'
                                    }`}
                                  >
                                    {copiedId === item.id ? (
                                      <Check className="w-3 h-3" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                  {item.needsVerification && (
                                    <span className="inline-flex items-center gap-0.5 text-[11px] leading-none px-1.5 py-1 rounded pv-badge-warning font-medium shrink-0">
                                      待核实
                                    </span>
                                  )}
                                </div>

                                {/* Line 2: Neutral Type · Manufacturer · Key Specs · Marking */}
                                <div
                                  className="text-xs text-[var(--text-muted)] truncate mt-0.5"
                                  title={secondary}
                                >
                                  {secondary || '—'}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Col 2: Fixed ~140px Package (no wrap, neutral) */}
                          <td className="px-3 py-2 w-[140px] max-w-[140px] whitespace-nowrap overflow-hidden">
                            <span
                              className="block font-mono-tech text-xs text-[var(--text-muted)] truncate"
                              title={item.packageType || undefined}
                            >
                              {item.packageType || '—'}
                            </span>
                          </td>

                          {/* Col 3: Inline Editable Location */}
                          <td
                            className="px-3 py-2 w-[140px] max-w-[140px]"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {isEditingLoc ? (
                              <input
                                type="text"
                                autoFocus
                                value={editingLocVal}
                                onChange={(e) => setEditingLocVal(e.target.value)}
                                onBlur={() => void commitEditLocation(item)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void commitEditLocation(item);
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    cancelEditLocation();
                                  }
                                }}
                                placeholder="输入库位"
                                className="pv-input w-full h-7 px-2 text-xs"
                              />
                            ) : (
                              <button
                                type="button"
                                disabled={savingLocId === item.id}
                                onClick={(e) => startEditLocation(e, item)}
                                title={item.location ? `${item.location}（点击编辑库位）` : '点击直接填写库位'}
                                className={`w-full text-left h-7 px-1.5 -mx-1.5 rounded text-xs truncate transition-colors hover:bg-[var(--bg)] ${
                                  item.location
                                    ? 'text-[var(--text)]'
                                    : 'text-[var(--text-muted)] opacity-55 hover:opacity-100'
                                }`}
                              >
                                {savingLocId === item.id ? '保存中...' : item.location || '填写库位'}
                              </button>
                            )}
                          </td>

                          {/* Col 4: Right-aligned Stock with hover -/+ & direct click-to-edit */}
                          <td
                            className="px-3 py-2 w-[170px] text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {isEditingStock ? (
                              <div className="inline-flex items-center justify-end gap-1">
                                <input
                                  type="number"
                                  min={0}
                                  step={1}
                                  autoFocus
                                  value={editingStockVal}
                                  onChange={(e) => setEditingStockVal(e.target.value)}
                                  onBlur={() => void commitEditStock(item)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitEditStock(item);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      cancelEditStock();
                                    }
                                  }}
                                  className="pv-input w-20 h-7 px-2 text-right text-xs font-mono-tech pv-tabular"
                                />
                                <span className="text-xs text-[var(--text-muted)]">{item.quantityUnit}</span>
                              </div>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1 max-w-full">
                                <div className="inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                                  <button
                                    type="button"
                                    disabled={!canStepOut}
                                    onClick={(e) => void stepStock(e, item, 'out')}
                                    title="出库 -1"
                                    className="w-6 h-6 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-35 inline-flex items-center justify-center"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusyStock}
                                    onClick={(e) => void stepStock(e, item, 'in')}
                                    title="入库 +1"
                                    className="w-6 h-6 rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-35 inline-flex items-center justify-center"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  disabled={isBusyStock}
                                  onClick={(e) => startEditStock(e, item)}
                                  title={
                                    item.quantity === null && item.stockNote
                                      ? '点击调整特殊库存说明'
                                      : '点击直接编辑库存数量'
                                  }
                                  className={`px-1.5 h-7 rounded font-mono-tech text-xs pv-tabular inline-flex items-center gap-1.5 hover:bg-[var(--bg)] transition-colors ${
                                    item.isLowStock
                                      ? 'text-[var(--warning)] font-semibold'
                                      : 'text-[var(--text)] font-medium'
                                  }`}
                                >
                                  {item.isLowStock && (
                                    <span className="text-[10px] leading-none px-1 py-0.5 rounded pv-badge-warning font-sans font-medium">
                                      低库存
                                    </span>
                                  )}
                                  <span className="truncate max-w-[96px]">{formatStockDisplay(item)}</span>
                                </button>
                              </div>
                            )}
                          </td>

                          {/* Col 5: Datasheet (neutral if present, danger if missing) */}
                          <td
                            className="px-3 py-2 w-[124px] text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {item.datasheetCount > 0 ? (
                              <button
                                type="button"
                                disabled={dsOpeningId === item.id}
                                onClick={(e) => void handleDatasheetClick(e, item)}
                                title={item.datasheetCount === 1 ? '点击直接打开数据手册' : `查看全部 ${item.datasheetCount} 份数据手册`}
                                className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs border transition-colors ${
                                  dsPopover?.componentId === item.id
                                    ? 'bg-[var(--surface-2)] border-[var(--accent)] text-[var(--accent)] font-medium'
                                    : 'bg-[var(--bg)] border-[var(--border)] text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]'
                                }`}
                              >
                                <BookOpen className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                                <span className="pv-tabular">
                                  {dsOpeningId === item.id
                                    ? '打开中'
                                    : item.datasheetCount === 1
                                      ? '手册'
                                      : `手册 · ${item.datasheetCount}`}
                                </span>
                                {item.datasheetCount > 1 && <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />}
                              </button>
                            ) : item.needsDatasheet ? (
                              <button
                                type="button"
                                onClick={(e) => void handleDatasheetClick(e, item)}
                                title="缺少官方数据手册，点击上传或从链接拉取"
                                className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs pv-badge-danger font-medium hover:opacity-90 transition-opacity"
                              >
                                <BookX className="w-3.5 h-3.5 shrink-0" />
                                <span>缺手册</span>
                              </button>
                            ) : (
                              <span className="text-xs text-[var(--text-muted)] px-1">无需</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Compact Cards */}
              <div className="md:hidden p-3 space-y-2">
                {items.map((item) => {
                  const secondary = buildSecondaryLine(item);
                  const isSelected = selectedComponentId === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelectComponent(item.id)}
                      className={`pv-card p-3 space-y-2 transition-colors ${
                        isSelected ? 'border-[var(--accent)] bg-[var(--surface-2)]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        {item.primaryImageId ? (
                          <button
                            type="button"
                            onClick={(e) => openRowImages(e, item.id)}
                            className="relative w-10 h-10 rounded-md overflow-hidden border border-[var(--border)] bg-[var(--bg)] shrink-0"
                          >
                            <img src={api.imageFileUrl(item.primaryImageId)} alt="" className="w-full h-full object-cover" />
                          </button>
                        ) : (
                          <div className="w-10 h-10 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] flex items-center justify-center shrink-0">
                            <Cpu className="w-4 h-4 opacity-50" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono-tech text-sm font-semibold text-[var(--text)] truncate">
                              {item.partNumber}
                            </span>
                            {item.needsVerification && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded pv-badge-warning font-medium shrink-0">
                                待核实
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">{secondary || '—'}</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)] text-xs">
                        <div className="flex items-center gap-2 text-[var(--text-muted)] min-w-0">
                          {item.packageType && <span className="font-mono-tech">{item.packageType}</span>}
                          <span className="truncate">{item.location || '未填库位'}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {item.datasheetCount > 0 ? (
                            <button
                              type="button"
                              onClick={(e) => void handleDatasheetClick(e, item)}
                              className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--text)] pv-tabular"
                            >
                              手册{item.datasheetCount > 1 ? ` · ${item.datasheetCount}` : ''}
                            </button>
                          ) : item.needsDatasheet ? (
                            <button
                              type="button"
                              onClick={(e) => void handleDatasheetClick(e, item)}
                              className="px-2 py-0.5 rounded pv-badge-danger font-medium"
                            >
                              缺手册
                            </button>
                          ) : null}

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setStockTarget(item);
                            }}
                            className={`font-mono-tech px-2 py-0.5 rounded pv-tabular font-medium ${
                              item.isLowStock ? 'pv-badge-warning' : 'bg-[var(--bg)] border border-[var(--border)] text-[var(--text)]'
                            }`}
                          >
                            {item.isLowStock ? `低库存 · ${formatStockDisplay(item)}` : formatStockDisplay(item)}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pagination Controls */}
              {total > INVENTORY_PAGE_SIZE && (
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                  <span className="font-mono-tech pv-tabular">
                    第 {page} / {Math.ceil(total / INVENTORY_PAGE_SIZE)} 页 · 共 {total} 项
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage(1)}
                      className="pv-control px-2.5"
                    >
                      首页
                    </button>
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="pv-control px-2.5 inline-flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                    </button>
                    <button
                      type="button"
                      disabled={page >= Math.ceil(total / INVENTORY_PAGE_SIZE)}
                      onClick={() => setPage((p) => Math.min(Math.ceil(total / INVENTORY_PAGE_SIZE), p + 1))}
                      className="pv-control px-2.5 inline-flex items-center gap-1"
                    >
                      下一页 <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={page >= Math.ceil(total / INVENTORY_PAGE_SIZE)}
                      onClick={() => setPage(Math.ceil(total / INVENTORY_PAGE_SIZE))}
                      className="pv-control px-2.5"
                    >
                      末页
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Multi-Datasheet Anchored Popover */}
      {dsPopover && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setDsPopover(null)} />
          <div
            style={{
              right: `${dsPopover.right}px`,
              ...(dsPopover.openUpward
                ? { bottom: `${window.innerHeight - dsPopover.top}px` }
                : { top: `${dsPopover.top}px` }),
            }}
            className="fixed z-40 w-72 max-w-[90vw] pv-card shadow-lg overflow-hidden"
          >
            <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--bg)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>选择要打开的数据手册</span>
              <button
                type="button"
                onClick={() => setDsPopover(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {dsPopover.loading ? (
              <div className="p-4 text-center text-xs text-[var(--text-muted)]">加载手册列表...</div>
            ) : dsPopover.items.length === 0 ? (
              <div className="p-4 text-center text-xs text-[var(--text-muted)]">未找到手册</div>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border)]">
                {dsPopover.items.map((ds) => (
                  <div
                    key={ds.id}
                    className="flex items-center gap-1 px-2 py-1.5 hover:bg-[var(--surface-2)] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        const compId = dsPopover.componentId;
                        setDsPopover(null);
                        onSelectComponent(compId, ds.id);
                      }}
                      className="flex-1 min-w-0 text-left px-1 py-0.5"
                    >
                      <div className="flex items-center gap-1.5">
                        {ds.isPrimary && <Star className="w-3 h-3 text-[var(--text-muted)] shrink-0" />}
                        <span className="text-xs font-medium text-[var(--text)] truncate" title={ds.title}>
                          {ds.title}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5 flex items-center gap-1.5">
                        <span>{DOC_TYPE_LABELS[ds.docType]}</span>
                        {ds.version && <span className="font-mono-tech">· {ds.version}</span>}
                      </div>
                    </button>
                    <a
                      href={api.datasheetFileUrl(ds.id)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setDsPopover(null)}
                      title="在新标签页直接打开 PDF"
                      className="p-1.5 rounded text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--bg)] shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {createModalOpen && (
        <ComponentFormModal
          categories={categories}
          defaultCategoryId={categoryId || null}
          onClose={() => setCreateModalOpen(false)}
          onSaved={() => {
            void loadComponents({ silent: true });
            void loadFacets();
            onDataChanged();
          }}
        />
      )}

      {stockTarget && (
        <StockAdjustModal
          component={stockTarget}
          onClose={() => setStockTarget(null)}
          onUpdated={(updated) => {
            replaceRowItem(updated);
            onDataChanged();
          }}
        />
      )}

      {uploadDsTarget && (
        <DatasheetUploadModal
          componentId={uploadDsTarget.id}
          componentLabel={`${uploadDsTarget.partNumber} · ${uploadDsTarget.name}`}
          onClose={() => setUploadDsTarget(null)}
          onUploaded={() => {
            void loadComponents({ silent: true });
            onDataChanged();
          }}
        />
      )}

      {lightboxImages && lightboxImages.length > 0 && (
        <ImageLightbox images={lightboxImages} onClose={() => setLightboxImages(null)} />
      )}
    </div>
  );
};
