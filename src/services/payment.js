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
  await db
    .collection('payments')
    .updateOne(
      { _id: payment._id, paymentStatus: { $ne: 'Paid' } },
      { $set: { paymentStatus: 'Paid', gatewayResponse: result, paidAt: payment.paidAt } }
    );
  await db
    .collection('bookings')
    .updateOne(
      { _id: payment.bookingId, paymentStatus: { $ne: 'Paid' } },
      {
        $set: {
          paymentStatus: 'Paid',
          bookingStatus: 'Paid',
          paymentId: payment._id,
          updatedAt: new Date(),
        },
      }
    );
  return { ...payment, id: payment._id.toString() };
}
