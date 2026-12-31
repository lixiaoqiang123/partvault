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

interface CategoryLookupRow {
  id: string;
  seed_key: string | null;
  name: string;
  parent_id: string | null;
  default_needs_datasheet: number;
}

interface ColumnMapping {
  serial: string | null;
  name: string | null;
  spec: string | null;
  manufacturer: string | null;
  pkg: string | null;
  marking: string | null;
  category: string | null;
  qty: string | null;
  note: string | null;
  location: string | null;
  remark: string | null;
  date: string | null;
  photo: string | null;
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

  public async generateTemplate(userId: string, options: { empty?: boolean } = {}): Promise<Buffer> {
    const empty = Boolean(options.empty);
    const userCats = this.db.all<CategoryLookupRow>(
      'SELECT id, seed_key, name, parent_id, default_needs_datasheet FROM categories WHERE user_id = ? ORDER BY sort_order ASC, name ASC',
      userId,
    );
    return buildImportTemplateXlsx(userCats, { empty });
  }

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
            manufacturer: row.manufacturer,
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
      sheets.find((s) => s.name.includes('元器件') || s.name.includes('元件') || s.name.includes('库存')) ??
      sheets.find((s) => !s.name.includes('说明') && !s.name.includes('照片') && !s.name.includes('图')) ??
      sheets[0];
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

    // Detect header row (row 1 by default; if row 1 is a title banner, scan rows 1..5 for a real header row)
    const { headerRowNum, mapping: colIndices } = findHeaderRowAndMapping(mainRows);

    // Build per-user category lookup (supports both legacy id and seed_key for new accounts)
    const existingCats = this.db.all<CategoryLookupRow>(
      'SELECT id, seed_key, name, parent_id, default_needs_datasheet FROM categories WHERE user_id = ? ORDER BY sort_order ASC, name ASC',
      userId,
    );
    const catByKey = new Map<string, CategoryLookupRow>();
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
      .filter((r) => r > headerRowNum)
      .sort((a, b) => a - b);

    const parsedRows: ParsedWorkbookResult['rows'] = [];
    const sortedImageRows = Array.from(photoAssetsByRow.keys()).sort((a, b) => a - b);

    const cellText = (cols: Map<string, string>, col: string | null): string => (col ? (cols.get(col) ?? '').trim() : '');

    for (const rowNum of sortedRowNums) {
      const cols = mainRows.get(rowNum)!;
      const serial = cellText(cols, colIndices.serial);
      const rawName = cellText(cols, colIndices.name);
      const rawSpec = cellText(cols, colIndices.spec);
      const rawManufacturer = normalizeDash(cellText(cols, colIndices.manufacturer));
      const rawPkg = normalizeDash(cellText(cols, colIndices.pkg));
      const rawMarking = normalizeDash(cellText(cols, colIndices.marking));
      const rawCategory = normalizeDash(cellText(cols, colIndices.category));
      const rawQty = cellText(cols, colIndices.qty);
      const rawNote = cellText(cols, colIndices.note);
      const rawLocation = normalizeDash(cellText(cols, colIndices.location));
      const rawRemark = cellText(cols, colIndices.remark);
      const rawDate = parseExcelDate(cellText(cols, colIndices.date));

      if (!rawName && !rawSpec) continue;
      const name = rawName || rawSpec;
      const partNumber = rawSpec || rawName;
      const manufacturer = rawManufacturer || guessManufacturer(partNumber);

      let location = '';
      let remark = '';
      if (colIndices.location) {
        location = rawLocation;
        remark = rawRemark || rawNote;
      } else {
        const combinedNote = [rawNote, rawRemark].filter(Boolean).join('；');
        const split = splitLocationAndRemark(combinedNote);
        location = split.location;
        remark = split.remark;
      }

      const noteTextForHints = [rawNote, rawRemark, remark].filter(Boolean).join(' ');
      const marking = rawMarking || extractMarking(partNumber, noteTextForHints);
      const { quantity, quantityUnit, stockNote } = parseQuantityText(rawQty);
      const needsVerification = /待确认|推定|未标注/.test(`${partNumber} ${noteTextForHints}`);

      const { catMeta, warning: catWarning } = resolveCategoryMeta(
        rowNum,
        rawCategory,
        name,
        partNumber,
        existingCats,
        catByKey,
      );
      if (catWarning) {
        warnings.push(catWarning);
      }
      const needsDatasheet = catMeta ? Boolean(catMeta.default_needs_datasheet) : true;

      // Resolve photo link on column H (or configured photo column)
      const hyperlinkTarget = colIndices.photo ? (hyperlinksByCell.get(`${colIndices.photo}${rowNum}`) ?? null) : null;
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

      const imageKind: ImageKind = /订单/.test(noteTextForHints)
        ? 'order_screenshot'
        : /标签/.test(noteTextForHints)
          ? 'label'
          : 'photo';

      const duplicateMatchId = existingKeyMap.get(dedupKey(name, partNumber, rawPkg)) ?? null;

      parsedRows.push({
        rowIndex: rowNum,
        serial,
        name,
        partNumber,
        manufacturer,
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

const MAX_IMPORT_QUANTITY = 1_000_000_000;

function parseSafeQuantityInt(digits: string): number | null {
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_IMPORT_QUANTITY) return null;
  return n;
}

function parseQuantityText(raw: string): { quantity: number | null; quantityUnit: string; stockNote: string } {
  const text = raw.trim();
  if (!text) return { quantity: 0, quantityUnit: '个', stockNote: '' };

  if (/^\d+(?:\.0+)?$/.test(text)) {
    const intPart = text.split('.')[0];
    const parsed = parseSafeQuantityInt(intPart);
    if (parsed !== null) {
      return { quantity: parsed, quantityUnit: '个', stockNote: '' };
    }
    return { quantity: null, quantityUnit: '个', stockNote: text };
  }

  // e.g. "5条", "10套", "2包", "10只"
  const unitMatch = text.match(/^(\d+)\s*([个条套包盒盘卷颗支根米片组只粒袋块板节]+)$/);
  if (unitMatch) {
    const parsed = parseSafeQuantityInt(unitMatch[1]);
    if (parsed !== null) {
      return { quantity: parsed, quantityUnit: unitMatch[2], stockNote: '' };
    }
  }

  // e.g. "每色10，共40"
  const totalMatch = text.match(/共\s*(\d+)/);
  if (totalMatch) {
    const parsed = parseSafeQuantityInt(totalMatch[1]);
    if (parsed !== null) {
      return { quantity: parsed, quantityUnit: '个', stockNote: text };
    }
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
  const ymd = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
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

function resolveCategoryMeta(
  rowNum: number,
  rawCategory: string,
  name: string,
  partNumber: string,
  existingCats: CategoryLookupRow[],
  catByKey: Map<string, CategoryLookupRow>,
): { catMeta: CategoryLookupRow | undefined; warning: string | null } {
  if (rawCategory) {
    const needle = rawCategory.trim().toLowerCase();
    // 1. Direct match by id, seed_key, or exact name
    const direct =
      catByKey.get(rawCategory.trim()) ??
      existingCats.find((c) => c.name.trim().toLowerCase() === needle);
    if (direct) return { catMeta: direct, warning: null };

    // 2. Token match (e.g. "电源管理" -> "电源管理 (LDO / DC-DC / 充电)"), preferring child categories
    const sortedPrefLeaf = [...existingCats].sort((a, b) => {
      const aChild = a.parent_id ? 0 : 1;
      const bChild = b.parent_id ? 0 : 1;
      if (aChild !== bChild) return aChild - bChild;
      return a.name.length - b.name.length;
    });

    const tokenMatch = sortedPrefLeaf.find((c) => {
      const tokens = c.name
        .toLowerCase()
        .split(/[\/／()（）,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      return tokens.includes(needle);
    });
    if (tokenMatch) return { catMeta: tokenMatch, warning: null };

    // 3. Substring match on category name (require >= 2 chars to avoid accidental 1-letter matches like "s" -> "MOSFET")
    if (needle.length >= 2) {
      const subMatch = sortedPrefLeaf.find((c) => c.name.toLowerCase().includes(needle));
      if (subMatch) return { catMeta: subMatch, warning: null };
    }

    // 4. Keyword classification on the category text itself
    const kwId = classifyCategoryId(rawCategory, '');
    if (kwId !== 'cat-ic' || /ic|芯片/.test(needle)) {
      const kwCat = catByKey.get(kwId);
      if (kwCat) return { catMeta: kwCat, warning: null };
    }

    const fallbackId = classifyCategoryId(name, partNumber);
    const fallback = fallbackId ? catByKey.get(fallbackId) : undefined;
    return {
      catMeta: fallback,
      warning: `第 ${rowNum} 行指定的分类「${rawCategory}」未在当前账号分类树中找到，已自动归类为「${fallback?.name ?? '未分类'}」`,
    };
  }

  const matchedCatId = classifyCategoryId(name, partNumber);
  return { catMeta: matchedCatId ? catByKey.get(matchedCatId) : undefined, warning: null };
}

function findHeaderRowAndMapping(
  mainRows: Map<number, Map<string, string>>,
): { headerRowNum: number; mapping: ColumnMapping } {
  const row1 = detectColumnMapping(mainRows.get(1));
  if (row1.matchedCount >= 2) {
    return { headerRowNum: 1, mapping: row1.mapping };
  }
  // If row 1 is a title banner or empty, scan rows 2..5 for a real header row
  for (let r = 2; r <= 5; r += 1) {
    const candidate = detectColumnMapping(mainRows.get(r));
    if (candidate.matchedCount >= 2) {
      return { headerRowNum: r, mapping: candidate.mapping };
    }
  }
  return { headerRowNum: 1, mapping: row1.mapping };
}

function detectColumnMapping(
  headerRow: Map<string, string> | undefined,
): { mapping: ColumnMapping; matchedCount: number } {
  const legacyDefaults: ColumnMapping = {
    serial: 'A',
    name: 'B',
    spec: 'C',
    manufacturer: null,
    pkg: 'D',
    marking: null,
    category: null,
    qty: 'E',
    note: 'F',
    location: null,
    remark: null,
    date: 'G',
    photo: 'H',
  };
  if (!headerRow || headerRow.size === 0) return { mapping: legacyDefaults, matchedCount: 0 };

  const mapping: ColumnMapping = {
    serial: null,
    name: null,
    spec: null,
    manufacturer: null,
    pkg: null,
    marking: null,
    category: null,
    qty: null,
    note: null,
    location: null,
    remark: null,
    date: null,
    photo: null,
  };

  let matchedCount = 0;
  const occupiedCols = new Set<string>();

  for (const [col, rawVal] of headerRow.entries()) {
    const val = rawVal.trim();
    if (!val) continue;
    occupiedCols.add(col);
    const clean = val.replace(/[*＊]/g, '').replace(/[（(][^）)]*[）)]/g, '').trim();

    if (!mapping.serial && /序号|^编号$|^#$/.test(clean)) {
      mapping.serial = col;
      matchedCount += 1;
    } else if (
      !mapping.name &&
      /^(?:元器件|元件|器件|名称|name|component)$|元件名称|器件名称|物料名称|品类|品名|器件类型/i.test(clean)
    ) {
      mapping.name = col;
      matchedCount += 1;
    } else if (!mapping.spec && /型号|规格|part\s*number|mpn|料号/i.test(clean)) {
      mapping.spec = col;
      matchedCount += 1;
    } else if (!mapping.manufacturer && /厂商|品牌|制造商|厂家|manufacturer/i.test(clean)) {
      mapping.manufacturer = col;
      matchedCount += 1;
    } else if (!mapping.pkg && /封装|package/i.test(clean)) {
      mapping.pkg = col;
      matchedCount += 1;
    } else if (!mapping.marking && /丝印|marking|印字/i.test(clean)) {
      mapping.marking = col;
      matchedCount += 1;
    } else if (!mapping.category && /分类|类别|category/i.test(clean)) {
      mapping.category = col;
      matchedCount += 1;
    } else if (!mapping.qty && /数量|库存|qty|quantity/i.test(clean)) {
      mapping.qty = col;
      matchedCount += 1;
    } else if (!mapping.note && /位置.*备注|备注.*位置/.test(clean)) {
      mapping.note = col;
      matchedCount += 1;
    } else if (!mapping.location && /库位|位置|货架|存放|盒号|location/i.test(clean)) {
      mapping.location = col;
      matchedCount += 1;
    } else if (!mapping.remark && /备注|说明|remark|note/i.test(clean)) {
      mapping.remark = col;
      matchedCount += 1;
    } else if (!mapping.date && /日期|时间|date/i.test(clean)) {
      mapping.date = col;
      matchedCount += 1;
    } else if (!mapping.photo && /照片|图片|大图|附图|photo|image/i.test(val)) {
      mapping.photo = col;
      matchedCount += 1;
    }
  }

  if (matchedCount === 0) return { mapping: legacyDefaults, matchedCount: 0 };

  // Preserve fallback legacy column positions only when those column slots are unoccupied by other headers
  if (!mapping.serial && !occupiedCols.has('A')) mapping.serial = 'A';
  if (!mapping.name && !occupiedCols.has('B')) mapping.name = 'B';
  if (!mapping.spec && !occupiedCols.has('C')) mapping.spec = 'C';
  if (!mapping.pkg && !occupiedCols.has('D')) mapping.pkg = 'D';
  if (!mapping.qty && !occupiedCols.has('E')) mapping.qty = 'E';
  if (!mapping.note && !mapping.location && !mapping.remark && !occupiedCols.has('F')) mapping.note = 'F';
  if (!mapping.date && !occupiedCols.has('G')) mapping.date = 'G';
  if (!mapping.photo && !occupiedCols.has('H')) mapping.photo = 'H';

  return { mapping, matchedCount };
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

  let lastRowNum = 0;
  for (const row of rows) {
    const parsedRowNum = row['@_r'] !== undefined ? Number(row['@_r']) : lastRowNum + 1;
    if (!Number.isFinite(parsedRowNum) || parsedRowNum < 1) continue;
    const rowNum = Math.floor(parsedRowNum);
    lastRowNum = rowNum;

    const colMap = new Map<string, string>();
    const cells = asArray(row.c) as Array<Record<string, unknown>>;
    let lastColIdx = 0;
    for (const c of cells) {
      const ref = String(c['@_r'] || '');
      const colMatch = ref.match(/^([A-Z]+)/i);
      let col: string;
      if (colMatch) {
        col = colMatch[1].toUpperCase();
        lastColIdx = colLetterToIndex(col);
      } else {
        lastColIdx += 1;
        col = colIndexToLetter(lastColIdx);
      }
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

function colLetterToIndex(letters: string): number {
  let out = 0;
  for (let i = 0; i < letters.length; i += 1) {
    out = out * 26 + (letters.charCodeAt(i) - 64);
  }
  return out;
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

// ---- Spec-compliant OOXML (.xlsx) Import Template Builder ----

const STYLE_PLAIN = 0;
const STYLE_HEADER_OPT = 1;
const STYLE_HEADER_REQ = 2;
const STYLE_BODY_TEXT_LEFT = 3;
const STYLE_BODY_NUM_CENTER = 4;
const STYLE_BODY_TEXT_CENTER = 5;
const STYLE_GUIDE_SECTION = 6;
const STYLE_GUIDE_TEXT = 7;
const STYLE_COL_TEXT = 8;

interface TemplateCellSpec {
  value: string | number;
  style?: number;
}

interface TemplateRowSpec {
  cells: Array<TemplateCellSpec | null>;
  height?: number;
}

interface TemplateColSpec {
  width: number;
  style?: number;
}

function sanitizeXmlText(input: string): string {
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function escapeXml(input: string): string {
  return sanitizeXmlText(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index1Based: number): string {
  let n = index1Based;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

class SharedStringsBuilder {
  private readonly indexByText = new Map<string, number>();
  private readonly items: string[] = [];
  private totalRefs = 0;

  public add(raw: string): number {
    const text = sanitizeXmlText(raw);
    this.totalRefs += 1;
    const existing = this.indexByText.get(text);
    if (existing !== undefined) return existing;
    const idx = this.items.length;
    this.items.push(text);
    this.indexByText.set(text, idx);
    return idx;
  }

  public toXml(): string {
    const body = this.items
      .map((text) => {
        const escaped = escapeXml(text);
        const needsPreserve = /^\s|\s$|\n/.test(text);
        return needsPreserve
          ? `  <si><t xml:space="preserve">${escaped}</t></si>`
          : `  <si><t>${escaped}</t></si>`;
      })
      .join('\n');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.totalRefs}" uniqueCount="${this.items.length}">
${body}
</sst>`;
  }
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="10"/><color rgb="FF1A2330"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="10"/><color rgb="FF1A2330"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FF1A66C9"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF1FB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1A66C9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF5F7FA"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFDDE3EA"/></left>
      <right style="thin"><color rgb="FFDDE3EA"/></right>
      <top style="thin"><color rgb="FFDDE3EA"/></top>
      <bottom style="thin"><color rgb="FFDDE3EA"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

function buildWorksheetXml(
  rows: TemplateRowSpec[],
  cols: TemplateColSpec[],
  sst: SharedStringsBuilder,
  opts: { tabSelected?: boolean; freezeTopRow?: boolean; merges?: string[] } = {},
): string {
  const maxCol = Math.max(1, cols.length, ...rows.map((r) => r.cells.length));
  const maxRow = Math.max(1, rows.length);
  const dimensionRef = `A1:${colIndexToLetter(maxCol)}${maxRow}`;

  const sheetViewAttrs = opts.tabSelected ? ' tabSelected="1" workbookViewId="0"' : ' workbookViewId="0"';
  const sheetViewBody = opts.freezeTopRow
    ? `<sheetView${sheetViewAttrs}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>`
    : `<sheetView${sheetViewAttrs}/>`;

  const colsXml =
    cols.length > 0
      ? `  <cols>\n${cols
          .map((c, idx) => {
            const colNum = idx + 1;
            const styleAttr = c.style !== undefined ? ` style="${c.style}"` : '';
            return `    <col min="${colNum}" max="${colNum}" width="${c.width}"${styleAttr} customWidth="1"/>`;
          })
          .join('\n')}\n  </cols>\n`
      : '';

  const rowsXml = rows
    .map((row, rowIdx) => {
      const r = rowIdx + 1;
      const heightAttr = row.height ? ` ht="${row.height}" customHeight="1"` : '';
      const cellsXml = row.cells
        .map((cell, colIdx) => {
          if (cell === null) return '';
          const ref = `${colIndexToLetter(colIdx + 1)}${r}`;
          const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : '';
          if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
            return `<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`;
          }
          const strVal = String(cell.value);
          if (strVal === '') {
            return cell.style !== undefined ? `<c r="${ref}"${styleAttr}/>` : '';
          }
          const sstIdx = sst.add(strVal);
          return `<c r="${ref}" t="s"${styleAttr}><v>${sstIdx}</v></c>`;
        })
        .filter(Boolean)
        .join('');
      return `    <row r="${r}"${heightAttr}>${cellsXml}</row>`;
    })
    .join('\n');

  const mergesXml =
    opts.merges && opts.merges.length > 0
      ? `  <mergeCells count="${opts.merges.length}">\n${opts.merges
          .map((ref) => `    <mergeCell ref="${ref}"/>`)
          .join('\n')}\n  </mergeCells>\n`
      : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="${dimensionRef}"/>
  <sheetViews>
    ${sheetViewBody}
  </sheetViews>
  <sheetFormatPr defaultRowHeight="22"/>
${colsXml}  <sheetData>
${rowsXml}
  </sheetData>
${mergesXml}  <pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>`;
}

async function buildImportTemplateXlsx(
  userCats: CategoryLookupRow[],
  options: { empty: boolean },
): Promise<Buffer> {
  const sst = new SharedStringsBuilder();
  const today = new Date().toISOString().slice(0, 10);

  // Resolve user's actual power category name so the example row always matches cleanly without warnings
  const powerCatName =
    userCats.find((c) => c.seed_key === 'cat-power' || c.id === 'cat-power')?.name ?? '';

  // Sheet 1: 元器件库
  const mainCols: TemplateColSpec[] = [
    { width: 8 }, // A: 序号
    { width: 18 }, // B: 元件*
    { width: 32, style: STYLE_COL_TEXT }, // C: 型号/规格*
    { width: 20 }, // D: 厂商
    { width: 14, style: STYLE_COL_TEXT }, // E: 封装
    { width: 14, style: STYLE_COL_TEXT }, // F: 丝印
    { width: 28 }, // G: 分类（留空自动识别）
    { width: 16 }, // H: 数量
    { width: 16 }, // I: 库位
    { width: 42 }, // J: 备注
    { width: 14, style: STYLE_COL_TEXT }, // K: 记录日期
    { width: 22 }, // L: 照片（点击看大图）
  ];

  const mainRows: TemplateRowSpec[] = [
    {
      height: 30,
      cells: [
        { value: '序号', style: STYLE_HEADER_OPT },
        { value: '元件*', style: STYLE_HEADER_REQ },
        { value: '型号/规格*', style: STYLE_HEADER_REQ },
        { value: '厂商', style: STYLE_HEADER_OPT },
        { value: '封装', style: STYLE_HEADER_OPT },
        { value: '丝印', style: STYLE_HEADER_OPT },
        { value: '分类（留空自动识别）', style: STYLE_HEADER_OPT },
        { value: '数量', style: STYLE_HEADER_OPT },
        { value: '库位', style: STYLE_HEADER_OPT },
        { value: '备注', style: STYLE_HEADER_OPT },
        { value: '记录日期', style: STYLE_HEADER_OPT },
        { value: '照片（点击看大图）', style: STYLE_HEADER_OPT },
      ],
    },
  ];

  if (!options.empty) {
    const sampleRows: Array<Array<string | number>> = [
      [
        1,
        'DC-DC降压芯片',
        'LMR14030SDDAR',
        'Texas Instruments',
        'SOIC-8',
        '14030',
        powerCatName,
        10,
        'A-01',
        '【示例】导入前请删除或替换；可手动指定厂商与分类',
        today,
        '',
      ],
      [
        2,
        'P沟道MOSFET',
        'AO3401',
        'AOS',
        'SOT-23',
        'A19T',
        '',
        9,
        '元件盒-B2',
        '【示例】型号按丝印推定，待确认',
        today,
        '',
      ],
      [
        3,
        '贴片电容',
        '100nF X7R 50V ±10%',
        '',
        '0603',
        '',
        '',
        100,
        '电容包',
        '【示例】分类留空时自动归类；封装列已设为文本格式',
        today,
        '',
      ],
      [
        4,
        '单排母',
        '50Pin 1.27mm间距 镀金',
        '',
        '直插',
        '',
        '',
        '5条',
        '抽屉-C1',
        '【示例】数量支持带单位写法，如 5条 / 10套 / 2包',
        today,
        '',
      ],
      [
        5,
        '贴片电阻',
        '0603贴片电阻（全阻值）',
        '',
        '0603',
        '',
        '',
        '齐全',
        '电阻本',
        '【示例】数量支持定性写法，如 齐全 / 每色10，共40',
        today,
        '',
      ],
      [
        6,
        '压缩弹簧',
        '304不锈钢 线径0.3×外径5×长5mm',
        '',
        '-',
        '',
        '',
        20,
        '结构件箱',
        '【示例】机械件自动归类并标记无需数据手册',
        today,
        '',
      ],
    ];

    for (const r of sampleRows) {
      mainRows.push({
        height: 32,
        cells: [
          { value: r[0], style: STYLE_BODY_NUM_CENTER },
          { value: r[1], style: STYLE_BODY_TEXT_LEFT },
          { value: r[2], style: STYLE_BODY_TEXT_LEFT },
          { value: r[3], style: STYLE_BODY_TEXT_LEFT },
          { value: r[4], style: STYLE_BODY_TEXT_CENTER },
          { value: r[5], style: STYLE_BODY_TEXT_CENTER },
          { value: r[6], style: STYLE_BODY_TEXT_LEFT },
          { value: r[7], style: typeof r[7] === 'number' ? STYLE_BODY_NUM_CENTER : STYLE_BODY_TEXT_CENTER },
          { value: r[8], style: STYLE_BODY_TEXT_LEFT },
          { value: r[9], style: STYLE_BODY_TEXT_LEFT },
          { value: r[10], style: STYLE_BODY_TEXT_CENTER },
          { value: r[11], style: STYLE_BODY_TEXT_CENTER },
        ],
      });
    }
  }

  // Sheet 2: 照片大图
  const photoCols: TemplateColSpec[] = [{ width: 92 }];
  const photoRows: TemplateRowSpec[] = [
    {
      height: 28,
      cells: [{ value: '照片大图（选填：批量导入实物/标签/订单图片时使用）', style: STYLE_GUIDE_SECTION }],
    },
    {
      height: 60,
      cells: [
        {
          value:
            '使用步骤：1) 在本表 A 列写照片标签（如第 3 行的「照片 01」）；2) 将图片粘贴在标签下方 1~4 行内；3) 在「元器件库」表的「照片（点击看大图）」列插入指向该 A 列单元格的工作表超链接（如 \'照片大图\'!A3）。多个元件可指向同一张照片，系统将自动去重入库。无需导入图片时可忽略本表。',
          style: STYLE_GUIDE_TEXT,
        },
      ],
    },
    {
      height: 24,
      cells: [{ value: '照片 01', style: STYLE_BODY_TEXT_LEFT }],
    },
  ];

  // Sheet 3: 填写说明
  const guideCols: TemplateColSpec[] = [
    { width: 22 },
    { width: 14 },
    { width: 56 },
    { width: 34 },
  ];
  const guideMerges: string[] = ['A1:D1', 'A16:D16', 'A17:D17', 'A18:D18', 'A19:D19', 'A20:D20', 'A21:D21'];
  const guideRows: TemplateRowSpec[] = [
    {
      height: 28,
      cells: [
        { value: 'PartVault 元器件 Excel 导入模板使用说明', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
      ],
    },
    {
      height: 24,
      cells: [
        { value: '列名', style: STYLE_HEADER_OPT },
        { value: '是否必填', style: STYLE_HEADER_OPT },
        { value: '字段说明与解析规则', style: STYLE_HEADER_OPT },
        { value: '填写示例', style: STYLE_HEADER_OPT },
      ],
    },
    ...[
      ['序号', '选填', '仅用于预览展示行号，不入库。', '1、2、3'],
      ['元件*', '必填', '元件品类或名称；与「型号/规格」至少填一项，两项都为空的行会被自动跳过。', 'DC-DC降压芯片、贴片电容、单排母'],
      ['型号/规格*', '必填', '完整器件型号或规格参数；也兼容在其中写「丝印 xxx」自动提取丝印。', 'LMR14030SDDAR、100nF X7R 50V ±10%'],
      ['厂商', '选填', '品牌或原厂名称；留空时系统会尝试按常见型号前缀自动推断。', 'Texas Instruments、STMicroelectronics、WCH'],
      ['封装', '选填', '器件封装；机械件可留空或填「-」。本列已设为文本格式以保留 0603 前导零。', 'SOIC-8、SOT-23、0603、直插、-'],
      ['丝印', '选填', '芯片表面丝印 Marking；留空时也会自动从「型号/规格」或「备注」中的「丝印 xxx」提取。', '14030、A19T'],
      ['分类（留空自动识别）', '选填', '填写下方「当前账号可用分类名称」中的名称；留空时按元件名称与型号自动归类。', powerCatName || '电源管理 (LDO / DC-DC / 充电)'],
      ['数量', '选填（默认 0）', '支持纯数字、数字+单位（个/条/套/包/盒/盘/卷/颗/支/根/米/片/组/只/粒/袋/块/板/节）、含「共N」表达式或定性文本。', '10、5条、每色10，共40、齐全'],
      ['库位', '选填', '物理存放位置（货架、抽屉、元件盒、电容包等）。兼容旧表合并的「位置/备注」列。', 'A-01、元件盒-B2、电容包'],
      ['备注', '选填', '补充说明；若包含「待确认 / 推定 / 未标注」会自动打上「待核实」标记；含「订单/标签」会影响图片类型。', '型号按丝印推定，待确认'],
      ['记录日期', '选填（默认当天）', '入库日期，支持 YYYY-MM-DD、YYYY/MM/DD 或 Excel 原生日期格式。', today],
      ['照片（点击看大图）', '选填', '插入指向「照片大图」表 A 列标签单元格的工作表超链接（如 \'照片大图\'!A3），自动提取标签下方内嵌图。', '查看大图（超链接到 \'照片大图\'!A3）'],
    ].map(([colName, req, desc, ex]) => ({
      height: 38,
      cells: [
        { value: colName, style: STYLE_BODY_TEXT_LEFT },
        { value: req, style: STYLE_BODY_TEXT_CENTER },
        { value: desc, style: STYLE_GUIDE_TEXT },
        { value: ex, style: STYLE_BODY_TEXT_LEFT },
      ],
    })),
    { height: 14, cells: [{ value: '', style: STYLE_PLAIN }] },
    {
      height: 26,
      cells: [
        { value: '导入注意事项', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
        { value: '', style: STYLE_GUIDE_SECTION },
      ],
    },
    ...[
      '1. 请保持第一行表头名称清晰（不要删掉表头行），并建议删除或替换「元器件库」中的【示例】行后再上传导入。',
      '2. 系统会按「元件名称 + 型号/规格 + 封装」检测库中是否已有重复元件，导入前可勾选跳过重复项，防止误重复入库。',
      '3. 上传后会先进入预览模式，可检查解析行数、自动分类、数量、丝印与照片匹配结果，确认无误后再点击「确认迁移导入」。',
      '4. 若你已有旧版 8 列双表文件（含「位置/备注」合并列），无需改动列结构，系统同样完全兼容。',
      '5. 请勿将包含元件数据的工作表改名为「填写说明」；主数据表建议保留名称「元器件库」，照片表保留名称「照片大图」。',
    ].map((tip) => ({
      height: 24,
      cells: [
        { value: tip, style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
      ],
    })),
  ];

  // Append live category list for this user account
  const catNameById = new Map(userCats.map((c) => [c.id, c.name]));
  const catSectionRow = guideRows.length + 2; // 1-based row after blank spacer
  guideRows.push({ height: 14, cells: [{ value: '', style: STYLE_PLAIN }] });
  guideMerges.push(`A${catSectionRow}:D${catSectionRow}`);
  guideRows.push({
    height: 26,
    cells: [
      { value: '当前账号可用分类名称一览（可直接复制到「分类」列）', style: STYLE_GUIDE_SECTION },
      { value: '', style: STYLE_GUIDE_SECTION },
      { value: '', style: STYLE_GUIDE_SECTION },
      { value: '', style: STYLE_GUIDE_SECTION },
    ],
  });
  guideRows.push({
    height: 24,
    cells: [
      { value: '分类名称', style: STYLE_HEADER_OPT },
      { value: '层级', style: STYLE_HEADER_OPT },
      { value: '所属一级分类', style: STYLE_HEADER_OPT },
      { value: '默认需要数据手册', style: STYLE_HEADER_OPT },
    ],
  });

  if (userCats.length === 0) {
    const emptyCatRow = guideRows.length + 1;
    guideMerges.push(`A${emptyCatRow}:D${emptyCatRow}`);
    guideRows.push({
      height: 22,
      cells: [
        { value: '（当前账号暂无预设分类，导入时可留空分类列）', style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
        { value: '', style: STYLE_GUIDE_TEXT },
      ],
    });
  } else {
    for (const c of userCats) {
      const parentName = c.parent_id ? (catNameById.get(c.parent_id) ?? '') : '—';
      guideRows.push({
        height: 22,
        cells: [
          { value: c.name, style: STYLE_BODY_TEXT_LEFT },
          { value: c.parent_id ? '二级分类' : '一级主分类', style: STYLE_BODY_TEXT_CENTER },
          { value: parentName, style: STYLE_BODY_TEXT_LEFT },
          { value: c.default_needs_datasheet ? '需要' : '免手册', style: STYLE_BODY_TEXT_CENTER },
        ],
      });
    }
  }

  const sheet1Xml = buildWorksheetXml(mainRows, mainCols, sst, { tabSelected: true, freezeTopRow: true });
  const sheet2Xml = buildWorksheetXml(photoRows, photoCols, sst, { freezeTopRow: false });
  const sheet3Xml = buildWorksheetXml(guideRows, guideCols, sst, { freezeTopRow: false, merges: guideMerges });

  const zip = new JSZip();
  const fileOpts = { createFolders: false };
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`,
    fileOpts,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    fileOpts,
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <bookViews>
    <workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000"/>
  </bookViews>
  <sheets>
    <sheet name="元器件库" sheetId="1" r:id="rId1"/>
    <sheet name="照片大图" sheetId="2" r:id="rId2"/>
    <sheet name="填写说明" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`,
    fileOpts,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
    fileOpts,
  );
  zip.file('xl/styles.xml', buildStylesXml(), fileOpts);
  zip.file('xl/sharedStrings.xml', sst.toXml(), fileOpts);
  zip.file('xl/worksheets/sheet1.xml', sheet1Xml, fileOpts);
  zip.file('xl/worksheets/sheet2.xml', sheet2Xml, fileOpts);
  zip.file('xl/worksheets/sheet3.xml', sheet3Xml, fileOpts);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
