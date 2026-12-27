// One caller turn on the phone line: ask the model, run its tool calls, repeat until it
// answers in words. Separate from services/orderAgent.js so phone changes never touch the web demo.
const OpenAI = require('openai');
const { CHAT_MODEL, REASONING_EFFORT } = require('../config/models');
const { menuForPrompt } = require('../services/orderAgent');
const { tools, runTool, currentOrder } = require('./orderTools');
const { pickup } = require('./hours');
const { readBack, placed: placedLine } = require('./speech');
const profile = require('./config');

const MAX_STEPS = 6;
const TANGLED = 'Sorry, I missed that. Could you say it one more time?';

// The web demo's compact menu plus each item's description, so Arwin knows what's in a dish.
function phoneMenu(menu) {
  const about = new Map(menu.map(m => [m.itemId, m.description]));
  return menuForPrompt(menu).map(m => ({ ...m, description: about.get(m.itemId) }));
}

const YES = /^(yes|yeah|yep|yup|correct|right|sure|ok|okay|perfect|sounds good|looks good|all good|that['’]?s (right|correct|good|it|perfect))([\s,.!]+(yes|please|thanks|thank you|it is|that['’]?s (right|correct|good|it)|sounds good|perfect|correct|right))*[\s,.!]*$/i;

// Keep anything useful the model said next to a checkout call, but not its own version of
// the question or the total, which the code is about to say.
const extraWords = content => (content || '').split(/(?<=[.!?])\s+/).filter(x => x && !/\?|\$|\btotal\b|\btax\b/i.test(x)).join(' ');

// OpenAI is now and then slow to answer a single request. If one takes longer than
// HEDGE_MS, ask again and use whichever answers first. Costs a fraction of a cent.
const HEDGE_MS = 1500;
async function askModel(openai, body, usage) {
  const started = Date.now();
  const controllers = [];
  const send = () => {
    const c = new AbortController();
    controllers.push(c);
    return openai.chat.completions.create(body, { signal: c.signal });
  };
  const first = send();
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, HEDGE_MS, 'late'); });
  try {
    let completion = await Promise.race([first, late]);
    if (completion === 'late') {
      usage.retried++;
      completion = await Promise.any([first, send()]).catch(err => { throw err.errors?.[0] || err; });
    }
    usage.requests++;
    usage.requestMs.push(Date.now() - started);
    usage.input += completion.usage?.prompt_tokens || 0;
    usage.cached += completion.usage?.prompt_tokens_details?.cached_tokens || 0;
    usage.output += completion.usage?.completion_tokens || 0;
    return completion.choices[0].message;
  } finally {
    clearTimeout(timer);
    first.catch(() => {});
    controllers.forEach(c => c.abort());
  }
}

// history: OpenAI messages for this call, ending with what the caller just said. It keeps
// Arwin's earlier tool calls, so he can see what he already rang in. Returns `added`, the
// new messages to put on the end.
// The prompt and menu go first and never change during a call, so OpenAI can cache them.
async function runPhoneTurn({ history, state, menu, callerId, placeOrder, client, now = new Date(), model = CHAT_MODEL }) {
  const openai = client || new OpenAI({ timeout: 10000, maxRetries: 1 });
  const said = role => history.filter(m => m.role === role && m.content).map(m => m.content);
  const arwinSaid = said('assistant'), callerLines = said('user');
  const latest = callerLines.at(-1) || '', lastArwin = arwinSaid.at(-1) || '';
  const opts = {
    taxRate: profile.taxRate, prepMinutes: profile.prepMinutes, store: profile.store,
    callerId, placeOrder, now, arwinSaid,
    askedNumber: arwinSaid.some(t => /\b(number|phone)\b/i.test(t)),
    heard: { callerSaid: callerLines.join('\n'), latest, lastArwin }
  };
  const ready = pickup(profile.store, profile.prepMinutes, now);
  const convo = [
    { role: 'system', content: profile.systemPrompt },
    { role: 'system', content: 'Menu (use these exact ids in tool calls): ' + JSON.stringify(phoneMenu(menu)) },
    ...history,
    { role: 'system', content: `Now: ${ready.now}. Kitchen is ${ready.open ? 'open' : 'closed'}; an order placed now is ready ${ready.open ? 'in ' : ''}${ready.say}. Caller ID: ${callerId ? 'available' : 'not available'}. Already rung in, do not add these again: ${JSON.stringify(currentOrder(state, menu, opts))}` }
  ];
  const toolLog = [];
  const added = [];
  const finish = reply => {
    added.push({ role: 'assistant', content: reply });
    return { reply, state, toolLog, usage, added };
  };
  const usage = { requests: 0, input: 0, cached: 0, output: 0, retried: 0, requestMs: [] };

  // A plain "yes" to the read-back needs no thinking: place the order right away.
  if (state.status === 'open' && state.cart.lines.length && state.customer?.phone && lastArwin.endsWith(readBack(state)) && YES.test(latest.trim())) {
    const out = await runTool('confirm_order', { guestConfirmed: true }, state, menu, opts);
    state = out.state;
    toolLog.push({ name: 'confirm_order', args: {}, ok: out.result.ok, error: out.result.error });
    return finish(out.result.ok ? placedLine(state.customer.name, ready) : "I'm sorry, that didn't go through on my end. Want me to try it again?");
  }

  for (let step = 0; step < MAX_STEPS; step++) {
    const msg = await askModel(openai, { model, reasoning_effort: REASONING_EFFORT, messages: convo, tools, tool_choice: 'auto' }, usage);
    if (!msg.tool_calls?.length) return finish(msg.content || TANGLED);
    const asking = { role: 'assistant', content: msg.content || null, tool_calls: msg.tool_calls };
    convo.push(asking);
    added.push(asking);
    let placed = false, refused = false, line = null;
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}') || {}; } catch { /* the tool reports what is missing */ }
      const out = await runTool(call.function.name, args, state, menu, opts);
      state = out.state;
      toolLog.push({ name: call.function.name, args, ok: out.result.ok, error: out.result.error });
      if (call.function.name === 'confirm_order' && out.result.ok) placed = true;
      if (!out.result.ok) refused = true;
      if (out.line) line = out.line;
      const answer = { role: 'tool', tool_call_id: call.id, content: JSON.stringify(out.result) };
      convo.push(answer);
      added.push(answer);
    }
    if (placed) return finish(placedLine(state.customer.name, ready));
    if (line && !refused) return finish([extraWords(msg.content), line].filter(Boolean).join(' '));
  }
  return finish(TANGLED);
}

module.exports = { runPhoneTurn };
