// The routes that reach real contacts or send mail must stay shut without the key.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const KEY = 'test-admin-key-0123456789';
const tts = require.resolve('../Utils/tts');
require.cache[tts] = { loaded: true, exports: async () => ({}) };
const hubspot = require('../services/hubspot');

async function withServer(env, run) {
  const names = ['ADMIN_API_KEY', 'HUBSPOT_MCP_ENABLED', 'EMAIL_USER', 'EMAIL_PASS', 'NOTIFICATION_EMAIL'];
  const before = names.map(name => process.env[name]);
  names.forEach(name => { delete process.env[name]; });
  Object.assign(process.env, env);
  const app = express().use(express.json());
  app.use('/api/hubspot', require('../routes/hubspot'));
  app.use('/api/avatar', require('../routes/avatar'));
  app.use('/mcp', require('../routes/mcp'));
  const listener = await new Promise(resolve => { const l = app.listen(0, '127.0.0.1', () => resolve(l)); });
  const call = (method, path, { key, body } = {}) => fetch(`http://127.0.0.1:${listener.address().port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key && { 'x-admin-key': key }) }, ...(body && { body: JSON.stringify(body) })
  });
  try { await run(call); } finally {
    listener.closeAllConnections();
    listener.close();
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}

const HUBSPOT = ['search-contact', 'create-lead', 'create-ticket'].map(name => `/api/hubspot/${name}`);
const LIST_TOOLS = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

test('hubspot routes and the test email refuse everyone without the right key', async t => {
  const reached = ['searchContact', 'createLead', 'createTicket'].map(name => t.mock.method(hubspot, name, async () => ({})));
  for (const env of [{ ADMIN_API_KEY: KEY }, {}, { ADMIN_API_KEY: 'short' }]) {
    await withServer(env, async call => {
      for (const key of [undefined, 'wrong', 'short']) {
        for (const path of HUBSPOT) assert.equal((await call('POST', path, { key, body: { email: 'a@example.org' } })).status, 401, path);
        assert.equal((await call('GET', '/api/avatar/test-email', { key })).status, 401);
      }
    });
  }
  assert.equal(reached.reduce((sum, fn) => sum + fn.mock.callCount(), 0), 0);
});

test('the right key opens the hubspot routes and the test email', async t => {
  t.mock.method(hubspot, 'searchContact', async email => ({ status: true, email }));
  await withServer({ ADMIN_API_KEY: KEY }, async call => {
    const found = await call('POST', HUBSPOT[0], { key: KEY, body: { email: 'a@example.org' } });
    assert.deepEqual([found.status, await found.json()], [200, { status: true, email: 'a@example.org' }]);
    assert.equal((await call('GET', '/api/avatar/test-email', { key: KEY })).status, 400); // past the lock: no mail settings here
  });
});

test('the mcp endpoint is off by default, and locked when it is on', async () => {
  await withServer({ ADMIN_API_KEY: KEY }, async call => {
    assert.equal((await call('POST', '/mcp', { key: KEY, body: LIST_TOOLS })).status, 404);
  });
  await withServer({ ADMIN_API_KEY: KEY, HUBSPOT_MCP_ENABLED: 'true' }, async call => {
    assert.equal((await call('POST', '/mcp', { body: LIST_TOOLS })).status, 401);
    assert.equal((await call('GET', '/mcp')).status, 401);
    const answer = await call('POST', '/mcp', { key: KEY, body: LIST_TOOLS });
    assert.equal(answer.status, 200);
    assert.match(await answer.text(), /create_lead/);
  });
});

test('visitors can still talk to Arwin without a key', async () => {
  await withServer({}, async call => {
    assert.equal((await call('POST', '/api/avatar/talk', { body: {} })).status, 400); // asks for a message, not a key
  });
});
