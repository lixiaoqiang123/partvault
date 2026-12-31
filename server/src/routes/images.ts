import { Router } from 'express';
import type { AuthService } from '../services/auth.js';
import type { ImageService } from '../services/images.js';

export function createImagesRouter(auth: AuthService, images: ImageService): Router {
  const router = Router();

  router.get('/:id/file', auth.requireAuth(), (req, res) => {
    const resolved = images.resolveFile(req.actor!.userId, String(req.params.id));
    if (!resolved) {
      res.status(404).json({ error: '图片文件不存在' });
      return;
    }
    res.setHeader('Content-Type', resolved.image.mimeType);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Vary', 'Cookie, Authorization');
    res.sendFile(resolved.filePath);
  });

  router.delete('/:id', auth.requireAuth({ write: true }), (req, res) => {
    try {
      images.delete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
