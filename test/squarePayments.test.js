const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('../integrations/square/client');
const { summarizeCall, createTraceBuffer } = require('../integrations/square/trace');
const { payOrder, updatePickupState, simplifyPayment } = require('../integrations/square/payments');

const env = { SQUARE_ACCESS_TOKEN: 'secret-token-123', SQUARE_LOCATION_ID: 'L1' };
const squareOrder = {
  id: 'O1', version: 3, location_id: 'L1', state: 'OPEN',
  line_items: [{ name: 'Harbor Burger' }, { name: 'Soda' }],
  total_money: { amount: 6891, currency: 'USD' }, total_tax_money: { amount: 451 },
  fulfillments: [{ uid: 'pickup', state: 'PROPOSED', pickup_details: { recipient: { display_name: 'Guest', phone_number: '+14045550123', email_address: 'g@example.com' } } }]
};

test('trace records method, path, status, time and a safe summary', async () => {
  const buf = createTraceBuffer();
  const http = { request: async () => ({ status: 200, data: { order: squareOrder } }) };
  const c = createClient({ env, http, onCall: buf.push });
  await c.get('/v2/orders/O1');
  const [call] = buf.list();
  assert.equal(call.method, 'GET');
  assert.equal(call.path, '/v2/orders/O1');
  assert.equal(call.status, 200);
  assert.equal(call.ok, true);
  assert.ok(call.ms >= 0);
  assert.match(call.summary, /2 lines, total \$68\.91, tax \$4\.51, OPEN, pickup PROPOSED/);
  const text = JSON.stringify(buf.list());
  for (const secret of ['secret-token-123', '+14045550123', 'g@example.com', 'Guest']) {
    assert.ok(!text.includes(secret), `trace leaked ${secret}`);
  }
});

test('failed calls are traced with the Square error code', async () => {
  const buf = createTraceBuffer();
  const http = { request: async () => { const e = new Error('x'); e.response = { status: 402, data: { errors: [{ code: 'CARD_DECLINED', detail: 'Card declined.' }] } }; throw e; } };
  const c = createClient({ env, http, onCall: buf.push });
  await assert.rejects(c.post('/v2/payments', {}));
  const [call] = buf.list();
  assert.equal(call.ok, false);
  assert.equal(call.status, 402);
  assert.equal(call.summary, 'CARD_DECLINED');
});

test('trace buffer keeps the newest entries and supports "since"', () => {
  const buf = createTraceBuffer(3);
  for (let i = 0; i < 5; i++) buf.push({ path: '/p' + i });
  assert.deepEqual(buf.list().map(c => c.path), ['/p2', '/p3', '/p4']);
  assert.deepEqual(buf.list(4).map(c => c.path), ['/p4']);
  buf.clear();
  assert.equal(buf.list().length, 0);
});

test('payment summary shows status, amount and card ending only', () => {
  const s = summarizeCall('POST', '/v2/payments', { payment: { status: 'COMPLETED', amount_money: { amount: 6891 }, card_details: { card: { card_brand: 'VISA', last_4: '1111' } } } });
  assert.equal(s, 'payment COMPLETED $68.91 VISA ****1111');
});

function fakeClient() {
  const calls = [];
  return {
    calls,
    get: async (path) => { calls.push(['GET', path]); return { order: squareOrder }; },
    post: async (path, body) => { calls.push(['POST', path, body]); return { payment: { id: 'P1', status: 'COMPLETED', amount_money: body.amount_money, order_id: body.order_id, card_details: { card: { card_brand: 'VISA', last_4: '1111' } }, receipt_url: 'https://example.com/r' } }; },
    put: async (path, body) => { calls.push(['PUT', path, body]); return { order: { ...squareOrder, fulfillments: [{ ...squareOrder.fulfillments[0], state: body.order.fulfillments[0].state }] } }; }
  };
}

test('payOrder charges exactly the Square order total, linked to the order', async () => {
  const c = fakeClient();
  const p = await payOrder(c, 'O1');
  const [, path, body] = c.calls.find(x => x[0] === 'POST');
  assert.equal(path, '/v2/payments');
  assert.deepEqual(body.amount_money, { amount: 6891, currency: 'USD' });
  assert.equal(body.order_id, 'O1');
  assert.equal(body.location_id, 'L1');
  assert.equal(body.source_id, 'cnon:card-nonce-ok');
  assert.ok(body.idempotency_key);
  assert.deepEqual(simplifyPayment(p), { id: 'P1', status: 'COMPLETED', amount: 6891, orderId: 'O1', card: 'VISA ****1111', receiptUrl: 'https://example.com/r' });
});

test('updatePickupState sends the order version and fulfillment uid', async () => {
  const c = fakeClient();
  const o = await updatePickupState(c, 'O1', 'prepared');
  const [, path, body] = c.calls.find(x => x[0] === 'PUT');
  assert.equal(path, '/v2/orders/O1');
  assert.equal(body.order.version, 3);
  assert.deepEqual(body.order.fulfillments, [{ uid: 'pickup', state: 'PREPARED' }]);
  assert.equal(o.fulfillments[0].state, 'PREPARED');
  await assert.rejects(updatePickupState(c, 'O1', 'cooking'), /state must be one of/);
  await assert.rejects(updatePickupState(c, 'O1', 'PROPOSED'), /state must be one of/);
});
