import crypto from 'node:crypto';
import type { AuditLog } from '@partvault/shared';
import type { AppDatabase } from '../db/connection.js';
import type { AuthActor } from './auth.js';
import type { FileStorage } from './storage.js';

export interface AuditRecordInput {
  userId?: string;
  actor: AuthActor | { type: 'system'; name: string };
  action: string;
  entityType: AuditLog['entityType'];
  entityId: string;
  entityLabel: string;
  summary: string;
  beforeSnapshot?: unknown | null;
  afterSnapshot?: unknown | null;
  reversible?: boolean;
}

interface RawAuditRow {
  id: string;
  user_id: string;
  actor_type: AuditLog['actorType'];
  actor_name: string;
  action: string;
  entity_type: AuditLog['entityType'];
  entity_id: string;
  entity_label: string;
  summary: string;
  before_snapshot_json: string | null;
  after_snapshot_json: string | null;
  reversible: number;
  rolled_back_at: string | null;
  created_at: string;
}

export class AuditService {
  constructor(
    private readonly db: AppDatabase,
    private readonly storage?: FileStorage,
  ) {}

  public invalidateReversibleForDatasheet(userId: string, datasheetId: string): void {
    this.db.run(
      `UPDATE audit_logs SET reversible = 0
       WHERE user_id = ?
         AND entity_type = 'datasheet'
         AND entity_id = ?
         AND reversible = 1
         AND rolled_back_at IS NULL`,
      userId,
      datasheetId,
    );
    this.db.run(
      `UPDATE audit_logs SET reversible = 0
       WHERE user_id = ?
         AND entity_type = 'datasheet_note'
         AND reversible = 1
         AND rolled_back_at IS NULL
         AND (
           entity_id IN (SELECT id FROM datasheet_notes WHERE user_id = ? AND datasheet_id = ?)
           OR (before_snapshot_json IS NOT NULL AND json_extract(before_snapshot_json, '$.datasheet_id') = ?)
           OR (after_snapshot_json IS NOT NULL AND json_extract(after_snapshot_json, '$.datasheet_id') = ?)
         )`,
      userId,
      userId,
      datasheetId,
      datasheetId,
      datasheetId,
    );
  }

  public invalidateReversibleForComponent(userId: string, componentId: string): Array<{ sha256: string; mime_type: string }> {
    const deletedImages = this.db.all<{ sha256: string | null; mime_type: string | null }>(
      `SELECT
         json_extract(before_snapshot_json, '$.sha256') as sha256,
         json_extract(before_snapshot_json, '$.mime_type') as mime_type
       FROM audit_logs
       WHERE user_id = ?
         AND action = 'image.delete'
         AND reversible = 1
         AND rolled_back_at IS NULL
         AND before_snapshot_json IS NOT NULL
         AND json_extract(before_snapshot_json, '$.component_id') = ?`,
      userId,
      componentId,
    );

    const dsRows = this.db.all<{ id: string }>(
      'SELECT id FROM datasheets WHERE user_id = ? AND component_id = ?',
      userId,
      componentId,
    );
    for (const ds of dsRows) {
      this.invalidateReversibleForDatasheet(userId, ds.id);
    }

    this.db.run(
      `UPDATE audit_logs SET reversible = 0
       WHERE user_id = ?
         AND entity_type = 'datasheet'
         AND reversible = 1
         AND rolled_back_at IS NULL
         AND (
           (before_snapshot_json IS NOT NULL AND json_extract(before_snapshot_json, '$.component_id') = ?)
           OR (after_snapshot_json IS NOT NULL AND json_extract(after_snapshot_json, '$.component_id') = ?)
         )`,
      userId,
      componentId,
      componentId,
    );

    this.db.run(
      `UPDATE audit_logs SET reversible = 0
       WHERE user_id = ?
         AND entity_type = 'image'
         AND reversible = 1
         AND rolled_back_at IS NULL
         AND (
           entity_id IN (SELECT id FROM component_images WHERE user_id = ? AND component_id = ?)
           OR (before_snapshot_json IS NOT NULL AND json_extract(before_snapshot_json, '$.component_id') = ?)
           OR (after_snapshot_json IS NOT NULL AND json_extract(after_snapshot_json, '$.component_id') = ?)
         )`,
      userId,
      userId,
      componentId,
      componentId,
      componentId,
    );

    this.db.run(
      `UPDATE audit_logs SET reversible = 0
       WHERE user_id = ?
         AND entity_type = 'component'
         AND entity_id = ?
         AND reversible = 1
         AND rolled_back_at IS NULL`,
      userId,
      componentId,
    );

    return deletedImages
      .filter((img): img is { sha256: string; mime_type: string } => typeof img.sha256 === 'string' && img.sha256.length > 0)
      .map((img) => ({ sha256: img.sha256, mime_type: typeof img.mime_type === 'string' ? img.mime_type : 'image/png' }));
  }

  public record(input: AuditRecordInput): AuditLog {
    const userId = input.userId ?? (input.actor.type !== 'system' ? input.actor.userId : '');
    if (!userId) {
      throw new Error('审计日志缺少所属账号标识 userId');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const beforeJson = input.beforeSnapshot !== undefined && input.beforeSnapshot !== null
      ? JSON.stringify(input.beforeSnapshot)
      : null;
    const afterJson = input.afterSnapshot !== undefined && input.afterSnapshot !== null
      ? JSON.stringify(input.afterSnapshot)
      : null;
    const reversible = input.reversible ? 1 : 0;

    this.db.run(
      `INSERT INTO audit_logs
       (id, user_id, actor_type, actor_name, action, entity_type, entity_id, entity_label, summary, before_snapshot_json, after_snapshot_json, reversible, rolled_back_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      id,
      userId,
      input.actor.type,
      input.actor.name,
      input.action,
      input.entityType,
      input.entityId,
      input.entityLabel,
      input.summary,
      beforeJson,
      afterJson,
      reversible,
      now,
    );

    return {
      id,
      actorType: input.actor.type,
      actorName: input.actor.name,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      summary: input.summary,
      beforeSnapshot: input.beforeSnapshot ?? null,
      afterSnapshot: input.afterSnapshot ?? null,
      reversible: Boolean(reversible),
      rolledBackAt: null,
      createdAt: now,
    };
  }

  public list(
    userId: string,
    params: {
      actorType?: string;
      entityType?: string;
      entityId?: string;
      q?: string;
      limit?: number;
      offset?: number;
    },
  ): { items: AuditLog[]; total: number } {
    const where: string[] = ['user_id = ?'];
    const args: Array<string | number> = [userId];

    if (params.actorType) {
      if (params.actorType === 'user') {
        where.push("actor_type IN ('user', 'admin')");
      } else {
        where.push('actor_type = ?');
        args.push(params.actorType);
      }
    }
    if (params.entityType) {
      where.push('entity_type = ?');
      args.push(params.entityType);
    }
    if (params.entityId) {
      where.push('entity_id = ?');
      args.push(params.entityId);
    }
    if (params.q && params.q.trim()) {
      const pattern = `%${params.q.trim()}%`;
      where.push('(entity_label LIKE ? OR summary LIKE ? OR actor_name LIKE ? OR action LIKE ?)');
      args.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const offset = Math.max(params.offset ?? 0, 0);

    const totalRow = this.db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM audit_logs ${whereSql}`, ...args);
    const rows = this.db.all<RawAuditRow>(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      ...args,
      limit,
      offset,
    );

    return {
      total: totalRow?.cnt ?? 0,
      items: rows.map(mapAuditRow),
    };
  }

  public rollback(logId: string, actor: AuthActor): AuditLog {
    const userId = actor.userId;
    const { rollbackLog, cleanupImageBlob } = this.db.transaction(() => {
      let pendingImageCleanup: { sha256: string; mimeType: string } | null = null;
      const row = this.db.get<RawAuditRow>('SELECT * FROM audit_logs WHERE id = ? AND user_id = ?', logId, userId);
      if (!row) {
        throw new Error('审计日志记录不存在');
      }
      if (!row.reversible) {
        throw new Error('该条操作记录不支持自动回滚');
      }
      if (row.rolled_back_at) {
        throw new Error('该条操作记录已经回滚过，不能重复回滚');
      }

      const before = row.before_snapshot_json ? (JSON.parse(row.before_snapshot_json) as Record<string, unknown>) : null;
      const after = row.after_snapshot_json ? (JSON.parse(row.after_snapshot_json) as Record<string, unknown>) : null;
      const now = new Date().toISOString();

      switch (row.action) {
        case 'component.create': {
          const res = this.db.run(
            'UPDATE components SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
            now,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标元件已被彻底清理，无法回滚');
          break;
        }
        case 'component.update': {
          if (!before) throw new Error('缺少变更前快照，无法回滚');
          restoreComponentMetadataDiff(this.db, userId, row.entity_id, before, now);
          break;
        }
        case 'component.stock_adjust': {
          if (!before) throw new Error('缺少库存变更前快照，无法回滚');
          const cur = this.db.get<{ quantity: number | null; stock_note: string }>(
            'SELECT quantity, stock_note FROM components WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          if (!cur) throw new Error('目标元件已被彻底清理，无法回滚库存');
          const prevQty = (before.quantity as number | null | undefined) ?? null;
          const prevUnit = (before.quantity_unit as string | undefined) ?? '个';
          const prevNote = (before.stock_note as string | undefined) ?? '';
          const res = this.db.run(
            'UPDATE components SET quantity = ?, quantity_unit = ?, stock_note = ?, updated_at = ? WHERE id = ? AND user_id = ?',
            prevQty,
            prevUnit,
            prevNote,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标元件已被彻底清理，无法回滚库存');
          this.db.run(
            `INSERT INTO stock_transactions
             (id, user_id, component_id, change_type, delta, before_quantity, after_quantity, before_stock_note, after_stock_note, reason, actor_type, actor_name, created_at)
             VALUES (?, ?, ?, 'set', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            crypto.randomUUID(),
            userId,
            row.entity_id,
            prevQty !== null && cur.quantity !== null ? prevQty - cur.quantity : null,
            cur.quantity,
            prevQty,
            cur.stock_note,
            prevNote,
            `回滚操作日志: ${row.summary}`,
            actor.type,
            actor.name,
            now,
          );
          break;
        }
        case 'component.delete': {
          const res = this.db.run(
            'UPDATE components SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?',
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标元件已被彻底清理，无法回滚');
          break;
        }
        case 'component.restore': {
          const res = this.db.run(
            'UPDATE components SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?',
            now,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标元件已被彻底清理，无法回滚');
          break;
        }
        case 'datasheet.create': {
          const dsRow = this.db.get<{ component_id: string }>(
            'SELECT component_id FROM datasheets WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          if (!dsRow) throw new Error('目标数据手册已被彻底清理，无法回滚');
          const res = this.db.run(
            'UPDATE datasheets SET deleted_at = ?, is_primary = 0, updated_at = ? WHERE id = ? AND user_id = ?',
            now,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标数据手册已被彻底清理，无法回滚');
          ensureSinglePrimaryDatasheet(this.db, userId, dsRow.component_id, now);
          break;
        }
        case 'datasheet.update': {
          if (!before) throw new Error('缺少变更前快照，无法回滚');
          const dsRow = this.db.get<{ component_id: string; deleted_at: string | null }>(
            'SELECT component_id, deleted_at FROM datasheets WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          if (!dsRow) throw new Error('目标数据手册已被彻底清理，无法回滚');
          const wantPrimary = dsRow.deleted_at === null && Number(before.is_primary ?? 0) === 1;
          if (wantPrimary) {
            this.db.run(
              'UPDATE datasheets SET is_primary = 0, updated_at = ? WHERE user_id = ? AND component_id = ? AND id != ? AND deleted_at IS NULL',
              now,
              userId,
              dsRow.component_id,
              row.entity_id,
            );
          }
          const res = this.db.run(
            `UPDATE datasheets
             SET title = ?, doc_type = ?, version = ?, is_primary = ?, source_url = ?, source_domain = ?, source_tier = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
            String(before.title ?? ''),
            String(before.doc_type ?? 'datasheet'),
            String(before.version ?? ''),
            wantPrimary ? 1 : 0,
            (before.source_url as string | null) ?? null,
            (before.source_domain as string | null) ?? null,
            String(before.source_tier ?? 'manual_upload'),
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标数据手册已被彻底清理，无法回滚');
          ensureSinglePrimaryDatasheet(this.db, userId, dsRow.component_id, now);
          break;
        }
        case 'datasheet.delete': {
          const dsRow = this.db.get<{ component_id: string }>(
            'SELECT component_id FROM datasheets WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          if (!dsRow) throw new Error('目标数据手册已被彻底清理，无法回滚');
          const hasActivePrimary = this.db.get<{ id: string }>(
            'SELECT id FROM datasheets WHERE user_id = ? AND component_id = ? AND id != ? AND deleted_at IS NULL AND is_primary = 1 LIMIT 1',
            userId,
            dsRow.component_id,
            row.entity_id,
          );
          const nextPrimary = hasActivePrimary ? 0 : 1;
          const res = this.db.run(
            'UPDATE datasheets SET deleted_at = NULL, is_primary = ?, updated_at = ? WHERE id = ? AND user_id = ?',
            nextPrimary,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标数据手册已被彻底清理，无法回滚');
          ensureSinglePrimaryDatasheet(this.db, userId, dsRow.component_id, now);
          break;
        }
        case 'datasheet.restore': {
          const dsRow = this.db.get<{ component_id: string }>(
            'SELECT component_id FROM datasheets WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          if (!dsRow) throw new Error('目标数据手册已被彻底清理，无法回滚');
          const res = this.db.run(
            'UPDATE datasheets SET deleted_at = ?, is_primary = 0, updated_at = ? WHERE id = ? AND user_id = ?',
            now,
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标数据手册已被彻底清理，无法回滚');
          ensureSinglePrimaryDatasheet(this.db, userId, dsRow.component_id, now);
          break;
        }
        case 'datasheet_note.create': {
          const res = this.db.run('DELETE FROM datasheet_notes WHERE id = ? AND user_id = ?', row.entity_id, userId);
          if (Number(res.changes) === 0) throw new Error('目标书签/笔记已不存在，无法回滚');
          break;
        }
        case 'datasheet_note.update': {
          if (!before) throw new Error('缺少变更前快照，无法回滚');
          const res = this.db.run(
            `UPDATE datasheet_notes SET page_number = ?, title = ?, content = ?, color = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
            (before.page_number as number | null) ?? null,
            String(before.title ?? ''),
            String(before.content ?? ''),
            String(before.color ?? 'blue'),
            now,
            row.entity_id,
            userId,
          );
          if (Number(res.changes) === 0) throw new Error('目标书签/笔记已不存在，无法回滚');
          break;
        }
        case 'datasheet_note.delete': {
          if (!before) throw new Error('缺少变更前快照，无法回滚');
          const parentDs = this.db.get<{ id: string }>(
            'SELECT id FROM datasheets WHERE id = ? AND user_id = ?',
            String(before.datasheet_id ?? ''),
            userId,
          );
          if (!parentDs) throw new Error('所属数据手册已被彻底清理，无法回滚书签/笔记');
          this.db.run(
            `INSERT INTO datasheet_notes (id, user_id, datasheet_id, page_number, title, content, color, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            String(before.id),
            userId,
            String(before.datasheet_id),
            (before.page_number as number | null) ?? null,
            String(before.title ?? ''),
            String(before.content ?? ''),
            String(before.color ?? 'blue'),
            String(before.created_by ?? actor.name),
            String(before.created_at ?? now),
            now,
          );
          break;
        }
        case 'image.create': {
          const imgRow = this.db.get<{ sha256: string; mime_type: string }>(
            'SELECT sha256, mime_type FROM component_images WHERE id = ? AND user_id = ?',
            row.entity_id,
            userId,
          );
          const res = this.db.run('DELETE FROM component_images WHERE id = ? AND user_id = ?', row.entity_id, userId);
          if (Number(res.changes) === 0) throw new Error('目标图片已不存在，无法回滚');
          if (imgRow) {
            pendingImageCleanup = { sha256: imgRow.sha256, mimeType: imgRow.mime_type };
          }
          break;
        }
        case 'image.delete': {
          if (!before) throw new Error('缺少变更前快照，无法回滚');
          const parentComp = this.db.get<{ id: string }>(
            'SELECT id FROM components WHERE id = ? AND user_id = ?',
            String(before.component_id ?? ''),
            userId,
          );
          if (!parentComp) throw new Error('所属元件已被彻底清理，无法回滚图片');
          if (this.storage) {
            const filePath = this.storage.resolveImagePath(String(before.sha256 ?? ''), String(before.mime_type ?? ''));
            if (!filePath) throw new Error('图片文件已被清理，无法回滚');
          }
          this.db.run(
            `INSERT INTO component_images (id, user_id, component_id, kind, caption, sha256, mime_type, file_name, file_size, sort_order, uploaded_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            String(before.id),
            userId,
            String(before.component_id),
            String(before.kind ?? 'photo'),
            String(before.caption ?? ''),
            String(before.sha256),
            String(before.mime_type),
            String(before.file_name),
            Number(before.file_size ?? 0),
            Number(before.sort_order ?? 0),
            String(before.uploaded_by ?? actor.name),
            String(before.created_at ?? now),
          );
          break;
        }
        default:
          throw new Error(`操作类型 ${row.action} 暂不支持自动回滚`);
      }

      const markRes = this.db.run(
        'UPDATE audit_logs SET rolled_back_at = ? WHERE id = ? AND user_id = ? AND rolled_back_at IS NULL',
        now,
        logId,
        userId,
      );
      if (Number(markRes.changes) !== 1) {
        throw new Error('该条操作记录已经回滚过，不能重复回滚');
      }

      const createdLog = this.record({
        actor,
        action: 'audit.rollback',
        entityType: row.entity_type,
        entityId: row.entity_id,
        entityLabel: row.entity_label,
        summary: `已回滚「${row.summary}」`,
        beforeSnapshot: after,
        afterSnapshot: before,
        reversible: false,
      });
      return { rollbackLog: createdLog, cleanupImageBlob: pendingImageCleanup };
    });

    if (cleanupImageBlob && this.storage) {
      this.storage.cleanupOrphanImage(this.db, cleanupImageBlob.sha256, cleanupImageBlob.mimeType);
    }

    return rollbackLog;
  }
}

const ROLLBACK_SAFE_COMPONENT_COLS = new Set([
  'name',
  'part_number',
  'manufacturer',
  'marking',
  'category_id',
  'package_type',
  'description',
  'specs_json',
  'tags_json',
  'min_stock',
  'location',
  'remark',
  'needs_datasheet',
  'needs_verification',
  'recorded_at',
]);

function restoreComponentMetadataDiff(
  db: AppDatabase,
  userId: string,
  componentId: string,
  snap: Record<string, unknown>,
  now: string,
): void {
  const exists = db.get<{ id: string }>('SELECT id FROM components WHERE id = ? AND user_id = ?', componentId, userId);
  if (!exists) {
    throw new Error('元件已被彻底清理，无法回滚');
  }

  const setClauses: string[] = [];
  const params: Array<string | number | null> = [];

  for (const [col, rawVal] of Object.entries(snap)) {
    if (!ROLLBACK_SAFE_COMPONENT_COLS.has(col)) continue;
    let val = (rawVal as string | number | null | undefined) ?? null;

    // Guard against foreign-key error or cross-tenant category binding when original category was deleted after this edit
    if (col === 'category_id' && typeof val === 'string' && val.length > 0) {
      const catExists = db.get<{ id: string }>('SELECT id FROM categories WHERE id = ? AND user_id = ?', val, userId);
      if (!catExists) {
        val = null;
      }
    }

    setClauses.push(`${col} = ?`);
    params.push(val);
  }

  if (setClauses.length === 0) return;
  setClauses.push('updated_at = ?');
  params.push(now, componentId, userId);

  db.run(`UPDATE components SET ${setClauses.join(', ')} WHERE id = ? AND user_id = ?`, ...params);
}

export function ensureSinglePrimaryDatasheet(db: AppDatabase, userId: string, componentId: string, now: string): void {
  const actives = db.all<{ id: string; is_primary: number }>(
    'SELECT id, is_primary FROM datasheets WHERE user_id = ? AND component_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, rowid ASC',
    userId,
    componentId,
  );
  if (actives.length === 0) return;
  const primaries = actives.filter((d) => d.is_primary === 1);
  if (primaries.length === 1) return;

  const keeperId = primaries.length > 0 ? primaries[0].id : actives[0].id;
  db.run(
    'UPDATE datasheets SET is_primary = 0, updated_at = ? WHERE user_id = ? AND component_id = ? AND deleted_at IS NULL AND id != ?',
    now,
    userId,
    componentId,
    keeperId,
  );
  db.run('UPDATE datasheets SET is_primary = 1, updated_at = ? WHERE id = ? AND user_id = ?', now, keeperId, userId);
}

function mapAuditRow(r: RawAuditRow): AuditLog {
  return {
    id: r.id,
    actorType: r.actor_type,
    actorName: r.actor_name,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    entityLabel: r.entity_label,
    summary: r.summary,
    beforeSnapshot: r.before_snapshot_json ? JSON.parse(r.before_snapshot_json) : null,
    afterSnapshot: r.after_snapshot_json ? JSON.parse(r.after_snapshot_json) : null,
    reversible: Boolean(r.reversible),
    rolledBackAt: r.rolled_back_at,
    createdAt: r.created_at,
  };
}
