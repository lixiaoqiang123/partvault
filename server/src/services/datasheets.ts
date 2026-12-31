import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Datasheet, DatasheetNote, DocType, NoteColor, OfficialDomain, SourceTier } from '@partvault/shared';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/connection.js';
import { ensureSinglePrimaryDatasheet, type AuditService } from './audit.js';
import type { AuthActor } from './auth.js';
import { safeFetchBuffer } from './net.js';
import type { FileStorage } from './storage.js';

interface RawDatasheetRow {
  id: string;
  component_id: string;
  title: string;
  doc_type: DocType;
  version: string;
  is_primary: number;
  source_url: string | null;
  source_domain: string | null;
  source_tier: SourceTier;
  sha256: string;
  file_name: string;
  file_size: number;
  page_count: number | null;
  collected_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  note_count?: number;
  component_name?: string;
  component_part_number?: string;
}

interface RawNoteRow {
  id: string;
  datasheet_id: string;
  page_number: number | null;
  title: string;
  content: string;
  color: NoteColor;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface RawDomainRow {
  id: string;
  domain: string;
  label: string;
  tier: 'official' | 'distributor';
  created_at: string;
}

export class DatasheetService {
  constructor(
    private readonly db: AppDatabase,
    private readonly storage: FileStorage,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly allowUnsafeFetchForTests = false,
  ) {}

  public listOfficialDomains(userId: string): OfficialDomain[] {
    const rows = this.db.all<RawDomainRow>(
      'SELECT * FROM official_domains WHERE user_id = ? ORDER BY tier ASC, domain ASC',
      userId,
    );
    return rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      label: r.label,
      tier: r.tier,
      createdAt: r.created_at,
    }));
  }

  public addOfficialDomain(input: { domain: string; label: string; tier: 'official' | 'distributor' }, actor: AuthActor): OfficialDomain {
    const normalized = normalizeDomain(input.domain);
    if (!normalized || !normalized.includes('.')) {
      throw new Error('请输入有效的域名，例如 ti.com 或 wch.cn');
    }
    const id = `dom-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = new Date().toISOString();
    try {
      this.db.run(
        'INSERT INTO official_domains (id, user_id, domain, label, tier, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        actor.userId,
        normalized,
        input.label.trim(),
        input.tier,
        now,
      );
    } catch {
      throw new Error(`域名 ${normalized} 已存在于列表中`);
    }
    const created: OfficialDomain = { id, domain: normalized, label: input.label.trim(), tier: input.tier, createdAt: now };
    this.audit.record({
      actor,
      action: 'settings.domain_add',
      entityType: 'settings',
      entityId: id,
      entityLabel: normalized,
      summary: `添加${input.tier === 'official' ? '原厂官方' : '可信分销商'}域名：${normalized}（${input.label}）`,
      afterSnapshot: created,
      reversible: false,
    });
    return created;
  }

  public deleteOfficialDomain(id: string, actor: AuthActor): void {
    const row = this.db.get<RawDomainRow>(
      'SELECT * FROM official_domains WHERE id = ? AND user_id = ?',
      id,
      actor.userId,
    );
    if (!row) throw new Error('域名记录不存在');
    this.db.run('DELETE FROM official_domains WHERE id = ? AND user_id = ?', id, actor.userId);
    this.audit.record({
      actor,
      action: 'settings.domain_delete',
      entityType: 'settings',
      entityId: id,
      entityLabel: row.domain,
      summary: `移除来源域名：${row.domain}`,
      beforeSnapshot: row,
      reversible: false,
    });
  }

  public classifySourceUrl(userId: string, sourceUrl: string | null): { domain: string | null; tier: SourceTier } {
    if (!sourceUrl) return { domain: null, tier: 'manual_upload' };
    let hostname: string;
    try {
      hostname = new URL(sourceUrl).hostname.toLowerCase();
    } catch {
      return { domain: null, tier: 'unverified' };
    }
    const domains = this.db.all<{ domain: string; tier: 'official' | 'distributor' }>(
      'SELECT domain, tier FROM official_domains WHERE user_id = ?',
      userId,
    );
    // Exact or subdomain match, preferring official over distributor if overlapping
    let matchedDistributor = false;
    for (const d of domains) {
      const target = d.domain.toLowerCase();
      if (hostname === target || hostname.endsWith(`.${target}`)) {
        if (d.tier === 'official') {
          return { domain: hostname, tier: 'official' };
        }
        matchedDistributor = true;
      }
    }
    return { domain: hostname, tier: matchedDistributor ? 'distributor' : 'unverified' };
  }

  public listByComponent(userId: string, componentId: string): Datasheet[] {
    const rows = this.db.all<RawDatasheetRow>(
      `SELECT d.*,
        (SELECT COUNT(*) FROM datasheet_notes n WHERE n.user_id = d.user_id AND n.datasheet_id = d.id) as note_count
       FROM datasheets d
       WHERE d.user_id = ? AND d.component_id = ? AND d.deleted_at IS NULL
       ORDER BY d.is_primary DESC, d.created_at ASC`,
      userId,
      componentId,
    );
    return rows.map(mapDatasheet);
  }

  public getById(userId: string, id: string): Datasheet | null {
    const row = this.db.get<RawDatasheetRow>(
      `SELECT d.*,
        (SELECT COUNT(*) FROM datasheet_notes n WHERE n.user_id = d.user_id AND n.datasheet_id = d.id) as note_count
       FROM datasheets d
       WHERE d.id = ? AND d.user_id = ? AND d.deleted_at IS NULL`,
      id,
      userId,
    );
    return row ? mapDatasheet(row) : null;
  }

  public resolveFile(userId: string, id: string): { datasheet: Datasheet; filePath: string } | null {
    const ds = this.getById(userId, id);
    if (!ds) return null;
    const filePath = this.storage.datasheetPath(ds.sha256);
    if (!fs.existsSync(filePath)) return null;
    return { datasheet: ds, filePath };
  }

  public attachBuffer(
    params: {
      componentId: string;
      buffer: Buffer;
      fileName: string;
      title?: string;
      docType?: DocType;
      version?: string;
      isPrimary?: boolean;
      sourceUrl?: string | null;
    },
    actor: AuthActor,
  ): Datasheet {
    const userId = actor.userId;
    const comp = this.db.get<{ id: string; name: string; part_number: string }>(
      'SELECT id, name, part_number FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      params.componentId,
      userId,
    );
    if (!comp) throw new Error('元件不存在或已在回收站中');

    validatePdfBuffer(params.buffer, this.config.maxDatasheetBytes);
    const pageCount = estimatePdfPageCount(params.buffer);
    const saved = this.storage.saveDatasheet(params.buffer);

    // Check duplicate sha256 on same component
    const dup = this.db.get<RawDatasheetRow>(
      'SELECT * FROM datasheets WHERE user_id = ? AND component_id = ? AND sha256 = ? AND deleted_at IS NULL',
      userId,
      params.componentId,
      saved.sha256,
    );
    if (dup) {
      return mapDatasheet(dup);
    }

    const existingCount =
      this.db.get<{ cnt: number }>(
        'SELECT COUNT(*) as cnt FROM datasheets WHERE user_id = ? AND component_id = ? AND deleted_at IS NULL',
        userId,
        params.componentId,
      )?.cnt ?? 0;

    const docType: DocType = params.docType ?? 'datasheet';
    const isPrimary = params.isPrimary !== undefined ? params.isPrimary : existingCount === 0;
    const { domain, tier } = this.classifySourceUrl(userId, params.sourceUrl ?? null);

    const safeFileName = sanitizePdfFileName(params.fileName || `${comp.part_number}.pdf`);
    const title = (params.title ?? '').trim() || safeFileName.replace(/\.pdf$/i, '');
    const version = (params.version ?? '').trim();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      if (isPrimary) {
        this.db.run(
          'UPDATE datasheets SET is_primary = 0 WHERE user_id = ? AND component_id = ? AND deleted_at IS NULL',
          userId,
          params.componentId,
        );
      }
      this.db.run(
        `INSERT INTO datasheets (
          id, user_id, component_id, title, doc_type, version, is_primary,
          source_url, source_domain, source_tier, sha256, file_name,
          file_size, page_count, collected_by, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        id,
        userId,
        params.componentId,
        title,
        docType,
        version,
        isPrimary ? 1 : 0,
        params.sourceUrl ?? null,
        domain,
        tier,
        saved.sha256,
        safeFileName,
        saved.fileSize,
        pageCount,
        actor.name,
        now,
        now,
      );

      const raw = this.db.get<RawDatasheetRow>('SELECT * FROM datasheets WHERE id = ? AND user_id = ?', id, userId)!;
      this.audit.record({
        actor,
        action: 'datasheet.create',
        entityType: 'datasheet',
        entityId: id,
        entityLabel: `${comp.part_number} - ${title}`,
        summary: `为「${comp.part_number}」入库数据手册「${title}」（${tier}）`,
        afterSnapshot: raw,
        reversible: true,
      });

      return this.getById(userId, id)!;
    });
  }

  public async fetchFromUrl(
    params: {
      componentId: string;
      url: string;
      title?: string;
      docType?: DocType;
      version?: string;
      isPrimary?: boolean;
    },
    actor: AuthActor,
  ): Promise<Datasheet> {
    const comp = this.db.get<{ id: string }>(
      'SELECT id FROM components WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      params.componentId,
      actor.userId,
    );
    if (!comp) throw new Error('元件不存在或已在回收站中');

    const fetched = await safeFetchBuffer(params.url, {
      maxBytes: this.config.maxDatasheetBytes,
      allowUnsafeLocalForTests: this.allowUnsafeFetchForTests,
    });

    // Derive filename from Content-Disposition or final URL path
    let fileName = extractFileNameFromDisposition(fetched.contentDisposition);
    if (!fileName) {
      const pathname = new URL(fetched.finalUrl).pathname;
      fileName = decodeURIComponent(pathname.split('/').pop() || 'datasheet.pdf');
    }

    return this.attachBuffer(
      {
        componentId: params.componentId,
        buffer: fetched.buffer,
        fileName,
        title: params.title,
        docType: params.docType,
        version: params.version,
        isPrimary: params.isPrimary,
        sourceUrl: fetched.finalUrl,
      },
      actor,
    );
  }

  public update(
    id: string,
    input: {
      title?: string;
      docType?: DocType;
      version?: string;
      isPrimary?: boolean;
      sourceUrl?: string | null;
    },
    actor: AuthActor,
  ): Datasheet {
    const userId = actor.userId;
    const before = this.db.get<RawDatasheetRow>(
      'SELECT * FROM datasheets WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      id,
      userId,
    );
    if (!before) throw new Error('数据手册不存在或已在回收站中');

    const now = new Date().toISOString();
    const nextUrl = input.sourceUrl !== undefined ? input.sourceUrl : before.source_url;
    const classified =
      input.sourceUrl !== undefined
        ? this.classifySourceUrl(userId, nextUrl)
        : { domain: before.source_domain, tier: before.source_tier };

    return this.db.transaction(() => {
      if (input.isPrimary === true) {
        this.db.run(
          'UPDATE datasheets SET is_primary = 0 WHERE user_id = ? AND component_id = ? AND id != ? AND deleted_at IS NULL',
          userId,
          before.component_id,
          id,
        );
      }

      this.db.run(
        `UPDATE datasheets SET
          title = ?, doc_type = ?, version = ?, is_primary = ?,
          source_url = ?, source_domain = ?, source_tier = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        input.title !== undefined ? input.title.trim() : before.title,
        input.docType !== undefined ? input.docType : before.doc_type,
        input.version !== undefined ? input.version.trim() : before.version,
        input.isPrimary !== undefined ? (input.isPrimary ? 1 : 0) : before.is_primary,
        nextUrl,
        classified.domain,
        classified.tier,
        now,
        id,
        userId,
      );

      const after = this.db.get<RawDatasheetRow>('SELECT * FROM datasheets WHERE id = ? AND user_id = ?', id, userId)!;
      this.audit.record({
        actor,
        action: 'datasheet.update',
        entityType: 'datasheet',
        entityId: id,
        entityLabel: after.title,
        summary: `更新数据手册信息「${after.title}」`,
        beforeSnapshot: before,
        afterSnapshot: after,
        reversible: true,
      });

      return this.getById(userId, id)!;
    });
  }

  public softDelete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const before = this.db.get<RawDatasheetRow>(
      'SELECT * FROM datasheets WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      id,
      userId,
    );
    if (!before) throw new Error('数据手册不存在或已在回收站中');
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.run(
        'UPDATE datasheets SET deleted_at = ?, is_primary = 0, updated_at = ? WHERE id = ? AND user_id = ?',
        now,
        now,
        id,
        userId,
      );
      ensureSinglePrimaryDatasheet(this.db, userId, before.component_id, now);
      this.audit.record({
        actor,
        action: 'datasheet.delete',
        entityType: 'datasheet',
        entityId: id,
        entityLabel: before.title,
        summary: `移入回收站：数据手册「${before.title}」`,
        beforeSnapshot: before,
        afterSnapshot: { ...before, deleted_at: now, is_primary: 0 },
        reversible: true,
      });
    });
  }

  public restore(id: string, actor: AuthActor): Datasheet {
    const userId = actor.userId;
    const before = this.db.get<RawDatasheetRow>(
      'SELECT * FROM datasheets WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL',
      id,
      userId,
    );
    if (!before) throw new Error('回收站中未找到该数据手册');
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      const hasActivePrimary = this.db.get<{ id: string }>(
        'SELECT id FROM datasheets WHERE user_id = ? AND component_id = ? AND id != ? AND deleted_at IS NULL AND is_primary = 1 LIMIT 1',
        userId,
        before.component_id,
        id,
      );
      const restoredPrimary = hasActivePrimary ? 0 : 1;
      this.db.run(
        'UPDATE datasheets SET deleted_at = NULL, is_primary = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        restoredPrimary,
        now,
        id,
        userId,
      );
      ensureSinglePrimaryDatasheet(this.db, userId, before.component_id, now);
      this.audit.record({
        actor,
        action: 'datasheet.restore',
        entityType: 'datasheet',
        entityId: id,
        entityLabel: before.title,
        summary: `从回收站恢复数据手册「${before.title}」`,
        beforeSnapshot: before,
        afterSnapshot: { ...before, deleted_at: null, is_primary: restoredPrimary },
        reversible: true,
      });
      return this.getById(userId, id)!;
    });
  }

  public permanentDelete(id: string, actor: AuthActor): void {
    const userId = actor.userId;
    const sha256 = this.db.transaction(() => {
      const before = this.db.get<RawDatasheetRow>(
        'SELECT * FROM datasheets WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL',
        id,
        userId,
      );
      if (!before) throw new Error('只能彻底清理回收站中的数据手册');

      this.audit.invalidateReversibleForDatasheet(userId, id);
      this.db.run('DELETE FROM datasheets WHERE id = ? AND user_id = ?', id, userId);
      this.audit.record({
        actor,
        action: 'datasheet.purge',
        entityType: 'datasheet',
        entityId: id,
        entityLabel: before.title,
        summary: `彻底清理数据手册「${before.title}」`,
        beforeSnapshot: before,
        reversible: false,
      });
      return before.sha256;
    });
    this.storage.cleanupOrphanDatasheet(this.db, sha256);
  }

  public listDeleted(userId: string): Array<Datasheet & { componentName: string; componentPartNumber: string }> {
    const rows = this.db.all<RawDatasheetRow>(
      `SELECT d.*, c.name as component_name, c.part_number as component_part_number
       FROM datasheets d
       JOIN components c ON c.id = d.component_id AND c.user_id = d.user_id
       WHERE d.user_id = ? AND d.deleted_at IS NOT NULL AND c.deleted_at IS NULL
       ORDER BY d.deleted_at DESC`,
      userId,
    );
    return rows.map((r) => ({
      ...mapDatasheet(r),
      componentName: r.component_name ?? '',
      componentPartNumber: r.component_part_number ?? '',
    }));
  }

  // ---- Page Bookmarks & Reading Notes ----

  public listNotes(userId: string, datasheetId: string): DatasheetNote[] {
    const rows = this.db.all<RawNoteRow>(
      `SELECT * FROM datasheet_notes
       WHERE user_id = ? AND datasheet_id = ?
       ORDER BY CASE WHEN page_number IS NULL THEN 0 ELSE 1 END, page_number ASC, created_at ASC`,
      userId,
      datasheetId,
    );
    return rows.map(mapNote);
  }

  public createNote(
    datasheetId: string,
    input: { pageNumber?: number | null; title: string; content?: string; color?: NoteColor },
    actor: AuthActor,
  ): DatasheetNote {
    const userId = actor.userId;
    const ds = this.getById(userId, datasheetId);
    if (!ds) throw new Error('数据手册不存在或已在回收站中');

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const pageNumber = input.pageNumber ?? null;
    const title = input.title.trim();
    const content = (input.content ?? '').trim();
    const color: NoteColor = input.color ?? 'blue';

    this.db.run(
      `INSERT INTO datasheet_notes (id, user_id, datasheet_id, page_number, title, content, color, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      userId,
      datasheetId,
      pageNumber,
      title,
      content,
      color,
      actor.name,
      now,
      now,
    );

    const raw = this.db.get<RawNoteRow>('SELECT * FROM datasheet_notes WHERE id = ? AND user_id = ?', id, userId)!;
    this.audit.record({
      actor,
      action: 'datasheet_note.create',
      entityType: 'datasheet_note',
      entityId: id,
      entityLabel: `${ds.title}${pageNumber ? ` (P.${pageNumber})` : ''}`,
      summary: `添加手册${pageNumber ? `第 ${pageNumber} 页书签` : '文档笔记'}「${title}」`,
      afterSnapshot: raw,
      reversible: true,
    });
    return mapNote(raw);
  }

  public updateNote(
    noteId: string,
    input: { pageNumber?: number | null; title?: string; content?: string; color?: NoteColor },
    actor: AuthActor,
  ): DatasheetNote {
    const userId = actor.userId;
    const before = this.db.get<RawNoteRow>('SELECT * FROM datasheet_notes WHERE id = ? AND user_id = ?', noteId, userId);
    if (!before) throw new Error('书签/笔记不存在');

    const now = new Date().toISOString();
    this.db.run(
      `UPDATE datasheet_notes SET page_number = ?, title = ?, content = ?, color = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      input.pageNumber !== undefined ? input.pageNumber : before.page_number,
      input.title !== undefined ? input.title.trim() : before.title,
      input.content !== undefined ? input.content.trim() : before.content,
      input.color !== undefined ? input.color : before.color,
      now,
      noteId,
      userId,
    );
    const after = this.db.get<RawNoteRow>('SELECT * FROM datasheet_notes WHERE id = ? AND user_id = ?', noteId, userId)!;
    this.audit.record({
      actor,
      action: 'datasheet_note.update',
      entityType: 'datasheet_note',
      entityId: noteId,
      entityLabel: after.title,
      summary: `更新手册书签/笔记「${after.title}」`,
      beforeSnapshot: before,
      afterSnapshot: after,
      reversible: true,
    });
    return mapNote(after);
  }

  public deleteNote(noteId: string, actor: AuthActor): void {
    const userId = actor.userId;
    const before = this.db.get<RawNoteRow>('SELECT * FROM datasheet_notes WHERE id = ? AND user_id = ?', noteId, userId);
    if (!before) throw new Error('书签/笔记不存在');
    this.db.run('DELETE FROM datasheet_notes WHERE id = ? AND user_id = ?', noteId, userId);
    this.audit.record({
      actor,
      action: 'datasheet_note.delete',
      entityType: 'datasheet_note',
      entityId: noteId,
      entityLabel: before.title,
      summary: `删除手册书签/笔记「${before.title}」`,
      beforeSnapshot: before,
      reversible: true,
    });
  }
}

export function validatePdfBuffer(buf: Buffer, maxBytes: number): void {
  if (!buf || buf.length < 32) {
    throw new Error('文件为空或体积过小，不是合法的 PDF 数据手册');
  }
  if (buf.length > maxBytes) {
    throw new Error(`PDF 体积超出限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`);
  }
  // PDF spec allows %PDF- within first 1024 bytes
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  if (!head.includes('%PDF-')) {
    const preview = head.slice(0, 120).toLowerCase();
    if (preview.includes('<html') || preview.includes('<!doctype')) {
      throw new Error('目标链接返回的是 HTML 网页而非真实 PDF（可能遇到官网防爬/跳转页，请由智能体本地下载后直接上传）');
    }
    throw new Error('文件头不包含 %PDF- 标识，不是有效的 PDF 文档');
  }
  const tail = buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1');
  if (!tail.includes('%%EOF')) {
    throw new Error('PDF 文件缺少 %%EOF 结束标记，文件可能已截断或损坏');
  }
}

export function estimatePdfPageCount(buf: Buffer): number | null {
  try {
    const text = buf.toString('latin1');
    const counts: number[] = [];
    const regex = /\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0 && n < 50000) {
        counts.push(n);
      }
    }
    if (counts.length > 0) return Math.max(...counts);
    // Fallback: count individual /Type /Page objects (not /Pages)
    const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    if (pageMatches && pageMatches.length > 0) return pageMatches.length;
  } catch {
    // Ignore parse error
  }
  return null;
}

function normalizeDomain(input: string): string {
  let d = input.trim().toLowerCase();
  if (d.startsWith('http://') || d.startsWith('https://')) {
    try {
      d = new URL(d).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  d = d.replace(/^www\./, '').replace(/\/.*$/, '');
  return d;
}

function sanitizePdfFileName(raw: string): string {
  let clean = raw.replace(/[\\/:*?"<>|\r\n]/g, '_').trim();
  if (!clean) clean = 'datasheet.pdf';
  if (!clean.toLowerCase().endsWith('.pdf')) clean += '.pdf';
  return clean;
}

function extractFileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const plainMatch = header.match(/filename="?([^";\r\n]+)"?/i);
  return plainMatch ? plainMatch[1] : null;
}

function mapDatasheet(r: RawDatasheetRow): Datasheet {
  return {
    id: r.id,
    componentId: r.component_id,
    title: r.title,
    docType: r.doc_type,
    version: r.version,
    isPrimary: Boolean(r.is_primary),
    sourceUrl: r.source_url,
    sourceDomain: r.source_domain,
    sourceTier: r.source_tier,
    sha256: r.sha256,
    fileName: r.file_name,
    fileSize: r.file_size,
    pageCount: r.page_count,
    collectedBy: r.collected_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    noteCount: r.note_count,
  };
}

function mapNote(r: RawNoteRow): DatasheetNote {
  return {
    id: r.id,
    datasheetId: r.datasheet_id,
    pageNumber: r.page_number,
    title: r.title,
    content: r.content,
    color: r.color,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
