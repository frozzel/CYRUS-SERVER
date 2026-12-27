// OpenAI tool definitions and handlers for takeout ordering.
// The model never edits the order directly: it calls these tools, and every
// call is checked against the menu in services/cart.js.

const cart = require('./cart');
const { lineProblem, madeUpContact } = require('./orderGuards');

const lineModifiers = {
  type: 'array',
  description: 'Modifier choices, by groupId and optionIds from the menu.',
  items: {
    type: 'object',
    properties: {
      groupId: { type: 'string' },
      optionIds: { type: 'array', items: { type: 'string' } }
    },
    required: ['groupId', 'optionIds'],
    additionalProperties: false
  }
};

const tools = [
  {
    type: 'function',
    function: {
      name: 'add_item',
      description: 'Add a menu item to the order. Use itemId and option ids exactly as they appear in the menu.',
      parameters: {
        type: 'object',
        properties: {
          itemId: { type: 'string' },
          qty: { type: 'integer', minimum: 1 },
          modifiers: lineModifiers,
          notes: { type: 'string', description: 'Short kitchen note, e.g. "no onions". Not for allergies the menu cannot guarantee.' }
        },
        required: ['itemId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_item',
      description: 'Change the quantity, modifiers or notes of an existing order line.',
      parameters: {
        type: 'object',
        properties: { lineId: { type: 'integer' }, qty: { type: 'integer', minimum: 1 }, modifiers: lineModifiers, notes: { type: 'string' } },
        required: ['lineId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remove_item',
      description: 'Remove a line from the order.',
      parameters: { type: 'object', properties: { lineId: { type: 'integer' } }, required: ['lineId'], additionalProperties: false }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_order',
      description: 'Return the current order with line ids and totals in cents. Call this before reading the order back.',
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_customer',
      description: 'Save the pickup name, phone number and email the guest gave.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'confirm_order',
      description: 'Send the order to the kitchen. Only call after reading the full order and total back and the guest clearly says yes.',
      parameters: { type: 'object', properties: { guestConfirmed: { type: 'boolean' } }, required: ['guestConfirmed'], additionalProperties: false }
    }
  }
];

function normalizeEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) ? e : null;
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return ten.length === 10 ? ten : null;
}

// The same item with the same choices and note is only ever one line; more of it is a
// quantity change. Stops the model from ringing something in twice on a later turn.
function refuseDuplicate(cartAfter, lineId, adding) {
  const key = l => JSON.stringify([l.itemId, l.modifiers.map(m => m.optionId).sort(), (l.notes || '').trim().toLowerCase()]);
  const line = cartAfter.lines.find(l => l.lineId === lineId);
  const twin = cartAfter.lines.find(l => l.lineId !== lineId && key(l) === key(line));
  if (!twin) return;
  throw new cart.CartError(adding
    ? `Not added: that is already on the order as line ${twin.lineId}, quantity ${twin.qty}. If the guest asked for more, use update_item to change its quantity. Otherwise leave it alone.`
    : `Not changed: line ${twin.lineId} is already exactly that. If the guest only wants one, remove line ${lineId}; if they want more, change the quantity of line ${twin.lineId}.`);
}

// state: { cart, customer: { name, phone, email }, status: 'open' | 'confirmed' }
// Returns { state, result } where result is sent back to the model as JSON.
// heard (optional) is what was said so far; with it, calls the guest never asked for are refused.
function runTool(name, args, state, menu, { taxRate, heard } = {}) {
  const checkLine = (cartAfter, lineId) => {
    const problem = lineProblem(cartAfter.lines.find(l => l.lineId === lineId), state.cart.lines.find(l => l.lineId === lineId), menu, heard);
    if (problem) throw new cart.CartError(problem);
  };
  try {
    if (state.status === 'confirmed' && name !== 'get_order') {
      throw new cart.CartError('This order was already sent to the kitchen. Offer to start a new order.');
    }
    switch (name) {
      case 'add_item': {
        const { cart: next, line } = cart.addItem(state.cart, menu, args);
        refuseDuplicate(next, line.lineId, true);
        checkLine(next, line.lineId);
        return { state: { ...state, cart: next }, result: { ok: true, added: line.lineId, order: cart.summarize(next, taxRate) } };
      }
      case 'update_item': {
        const { cart: next } = cart.updateItem(state.cart, menu, args);
        refuseDuplicate(next, args.lineId, false);
        checkLine(next, args.lineId);
        return { state: { ...state, cart: next }, result: { ok: true, order: cart.summarize(next, taxRate) } };
      }
      case 'remove_item': {
        const { cart: next } = cart.removeItem(state.cart, args);
        return { state: { ...state, cart: next }, result: { ok: true, order: cart.summarize(next, taxRate) } };
      }
      case 'get_order':
        return { state, result: { ok: true, status: state.status, customer: state.customer, order: cart.summarize(state.cart, taxRate) } };
      case 'set_customer': {
        const customer = { ...state.customer };
        if (args.name) customer.name = String(args.name).trim().slice(0, 60);
        if (args.phone !== undefined) {
          const phone = normalizePhone(args.phone);
          if (!phone) throw new cart.CartError('That phone number does not look like a 10-digit US number. Ask the guest to repeat or type it.');
          customer.phone = phone;
        }
        if (args.email !== undefined) {
          const email = normalizeEmail(args.email);
          if (!email) throw new cart.CartError('That email does not look right. Ask the guest to type it in the box below.');
          customer.email = email;
        }
        const madeUp = madeUpContact({ name: args.name && customer.name, phone: args.phone && customer.phone, email: args.email && customer.email }, heard);
        if (madeUp.length) throw new cart.CartError(`Not saved: the guest has not given that ${madeUp.join(' or ')}. Ask them for it; never make one up.`);
        return { state: { ...state, customer }, result: { ok: true, customer } };
      }
      case 'confirm_order': {
        if (!args.guestConfirmed) throw new cart.CartError('Read the order and total back and get a clear yes first.');
        if (!state.cart.lines.length) throw new cart.CartError('The order is empty.');
        const missing = ['name', 'phone', 'email'].filter(k => !state.customer?.[k]);
        if (missing.length) throw new cart.CartError(`Need the guest's ${missing.join(', ')} before sending. Ask them to type the phone number and email in the box below.`);
        return { state: { ...state, status: 'confirmed' }, result: { ok: true, confirmed: true, order: cart.summarize(state.cart, taxRate) } };
      }
      default:
        throw new cart.CartError(`Unknown tool ${name}.`);
    }
  } catch (err) {
    if (err instanceof cart.CartError) return { state, result: { ok: false, error: err.message } };
    throw err;
  }
}

function newOrderState() {
  return { cart: cart.emptyCart(), customer: {}, status: 'open' };
}

module.exports = { tools, runTool, newOrderState, normalizePhone, normalizeEmail };
