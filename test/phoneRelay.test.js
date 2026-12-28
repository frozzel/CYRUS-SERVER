const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const WebSocket = require('ws');
const menu = require('../data/harbor-menu.json');
const profile = require('../phone/config');
const { attach, sign, PATH } = require('../phone/relay');
const { createSession, LINES } = require('../phone/session');
const { memoryStore } = require('../phone/store');
const { takeTurn, transcript, cutShort } = require('../phone/call');

const pause = ms => new Promise(r => setTimeout(r, ms));
const add = (itemId, id = 'a') => ({ content: null, tool_calls: [{ id, function: { name: 'add_item', arguments: JSON.stringify({ itemId }) } }] });

// Fake OpenAI. reply(request, lastCallerLine) returns a message, or { message, wait } to be slow.
function fakeClient(reply, gap = 0) {
  const asked = [];
  return {
    asked,
    chat: { completions: { create: async (req, { signal } = {}) => {
      const said = req.messages.filter(m => m.role === 'user').at(-1)?.content;
      asked.push(said);
      const r = reply(req, said);
      const message = r.message || r;
      if (r.wait) await new Promise((ok, no) => { const t = setTimeout(ok, r.wait); signal?.addEventListener('abort', () => { clearTimeout(t); no(new Error('aborted')); }); });
      return (async function* () {
        for (const word of (message.content || '').match(/\S+\s*/g) || []) { if (gap) await pause(gap); signal?.throwIfAborted(); yield { choices: [{ delta: { content: word } }] }; }
        for (const [index, c] of (message.tool_calls || []).entries()) yield { choices: [{ delta: { tool_calls: [{ index, id: c.id, function: c.function }] } }] };
        yield { choices: [], usage: {} };
      })();
    } } }
  };
}

function session(client, extra = {}) {
  const store = memoryStore(), sent = [];
  const s = createSession({ send: m => sent.push(m), options: { store, menu, client, now: new Date('2027-01-05T17:00:00Z') }, ...extra });
  const say = voicePrompt => s.message({ type: 'prompt', voicePrompt, last: true });
  return { ...s, store, sent, say, start: async () => { s.message({ type: 'setup', callSid: 'CA1', from: '+14045550123' }); await s.idle(); }, spoken: () => sent.filter(m => m.type === 'text').map(m => m.token) };
}

test('sentences are spoken as they are ready; questions and claims wait for the whole answer', async () => {
  const out = [];
  const client = fakeClient(() => ({ content: 'We are open until ten tonight. Parking is behind the building. Can I get something started for you?' }), 5);
  const { reply, call } = await takeTurn({ callSid: 'x', text: 'Hours?', store: memoryStore(), menu, client, onText: t => out.push(t) });
  assert.deepEqual(out, ['We are open until ten tonight.', 'Parking is behind the building.', 'Can I get something started for you?']);
  assert.equal(reply, out.join(' '));
  assert.ok(call.turns[0].firstMs < call.turns[0].ms);
});

test('nothing is claimed out loud before the tool that makes it true has run', async () => {
  const out = [];
  let n = 0;
  const client = fakeClient(() => (++n === 1 ? { ...add('key-lime-pie'), content: "Sure thing. I've added a key lime pie. Anything else?" } : { content: 'We have fries or a pie.' }));
  await takeTurn({ callSid: 'x', text: 'What do you have?', store: memoryStore(), menu, client, onText: t => out.push(t) });
  assert.deepEqual(out, ['Sure thing.', 'We have fries or a pie.']);
});

test('a call greets once, answers, and picks up again after a reconnect', async () => {
  const s = session(fakeClient(() => ({ content: 'We close at ten.' })));
  await s.start();
  s.say('When do you close?');
  await s.idle();
  await s.start();
  assert.deepEqual(s.spoken(), [profile.greeting, 'We close at ten.', LINES.back]);
  assert.ok(s.sent.every(m => m.type === 'text' && m.last === true));
});

test('two quick sentences become one turn, and three do not repeat the first', async () => {
  for (const lines of [['A key lime pie', 'and fries'], ['A key lime pie', 'and fries', 'and a coke']]) {
    const client = fakeClient(() => ({ message: { content: 'Got it.' }, wait: 60 }));
    const s = session(client);
    await s.start();
    for (const l of lines) { s.say(l); await pause(15); }
    await s.idle();
    assert.equal(client.asked.at(-1), lines.join(' '));
    const call = await s.store.getCall('CA1');
    assert.deepEqual(transcript(call).filter(m => m.role === 'user').map(m => m.content), [lines.join(' ')]);
    assert.deepEqual(s.spoken(), [profile.greeting, 'Got it.']);
  }
});

test('once she has started answering, the next thing said gets its own turn, in order', async () => {
  const client = fakeClient((req, said) => ({ content: said === 'Hours?' ? 'We close at ten tonight. We open again at eleven tomorrow morning.' : 'Behind the building.' }), 8);
  const s = session(client);
  await s.start();
  s.say('Hours?');
  await pause(70);
  s.say('And parking?');
  await s.idle();
  assert.deepEqual(client.asked, ['Hours?', 'And parking?']);
  assert.equal(s.spoken().at(-1), 'Behind the building.');
});

test('talking over her stops the rest and keeps only what was heard', async () => {
  const client = fakeClient((req, said) => ({ content: said === 'Hours?' ? 'We close at ten tonight. We open again at eleven tomorrow morning. Parking is behind the building.' : 'Sure.' }), 8);
  const s = session(client);
  await s.start();
  s.say('Hours?');
  await pause(70);
  s.message({ type: 'interrupt', utteranceUntilInterrupt: 'We close at' });
  s.say('Never mind');
  await s.idle();
  const call = await s.store.getCall('CA1');
  assert.equal(transcript(call)[2].content, 'We close at...');
  assert.ok(!s.spoken().includes('Parking is behind the building.'));
});

test('a cut-off read-back only counts once the caller heard the total', async () => {
  const said = 'Got it. I have a key lime pie. With tax that comes to $8.51. Is that right?';
  const after = async heard => {
    const store = memoryStore();
    await store.saveCall({ callSid: 'x', history: [{ role: 'assistant', content: said }], state: {}, turns: [] });
    await cutShort({ callSid: 'x', heard, store });
    return (await store.getCall('x')).history[0].content;
  };
  assert.equal(await after('Got it. I have a key'), 'Got it. I have a key...');
  assert.equal(await after('I have a key'), 'Got it. I have a key...');
  assert.equal(await after('I have a key lime pie. With tax that comes to eight dollars and fifty-one cents. Is'), said);
  assert.equal(await after('I have a key lime pie. With tax that comes to eight'), 'Got it. I have a key lime pie. With tax that comes to eight...');
  assert.equal(await after(''), '(cut off before she said anything)');
});

test('an order that is being placed is never cancelled or placed twice', async () => {
  const store = memoryStore();
  let saves = 0;
  const slow = { ...store, saveOrder: async o => { saves++; await pause(60); return store.saveOrder(o); } };
  const client = fakeClient(() => ({ content: 'You bet.' }));
  const { readBack } = require('../phone/speech');
  const state = { cart: { lines: [{ lineId: 1, itemId: 'key-lime-pie', name: 'Key Lime Pie', qty: 1, unitPrice: 795, modifiers: [], notes: '' }], nextLineId: 2 }, customer: { name: 'Sam', phone: '4045550123' }, status: 'open' };
  await store.saveCall({ callSid: 'CA1', callerId: '+14045550123', history: [{ role: 'assistant', content: readBack(state) }], state, turns: [] });
  const sent = [];
  const s = createSession({ send: m => sent.push(m), options: { store: slow, menu, client } });
  s.message({ type: 'setup', callSid: 'CA1', from: '+14045550123' });
  await s.idle();
  s.message({ type: 'prompt', voicePrompt: 'Yes', last: true });
  await pause(20);
  s.message({ type: 'prompt', voicePrompt: 'thank you', last: true });
  await s.idle();
  assert.equal(saves, 1);
  assert.equal((await store.getCall('CA1')).state.status, 'confirmed');
  assert.match(sent.map(m => m.token).join(' '), /You're all set, Sam/);
});

test('a slow answer gets a filler, and repeated failures end the call politely', async () => {
  const slow = session(fakeClient(() => ({ message: { content: 'Here you go.' }, wait: 60 })), { fillerMs: 20 });
  await slow.start();
  slow.say('Hi');
  await slow.idle();
  assert.deepEqual(slow.spoken().slice(1), [LINES.filler, 'Here you go.']);

  const error = console.error;
  console.error = () => {};
  const broken = session({ chat: { completions: { create: async () => { throw new Error('down'); } } } }, { letterMs: 0 });
  await broken.start();
  broken.say('Hi'); await broken.idle();
  broken.say('Hello?'); await broken.idle();
  console.error = error;
  assert.deepEqual(broken.spoken().slice(1), [LINES.trouble, LINES.giveUp]);
  await pause(10);
  assert.equal(broken.sent.at(-1).type, 'end');
});

test('a phone number typed on the keypad is passed on', async () => {
  const client = fakeClient(() => ({ content: 'Thanks.' }));
  const s = session(client);
  await s.start();
  for (const digit of '6785550199') s.message({ type: 'dtmf', digit });
  await s.idle();
  assert.deepEqual(client.asked, ['My number is 6785550199']);
});

test('only Twilio can connect, and only to the phone address', async t => {
  const server = http.createServer((req, res) => res.end());
  attach(server, { store: memoryStore(), menu, token: 'secret', client: fakeClient(() => ({ content: 'Hello.' })) });
  await new Promise(r => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const host = `127.0.0.1:${server.address().port}`;
  const dial = (path, signature) => new Promise(resolve => {
    const ws = new WebSocket(`ws://${host}${path}`, { headers: signature ? { 'x-twilio-signature': signature } : {} });
    ws.on('open', () => resolve(ws));
    ws.on('error', err => resolve(err.message));
  });
  assert.match(await dial(PATH), /403/);
  assert.match(await dial(PATH, sign('wrong', `wss://${host}${PATH}`)), /403/);
  assert.match(await dial('/other', sign('secret', `wss://${host}/other`)), /404/);
  const ws = await dial(PATH, sign('secret', `wss://${host}${PATH}`));
  const first = new Promise(r => ws.on('message', d => r(JSON.parse(d))));
  ws.send('not json');
  ws.send(JSON.stringify({ type: 'setup', callSid: 'CA9', from: '+14045550123' }));
  assert.deepEqual(await first, { type: 'text', token: profile.greeting, last: true });
  ws.close();
});

test('prices and phone numbers are written out for the voice', () => {
  const { aloud } = require('../phone/speech');
  assert.equal(aloud('That comes to $19.47.'), 'That comes to nineteen dollars and forty-seven cents.');
  assert.equal(aloud('onion rings for $1.50 more, $8.00, $0.75, $120.05'), 'onion rings for one dollar and fifty cents more, eight dollars, seventy-five cents, one hundred twenty dollars and five cents');
  assert.equal(aloud('I have 678-555-0199.'), 'I have six seven eight, five five five, zero one nine nine.');
  assert.equal(aloud('Ready today at 11:20 AM.'), 'Ready today at 11:20 AM.');
});

const quick = { quietMs: 25, letterMs: 0 };
test('silence: she checks once, then says goodbye and hangs up', async () => {
  const s = session(fakeClient(() => ({ content: 'Hi.' })), quick);
  await s.start();
  await pause(120);
  assert.deepEqual(s.spoken(), [profile.greeting, LINES.stillThere, LINES.bye]);
  assert.deepEqual(s.sent.at(-1), { type: 'end', handoffData: '{"reason":"silence"}' });
  s.close();
});

test('talking resets the silence count', async () => {
  const s = session(fakeClient(() => ({ content: 'We close at ten.' })), quick);
  await s.start();
  await pause(35);
  s.say('Hours?');
  await s.idle();
  await pause(35);
  assert.deepEqual(s.spoken(), [profile.greeting, LINES.stillThere, 'We close at ten.', LINES.stillThere]);
  s.close();
});

test('a call stops politely at the time limit and its minutes are counted once', async () => {
  const s = session(fakeClient(() => ({ content: 'Hi.' })), { callMinutes: 0.0005, letterMs: 0, pauseMs: 5 });
  await s.start();
  await pause(60);
  assert.equal(s.spoken().at(-1), LINES.timeUp);
  assert.equal(s.sent.at(-1).type, 'end');
  await s.close();
  await s.close();
  assert.deepEqual([...s.store.usage.values()], [1]);
});

test('near the limit she gives a heads-up before her next answer, once', async () => {
  const s = session(fakeClient(() => ({ content: 'We close at ten.' })), { callMinutes: 0.002, letterMs: 0 });
  await s.start();
  await pause(90);
  s.say('Hours?');
  await s.idle();
  s.say('Again?');
  await s.idle();
  assert.deepEqual(s.spoken(), [profile.greeting, LINES.almostUp, 'We close at ten.', 'We close at ten.']);
  s.message({ type: 'interrupt', utteranceUntilInterrupt: `${LINES.almostUp} We close` });
  await s.idle();
  assert.equal((await s.store.getCall('CA1')).history.at(-1).content, 'We close...');
  s.close();
});

test('at the limit she finishes her answer, waits for a reply to a question, then says the order is not in', async () => {
  let n = 0;
  const client = fakeClient(() => (++n === 1 ? add('key-lime-pie') : { message: { content: n === 2 ? 'Got the pie. Anything else?' : 'We close at ten.' }, wait: n === 2 ? 60 : 0 }));
  const s = session(client, { callMinutes: 0.0005, letterMs: 0, pauseMs: 200 });
  await s.start();
  s.say('A key lime pie');
  await pause(120); // the limit passed while she was working
  assert.equal(s.spoken().at(-1), 'Anything else?');
  assert.ok(!s.sent.some(m => m.type === 'end'));
  s.say('When do you close?');
  await s.idle();
  await pause(10);
  assert.deepEqual(s.spoken().slice(-2), ['We close at ten.', LINES.timeUpUnplaced]);
  assert.equal(s.sent.at(-1).type, 'end');
  s.close();
});

test('nobody can talk past the grace period', async () => {
  const s = session(fakeClient(() => ({ content: 'Anything else?' })), { callMinutes: 0.0005, letterMs: 0, pauseMs: 5000, graceMs: 80 });
  await s.start();
  const chatter = setInterval(() => s.say('Hmm'), 15);
  await pause(200);
  clearInterval(chatter);
  assert.equal(s.spoken().at(-1), LINES.timeUp);
  assert.equal(s.sent.at(-1).type, 'end');
  s.close();
});

test('limits: paused, monthly minutes, calls per caller, and your own number', async () => {
  const { refusal, settings, monthOf } = require('../phone/limits');
  const store = memoryStore();
  const limits = settings({ PHONE_MONTH_MINUTES: '10', PHONE_CALLS_PER_DAY: '2', PHONE_OWN_NUMBERS: '404-555-0123, (678) 555-0100' });
  const ask = (callerId, extra) => refusal({ callerId, store, limits: { ...limits, ...extra } });
  assert.equal(await ask('+17705550111'), null);
  for (const id of ['a1', 'a2']) await store.noteCall(id, { callerId: '+17705550111', voice: 'aoede' });
  assert.equal(await ask('+17705550111'), 'caller');
  assert.equal(await ask('+17705550222'), null);
  for (const id of ['b1', 'b2', 'b3']) await store.noteCall(id, { callerId: '+14045550123', voice: 'aoede' });
  assert.equal(await ask('+14045550123'), null, 'your own number is not limited per day');
  assert.equal(await ask('+17705550222', { paused: true }), 'paused');
  await store.addMinutes('a1', 10, monthOf());
  assert.equal(await ask('+14045550123'), 'month', 'the monthly cap covers everyone');
  assert.deepEqual([settings({}).callMinutes, settings({}).monthMinutes, settings({}).callsPerDay, settings({ PHONE_MONTH_MINUTES: '0' }).monthMinutes], [5, 150, 3, 0]);
  assert.equal(monthOf(new Date('2027-01-01T03:00:00Z')), '2026-12', 'months turn over at midnight in Atlanta');
});

test('Twilio routes: signature required, call connected, limits and failures get a spoken message', async t => {
  const express = require('express');
  const { createRouter } = require('../phone/route');
  const store = memoryStore();
  const app = express();
  app.use(express.json());
  app.use('/api/phone', createRouter({ store, menu, token: 'secret' }));
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const saved = { own: process.env.PHONE_OWN_NUMBERS, voice: process.env.PHONE_VOICE, paused: process.env.PHONE_PAUSED };
  process.env.PHONE_OWN_NUMBERS = '4045550123';
  delete process.env.PHONE_VOICE; delete process.env.PHONE_PAUSED;
  t.after(() => { server.close(); for (const [k, v] of Object.entries({ PHONE_OWN_NUMBERS: saved.own, PHONE_VOICE: saved.voice, PHONE_PAUSED: saved.paused })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const host = `127.0.0.1:${server.address().port}`;
  const post = async (path, fields, key = 'secret') => {
    const res = await fetch(`http://${host}/api/phone/${path}`, { method: 'POST', body: new URLSearchParams(fields), headers: { 'x-twilio-signature': sign(key, `https://${host}/api/phone/${path}`, fields) } });
    return { status: res.status, body: await res.text() };
  };
  const call = (n, from = '+17705550111') => post('incoming', { CallSid: `CA${n}`, From: from, To: '+14045550100' });

  assert.equal((await post('incoming', { CallSid: 'CA0', From: '+1' }, 'wrong')).status, 403);
  const first = await call(1);
  assert.match(first.body, new RegExp(`<Connect action="https://${host}/api/phone/ended"><ConversationRelay url="wss://${host}/api/phone/relay" ttsProvider="Google" voice="en-US-Chirp3-HD-Aoede"`));
  await call(2); await call(3);
  const fourth = await call(4);
  assert.match(fourth.body, /<Say.*line is resting.*<Hangup\/>/);
  assert.doesNotMatch(fourth.body, /ConversationRelay/);

  const voices = [];
  for (const n of [5, 6, 7, 8]) voices.push((await call(n, '+14045550123')).body.match(/ voice="([^"]+)"/)[1]);
  assert.equal(new Set(voices).size, 3);
  assert.equal(voices[3], voices[0], 'your own calls take turns through the voices');
  process.env.PHONE_VOICE = 'joanna';
  assert.match((await call(9, '+14045550123')).body, /Joanna-Neural/);
  process.env.PHONE_PAUSED = 'true';
  assert.match((await call(10, '+14045550123')).body, /line is resting/);

  assert.equal((await post('ended', { SessionStatus: 'ended', HandoffData: '{"reason":"done"}' })).body.includes('<Say'), false);
  assert.match((await post('ended', { SessionStatus: 'failed', ErrorCode: '39001' })).body, /having trouble with our phone line/);
});

test('Square: one key per call, test card in the sandbox, and the truth when Square is down', async () => {
  const { createPhonePos } = require('../phone/pos');
  const { readBack } = require('../phone/speech');
  const { buildCatalog } = require('../integrations/square/catalog');
  const cart = { lines: [{ lineId: 1, itemId: 'key-lime-pie', name: 'Key Lime Pie', qty: 1, unitPrice: 795, modifiers: [], notes: '' }], nextLineId: 2 };
  assert.equal(createPhonePos({ env: {} }), null, 'off unless POS_PROVIDER=square');
  const posts = [];
  let down = true;
  const money = amount => ({ amount, currency: 'USD' });
  const order = { id: 'SQ1', location_id: 'L1', total_money: money(851), total_tax_money: money(56), net_amounts: {}, line_items: [] };
  const makeClient = () => ({
    config: { environment: 'sandbox', locationId: 'L1' },
    get: async () => ({ order }),
    post: async (path, body) => { posts.push({ path, body }); if (down) throw new Error('Square is down'); return path === '/v2/orders' ? { order } : { payment: { id: 'P1', status: 'COMPLETED' } }; }
  });
  const anyId = new Proxy({}, { get: (_, k) => `id-${String(k)}` });
  const sendOrder = createPhonePos({ env: { POS_PROVIDER: 'square', POS_AUTOPAY_SANDBOX: 'true' }, makeClient, storeFor: () => ({ load: async () => anyId }) });

  const store = memoryStore();
  const state = { cart, customer: { name: 'Sam', phone: '4045550123' }, status: 'open' };
  await store.saveCall({ callSid: 'CA1', callerId: '+14045550123', history: [{ role: 'assistant', content: readBack(state) }], state, turns: [] });
  const error = console.error; console.error = () => {};
  const failed = await takeTurn({ callSid: 'CA1', text: 'Yes', store, menu, client: {}, sendOrder });
  console.error = error;
  assert.match(failed.reply, /didn't go through/);
  assert.equal(failed.call.state.status, 'open');
  assert.equal(store.orders.get('CA1').status, 'failed');

  down = false;
  await pause(5);
  await store.saveCall({ ...failed.call, history: [...failed.call.history, { role: 'assistant', content: readBack(state) }] });
  const ok = await takeTurn({ callSid: 'CA1', text: 'Yes', store, menu, client: {}, sendOrder });
  assert.match(ok.reply, /You're all set, Sam/);
  assert.equal(store.orders.size, 1);
  const saved = store.orders.get('CA1');
  assert.deepEqual([saved.status, saved.pos.orderId, saved.pos.paid, saved.pos.totalsMatch], ['sent_to_pos', 'SQ1', true, true]);
  const keys = posts.filter(p => p.path === '/v2/orders').map(p => p.body.idempotency_key);
  assert.match(keys[0], /^phone-CA1-/);
  assert.equal(keys[0], keys[1], 'the retry is the same request');
  const pickups = posts.filter(p => p.path === '/v2/orders').map(p => p.body.order.fulfillments[0].pickup_details.pickup_at);
  assert.equal(pickups[0], pickups[1]);
  assert.equal(posts[0].body.order.fulfillments[0].pickup_details.recipient.phone_number, '+14045550123');
});
