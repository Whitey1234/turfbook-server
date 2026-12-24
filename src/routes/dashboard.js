import { Router } from 'express';
import { getDb, asId } from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/auth.js';
const router = Router();
router.use(requireAuth);
router.get('/admin', allowRoles('Admin'), async (req, res) => {
  const d = getDb(),
    u = d.collection('users'),
    t = d.collection('turfs'),
    b = d.collection('bookings'),
    p = d.collection('payments');
  const [
    users,
    customers,
    owners,
    turfs,
    bookings,
    revenue,
    pending,
    recentBookings,
    recentPayments,
  ] = await Promise.all([
    u.countDocuments(),
    u.countDocuments({ role: 'Customer' }),
    u.countDocuments({ role: 'Turf Owner' }),
    t.countDocuments(),
    b.countDocuments(),
    p
      .aggregate([
        { $match: { paymentStatus: 'Paid' } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ])
      .toArray(),
    b.countDocuments({ bookingStatus: 'Pending' }),
    b.find().sort({ createdAt: -1 }).limit(8).toArray(),
    p.find().sort({ createdAt: -1 }).limit(8).toArray(),
  ]);
  res.json({
    stats: {
      users,
      customers,
      owners,
      turfs,
      bookings,
      revenue: revenue[0]?.total || 0,
      pending,
    },
    recentBookings,
    recentPayments,
  });
});
router.get('/owner', allowRoles('Turf Owner'), async (req, res) => {
  const d = getDb(),
    ownerId = asId(req.user.id),
    t = d.collection('turfs'),
    b = d.collection('bookings'),
    p = d.collection('payments');
  const [turfs, bookings, pending, approved, completed, revenue, recentBookings] =
    await Promise.all([
      t.countDocuments({ ownerId }),
      b.countDocuments({ ownerId }),
      b.countDocuments({ ownerId, bookingStatus: 'Pending' }),
      b.countDocuments({ ownerId, bookingStatus: 'Approved' }),
      b.countDocuments({ ownerId, bookingStatus: 'Completed' }),
      p
        .aggregate([
          { $match: { ownerId, paymentStatus: 'Paid' } },
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ])
        .toArray(),
      b.find({ ownerId }).sort({ createdAt: -1 }).limit(8).toArray(),
    ]);
  res.json({
    stats: {
      turfs,
      bookings,
      pending,
      approved,
      completed,
      revenue: revenue[0]?.total || 0,
    },
    recentBookings,
  });
});
router.get('/customer', allowRoles('Customer'), async (req, res) => {
  const b = getDb().collection('bookings'),
    customerId = asId(req.user.id);
  const [total, pending, paid, completed, cancelled, recentBookings] = await Promise.all([
    b.countDocuments({ customerId }),
    b.countDocuments({ customerId, bookingStatus: 'Pending' }),
    b.countDocuments({ customerId, paymentStatus: 'Paid' }),
    b.countDocuments({ customerId, bookingStatus: 'Completed' }),
    b.countDocuments({ customerId, bookingStatus: 'Cancelled' }),
    b.find({ customerId }).sort({ createdAt: -1 }).limit(8).toArray(),
  ]);
  res.json({ stats: { total, pending, paid, completed, cancelled }, recentBookings });
});
export default router;
