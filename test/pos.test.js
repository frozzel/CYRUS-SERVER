const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const cart = require('../services/cart');
const { getPos } = require('../services/pos');
const { createSquarePos, toE164 } = require('../services/pos/square');
const { buildCatalogObjects } = require('../integrations/square/catalog');

function fullIdMap() {
  const map = {};
  const walk = (o) => { map[o.id] = 'SQ_' + o.id.slice(1); (o.item_data?.variations || []).forEach(walk); (o.modifier_list_data?.modifiers || []).forEach(walk); };
  buildCatalogObjects(menu).forEach(walk);
  return map;
}

function demoCart() {
  let c = cart.emptyCart();
  c = cart.addItem(c, menu, { itemId: 'fish-tacos', qty: 1, modifiers: [{ groupId: 'side', optionIds: ['black-beans'] }, { groupId: 'changes', optionIds: ['add-guac'] }] }).cart;
  c = cart.addItem(c, menu, { itemId: 'key-lime-pie', qty: 1 }).cart;
  return c; // 1495 + 200 + 795 = 2490, tax 174, total 2664
}

// Fake Square that prices like our cart and records what it was sent.
function fakeMakeClient(log) {
  return ({ onCall }) => {
    const record = (method, path, status, summary) => onCall({ method, path, status, ok: status < 400, ms: 5, summary });
    const order = { id: 'SQO1', state: 'OPEN', location_id: 'L1', total_money: { amount: 2664, currency: 'USD' }, total_tax_money: { amount: 174 }, total_discount_money: { amount: 0 }, line_items: [{}, {}], fulfillments: [{ uid: 'pickup', state: 'PROPOSED', pickup_details: {} }] };
    return {
      config: { environment: 'sandbox', locationId: 'L1' },
      post: async (path, body) => {
        log.push([path, body]);
        if (path === '/v2/orders') { record('POST', path, 200, 'order'); return { order }; }
        if (path === '/v2/payments') { record('POST', path, 200, 'payment'); return { payment: { id: 'PAY1', status: 'COMPLETED', amount_money: body.amount_money, order_id: body.order_id } }; }
        throw new Error('unexpected ' + path);
      },
      get: async (path) => { log.push([path]); record('GET', path, 200, 'order'); return { order }; }
    };
  };
}

const memStore = (idMap) => () => ({ load: async () => idMap, save: async () => {} });

test('getPos is off unless POS_PROVIDER is set', () => {
  assert.equal(getPos({}), null);
  assert.equal(getPos({ POS_PROVIDER: 'toast' }), null);
  assert.equal(getPos({ POS_PROVIDER: 'square' }).name, 'square');
});

test('toE164 turns our 10-digit phones into +1 numbers', () => {
  assert.equal(toE164('4045550123'), '+14045550123');
  assert.equal(toE164('14045550123'), '+14045550123');
  assert.equal(toE164('555'), undefined);
});

test('sendOrder creates the Square order, checks totals and (sandbox) pays it', async () => {
  const log = [];
  const pos = createSquarePos({ env: { POS_AUTOPAY_SANDBOX: 'true' }, makeClient: fakeMakeClient(log), storeFor: memStore(fullIdMap()) });
  const result = await pos.sendOrder({
    restaurantId: 'harbor-street-tavern', cart: demoCart(), taxRate: 0.07,
    customer: { name: 'Pat', phone: '4045550123', email: 'pat@example.com' },
    pickupTime: new Date('2026-12-22T23:30:00Z'), referenceId: 'mongo-order-1'
  });
  assert.equal(result.posOrderId, 'SQO1');
  assert.equal(result.totalsMatch, true);
  assert.equal(result.paid, true);
  assert.equal(result.paymentId, 'PAY1');
  const [, orderBody] = log.find(([p]) => p === '/v2/orders');
  const pickup = orderBody.order.fulfillments[0].pickup_details;
  assert.equal(pickup.recipient.phone_number, '+14045550123');
  assert.equal(pickup.schedule_type, 'SCHEDULED');
  assert.equal(orderBody.order.reference_id, 'mongo-order-1');
  const [, payBody] = log.find(([p]) => p === '/v2/payments');
  assert.equal(payBody.source_id, 'cnon:card-nonce-ok');
  assert.deepEqual(result.calls.map(c => c.path), ['/v2/orders', '/v2/orders/SQO1', '/v2/payments']);
});

test('without POS_AUTOPAY_SANDBOX the order is created but not paid', async () => {
  const log = [];
  const pos = createSquarePos({ env: {}, makeClient: fakeMakeClient(log), storeFor: memStore(fullIdMap()) });
  const result = await pos.sendOrder({ restaurantId: 'harbor-street-tavern', cart: demoCart(), taxRate: 0.07, customer: { name: 'Pat' } });
  assert.equal(result.paid, false);
  assert.ok(!log.some(([p]) => p === '/v2/payments'));
});

test('a missing catalog sync fails with a clear error (the demo catches it)', async () => {
  const pos = createSquarePos({ env: {}, makeClient: fakeMakeClient([]), storeFor: memStore({}) });
  await assert.rejects(pos.sendOrder({ restaurantId: 'harbor-street-tavern', cart: demoCart(), taxRate: 0.07, customer: {} }), /Run the catalog sync first/);
});

test('priceCart asks Square to calculate (no order created) and compares totals', async () => {
  const log = [];
  const make = ({ onCall }) => ({
    config: { environment: 'sandbox', locationId: 'L1' },
    post: async (path, body) => {
      log.push([path, body]);
      onCall({ method: 'POST', path, status: 200, ok: true, ms: 3, summary: 'priced' });
      return { order: { line_items: [{}, {}], total_money: { amount: 2664 }, total_tax_money: { amount: 174 }, total_discount_money: { amount: 0 } } };
    }
  });
  const pos = createSquarePos({ env: {}, makeClient: make, storeFor: memStore(fullIdMap()) });
  const q = await pos.priceCart({ restaurantId: 'harbor-street-tavern', cart: demoCart(), taxRate: 0.07 });
  assert.deepEqual(log.map(([p]) => p), ['/v2/orders/calculate']);
  assert.equal(q.total, 2664);
  assert.equal(q.tax, 174);
  assert.equal(q.subtotal, 2490);
  assert.equal(q.totalsMatch, true);
  assert.equal(q.calls.length, 1);
  assert.ok(q.calls[0].at);
});
