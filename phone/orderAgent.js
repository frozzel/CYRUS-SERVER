// One caller turn on the phone line: ask the model, run its tool calls, repeat until it
// answers in words. Separate from services/orderAgent.js so phone changes never touch the web demo.
const OpenAI = require('openai');
const { CHAT_MODEL, REASONING_EFFORT } = require('../config/models');
const { menuForPrompt } = require('../services/orderAgent');
const { tools, runTool, currentOrder } = require('./orderTools');
const { pickup } = require('./hours');
const profile = require('./config');

const MAX_STEPS = 6;
const TANGLED = 'Sorry, I missed that. Could you say it one more time?';

// The web demo's compact menu plus each item's description, so Arwin knows what's in a dish.
function phoneMenu(menu) {
  const about = new Map(menu.map(m => [m.itemId, m.description]));
  return menuForPrompt(menu).map(m => ({ ...m, description: about.get(m.itemId) }));
}

// history: [{ role: 'user' | 'assistant', content }], ending with what the caller just said.
// The prompt and menu go first and never change during a call, so OpenAI can cache them.
async function runPhoneTurn({ history, state, menu, callerId, placeOrder, client, now = new Date(), model = CHAT_MODEL }) {
  const openai = client || new OpenAI({ timeout: 20000, maxRetries: 1 });
  const opts = {
    taxRate: profile.taxRate, prepMinutes: profile.prepMinutes, store: profile.store,
    callerId, placeOrder, now,
    askedNumber: history.some(m => m.role === 'assistant' && /\b(number|phone)\b/i.test(m.content)),
    turn: { cartChanged: false }
  };
  const ready = pickup(profile.store, profile.prepMinutes, now);
  const convo = [
    { role: 'system', content: profile.systemPrompt },
    { role: 'system', content: 'Menu (use these exact ids in tool calls): ' + JSON.stringify(phoneMenu(menu)) },
    ...history,
    { role: 'system', content: `Now: ${ready.now}. Kitchen is ${ready.open ? 'open' : 'closed'}; an order placed now is ready ${ready.open ? 'in ' : ''}${ready.say}. Caller ID: ${callerId ? 'available' : 'not available'}. Current order: ${JSON.stringify(currentOrder(state, menu, opts))}` }
  ];
  const toolLog = [];
  const usage = { requests: 0, input: 0, cached: 0, output: 0 };

  for (let step = 0; step < MAX_STEPS; step++) {
    const completion = await openai.chat.completions.create({ model, reasoning_effort: REASONING_EFFORT, messages: convo, tools, tool_choice: 'auto' });
    usage.requests++;
    usage.input += completion.usage?.prompt_tokens || 0;
    usage.cached += completion.usage?.prompt_tokens_details?.cached_tokens || 0;
    usage.output += completion.usage?.completion_tokens || 0;
    const msg = completion.choices[0].message;
    if (!msg.tool_calls?.length) return { reply: msg.content || TANGLED, state, toolLog, usage };
    convo.push(msg);
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}') || {}; } catch { /* the tool reports what is missing */ }
      const out = await runTool(call.function.name, args, state, menu, opts);
      state = out.state;
      toolLog.push({ name: call.function.name, args, ok: out.result.ok, error: out.result.error });
      convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(out.result) });
    }
  }
  return { reply: TANGLED, state, toolLog, usage };
}

module.exports = { runPhoneTurn };
