import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Edit3,
  HelpCircle,
  ImagePlus,
  MapPin,
  SlidersHorizontal,
  Tag,
  Trash2,
} from 'lucide-react';
import { IMAGE_KINDS, IMAGE_KIND_LABELS, type Category, type ComponentDetail, type ImageKind } from '@partvault/shared';
import { api, formatDateTime, formatStockDisplay } from '../api/client';
import { ComponentFormModal } from '../components/ComponentFormModal';
import { DatasheetReader } from '../components/DatasheetReader';
import { DatasheetUploadModal } from '../components/DatasheetUploadModal';
import { ImageLightbox } from '../components/ImageLightbox';
import { StockAdjustModal } from '../components/StockAdjustModal';

interface ComponentDetailPageProps {
  componentId: string;
  categories: Category[];
  onBack: () => void;
  onDataChanged: () => void;
}

export const ComponentDetailPage: React.FC<ComponentDetailPageProps> = ({
  componentId,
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
    return <div className="p-10 text-center text-sm text-[var(--ink-muted)]">正在加载元件详情...</div>;
  }

  if (error || !detail) {
    return (
      <div className="p-10 text-center space-y-3">
        <div className="text-sm text-[var(--danger-ink)]">{error || '元件不存在'}</div>
        <button type="button" onClick={onBack} className="pv-btn-ghost px-4 py-2 text-xs">
          返回元件库
        </button>
      </div>
    );
  }

  const specEntries = Object.entries(detail.specs);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Top Breadcrumb & Action Bar */}
      <div className="h-12 px-4 border-b border-[var(--border-color)] bg-[var(--bg-surface)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="pv-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> 返回列表
          </button>
          <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">{detail.name}</span>
          <span className="hidden sm:inline font-mono-tech text-xs text-[var(--ink-muted)] truncate">
            {detail.partNumber}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setStockOpen(true)}
            className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> 调库存
          </button>
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="pv-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
          >
            <Edit3 className="w-3.5 h-3.5" /> 编辑
          </button>
          <button
            type="button"
            onClick={handleDeleteComponent}
            className="pv-btn-ghost p-1.5 text-[var(--ink-muted)] hover:text-[var(--danger-ink)]"
            title="移入回收站"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Responsive Split Workspace: Left Dossier / Right PDF.js Reader */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Left Dossier Pane */}
        <div className="w-full lg:w-[400px] xl:w-[440px] shrink-0 lg:overflow-y-auto border-b lg:border-b-0 lg:border-r border-[var(--border-color)] bg-[var(--bg-canvas)] p-4 space-y-4">
          {/* Identity Card */}
          <div className="pv-card p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-base font-semibold text-[var(--ink-primary)]">{detail.name}</div>
                <div className="font-mono-tech text-sm text-[var(--accent-ink)] mt-0.5 break-all">
                  {detail.partNumber}
                </div>
              </div>
              {detail.categoryName && (
                <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)] shrink-0">
                  {detail.categoryName}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 text-xs">
              {detail.manufacturer && (
                <span className="px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                  原厂：{detail.manufacturer}
                </span>
              )}
              {detail.packageType && (
                <span className="font-mono-tech px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                  封装：{detail.packageType}
                </span>
              )}
              {detail.marking && (
                <span className="font-mono-tech px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium">
                  丝印：{detail.marking}
                </span>
              )}
              {detail.needsVerification && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)] font-medium">
                  <HelpCircle className="w-3 h-3" /> 待核实型号
                </span>
              )}
              {detail.isLowStock && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)] font-medium">
                  <AlertTriangle className="w-3 h-3" /> 低库存预警
                </span>
              )}
            </div>

            {detail.description && (
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed pt-1">{detail.description}</p>
            )}

            {detail.remark && (
              <div className="text-xs px-2.5 py-2 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                备注：{detail.remark}
              </div>
            )}

            {detail.tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-1">
                <Tag className="w-3 h-3 text-[var(--ink-muted)]" />
                {detail.tags.map((t) => (
                  <span key={t} className="text-[11px] px-1.5 py-0.5 rounded border border-[var(--border-color)] text-[var(--ink-secondary)]">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Stock & Location Card */}
          <div className="pv-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--ink-secondary)]">库存与库位</span>
              <button
                type="button"
                onClick={() => setStockOpen(true)}
                className="text-xs text-[var(--accent)] hover:underline"
              >
                入库 / 出库 / 盘点
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)]">
                <div className="text-[11px] text-[var(--ink-muted)]">当前库存</div>
                <div className="font-mono-tech text-base font-semibold text-[var(--ink-primary)] mt-0.5">
                  {formatStockDisplay(detail)}
                </div>
                {detail.minStock !== null && (
                  <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">预警线：≤ {detail.minStock}</div>
                )}
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)]">
                <div className="text-[11px] text-[var(--ink-muted)] flex items-center gap-1">
                  <MapPin className="w-3 h-3" /> 存放库位
                </div>
                <div className="text-sm font-medium text-[var(--ink-primary)] mt-1 break-words">
                  {detail.location || '未填写'}
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">记录：{detail.recordedAt}</div>
              </div>
            </div>

            {detail.recentTransactions.length > 0 && (
              <div className="pt-2 border-t border-[var(--border-color)] space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--ink-muted)]">最近出入库记录</div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {detail.recentTransactions.slice(0, 8).map((tx) => (
                    <div key={tx.id} className="text-[11px] flex items-center justify-between gap-2 text-[var(--ink-secondary)]">
                      <span className="truncate">
                        <span className="font-mono-tech font-medium text-[var(--ink-primary)]">
                          {tx.changeType === 'in'
                            ? `+${tx.delta}`
                            : tx.changeType === 'out'
                              ? `${tx.delta}`
                              : `设为 ${tx.afterQuantity ?? tx.afterStockNote}`}
                        </span>
                        {tx.reason ? ` · ${tx.reason}` : ''}
                      </span>
                      <span className="text-[10px] text-[var(--ink-muted)] shrink-0">
                        {tx.actorName} · {formatDateTime(tx.createdAt).slice(5)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Structured Specs Card */}
          <div className="pv-card p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--ink-secondary)]">规格参数</span>
              <button type="button" onClick={() => setEditOpen(true)} className="text-xs text-[var(--accent)] hover:underline">
                编辑参数
              </button>
            </div>
            {specEntries.length === 0 ? (
              <div className="text-xs text-[var(--ink-muted)]">暂无结构化参数（可手动编辑或由智能体读取官方手册后自动补全）</div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {specEntries.map(([k, v]) => (
                  <div key={k} className="px-2.5 py-1.5 rounded bg-[var(--bg-subtle)]">
                    <div className="text-[11px] text-[var(--ink-muted)]">{k}</div>
                    <div className="font-mono-tech text-xs font-medium text-[var(--ink-primary)] break-all mt-0.5">{v}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Photos & Order Screenshots Gallery */}
          <div className="pv-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--ink-secondary)]">
                实物照片 / 标签照 / 订单截图 ({detail.images.length})
              </span>
            </div>

            {detail.images.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {detail.images.map((img, i) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => setLightboxIdx(i)}
                    className="group relative aspect-square rounded-md overflow-hidden border border-[var(--border-color)] hover:border-[var(--accent)] bg-[var(--bg-subtle)]"
                  >
                    <img
                      src={api.imageFileUrl(img.id)}
                      alt={img.caption || img.fileName}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-150"
                    />
                    <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[10px] px-1.5 py-0.5 truncate text-left">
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
                className="pv-input px-2 py-1 text-xs"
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
                className="pv-input flex-1 min-w-[110px] px-2 py-1 text-xs"
              />
              <label className="pv-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5" />
                {uploadingImg ? '上传中...' : '上传图片'}
                <input type="file" accept="image/*" className="hidden" disabled={uploadingImg} onChange={handleImageFilePicked} />
              </label>
            </div>
          </div>
        </div>

        {/* Right Full-Height PDF.js Enhanced Datasheet Reader */}
        <div className="flex-1 min-w-0 min-h-[560px] lg:min-h-0 flex flex-col overflow-hidden">
          <DatasheetReader
            datasheets={detail.datasheets}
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
          componentLabel={`${detail.name} · ${detail.partNumber}`}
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
