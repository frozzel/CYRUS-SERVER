const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const cart = require('../services/cart');
const { runTool, newOrderState, normalizePhone } = require('../services/orderTools');

test('adds items with modifiers and prices in cents', () => {
  let c = cart.emptyCart();
  ({ cart: c } = cart.addItem(c, menu, {
    itemId: 'fish-tacos', qty: 2,
    modifiers: [{ groupId: 'side', optionIds: ['fries'] }, { groupId: 'changes', optionIds: ['no-crema', 'add-guac'] }]
  }));
  ({ cart: c } = cart.addItem(c, menu, {
    itemId: 'harbor-burger',
    modifiers: [{ groupId: 'temp', optionIds: ['medium-well'] }, { groupId: 'side', optionIds: ['onion-rings'] }, { groupId: 'changes', optionIds: ['no-onion'] }]
  }));
  // tacos (1495 + 200 guac) x2 = 3390; burger 1595 + 150 rings = 1745
  assert.deepEqual(cart.totals(c, 0.07), { subtotal: 5135, tax: 359, total: 5494 });
});

test('rejects items and options that are not on the menu', () => {
  const c = cart.emptyCart();
  assert.throws(() => cart.addItem(c, menu, { itemId: 'lobster' }), /Unknown item/);
  assert.throws(() => cart.addItem(c, menu, {
    itemId: 'harbor-burger', modifiers: [{ groupId: 'temp', optionIds: ['blue'] }, { groupId: 'side', optionIds: ['fries'] }]
  }), /not a choice/);
});

test('requires required choices and enforces max', () => {
  const c = cart.emptyCart();
  assert.throws(() => cart.addItem(c, menu, { itemId: 'harbor-burger', modifiers: [{ groupId: 'side', optionIds: ['fries'] }] }), /Temperature/);
  assert.throws(() => cart.addItem(c, menu, {
    itemId: 'soda', modifiers: [{ groupId: 'flavor', optionIds: ['cola', 'sweet-tea'] }]
  }), /at most 1/);
  assert.throws(() => cart.addItem(c, menu, { itemId: 'chips-queso', qty: 0 }), /Quantity/);
});

test('update and remove lines', () => {
  let c = cart.emptyCart();
  ({ cart: c } = cart.addItem(c, menu, { itemId: 'fish-tacos', qty: 2, modifiers: [{ groupId: 'side', optionIds: ['fries'] }] }));
  ({ cart: c } = cart.updateItem(c, menu, { lineId: 1, qty: 3 }));
  assert.equal(c.lines[0].qty, 3);
  ({ cart: c } = cart.removeItem(c, { lineId: 1 }));
  assert.equal(c.lines.length, 0);
  assert.throws(() => cart.removeItem(c, { lineId: 1 }), /no line 1/);
});

test('tools return errors to the model instead of throwing', () => {
  let state = newOrderState();
  let out = runTool('add_item', { itemId: 'lobster' }, state, menu);
  assert.equal(out.result.ok, false);
  out = runTool('add_item', { itemId: 'chips-queso' }, state, menu);
  assert.equal(out.result.ok, true);
  state = out.state;
  out = runTool('confirm_order', { guestConfirmed: true }, state, menu);
  assert.match(out.result.error, /name, phone, email/);
  state = runTool('set_customer', { name: 'Dennis', phone: '(404) 555-0123' }, state, menu).state;
  out = runTool('confirm_order', { guestConfirmed: true }, state, menu);
  assert.match(out.result.error, /email/);
  assert.equal(runTool('set_customer', { email: 'not an email' }, state, menu).result.ok, false);
  state = runTool('set_customer', { email: 'Dennis@Example.com' }, state, menu).state;
  assert.equal(state.customer.email, 'dennis@example.com');
  out = runTool('confirm_order', { guestConfirmed: true }, state, menu);
  assert.equal(out.result.confirmed, true);
  assert.equal(out.state.status, 'confirmed');
  assert.equal(runTool('add_item', { itemId: 'soda' }, out.state, menu).result.ok, false);
});

test('normalizes US phone numbers', () => {
  assert.equal(normalizePhone('+1 (404) 555-0123'), '4045550123');
  assert.equal(normalizePhone('555-0123'), null);
});

test('paid add-ons are charged and cannot be slipped in as notes', () => {
  // Salad $11.00 + salmon $7.00
  const { cart: c } = cart.addItem(cart.emptyCart(), menu, { itemId: 'harbor-salad', modifiers: [{ groupId: 'protein', optionIds: ['grilled-salmon'] }] });
  assert.equal(cart.totals(c, 0).subtotal, 1800);
  const line = cart.summarize(c, 0).lines[0];
  assert.equal(line.basePrice, 1100);
  assert.deepEqual(line.addOns, [{ name: 'Grilled salmon', price: 700 }]);
  // "add salmon" as a note is refused with the modifier to use instead
  assert.throws(() => cart.addItem(cart.emptyCart(), menu, { itemId: 'harbor-salad', notes: 'add salmon' }), /grilled-salmon/);
  const plain = cart.addItem(cart.emptyCart(), menu, { itemId: 'harbor-salad' }).cart;
  assert.throws(() => cart.updateItem(plain, menu, { lineId: 1, notes: 'with salmon please' }), /paid add-on/);
  // Upsell after the fact via update_item is charged
  const up = cart.updateItem(plain, menu, { lineId: 1, modifiers: [{ groupId: 'protein', optionIds: ['grilled-salmon'] }] }).cart;
  assert.equal(cart.totals(up, 0).subtotal, 1800);
  // Paid add-on from another item cannot ride along as a note
  assert.throws(() => cart.addItem(cart.emptyCart(), menu, { itemId: 'fish-tacos', modifiers: [{ groupId: 'side', optionIds: ['fries'] }], notes: 'add bacon' }), /not offered/);
  // Free notes and "no ..." still work
  assert.doesNotThrow(() => cart.addItem(cart.emptyCart(), menu, { itemId: 'harbor-burger', modifiers: [{ groupId: 'temp', optionIds: ['medium'] }, { groupId: 'side', optionIds: ['fries'] }], notes: 'no onion, extra pickles' }));
  assert.doesNotThrow(() => cart.addItem(cart.emptyCart(), menu, { itemId: 'harbor-salad', notes: 'no chicken, dressing on the side' }));
});
