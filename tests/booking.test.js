import test from 'node:test';
import assert from 'node:assert/strict';
import {
  minutes,
  intervalsOverlap,
  validateSlot,
  todayInDhaka,
} from '../src/services/booking.js';
import { gatewayMatches } from '../src/services/payment.js';
import { verifyGoogleIdToken } from '../src/services/google.js';
test('minutes converts 24 hour times to sortable minute values', () => {
  assert.equal(minutes('00:00'), 0);
  assert.equal(minutes('08:30'), 510);
  assert.equal(minutes('23:59'), 1439);
});
test('overlap interval rule detects partial and full overlap but permits touching edges', () => {
  assert.equal(intervalsOverlap(600, 720, 660, 780), true);
  assert.equal(intervalsOverlap(600, 720, 600, 720), true);
  assert.equal(intervalsOverlap(600, 660, 660, 720), false);
});
test('gateway verification matching rejects altered transaction, amount, currency, or status', () => {
  const p = { transactionId: 'TB-demo-123', amount: 1200 },
    good = {
      tran_id: p.transactionId,
      amount: '1200.00',
      currency: 'BDT',
      status: 'VALID',
    };
  assert.equal(gatewayMatches(p, good), true);
  assert.equal(gatewayMatches(p, { ...good, tran_id: 'other' }), false);
  assert.equal(gatewayMatches(p, { ...good, amount: '1201' }), false);
  assert.equal(gatewayMatches(p, { ...good, currency: 'USD' }), false);
  assert.equal(gatewayMatches(p, { ...good, status: 'FAILED' }), false);
});
test('Google ID token verifier enforces audience and verified identity', async () => {
  let args;
  const mock = {
    verifyIdToken: async (value) => {
      args = value;
      return {
        getPayload: () => ({
          sub: 'g-123',
          email: 'player@example.test',
          email_verified: true,
          name: 'Player',
          picture: 'https://example.test/p.png',
        }),
      };
    },
  };
  const identity = await verifyGoogleIdToken('signed-token', 'client-id', mock);
  assert.equal(args.audience, 'client-id');
  assert.deepEqual(identity, {
    googleId: 'g-123',
    email: 'player@example.test',
    name: 'Player',
    photoURL: 'https://example.test/p.png',
  });
  const unverified = {
    verifyIdToken: async () => ({
      getPayload: () => ({ sub: 'g-1', email: 'p@example.test', email_verified: false }),
    }),
  };
  await assert.rejects(
    () => verifyGoogleIdToken('signed-token', 'client-id', unverified),
    /not verified/
  );
});

test('validateSlot accepts whole hours inside opening time and prices them', () => {
  const turf = {
    openingTime: '08:00',
    closingTime: '23:00',
    pricePerHour: 1500,
    availableDays: [],
  };
  const date = todayInDhaka();
  assert.deepEqual(
    validateSlot(turf, { bookingDate: date, startTime: '18:00', endTime: '20:00' }),
    {
      totalHours: 2,
      totalAmount: 3000,
    }
  );
  assert.throws(
    () => validateSlot(turf, { bookingDate: date, startTime: '18:00', endTime: '18:30' }),
    /whole-hour/
  );
  assert.throws(
    () => validateSlot(turf, { bookingDate: date, startTime: '07:00', endTime: '09:00' }),
    /opening hours/
  );
  assert.throws(
    () =>
      validateSlot(turf, {
        bookingDate: '2020-01-01',
        startTime: '18:00',
        endTime: '19:00',
      }),
    /today or later/
  );
});

test('auth cookie is SameSite=None + Secure in production and Lax locally', async () => {
  const { cookieOptions } = await import('../src/routes/auth.js');
  const saved = { env: process.env.NODE_ENV, same: process.env.COOKIE_SAME_SITE };
  try {
    delete process.env.COOKIE_SAME_SITE;
    process.env.NODE_ENV = 'production';
    assert.deepEqual(cookieOptions(), { httpOnly: true, secure: true, sameSite: 'none' });
    process.env.NODE_ENV = 'development';
    assert.deepEqual(cookieOptions(), { httpOnly: true, secure: false, sameSite: 'lax' });
    process.env.COOKIE_SAME_SITE = 'None';
    assert.equal(cookieOptions().secure, true);
  } finally {
    process.env.NODE_ENV = saved.env;
    if (saved.same === undefined) delete process.env.COOKIE_SAME_SITE;
    else process.env.COOKIE_SAME_SITE = saved.same;
  }
});
