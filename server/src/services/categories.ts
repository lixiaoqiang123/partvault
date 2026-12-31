import crypto from 'node:crypto';
import type { Category } from '@partvault/shared';
import type { AppDatabase } from '../db/connection.js';
import type { AuditService } from './audit.js';
import type { AuthActor } from './auth.js';

interface RawCategoryRow {
  id: string;
  name: string;
  parent_id: string | null;
  default_needs_datasheet: number;
  spec_template_json: string;
  sort_order: number;
  component_count?: number;
}

export class CategoryService {
  constructor(
    private readonly db: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  public list(userId: string): Category[] {
    const rows = this.db.all<RawCategoryRow>(
      `SELECT c.*,
        (SELECT COUNT(*) FROM components comp WHERE comp.user_id = c.user_id AND comp.category_id = c.id AND comp.deleted_at IS NULL) as component_count
      FROM categories c
      WHERE c.user_id = ?
      ORDER BY c.sort_order ASC, c.name ASC`,
      userId,
    );
    return rows.map(mapCategory);
  }

  public getById(userId: string, id: string): Category | null {
    const row = this.db.get<RawCategoryRow>('SELECT * FROM categories WHERE id = ? AND user_id = ?', id, userId);
    return row ? mapCategory(row) : null;
  }

  public getDescendantIds(userId: string, categoryId: string): string[] {
    const all = this.db.all<{ id: string; parent_id: string | null }>(
      'SELECT id, parent_id FROM categories WHERE user_id = ?',
      userId,
    );
    const childrenMap = new Map<string | null, string[]>();
    for (const row of all) {
      const list = childrenMap.get(row.parent_id) ?? [];
      list.push(row.id);
      childrenMap.set(row.parent_id, list);
    }
    const result: string[] = [];
    const stack = [categoryId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      result.push(cur);
      for (const child of childrenMap.get(cur) ?? []) {
        stack.push(child);
      }
    }
    return result;
  }

  public create(
    input: {
      name: string;
      parentId?: string | null;
      defaultNeedsDatasheet?: boolean;
      specTemplate?: string[];
      sortOrder?: number;
    },
    actor: AuthActor,
  ): Category {
    const userId = actor.userId;
    const id = `cat-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    if (input.parentId) {
      const parent = this.getById(userId, input.parentId);
      if (!parent) throw new Error('父分类不存在');
    }
    this.db.run(
      `INSERT INTO categories (id, user_id, seed_key, name, parent_id, default_needs_datasheet, spec_template_json, sort_order, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      input.name.trim(),
      input.parentId ?? null,
      (input.defaultNeedsDatasheet ?? true) ? 1 : 0,
      JSON.stringify(input.specTemplate ?? []),
      input.sortOrder ?? 100,
      now,
      now,
    );
    const created = this.getById(userId, id)!;
    this.audit.record({
      actor,
      action: 'category.create',
      entityType: 'category',
      entityId: id,
      entityLabel: created.name,
      summary: `新建分类「${created.name}」`,
      afterSnapshot: created,
      reversible: false,
    });
    return created;
  }

  public update(
    id: string,
    input: {
      name?: string;
      parentId?: string | null;
      defaultNeedsDatasheet?: boolean;
      specTemplate?: string[];
      sortOrder?: number;
    },
    actor: AuthActor,
  ): Category {
    const userId = actor.userId;
    const existing = this.getById(userId, id);
    if (!existing) throw new Error('分类不存在');
    if (input.parentId !== undefined && input.parentId !== null) {
      if (input.parentId === id) throw new Error('不能将分类设为自己的父分类');
      const descendants = this.getDescendantIds(userId, id);
      if (descendants.includes(input.parentId)) {
        throw new Error('不能将子分类设为父分类');
      }
      if (!this.getById(userId, input.parentId)) throw new Error('父分类不存在');
    }
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE categories SET
        name = ?, parent_id = ?, default_needs_datasheet = ?, spec_template_json = ?, sort_order = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      input.name !== undefined ? input.name.trim() : existing.name,
      input.parentId !== undefined ? input.parentId : existing.parentId,
      (input.defaultNeedsDatasheet !== undefined ? input.defaultNeedsDatasheet : existing.defaultNeedsDatasheet) ? 1 : 0,
      JSON.stringify(input.specTemplate !== undefined ? input.specTemplate : existing.specTemplate),
      input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder,
      now,
      id,
      userId,
    );
    const updated = this.getById(userId, id)!;
    this.audit.record({
      actor,
      action: 'category.update',
      entityType: 'category',
      entityId: id,
      entityLabel: updated.name,
      summary: `更新分类「${updated.name}」`,
      beforeSnapshot: existing,
      afterSnapshot: updated,
      reversible: false,
    });
    return updated;
  }

  public delete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const existing = this.getById(userId, id);
    if (!existing) throw new Error('分类不存在');
    this.db.run('DELETE FROM categories WHERE id = ? AND user_id = ?', id, userId);
    this.audit.record({
      actor,
      action: 'category.delete',
      entityType: 'category',
      entityId: id,
      entityLabel: existing.name,
      summary: `删除分类「${existing.name}」（关联元件已自动置为未分类）`,
      beforeSnapshot: existing,
      reversible: false,
    });
  }
}

function mapCategory(row: RawCategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    defaultNeedsDatasheet: Boolean(row.default_needs_datasheet),
    specTemplate: JSON.parse(row.spec_template_json || '[]') as string[],
    sortOrder: row.sort_order,
    componentCount: row.component_count,
  };
}
