import { Router } from 'express';
import {
  datasheetNoteCreateSchema,
  datasheetNoteUpdateSchema,
  datasheetUpdateSchema,
} from '@partvault/shared';
import type { AuthService } from '../services/auth.js';
import type { DatasheetService } from '../services/datasheets.js';

export function createDatasheetsRouter(auth: AuthService, datasheets: DatasheetService): Router {
  const router = Router();

  router.get('/:id', auth.requireAuth(), (req, res) => {
    const ds = datasheets.getById(req.actor!.userId, String(req.params.id));
    if (!ds) {
      res.status(404).json({ error: '数据手册不存在' });
      return;
    }
    res.json(ds);
  });

  router.get('/:id/file', auth.requireAuth(), (req, res) => {
    const resolved = datasheets.resolveFile(req.actor!.userId, String(req.params.id));
    if (!resolved) {
      res.status(404).json({ error: '数据手册文件不存在' });
      return;
    }
    const download = req.query.download === '1' || req.query.download === 'true';
    const encodedName = encodeURIComponent(resolved.datasheet.fileName);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${download ? 'attachment' : 'inline'}; filename="datasheet.pdf"; filename*=UTF-8''${encodedName}`,
    );
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Vary', 'Cookie, Authorization');
    res.sendFile(resolved.filePath);
  });

  router.patch('/:id', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = datasheetUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      const updated = datasheets.update(String(req.params.id), parsed.data, req.actor!);
      res.json(updated);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/:id', auth.requireAuth({ write: true }), (req, res) => {
    try {
      datasheets.softDelete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Page Bookmarks & Reading Notes ----

  router.get('/:id/notes', auth.requireAuth(), (req, res) => {
    res.json({ items: datasheets.listNotes(req.actor!.userId, String(req.params.id)) });
  });

  router.post('/:id/notes', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = datasheetNoteCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '书签/笔记参数无效' });
      return;
    }
    try {
      const created = datasheets.createNote(String(req.params.id), parsed.data, req.actor!);
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/notes/:noteId', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = datasheetNoteUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }
    try {
      const updated = datasheets.updateNote(String(req.params.noteId), parsed.data, req.actor!);
      res.json(updated);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/notes/:noteId', auth.requireAuth({ write: true }), (req, res) => {
    try {
      datasheets.deleteNote(String(req.params.noteId), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
