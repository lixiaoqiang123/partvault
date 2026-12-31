import { Router } from 'express';
import { categoryCreateSchema, categoryUpdateSchema } from '@partvault/shared';
import type { AuthService } from '../services/auth.js';
import type { CategoryService } from '../services/categories.js';

export function createCategoriesRouter(auth: AuthService, categories: CategoryService): Router {
  const router = Router();

  router.get('/', auth.requireAuth(), (req, res) => {
    res.json({ items: categories.list(req.actor!.userId) });
  });

  router.post('/', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = categoryCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      res.status(201).json(categories.create(parsed.data, req.actor!));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.patch('/:id', auth.requireAuth({ write: true }), (req, res) => {
    const parsed = categoryUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数错误' });
      return;
    }
    try {
      res.json(categories.update(String(req.params.id), parsed.data, req.actor!));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.delete('/:id', auth.requireAuth({ webOnly: true }), (req, res) => {
    try {
      categories.delete(String(req.params.id), req.actor!);
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
