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

// onText(sentence): speak it now. signal: cancel the turn; a cancelled turn saves nothing.
// onCommit(): the order is about to be placed, so it's too late to cancel.
async function takeTurn({ callSid, callerId, text, store, menu, client, now, onText, signal, onCommit }) {
  const call = (await store.getCall(callSid)) || newCall(callSid, callerId);
  const said = String(text || '').trim().slice(0, MAX_TEXT);
  if (!said) { // call just connected
    await store.saveCall(call);
    onText?.(profile.greeting);
    return { reply: profile.greeting, call };
  }
  const started = Date.now();
  let firstMs = null;
  const history = [...call.history, { role: 'user', content: said }];
  const out = await runPhoneTurn({
    history, state: call.state, menu: menu || await loadMenu(profile.restaurantId), callerId: call.callerId, client, now, signal,
    onText: sentence => { firstMs ??= Date.now() - started; onText?.(sentence); },
    placeOrder: (state, { pickupTime }) => { signal?.throwIfAborted(); onCommit?.(); return store.saveOrder({
      callSid, restaurantId: profile.restaurantId, cart: state.cart, customer: state.customer,
      totals: totals(state.cart, profile.taxRate), pickupTime, status: 'placed'
    }); }
  });
  signal?.throwIfAborted();
  call.history = [...history, ...out.added];
  call.state = out.state;
  call.turns = [...call.turns, { ms: Date.now() - started, firstMs, tools: out.toolLog, usage: out.usage }];
  await store.saveCall(call);
  return { reply: out.reply, call };
}

// What was said out loud, without the tool calls.
const transcript = call => call.history.filter(m => (m.role === 'user' || m.role === 'assistant') && m.content).map(({ role, content }) => ({ role, content }));

// The caller talked over Arwin. Keep only the words they heard, so she never thinks she
// told them something she didn't. A read-back counts as heard once they heard the total.
async function cutShort({ callSid, heard, store }) {
  const call = await store.getCall(callSid);
  const last = call?.history.at(-1);
  if (last?.role !== 'assistant' || !last.content) return;
  // Twilio may report only the sentence that was cut off, so find where that starts.
  const words = heard.trim();
  const at = Math.max(0, last.content.indexOf(words.slice(0, 20)));
  const end = at + words.length;
  const total = last.content.match(/\$\d+\.\d{2}/);
  if (end >= last.content.length || (total && end >= total.index + total[0].length)) return;
  last.content = end ? `${last.content.slice(0, at)}${words}...` : '(cut off before she said anything)';
  await store.saveCall(call);
}

module.exports = { takeTurn, transcript, cutShort };
