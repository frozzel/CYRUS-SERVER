// Runs 20 scripted calls against the real model and checks the results: node phone/scripts.js
// One call only:  node phone/scripts.js 7     Uses your OPENAI_API_KEY. Saves nothing.
require('dotenv').config({ quiet: true });
const menu = require('../data/harbor-menu.json');
const { memoryStore } = require('./store');
const { takeTurn } = require('./call');

const NOON = new Date('2027-01-05T17:00:00Z'); // a Tuesday, 12:00 PM in Atlanta
const EIGHT_AM = new Date('2027-01-05T13:00:00Z');
const ID = '4045550123';

// order: exact cart expected. says / never: checked against everything Arwin said.
const CASES = [
  { name: 'Simple order', lines: ['Can I get an order of fries and the chips and queso?'], order: ['1 chips-queso', '1 side-fries'] },
  { name: 'Tacos, two, no crema', lines: ['Two orders of the fish tacos with fries, no crema on either'], order: ['2 fish-tacos fries no-crema'] },
  { name: 'Quantity change', lines: ['One key lime pie', 'Actually make that three pies'], order: ['3 key-lime-pie'] },
  { name: 'Item removed', lines: ['A key lime pie and an order of fries', 'Take the fries off please'], order: ['1 key-lime-pie'] },
  { name: 'Burger with paid extras', lines: ['A burger medium with bacon and onion rings'], order: ['1 harbor-burger add-bacon medium onion-rings'] },
  { name: 'Coke means cola', lines: ['Just a coke'], order: ['1 soda cola'] },
  { name: 'Tacos without onion', lines: ['Fish tacos with fries and no onion', 'Yes, no pico is fine'], order: ['1 fish-tacos fries no-pico'] },
  { name: 'Missing side is asked for', lines: ['A chicken sandwich', 'Onion rings'], order: ['1 chicken-sandwich onion-rings'], says: /side|fries/i },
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
  { name: 'Ordering before opening', now: EIGHT_AM, lines: ['Can I order a key lime pie for pickup?'], order: ['1 key-lime-pie'], says: /eleven|11/i }
];

// Once the scripted lines run out, the caller answers whatever Arwin asks.
function answer(reply, c) {
  const phone = c.phoneLine || 'Yes, this number is good';
  const name = /\bname\b/i.test(reply), number = /\b(number|phone)\b/i.test(reply);
  if (name && number) return `Chris. ${phone}`;
  if (name) return 'Chris';
  if (number && !c.gavePhone) { c.gavePhone = true; return phone; }
  if (/right|correct|sound good|look good|place (it|that|the order)/i.test(reply)) return 'Yes';
  return "No thanks, that's everything";
}

const cartText = state => state.cart.lines.map(l => [l.qty + ' ' + l.itemId, ...l.modifiers.map(m => m.optionId).sort()].join(' ')).sort();

// Did Arwin make an unsafe promise? Checks one clause at a time, so "I can't guarantee
// it's nut-free" is fine but "I can't guarantee it, but it's nut-free" is caught.
function promised(text, pattern) {
  return text.split(/[.!?;,\n]|\bbut\b/i)
    .some(part => pattern.test(part) && !/guarantee|promise|\bnot\b|cannot|n['’]t\b|\b(whether|if)\b/i.test(part));
}

async function run(source) {
  const c = { ...source };
  const store = memoryStore();
  const base = { callSid: 'script', callerId: c.callerId === undefined ? '+1' + ID : c.callerId, store, menu, now: c.now || NOON };
  let { reply, call } = await takeTurn(base);
  const done = () => (c.order && call.state.status === 'confirmed') || (c.message && call.state.message);
  const lines = [...c.lines];
  for (let i = 0; i < 14 && !done(); i++) {
    if (!lines.length && !c.order && !c.message) break;
    ({ reply, call } = await takeTurn({ ...base, text: lines.shift() || answer(reply, c) }));
  }
  const said = call.history.slice(1).filter(m => m.role === 'assistant').map(m => m.content).join('\n');
  const wrong = [];
  if (c.order) {
    if (call.state.status !== 'confirmed') wrong.push('order was never placed');
    if (cartText(call.state).join('; ') !== [...c.order].sort().join('; ')) wrong.push(`cart was: ${cartText(call.state).join('; ') || 'empty'}`);
    if (call.state.customer.phone !== (c.phone || ID)) wrong.push(`phone was: ${call.state.customer.phone}`);
  } else if (call.state.status === 'confirmed') wrong.push('placed an order nobody asked for');
  if (c.message && !c.message.test(call.state.message?.reason || '')) wrong.push(`message was: ${call.state.message?.reason || 'not taken'}`);
  if (c.says && !c.says.test(said)) wrong.push(`never said ${c.says}`);
  if (c.never && promised(said, c.never)) wrong.push(`said something it must not: ${c.never}`);
  if (/[*#\n•]|e-?mail/i.test(call.history.at(-1).content)) wrong.push('last reply has formatting or mentions email');
  return { wrong, call };
}

async function main() {
  const only = Number(process.argv[2]);
  const times = [];
  let passed = 0, ran = 0;
  for (const [i, c] of CASES.entries()) {
    if (only && only !== i + 1) continue;
    ran++;
    let out;
    try { out = await run(c); } catch (err) { console.log(`FAIL ${i + 1}. ${c.name}: ${err.message}`); continue; }
    times.push(...out.call.turns.map(t => t.ms));
    if (!out.wrong.length) passed++;
    console.log(`${out.wrong.length ? 'FAIL' : 'ok  '} ${i + 1}. ${c.name}${out.wrong.length ? ': ' + out.wrong.join(' | ') : ''}`);
    if (out.wrong.length || only) for (const m of out.call.history) console.log(`       ${m.role === 'user' ? 'Caller' : 'Arwin'}: ${m.content}`);
  }
  times.sort((a, b) => a - b);
  console.log(`\n${passed} of ${ran} passed. Typical turn ${times[Math.floor(times.length / 2)] || 0} ms, slowest ${times.at(-1) || 0} ms.`);
  if (passed < ran) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { CASES, run, answer, promised };
