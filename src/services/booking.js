import { getDb, getClient, asId } from '../config/db.js';

export const minutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
export const intervalsOverlap = (aStart, aEnd, bStart, bEnd) =>
  aStart < bEnd && aEnd > bStart;
export async function createBooking({
  customerId,
  turfId,
  bookingDate,
  startTime,
  endTime,
}) {
  const db = getDb(),
    client = getClient(),
    turfObjectId = asId(turfId);
  let created;
  if (!turfObjectId) throw Object.assign(new Error('Invalid turf id'), { status: 400 });
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        const turf = await db
          .collection('turfs')
          .findOne({ _id: turfObjectId, isActive: true }, { session });
        if (!turf) throw Object.assign(new Error('Turf not found'), { status: 404 });
        const day = new Date(`${bookingDate}T00:00:00`);
        if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== bookingDate)
          throw Object.assign(new Error('Invalid booking date'), { status: 400 });
        if (day < new Date(new Date().toDateString()))
          throw Object.assign(new Error('Booking date must be today or later'), {
            status: 400,
          });
        if (turf.availableDays.length && !turf.availableDays.includes(day.getDay()))
          throw Object.assign(new Error('Turf is closed on this day'), { status: 400 });
        const start = minutes(startTime),
          end = minutes(endTime),
          open = minutes(turf.openingTime),
          close = minutes(turf.closingTime);
        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start >= end ||
          start < open ||
          end > close ||
          (end - start) % 60 !== 0
        )
          throw Object.assign(new Error('Choose whole-hour slots within opening hours'), {
            status: 400,
          });
        // Upsert takes the unique index lock; concurrent transactions conflict and retry.
        await db
          .collection('reservationDays')
          .updateOne(
            { turfId: turfObjectId, bookingDate },
            { $setOnInsert: { turfId: turfObjectId, bookingDate } },
            { upsert: true, session }
          );
        await db
          .collection('reservationDays')
          .updateOne(
            { turfId: turfObjectId, bookingDate },
            { $inc: { lockVersion: 1 } },
            { session }
          );
        const collision = await db
          .collection('bookings')
          .findOne(
            {
              turfId: turfObjectId,
              bookingDate,
              bookingStatus: { $nin: ['Cancelled', 'Rejected'] },
              startTime: { $lt: endTime },
              endTime: { $gt: startTime },
            },
            { session }
          );
        if (collision)
          throw Object.assign(new Error('That time overlaps an existing booking'), {
            status: 409,
          });
        const totalHours = (end - start) / 60;
        created = {
          customerId: asId(customerId),
          ownerId: turf.ownerId,
          turfId: turfObjectId,
          bookingDate,
          startTime,
          endTime,
          totalHours,
          totalAmount: totalHours * turf.pricePerHour,
          bookingStatus: 'Pending',
          paymentStatus: 'Unpaid',
          paymentId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const result = await db.collection('bookings').insertOne(created, { session });
        created._id = result.insertedId;
      });
      return created;
    } catch (error) {
      if (
        attempt < 2 &&
        (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError'))
      )
        continue;
      throw error;
    } finally {
      await session.endSession();
    }
  }
}
