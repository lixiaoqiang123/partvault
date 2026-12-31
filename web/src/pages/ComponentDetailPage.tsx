import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookX,
  Check,
  Copy,
  Edit3,
  HelpCircle,
  ImagePlus,
  MapPin,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { IMAGE_KINDS, IMAGE_KIND_LABELS, type Category, type ComponentDetail, type ImageKind } from '@partvault/shared';
import { api, copyTextToClipboard, formatDateTime, formatStockDisplay } from '../api/client';
import { ComponentFormModal } from '../components/ComponentFormModal';
import { DatasheetReader } from '../components/DatasheetReader';
import { DatasheetUploadModal } from '../components/DatasheetUploadModal';
import { ImageLightbox } from '../components/ImageLightbox';
import { StockAdjustModal } from '../components/StockAdjustModal';

interface ComponentDetailPageProps {
  mode?: 'page' | 'drawer';
  componentId: string;
  initialDatasheetId?: string | null;
  categories: Category[];
  onBack: () => void;
  onDataChanged: () => void;
}

export const ComponentDetailPage: React.FC<ComponentDetailPageProps> = ({
  mode = 'page',
  componentId,
  initialDatasheetId = null,
  categories,
  onBack,
  onDataChanged,
}) => {
  const [detail, setDetail] = useState<ComponentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [editOpen, setEditOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [uploadDsOpen, setUploadDsOpen] = useState(false);
  const [readerFullscreen, setReaderFullscreen] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [copiedPart, setCopiedPart] = useState(false);

  const [uploadingImg, setUploadingImg] = useState(false);
  const [imgKind, setImgKind] = useState<ImageKind>('photo');
  const [imgCaption, setImgCaption] = useState('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setDetail(await api.getComponent(componentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载元件详情失败');
    } finally {
      setLoading(false);
    }
  }, [componentId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  // Allow Esc to close drawer cleanly when no inner modal or fullscreen reader is active
  useEffect(() => {
    if (mode !== 'drawer') return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (editOpen || stockOpen || uploadDsOpen || lightboxIdx !== null || readerFullscreen) return;
      onBack();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, editOpen, stockOpen, uploadDsOpen, lightboxIdx, readerFullscreen, onBack]);

  function copyPartNumber() {
    if (!detail) return;
    void copyTextToClipboard(detail.partNumber).then((ok) => {
      if (!ok) return;
      setCopiedPart(true);
      setTimeout(() => setCopiedPart(false), 1400);
    });
  }

  async function handleDeleteComponent() {
    if (!detail) return;
    if (!window.confirm(`确定将元件「${detail.name} - ${detail.partNumber}」移入回收站吗？`)) return;
    await api.deleteComponent(detail.id);
    onDataChanged();
    onBack();
  }

  async function handleImageFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !detail) return;
    setUploadingImg(true);
    try {
      await api.uploadImage(detail.id, file, { kind: imgKind, caption: imgCaption.trim() });
      setImgCaption('');
      await loadDetail();
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploadingImg(false);
    }
  }

  async function handleDeleteImage(imageId: string) {
    await api.deleteImage(imageId);
    await loadDetail();
    onDataChanged();
  }

  if (loading) {
    return (
      <div className="flex-1 flex flex-col bg-[var(--surface)]">
        <div className="h-12 px-4 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <span className="text-xs text-[var(--text-muted)]">正在加载元件详情...</span>
          <button
            type="button"
            onClick={onBack}
            className="pv-btn-ghost p-1.5 text-[var(--text-muted)]"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-10 text-center text-sm text-[var(--text-muted)]">正在加载元件详情...</div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="flex-1 flex flex-col bg-[var(--surface)]">
        <div className="h-12 px-4 border-b border-[var(--border)] flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="pv-btn-ghost p-1.5 text-[var(--text-muted)]"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-10 text-center space-y-3">
          <div className="text-sm text-[var(--danger)]">{error || '元件不存在'}</div>
          <button type="button" onClick={onBack} className="pv-btn-ghost px-4 py-2 text-xs">
            关闭详情
          </button>
        </div>
      </div>
    );
  }

  const specEntries = Object.entries(detail.specs);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]">
      {/* Top Action Bar */}
      <div className="h-12 px-4 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {mode === 'page' && (
            <button
              type="button"
              onClick={onBack}
              className="pv-btn-ghost px-2.5 h-8 text-xs flex items-center gap-1 shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> 返回列表
            </button>
          )}
          <span className="font-mono-tech text-sm font-semibold text-[var(--text)] truncate" title={detail.partNumber}>
            {detail.partNumber}
          </span>
          <button
            type="button"
            onClick={copyPartNumber}
            className="p-1 rounded text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] shrink-0"
            title={copiedPart ? '已复制型号' : '复制型号'}
          >
            {copiedPart ? <Check className="w-3.5 h-3.5 text-[var(--accent)]" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          <span className="hidden sm:inline text-xs text-[var(--text-muted)] truncate">{detail.name}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setStockOpen(true)}
            className="pv-control px-2.5 flex items-center gap-1"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> 调库存
          </button>
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="pv-control px-2.5 flex items-center gap-1"
          >
            <Edit3 className="w-3.5 h-3.5" /> 编辑
          </button>
          <button
            type="button"
            onClick={handleDeleteComponent}
            className="pv-control px-2 text-[var(--text-muted)] hover:text-[var(--danger)] flex items-center"
            title="移入回收站"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          {mode === 'drawer' && (
            <button
              type="button"
              onClick={onBack}
              className="pv-control px-2 ml-0.5 text-[var(--text-muted)] hover:text-[var(--text)] flex items-center"
              title="关闭抽屉 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Responsive Split Workspace: Left Dossier / Right PDF.js Reader */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Left Dossier Pane */}
        <div className="w-full lg:w-[350px] xl:w-[380px] shrink-0 lg:overflow-y-auto border-b lg:border-b-0 lg:border-r border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
          {/* Identity Card */}
          <div className="pv-card p-3.5 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono-tech text-sm font-semibold text-[var(--text)] break-all">
                  {detail.partNumber}
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-0.5">{detail.name}</div>
              </div>
              {detail.categoryName && (
                <span className="text-[11px] px-2 py-0.5 rounded pv-badge-neutral shrink-0">
                  {detail.categoryName}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 text-xs">
              {detail.manufacturer && (
                <span className="px-2 py-0.5 rounded pv-badge-neutral">原厂：{detail.manufacturer}</span>
              )}
              {detail.packageType && (
                <span className="font-mono-tech px-2 py-0.5 rounded pv-badge-neutral">封装：{detail.packageType}</span>
              )}
              {detail.marking && (
                <span className="font-mono-tech px-2 py-0.5 rounded pv-badge-neutral">丝印：{detail.marking}</span>
              )}
              {detail.needsVerification && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded pv-badge-warning font-medium">
                  <HelpCircle className="w-3 h-3" /> 待核实型号
                </span>
              )}
              {detail.isLowStock && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded pv-badge-warning font-medium">
                  <AlertTriangle className="w-3 h-3" /> 低库存预警
                </span>
              )}
              {detail.datasheets.length === 0 && detail.needsDatasheet && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded pv-badge-danger font-medium">
                  <BookX className="w-3 h-3" /> 缺手册
                </span>
              )}
            </div>

            {detail.description && (
              <p className="text-xs text-[var(--text-muted)] leading-relaxed pt-0.5">{detail.description}</p>
            )}

            {detail.remark && (
              <div className="text-xs px-2.5 py-2 rounded bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)] leading-relaxed">
                <span className="text-[var(--text)] font-medium">备注 / 核对与来源：</span>
                {detail.remark}
              </div>
            )}

            {detail.tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <Tag className="w-3 h-3 text-[var(--text-muted)]" />
                {detail.tags.map((t) => (
                  <span key={t} className="text-[11px] px-1.5 py-0.5 rounded border border-[var(--border)] text-[var(--text-muted)]">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Stock & Location Card */}
          <div className="pv-card p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text)]">库存与库位</span>
              <button
                type="button"
                onClick={() => setStockOpen(true)}
                className="text-xs text-[var(--accent)] hover:underline"
              >
                入库 / 出库 / 盘点
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded-md bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[11px] text-[var(--text-muted)]">当前库存</div>
                <div
                  className={`font-mono-tech text-base font-semibold mt-0.5 pv-tabular ${
                    detail.isLowStock ? 'text-[var(--warning)]' : 'text-[var(--text)]'
                  }`}
                >
                  {formatStockDisplay(detail)}
                </div>
                {detail.minStock !== null && (
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5 pv-tabular">预警线：≤ {detail.minStock}</div>
                )}
              </div>
              <div className="p-2.5 rounded-md bg-[var(--bg)] border border-[var(--border)]">
                <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> 存放库位
                </div>
                <div className="text-sm font-medium text-[var(--text)] mt-1 break-words">
                  {detail.location || <span className="text-[var(--text-muted)]">未填写</span>}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-0.5 pv-tabular">录入日期：{detail.recordedAt}</div>
              </div>
            </div>

            {detail.recentTransactions.length > 0 && (
              <div className="pt-2 border-t border-[var(--border)] space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--text-muted)]">最近出入库记录</div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {detail.recentTransactions.slice(0, 8).map((tx) => (
                    <div key={tx.id} className="text-[11px] flex items-center justify-between gap-2 text-[var(--text-muted)]">
                      <span className="truncate">
                        <span className="font-mono-tech font-medium text-[var(--text)]">
                          {tx.changeType === 'in'
                            ? `+${tx.delta}`
                            : tx.changeType === 'out'
                              ? `${tx.delta}`
                              : `设为 ${tx.afterQuantity ?? tx.afterStockNote}`}
                        </span>
                        {tx.reason ? ` · ${tx.reason}` : ''}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] shrink-0 pv-tabular">
                        {tx.actorName} · {formatDateTime(tx.createdAt).slice(5)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Structured Specs Card */}
          <div className="pv-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text)]">规格参数</span>
              <button type="button" onClick={() => setEditOpen(true)} className="text-xs text-[var(--accent)] hover:underline">
                编辑参数
              </button>
            </div>
            {specEntries.length === 0 ? (
              <div className="text-xs text-[var(--text-muted)]">暂无结构化参数（可手动编辑或由智能体读取官方手册后自动补全）</div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {specEntries.map(([k, v]) => (
                  <div key={k} className="px-2.5 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                    <div className="text-[11px] text-[var(--text-muted)]">{k}</div>
                    <div className="font-mono-tech text-xs font-medium text-[var(--text)] break-all mt-0.5">{v}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Photos & Order Screenshots Gallery */}
          <div className="pv-card p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text)]">
                实物照片 / 标签照 / 订单截图 (<span className="pv-tabular">{detail.images.length}</span>)
              </span>
            </div>

            {detail.images.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {detail.images.map((img, i) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => setLightboxIdx(i)}
                    className="group relative aspect-square rounded-md overflow-hidden border border-[var(--border)] hover:border-[var(--accent)] bg-[var(--surface-2)]"
                  >
                    <img
                      src={api.imageFileUrl(img.id)}
                      alt={img.caption || img.fileName}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute bottom-0 inset-x-0 bg-[var(--overlay-scrim)] text-[var(--lightbox-text)] text-[10px] px-1.5 py-0.5 truncate text-left">
                      {img.caption || IMAGE_KIND_LABELS[img.kind]}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <select
                value={imgKind}
                onChange={(e) => setImgKind(e.target.value as ImageKind)}
                className="pv-control px-2 text-xs"
              >
                {IMAGE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {IMAGE_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={imgCaption}
                onChange={(e) => setImgCaption(e.target.value)}
                placeholder="图片说明(可选)"
                className="pv-input flex-1 min-w-[100px] h-8 px-2 text-xs"
              />
              <label className="pv-control px-2.5 flex items-center gap-1 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5" />
                {uploadingImg ? '上传中...' : '上传'}
                <input type="file" accept="image/*" className="hidden" disabled={uploadingImg} onChange={handleImageFilePicked} />
              </label>
            </div>
          </div>
        </div>

        {/* Right Full-Height PDF.js Enhanced Datasheet Reader */}
        <div className="flex-1 min-w-0 min-h-[560px] lg:min-h-0 flex flex-col overflow-hidden">
          <DatasheetReader
            datasheets={detail.datasheets}
            initialDatasheetId={initialDatasheetId}
            fullscreen={readerFullscreen}
            onToggleFullscreen={() => setReaderFullscreen((v) => !v)}
            onOpenUpload={() => setUploadDsOpen(true)}
            onDatasheetsChanged={() => {
              loadDetail();
              onDataChanged();
            }}
          />
        </div>
      </div>

      {editOpen && (
        <ComponentFormModal
          categories={categories}
          initial={detail}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            loadDetail();
            onDataChanged();
          }}
        />
      )}

      {stockOpen && (
        <StockAdjustModal
          component={detail}
          onClose={() => setStockOpen(false)}
          onUpdated={() => {
            loadDetail();
            onDataChanged();
          }}
        />
      )}

      {uploadDsOpen && (
        <DatasheetUploadModal
          componentId={detail.id}
          componentLabel={`${detail.partNumber} · ${detail.name}`}
          onClose={() => setUploadDsOpen(false)}
          onUploaded={() => {
            loadDetail();
            onDataChanged();
          }}
        />
      )}

      {lightboxIdx !== null && detail.images.length > 0 && (
        <ImageLightbox
          images={detail.images}
          initialIndex={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
          onDelete={handleDeleteImage}
        />
      )}
    </div>
  );
};
