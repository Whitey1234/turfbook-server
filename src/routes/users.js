import { Router } from 'express';
import { z } from 'zod';
import { getDb, asId } from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/auth.js';
const router = Router();
router.use(requireAuth, allowRoles('Admin'));
router.get('/', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1),
    limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20)),
    filter = {};
  if (req.query.role) filter.role = req.query.role;
  if (req.query.status === 'blocked') filter.isBlocked = true;
  if (req.query.status === 'active') filter.isBlocked = false;
  if (req.query.search)
    filter.$or = [
      { name: { $regex: String(req.query.search), $options: 'i' } },
      { email: { $regex: String(req.query.search), $options: 'i' } },
    ];
  const c = getDb().collection('users'),
    [items, total] = await Promise.all([
      c
        .find(filter, { projection: { passwordHash: 0 } })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      c.countDocuments(filter),
    ]);
  res.json({
    items: items.map((u) => ({ ...u, id: u._id.toString() })),
    page,
    limit,
    total,
    pages: Math.ceil(total / limit),
  });
});
router.get('/:id', async (req, res) => {
  const user = await getDb()
    .collection('users')
    .findOne({ _id: asId(req.params.id) }, { projection: { passwordHash: 0 } });
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user: { ...user, id: user._id.toString() } });
});
router.patch('/:id/role', async (req, res) => {
  const input = z
    .object({ role: z.enum(['Admin', 'Turf Owner', 'Customer']) })
    .safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.flatten() });
  const id = asId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  if (req.params.id === req.user.id)
    return res.status(409).json({ error: 'You cannot change your own role' });
  const c = getDb().collection('users'),
    current = await c.findOne({ _id: id });
  if (!current) return res.status(404).json({ error: 'User not found' });
  if (
    current.role === 'Admin' &&
    input.data.role !== 'Admin' &&
    (await c.countDocuments({ role: 'Admin', isBlocked: false })) <= 1
  )
    return res.status(409).json({ error: 'Cannot remove the last active Admin' });
  const r = await c.findOneAndUpdate(
    { _id: id },
    { $set: { role: input.data.role, updatedAt: new Date() } },
    { returnDocument: 'after', projection: { passwordHash: 0 } }
  );
  res.json({ user: { ...r, id: r._id.toString() } });
});
router.patch('/:id/block', async (req, res) => {
  const id = asId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  if (req.params.id === req.user.id)
    return res.status(409).json({ error: 'You cannot block yourself' });
  const c = getDb().collection('users'),
    current = await c.findOne({ _id: id });
  if (!current) return res.status(404).json({ error: 'User not found' });
  if (
    current.role === 'Admin' &&
    (await c.countDocuments({ role: 'Admin', isBlocked: false })) <= 1
  )
    return res.status(409).json({ error: 'Cannot block the last active Admin' });
  const r = await c.findOneAndUpdate(
    { _id: id },
    { $set: { isBlocked: true, updatedAt: new Date() } },
    { returnDocument: 'after', projection: { passwordHash: 0 } }
  );
  res.json({ user: { ...r, id: r._id.toString() } });
});
router.patch('/:id/unblock', async (req, res) => {
  const r = await getDb()
    .collection('users')
    .findOneAndUpdate(
      { _id: asId(req.params.id) },
      { $set: { isBlocked: false, updatedAt: new Date() } },
      { returnDocument: 'after', projection: { passwordHash: 0 } }
    );
  if (!r) return res.status(404).json({ error: 'User not found' });
  res.json({ user: { ...r, id: r._id.toString() } });
});
export default router;
