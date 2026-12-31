import { Router } from 'express';
import type { AuditService } from '../services/audit.js';
import type { AuthService } from '../services/auth.js';

export function createAuditRouter(auth: AuthService, audit: AuditService): Router {
  const router = Router();

  router.get('/', auth.requireAuth(), (req, res) => {
    const actorType = typeof req.query.actorType === 'string' ? req.query.actorType : undefined;
    const entityType = typeof req.query.entityType === 'string' ? req.query.entityType : undefined;
    const entityId = typeof req.query.entityId === 'string' ? req.query.entityId : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const offset = req.query.offset ? Number(req.query.offset) : undefined;
    res.json(audit.list(req.actor!.userId, { actorType, entityType, entityId, q, limit, offset }));
  });

  router.post('/:id/rollback', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      const log = audit.rollback(String(req.params.id), req.actor!);
      res.json({ ok: true, log });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
