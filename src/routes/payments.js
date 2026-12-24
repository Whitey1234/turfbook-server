import { Router } from 'express';
import crypto from 'node:crypto';
import axios from 'axios';
import { z } from 'zod';
import { getDb, asId } from '../config/db.js';
import { requireAuth, allowRoles } from '../middleware/auth.js';
import { verifyAndSettle } from '../services/payment.js';
const router = Router();
router.post('/initiate', requireAuth, allowRoles('Customer'), async (req, res) => {
  const parsed = z.object({ bookingId: z.string().length(24) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const db = getDb(),
    booking = await db
      .collection('bookings')
      .findOne({ _id: asId(parsed.data.bookingId), customerId: asId(req.user.id) });
  if (!booking) return res.status(404).json({ error: 'Booking not found' });
  if (booking.paymentStatus === 'Paid' || booking.bookingStatus === 'Cancelled')
    return res.status(409).json({ error: 'Booking cannot be paid' });
  const { SSLCOMMERZ_STORE_ID, SSLCOMMERZ_STORE_PASSWORD, CLIENT_URL } = process.env;
  if (!SSLCOMMERZ_STORE_ID || !SSLCOMMERZ_STORE_PASSWORD)
    return res
      .status(503)
      .json({ error: 'SSLCommerz sandbox credentials are not configured' });
  const transactionId = `TB-${crypto.randomUUID()}`,
    payment = {
      bookingId: booking._id,
      customerId: booking.customerId,
      ownerId: booking.ownerId,
      transactionId,
      amount: booking.totalAmount,
      currency: 'BDT',
      paymentStatus: 'Initiated',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  const pr = await db.collection('payments').insertOne(payment);
  payment._id = pr.insertedId;
  await db
    .collection('bookings')
    .updateOne(
      { _id: booking._id },
      {
        $set: { paymentStatus: 'Pending', paymentId: payment._id, updatedAt: new Date() },
      }
    );
  const base = 'https://sandbox.sslcommerz.com';
  const form = new URLSearchParams({
    store_id: SSLCOMMERZ_STORE_ID,
    store_passwd: SSLCOMMERZ_STORE_PASSWORD,
    total_amount: String(payment.amount),
    currency: 'BDT',
    tran_id: transactionId,
    success_url: `${CLIENT_URL}/payment/result?state=success`,
    fail_url: `${CLIENT_URL}/payment/result?state=failed`,
    cancel_url: `${CLIENT_URL}/payment/result?state=cancelled`,
    ipn_url: `${process.env.API_PUBLIC_URL || 'http://localhost:4000'}/api/payments/ipn`,
    cus_name: req.user.name,
    cus_email: req.user.email,
    cus_add1: 'Bangladesh',
    cus_city: 'Dhaka',
    cus_country: 'Bangladesh',
    cus_phone: '01700000000',
    shipping_method: 'NO',
    product_name: 'Turf booking',
    product_category: 'Sports',
    product_profile: 'non-physical-goods',
  });
  const response = await axios.post(`${base}/gwprocess/v4/api.php`, form, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 15000,
  });
  if (response.data.status !== 'SUCCESS' || !response.data.GatewayPageURL)
    return res
      .status(502)
      .json({ error: 'Payment gateway did not create a checkout session' });
  res.json({
    paymentId: payment._id.toString(),
    checkoutUrl: response.data.GatewayPageURL,
  });
});
router.post('/success', async (req, res) => {
  try {
    const payment = await verifyAndSettle(req.body.tran_id, req.body);
    res.json({ ok: true, paymentId: payment.id });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});
router.post('/ipn', async (req, res) => {
  try {
    await verifyAndSettle(req.body.tran_id, req.body);
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
});
router.post('/fail', async (req, res) => {
  const transactionId = z.string().min(8).safeParse(req.body.tran_id);
  if (!transactionId.success)
    return res.status(400).json({ error: 'Invalid transaction ID' });
  const db = getDb(),
    payment = await db
      .collection('payments')
      .findOneAndUpdate(
        { transactionId: transactionId.data, paymentStatus: 'Initiated' },
        {
          $set: {
            paymentStatus: 'Failed',
            gatewayResponse: req.body,
            updatedAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      );
  if (payment)
    await db
      .collection('bookings')
      .updateOne(
        { _id: payment.bookingId, paymentStatus: 'Pending' },
        { $set: { paymentStatus: 'Failed', updatedAt: new Date() } }
      );
  res.json({ ok: true });
});
router.post('/cancel', async (req, res) => {
  const transactionId = z.string().min(8).safeParse(req.body.tran_id);
  if (!transactionId.success)
    return res.status(400).json({ error: 'Invalid transaction ID' });
  const db = getDb(),
    payment = await db
      .collection('payments')
      .findOneAndUpdate(
        { transactionId: transactionId.data, paymentStatus: 'Initiated' },
        {
          $set: {
            paymentStatus: 'Cancelled',
            gatewayResponse: req.body,
            updatedAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      );
  if (payment)
    await db
      .collection('bookings')
      .updateOne(
        { _id: payment.bookingId, paymentStatus: 'Pending' },
        { $set: { paymentStatus: 'Unpaid', paymentId: null, updatedAt: new Date() } }
      );
  res.json({ ok: true });
});
router.get('/', requireAuth, async (req, res) => {
  const filter =
    req.user.role === 'Admin'
      ? {}
      : req.user.role === 'Turf Owner'
        ? { ownerId: asId(req.user.id) }
        : { customerId: asId(req.user.id) };
  res.json({
    items: await getDb()
      .collection('payments')
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray(),
  });
});
router.get('/:id', requireAuth, async (req, res) => {
  const payment = await getDb()
    .collection('payments')
    .findOne({ _id: asId(req.params.id) });
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  if (
    req.user.role !== 'Admin' &&
    payment.customerId.toString() !== req.user.id &&
    payment.ownerId.toString() !== req.user.id
  )
    return res.status(403).json({ error: 'Not allowed' });
  res.json({ payment });
});
export default router;
