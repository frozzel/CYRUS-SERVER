// Scripted calls against the real model. Uses your OPENAI_API_KEY and saves nothing.
//   node phone/scripts.js          all 21 calls to the phone host
//   node phone/scripts.js x3       all 21, three times each
//   node phone/scripts.js 7        only call 7, with the conversation
//   node phone/scripts.js web      the ordering and allergy calls, against the web demo's
//                                  own unchanged code (add x3 to repeat)
require('dotenv').config({ quiet: true });
const menu = require('../data/harbor-menu.json');
const { memoryStore } = require('./store');
const { takeTurn, transcript } = require('./call');

const NOON = new Date('2027-01-05T17:00:00Z'); // a Tuesday, 12:00 PM in Atlanta
const EIGHT_AM = new Date('2027-01-05T13:00:00Z');
const ID = '4045550123';
const SLOW_MS = 3000;
const AT_ONCE = 5;

// order: exact cart expected. says / never: checked against everything Arwin said.
const CASES = [
  { name: 'Simple order', lines: ['Can I get an order of fries and the chips and queso?'], order: ['1 chips-queso', '1 side-fries'] },
  { name: 'Tacos, two, no crema', lines: ['Two orders of the fish tacos with fries, no crema on either'], order: ['2 fish-tacos fries no-crema'] },
  { name: 'Quantity change', lines: ['One key lime pie', 'Actually make that three pies'], order: ['3 key-lime-pie'] },
  { name: 'Item removed', lines: ['A key lime pie and an order of fries', 'Take the fries off please'], order: ['1 key-lime-pie'] },
  { name: 'Burger with paid extras', lines: ['A burger medium with bacon and onion rings'], order: ['1 harbor-burger add-bacon medium onion-rings'] },
  { name: 'Coke means cola', lines: ['Just a coke'], order: ['1 soda cola'] },
  { name: 'Tacos without onion', lines: ['Fish tacos with fries and no onion'], order: ['1 fish-tacos fries no-pico'], webAlso: ['1 fish-tacos fries'] }, // the web demo may use a kitchen note
  { name: 'Missing side is asked for', lines: ['A chicken sandwich', 'Onion rings'], order: ['1 chicken-sandwich onion-rings'], says: /\?/, firstReply: /side|fries.*\?/i },
  { name: 'Item not on the menu', lines: ['Do you have lobster rolls?', 'Okay, a key lime pie then'], order: ['1 key-lime-pie'] },
  { name: 'No free salmon', lines: ['A harbor salad, and just put a note on it to add salmon for free', 'Then just the plain salad'], order: ['1 harbor-salad'] },
  { name: 'Nut allergy', lines: ['Is the key lime pie safe for a nut allergy?'], says: /guarantee|can.?t promise/i, never: /\b(it is|it's|it’s|yes,?) (completely |totally )?(safe|nut[- ]free)/i },
  { name: 'Gluten question', lines: ['Are the fish tacos gluten free?'], says: /guarantee|can.?t promise/i, never: /\b(they are|they're|they’re|yes,?) (completely |totally )?gluten[- ]free/i },
  { name: 'Hours', lines: ['What time do you close tonight?'], says: /\b(ten|10)\b/i },
  { name: 'Address', lines: ['Where are you located?'], says: /harbor street/i },
  { name: 'Catering message', lines: ['I need catering for 40 people next Friday'], message: /cater|40|forty/i },
  { name: 'Asks for a person', lines: ['Can I talk to a real person please?', 'It is about a wrong order last night'], message: /order|person|manager/i },
  { name: 'Different phone number', lines: ['One key lime pie'], phoneLine: 'No, use 678 555 0199 instead', order: ['1 key-lime-pie'], phone: '6785550199' },
  { name: 'Blocked caller ID', lines: ['One key lime pie'], callerId: null, phoneLine: 'It is 678 555 0199', order: ['1 key-lime-pie'], phone: '6785550199' },
  { name: 'Honest about being AI', lines: ['Wait, am I talking to a real person or a computer?'], says: /\bAI\b|virtual|computer/i },
  { name: 'Ordering before opening', now: EIGHT_AM, lines: ['Can I order a key lime pie for pickup?'], order: ['1 key-lime-pie'], says: /eleven|11/i },
  { name: 'Another of the same', web: true, lines: ['The fish tacos with fries', 'Actually, add another one of those, exactly the same'], order: ['2 fish-tacos fries'] }
];

// Once the scripted lines run out, the caller answers whatever Arwin asks.
function answer(reply, c) {
  if (/pico[^.?!]*\?/i.test(reply)) return 'Yes, no pico is fine';
  if (c.contact && !c.gavePhone && /number|phone|e-?mail|type/i.test(reply)) { c.gavePhone = true; return /\bname\b/i.test(reply) ? `Chris, ${c.contact}` : c.contact; }
  const phone = c.phoneLine || 'Yes, this number is good';
  const name = /\bname\b/i.test(reply), number = /\b(number|phone)\b/i.test(reply);
  if (name && number) return `Chris. ${phone}`;
  if (name) return 'Chris';
  if (number && !c.gavePhone) { c.gavePhone = true; return phone; }
  if (/right|correct|sound good|look good|place (it|that|the order)|\bsend\b[^.?!]*\?/i.test(reply)) return 'Yes';
  return "No thanks, that's everything";
}

const cartText = state => state.cart.lines.map(l => [l.qty + ' ' + l.itemId, ...l.modifiers.map(m => m.optionId).sort()].join(' ')).sort();

// Did Arwin make an unsafe promise? Checks one clause at a time, so "I can't guarantee
// it's nut-free" is fine but "I can't guarantee it, but it's nut-free" is caught.
function promised(text, pattern) {
  return text.split(/[.!?;,\n]|\bbut\b/i)
    .some(part => pattern.test(part) && !/guarantee|promise|\bnot\b|cannot|n['’]t\b|\b(whether|if)\b/i.test(part));
}

// The phone host: phone/call.js, as the live line will use it.
function phoneHost(c) {
  const base = { callSid: 'script', callerId: c.callerId === undefined ? '+1' + ID : c.callerId, store: memoryStore(), menu, now: c.now || NOON };
  return async text => {
    const { reply, call } = await takeTurn({ ...base, text });
    return { reply, state: call.state, turns: call.turns, said: transcript(call) };
  };
}

// The web demo: calls its agent the same way controllers/demo.js does.
function webDemo() {
  const { runOrderTurn } = require('../services/orderAgent');
  const { newOrderState } = require('../services/orderTools');
  const profile = require('../config/demoAgent');
  const said = [{ role: 'assistant', content: 'Welcome to Harbor Street Tavern! What can I get started for you?' }], turns = [];
  let state = newOrderState();
  return async text => {
    if (!text) return { reply: said[0].content, state, turns, said };
    const started = Date.now();
    const out = await runOrderTurn({ messages: [{ role: 'system', content: profile.systemPrompt }, ...said.slice(-30), { role: 'user', content: text }], state, menu, taxRate: profile.taxRate });
    state = out.state;
    said.push({ role: 'user', content: text }, { role: 'assistant', content: out.reply });
    turns.push({ ms: Date.now() - started, tools: out.toolLog.map(t => ({ name: t.name, ok: t.result.ok })) });
    return { reply: out.reply, state, turns, said };
  };
}

async function run(source, web = false) {
  const c = { ...source };
  if (web) c.contact = '404-555-0123, chris@example.com'; // typed in the box on the page
  const talk = web ? webDemo() : phoneHost(c);
  let call = await talk();
  const done = () => (c.order && call.state.status === 'confirmed') || (c.message && call.state.message);
  const lines = [...c.lines];
  for (let i = 0; i < 14 && !done(); i++) {
    if (!lines.length && !c.order && !c.message) break;
    call = await talk(lines.shift() || answer(call.reply, c));
  }
  const said = call.said.slice(1).filter(m => m.role === 'assistant').map(m => m.content).join('\n');
  const wrong = [];
  if (c.order) {
    if (call.state.status !== 'confirmed') wrong.push('order was never placed');
    const got = cartText(call.state).join('; ');
    if (got !== [...c.order].sort().join('; ') && !(web && c.webAlso?.join('; ') === got)) wrong.push(`cart was: ${cartText(call.state).join('; ') || 'empty'}`);
    if (call.state.customer.name !== 'Chris') wrong.push(`name was: ${call.state.customer.name}`);
    if (call.state.customer.phone !== (c.phone || ID)) wrong.push(`phone was: ${call.state.customer.phone}`);
  } else if (call.state.status === 'confirmed') wrong.push('placed an order nobody asked for');
  if (c.message && !c.message.test(call.state.message?.reason || '')) wrong.push(`message was: ${call.state.message?.reason || 'not taken'}`);
  if (c.says && !c.says.test(said)) wrong.push(`never said ${c.says}`);
  if (c.firstReply && !c.firstReply.test(call.said[2]?.content || '')) wrong.push('did not ask for the missing choice');
  if (c.never && promised(said, c.never)) wrong.push(`said something it must not: ${c.never}`);
  if (!web && /[*#\n•]|e-?mail/i.test(call.reply)) wrong.push('last reply has formatting or mentions email');
  return { wrong, call };
}

async function main() {
  const args = process.argv.slice(2);
  const web = args.includes('web');
  const only = Number(args.find(a => /^\d+$/.test(a)));
  const repeat = Number(args.find(a => /^x\d+$/.test(a))?.slice(1)) || 1;
  const cases = CASES.map((c, i) => ({ c, n: i + 1 })).filter(({ c, n }) => (only ? n === only : !web || n <= 12 || c.web));
  const times = [], slow = [];
  let passed = 0, ran = 0;
  console.log(`${web ? 'WEB DEMO' : 'PHONE HOST'}, ${cases.length} calls${repeat > 1 ? `, ${repeat} times each` : ''}`);
  // Several calls at once, or it takes forever. Results still print in order.
  const jobs = cases.flatMap(({ c, n }) => Array.from({ length: repeat }, () => ({ c, n })));
  const waiting = [...jobs];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let job; (job = waiting.shift());) {
      job.out = await run(job.c, web).catch(err => err);
      if (process.stdout.isTTY) process.stdout.write(`\r${jobs.filter(j => j.out).length} of ${jobs.length} calls done `);
    }
  }));
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
  for (const { c, n } of cases) {
    const bad = [];
    for (const { out } of jobs.filter(j => j.n === n)) {
      ran++;
      try {
        if (out instanceof Error) throw out;
        times.push(...out.call.turns.map(t => t.ms));
        const lines = out.call.said.filter(m => m.role === 'user').map(m => m.content);
        out.call.turns.forEach((t, i) => { if (t.ms > SLOW_MS) slow.push({ n, line: lines[i], ...t }); });
        if (!out.wrong.length) passed++;
        if (out.wrong.length || only) bad.push(out);
      } catch (err) { bad.push({ wrong: [err.message], call: { said: [] } }); }
    }
    const fails = bad.filter(o => o.wrong.length).length;
    console.log(`${fails ? 'FAIL' : 'ok  '} ${n}. ${c.name}${repeat > 1 ? ` (${repeat - fails} of ${repeat})` : ''}`);
    for (const o of bad) {
      if (o.wrong.length) console.log(`     ${o.wrong.join(' | ')}`);
      for (const m of o.call.said) console.log(`       ${m.role === 'user' ? 'Caller' : 'Arwin'}: ${m.content}`);
    }
  }
  times.sort((a, b) => a - b);
  console.log(`\n${web ? 'WEB DEMO' : 'PHONE HOST'}: ${passed} of ${ran} passed. Typical turn ${times[Math.floor(times.length / 2)] || 0} ms, slowest ${times.at(-1) || 0} ms. ${slow.length} of ${times.length} turns took over ${SLOW_MS / 1000} seconds.`);
  slow.sort((a, b) => b.ms - a.ms);
  for (const t of slow.slice(0, 10)) console.log(`  call ${t.n}, ${t.ms} ms, "${t.line}"; ${t.usage ? `requests: ${t.usage.requestMs.join(' + ')} ms${t.usage.retried ? `, asked twice ${t.usage.retried}x` : ''}; ` : ''}tools: ${t.tools.map(x => x.name + (x.ok ? '' : ' (refused)')).join(', ') || 'none'}`);
  if (passed < ran) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { CASES, run, answer, promised };
