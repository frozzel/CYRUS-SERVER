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

const FINISHED = /that['’]?s (it|all|everything)|that['’]?ll (be|do)|that will (be|do)|nothing else|no thanks|i['’]?m (good|done|all set)|\bname\b/i;

// Things only the code should say (questions next to a checkout, totals), or that aren't
// true until a tool has run ("I added that"). Held back until the model's whole answer is in.
const WAIT = /\?|\$|\b(total|tax|add(ed|ing)?|put|chang\w*|remov\w*|plac\w*|order)\b/i;

// Speaks a turn piece by piece. Safe sentences go out as soon as they're complete; the
// first one that has to wait holds everything after it, so nothing comes out of order.
function speaker(onText) {
  const spoken = [];
  let buffer = '', waiting = false;
  const say = text => {
    const t = text.trim();
    if (!t) return;
    spoken.push(t);
    onText?.(t);
  };
  return {
    say,
    text: () => spoken.join(' '),
    // More of the model's answer arrived.
    hear(delta) {
      buffer += delta;
      let end;
      while (!waiting && (end = buffer.search(/[.!?]\s/)) !== -1) {
        const sentence = buffer.slice(0, end + 1);
        if (WAIT.test(sentence)) { waiting = true; break; }
        say(sentence);
        buffer = buffer.slice(end + 1);
      }
    },
    // The model finished. keep: it was talking to the caller, not about to use a tool.
    end(keep) {
      const rest = buffer;
      buffer = ''; waiting = false;
      if (keep) say(rest);
      return rest;
    }
  };
}

// Keep anything useful the model said next to a checkout call, but not its own version of
// the question or the total, which the code is about to say.
const extraWords = content => (content || '').split(/(?<=[.!?])\s+/).filter(x => x && !/\?|\$|\btotal\b|\btax\b/i.test(x)).join(' ');

// One streamed request. Resolves at the first piece of the answer; read() gets the rest.
async function openStream(openai, body, signal) {
  const stream = await openai.chat.completions.create({ ...body, stream: true, stream_options: { include_usage: true } }, { signal });
  const parts = stream[Symbol.asyncIterator]();
  const first = await parts.next();
  return async onDelta => {
    const msg = { content: '', tool_calls: [] };
    let usage;
    for (let part = first; !part.done; part = await parts.next()) {
      usage = part.value.usage || usage;
      const delta = part.value.choices?.[0]?.delta;
      if (delta?.content) { msg.content += delta.content; onDelta(delta.content); }
      for (const t of delta?.tool_calls || []) {
        const call = (msg.tool_calls[t.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (t.id) call.id = t.id;
        if (t.function?.name) call.function.name += t.function.name;
        if (t.function?.arguments) call.function.arguments += t.function.arguments;
      }
    }
    return { msg, usage };
  };
}

// OpenAI is now and then slow to start answering. If nothing has arrived after HEDGE_MS,
// ask again and use whichever starts first. Costs a fraction of a cent.
const HEDGE_MS = 1200;
async function askModel(openai, body, usage, onDelta, signal) {
  const started = Date.now();
  const tries = [];
  const send = () => {
    const c = new AbortController();
    const stop = () => c.abort();
    signal?.addEventListener('abort', stop);
    const attempt = { close: () => { signal?.removeEventListener('abort', stop); c.abort(); } };
    tries.push(attempt);
    const open = openStream(openai, body, c.signal).then(read => ({ read, attempt }));
    open.catch(() => {});
    return open;
  };
  let timer;
  try {
    const first = send();
    const late = new Promise(resolve => { timer = setTimeout(resolve, HEDGE_MS, 'late'); });
    let winner = await Promise.race([first, late]);
    if (winner === 'late') {
      usage.retried++;
      winner = await Promise.any([first, send()]).catch(err => { throw err.errors?.[0] || err; });
    }
    tries.filter(t => t !== winner.attempt).forEach(t => t.close());
    signal?.throwIfAborted();
    const { msg, usage: used } = await winner.read(onDelta);
    signal?.throwIfAborted();
    usage.requests++;
    usage.requestMs.push(Date.now() - started);
    usage.input += used?.prompt_tokens || 0;
    usage.cached += used?.prompt_tokens_details?.cached_tokens || 0;
    usage.output += used?.completion_tokens || 0;
    return msg;
  } finally {
    clearTimeout(timer);
    tries.forEach(t => t.close());
  }
}

// history: OpenAI messages for this call, ending with what the caller just said. It keeps
// Arwin's earlier tool calls, so she can see what she already rang in. Returns `added`, the
// new messages to put on the end.
// onText(sentence) gets each sentence as soon as it can be spoken. signal cancels the turn.
// The prompt and menu go first and never change during a call, so OpenAI can cache them.
async function runPhoneTurn({ history, state, menu, callerId, placeOrder, client, onText, signal, now = new Date(), model = CHAT_MODEL }) {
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
  const voice = speaker(onText);
  const finish = line => {
    if (line) voice.say(line);
    const reply = voice.text();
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
    const msg = await askModel(openai, { model, reasoning_effort: REASONING_EFFORT, messages: convo, tools, tool_choice: 'auto' }, usage, voice.hear, signal);
    const unsaid = voice.end(!msg.tool_calls.length);
    if (!msg.tool_calls.length) return finish(voice.text() ? null : TANGLED);
    const asking = { role: 'assistant', content: null, tool_calls: msg.tool_calls };
    convo.push(asking);
    added.push(asking);
    let placed = false, refused = false, line = null, ask = null, changed = false;
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}') || {}; } catch { /* the tool reports what is missing */ }
      const out = await runTool(call.function.name, args, state, menu, opts);
      state = out.state;
      toolLog.push({ name: call.function.name, args, ok: out.result.ok, error: out.result.error });
      if (call.function.name === 'confirm_order' && out.result.ok) placed = true;
      if (out.ask) ask ??= out.ask;
      else if (!out.result.ok) refused = true;
      else if (/_item$/.test(call.function.name)) changed = true;
      if (out.line) line = out.line;
      const answer = { role: 'tool', tool_call_id: call.id, content: JSON.stringify(out.result) };
      convo.push(answer);
      added.push(answer);
    }
    if (placed) return finish(placedLine(state.customer.name, ready));
    // A missing side, temperature, sauce or flavor: the code asks, so only real choices are offered.
    if (ask && !refused) return finish(changed ? `Got it. ${ask}` : ask);
    // They just added something and didn't say they were done, so don't jump to their name.
    if (line && !refused && changed && !state.customer?.name && !FINISHED.test(latest)) return finish('Got it. Anything else?');
    if (line && !refused) return finish([extraWords(unsaid), line].filter(Boolean).join(' '));
  }
  return finish(TANGLED);
}

module.exports = { runPhoneTurn };
