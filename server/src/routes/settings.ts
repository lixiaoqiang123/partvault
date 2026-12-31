import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { officialDomainCreateSchema } from '@partvault/shared';
import type { AppConfig } from '../config.js';
import type { AuthService } from '../services/auth.js';
import type { DatasheetService } from '../services/datasheets.js';
import type { ExcelImportService } from '../services/excel-import.js';

export function createSettingsRouter(
  auth: AuthService,
  datasheets: DatasheetService,
  excelImport: ExcelImportService,
  config: AppConfig,
): Router {
  const router = Router();
  const excelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxExcelBytes } });

  router.get('/domains', auth.requireAuth(), (req, res) => {
    res.json({ items: datasheets.listOfficialDomains(req.actor!.userId) });
  });

  router.post('/domains', auth.requireAuth({ webOnly: true }), (req, res) => {
    const parsed = officialDomainCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      res.status(201).json(datasheets.addOfficialDomain(parsed.data, req.actor!));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/domains/:id', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      datasheets.deleteOfficialDomain(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get('/skill', auth.requireAuth(), (_req, res) => {
    let content = '# PartVault Agent Skill\n\n未找到 SKILL.md 文件。';
    if (fs.existsSync(config.skillFilePath)) {
      content = fs.readFileSync(config.skillFilePath, 'utf8');
    }
    res.json({ content });
  });

  // ---- Built-in Excel (.xlsx) Migration Importer ----

  router.post('/excel-import/preview', auth.requireAuth({ webOnly: true }), excelUpload.single('file'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '请上传 .xlsx 文件' });
      return;
    }
    try {
      const preview = await excelImport.preview(req.actor!.userId, req.file.buffer);
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/excel-import/commit', auth.requireAuth({ webOnly: true }), excelUpload.single('file'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '请上传 .xlsx 文件' });
      return;
    }
    const skipDuplicates = req.body?.skipDuplicates !== 'false';
    try {
      const result = await excelImport.commit(req.file.buffer, { skipDuplicates }, req.actor!);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
