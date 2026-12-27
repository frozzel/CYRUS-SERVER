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
  assert.equal(await after('I have a key lime pie. With tax that comes to $8.51. Is'), said);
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
  const broken = session({ chat: { completions: { create: async () => { throw new Error('down'); } } } });
  await broken.start();
  broken.say('Hi'); await broken.idle();
  broken.say('Hello?'); await broken.idle();
  console.error = error;
  assert.deepEqual(broken.spoken().slice(1), [LINES.trouble, LINES.giveUp]);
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
