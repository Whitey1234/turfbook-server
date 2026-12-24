import { Router } from 'express';
import { z } from 'zod';
import { getDb, asId } from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/auth.js';
import { expireStalePendingBookings } from '../services/booking.js';
const router = Router();
const turfInput = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().min(10).max(3000),
  location: z.string().min(2),
  address: z.string().min(5),
  images: z.array(z.string().url()).default([]),
  facilities: z.array(z.string()).default([]),
  pricePerHour: z.number().positive(),
  openingTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  closingTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  availableDays: z.array(z.number().int().min(0).max(6)).default([0, 1, 2, 3, 4, 5, 6]),
  isActive: z.boolean().optional(),
});
router.get('/', async (req, res) => {
  const c = getDb().collection('turfs'),
    page = Math.max(1, Number(req.query.page) || 1),
    limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12)),
    filter = { isActive: true };
  if (req.query.search) filter.name = { $regex: String(req.query.search), $options: 'i' };
  if (req.query.location)
    filter.location = { $regex: String(req.query.location), $options: 'i' };
  if (req.query.minPrice || req.query.maxPrice)
    filter.pricePerHour = {
      ...(req.query.minPrice ? { $gte: Number(req.query.minPrice) } : {}),
      ...(req.query.maxPrice ? { $lte: Number(req.query.maxPrice) } : {}),
    };
  if (req.query.facilities)
    filter.facilities = { $all: String(req.query.facilities).split(',') };
  const sort =
    req.query.sort === 'price_asc'
      ? { pricePerHour: 1 }
      : req.query.sort === 'price_desc'
        ? { pricePerHour: -1 }
        : { createdAt: -1 };
  const [items, total] = await Promise.all([
    c
      .find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    c.countDocuments(filter),
  ]);
  for (const t of items) {
    const o = await getDb()
      .collection('users')
      .findOne({ _id: t.ownerId }, { projection: { name: 1, photoURL: 1 } });
    t.ownerId = o ? { name: o.name, photoURL: o.photoURL } : null;
  }
  res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
});
router.get('/:id/availability', async (req, res) => {
  const id = asId(req.params.id),
    turf = id && (await getDb().collection('turfs').findOne({ _id: id, isActive: true }));
  if (!turf) return res.status(404).json({ error: 'Turf not found' });
  const date = String(req.query.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    return res.status(400).json({ error: 'Use a valid date (YYYY-MM-DD)' });
  await expireStalePendingBookings({ turfId: id, bookingDate: date });
  const bookings = await getDb()
    .collection('bookings')
    .find(
      {
        turfId: id,
        bookingDate: date,
        bookingStatus: { $nin: ['Cancelled', 'Rejected'] },
      },
      { projection: { startTime: 1, endTime: 1 } }
    )
    .toArray();
  res.json({
    date,
    openingTime: turf.openingTime,
    closingTime: turf.closingTime,
    booked: bookings.map((b) => ({ startTime: b.startTime, endTime: b.endTime })),
  });
});
router.get('/:id', async (req, res) => {
  const id = asId(req.params.id),
    turf = id && (await getDb().collection('turfs').findOne({ _id: id, isActive: true }));
  if (!turf) return res.status(404).json({ error: 'Turf not found' });
  const o = await getDb()
    .collection('users')
    .findOne({ _id: turf.ownerId }, { projection: { name: 1, photoURL: 1 } });
  res.json({ turf: { ...turf, ownerId: o } });
});
router.get('/admin/all', requireAuth, allowRoles('Admin'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1),
    limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50)),
    filter = {};
  if (req.query.search) filter.name = { $regex: String(req.query.search), $options: 'i' };
  if (req.query.active === 'true') filter.isActive = true;
  if (req.query.active === 'false') filter.isActive = false;
  const c = getDb().collection('turfs'),
    [items, total] = await Promise.all([
      c
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      c.countDocuments(filter),
    ]);
  res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
});
router.post('/', requireAuth, allowRoles('Turf Owner', 'Admin'), async (req, res) => {
  const data = turfInput.safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: data.error.flatten() });
  const turf = {
    ...data.data,
    ownerId: asId(req.user.id),
    isActive: data.data.isActive ?? true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const r = await getDb().collection('turfs').insertOne(turf);
  res.status(201).json({ turf: { ...turf, _id: r.insertedId } });
});
router.patch('/:id', requireAuth, allowRoles('Turf Owner', 'Admin'), async (req, res) => {
  const data = turfInput.partial().safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: data.error.flatten() });
  const id = asId(req.params.id),
    c = getDb().collection('turfs'),
    turf = id && (await c.findOne({ _id: id }));
  if (!turf) return res.status(404).json({ error: 'Turf not found' });
  if (req.user.role !== 'Admin' && turf.ownerId.toString() !== req.user.id)
    return res.status(403).json({ error: 'You do not own this turf' });
  await c.updateOne({ _id: id }, { $set: { ...data.data, updatedAt: new Date() } });
  res.json({ turf: { ...turf, ...data.data, updatedAt: new Date() } });
});
router.delete(
  '/:id',
  requireAuth,
  allowRoles('Turf Owner', 'Admin'),
  async (req, res) => {
    const id = asId(req.params.id),
      c = getDb().collection('turfs'),
      turf = id && (await c.findOne({ _id: id }));
    if (!turf) return res.status(404).json({ error: 'Turf not found' });
    if (req.user.role !== 'Admin' && turf.ownerId.toString() !== req.user.id)
      return res.status(403).json({ error: 'You do not own this turf' });
    await c.deleteOne({ _id: id });
    res.json({ ok: true });
  }
);
router.get(
  '/owner/mine',
  requireAuth,
  allowRoles('Turf Owner', 'Admin'),
  async (req, res) =>
    res.json({
      items: await getDb()
        .collection('turfs')
        .find(req.user.role === 'Admin' ? {} : { ownerId: asId(req.user.id) })
        .sort({ createdAt: -1 })
        .toArray(),
    })
);
export default router;
