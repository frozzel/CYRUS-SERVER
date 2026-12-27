// Order tools for the phone line. Item, modifier and price rules come from the shared
// cart code (services/), used as is. The guest details, confirm step and messages are
// the phone's own: it needs a name and phone number, and no email.
const shared = require('../services/orderTools');
const { summarize } = require('../services/cart');
const { pickup } = require('./hours');
const { readBack, askChoice } = require('./speech');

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
  fn('checkout', 'Call this when the caller is done ordering, and again each time they give a name or phone number. Pass whatever they just gave. Set useCallerId to true only if they said the number they are calling from is good. The next question, and then the full read-back with the total, is spoken for you.', contact),
  fn('take_message', 'Leave a message for the manager to call back. Needs a name, a phone number and the reason.', { ...contact, reason: { type: 'string' } }, ['reason']),
  fn('confirm_order', 'Place the order. Only call after the order was read back and the caller clearly said yes.', { guestConfirmed: { type: 'boolean' } }, ['guestConfirmed'])
];

// Other words callers use for things on the menu.
const ALSO_CALLED = {
  soda: ['coke', 'pepsi', 'cola', 'sprite', '7up', '7-up', 'seven up', 'tea', 'drink', 'pop'],
  'side-fries': ['fry'], 'key-lime-pie': ['dessert'], 'chips-queso': ['nacho'],
  fries: ['fry'], cola: ['coke', 'pepsi'], 'lemon-lime': ['sprite', '7up', '7-up', 'seven up'], 'no-pico': ['onion'], 'add-guac': ['guac'], 'no-crema': ['cream']
};
const PLAIN = new Set(['the', 'and', 'add', 'side', 'harbor', 'blackened', 'crispy', 'fountain', 'grilled', 'dry']);

// Has this item or choice really come up on the call? The caller must have said it, or
// taken it when Arwin just offered it. "No thanks, that's everything" can't add anything.
const DONE = /^(no|nope|nah)\b[\s,.!]*(thanks|thank you|nothing|that['’]?s (it|all|everything|good)|i['’]?m (good|fine|ok|okay|all set)|$)|^(that['’]?s|that is|that['’]?ll be) (it|all|everything)\b/i;
function cameUp({ name, id }, { callerSaid, latest, lastArwin }) {
  const words = [...name.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !PLAIN.has(w)).map(w => w.replace(/s$/, '')), ...(ALSO_CALLED[id] || [])];
  const pattern = new RegExp(`\\b(${words.join('|')})`, 'i');
  if (pattern.test(latest)) return true;
  return !DONE.test(latest.trim()) && (pattern.test(callerSaid) || pattern.test(lastArwin));
}

// The same item with the same choices is already on the order. Asking for more is a
// quantity change, so a second identical line is always a mistake.
const lineKey = l => JSON.stringify([l.itemId, l.modifiers.map(m => m.optionId).sort(), (l.notes || '').trim().toLowerCase()]);

function problemWith(line, before, state, menu, { heard }) {
  const twin = state.cart.lines.find(l => l.lineId !== line.lineId && lineKey(l) === lineKey(line));
  if (twin && !before) return `Not added: that is already on the order as line ${twin.lineId}, quantity ${twin.qty}. If the caller asked for more, use update_item to change its quantity. Otherwise leave it alone.`;
  if (twin) return `Not changed: line ${twin.lineId} is already exactly that. If the caller only wants one, remove line ${line.lineId}; if they want more, change the quantity of line ${twin.lineId}.`;
  if (!heard) return null;
  const item = menu.find(m => m.itemId === line.itemId);
  if ((!before || DONE.test(heard.latest.trim())) && !cameUp({ name: line.name, id: line.itemId }, heard)) {
    return `Not ${before ? 'changed' : 'added'}: the caller did not ask for the ${line.name}. Leave the order as it is.`;
  }
  const had = new Set((before?.modifiers || []).map(m => m.optionId));
  const guess = line.modifiers.find(m => !had.has(m.optionId) && !cameUp({ name: m.name, id: m.optionId }, heard));
  if (!guess) return null;
  const group = item.modifierGroups.find(g => g.groupId === guess.groupId);
  return group.required
    ? `Not saved: the caller has not chosen a ${group.name.toLowerCase()} for the ${line.name}. Ask which they want: ${group.options.map(o => o.name).join(', ')}.`
    : `Not saved: the caller did not ask for "${guess.name}". Leave it off.`;
}

// The first required choice the caller hasn't made yet for this item, if any.
function missingChoice(item, args, heard) {
  const picked = new Map((args.modifiers || []).map(m => [m.groupId, m.optionIds || []]));
  return (item.modifierGroups || []).filter(g => g.required).find(g => {
    const options = g.options.filter(o => (picked.get(g.groupId) || []).includes(o.optionId));
    return !options.length || (heard && options.some(o => !cameUp({ name: o.name, id: o.optionId }, heard)));
  });
}

function changeItems(name, args, state, menu, opts) {
  const item = name === 'add_item' && menu.find(m => m.itemId === args.itemId && m.available !== false);
  if (item && (!opts.heard || cameUp({ name: item.name, id: item.itemId }, opts.heard))) {
    const group = missingChoice(item, args, opts.heard);
    if (group) {
      // Same item already rung in and not mentioned just now: a repeat, not a new one to ask about.
      const have = state.cart.lines.find(l => l.itemId === item.itemId);
      if (have && opts.heard && !cameUp({ name: item.name, id: item.itemId }, { latest: opts.heard.latest, callerSaid: '', lastArwin: '' })) return fail(state, `Not added: line ${have.lineId} is already that item. Leave the order as it is.`);
      const ask = askChoice(item, group);
      return { state, result: { ok: false, error: `Not added yet: the caller still has to choose the ${group.name.toLowerCase()}. They are being asked: "${ask}" Add it once they answer.` }, ask };
    }
  }
  const out = shared.runTool(name, args, state, menu, { taxRate: opts.taxRate });
  if (!out.result.ok) return out;
  if (name !== 'remove_item') {
    const { lines } = out.state.cart;
    const line = name === 'add_item' ? lines.at(-1) : lines.find(l => l.lineId === args.lineId);
    const problem = problemWith(line, state.cart.lines.find(l => l.lineId === line.lineId), out.state, menu, opts);
    if (problem) return fail(state, problem);
  }
  return withTotals(out);
}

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

// A name or number is only saved if the caller really said it, so Arwin can't make one up.
function saidName(name, heard) {
  if (!heard) return true;
  const letters = t => String(t).toLowerCase().normalize('NFD').replace(/[^a-z]/g, ''); // also matches "C-H-R-I-S"
  const first = letters(String(name).trim().split(/\s+/)[0]);
  return !!first && letters(heard.callerSaid).includes(first);
}

const DIGIT = { zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
function saidNumber(phone, heard) {
  if (!heard) return true;
  const spoken = heard.callerSaid.toLowerCase().split(/[^a-z0-9]+/).map(w => (w in DIGIT ? DIGIT[w] : w.replace(/\D/g, ''))).join('');
  return spoken.includes(phone);
}

// askedNumber: has Arwin asked about the phone number on this call? The caller's own
// number is only used after that, so it is never saved without them knowing.
function saveContact(args, state, { callerId, askedNumber, heard }) {
  const customer = { ...state.customer };
  if (args.name && saidName(args.name, heard)) customer.name = String(args.name).trim().slice(0, 60);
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
    if (phone !== fromCallerId && !saidNumber(phone, heard)) return fail({ ...state, customer }, 'The caller did not give that number. Ask for the best number to call back.');
    customer.phone = phone;
  }
  return { state: { ...state, customer }, result: { ok: true, customer } };
}

const missingContact = customer => ['name', 'phone'].filter(k => !customer?.[k]);

function takeMessage(args, state, opts) {
  const out = saveContact(args, state, opts);
  if (!out.result.ok) return out;
  const missing = missingContact(out.state.customer);
  if (missing.length) return fail(out.state, `Still need the caller's ${missing.join(' and ')}.`);
  const reason = String(args.reason || '').trim().slice(0, 300);
  if (!reason) return fail(out.state, 'Ask what the message is about.');
  return { state: { ...out.state, message: { ...out.state.customer, reason } }, result: { ok: true, saved: true } };
}

// Moves the end of the call along: name, then number, then the read-back. The code picks
// and says the next line, so Arwin can't skip the read-back or get the total wrong.
function checkout(args, state, opts) {
  if (!state.cart.lines.length) return fail(state, 'The order is empty. Ask what they would like.');
  const customer = { ...state.customer };
  if (args.name && saidName(args.name, opts.heard)) customer.name = String(args.name).trim().slice(0, 60);

  const callerNumber = shared.normalizePhone(opts.callerId);
  let badNumber = false;
  if (args.useCallerId || args.phone) {
    const phone = args.useCallerId ? callerNumber : shared.normalizePhone(args.phone);
    if (!phone) badNumber = !args.useCallerId;
    else if (phone === callerNumber ? opts.askedNumber : saidNumber(phone, opts.heard)) customer.phone = phone;
  }
  const next = { ...state, customer };
  const say = (step, line) => ({ state: next, result: { ok: true, spoken: step }, line });
  if (!customer.name) return say('asked for the name', 'What name should I put that under?');
  if (badNumber) return say('asked for the number again', 'Sorry, I need all ten digits. What was that number again?');
  if (!customer.phone) {
    return callerNumber && !opts.askedNumber
      ? say('asked about the caller ID number', "Is the number you're calling from the best one?")
      : say('asked for the number', "What's the best phone number for the order?");
  }
  const digits = customer.phone.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3');
  return say('read the order back', (customer.phone === callerNumber ? '' : `I have your number as ${digits}. `) + readBack(next));
}

// placeOrder(state, { pickupTime }) saves and sends the order. It runs BEFORE the caller
// is told anything, and if it throws the order stays open and the caller hears the truth.
async function confirmOrder(args, state, { taxRate, prepMinutes, store, now, placeOrder, arwinSaid, heard }) {
  if (!args.guestConfirmed) return fail(state, 'Read the order and total back and get a clear yes first.');
  if (!state.cart.lines.length) return fail(state, 'The order is empty.');
  const missing = missingContact(state.customer);
  if (missing.length) return fail(state, `Still need the caller's ${missing.join(' and ')}.`);
  if (arwinSaid && !arwinSaid.some(t => t.includes(readBack(state)))) return fail(state, 'This exact order has not been read back yet. Call checkout.');
  if (heard && /^(no|nope|nah|wait|hold on|actually)\b/i.test(heard.latest.trim()) && !/right|correct|good|perfect/i.test(heard.latest)) return fail(state, 'The caller did not say yes. Ask what to change.');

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
  if (ITEM_TOOLS.includes(name)) return changeItems(name, args, state, menu, opts);
  if (name === 'checkout') return checkout(args, state, opts);
  if (name === 'confirm_order') return withTotals(await confirmOrder(args, state, opts));
  return fail(state, `Unknown tool ${name}.`);
}

module.exports = { tools, runTool, currentOrder, newOrderState: shared.newOrderState };
