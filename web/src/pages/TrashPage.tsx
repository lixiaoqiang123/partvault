import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Package, RotateCcw, Trash2 } from 'lucide-react';
import type { ComponentItem, Datasheet } from '@partvault/shared';
import { api, formatBytes, formatDateTime } from '../api/client';

interface TrashPageProps {
  onDataChanged: () => void;
}

export const TrashPage: React.FC<TrashPageProps> = ({ onDataChanged }) => {
  const [components, setComponents] = useState<ComponentItem[]>([]);
  const [datasheets, setDatasheets] = useState<Array<Datasheet & { componentName: string; componentPartNumber: string }>>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listTrash();
      setComponents(res.components);
      setDatasheets(res.datasheets);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function restoreComp(id: string) {
    await api.restoreComponent(id);
    await load();
    onDataChanged();
  }

  async function purgeComp(item: ComponentItem) {
    if (!window.confirm(`彻底删除元件「${item.name} - ${item.partNumber}」？此操作不可逆，并会清理不再被引用的关联 PDF/图片文件。`)) return;
    await api.purgeComponent(item.id);
    await load();
    onDataChanged();
  }

  async function restoreDs(id: string) {
    await api.restoreDatasheet(id);
    await load();
    onDataChanged();
  }

  async function purgeDs(ds: Datasheet) {
    if (!window.confirm(`彻底删除数据手册「${ds.title}」？此操作不可逆。`)) return;
    await api.purgeDatasheet(ds.id);
    await load();
    onDataChanged();
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border-color)] bg-[var(--bg-surface)] shrink-0">
        <h2 className="text-base font-semibold text-[var(--ink-primary)]">软删除回收站</h2>
        <p className="text-xs text-[var(--ink-muted)]">
          所有网页端与智能体发起的删除都会先停留在回收站，仅限管理员在此手动恢复或彻底清理。
        </p>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-4">
        {loading ? (
          <div className="py-16 text-center text-sm text-[var(--ink-muted)]">正在加载回收站...</div>
        ) : components.length === 0 && datasheets.length === 0 ? (
          <div className="py-20 text-center text-sm text-[var(--ink-muted)]">回收站为空</div>
        ) : (
          <div className="max-w-4xl mx-auto space-y-6">
            {components.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--ink-secondary)] flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5" /> 已删除的元件 ({components.length})
                </h3>
                <div className="pv-card divide-y divide-[var(--border-color)]">
                  {components.map((c) => (
                    <div key={c.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--ink-primary)]">
                          {c.name} <span className="font-mono-tech text-xs text-[var(--ink-secondary)] ml-1">{c.partNumber}</span>
                        </div>
                        <div className="text-xs text-[var(--ink-muted)] mt-0.5">
                          删除时间：{c.deletedAt ? formatDateTime(c.deletedAt) : '-'} · 关联手册 {c.datasheetCount} 份 · 图片 {c.imageCount} 张
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => restoreComp(c.id)} className="pv-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1">
                          <RotateCcw className="w-3.5 h-3.5" /> 恢复
                        </button>
                        <button
                          type="button"
                          onClick={() => purgeComp(c)}
                          className="px-3 py-1.5 rounded-md text-xs bg-[var(--danger-bg)] text-[var(--danger-ink)] hover:opacity-90 flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> 彻底删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {datasheets.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold text-[var(--ink-secondary)] flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5" /> 已删除的数据手册 ({datasheets.length})
                </h3>
                <div className="pv-card divide-y divide-[var(--border-color)]">
                  {datasheets.map((d) => (
                    <div key={d.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--ink-primary)]">{d.title}</div>
                        <div className="text-xs text-[var(--ink-muted)] mt-0.5">
                          所属元件：{d.componentName} ({d.componentPartNumber}) · {formatBytes(d.fileSize)} · 删除于{' '}
                          {d.deletedAt ? formatDateTime(d.deletedAt) : '-'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => restoreDs(d.id)} className="pv-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1">
                          <RotateCcw className="w-3.5 h-3.5" /> 恢复
                        </button>
                        <button
                          type="button"
                          onClick={() => purgeDs(d)}
                          className="px-3 py-1.5 rounded-md text-xs bg-[var(--danger-bg)] text-[var(--danger-ink)] hover:opacity-90 flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> 彻底删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
