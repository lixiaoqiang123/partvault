import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, RotateCcw, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { IMAGE_KIND_LABELS, type ComponentImage } from '@partvault/shared';
import { api, formatBytes, formatDateTime } from '../api/client';

interface ImageLightboxProps {
  images: ComponentImage[];
  initialIndex?: number;
  onClose: () => void;
  onDelete?: (imageId: string) => Promise<void> | void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  images,
  initialIndex = 0,
  onClose,
  onDelete,
}) => {
  const [index, setIndex] = useState(Math.min(Math.max(initialIndex, 0), Math.max(images.length - 1, 0)));
  const [scale, setScale] = useState(1);
  const [deleting, setDeleting] = useState(false);

  const current = images[index];

  useEffect(() => {
    setScale(1);
  }, [index]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && images.length > 1) setIndex((i) => (i - 1 + images.length) % images.length);
      else if (e.key === 'ArrowRight' && images.length > 1) setIndex((i) => (i + 1) % images.length);
      else if (e.key === '+' || e.key === '=') setScale((s) => Math.min(s + 0.25, 4));
      else if (e.key === '-') setScale((s) => Math.max(s - 0.25, 0.5));
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [images.length, onClose]);

  if (!current) return null;

  async function handleDelete() {
    if (!onDelete || !current) return;
    if (!window.confirm('确定要移除这张图片吗？（可在操作日志中回滚）')) return;
    setDeleting(true);
    try {
      await onDelete(current.id);
      if (images.length <= 1) {
        onClose();
      } else {
        setIndex((i) => Math.max(0, i - 1));
      }
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-[var(--lightbox-bg)] flex flex-col">
      {/* Top Bar */}
      <div className="h-12 px-4 flex items-center justify-between text-[var(--lightbox-text)] border-b border-[var(--lightbox-border)] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-xs px-2 py-0.5 rounded border border-[var(--lightbox-border)] text-[var(--lightbox-muted)] shrink-0">
            {IMAGE_KIND_LABELS[current.kind]}
          </span>
          <span className="text-sm font-medium truncate">{current.caption || current.fileName}</span>
          {images.length > 1 && (
            <span className="font-mono-tech text-xs text-[var(--lightbox-muted)] shrink-0 pv-tabular">
              {index + 1} / {images.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(s - 0.25, 0.5))}
            className="p-1.5 rounded hover:bg-[var(--lightbox-border)]"
            title="缩小"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="font-mono-tech text-xs w-12 text-center pv-tabular">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(s + 0.25, 4))}
            className="p-1.5 rounded hover:bg-[var(--lightbox-border)]"
            title="放大"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setScale(1)}
            className="p-1.5 rounded hover:bg-[var(--lightbox-border)]"
            title="还原尺寸"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <a
            href={api.imageFileUrl(current.id)}
            download={current.fileName}
            className="p-1.5 rounded hover:bg-[var(--lightbox-border)]"
            title="下载原图"
          >
            <Download className="w-4 h-4" />
          </a>
          {onDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={handleDelete}
              className="p-1.5 rounded hover:bg-[var(--danger-soft)] text-[var(--danger)]"
              title="移除图片"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 ml-1 rounded hover:bg-[var(--lightbox-border)]"
            title="关闭 (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Stage */}
      <div
        className="flex-1 min-h-0 relative flex items-center justify-center overflow-auto p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setScale((s) => Math.min(4, Math.max(0.5, s + (e.deltaY < 0 ? 0.15 : -0.15))));
          }
        }}
      >
        {images.length > 1 && (
          <button
            type="button"
            onClick={() => setIndex((i) => (i - 1 + images.length) % images.length)}
            className="fixed left-3 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-[var(--overlay-scrim)] text-[var(--lightbox-text)] border border-[var(--lightbox-border)] hover:border-[var(--accent)] z-10"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        <img
          src={api.imageFileUrl(current.id)}
          alt={current.caption || current.fileName}
          style={{ transform: `scale(${scale})`, transformOrigin: 'center center' }}
          className="max-h-[82vh] max-w-[90vw] object-contain rounded transition-transform duration-100 select-none"
        />

        {images.length > 1 && (
          <button
            type="button"
            onClick={() => setIndex((i) => (i + 1) % images.length)}
            className="fixed right-3 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-[var(--overlay-scrim)] text-[var(--lightbox-text)] border border-[var(--lightbox-border)] hover:border-[var(--accent)] z-10"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Footer Meta */}
      <div className="px-4 py-2 text-xs text-[var(--lightbox-muted)] border-t border-[var(--lightbox-border)] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <span>
          上传者：{current.uploadedBy} · {formatDateTime(current.createdAt)} · {formatBytes(current.fileSize)}
        </span>
        {images.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {images.map((img, i) => (
              <button
                key={img.id}
                type="button"
                onClick={() => setIndex(i)}
                className={`w-9 h-9 rounded overflow-hidden border-2 shrink-0 ${
                  i === index ? 'border-[var(--accent)]' : 'border-transparent opacity-60 hover:opacity-100'
                }`}
              >
                <img src={api.imageFileUrl(img.id)} alt="" className="w-full h-full object-cover" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
