import { Router } from 'express';
import multer from 'multer';
import {
  componentCreateSchema,
  componentUpdateSchema,
  datasheetFetchUrlSchema,
  DOC_TYPES,
  IMAGE_KINDS,
  stockAdjustSchema,
  type DocType,
  type ImageKind,
} from '@partvault/shared';
import type { AppConfig } from '../config.js';
import { HttpError } from '../errors.js';
import type { AuthService } from '../services/auth.js';
import type { ComponentService } from '../services/components.js';
import type { DatasheetService } from '../services/datasheets.js';
import type { ImageService } from '../services/images.js';

export function createComponentsRouter(
  auth: AuthService,
  components: ComponentService,
  datasheets: DatasheetService,
  images: ImageService,
  config: AppConfig,
): Router {
  const router = Router();
  const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxDatasheetBytes } });
  const imgUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxImageBytes } });

  router.get('/summary', auth.requireAuth(), (req, res) => {
    res.json(components.getSummary(req.actor!.userId));
  });

  router.get('/facets', auth.requireAuth(), (req, res) => {
    res.json(components.getFacets(req.actor!.userId));
  });

  router.get('/', auth.requireAuth(), (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const categoryId = typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined;
    const packageType = typeof req.query.packageType === 'string' ? req.query.packageType : undefined;
    const location = typeof req.query.location === 'string' ? req.query.location : undefined;
    const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
    const specKey = typeof req.query.specKey === 'string' ? req.query.specKey : undefined;
    const specValue = typeof req.query.specValue === 'string' ? req.query.specValue : undefined;
    const lowStockOnly = req.query.lowStockOnly === 'true' || req.query.lowStockOnly === '1';
    const missingDatasheetOnly = req.query.missingDatasheetOnly === 'true' || req.query.missingDatasheetOnly === '1';
    const needsVerificationOnly = req.query.needsVerificationOnly === 'true' || req.query.needsVerificationOnly === '1';
    const sortBy = typeof req.query.sortBy === 'string' ? (req.query.sortBy as 'updated' | 'created' | 'name' | 'quantity_asc' | 'quantity_desc') : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const offset = req.query.offset ? Number(req.query.offset) : undefined;

    res.json(
      components.list(req.actor!.userId, {
        q,
        categoryId,
        packageType,
        location,
        tag,
        specKey,
        specValue,
        lowStockOnly,
        missingDatasheetOnly,
        needsVerificationOnly,
        sortBy,
        limit,
        offset,
      }),
    );
  });

  router.get('/:id', auth.requireAuth(), (req, res) => {
    const detail = components.getDetail(req.actor!.userId, String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: '元件不存在' });
      return;
    }
    res.json(detail);
  });

  router.post('/', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = componentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数校验失败' });
      return;
    }
    try {
      const created = components.create(parsed.data, req.actor!);
      res.status(201).json(created);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/:id', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = componentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数校验失败' });
      return;
    }
    try {
      const updated = components.update(String(req.params.id), parsed.data, req.actor!);
      res.json(updated);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/:id/stock', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = stockAdjustSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '库存调整参数无效' });
      return;
    }
    try {
      const updated = components.adjustStock(String(req.params.id), parsed.data, req.actor!);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/:id', auth.requireAuth({ write: true }), (req, res) => {
    try {
      components.softDelete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Component Datasheets ----

  router.get('/:id/datasheets', auth.requireAuth(), (req, res) => {
    res.json({ items: datasheets.listByComponent(req.actor!.userId, String(req.params.id)) });
  });

  router.post('/:id/datasheets/upload', auth.requireAuth({ write: true }), pdfUpload.single('file'), (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '请上传 PDF 文件（字段名 file）' });
      return;
    }
    const rawDocType = String(req.body.docType || 'datasheet');
    const docType: DocType = (DOC_TYPES as readonly string[]).includes(rawDocType) ? (rawDocType as DocType) : 'datasheet';
    const isPrimary = req.body.isPrimary === 'true' || req.body.isPrimary === '1' ? true : req.body.isPrimary === 'false' ? false : undefined;
    const sourceUrl = typeof req.body.sourceUrl === 'string' && req.body.sourceUrl.trim() ? req.body.sourceUrl.trim() : null;

    // Fix UTF-8 filename mangling from multipart headers
    const originalName = decodeMultipartFilename(req.file.originalname);

    try {
      const created = datasheets.attachBuffer(
        {
          componentId: String(req.params.id),
          buffer: req.file.buffer,
          fileName: originalName,
          title: typeof req.body.title === 'string' ? req.body.title : undefined,
          docType,
          version: typeof req.body.version === 'string' ? req.body.version : '',
          isPrimary,
          sourceUrl,
        },
        req.actor!,
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/:id/datasheets/fetch-url', auth.requireAuth({ write: true }), async (req, res) => {
    const parsed = datasheetFetchUrlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'URL 参数无效' });
      return;
    }
    try {
      const created = await datasheets.fetchFromUrl(
        {
          componentId: String(req.params.id),
          ...parsed.data,
        },
        req.actor!,
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Component Images ----

  router.get('/:id/images', auth.requireAuth(), (req, res) => {
    res.json({ items: images.listByComponent(req.actor!.userId, String(req.params.id)) });
  });

  router.post('/:id/images', auth.requireAuth({ write: true }), imgUpload.single('file'), (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '请上传图片文件（字段名 file）' });
      return;
    }
    const rawKind = String(req.body.kind || 'photo');
    const kind: ImageKind = (IMAGE_KINDS as readonly string[]).includes(rawKind) ? (rawKind as ImageKind) : 'photo';
    const caption = typeof req.body.caption === 'string' ? req.body.caption : '';
    const originalName = decodeMultipartFilename(req.file.originalname);

    try {
      const created = images.attachBuffer(
        {
          componentId: String(req.params.id),
          buffer: req.file.buffer,
          fileName: originalName,
          kind,
          caption,
        },
        req.actor!,
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/:id/images/fetch-url', auth.requireAuth({ write: true }), async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: '请提供图片 URL' });
      return;
    }
    const rawKind = String(req.body?.kind || 'photo');
    const kind: ImageKind = (IMAGE_KINDS as readonly string[]).includes(rawKind) ? (rawKind as ImageKind) : 'photo';
    const caption = typeof req.body?.caption === 'string' ? req.body.caption : '';
    try {
      const created = await images.fetchFromUrl(
        { componentId: String(req.params.id), url, kind, caption },
        req.actor!,
      );
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}

function decodeMultipartFilename(raw: string): string {
  try {
    // Multer decodes header filename as latin1 by default; recover UTF-8 when needed
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (decoded.includes('\ufffd')) return raw;
    return decoded;
  } catch {
    return raw;
  }
}
