const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const cart = require('../services/cart');
const { buildCatalogObjects, KEYS } = require('../integrations/square/catalog');
const { buildOrder, simplifyOrder, compareTotals, OrderMappingError } = require('../integrations/square/orders');
const { cartFromItems } = require('../controllers/square');

// idMap as a sync would leave it: every key mapped to a fake Square ID.
function fullIdMap() {
  const map = {};
  const walk = (o) => {
    map[o.id] = 'SQ_' + o.id.slice(1);
    (o.item_data?.variations || []).forEach(walk);
    (o.modifier_list_data?.modifiers || []).forEach(walk);
  };
  buildCatalogObjects(menu).forEach(walk);
  return map;
}

const burgerAndSalad = [
  { itemId: 'harbor-burger', qty: 2, modifiers: [
    { groupId: 'temp', optionIds: ['medium'] },
    { groupId: 'side', optionIds: ['onion-rings'] },
    { groupId: 'changes', optionIds: ['add-bacon'] }
  ], notes: 'no pickles' },
  { itemId: 'harbor-salad', qty: 1, modifiers: [{ groupId: 'protein', optionIds: ['grilled-salmon'] }] }
];

test('cartFromItems uses our cart rules (required choices, paid add-ons)', () => {
  const c = cartFromItems(menu, burgerAndSalad);
  assert.equal(c.lines.length, 2);
  assert.throws(() => cartFromItems(menu, [{ itemId: 'harbor-burger', qty: 1 }]), /Still need/);
  assert.throws(() => cartFromItems(menu, [{ itemId: 'harbor-salad', qty: 1, notes: 'add salmon' }]), /paid add-on/);
  assert.throws(() => cartFromItems(menu, []), cart.CartError);
});

test('buildOrder maps lines, modifiers, notes, tax and an ASAP pickup', () => {
  const idMap = fullIdMap();
  const c = cartFromItems(menu, burgerAndSalad);
  const order = buildOrder(c, { idMap, locationId: 'L1', customer: { name: 'Dennis', phone: '+14045550123', email: 'test@example.com' }, referenceId: 'conv-123' });
  assert.equal(order.location_id, 'L1');
  assert.equal(order.reference_id, 'conv-123');
  const burger = order.line_items[0];
  assert.equal(burger.quantity, '2');
  assert.equal(burger.catalog_object_id, idMap[KEYS.variation('harbor-burger')]);
  assert.deepEqual(burger.modifiers.map(m => m.catalog_object_id), [
    idMap[KEYS.modifier('harbor-burger', 'temp', 'medium')],
    idMap[KEYS.modifier('harbor-burger', 'side', 'onion-rings')],
    idMap[KEYS.modifier('harbor-burger', 'changes', 'add-bacon')]
  ]);
  assert.equal(burger.note, 'no pickles');
  assert.equal(order.taxes[0].catalog_object_id, idMap[KEYS.tax()]);
  assert.equal(order.taxes[0].scope, 'ORDER');
  const pickup = order.fulfillments[0].pickup_details;
  assert.equal(pickup.schedule_type, 'ASAP');
  assert.equal(pickup.prep_time_duration, 'PT20M');
  assert.equal(pickup.recipient.display_name, 'Dennis');
});

test('a scheduled pickup becomes an RFC 3339 UTC time', () => {
  const order = buildOrder(cartFromItems(menu, burgerAndSalad), { idMap: fullIdMap(), locationId: 'L1', pickupAt: '2026-12-22T18:30:00-05:00' });
  const pickup = order.fulfillments[0].pickup_details;
  assert.equal(pickup.schedule_type, 'SCHEDULED');
  assert.equal(pickup.pickup_at, '2026-12-22T23:30:00.000Z');
  assert.throws(() => buildOrder(cartFromItems(menu, burgerAndSalad), { idMap: fullIdMap(), locationId: 'L1', pickupAt: 'tonight' }), /not a valid date/);
});

test('missing catalog IDs or location give a clear error', () => {
  const c = cartFromItems(menu, burgerAndSalad);
  assert.throws(() => buildOrder(c, { idMap: {}, locationId: 'L1' }), OrderMappingError);
  assert.throws(() => buildOrder(c, { idMap: fullIdMap() }), /SQUARE_LOCATION_ID/);
});

test('simplifyOrder and compareTotals line up with our cart totals', () => {
  const c = cartFromItems(menu, burgerAndSalad);
  const ours = cart.totals(c); // burger (1595+150+250)*2 = 3990, salad 1100+700 = 1800 -> 5790, tax 405
  assert.deepEqual(ours, { subtotal: 5790, tax: 405, total: 6195 });
  const squareOrder = {
    id: 'O1', state: 'OPEN', location_id: 'L1',
    line_items: [{ name: 'Harbor Burger', quantity: '2', base_price_money: { amount: 1595 }, total_money: { amount: 4269 }, modifiers: [] }],
    total_money: { amount: 6195, currency: 'USD' }, total_tax_money: { amount: 405 }, total_discount_money: { amount: 0 },
    fulfillments: [{ state: 'PROPOSED', pickup_details: { schedule_type: 'ASAP', recipient: { display_name: 'Dennis' } } }]
  };
  const s = simplifyOrder(squareOrder);
  assert.equal(s.subtotal, 5790);
  const cmp = compareTotals(ours, s);
  assert.equal(cmp.match, true);
  const off = compareTotals(ours, { ...s, tax: 406, total: 6196 });
  assert.equal(off.match, false);
  assert.equal(off.diff.tax, 1);
});
