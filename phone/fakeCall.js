// A pretend Twilio: makes calls over a real WebSocket on your Mac, with the real AI.
//   node phone/fakeCall.js     Uses your OPENAI_API_KEY. No Twilio account, database or Square.
require('dotenv').config({ quiet: true });
const http = require('http');
const WebSocket = require('ws');
const { attach, sign, PATH } = require('./relay');
const { memoryStore } = require('./store');
const { transcript } = require('./call');
const { answer } = require('./scripts');
const menu = require('../data/harbor-menu.json');

const TOKEN = 'pretend-twilio-token';
const pause = ms => new Promise(r => setTimeout(r, ms));
const cart = call => call.state.cart.lines.map(l => [`${l.qty} ${l.itemId}`, ...l.modifiers.map(m => m.optionId).sort()].join(' ')).sort().join('; ');

async function main() {
  const store = memoryStore();
  let done = () => {};
  const server = http.createServer((req, res) => res.end());
  attach(server, { store, menu, token: TOKEN, sendOrder: null, now: new Date('2027-01-05T17:00:00Z'), onTurn: t => done(t) });
  await new Promise(r => server.listen(0, r));
  const host = `127.0.0.1:${server.address().port}`;
  const firsts = [];
  let calls = 0, passed = 0;

  const connect = signature => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}${PATH}`, { headers: signature ? { 'x-twilio-signature': signature } : {} });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });

  async function dial() {
    const ws = await connect(sign(TOKEN, `wss://${host}${PATH}`));
    const callSid = `CAfake${++calls}`;
    const heard = [];
    let gotText = () => {};
    ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'text') { heard.push(m.token); gotText(); } });
    const send = m => ws.send(JSON.stringify(m));
    const greeted = new Promise(r => { gotText = r; });
    send({ type: 'setup', callSid, from: '+14045550123', to: '+14045550100', direction: 'inbound' });
    await greeted;
    // Says each line, then waits for one finished turn.
    const say = async (...lines) => {
      const turn = new Promise(r => { done = r; });
      for (const l of lines) { send({ type: 'prompt', voicePrompt: l, lang: 'en-US', last: true }); if (lines.length > 1) await pause(150); }
      const t = await turn;
      if (t.error) throw t.error;
      if (t.firstMs !== undefined) firsts.push({ ms: t.firstMs, text: t.text, order: t.call.turns.at(-1).tools.length > 0 });
      return t;
    };
    return { ws, send, say, heard, callSid };
  }

  async function check(name, job) {
    try {
      const problem = await job();
      if (!problem) passed++;
      console.log(`${problem ? 'FAIL' : 'ok  '} ${name}${problem ? `: ${problem}` : ''}`);
    } catch (err) { console.log(`FAIL ${name}: ${err.message}`); }
  }
  const finishCall = async (line, t) => {
    const c = {};
    for (let i = 0; i < 8 && t.call.state.status !== 'confirmed'; i++) t = await line.say(answer(t.reply, c));
    return t;
  };

  await check('Strangers are turned away (no signature, then a wrong one)', async () => {
    for (const s of [undefined, sign('wrong-token', `wss://${host}${PATH}`)]) {
      const got = await connect(s).then(ws => { ws.close(); return 'let in'; }, err => err.message);
      if (!/403/.test(got)) return got;
    }
  });
  await check('A full order, start to finish', async () => {
    const line = await dial();
    await line.say('Hi, can I get the fish tacos with fries and no onion?');
    let t = await line.say('And a coke');
    t = await finishCall(line, t);
    line.ws.close();
    for (const m of transcript(t.call)) console.log(`       ${m.role === 'user' ? 'Caller' : 'Arwin'}: ${m.content}`);
    if (t.call.state.status !== 'confirmed') return 'order was never placed';
    if (cart(t.call) !== '1 fish-tacos fries no-pico; 1 soda cola') return `cart was: ${cart(t.call)}`;
    if (store.orders.size !== 1) return `${store.orders.size} orders saved`;
  });
  await check('Two quick sentences are taken together', async () => {
    const line = await dial();
    const t = await line.say('Can I get a key lime pie', 'and an order of fries');
    line.ws.close();
    if (cart(t.call) !== '1 key-lime-pie; 1 side-fries') return `cart was: ${cart(t.call) || 'empty'}`;
  });
  await check('Talking over her keeps only what the caller heard', async () => {
    const line = await dial();
    await line.say('What are your hours?');
    line.send({ type: 'interrupt', utteranceUntilInterrupt: "We're open", durationUntilInterruptMs: 700 });
    const t = await line.say('Never mind. Just an order of fries please');
    line.ws.close();
    const kept = transcript(t.call)[2].content;
    if (kept !== "We're open...") return `history kept: ${kept}`;
    if (cart(t.call) !== '1 side-fries') return `cart was: ${cart(t.call) || 'empty'}`;
  });

  server.close();
  const plain = firsts.filter(f => !f.order).map(f => f.ms), order = firsts.filter(f => f.order).map(f => f.ms);
  const mid = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
  console.log(`\n${passed} of 4 passed.`);
  console.log(`Time to her first words: plain replies ${mid(plain)} ms typical, ${Math.max(0, ...plain)} slowest; order changes ${mid(order)} ms typical, ${Math.max(0, ...order)} slowest.`);
  process.exit(passed === 4 ? 0 : 1);
}

main();
