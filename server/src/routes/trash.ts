import { Router } from 'express';
import type { AuthService } from '../services/auth.js';
import type { ComponentService } from '../services/components.js';
import type { DatasheetService } from '../services/datasheets.js';

export function createTrashRouter(
  auth: AuthService,
  components: ComponentService,
  datasheets: DatasheetService,
): Router {
  const router = Router();

  router.get('/', auth.requireAuth({ webOnly: true }), (req, res) => {
    res.json({
      components: components.listDeleted(req.actor!.userId),
      datasheets: datasheets.listDeleted(req.actor!.userId),
    });
  });

  router.post('/components/:id/restore', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      res.json(components.restore(String(req.params.id), req.actor!));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/components/:id', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      components.permanentDelete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post('/datasheets/:id/restore', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      res.json(datasheets.restore(String(req.params.id), req.actor!));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/datasheets/:id', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      datasheets.permanentDelete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
