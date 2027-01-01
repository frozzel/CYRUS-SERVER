const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRouter } = require('../memory/mcp/route');
const { validate } = require('../memory/mcp/validate');
const { TOOLS } = require('../memory/mcp/tools');

const KEY = 'k'.repeat(64);

// Runs the endpoint with stand-in services: no database.
async function withEndpoint(services, run) {
  const before = [process.env.JOB_MEMORY_KEY, process.env.MEMORY_LOG];
  Object.assign(process.env, { JOB_MEMORY_KEY: KEY, MEMORY_LOG: 'off' });
  const app = express().use(express.json()).use('/memory/mcp', createRouter({ connect: async () => {}, services }));
  const listener = await new Promise((resolve) => { const l = app.listen(0, '127.0.0.1', () => resolve(l)); });
  const post = (method, params = {}, headers = { Authorization: `Bearer ${KEY}` }) => fetch(`http://127.0.0.1:${listener.address().port}/memory/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  const call = async (name, args) => (await (await post('tools/call', { name, arguments: args })).json()).result;
  try { await run({ post, call }); } finally {
    listener.closeAllConnections();
    listener.close();
    ['JOB_MEMORY_KEY', 'MEMORY_LOG'].forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}

test('mcp: only the right key gets in, and a short key locks everyone out', () => withEndpoint({}, async ({ post }) => {
  assert.equal((await post('tools/list', {}, {})).status, 401);
  assert.equal((await post('tools/list', {}, { Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await post('tools/list')).status, 200);
  assert.equal((await post('tools/list', {}, { 'x-api-key': KEY })).status, 200);
  process.env.JOB_MEMORY_KEY = 'short';
  assert.equal((await post('tools/list', {}, { Authorization: 'Bearer short' })).status, 401);
  delete process.env.JOB_MEMORY_KEY;
  assert.equal((await post('tools/list', {}, { Authorization: 'Bearer ' })).status, 401);
}));

test('mcp: the tools are listed, and calls reach the shared logic', async () => {
  const seen = [];
  await withEndpoint({ findContact: async (input) => { seen.push(input); return { contacts: [] }; } }, async ({ post, call }) => {
    const { result } = await (await post('tools/list')).json();
    assert.deepEqual(result.tools.map((t) => t.name), ['find_contact', 'save_contact', 'get_network', 'get_prospects', 'save_prospect', 'log_event', 'save_message_text', 'save_follow_up', 'get_profile', 'update_profile', 'get_briefing', 'get_opportunity', 'read_sent_file', 'save_opportunity', 'scan_job_boards', 'read_posting', 'check_jobs', 'save_found_jobs', 'save_company', 'save_resume_version', 'get_posts', 'save_post', 'start_inbox_run', 'finish_inbox_run', 'get_ui_week', 'save_ui_filing']);
    assert.deepEqual(JSON.parse((await call('find_contact', { name: 'Jane Doe' })).content[0].text), { contacts: [] });
  });
  assert.deepEqual(seen, [{ name: 'Jane Doe' }]);
});

test('mcp: unexpected errors do not reveal details', () => withEndpoint({ startInboxRun: async () => { throw new Error('secret-host failed'); } }, async ({ call }) => {
  const answer = await call('start_inbox_run', {});
  assert.equal(answer.isError, true);
  assert.doesNotMatch(answer.content[0].text, /secret-host/);
}));

test('mcp: input is checked before it reaches the database', () => {
  const schema = (name) => TOOLS.find((t) => t.name === name).inputSchema;
  assert.throws(() => validate(schema('find_contact'), { email: { $ne: null } }), /email must be text/);
  assert.throws(() => validate(schema('find_contact'), { phone: '1' }), /unknown field "phone"/);
  assert.throws(() => validate(schema('log_event'), { source: 'gmail' }), /needs "at"/);
  assert.throws(() => validate(schema('save_follow_up'), { action: 'delete' }), /must be one of/);
  assert.throws(() => validate(schema('log_event'), { source: 'import', at: 'x', kind: 'note', summary: 'x' }), /source must be one of/);
  validate(schema('finish_inbox_run'), { runId: 'x', results: { gmail: { reached: true, read: 3 } } });
});

test('mcp: the desktop version starts, lists the tools and keeps logs out of the protocol', async () => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'test', version: '1' });
  const problems = [];
  client.onerror = (err) => problems.push(err.message); // a log line on stdout would end up here
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [require('path').join(__dirname, '..', 'memory', 'mcp', 'stdio.js')],
    env: { ...process.env, MEMORY_LOG: 'debug' }, stderr: 'ignore'
  }));
  try {
    assert.equal((await client.listTools()).tools.length, 26);
    const answer = await client.callTool({ name: 'find_contact', arguments: { email: 1 } }); // refused before the database
    assert.match(answer.content[0].text, /email must be text/);
  } finally { await client.close(); }
  assert.deepEqual(problems, []);
});

test('mcp: connecting the desktop app keeps its other settings', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'claude-'));
  const file = path.join(dir, 'claude_desktop_config.json');
  const run = () => require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'memory', 'scripts', 'connect-desktop.js')], { env: { ...process.env, CLAUDE_CONFIG: file } });
  const original = { theme: 'dark', mcpServers: { mail: { command: 'x' } } };
  fs.writeFileSync(file, JSON.stringify(original));
  assert.equal(run().status, 0);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.equal(saved.theme, 'dark');
  assert.deepEqual(saved.mcpServers.mail, { command: 'x' });
  assert.ok(fs.existsSync(saved.mcpServers['job-memory'].args[0]));
  fs.writeFileSync(file, '{ broken');
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  fs.rmSync(dir, { recursive: true });
});
