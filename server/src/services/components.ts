import crypto from 'node:crypto';
import type {
  ComponentDetail,
  ComponentItem,
  Datasheet,
  InventorySummary,
  StockTransaction,
} from '@partvault/shared';
import type { AppDatabase } from '../db/connection.js';
import { HttpError } from '../errors.js';
import type { AuditService } from './audit.js';
import type { AuthActor } from './auth.js';
import type { CategoryService } from './categories.js';
import type { ImageService } from './images.js';
import type { FileStorage } from './storage.js';

interface RawComponentRow {
  id: string;
  name: string;
  part_number: string;
  manufacturer: string;
  marking: string;
  category_id: string | null;
  category_name?: string | null;
  package_type: string;
  description: string;
  specs_json: string;
  tags_json: string;
  quantity: number | null;
  quantity_unit: string;
  stock_note: string;
  min_stock: number | null;
  location: string;
  remark: string;
  needs_datasheet: number;
  needs_verification: number;
  recorded_at: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  datasheet_count?: number;
  image_count?: number;
  primary_image_id?: string | null;
}

export interface ComponentSearchParams {
  q?: string;
  categoryId?: string;
  packageType?: string;
  location?: string;
  lowStockOnly?: boolean;
  missingDatasheetOnly?: boolean;
  needsVerificationOnly?: boolean;
  specKey?: string;
  specValue?: string;
  tag?: string;
  sortBy?: 'updated' | 'created' | 'name' | 'quantity_asc' | 'quantity_desc';
  limit?: number;
  offset?: number;
}

export interface ComponentCreateInput {
  name: string;
  partNumber: string;
  manufacturer?: string;
  marking?: string;
  categoryId?: string | null;
  packageType?: string;
  description?: string;
  specs?: Record<string, string>;
  tags?: string[];
  quantity?: number | null;
  quantityUnit?: string;
  stockNote?: string;
  minStock?: number | null;
  location?: string;
  remark?: string;
  needsDatasheet?: boolean;
  needsVerification?: boolean;
  recordedAt?: string;
}

export class ComponentService {
  constructor(
    private readonly db: AppDatabase,
    private readonly categories: CategoryService,
    private readonly images: ImageService,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
  ) {}

  public list(userId: string, params: ComponentSearchParams): { items: ComponentItem[]; total: number } {
    const where: string[] = ['c.user_id = ?', 'c.deleted_at IS NULL'];
    const args: Array<string | number> = [userId];

    if (params.categoryId) {
      const ids = this.categories.getDescendantIds(userId, params.categoryId);
      const placeholders = ids.map(() => '?').join(', ');
      where.push(`c.category_id IN (${placeholders})`);
      args.push(...ids);
    }

    if (params.packageType && params.packageType.trim()) {
      where.push('c.package_type = ?');
      args.push(params.packageType.trim());
    }

    if (params.location && params.location.trim()) {
      where.push('c.location = ?');
      args.push(params.location.trim());
    }

    if (params.lowStockOnly) {
      where.push('c.quantity IS NOT NULL AND c.min_stock IS NOT NULL AND c.quantity <= c.min_stock');
    }

    if (params.missingDatasheetOnly) {
      where.push(
        'c.needs_datasheet = 1 AND NOT EXISTS (SELECT 1 FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id AND d.deleted_at IS NULL)',
      );
    }

    if (params.needsVerificationOnly) {
      where.push('c.needs_verification = 1');
    }

    if (params.tag && params.tag.trim()) {
      where.push('c.tags_json LIKE ?');
      args.push(`%"${params.tag.trim()}"%`);
    }

    if (params.q && params.q.trim()) {
      // Split multi-token queries so "0603 10uF" or "STM32 QFN" matches all tokens across fields
      const tokens = params.q.trim().split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        const pattern = `%${tok}%`;
        where.push(`(
          c.name LIKE ? OR c.part_number LIKE ? OR c.manufacturer LIKE ? OR c.marking LIKE ?
          OR c.package_type LIKE ? OR c.location LIKE ? OR c.description LIKE ? OR c.remark LIKE ?
          OR c.specs_json LIKE ? OR c.tags_json LIKE ? OR c.stock_note LIKE ?
        )`);
        args.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
      }
    }

    // Spec key/value filter
    if (params.specKey && params.specKey.trim()) {
      const k = params.specKey.trim();
      if (params.specValue && params.specValue.trim()) {
        where.push('LOWER(COALESCE(json_extract(c.specs_json, ?), \'\')) LIKE LOWER(?)');
        args.push(`$."${k.replace(/"/g, '')}"`, `%${params.specValue.trim()}%`);
      } else {
        where.push('json_extract(c.specs_json, ?) IS NOT NULL');
        args.push(`$."${k.replace(/"/g, '')}"`);
      }
    } else if (params.specValue && params.specValue.trim()) {
      where.push('c.specs_json LIKE ?');
      args.push(`%${params.specValue.trim()}%`);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    let orderSql = 'ORDER BY c.updated_at DESC, c.rowid DESC';
    if (params.sortBy === 'created') orderSql = 'ORDER BY c.created_at DESC, c.rowid DESC';
    else if (params.sortBy === 'name') orderSql = 'ORDER BY c.name ASC, c.part_number ASC';
    else if (params.sortBy === 'quantity_asc') orderSql = 'ORDER BY CASE WHEN c.quantity IS NULL THEN 1 ELSE 0 END, c.quantity ASC';
    else if (params.sortBy === 'quantity_desc') orderSql = 'ORDER BY CASE WHEN c.quantity IS NULL THEN 1 ELSE 0 END, c.quantity DESC';

    const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
    const offset = Math.max(params.offset ?? 0, 0);

    const totalRow = this.db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM components c ${whereSql}`, ...args);
    const rows = this.db.all<RawComponentRow>(
      `SELECT c.*,
        cat.name as category_name,
        (SELECT COUNT(*) FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id AND d.deleted_at IS NULL) as datasheet_count,
        (SELECT COUNT(*) FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id) as image_count,
        (SELECT img.id FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id ORDER BY img.sort_order ASC, img.created_at ASC LIMIT 1) as primary_image_id
       FROM components c
       LEFT JOIN categories cat ON cat.id = c.category_id AND cat.user_id = c.user_id
       ${whereSql}
       ${orderSql}
       LIMIT ? OFFSET ?`,
      ...args,
      limit,
      offset,
    );

    return {
      total: totalRow?.cnt ?? 0,
      items: rows.map(mapComponent),
    };
  }

  public getDetail(userId: string, id: string): ComponentDetail | null {
    const row = this.db.get<RawComponentRow>(
      `SELECT c.*,
        cat.name as category_name,
        (SELECT COUNT(*) FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id AND d.deleted_at IS NULL) as datasheet_count,
        (SELECT COUNT(*) FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id) as image_count,
        (SELECT img.id FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id ORDER BY img.sort_order ASC, img.created_at ASC LIMIT 1) as primary_image_id
       FROM components c
       LEFT JOIN categories cat ON cat.id = c.category_id AND cat.user_id = c.user_id
       WHERE c.id = ? AND c.user_id = ? AND c.deleted_at IS NULL`,
      id,
      userId,
    );
    if (!row) return null;

    const dsRows = this.db.all<{
      id: string;
      component_id: string;
      title: string;
      doc_type: Datasheet['docType'];
      version: string;
      is_primary: number;
      source_url: string | null;
      source_domain: string | null;
      source_tier: Datasheet['sourceTier'];
      sha256: string;
      file_name: string;
      file_size: number;
      page_count: number | null;
      collected_by: string;
      created_at: string;
      updated_at: string;
      deleted_at: string | null;
      note_count: number;
    }>(
      `SELECT d.*,
        (SELECT COUNT(*) FROM datasheet_notes n WHERE n.user_id = d.user_id AND n.datasheet_id = d.id) as note_count
       FROM datasheets d
       WHERE d.user_id = ? AND d.component_id = ? AND d.deleted_at IS NULL
       ORDER BY d.is_primary DESC, d.created_at ASC`,
      userId,
      id,
    );

    const datasheets: Datasheet[] = dsRows.map((d) => ({
      id: d.id,
      componentId: d.component_id,
      title: d.title,
      docType: d.doc_type,
      version: d.version,
      isPrimary: Boolean(d.is_primary),
      sourceUrl: d.source_url,
      sourceDomain: d.source_domain,
      sourceTier: d.source_tier,
      sha256: d.sha256,
      fileName: d.file_name,
      fileSize: d.file_size,
      pageCount: d.page_count,
      collectedBy: d.collected_by,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      deletedAt: d.deleted_at,
      noteCount: d.note_count,
    }));

    const images = this.images.listByComponent(userId, id);

    const txRows = this.db.all<{
      id: string;
      component_id: string;
      change_type: 'in' | 'out' | 'set';
      delta: number | null;
      before_quantity: number | null;
      after_quantity: number | null;
      before_stock_note: string;
      after_stock_note: string;
      reason: string;
      actor_type: StockTransaction['actorType'];
      actor_name: string;
      created_at: string;
    }>(
      'SELECT * FROM stock_transactions WHERE user_id = ? AND component_id = ? ORDER BY created_at DESC LIMIT 30',
      userId,
      id,
    );

    const recentTransactions: StockTransaction[] = txRows.map((t) => ({
      id: t.id,
      componentId: t.component_id,
      changeType: t.change_type,
      delta: t.delta,
      beforeQuantity: t.before_quantity,
      afterQuantity: t.after_quantity,
      beforeStockNote: t.before_stock_note,
      afterStockNote: t.after_stock_note,
      reason: t.reason,
      actorType: t.actor_type,
      actorName: t.actor_name,
      createdAt: t.created_at,
    }));

    return {
      ...mapComponent(row),
      datasheets,
      images,
      recentTransactions,
    };
  }

  public create(input: ComponentCreateInput, actor: AuthActor, options: { skipAudit?: boolean } = {}): ComponentItem {
    const userId = actor.userId;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const recordedAt = input.recordedAt?.trim() || now.slice(0, 10);

    let needsDatasheet = input.needsDatasheet;
    if (input.categoryId) {
      const cat = this.categories.getById(userId, input.categoryId);
      if (!cat) {
        throw new HttpError(400, `指定的分类不存在: ${input.categoryId}`);
      }
      if (needsDatasheet === undefined) {
        needsDatasheet = cat.defaultNeedsDatasheet;
      }
    }

    return this.db.transaction(() => {
      this.db.run(
        `INSERT INTO components (
          id, user_id, name, part_number, manufacturer, marking, category_id, package_type,
          description, specs_json, tags_json, quantity, quantity_unit, stock_note,
          min_stock, location, remark, needs_datasheet, needs_verification,
          recorded_at, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        id,
        userId,
        input.name.trim(),
        input.partNumber.trim(),
        (input.manufacturer ?? '').trim(),
        (input.marking ?? '').trim(),
        input.categoryId ?? null,
        (input.packageType ?? '').trim(),
        (input.description ?? '').trim(),
        JSON.stringify(cleanSpecs(input.specs ?? {})),
        JSON.stringify(cleanTags(input.tags ?? [])),
        input.quantity !== undefined ? input.quantity : 0,
        (input.quantityUnit ?? '个').trim() || '个',
        (input.stockNote ?? '').trim(),
        input.minStock !== undefined ? input.minStock : null,
        (input.location ?? '').trim(),
        (input.remark ?? '').trim(),
        (needsDatasheet ?? true) ? 1 : 0,
        input.needsVerification ? 1 : 0,
        recordedAt,
        now,
        now,
      );

      const raw = this.db.get<RawComponentRow>('SELECT * FROM components WHERE id = ? AND user_id = ?', id, userId)!;
      if (!options.skipAudit) {
        this.audit.record({
          actor,
          action: 'component.create',
          entityType: 'component',
          entityId: id,
          entityLabel: `${raw.name} / ${raw.part_number}`,
          summary: `新增元件「${raw.name} - ${raw.part_number}」`,
          afterSnapshot: raw,
          reversible: true,
        });
      }
      return this.getById(userId, id)!;
    });
  }

  public getById(userId: string, id: string): ComponentItem | null {
    const row = this.db.get<RawComponentRow>(
      `SELECT c.*,
        cat.name as category_name,
        (SELECT COUNT(*) FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id AND d.deleted_at IS NULL) as datasheet_count,
        (SELECT COUNT(*) FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id) as image_count,
        (SELECT img.id FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id ORDER BY img.sort_order ASC, img.created_at ASC LIMIT 1) as primary_image_id
       FROM components c
       LEFT JOIN categories cat ON cat.id = c.category_id AND cat.user_id = c.user_id
       WHERE c.id = ? AND c.user_id = ? AND c.deleted_at IS NULL`,
      id,
      userId,
    );
    return row ? mapComponent(row) : null;
  }

  public update(
    id: string,
    input: Partial<Omit<ComponentCreateInput, 'quantity' | 'quantityUnit' | 'stockNote'>>,
    actor: AuthActor,
  ): ComponentItem {
    const userId = actor.userId;
    const before = this.db.get<RawComponentRow>(
      'SELECT * FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      id,
      userId,
    );
    if (!before) throw new HttpError(404, '元件不存在或已在回收站中');

    if (input.categoryId !== undefined && input.categoryId !== null && input.categoryId !== '') {
      const cat = this.categories.getById(userId, input.categoryId);
      if (!cat) {
        throw new HttpError(400, `指定的分类不存在: ${input.categoryId}`);
      }
    }

    const now = new Date().toISOString();
    const nextValues: Record<string, string | number | null> = {
      name: input.name !== undefined ? input.name.trim() : before.name,
      part_number: input.partNumber !== undefined ? input.partNumber.trim() : before.part_number,
      manufacturer: input.manufacturer !== undefined ? input.manufacturer.trim() : before.manufacturer,
      marking: input.marking !== undefined ? input.marking.trim() : before.marking,
      category_id: input.categoryId !== undefined ? (input.categoryId || null) : before.category_id,
      package_type: input.packageType !== undefined ? input.packageType.trim() : before.package_type,
      description: input.description !== undefined ? input.description.trim() : before.description,
      specs_json: input.specs !== undefined ? JSON.stringify(cleanSpecs(input.specs)) : before.specs_json,
      tags_json: input.tags !== undefined ? JSON.stringify(cleanTags(input.tags)) : before.tags_json,
      min_stock: input.minStock !== undefined ? input.minStock : before.min_stock,
      location: input.location !== undefined ? input.location.trim() : before.location,
      remark: input.remark !== undefined ? input.remark.trim() : before.remark,
      needs_datasheet: input.needsDatasheet !== undefined ? (input.needsDatasheet ? 1 : 0) : before.needs_datasheet,
      needs_verification: input.needsVerification !== undefined ? (input.needsVerification ? 1 : 0) : before.needs_verification,
      recorded_at: input.recordedAt !== undefined ? input.recordedAt.trim() || before.recorded_at : before.recorded_at,
    };

    // Compute diff-only snapshots (excluding stock & deleted_at) so audit rollback never clobbers concurrent stock adjustments
    const beforeDiff: Record<string, unknown> = {};
    const afterDiff: Record<string, unknown> = {};
    const beforeRecord = before as unknown as Record<string, unknown>;
    for (const [col, nextVal] of Object.entries(nextValues)) {
      if (beforeRecord[col] !== nextVal) {
        beforeDiff[col] = beforeRecord[col];
        afterDiff[col] = nextVal;
      }
    }

    if (Object.keys(afterDiff).length === 0) {
      return this.getById(userId, id)!;
    }

    return this.db.transaction(() => {
      this.db.run(
        `UPDATE components SET
          name = ?, part_number = ?, manufacturer = ?, marking = ?, category_id = ?,
          package_type = ?, description = ?, specs_json = ?, tags_json = ?,
          min_stock = ?, location = ?, remark = ?, needs_datasheet = ?, needs_verification = ?,
          recorded_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        nextValues.name,
        nextValues.part_number,
        nextValues.manufacturer,
        nextValues.marking,
        nextValues.category_id,
        nextValues.package_type,
        nextValues.description,
        nextValues.specs_json,
        nextValues.tags_json,
        nextValues.min_stock,
        nextValues.location,
        nextValues.remark,
        nextValues.needs_datasheet,
        nextValues.needs_verification,
        nextValues.recorded_at,
        now,
        id,
        userId,
      );

      const after = this.db.get<RawComponentRow>('SELECT * FROM components WHERE id = ? AND user_id = ?', id, userId)!;
      this.audit.record({
        actor,
        action: 'component.update',
        entityType: 'component',
        entityId: id,
        entityLabel: `${after.name} / ${after.part_number}`,
        summary: `更新元件「${after.name} - ${after.part_number}」`,
        beforeSnapshot: beforeDiff,
        afterSnapshot: afterDiff,
        reversible: true,
      });

      return this.getById(userId, id)!;
    });
  }

  public adjustStock(
    id: string,
    input: {
      changeType: 'in' | 'out' | 'set';
      amount?: number | null;
      quantityUnit?: string;
      stockNote?: string;
      reason?: string;
    },
    actor: AuthActor,
  ): ComponentItem {
    const userId = actor.userId;
    const before = this.db.get<RawComponentRow>(
      'SELECT * FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      id,
      userId,
    );
    if (!before) throw new Error('元件不存在或已在回收站中');

    let afterQty: number | null = before.quantity;
    let delta: number | null = null;

    if (input.changeType === 'in') {
      const amt = input.amount ?? 0;
      if (amt <= 0) throw new Error('入库数量必须大于 0');
      afterQty = (before.quantity ?? 0) + amt;
      delta = amt;
    } else if (input.changeType === 'out') {
      const amt = input.amount ?? 0;
      if (amt <= 0) throw new Error('出库数量必须大于 0');
      const cur = before.quantity ?? 0;
      if (cur < amt) throw new Error(`当前库存仅剩 ${cur}，不足以出库 ${amt}`);
      afterQty = cur - amt;
      delta = -amt;
    } else {
      afterQty = input.amount !== undefined ? input.amount : before.quantity;
      if (afterQty !== null && afterQty < 0) throw new Error('库存数量不能为负数');
      delta = afterQty !== null && before.quantity !== null ? afterQty - before.quantity : null;
    }

    const nextUnit = input.quantityUnit !== undefined ? input.quantityUnit.trim() || '个' : before.quantity_unit;
    const nextNote = input.stockNote !== undefined ? input.stockNote.trim() : before.stock_note;
    const reason = (input.reason ?? '').trim();
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      this.db.run(
        'UPDATE components SET quantity = ?, quantity_unit = ?, stock_note = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        afterQty,
        nextUnit,
        nextNote,
        now,
        id,
        userId,
      );

      this.db.run(
        `INSERT INTO stock_transactions
         (id, user_id, component_id, change_type, delta, before_quantity, after_quantity, before_stock_note, after_stock_note, reason, actor_type, actor_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        userId,
        id,
        input.changeType,
        delta,
        before.quantity,
        afterQty,
        before.stock_note,
        nextNote,
        reason,
        actor.type,
        actor.name,
        now,
      );

      const actionLabel = input.changeType === 'in' ? `入库 +${input.amount}` : input.changeType === 'out' ? `出库 -${input.amount}` : `盘点调整为 ${afterQty ?? (nextNote || '无数值')}`;
      this.audit.record({
        actor,
        action: 'component.stock_adjust',
        entityType: 'component',
        entityId: id,
        entityLabel: `${before.name} / ${before.part_number}`,
        summary: `「${before.part_number}」库存${actionLabel}${reason ? `（${reason}）` : ''}`,
        beforeSnapshot: {
          quantity: before.quantity,
          quantity_unit: before.quantity_unit,
          stock_note: before.stock_note,
        },
        afterSnapshot: {
          quantity: afterQty,
          quantity_unit: nextUnit,
          stock_note: nextNote,
        },
        reversible: true,
      });

      return this.getById(userId, id)!;
    });
  }

  public softDelete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const before = this.db.get<RawComponentRow>(
      'SELECT * FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      id,
      userId,
    );
    if (!before) throw new Error('元件不存在或已在回收站中');
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run('UPDATE components SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?', now, now, id, userId);
      this.audit.record({
        actor,
        action: 'component.delete',
        entityType: 'component',
        entityId: id,
        entityLabel: `${before.name} / ${before.part_number}`,
        summary: `移入回收站：元件「${before.name} - ${before.part_number}」`,
        beforeSnapshot: before,
        afterSnapshot: { ...before, deleted_at: now },
        reversible: true,
      });
    });
  }

  public restore(id: string, actor: AuthActor): ComponentItem {
    const userId = actor.userId;
    const before = this.db.get<RawComponentRow>(
      'SELECT * FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL',
      id,
      userId,
    );
    if (!before) throw new Error('回收站中未找到该元件');
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      this.db.run('UPDATE components SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?', now, id, userId);
      this.audit.record({
        actor,
        action: 'component.restore',
        entityType: 'component',
        entityId: id,
        entityLabel: `${before.name} / ${before.part_number}`,
        summary: `从回收站恢复元件「${before.name} - ${before.part_number}」`,
        beforeSnapshot: before,
        afterSnapshot: { ...before, deleted_at: null },
        reversible: true,
      });
      return this.getById(userId, id)!;
    });
  }

  public permanentDelete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const { dsHashes, imgBlobs } = this.db.transaction(() => {
      const before = this.db.get<RawComponentRow>(
        'SELECT * FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL',
        id,
        userId,
      );
      if (!before) throw new Error('只能彻底清理回收站中的元件');

      const dsRows = this.db.all<{ sha256: string }>(
        'SELECT sha256 FROM datasheets WHERE user_id = ? AND component_id = ?',
        userId,
        id,
      );
      const activeImgRows = this.db.all<{ sha256: string; mime_type: string }>(
        'SELECT sha256, mime_type FROM component_images WHERE user_id = ? AND component_id = ?',
        userId,
        id,
      );
      const deletedImgRows = this.audit.invalidateReversibleForComponent(userId, id);

      this.db.run('DELETE FROM components WHERE id = ? AND user_id = ?', id, userId);
      this.audit.record({
        actor,
        action: 'component.purge',
        entityType: 'component',
        entityId: id,
        entityLabel: `${before.name} / ${before.part_number}`,
        summary: `彻底清理元件「${before.name} - ${before.part_number}」`,
        beforeSnapshot: before,
        reversible: false,
      });

      const dsHashes = Array.from(new Set(dsRows.map((d) => d.sha256)));
      const imgMap = new Map<string, string>();
      for (const img of [...activeImgRows, ...deletedImgRows]) {
        if (img.sha256 && !imgMap.has(img.sha256)) {
          imgMap.set(img.sha256, img.mime_type);
        }
      }
      return {
        dsHashes,
        imgBlobs: Array.from(imgMap.entries()).map(([sha256, mime_type]) => ({ sha256, mime_type })),
      };
    });

    for (const sha256 of dsHashes) {
      this.storage.cleanupOrphanDatasheet(this.db, sha256);
    }
    for (const img of imgBlobs) {
      this.storage.cleanupOrphanImage(this.db, img.sha256, img.mime_type);
    }
  }

  public listDeleted(userId: string): ComponentItem[] {
    const rows = this.db.all<RawComponentRow>(
      `SELECT c.*,
        cat.name as category_name,
        (SELECT COUNT(*) FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id) as datasheet_count,
        (SELECT COUNT(*) FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id) as image_count,
        (SELECT img.id FROM component_images img WHERE img.user_id = c.user_id AND img.component_id = c.id ORDER BY img.sort_order ASC LIMIT 1) as primary_image_id
      FROM components c
      LEFT JOIN categories cat ON cat.id = c.category_id AND cat.user_id = c.user_id
      WHERE c.user_id = ? AND c.deleted_at IS NOT NULL
      ORDER BY c.deleted_at DESC`,
      userId,
    );
    return rows.map(mapComponent);
  }

  public getFacets(userId: string): { packages: string[]; locations: string[]; tags: string[]; specKeys: string[] } {
    const pkgRows = this.db.all<{ v: string }>(
      "SELECT DISTINCT package_type as v FROM components WHERE user_id = ? AND deleted_at IS NULL AND package_type != '' ORDER BY package_type ASC",
      userId,
    );
    const locRows = this.db.all<{ v: string }>(
      "SELECT DISTINCT location as v FROM components WHERE user_id = ? AND deleted_at IS NULL AND location != '' ORDER BY location ASC",
      userId,
    );
    const metaRows = this.db.all<{ tags_json: string; specs_json: string }>(
      'SELECT tags_json, specs_json FROM components WHERE user_id = ? AND deleted_at IS NULL',
      userId,
    );
    const tagSet = new Set<string>();
    const specKeySet = new Set<string>();
    for (const r of metaRows) {
      try {
        for (const t of JSON.parse(r.tags_json || '[]') as string[]) {
          if (t) tagSet.add(t);
        }
        for (const k of Object.keys(JSON.parse(r.specs_json || '{}') as Record<string, string>)) {
          if (k) specKeySet.add(k);
        }
      } catch {
        // Ignore malformed JSON
      }
    }
    return {
      packages: pkgRows.map((r) => r.v),
      locations: locRows.map((r) => r.v),
      tags: Array.from(tagSet).sort(),
      specKeys: Array.from(specKeySet).sort(),
    };
  }

  public getSummary(userId: string): InventorySummary {
    const totalComponents =
      this.db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM components WHERE user_id = ? AND deleted_at IS NULL', userId)?.cnt ?? 0;
    const lowStockCount =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM components WHERE user_id = ? AND deleted_at IS NULL AND quantity IS NOT NULL AND min_stock IS NOT NULL AND quantity <= min_stock',
        userId,
      )?.cnt ?? 0;
    const missingDatasheetCount =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM components c WHERE c.user_id = ? AND c.deleted_at IS NULL AND c.needs_datasheet = 1 AND NOT EXISTS (SELECT 1 FROM datasheets d WHERE d.user_id = c.user_id AND d.component_id = c.id AND d.deleted_at IS NULL)',
        userId,
      )?.cnt ?? 0;
    const needsVerificationCount =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM components WHERE user_id = ? AND deleted_at IS NULL AND needs_verification = 1',
        userId,
      )?.cnt ?? 0;
    const totalDatasheets =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM datasheets d JOIN components c ON c.id = d.component_id AND c.user_id = d.user_id WHERE d.user_id = ? AND d.deleted_at IS NULL AND c.deleted_at IS NULL',
        userId,
      )?.cnt ?? 0;
    const totalImages =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM component_images i JOIN components c ON c.id = i.component_id AND c.user_id = i.user_id WHERE i.user_id = ? AND c.deleted_at IS NULL',
        userId,
      )?.cnt ?? 0;
    const deletedComponents =
      this.db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM components WHERE user_id = ? AND deleted_at IS NOT NULL', userId)?.cnt ?? 0;
    const deletedDatasheets =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM datasheets d JOIN components c ON c.id = d.component_id AND c.user_id = d.user_id WHERE d.user_id = ? AND d.deleted_at IS NOT NULL AND c.deleted_at IS NULL',
        userId,
      )?.cnt ?? 0;

    return {
      totalComponents,
      lowStockCount,
      missingDatasheetCount,
      needsVerificationCount,
      totalDatasheets,
      totalImages,
      trashCount: deletedComponents + deletedDatasheets,
    };
  }
}

function cleanSpecs(specs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(specs)) {
    const key = k.trim();
    const val = String(v ?? '').trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function cleanTags(tags: string[]): string[] {
  return Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean)));
}

function mapComponent(row: RawComponentRow): ComponentItem {
  const isLowStock = row.quantity !== null && row.min_stock !== null && row.quantity <= row.min_stock;
  return {
    id: row.id,
    name: row.name,
    partNumber: row.part_number,
    manufacturer: row.manufacturer,
    marking: row.marking,
    categoryId: row.category_id,
    categoryName: row.category_name ?? null,
    packageType: row.package_type,
    description: row.description,
    specs: JSON.parse(row.specs_json || '{}') as Record<string, string>,
    tags: JSON.parse(row.tags_json || '[]') as string[],
    quantity: row.quantity,
    quantityUnit: row.quantity_unit,
    stockNote: row.stock_note,
    minStock: row.min_stock,
    location: row.location,
    remark: row.remark,
    needsDatasheet: Boolean(row.needs_datasheet),
    needsVerification: Boolean(row.needs_verification),
    recordedAt: row.recorded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    isLowStock,
    datasheetCount: row.datasheet_count ?? 0,
    imageCount: row.image_count ?? 0,
    primaryImageId: row.primary_image_id ?? null,
  };
}
