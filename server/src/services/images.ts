import crypto from 'node:crypto';
import type { ComponentImage, ImageKind } from '@partvault/shared';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/connection.js';
import type { AuditService } from './audit.js';
import type { AuthActor } from './auth.js';
import { safeFetchBuffer } from './net.js';
import { detectImageMime, type FileStorage } from './storage.js';

interface RawImageRow {
  id: string;
  component_id: string;
  kind: ImageKind;
  caption: string;
  sha256: string;
  mime_type: string;
  file_name: string;
  file_size: number;
  sort_order: number;
  uploaded_by: string;
  created_at: string;
}

export class ImageService {
  constructor(
    private readonly db: AppDatabase,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly allowUnsafeFetchForTests = false,
  ) {}

  public listByComponent(userId: string, componentId: string): ComponentImage[] {
    const rows = this.db.all<RawImageRow>(
      'SELECT * FROM component_images WHERE user_id = ? AND component_id = ? ORDER BY sort_order ASC, created_at ASC',
      userId,
      componentId,
    );
    return rows.map(mapImage);
  }

  public getById(userId: string, id: string): ComponentImage | null {
    const row = this.db.get<RawImageRow>('SELECT * FROM component_images WHERE id = ? AND user_id = ?', id, userId);
    return row ? mapImage(row) : null;
  }

  public resolveFile(userId: string, id: string): { image: ComponentImage; filePath: string } | null {
    const image = this.getById(userId, id);
    if (!image) return null;
    const filePath = this.storage.resolveImagePath(image.sha256, image.mimeType);
    if (!filePath) return null;
    return { image, filePath };
  }

  public attachBuffer(
    params: {
      componentId: string;
      buffer: Buffer;
      fileName: string;
      kind?: ImageKind;
      caption?: string;
      skipAudit?: boolean;
    },
    actor: AuthActor,
  ): ComponentImage {
    const userId = actor.userId;
    const comp = this.db.get<{ id: string; part_number: string; name: string }>(
      'SELECT id, part_number, name FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      params.componentId,
      userId,
    );
    if (!comp) throw new Error('元件不存在或已在回收站中');

    if (params.buffer.length === 0) throw new Error('图片文件为空');
    if (params.buffer.length > this.config.maxImageBytes) {
      throw new Error(`图片超出大小限制 (${Math.round(this.config.maxImageBytes / 1024 / 1024)} MB)`);
    }

    const detected = detectImageMime(params.buffer);
    if (!detected) {
      throw new Error('无效的图片文件格式（支持 PNG / JPG / WEBP / GIF / BMP）');
    }

    const saved = this.storage.saveImage(params.buffer, detected.ext);

    // Avoid linking the exact same image sha256 twice to the same component
    const existing = this.db.get<RawImageRow>(
      'SELECT * FROM component_images WHERE user_id = ? AND component_id = ? AND sha256 = ?',
      userId,
      params.componentId,
      saved.sha256,
    );
    if (existing) {
      return mapImage(existing);
    }

    const maxOrder =
      this.db.get<{ m: number | null }>(
        'SELECT MAX(sort_order) as m FROM component_images WHERE user_id = ? AND component_id = ?',
        userId,
        params.componentId,
      )?.m ?? -1;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const safeName = params.fileName.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_') || `image.${detected.ext}`;
    const kind = params.kind ?? 'photo';
    const caption = params.caption ?? '';

    this.db.run(
      `INSERT INTO component_images (id, user_id, component_id, kind, caption, sha256, mime_type, file_name, file_size, sort_order, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      params.componentId,
      kind,
      caption,
      saved.sha256,
      detected.mimeType,
      safeName,
      saved.fileSize,
      maxOrder + 1,
      actor.name,
      now,
    );

    const row = this.db.get<RawImageRow>('SELECT * FROM component_images WHERE id = ? AND user_id = ?', id, userId)!;
    if (!params.skipAudit) {
      this.audit.record({
        actor,
        action: 'image.create',
        entityType: 'image',
        entityId: id,
        entityLabel: `${comp.name} ${comp.part_number}`.trim(),
        summary: `为「${comp.part_number}」上传图片「${caption || safeName}」`,
        afterSnapshot: row,
        reversible: true,
      });
    }
    return mapImage(row);
  }

  public async fetchFromUrl(
    params: {
      componentId: string;
      url: string;
      kind?: ImageKind;
      caption?: string;
    },
    actor: AuthActor,
  ): Promise<ComponentImage> {
    const comp = this.db.get<{ id: string }>(
      'SELECT id FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      params.componentId,
      actor.userId,
    );
    if (!comp) throw new Error('元件不存在或已在回收站中');

    const fetched = await safeFetchBuffer(params.url, {
      maxBytes: this.config.maxImageBytes,
      allowUnsafeLocalForTests: this.allowUnsafeFetchForTests,
    });
    const urlPath = new URL(fetched.finalUrl).pathname;
    const rawName = decodeURIComponent(urlPath.split('/').pop() || 'photo.jpg');
    return this.attachBuffer(
      {
        componentId: params.componentId,
        buffer: fetched.buffer,
        fileName: rawName,
        kind: params.kind ?? 'photo',
        caption: params.caption ?? '',
      },
      actor,
    );
  }

  public delete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const row = this.db.get<RawImageRow>('SELECT * FROM component_images WHERE id = ? AND user_id = ?', id, userId);
    if (!row) throw new Error('图片不存在');
    const comp = this.db.get<{ part_number: string }>(
      'SELECT part_number FROM components WHERE id = ? AND user_id = ?',
      row.component_id,
      userId,
    );
    this.db.run('DELETE FROM component_images WHERE id = ? AND user_id = ?', id, userId);
    this.audit.record({
      actor,
      action: 'image.delete',
      entityType: 'image',
      entityId: id,
      entityLabel: comp?.part_number ?? row.component_id,
      summary: `移除图片「${row.caption || row.file_name}」`,
      beforeSnapshot: row,
      reversible: true,
    });
    // Note: intentionally keep disk blob until orphan GC or leave deduplicated blob so audit rollback works cleanly
  }
}

function mapImage(r: RawImageRow): ComponentImage {
  return {
    id: r.id,
    componentId: r.component_id,
    kind: r.kind,
    caption: r.caption,
    sha256: r.sha256,
    mimeType: r.mime_type,
    fileName: r.file_name,
    fileSize: r.file_size,
    sortOrder: r.sort_order,
    uploadedBy: r.uploaded_by,
    createdAt: r.created_at,
  };
}
