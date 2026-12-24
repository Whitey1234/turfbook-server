import { Router } from 'express';
import { z } from 'zod';
import { getDb, asId } from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/auth.js';
import {
  createBooking,
  rescheduleBooking,
  expireStalePendingBookings,
} from '../services/booking.js';
const router = Router();
router.use(requireAuth);

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM time');
const slotSchema = z.object({
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date'),
  startTime: time,
  endTime: time,
});

router.post('/', allowRoles('Customer'), async (req, res) => {
  const input = slotSchema.extend({ turfId: z.string().length(24) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.flatten() });
  const booking = await createBooking({ customerId: req.user.id, ...input.data });
  res.status(201).json({ booking });
});
router.get('/', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1),
    limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const filter =
    req.user.role === 'Admin'
      ? {}
      : req.user.role === 'Turf Owner'
        ? { ownerId: asId(req.user.id) }
        : { customerId: asId(req.user.id) };
  if (req.query.status) filter.bookingStatus = req.query.status;
  await expireStalePendingBookings();
  const c = getDb().collection('bookings'),
    [items, total] = await Promise.all([
      c
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      c.countDocuments(filter),
    ]);
  for (const b of items) {
    b.turfId = await getDb()
      .collection('turfs')
      .findOne({ _id: b.turfId }, { projection: { name: 1, location: 1, images: 1 } });
    b.customerId = await getDb()
      .collection('users')
      .findOne({ _id: b.customerId }, { projection: { name: 1, email: 1 } });
  }
  res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
});
router.get('/:id', async (req, res) => {
  const booking = await getDb()
    .collection('bookings')
    .findOne({ _id: asId(req.params.id) });
  if (!booking) return res.status(404).json({ error: 'Booking not found' });
  if (
    req.user.role !== 'Admin' &&
    booking.customerId.toString() !== req.user.id &&
    booking.ownerId.toString() !== req.user.id
  )
    return res.status(403).json({ error: 'Not allowed' });
  booking.turfId = await getDb().collection('turfs').findOne({ _id: booking.turfId });
  booking.customerId = await getDb()
    .collection('users')
    .findOne({ _id: booking.customerId }, { projection: { name: 1, email: 1 } });
  res.json({ booking });
});
router.patch('/:id/status', allowRoles('Turf Owner', 'Admin'), async (req, res) => {
  const parsed = z
    .object({ status: z.enum(['Approved', 'Rejected', 'Completed']) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const c = getDb().collection('bookings'),
    booking = await c.findOne({ _id: asId(req.params.id) });
  if (!booking) return res.status(404).json({ error: 'Booking not found' });
  if (req.user.role !== 'Admin' && booking.ownerId.toString() !== req.user.id)
    return res.status(403).json({ error: 'Not your booking' });
  const next = parsed.data.status,
    valid =
      (booking.bookingStatus === 'Paid' && ['Approved', 'Rejected'].includes(next)) ||
      (booking.bookingStatus === 'Approved' && next === 'Completed');
  if (!valid)
    return res
      .status(409)
      .json({ error: `Cannot change ${booking.bookingStatus} to ${next}` });
  await c.updateOne(
    { _id: booking._id, bookingStatus: booking.bookingStatus },
    { $set: { bookingStatus: next, updatedAt: new Date() } }
  );
  res.json({ booking: { ...booking, bookingStatus: next } });
});
router.patch('/:id/cancel', allowRoles('Customer'), async (req, res) => {
  const c = getDb().collection('bookings'),
    id = asId(req.params.id),
    booking = id && (await c.findOne({ _id: id }));
  if (!booking) return res.status(404).json({ error: 'Booking not found' });
  if (booking.customerId.toString() !== req.user.id)
    return res.status(403).json({ error: 'Not your booking' });
  if (!['Pending', 'Paid'].includes(booking.bookingStatus))
    return res.status(409).json({ error: 'This booking can no longer be cancelled' });
  await c.updateOne(
    { _id: id, bookingStatus: booking.bookingStatus },
    { $set: { bookingStatus: 'Cancelled', updatedAt: new Date() } }
  );
  res.json({ booking: { ...booking, bookingStatus: 'Cancelled' } });
});
// Customer changes the date/time of their own unpaid booking.
router.patch('/:id', allowRoles('Customer'), async (req, res) => {
  const input = slotSchema.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.flatten() });
  const booking = await rescheduleBooking({
    bookingId: req.params.id,
    customerId: req.user.id,
    ...input.data,
  });
  res.json({ booking });
});

// Customers may delete their own booking only while it is unpaid.
// Admin may delete any booking. Paid bookings are kept as payment history.
router.delete('/:id', allowRoles('Customer', 'Admin'), async (req, res) => {
  const c = getDb().collection('bookings');
  const id = asId(req.params.id);
  const booking = id && (await c.findOne({ _id: id }));
  if (!booking) return res.status(404).json({ error: 'Booking not found' });
  if (req.user.role === 'Customer') {
    if (booking.customerId.toString() !== req.user.id)
      return res.status(403).json({ error: 'Not your booking' });
    const deletable =
      booking.paymentStatus !== 'Paid' &&
      ['Pending', 'Cancelled'].includes(booking.bookingStatus);
    if (!deletable)
      return res
        .status(409)
        .json({ error: 'Paid bookings cannot be deleted, cancel instead' });
  }
  await c.deleteOne({ _id: id });
  res.json({ ok: true });
});
export default router;
