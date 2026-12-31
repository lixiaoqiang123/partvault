import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, ChevronDown, ChevronLeft, ChevronRight, RotateCcw, Search, User } from 'lucide-react';
import type { AuditLog } from '@partvault/shared';
import { api, formatDateTime } from '../api/client';

interface AuditLogPageProps {
  onDataChanged: () => void;
}

const AUDIT_PAGE_SIZE = 50;

export const AuditLogPage: React.FC<AuditLogPageProps> = ({ onDataChanged }) => {
  const [actorType, setActorType] = useState<string>('');
  const [entityType, setEntityType] = useState<string>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rollingId, setRollingId] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    setLoading(true);
    setLoadError('');
    try {
      const res = await api.listAuditLogs(
        {
          actorType: actorType || undefined,
          entityType: entityType || undefined,
          q: q.trim() || undefined,
          limit: AUDIT_PAGE_SIZE,
          offset: (page - 1) * AUDIT_PAGE_SIZE,
        },
        { signal: controller.signal },
      );
      if (seq !== reqSeqRef.current) return;
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      setLoadError(err instanceof Error ? err.message : '加载操作日志失败');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [actorType, entityType, q, page]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 150);
    return () => {
      clearTimeout(t);
      reqSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [load]);

  async function handleRollback(log: AuditLog) {
    if (!window.confirm(`确定回滚这条操作吗？\n\n「${log.summary}」`)) return;
    setRollingId(log.id);
    try {
      await api.rollbackAudit(log.id);
      await load();
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '回滚失败');
    } finally {
      setRollingId(null);
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border-color)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">操作审计日志</h2>
          <p className="text-xs text-[var(--ink-muted)]">记录网页管理员与外部智能体的每一次增删改、库存调整和手册变更，支持一键回滚。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder="搜型号、智能体名或动作..."
              className="pv-input pl-8 pr-3 py-1.5 text-xs w-48"
            />
          </div>
          <select
            value={actorType}
            onChange={(e) => {
              setActorType(e.target.value);
              setPage(1);
            }}
            className="pv-input px-2.5 py-1.5 text-xs"
          >
            <option value="">全部操作者</option>
            <option value="agent">仅智能体操作</option>
            <option value="admin">仅管理员操作</option>
          </select>
          <select
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
            className="pv-input px-2.5 py-1.5 text-xs"
          >
            <option value="">全部对象</option>
            <option value="component">元件与库存</option>
            <option value="datasheet">数据手册</option>
            <option value="datasheet_note">书签/笔记</option>
            <option value="image">图片附件</option>
            <option value="batch">批量迁移</option>
            <option value="settings">系统设置</option>
          </select>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-4">
        {loading ? (
          <div className="py-16 text-center text-sm text-[var(--ink-muted)]">加载日志中...</div>
        ) : loadError ? (
          <div className="py-16 text-center space-y-3">
            <div className="text-sm font-medium text-[var(--danger-ink)]">加载操作日志失败：{loadError}</div>
            <button
              type="button"
              onClick={() => void load()}
              className="pv-btn-ghost px-3 py-1.5 text-xs"
            >
              重新加载
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 text-center text-sm text-[var(--ink-muted)]">暂无匹配的操作记录</div>
        ) : (
          <div className="max-w-5xl mx-auto space-y-2">
            <div className="text-xs text-[var(--ink-muted)]">共 {total} 条记录</div>
            {items.map((log) => {
              const expanded = expandedId === log.id;
              return (
                <div key={log.id} className="pv-card overflow-hidden">
                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : log.id)}
                        className="mt-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      >
                        {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </button>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded font-medium ${
                              log.actorType === 'agent'
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                            }`}
                          >
                            {log.actorType === 'agent' ? <Bot className="w-3 h-3" /> : <User className="w-3 h-3" />}
                            {log.actorName}
                          </span>
                          <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{log.action}</span>
                          <span className="text-xs text-[var(--ink-muted)]">{formatDateTime(log.createdAt)}</span>
                          {log.rolledBackAt && (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)]">
                              已回滚
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-[var(--ink-primary)] mt-1">{log.summary}</div>
                      </div>
                    </div>

                    {log.reversible && !log.rolledBackAt && (
                      <button
                        type="button"
                        disabled={rollingId === log.id}
                        onClick={() => handleRollback(log)}
                        className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1 shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {rollingId === log.id ? '回滚中...' : '回滚此操作'}
                      </button>
                    )}
                  </div>

                  {expanded && (
                    <div className="px-4 py-3 border-t border-[var(--border-color)] bg-[var(--bg-subtle)]/50 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="font-medium text-[var(--ink-secondary)] mb-1">变更前快照</div>
                        <pre className="p-2.5 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-auto max-h-56 font-mono-tech text-[11px] text-[var(--ink-secondary)]">
                          {log.beforeSnapshot ? JSON.stringify(log.beforeSnapshot, null, 2) : '（无）'}
                        </pre>
                      </div>
                      <div>
                        <div className="font-medium text-[var(--ink-secondary)] mb-1">变更后快照</div>
                        <pre className="p-2.5 rounded bg-[var(--bg-surface)] border border-[var(--border-color)] overflow-auto max-h-56 font-mono-tech text-[11px] text-[var(--ink-secondary)]">
                          {log.afterSnapshot ? JSON.stringify(log.afterSnapshot, null, 2) : '（无）'}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {total > AUDIT_PAGE_SIZE && (
              <div className="pt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                <span className="font-mono-tech">
                  第 {page} / {Math.ceil(total / AUDIT_PAGE_SIZE)} 页 · 共 {total} 条记录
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
                    disabled={page >= Math.ceil(total / AUDIT_PAGE_SIZE)}
                    onClick={() => setPage((p) => Math.min(Math.ceil(total / AUDIT_PAGE_SIZE), p + 1))}
                    className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
                  >
                    下一页 <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={page >= Math.ceil(total / AUDIT_PAGE_SIZE)}
                    onClick={() => setPage(Math.ceil(total / AUDIT_PAGE_SIZE))}
                    className="pv-btn-ghost px-2.5 py-1.5 text-xs"
                  >
                    末页
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
