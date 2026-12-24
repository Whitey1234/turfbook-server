import test from 'node:test';
import assert from 'node:assert/strict';
import { minutes, intervalsOverlap } from '../src/services/booking.js';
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
