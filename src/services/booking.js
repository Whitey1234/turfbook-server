import { getDb, getClient, asId } from '../config/db.js';

// An unpaid booking holds its slot for this long. After that the slot is free again.
export const PENDING_HOLD_MINUTES = 15;

const httpError = (message, status) => Object.assign(new Error(message), { status });

// "08:30" >- ৮ ঘণ্টা মানে ৪৮০ মিনিট 
// ->
//  510 (minutes since midnight), 
// so times can be compared as numbers.
export const minutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

// Two time ranges overlap when each one starts before the other ends.
// Touching edges (10:00-12:00 , 10 -11 and 11:00-12:00) do NOT overlap.
export const intervalsOverlap = (aStart, aEnd, bStart, bEnd) =>
  aStart < bEnd && aEnd > bStart;

// Today's date in Bangladesh as "YYYY-MM-DD", independent of the server's time zone.
export const todayInDhaka = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

// Checks a requested slot against the turf's rules and returns the price details.
export function validateSlot(turf, { bookingDate, startTime, endTime }) {
  const day = new Date(`${bookingDate}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== bookingDate)
    throw httpError('Invalid booking date', 400);
  if (bookingDate < todayInDhaka())
    throw httpError('Booking date must be today or later', 400);
  if (turf.availableDays?.length && !turf.availableDays.includes(day.getUTCDay()))
    throw httpError('Turf is closed on this day', 400);

  const start = minutes(startTime);
  const end = minutes(endTime);
  const open = minutes(turf.openingTime);
  const close = minutes(turf.closingTime);
  const wholeHours = (end - start) % 60 === 0;
  if (start >= end || start < open || end > close || !wholeHours)
    throw httpError('Choose whole-hour slots within opening hours', 400);

  const totalHours = (end - start) / 60;
  return { totalHours, totalAmount: totalHours * turf.pricePerHour };
}

// Unpaid bookings whose payment window has passed are cancelled so they stop blocking the slot.
export async function expireStalePendingBookings(filter = {}, session) {
  await getDb()
    .collection('bookings')
    .updateMany(
      {
        ...filter,
        bookingStatus: 'Pending',
        paymentStatus: { $ne: 'Paid' },
        holdExpiresAt: { $lt: new Date() },
      },
      {
        $set: {
          bookingStatus: 'Cancelled',
          cancelReason: 'Payment window expired',
          updatedAt: new Date(),
        },
      },
      { session }
    );
}

// Runs `work` inside a transaction that holds a per-turf-per-day lock document.
// Two people booking the same turf on the same day touch the same lock document,
// so MongoDB makes one of them wait or retry: this is what stops double booking.
async function withDayLock(turfId, bookingDate, work) {
  const db = getDb();
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = getClient().startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        await db
          .collection('reservationDays')
          .updateOne(
            { turfId, bookingDate },
            { $setOnInsert: { turfId, bookingDate }, $inc: { lockVersion: 1 } },
            { upsert: true, session }
          );
        result = await work(session);
      });
      return result;
    } catch (error) {
      const retryable =
        error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError');
      if (attempt < 2 && retryable) continue;
      throw error;
    } finally {
      await session.endSession();
    }
  }
}

// Throws 409 if any active booking (other than `ignoreId`) overlaps the requested time.
async function assertSlotIsFree(
  { turfId, bookingDate, startTime, endTime, ignoreId },
  session
) {
  await expireStalePendingBookings({ turfId, bookingDate }, session);
  const collision = await getDb()
    .collection('bookings')
    .findOne(
      {
        turfId,
        bookingDate,
        ...(ignoreId ? { _id: { $ne: ignoreId } } : {}),
        bookingStatus: { $nin: ['Cancelled', 'Rejected'] },
        // String comparison works because times are zero-padded "HH:MM".
        startTime: { $lt: endTime },
        endTime: { $gt: startTime },
      },
      { session }
    );
  if (collision) throw httpError('That time overlaps an existing booking', 409);
}

const newHoldExpiry = () => new Date(Date.now() + PENDING_HOLD_MINUTES * 60 * 1000);

export async function createBooking({
  customerId,
  turfId,
  bookingDate,
  startTime,
  endTime,
}) {
  const turfObjectId = asId(turfId);
  if (!turfObjectId) throw httpError('Invalid turf id', 400);

  return withDayLock(turfObjectId, bookingDate, async (session) => {
    const db = getDb();
    const turf = await db
      .collection('turfs')
      .findOne({ _id: turfObjectId, isActive: true }, { session });
    if (!turf) throw httpError('Turf not found', 404);

    const price = validateSlot(turf, { bookingDate, startTime, endTime });
    await assertSlotIsFree(
      { turfId: turfObjectId, bookingDate, startTime, endTime },
      session
    );

    const booking = {
      customerId: asId(customerId),
      ownerId: turf.ownerId,
      turfId: turfObjectId,
      bookingDate,
      startTime,
      endTime,
      ...price,
      bookingStatus: 'Pending',
      paymentStatus: 'Unpaid',
      paymentId: null,
      holdExpiresAt: newHoldExpiry(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await db.collection('bookings').insertOne(booking, { session });
    return { ...booking, _id: result.insertedId };
  });
}

// The customer moves their own unpaid booking to another date or time.
export async function rescheduleBooking({
  bookingId,
  customerId,
  bookingDate,
  startTime,
  endTime,
}) {
  const db = getDb();
  const id = asId(bookingId);
  const existing = id && (await db.collection('bookings').findOne({ _id: id }));
  if (!existing) throw httpError('Booking not found', 404);
  if (existing.customerId.toString() !== customerId)
    throw httpError('Not your booking', 403);
  if (existing.bookingStatus !== 'Pending' || existing.paymentStatus === 'Paid')
    throw httpError('Only unpaid pending bookings can be changed', 409);

  return withDayLock(existing.turfId, bookingDate, async (session) => {
    const turf = await db
      .collection('turfs')
      .findOne({ _id: existing.turfId, isActive: true }, { session });
    if (!turf) throw httpError('Turf not found', 404);

    const price = validateSlot(turf, { bookingDate, startTime, endTime });
    await assertSlotIsFree(
      { turfId: existing.turfId, bookingDate, startTime, endTime, ignoreId: id },
      session
    );

    // Any checkout started for the old time is no longer valid (the amount may change).
    await db
      .collection('payments')
      .updateMany(
        { bookingId: id, paymentStatus: 'Initiated' },
        { $set: { paymentStatus: 'Cancelled', updatedAt: new Date() } },
        { session }
      );

    const changes = {
      bookingDate,
      startTime,
      endTime,
      ...price,
      paymentStatus: 'Unpaid',
      paymentId: null,
      holdExpiresAt: newHoldExpiry(),
      updatedAt: new Date(),
    };
    const updated = await db
      .collection('bookings')
      .findOneAndUpdate(
        { _id: id, bookingStatus: 'Pending' },
        { $set: changes },
        { returnDocument: 'after', session }
      );
    if (!updated) throw httpError('Booking changed meanwhile, please reload', 409);
    return updated;
  });
}
