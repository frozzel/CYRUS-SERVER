const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRouter } = require('../phone/board');
const { memoryStore } = require('../phone/store');
const profile = require('../phone/config');
const dashboard = require('../memory/api/session');

const PASSWORD = 'a-long-test-password';
const ID = `CA${'a'.repeat(32)}`;

async function withBoard(store, run) {
  const names = ['JOB_MEMORY_KEY', 'JOB_DASHBOARD_PASSWORD', 'MEMORY_LOG'];
  const before = names.map(name => process.env[name]);
  Object.assign(process.env, { JOB_MEMORY_KEY: 'k'.repeat(64), JOB_DASHBOARD_PASSWORD: PASSWORD, MEMORY_LOG: 'off' });
  const app = express().use(express.json()).use('/phone', createRouter({ store }));
  app.use('/memory/dashboard', dashboard.requireSignIn, (req, res) => res.send('job search'));
  const listener = await new Promise(resolve => { const l = app.listen(0, '127.0.0.1', () => resolve(l)); });
  const call = (path, { body, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.address().port}${path}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1', ...headers }, body: JSON.stringify(body) } : { headers });
  const signIn = async () => (await call('/phone/api/sign-in', { body: { password: PASSWORD } })).headers.get('set-cookie');
  try { await run({ call, signIn }); } finally {
    listener.closeAllConnections();
    listener.close();
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}

const cart = { lines: [{ lineId: 1, itemId: 'key-lime-pie', name: 'Key Lime Pie', qty: 1, unitPrice: 795, modifiers: [], notes: '' }], nextLineId: 2 };
async function sample() {
  const store = memoryStore();
  await store.saveCall({
    callSid: ID, callerId: '+14045550123', createdAt: new Date(), voice: 'aoede',
    history: [
      { role: 'assistant', content: profile.greeting },
      { role: 'user', content: 'A key lime pie' },
      { role: 'assistant', content: 'Let me see.', tool_calls: [{ id: '1', function: { name: 'add_item', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: '1', content: '{"ok":true}' },
      { role: 'assistant', content: 'Got it. Anything else?' }
    ],
    state: { cart, customer: { name: 'Sam', phone: '4045550123' }, status: 'confirmed' },
    turns: [{ ms: 900, firstMs: 600, tools: [{ name: 'add_item', args: { itemId: 'key-lime-pie' }, ok: true }], usage: { input: 1000, cached: 0, output: 20 } }]
  });
  await store.saveOrder({ callSid: ID, cart, customer: { name: 'Sam', phone: '4045550123' }, status: 'sent_to_pos', pos: { orderId: 'SQ1', paid: true, total: 851, totalsMatch: true } });
  return store;
}

test('calls page: nothing without signing in, and the two pages never open each other', async () => withBoard(await sample(), async ({ call, signIn }) => {
  for (const path of ['/phone/api/calls', `/phone/api/calls/${ID}`]) assert.equal((await call(path)).status, 401);
  const page = await call('/phone/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await call('/phone/api/sign-in', { body: { password: 'nope' } })).status, 401);
  assert.equal((await call('/phone/api/sign-in', { body: { password: PASSWORD }, headers: { 'X-Dashboard': '' } })).status, 403);

  const set = await signIn();
  assert.match(set, /^phone_calls=.*Path=\/phone;.*HttpOnly; SameSite=Strict/);
  const cookie = set.split(';')[0];
  assert.equal((await call('/phone/api/calls', { headers: { cookie } })).status, 200);
  const value = cookie.split('=')[1];
  assert.equal((await call('/memory/dashboard', { headers: { cookie: `job_dashboard=${value}` } })).status, 401);
}));

test('calls page: transcript, what Arwin did, the order and Square', async () => {
  const store = await sample();
  await withBoard(store, async ({ call, signIn }) => {
    const headers = { cookie: (await signIn()).split(';')[0] };
    const get = async path => (await call(path, { headers })).json();
    const [first] = (await get('/phone/api/calls')).calls;
    assert.deepEqual([first.live, first.name, first.items, first.total, first.square.status, first.test], [true, 'Sam', 1, 851, 'sent_to_pos', false]);
    await store.addMinutes(ID, 2, '2027-01');
    const one = await get(`/phone/api/calls/${ID}`);
    assert.deepEqual(one.lines.map(l => [l.who, l.text]), [['arwin', profile.greeting], ['caller', 'A key lime pie'], ['arwin', 'Got it. Anything else?']]);
    assert.deepEqual([one.live, one.minutes, one.typicalMs, one.placed, one.lines[2].ms, one.lines[2].steps[0].name], [false, 2, 600, true, 600, 'add_item']);
    assert.equal(one.cost, 0.157);
    assert.equal((await call('/phone/api/calls/CAmissing', { headers })).status, 404);
  });
});

test('calls page: a call cut off by a restart is not live forever', async () => {
  const store = await sample();
  store.calls.get(ID).createdAt = new Date(Date.now() - 30 * 60000);
  await withBoard(store, async ({ call, signIn }) => {
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.equal((await (await call('/phone/api/calls', { headers })).json()).calls[0].live, false);
  });
});
