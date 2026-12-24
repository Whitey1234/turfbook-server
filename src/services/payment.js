import axios from 'axios';
import { getDb } from '../config/db.js';
const apiBase = () => 'https://sandbox.sslcommerz.com';
export function gatewayMatches(payment, result) {
  const amount = Number(result?.amount);
  return (
    result?.tran_id === payment.transactionId &&
    Number.isFinite(amount) &&
    Math.abs(amount - payment.amount) < 0.01 &&
    result?.currency === 'BDT' &&
    ['VALID', 'VALIDATED'].includes(result?.status)
  );
}
export async function verifyAndSettle(transactionId, callbackData = {}) {
  const db = getDb(),
    payment = await db.collection('payments').findOne({ transactionId });
  if (!payment) throw Object.assign(new Error('Unknown transaction'), { status: 404 });
  if (payment.paymentStatus === 'Paid') return payment; // repeated callbacks are safe
  const { SSLCOMMERZ_STORE_ID: id, SSLCOMMERZ_STORE_PASSWORD: password } = process.env;
  if (!id || !password)
    throw Object.assign(new Error('SSLCommerz credentials are not configured'), {
      status: 503,
    });
  const response = await axios.get(`${apiBase()}/validator/api/validationserverAPI.php`, {
    params: {
      val_id: callbackData.val_id,
      store_id: id,
      store_passwd: password,
      format: 'json',
    },
    timeout: 10000,
  });
  const result = response.data;
  if (!gatewayMatches(payment, result))
    throw Object.assign(
      new Error('Gateway validation did not match the pending payment'),
      { status: 400 }
    );
  payment.paymentStatus = 'Paid';
  payment.gatewayResponse = result;
  payment.paidAt = new Date();
  const marked = await db
    .collection('payments')
    .updateOne(
      { _id: payment._id, paymentStatus: { $ne: 'Paid' } },
      { $set: { paymentStatus: 'Paid', gatewayResponse: result, paidAt: payment.paidAt } }
    );
  // The success redirect and the IPN can arrive together; only the first one continues.
  if (!marked.modifiedCount) return { ...payment, id: payment._id.toString() };
  // Only confirm the booking if it is still waiting for THIS payment.
  // If it expired or was rescheduled meanwhile, keep the money on record for a refund
  // instead of confirming a slot someone else may already hold.
  const settled = await db.collection('bookings').updateOne(
    { _id: payment.bookingId, paymentId: payment._id, bookingStatus: 'Pending' },
    {
      $set: {
        paymentStatus: 'Paid',
        bookingStatus: 'Paid',
        updatedAt: new Date(),
      },
      $unset: { holdExpiresAt: '' },
    }
  );
  if (!settled.matchedCount) {
    payment.needsRefund = true;
    await db
      .collection('payments')
      .updateOne({ _id: payment._id }, { $set: { needsRefund: true } });
  }
  return { ...payment, id: payment._id.toString() };
}
