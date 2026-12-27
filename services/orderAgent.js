// One ordering turn: call GPT-4o with the order tools, run any tool calls,
// feed results back, and repeat until the model replies with text.

const { CHAT_MODEL, REASONING_EFFORT } = require('../config/models');
const OpenAI = require('openai');
const { tools, runTool } = require('./orderTools');
const { heardFrom, contactIn } = require('./orderGuards');

const MAX_STEPS = 6;

function menuForPrompt(menu) {
  // Compact menu the model can copy ids from. Prices in dollars for speech.
  return menu.filter(m => m.available !== false).map(m => ({
    itemId: m.itemId,
    name: m.name,
    price: (m.price / 100).toFixed(2),
    category: m.category,
    allergens: m.allergens,
    modifierGroups: (m.modifierGroups || []).map(g => ({
      groupId: g.groupId, name: g.name, required: !!g.required, max: g.max,
      options: g.options.map(o => ({ optionId: o.optionId, name: o.name, add: o.priceDelta ? (o.priceDelta / 100).toFixed(2) : undefined }))
    }))
  }));
}

// messages: OpenAI-format history (system prompt + references + chat history).
// state: order state from newOrderState() or the saved conversation.
// client: optional OpenAI client (inject a fake in tests).
async function runOrderTurn({ messages, state, menu, client, model = CHAT_MODEL, reasoningEffort = REASONING_EFFORT, taxRate }) {
  const heard = heardFrom(messages);
  // Save a typed phone number and email right away instead of relying on the model to.
  if (heard && state.status !== 'confirmed') state = { ...state, customer: { ...state.customer, ...contactIn(heard.latest) } };
  const openai = client || new OpenAI({ timeout: 20000, maxRetries: 1 });
  const convo = [
    ...messages,
    { role: 'system', content: 'Menu (use these exact ids in tool calls): ' + JSON.stringify(menuForPrompt(menu)) },
    { role: 'system', content: 'Current order: ' + JSON.stringify(runTool('get_order', {}, state, menu, { taxRate }).result) }
  ];
  let current = state;
  const toolLog = [];

  for (let step = 0; step < MAX_STEPS; step++) {
    const completion = await openai.chat.completions.create({ model, reasoning_effort: reasoningEffort, messages: convo, tools, tool_choice: 'auto' });
    const msg = completion.choices[0].message;
    if (!msg.tool_calls || !msg.tool_calls.length) {
      return { reply: msg.content || '', state: current, toolLog };
    }
    convo.push(msg);
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = {}; }
      const out = runTool(call.function.name, args, current, menu, { taxRate, heard });
      current = out.state;
      toolLog.push({ name: call.function.name, args, result: out.result });
      convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(out.result) });
    }
  }
  return {
    reply: "Sorry, I got a little tangled up there. Could you say that one more time?",
    state: current,
    toolLog
  };
}

module.exports = { runOrderTurn, menuForPrompt, MAX_STEPS };
