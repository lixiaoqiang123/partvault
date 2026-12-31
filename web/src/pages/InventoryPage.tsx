import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookX,
  ChevronLeft,
  ChevronRight,
  Filter,
  FolderTree,
  HelpCircle,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { Category, ComponentImage, ComponentItem } from '@partvault/shared';
import { api, formatStockDisplay } from '../api/client';
import { ComponentFormModal } from '../components/ComponentFormModal';
import { ImageLightbox } from '../components/ImageLightbox';
import { StockAdjustModal } from '../components/StockAdjustModal';

interface InventoryPageProps {
  categories: Category[];
  quickFilterSignal: { filter: 'lowStock' | 'missingDatasheet' | 'needsVerification' | null; seq: number };
  onSelectComponent: (id: string) => void;
  onDataChanged: () => void;
}

const INVENTORY_PAGE_SIZE = 100;

export const InventoryPage: React.FC<InventoryPageProps> = ({
  categories,
  quickFilterSignal,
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

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [stockTarget, setStockTarget] = useState<ComponentItem | null>(null);
  const [lightboxImages, setLightboxImages] = useState<ComponentImage[] | null>(null);

  // Sync quick filter clicks from left navigation rail
  useEffect(() => {
    if (quickFilterSignal.seq === 0) return;
    setLowStockOnly(quickFilterSignal.filter === 'lowStock');
    setMissingDatasheetOnly(quickFilterSignal.filter === 'missingDatasheet');
    setNeedsVerificationOnly(quickFilterSignal.filter === 'needsVerification');
    setPage(1);
  }, [quickFilterSignal]);

  // Debounce search query and reset page atomically in the same render batch
  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed === debouncedQ) return;
    const t = setTimeout(() => {
      setDebouncedQ(trimmed);
      setPage(1);
    }, 200);
    return () => clearTimeout(t);
  }, [q, debouncedQ]);

  const loadFacets = useCallback(async () => {
    try {
      setFacets(await api.getFacets());
    } catch {
      // ignore
    }
  }, []);

  const loadComponents = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    setLoading(true);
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
  }, [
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
  ]);

  useEffect(() => {
    void loadComponents();
    return () => {
      reqSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [loadComponents]);

  useEffect(() => {
    loadFacets();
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

  const hasActiveFilters = Boolean(
    debouncedQ || categoryId || packageType || location || specKey || specValue || lowStockOnly || missingDatasheetOnly || needsVerificationOnly,
  );

  function updateCategory(nextId: string) {
    setCategoryId(nextId);
    setPage(1);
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

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* Category Tree Sidebar (Desktop) */}
      {showCatPanel && (
        <aside className="hidden md:flex md:flex-col w-56 shrink-0 border-r border-[var(--border-color)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="h-12 px-3 flex items-center justify-between border-b border-[var(--border-color)] shrink-0">
            <span className="text-xs font-semibold text-[var(--ink-secondary)] flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5" /> 元件分类
            </span>
            {categoryId && (
              <button
                type="button"
                onClick={() => updateCategory('')}
                className="text-[11px] text-[var(--accent)] hover:underline"
              >
                全部
              </button>
            )}
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            <button
              type="button"
              onClick={() => updateCategory('')}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs transition-colors ${
                categoryId === ''
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span>全部分类</span>
            </button>

            {rootCategories.map((root) => {
              const children = childrenByParent.get(root.id) ?? [];
              const rootCount =
                (root.componentCount ?? 0) + children.reduce((acc, c) => acc + (c.componentCount ?? 0), 0);
              const rootActive = categoryId === root.id;
              return (
                <div key={root.id} className="pt-1">
                  <button
                    type="button"
                    onClick={() => updateCategory(root.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs font-medium transition-colors ${
                      rootActive
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                        : 'text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="truncate">{root.name}</span>
                    {rootCount > 0 && <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{rootCount}</span>}
                  </button>
                  {children.length > 0 && (
                    <div className="pl-2.5 mt-0.5 space-y-0.5 border-l border-[var(--border-color)] ml-2.5">
                      {children.map((ch) => {
                        const active = categoryId === ch.id;
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() => updateCategory(ch.id)}
                            className={`w-full flex items-center justify-between px-2 py-1 rounded text-xs transition-colors ${
                              active
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium'
                                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <span className="truncate">{ch.name}</span>
                            {(ch.componentCount ?? 0) > 0 && (
                              <span className="font-mono-tech text-[10px] text-[var(--ink-muted)]">{ch.componentCount}</span>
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
        </aside>
      )}

      {/* Main Inventory Area */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Search & Action Header */}
        <div className="px-4 py-3 border-b border-[var(--border-color)] bg-[var(--bg-surface)] space-y-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCatPanel((v) => !v)}
              className="hidden md:inline-flex pv-btn-ghost p-2 text-[var(--ink-secondary)]"
              title={showCatPanel ? '隐藏分类树' : '展开分类树'}
            >
              <FolderTree className="w-4 h-4" />
            </button>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜型号、丝印(如 A19T)、名称、封装(0603)、库位、参数值（支持空格多关键词）..."
                className="pv-input w-full pl-9 pr-8 py-2 text-sm"
              />
              {q && (
                <button
                  type="button"
                  onClick={() => {
                    setQ('');
                    setDebouncedQ('');
                    setPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className={`px-3 py-2 rounded-md text-xs font-medium border flex items-center gap-1.5 ${
                showAdvancedFilters || packageType || location || specKey || specValue
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Filter className="w-3.5 h-3.5" /> 筛选
            </button>

            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="pv-btn-primary px-3.5 py-2 text-xs sm:text-sm flex items-center gap-1.5 shrink-0"
            >
              <Plus className="w-4 h-4" /> 新增元件
            </button>
          </div>

          {/* Quick Status Chips + Mobile Category Picker */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={categoryId}
                onChange={(e) => updateCategory(e.target.value)}
                className="md:hidden pv-input px-2 py-1 text-xs"
              >
                <option value="">全部分类</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.parentId ? `└ ${c.name}` : c.name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => {
                  setLowStockOnly((v) => !v);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-xs border flex items-center gap-1 transition-colors ${
                  lowStockOnly
                    ? 'border-amber-500 bg-[var(--warn-bg)] text-[var(--warn-ink)] font-medium'
                    : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <AlertTriangle className="w-3 h-3" /> 低库存
              </button>

              <button
                type="button"
                onClick={() => {
                  setMissingDatasheetOnly((v) => !v);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-xs border flex items-center gap-1 transition-colors ${
                  missingDatasheetOnly
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium'
                    : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <BookX className="w-3 h-3" /> 缺数据手册
              </button>

              <button
                type="button"
                onClick={() => {
                  setNeedsVerificationOnly((v) => !v);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-xs border flex items-center gap-1 transition-colors ${
                  needsVerificationOnly
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium'
                    : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <HelpCircle className="w-3 h-3" /> 待核实
              </button>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="px-2 py-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] underline"
                >
                  清空条件
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)]">
              <span className="font-mono-tech">共 {total} 项</span>
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as typeof sortBy);
                  setPage(1);
                }}
                className="pv-input px-2 py-1 text-xs"
              >
                <option value="updated">按最近更新</option>
                <option value="created">按最新录入</option>
                <option value="name">按名称排序</option>
                <option value="quantity_asc">按库存从低到高</option>
                <option value="quantity_desc">按库存从高到低</option>
              </select>
            </div>
          </div>

          {/* Expandable Facet & Spec Filter Row */}
          {showAdvancedFilters && (
            <div className="pt-2 border-t border-[var(--border-color)] grid grid-cols-2 lg:grid-cols-4 gap-2">
              <select
                value={packageType}
                onChange={(e) => {
                  setPackageType(e.target.value);
                  setPage(1);
                }}
                className="pv-input px-2.5 py-1.5 text-xs"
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
                className="pv-input px-2.5 py-1.5 text-xs"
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
                className="pv-input px-2.5 py-1.5 text-xs"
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
                className="pv-input px-2.5 py-1.5 text-xs font-mono-tech"
              />
            </div>
          )}
        </div>

        {/* Component Table (Desktop) / Cards (Mobile) */}
        <div className="flex-1 min-h-0 overflow-auto p-3 sm:p-4">
          {loading ? (
            <div className="py-20 text-center text-sm text-[var(--ink-muted)]">正在加载元件库...</div>
          ) : loadError ? (
            <div className="py-20 text-center space-y-3">
              <div className="text-sm font-medium text-[var(--danger-ink)]">加载元件列表失败：{loadError}</div>
              <button
                type="button"
                onClick={() => void loadComponents()}
                className="pv-btn-ghost px-3 py-1.5 text-xs"
              >
                重新加载
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-20 text-center">
              <div className="text-sm font-medium text-[var(--ink-primary)]">
                {hasActiveFilters ? '没有符合当前筛选条件的元件' : '元件库还是空的'}
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-1.5">
                {hasActiveFilters
                  ? '试试清空搜索条件或切换分类。'
                  : '可以点击右上角「新增元件」，或在「系统设置 → 数据迁移」一键导入你现有的 Excel 库存表。'}
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Crisp Engineering Table */}
              <div className="hidden md:block pv-card overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border-color)] bg-[var(--bg-subtle)]/70 text-[11px] font-semibold text-[var(--ink-secondary)]">
                      <th className="py-2.5 px-3">元件与型号/规格</th>
                      <th className="py-2.5 px-3 w-32">封装</th>
                      <th className="py-2.5 px-3 w-36">库存</th>
                      <th className="py-2.5 px-3 w-32">库位</th>
                      <th className="py-2.5 px-3 w-28">数据手册</th>
                      <th className="py-2.5 px-3 w-20 text-center">附图</th>
                      <th className="py-2.5 px-3 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-color)] text-sm">
                    {items.map((item) => (
                      <tr
                        key={item.id}
                        onClick={() => onSelectComponent(item.id)}
                        className="hover:bg-[var(--bg-hover)]/70 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-[var(--ink-primary)]">{item.name}</span>
                            {item.manufacturer && (
                              <span className="text-[11px] px-1.5 py-0.2 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                                {item.manufacturer}
                              </span>
                            )}
                            {item.marking && (
                              <span className="font-mono-tech text-[11px] px-1.5 py-0.2 rounded bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                                丝印 {item.marking}
                              </span>
                            )}
                            {item.needsVerification && (
                              <span className="text-[11px] px-1.5 py-0.2 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)]">
                                待核实
                              </span>
                            )}
                          </div>
                          <div className="font-mono-tech text-xs text-[var(--ink-secondary)] mt-0.5 break-all">
                            {item.partNumber}
                          </div>
                          {item.remark && (
                            <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 truncate max-w-xl">
                              {item.remark}
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3">
                          {item.packageType ? (
                            <span className="font-mono-tech text-xs text-[var(--ink-secondary)]">{item.packageType}</span>
                          ) : (
                            <span className="text-xs text-[var(--ink-muted)]">-</span>
                          )}
                        </td>

                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`font-mono-tech text-xs px-2 py-0.5 rounded font-medium ${
                                item.isLowStock
                                  ? 'bg-[var(--warn-bg)] text-[var(--warn-ink)]'
                                  : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                              }`}
                            >
                              {formatStockDisplay(item)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setStockTarget(item);
                              }}
                              className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                              title="快速调整库存"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-xs text-[var(--ink-secondary)]">
                          {item.location || <span className="text-[var(--ink-muted)]">-</span>}
                        </td>

                        <td className="py-2.5 px-3">
                          {item.datasheetCount > 0 ? (
                            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[var(--ok-bg)] text-[var(--ok-ink)] font-medium">
                              <BookOpen className="w-3 h-3" /> {item.datasheetCount} 份
                            </span>
                          ) : item.needsDatasheet ? (
                            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
                              <BookX className="w-3 h-3" /> 缺手册
                            </span>
                          ) : (
                            <span className="text-[11px] text-[var(--ink-muted)]">无需</span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-center">
                          {item.imageCount > 0 && item.primaryImageId ? (
                            <button
                              type="button"
                              onClick={(e) => openRowImages(e, item.id)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[var(--border-color)] hover:border-[var(--accent)] bg-[var(--bg-surface)] text-xs text-[var(--ink-secondary)]"
                              title={`查看 ${item.imageCount} 张大图`}
                            >
                              <img
                                src={api.imageFileUrl(item.primaryImageId)}
                                alt=""
                                className="w-5 h-5 rounded-xs object-cover"
                              />
                              <span className="font-mono-tech text-[11px]">{item.imageCount}</span>
                            </button>
                          ) : (
                            <span className="text-xs text-[var(--ink-muted)]">-</span>
                          )}
                        </td>

                        <td className="py-2.5 px-2 text-right text-[var(--ink-muted)]">
                          <ChevronRight className="w-4 h-4 inline" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Scannable Cards */}
              <div className="md:hidden space-y-2.5">
                {items.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => onSelectComponent(item.id)}
                    className="pv-card p-3.5 active:bg-[var(--bg-hover)] space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold text-[var(--ink-primary)]">{item.name}</span>
                          {item.marking && (
                            <span className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                              丝印 {item.marking}
                            </span>
                          )}
                          {item.needsVerification && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)]">
                              待核实
                            </span>
                          )}
                        </div>
                        <div className="font-mono-tech text-xs text-[var(--ink-secondary)] mt-0.5 break-all">
                          {item.partNumber}
                        </div>
                      </div>
                      {item.imageCount > 0 && item.primaryImageId && (
                        <button
                          type="button"
                          onClick={(e) => openRowImages(e, item.id)}
                          className="shrink-0 relative w-11 h-11 rounded-md overflow-hidden border border-[var(--border-color)]"
                        >
                          <img src={api.imageFileUrl(item.primaryImageId)} alt="" className="w-full h-full object-cover" />
                          {item.imageCount > 1 && (
                            <span className="absolute bottom-0 right-0 bg-black/70 text-white text-[10px] px-1 font-mono-tech">
                              {item.imageCount}
                            </span>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-color)] text-xs">
                      <div className="flex items-center gap-2 flex-wrap text-[var(--ink-secondary)]">
                        {item.packageType && <span className="font-mono-tech">{item.packageType}</span>}
                        {item.location && <span>库位: {item.location}</span>}
                        {item.datasheetCount > 0 ? (
                          <span className="text-[var(--ok-ink)] font-medium inline-flex items-center gap-0.5">
                            <BookOpen className="w-3 h-3" /> 手册×{item.datasheetCount}
                          </span>
                        ) : item.needsDatasheet ? (
                          <span className="text-[var(--ink-muted)]">缺手册</span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setStockTarget(item);
                        }}
                        className={`font-mono-tech px-2 py-0.5 rounded font-medium ${
                          item.isLowStock
                            ? 'bg-[var(--warn-bg)] text-[var(--warn-ink)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)]'
                        }`}
                      >
                        {formatStockDisplay(item)}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Pagination Controls */}
              {total > INVENTORY_PAGE_SIZE && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                  <span className="font-mono-tech">
                    第 {page} / {Math.ceil(total / INVENTORY_PAGE_SIZE)} 页 · 共 {total} 项
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage(1)}
                      className="pv-btn-ghost px-2.5 py-1.5 text-xs"
                    >
                      首页
                    </button>
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> 上一页
                    </button>
                    <button
                      type="button"
                      disabled={page >= Math.ceil(total / INVENTORY_PAGE_SIZE)}
                      onClick={() => setPage((p) => Math.min(Math.ceil(total / INVENTORY_PAGE_SIZE), p + 1))}
                      className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
                    >
                      下一页 <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={page >= Math.ceil(total / INVENTORY_PAGE_SIZE)}
                      onClick={() => setPage(Math.ceil(total / INVENTORY_PAGE_SIZE))}
                      className="pv-btn-ghost px-2.5 py-1.5 text-xs"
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

      {createModalOpen && (
        <ComponentFormModal
          categories={categories}
          defaultCategoryId={categoryId || null}
          onClose={() => setCreateModalOpen(false)}
          onSaved={() => {
            loadComponents();
            loadFacets();
            onDataChanged();
          }}
        />
      )}

      {stockTarget && (
        <StockAdjustModal
          component={stockTarget}
          onClose={() => setStockTarget(null)}
          onUpdated={() => {
            loadComponents();
            onDataChanged();
          }}
        />
      )}

      {lightboxImages && (
        <ImageLightbox images={lightboxImages} onClose={() => setLightboxImages(null)} />
      )}
    </div>
  );
};
