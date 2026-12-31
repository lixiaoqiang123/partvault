import React, { useState } from 'react';
import { FileUp, Globe, X } from 'lucide-react';
import { DOC_TYPES, DOC_TYPE_LABELS, type Datasheet, type DocType } from '@partvault/shared';
import { api } from '../api/client';

interface DatasheetUploadModalProps {
  componentId: string;
  componentLabel: string;
  onClose: () => void;
  onUploaded: (ds: Datasheet) => void;
}

export const DatasheetUploadModal: React.FC<DatasheetUploadModalProps> = ({
  componentId,
  componentLabel,
  onClose,
  onUploaded,
}) => {
  const [mode, setMode] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [docType, setDocType] = useState<DocType>('datasheet');
  const [version, setVersion] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [isPrimary, setIsPrimary] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      let created: Datasheet;
      if (mode === 'file') {
        if (!file) {
          setError('请先选择一个 PDF 文件');
          setLoading(false);
          return;
        }
        created = await api.uploadDatasheet(componentId, file, {
          title: title.trim() || undefined,
          docType,
          version: version.trim(),
          sourceUrl: sourceUrl.trim() || undefined,
          isPrimary,
        });
      } else {
        if (!url.trim()) {
          setError('请输入官方 PDF 下载链接');
          setLoading(false);
          return;
        }
        created = await api.fetchDatasheetUrl(componentId, {
          url: url.trim(),
          title: title.trim() || undefined,
          docType,
          version: version.trim(),
          isPrimary,
        });
      }
      onUploaded(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '数据手册入库失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="pv-card w-full max-w-lg p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 mb-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">添加官方数据手册</h3>
            <p className="text-xs text-[var(--ink-muted)] truncate mt-0.5">{componentLabel}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--ink-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 mb-4">
          <button
            type="button"
            onClick={() => setMode('file')}
            className={`py-2 px-3 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 ${
              mode === 'file'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <FileUp className="w-3.5 h-3.5" /> 上传本地 PDF
          </button>
          <button
            type="button"
            onClick={() => setMode('url')}
            className={`py-2 px-3 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 ${
              mode === 'url'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Globe className="w-3.5 h-3.5" /> 从官方链接拉取
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'file' ? (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">PDF 文件 *</label>
              <label className="flex flex-col items-center justify-center border border-dashed border-[var(--border-strong)] rounded-lg py-5 px-4 cursor-pointer hover:border-[var(--accent)] hover:bg-[var(--bg-subtle)] transition-colors">
                <FileUp className="w-5 h-5 text-[var(--ink-muted)] mb-1.5" />
                <span className="text-xs text-[var(--ink-primary)] font-medium">
                  {file ? file.name : '点击选择本地 PDF 数据手册'}
                </span>
                <span className="text-[11px] text-[var(--ink-muted)] mt-0.5">服务端会自动校验真实 PDF 格式并去重</span>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setFile(f);
                    if (f && !title) setTitle(f.name.replace(/\.pdf$/i, ''));
                  }}
                />
              </label>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">官方 PDF 直链 URL *</label>
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.ti.com/lit/ds/symlink/lmr14030.pdf"
                className="pv-input w-full px-3 py-2 text-sm font-mono-tech"
              />
              <p className="text-[11px] text-[var(--ink-muted)] mt-1">
                服务器会直接下载、校验真实 PDF 并对照原厂域名表自动打上来源信任徽章。
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">文档类型</label>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as DocType)}
                className="pv-input w-full px-3 py-2 text-sm"
              >
                {DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {DOC_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">版本号 / 修订号（可选）</label>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="如：Rev 6、v1.4"
                className="pv-input w-full px-3 py-2 text-sm font-mono-tech"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">显示标题（可选，默认取文件名）</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="如：LMR14030 40V 3.5A Buck Regulator Datasheet"
              className="pv-input w-full px-3 py-2 text-sm"
            />
          </div>

          {mode === 'file' && (
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">官方来源链接（可选，用于标注原厂来源）</label>
              <input
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://www.st.com/resource/en/datasheet/..."
                className="pv-input w-full px-3 py-1.5 text-xs font-mono-tech"
              />
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              className="rounded accent-[var(--accent)]"
            />
            设为该元件的默认主数据手册
          </label>

          {error && <div className="text-xs px-3 py-2 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">{error}</div>}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-color)]">
            <button type="button" onClick={onClose} className="pv-btn-ghost px-4 py-2 text-sm">
              取消
            </button>
            <button type="submit" disabled={loading} className="pv-btn-primary px-4 py-2 text-sm">
              {loading ? (mode === 'url' ? '正在拉取并校验...' : '正在上传...') : '确认入库'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
