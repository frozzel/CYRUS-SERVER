// Runs a call one turn at a time and saves it. Used by the test route now and by the
// live phone connection in Stage 2.
const { loadMenu } = require('../services/menu');
const { totals } = require('../services/cart');
const { newOrderState } = require('./orderTools');
const { runPhoneTurn } = require('./orderAgent');
const profile = require('./config');

const MAX_TEXT = 1000;

function newCall(callSid, callerId) {
  return { callSid, callerId: callerId || null, history: [{ role: 'assistant', content: profile.greeting }], state: newOrderState(), turns: [] };
}

async function takeTurn({ callSid, callerId, text, store, menu, client, now }) {
  const call = (await store.getCall(callSid)) || newCall(callSid, callerId);
  const said = String(text || '').trim().slice(0, MAX_TEXT);
  if (!said) { // call just connected
    await store.saveCall(call);
    return { reply: profile.greeting, call };
  }
  const started = Date.now();
  const history = [...call.history, { role: 'user', content: said }];
  const out = await runPhoneTurn({
    history, state: call.state, menu: menu || await loadMenu(profile.restaurantId), callerId: call.callerId, client, now,
    placeOrder: (state, { pickupTime }) => store.saveOrder({
      callSid, restaurantId: profile.restaurantId, cart: state.cart, customer: state.customer,
      totals: totals(state.cart, profile.taxRate), pickupTime, status: 'placed'
    })
  });
  call.history = [...history, ...out.added];
  call.state = out.state;
  call.turns = [...call.turns, { ms: Date.now() - started, tools: out.toolLog, usage: out.usage }];
  await store.saveCall(call);
  return { reply: out.reply, call };
}

// What was said out loud, without the tool calls.
const transcript = call => call.history.filter(m => (m.role === 'user' || m.role === 'assistant') && m.content).map(({ role, content }) => ({ role, content }));

module.exports = { takeTurn, transcript };
