import { MongoClient, ObjectId } from 'mongodb';
let client;
let database;
export async function connectDatabase(uri, name = 'turfbook') {
  if (!uri) throw new Error('MONGODB_URI is required');
  client = new MongoClient(uri);
  await client.connect();
  database = client.db(name);
  await Promise.all([
    database.collection('users').createIndex({ email: 1 }, { unique: true }),
    database
      .collection('users')
      .createIndex({ googleId: 1 }, { unique: true, sparse: true }),
    database.collection('turfs').createIndex({ ownerId: 1, isActive: 1 }),
    database
      .collection('bookings')
      .createIndex({ turfId: 1, bookingDate: 1, startTime: 1, endTime: 1 }),
    database.collection('payments').createIndex({ transactionId: 1 }, { unique: true }),
    database
      .collection('reservationDays')
      .createIndex({ turfId: 1, bookingDate: 1 }, { unique: true }),
  ]);
  console.log('MongoDB Atlas connected (native driver)');
  return database;
}
export const getDb = () => {
  if (!database) throw new Error('Database is not connected');
  return database;
};
export const getClient = () => {
  if (!client) throw new Error('Database is not connected');
  return client;
};
export const asId = (value) =>
  value instanceof ObjectId
    ? value
    : ObjectId.isValid(value)
      ? new ObjectId(value)
      : null;
export const idString = (value) => value?.toString?.() || '';
export async function closeDatabase() {
  if (client) await client.close();
}
