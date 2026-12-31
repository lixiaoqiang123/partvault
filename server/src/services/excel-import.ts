import path from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import type { ExcelImportPreview, ExcelPreviewRow, ImageKind } from '@partvault/shared';
import type { AppDatabase } from '../db/connection.js';
import type { AuditService } from './audit.js';
import type { AuthActor } from './auth.js';
import type { ComponentService } from './components.js';
import type { ImageService } from './images.js';

interface ParsedImageAsset {
  row1Based: number;
  label: string;
  buffer: Buffer;
  fileName: string;
}

interface ParsedWorkbookResult {
  sheetName: string;
  photoSheetName: string | null;
  warnings: string[];
  rows: Array<ExcelPreviewRow & { categoryId: string | null; imageAsset: ParsedImageAsset | null; imageKind: ImageKind }>;
  uniqueImagesFound: number;
}

const MAX_EXCEL_ROWS = 50_000;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024; // 256 MB total decompressed cap (Zip Bomb guard)

interface ZipReadBudget {
  remainingBytes: number;
}

function createBudget(): ZipReadBudget {
  return { remainingBytes: MAX_UNCOMPRESSED_BYTES };
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
  processEntities: false,
});

function decodeXmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (match, dec, hex, named) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : match;
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : match;
    }
    switch (named) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        return match;
    }
  });
}

export class ExcelImportService {
  constructor(
    private readonly db: AppDatabase,
    private readonly components: ComponentService,
    private readonly images: ImageService,
    private readonly audit: AuditService,
  ) {}

  public async preview(userId: string, buffer: Buffer): Promise<ExcelImportPreview> {
    const parsed = await this.parseWorkbook(userId, buffer);
    const linkedRowsCount = parsed.rows.filter((r) => r.imageFound).length;
    const duplicateCount = parsed.rows.filter((r) => r.duplicateMatchId !== null).length;

    return {
      sheetName: parsed.sheetName,
      photoSheetName: parsed.photoSheetName,
      totalRows: parsed.rows.length,
      uniqueImagesFound: parsed.uniqueImagesFound,
      linkedRowsCount,
      duplicateCount,
      warnings: parsed.warnings,
      rows: parsed.rows.map(({ categoryId: _c, imageAsset: _a, imageKind: _k, ...row }) => row),
    };
  }

  public async commit(
    buffer: Buffer,
    options: { skipDuplicates?: boolean },
    actor: AuthActor,
  ): Promise<{ imported: number; skipped: number; imagesAttached: number; warnings: string[] }> {
    const parsed = await this.parseWorkbook(actor.userId, buffer);
    const skipDuplicates = options.skipDuplicates ?? true;
    let imported = 0;
    let skipped = 0;
    let imagesAttached = 0;

    this.db.transaction(() => {
      for (const row of parsed.rows) {
        if (skipDuplicates && row.duplicateMatchId) {
          skipped += 1;
          continue;
        }
        const created = this.components.create(
          {
            name: row.name,
            partNumber: row.partNumber,
            manufacturer: guessManufacturer(row.partNumber),
            marking: row.marking,
            categoryId: row.categoryId,
            packageType: row.packageType,
            quantity: row.quantity,
            quantityUnit: row.quantityUnit,
            stockNote: row.stockNote,
            location: row.location,
            remark: row.remark,
            needsDatasheet: row.needsDatasheet,
            needsVerification: row.needsVerification,
            recordedAt: row.recordedAt || new Date().toISOString().slice(0, 10),
          },
          actor,
          { skipAudit: true },
        );
        imported += 1;

        if (row.imageAsset) {
          try {
            this.images.attachBuffer(
              {
                componentId: created.id,
                buffer: row.imageAsset.buffer,
                fileName: row.imageAsset.fileName,
                kind: row.imageKind,
                caption: row.imageAsset.label || 'Excel 迁移附图',
                skipAudit: true,
              },
              actor,
            );
            imagesAttached += 1;
          } catch (err) {
            parsed.warnings.push(`第 ${row.rowIndex} 行图片导入失败: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }

      this.audit.record({
        actor,
        action: 'excel.import',
        entityType: 'batch',
        entityId: `excel-${Date.now()}`,
        entityLabel: parsed.sheetName,
        summary: `从 Excel「${parsed.sheetName}」迁移导入 ${imported} 个元件（跳过重复 ${skipped} 个，关联图片 ${imagesAttached} 次）`,
        afterSnapshot: { imported, skipped, imagesAttached, uniqueImagesFound: parsed.uniqueImagesFound },
        reversible: false,
      });
    });

    return { imported, skipped, imagesAttached, warnings: parsed.warnings };
  }

  private async parseWorkbook(userId: string, buffer: Buffer): Promise<ParsedWorkbookResult> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new Error('无法解析该文件，请确认上传的是标准 .xlsx Excel 文件');
    }

    const warnings: string[] = [];
    const budget = createBudget();
    const workbookXml = await readZipText(zip, 'xl/workbook.xml', budget);
    const workbookRelsXml = await readZipText(zip, 'xl/_rels/workbook.xml.rels', budget);
    if (!workbookXml || !workbookRelsXml) {
      throw new Error('Excel 内部缺少 workbook.xml 结构');
    }

    const sharedStrings = await parseSharedStrings(zip, budget);
    const workbookObj = xmlParser.parse(workbookXml) as Record<string, unknown>;
    const relsMap = parseRelsMap(workbookRelsXml);

    const wbNode = workbookObj.workbook as Record<string, unknown> | undefined;
    const sheetsContainer = wbNode?.sheets as Record<string, unknown> | undefined;
    const sheetList = asArray(sheetsContainer?.sheet) as Array<Record<string, string>>;
    if (sheetList.length === 0) {
      throw new Error('Excel 中未找到任何工作表');
    }

    const sheets = sheetList.map((s) => {
      const rId = s['@_id'] || s['@_r:id'];
      const target = relsMap.get(rId) || '';
      const resolvedPath = normalizeZipPath('xl', target);
      return { name: decodeXmlEntities(s['@_name'] || 'Sheet1'), path: resolvedPath };
    });

    const mainSheet =
      sheets.find((s) => s.name.includes('元器件') || s.name.includes('元件') || s.name.includes('库存')) ?? sheets[0];
    const photoSheet = sheets.find((s) => s.name !== mainSheet.name && (s.name.includes('照片') || s.name.includes('图'))) ?? null;

    // 1. Parse photo sheet labels & embedded images
    const photoAssetsByRow = new Map<number, ParsedImageAsset>();
    const photoLabelsByRow = new Map<number, string>();
    let uniqueImagesFound = 0;

    if (photoSheet) {
      const photoSheetXml = await readZipText(zip, photoSheet.path, budget);
      if (photoSheetXml) {
        const photoRows = parseWorksheetCells(photoSheetXml, sharedStrings);
        for (const [rowNum, colMap] of photoRows.entries()) {
          const textA = (colMap.get('A') ?? '').trim();
          if (textA) photoLabelsByRow.set(rowNum, textA);
        }

        const extracted = await extractSheetImages(zip, photoSheet.path, budget);
        uniqueImagesFound = extracted.length;
        for (const img of extracted) {
          // Image anchored at row R usually belongs to the label at row R-1 (or R)
          const label = photoLabelsByRow.get(img.fromRow1Based - 1) || photoLabelsByRow.get(img.fromRow1Based) || '';
          photoAssetsByRow.set(img.fromRow1Based, {
            row1Based: img.fromRow1Based,
            label,
            buffer: img.buffer,
            fileName: img.fileName,
          });
        }
      }
    }

    // 2. Parse main sheet cells + hyperlinks
    const mainXml = await readZipText(zip, mainSheet.path, budget);
    if (!mainXml) throw new Error(`无法读取工作表 ${mainSheet.name}`);

    const mainRows = parseWorksheetCells(mainXml, sharedStrings);
    let maxDataRow = 1;
    for (const r of mainRows.keys()) {
      if (r > maxDataRow) maxDataRow = r;
    }
    if (mainRows.size > MAX_EXCEL_ROWS) {
      throw new Error(`工作表有效行数超过单次迁移上限（${MAX_EXCEL_ROWS} 行）`);
    }
    const hyperlinksByCell = await parseWorksheetHyperlinks(zip, mainSheet.path, mainXml, maxDataRow, budget);

    // Detect header row (row 1 by default)
    const headerRow = mainRows.get(1);
    const colIndices = detectColumnMapping(headerRow);

    // Build per-user category lookup (supports both legacy id and seed_key for new accounts)
    const existingCats = this.db.all<{ id: string; seed_key: string | null; name: string; default_needs_datasheet: number }>(
      'SELECT id, seed_key, name, default_needs_datasheet FROM categories WHERE user_id = ?',
      userId,
    );
    const catByKey = new Map<string, { id: string; name: string; default_needs_datasheet: number }>();
    for (const c of existingCats) {
      catByKey.set(c.id, c);
      if (c.seed_key) {
        catByKey.set(c.seed_key, c);
      }
    }

    // Existing active components of this account for duplicate detection
    const existingComps = this.db.all<{ id: string; name: string; part_number: string; package_type: string }>(
      'SELECT id, name, part_number, package_type FROM components WHERE user_id = ? AND deleted_at IS NULL',
      userId,
    );
    const existingKeyMap = new Map<string, string>();
    for (const c of existingComps) {
      existingKeyMap.set(dedupKey(c.name, c.part_number, c.package_type), c.id);
    }

    const sortedRowNums = Array.from(mainRows.keys())
      .filter((r) => r >= 2)
      .sort((a, b) => a - b);

    const parsedRows: ParsedWorkbookResult['rows'] = [];
    const sortedImageRows = Array.from(photoAssetsByRow.keys()).sort((a, b) => a - b);

    for (const rowNum of sortedRowNums) {
      const cols = mainRows.get(rowNum)!;
      const serial = (cols.get(colIndices.serial) ?? '').trim();
      const rawName = (cols.get(colIndices.name) ?? '').trim();
      const rawSpec = (cols.get(colIndices.spec) ?? '').trim();
      const rawPkg = normalizeDash(cols.get(colIndices.pkg) ?? '');
      const rawQty = (cols.get(colIndices.qty) ?? '').trim();
      const rawNote = (cols.get(colIndices.note) ?? '').trim();
      const rawDate = parseExcelDate(cols.get(colIndices.date) ?? '');

      if (!rawName && !rawSpec) continue;
      const name = rawName || rawSpec;
      const partNumber = rawSpec || rawName;

      const marking = extractMarking(partNumber, rawNote);
      const { quantity, quantityUnit, stockNote } = parseQuantityText(rawQty);
      const { location, remark } = splitLocationAndRemark(rawNote);
      const needsVerification = /待确认|推定|未标注/.test(`${partNumber} ${rawNote}`);

      const matchedCatId = classifyCategoryId(name, partNumber);
      const catMeta = matchedCatId ? catByKey.get(matchedCatId) : undefined;
      const needsDatasheet = catMeta ? Boolean(catMeta.default_needs_datasheet) : true;

      // Resolve photo link on column H (or configured photo column)
      const photoCellRef = `${colIndices.photo}${rowNum}`;
      const hyperlinkTarget = hyperlinksByCell.get(photoCellRef) ?? null;
      let imageAsset: ParsedImageAsset | null = null;
      let imageRef: string | null = null;

      if (hyperlinkTarget) {
        const targetRow = parseTargetRowFromLink(hyperlinkTarget);
        if (targetRow !== null) {
          imageRef = photoLabelsByRow.get(targetRow) || `第 ${targetRow} 行`;
          // Find embedded image anchored at targetRow..targetRow+3 (Excel usually puts label on R and image on R+1)
          const matchedImgRow = sortedImageRows.find((r) => r >= targetRow && r <= targetRow + 4);
          if (matchedImgRow !== undefined) {
            imageAsset = photoAssetsByRow.get(matchedImgRow) ?? null;
          } else {
            warnings.push(`第 ${rowNum} 行 (${name}) 指向照片表第 ${targetRow} 行，但未找到对应内嵌图片`);
          }
        }
      }

      const imageKind: ImageKind = /订单/.test(rawNote)
        ? 'order_screenshot'
        : /标签/.test(rawNote)
          ? 'label'
          : 'photo';

      const duplicateMatchId = existingKeyMap.get(dedupKey(name, partNumber, rawPkg)) ?? null;

      parsedRows.push({
        rowIndex: rowNum,
        serial,
        name,
        partNumber,
        packageType: rawPkg,
        marking,
        categoryId: catMeta ? catMeta.id : null,
        categoryName: catMeta ? catMeta.name : '未分类',
        quantity,
        quantityUnit,
        stockNote,
        location,
        remark,
        recordedAt: rawDate,
        needsDatasheet,
        needsVerification,
        imageRef,
        imageFound: Boolean(imageAsset),
        duplicateMatchId,
        imageAsset,
        imageKind,
      });
    }

    return {
      sheetName: mainSheet.name,
      photoSheetName: photoSheet?.name ?? null,
      warnings,
      rows: parsedRows,
      uniqueImagesFound,
    };
  }
}

function dedupKey(name: string, partNumber: string, pkg: string): string {
  return `${name.trim().toLowerCase()}||${partNumber.trim().toLowerCase()}||${pkg.trim().toLowerCase()}`;
}

function normalizeDash(v: string): string {
  const t = v.trim();
  return t === '-' || t === '—' || t === '无' ? '' : t;
}

function extractMarking(partNumber: string, remark: string): string {
  const combined = `${partNumber} ${remark}`;
  const m = combined.match(/丝印\s*[:：]?\s*([A-Za-z0-9._-]+)/i);
  return m ? m[1] : '';
}

function parseQuantityText(raw: string): { quantity: number | null; quantityUnit: string; stockNote: string } {
  const text = raw.trim();
  if (!text) return { quantity: 0, quantityUnit: '个', stockNote: '' };

  if (/^\d+$/.test(text)) {
    return { quantity: Number(text), quantityUnit: '个', stockNote: '' };
  }

  // e.g. "5条", "10套", "2包"
  const unitMatch = text.match(/^(\d+)\s*([个条套包盒盘卷颗支根米片组]+)$/);
  if (unitMatch) {
    return { quantity: Number(unitMatch[1]), quantityUnit: unitMatch[2], stockNote: '' };
  }

  // e.g. "每色10，共40"
  const totalMatch = text.match(/共\s*(\d+)/);
  if (totalMatch) {
    return { quantity: Number(totalMatch[1]), quantityUnit: '个', stockNote: text };
  }

  // Qualitative stock e.g. "齐全"
  return { quantity: null, quantityUnit: '个', stockNote: text };
}

function splitLocationAndRemark(rawNote: string): { location: string; remark: string } {
  const text = rawNote.trim();
  if (!text) return { location: '', remark: '' };
  // Recognizable physical container/kit labels go into location
  if (/电容包|电阻本|元件盒|抽屉|格|箱|袋/.test(text) && !/订单|标签|推定/.test(text)) {
    return { location: text, remark: '' };
  }
  return { location: '', remark: text };
}

function parseExcelDate(raw: string): string {
  const t = raw.trim();
  if (!t) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(t)) return t.slice(0, 10);
  // Excel serial date number (days since 1899-12-30)
  if (/^\d+(\.\d+)?$/.test(t)) {
    const serial = Number(t);
    if (serial > 20000 && serial < 90000) {
      const utcMs = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400 * 1000;
      return new Date(utcMs).toISOString().slice(0, 10);
    }
  }
  return t;
}

function guessManufacturer(partNumber: string): string {
  const p = partNumber.toUpperCase();
  if (p.includes('ESP32') || partNumber.includes('乐鑫')) return 'Espressif';
  if (p.includes('STM32')) return 'STMicroelectronics';
  if (p.includes('CH340') || p.includes('CH32')) return 'WCH';
  if (p.includes('STC89') || p.includes('STC8')) return 'STC';
  if (p.includes('LMR14030') || p.includes('SN74LVC')) return 'Texas Instruments';
  if (p.includes('AD8605')) return 'Analog Devices';
  if (p.includes('AS5600')) return 'ams OSRAM';
  if (p.includes('XC6206')) return 'Torex';
  if (p.includes('AO3401')) return 'AOS';
  if (p.includes('TP75176')) return '3PEAK';
  if (p.includes('GS8632')) return 'Gainsil';
  if (p.includes('WS2812')) return 'Worldsemi';
  return '';
}

function classifyCategoryId(name: string, spec: string): string {
  const text = `${name} ${spec}`.toLowerCase();
  if (/单片机|mcu|soc|stm32|esp32|ch32|stc89|无线soc/.test(text)) return 'cat-mcu';
  if (/ldo|稳压|充电芯片|dc-dc|降压|升压|tp4057|ams1117|xc6206|lmr14030/.test(text)) return 'cat-power';
  if (/运放|比较器|模拟开关|lm358|lmv358|lm393|ad8605|gs8632|3157/.test(text)) return 'cat-analog';
  if (/usb转串口|rs-485|收发器|电机驱动|ch340|at8236|tp75176/.test(text)) return 'cat-interface';
  if (/编码器|霍尔|传感器|as5600|49e/.test(text)) return 'cat-sensor';
  if (/mosfet|三极管|2n390|s8050|ss8550|ao3401/.test(text)) return 'cat-transistor';
  if (/二极管|肖特基|tvs|smbj|1n4148|1n4007|1n5819|ss34/.test(text)) return 'cat-diode';
  if (/led|发光二极管|显示屏|tft|lcd|蜂鸣器|ws2812/.test(text)) return 'cat-opto';
  if (/电阻|ntc|热敏/.test(text)) return 'cat-resistor';
  if (/电容/.test(text)) return 'cat-capacitor';
  if (/电感|磁珠/.test(text)) return 'cat-inductor';
  if (/晶振|保险丝/.test(text)) return 'cat-crystal-fuse';
  if (/usb|hdmi|fpc|ffc|排母|排针|针座|母座|公座|公头|插座/.test(text)) return 'cat-connector';
  if (/开关|按键/.test(text)) return 'cat-switch';
  if (/螺钉|自攻钉|螺母|螺丝/.test(text)) return 'cat-fastener';
  if (/弹簧|齿轮|蜗杆/.test(text)) return 'cat-spring-gear';
  if (/圆柱销|钢珠|磁铁|滚针/.test(text)) return 'cat-pin-magnet';
  if (/探针|硅胶|t型塞/.test(text)) return 'cat-mech-other';
  return 'cat-ic';
}

function detectColumnMapping(headerRow: Map<string, string> | undefined) {
  const mapping = {
    serial: 'A',
    name: 'B',
    spec: 'C',
    pkg: 'D',
    qty: 'E',
    note: 'F',
    date: 'G',
    photo: 'H',
  };
  if (!headerRow) return mapping;
  for (const [col, rawVal] of headerRow.entries()) {
    const val = rawVal.trim();
    if (/序号/.test(val)) mapping.serial = col;
    else if (/^元件$|^名称$|品类/.test(val)) mapping.name = col;
    else if (/型号|规格/.test(val)) mapping.spec = col;
    else if (/封装/.test(val)) mapping.pkg = col;
    else if (/数量|库存/.test(val)) mapping.qty = col;
    else if (/位置|备注/.test(val)) mapping.note = col;
    else if (/日期/.test(val)) mapping.date = col;
    else if (/照片|图片|大图/.test(val)) mapping.photo = col;
  }
  return mapping;
}

async function readZipBufferWithBudget(zip: JSZip, filePath: string, budget: ZipReadBudget): Promise<Buffer | null> {
  const entry = zip.file(filePath) ?? zip.file(filePath.replace(/^\/+/, ''));
  if (!entry) return null;

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let readBytes = 0;
    let aborted = false;
    const stream = entry.nodeStream('nodebuffer');

    stream.on('data', (chunk: Buffer) => {
      if (aborted) return;
      readBytes += chunk.length;
      budget.remainingBytes -= chunk.length;
      if (budget.remainingBytes < 0) {
        aborted = true;
        stream.pause();
        reject(new Error(`Excel 解压后内容超出安全上限 (${Math.round(MAX_UNCOMPRESSED_BYTES / 1024 / 1024)} MB)，已终止解析`));
        return;
      }
      chunks.push(chunk);
    });

    stream.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks, readBytes));
    });

    stream.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

async function readZipText(zip: JSZip, filePath: string, budget: ZipReadBudget): Promise<string | null> {
  const buf = await readZipBufferWithBudget(zip, filePath, budget);
  return buf ? buf.toString('utf8') : null;
}

function normalizeZipPath(baseDir: string, target: string): string {
  const cleaned = target.replace(/\\/g, '/');
  if (cleaned.startsWith('/')) return cleaned.slice(1);
  return path.posix.normalize(path.posix.join(baseDir, cleaned));
}

function parseRelsMap(relsXml: string): Map<string, string> {
  const map = new Map<string, string>();
  const parsed = xmlParser.parse(relsXml) as Record<string, unknown>;
  const relsNode = parsed.Relationships as Record<string, unknown> | undefined;
  for (const rel of asArray(relsNode?.Relationship) as Array<Record<string, string>>) {
    if (rel['@_Id'] && rel['@_Target']) {
      map.set(rel['@_Id'], decodeXmlEntities(rel['@_Target']));
    }
  }
  return map;
}

async function parseSharedStrings(zip: JSZip, budget: ZipReadBudget): Promise<string[]> {
  const xml = await readZipText(zip, 'xl/sharedStrings.xml', budget);
  if (!xml) return [];
  const parsed = xmlParser.parse(xml) as Record<string, unknown>;
  const sst = parsed.sst as Record<string, unknown> | undefined;
  const items = asArray(sst?.si) as Array<Record<string, unknown>>;
  return items.map((si) => extractTextNode(si));
}

function extractTextNode(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return decodeXmlEntities(node);
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextNode).join('');
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('t' in obj) return extractTextNode(obj.t);
    if ('r' in obj) return asArray(obj.r).map(extractTextNode).join('');
    if ('#text' in obj) return decodeXmlEntities(String(obj['#text']));
  }
  return '';
}

function parseWorksheetCells(sheetXml: string, sharedStrings: string[]): Map<number, Map<string, string>> {
  const rowsMap = new Map<number, Map<string, string>>();
  const parsed = xmlParser.parse(sheetXml) as Record<string, unknown>;
  const ws = parsed.worksheet as Record<string, unknown> | undefined;
  const sheetData = ws?.sheetData as Record<string, unknown> | undefined;
  const rows = asArray(sheetData?.row) as Array<Record<string, unknown>>;

  for (const row of rows) {
    const rowNum = Number(row['@_r']);
    if (!Number.isFinite(rowNum)) continue;
    const colMap = new Map<string, string>();
    const cells = asArray(row.c) as Array<Record<string, unknown>>;
    for (const c of cells) {
      const ref = String(c['@_r'] || '');
      const colMatch = ref.match(/^([A-Z]+)/i);
      if (!colMatch) continue;
      const col = colMatch[1].toUpperCase();
      const type = String(c['@_t'] || '');
      let val = '';
      if (type === 's') {
        const idx = Number(c.v);
        val = sharedStrings[idx] ?? '';
      } else if (type === 'inlineStr') {
        val = extractTextNode(c.is);
      } else if (c.v !== undefined && c.v !== null) {
        val = extractTextNode(c.v);
      }
      colMap.set(col, val);
    }
    rowsMap.set(rowNum, colMap);
  }
  return rowsMap;
}

async function parseWorksheetHyperlinks(
  zip: JSZip,
  sheetPath: string,
  sheetXml: string,
  maxDataRow: number,
  budget: ZipReadBudget,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const parsed = xmlParser.parse(sheetXml) as Record<string, unknown>;
  const ws = parsed.worksheet as Record<string, unknown> | undefined;
  const hyperlinksNode = ws?.hyperlinks as Record<string, unknown> | undefined;
  if (!hyperlinksNode) return result;

  const sheetDir = path.posix.dirname(sheetPath);
  const sheetBase = path.posix.basename(sheetPath);
  const relsXml = await readZipText(zip, path.posix.join(sheetDir, '_rels', `${sheetBase}.rels`), budget);
  const relsMap = relsXml ? parseRelsMap(relsXml) : new Map<string, string>();

  const links = asArray(hyperlinksNode.hyperlink) as Array<Record<string, string>>;
  for (const link of links) {
    const ref = link['@_ref'];
    if (!ref) continue;
    const rawLoc = link['@_location'] || (link['@_id'] ? relsMap.get(link['@_id']) : '') || '';
    const loc = decodeXmlEntities(rawLoc);
    if (!loc) continue;
    for (const cellRef of expandCellRange(ref, maxDataRow)) {
      result.set(cellRef, loc);
    }
  }
  return result;
}

function expandCellRange(ref: string, maxDataRow: number): string[] {
  const parts = ref.split(':');
  if (parts.length === 1) return [ref.toUpperCase()];
  const m1 = parts[0].match(/^([A-Z]+)(\d+)$/i);
  const m2 = parts[1].match(/^([A-Z]+)(\d+)$/i);
  if (!m1 || !m2) return [ref.toUpperCase()];
  const col = m1[1].toUpperCase();
  const start = Math.max(1, Math.min(Number(m1[2]), Number(m2[2])));
  const end = Math.min(Math.max(Number(m1[2]), Number(m2[2])), maxDataRow);
  if (start > end) return [];
  const out: string[] = [];
  for (let r = start; r <= end; r += 1) {
    out.push(`${col}${r}`);
  }
  return out;
}

function parseTargetRowFromLink(target: string): number | null {
  // Examples: "'照片大图'!A3", "照片大图!A101", "#'照片大图'!A2541"
  const m = target.match(/![A-Z]+(\d+)/i);
  return m ? Number(m[1]) : null;
}

async function extractSheetImages(
  zip: JSZip,
  sheetPath: string,
  budget: ZipReadBudget,
): Promise<Array<{ fromRow1Based: number; buffer: Buffer; fileName: string }>> {
  const sheetDir = path.posix.dirname(sheetPath);
  const sheetBase = path.posix.basename(sheetPath);
  const sheetRelsXml = await readZipText(zip, path.posix.join(sheetDir, '_rels', `${sheetBase}.rels`), budget);
  if (!sheetRelsXml) return [];

  const sheetRels = parseRelsMap(sheetRelsXml);
  const drawingTargets = Array.from(sheetRels.values()).filter((t) => t.toLowerCase().includes('drawing'));
  const results: Array<{ fromRow1Based: number; buffer: Buffer; fileName: string }> = [];

  for (const drawingTarget of drawingTargets) {
    const drawingPath = normalizeZipPath(sheetDir, drawingTarget);
    const drawingXml = await readZipText(zip, drawingPath, budget);
    if (!drawingXml) continue;

    const drawingDir = path.posix.dirname(drawingPath);
    const drawingBase = path.posix.basename(drawingPath);
    const drawingRelsXml = await readZipText(zip, path.posix.join(drawingDir, '_rels', `${drawingBase}.rels`), budget);
    if (!drawingRelsXml) continue;
    const drawingRels = parseRelsMap(drawingRelsXml);

    const parsed = xmlParser.parse(drawingXml) as Record<string, unknown>;
    const wsDr = parsed.wsDr as Record<string, unknown> | undefined;
    const anchors = [
      ...asArray(wsDr?.twoCellAnchor),
      ...asArray(wsDr?.oneCellAnchor),
    ] as Array<Record<string, unknown>>;

    for (const anchor of anchors) {
      const fromNode = anchor.from as Record<string, unknown> | undefined;
      const fromRowZero = Number(fromNode?.row);
      if (!Number.isFinite(fromRowZero)) continue;

      const altContent = anchor.AlternateContent as Record<string, unknown> | undefined;
      const altChoice = altContent?.Choice as Record<string, unknown> | undefined;
      const altFallback = altContent?.Fallback as Record<string, unknown> | undefined;
      const pic = (anchor.pic ?? altChoice?.pic ?? altFallback?.pic) as Record<string, unknown> | undefined;
      const blipFill = pic?.blipFill as Record<string, unknown> | undefined;
      const blip = blipFill?.blip as Record<string, string> | undefined;
      const embedId = blip?.['@_embed'];
      if (!embedId) continue;

      const mediaRel = drawingRels.get(embedId);
      if (!mediaRel) continue;
      const mediaPath = normalizeZipPath(drawingDir, mediaRel);
      const buf = await readZipBufferWithBudget(zip, mediaPath, budget);
      if (!buf) continue;

      results.push({
        fromRow1Based: fromRowZero + 1,
        buffer: buf,
        fileName: path.posix.basename(mediaPath),
      });
    }
  }

  return results;
}

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}
