// Order tools for the phone line. Item, modifier and price rules come from the shared
// cart code (services/), used as is. The guest details, confirm step and messages are
// the phone's own: it needs a name and phone number, and no email.
const shared = require('../services/orderTools');
const { summarize } = require('../services/cart');
const { pickup } = require('./hours');

const ITEM_TOOLS = ['add_item', 'update_item', 'remove_item'];
const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
});
const contact = { name: { type: 'string' }, phone: { type: 'string' }, useCallerId: { type: 'boolean' } };

// No get_order tool: the current order is sent with every turn and every item change
// returns it, so asking for it again would only add silence on the line.
const tools = [
  ...shared.tools.filter(t => ITEM_TOOLS.includes(t.function.name)),
  fn('set_customer', 'Save the pickup name and phone number. Set useCallerId to true only after the caller agrees to use the number they are calling from.', contact),
  fn('take_message', 'Leave a message for the manager to call back. Needs a name, a phone number and the reason.', { ...contact, reason: { type: 'string' } }, ['reason']),
  fn('confirm_order', 'Place the order. Only call after reading the items and total back and the caller clearly says yes.', { guestConfirmed: { type: 'boolean' } }, ['guestConfirmed'])
];

const dollars = cents => `$${(cents / 100).toFixed(2)}`;
const fail = (state, error) => ({ state, result: { ok: false, error } });

// Adds the totals in dollars so the model never converts cents.
function withTotals(out) {
  const order = out.result.order;
  if (order) out.result = { ...out.result, totalWithTax: dollars(order.total), subtotalBeforeTax: dollars(order.subtotal) };
  return out;
}

function currentOrder(state, menu, { taxRate }) {
  return withTotals(shared.runTool('get_order', {}, state, menu, { taxRate })).result;
}

// askedNumber: has Arwin asked about the phone number on this call? The caller's own
// number is only used after that, so it is never saved without them knowing.
function setCustomer(args, state, { callerId, askedNumber }) {
  const customer = { ...state.customer };
  if (args.name) customer.name = String(args.name).trim().slice(0, 60);
  if (args.useCallerId || args.phone) {
    const fromCallerId = shared.normalizePhone(callerId);
    const phone = args.useCallerId ? fromCallerId : shared.normalizePhone(args.phone);
    if (!phone) {
      return fail({ ...state, customer }, args.useCallerId
        ? 'There is no usable caller ID. Ask for the phone number.'
        : 'That is not a 10-digit US number. Ask the caller to repeat it.');
    }
    if (phone === fromCallerId && !askedNumber) {
      return fail({ ...state, customer }, 'Phone not saved. First ask the caller if the number they are calling from is the best one.');
    }
    customer.phone = phone;
  }
  return { state: { ...state, customer }, result: { ok: true, customer } };
}

const missingContact = customer => ['name', 'phone'].filter(k => !customer?.[k]);

function takeMessage(args, state, opts) {
  const out = setCustomer(args, state, opts);
  if (!out.result.ok) return out;
  const missing = missingContact(out.state.customer);
  if (missing.length) return fail(out.state, `Still need the caller's ${missing.join(' and ')}.`);
  const reason = String(args.reason || '').trim().slice(0, 300);
  if (!reason) return fail(out.state, 'Ask what the message is about.');
  return { state: { ...out.state, message: { ...out.state.customer, reason } }, result: { ok: true, saved: true } };
}

// placeOrder(state, { pickupTime }) saves and sends the order. It runs BEFORE the caller
// is told anything, and if it throws the order stays open and the caller hears the truth.
async function confirmOrder(args, state, { taxRate, prepMinutes, store, now, placeOrder, turn }) {
  if (!args.guestConfirmed) return fail(state, 'Read the order and total back and get a clear yes first.');
  if (!state.cart.lines.length) return fail(state, 'The order is empty.');
  const missing = missingContact(state.customer);
  if (missing.length) return fail(state, `Still need the caller's ${missing.join(' and ')}.`);
  if (turn?.cartChanged) return fail(state, 'The order just changed. Read the new order and total back and get a yes first.');

  const ready = pickup(store, prepMinutes, now);
  if (placeOrder) {
    try {
      await placeOrder(state, { pickupTime: ready.pickupTime });
    } catch (err) {
      console.error('Phone order failed:', err.message);
      return fail(state, 'The order could NOT be placed. Apologize, say it did not go through, and offer to try once more.');
    }
  }
  return {
    state: { ...state, status: 'confirmed', pickupTime: ready.pickupTime },
    result: { ok: true, confirmed: true, pickup: ready.say, order: summarize(state.cart, taxRate) }
  };
}

async function runTool(name, args, state, menu, opts) {
  if (name === 'take_message') return takeMessage(args, state, opts);
  if (state.status === 'confirmed') return fail(state, 'This order was already placed.');
  if (ITEM_TOOLS.includes(name)) {
    const out = withTotals(shared.runTool(name, args, state, menu, { taxRate: opts.taxRate }));
    if (out.result.ok && opts.turn) opts.turn.cartChanged = true;
    return out;
  }
  if (name === 'set_customer') return setCustomer(args, state, opts);
  if (name === 'confirm_order') return withTotals(await confirmOrder(args, state, opts));
  return fail(state, `Unknown tool ${name}.`);
}

module.exports = { tools, runTool, currentOrder, newOrderState: shared.newOrderState };
