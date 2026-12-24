const test = require('node:test');
const assert = require('node:assert/strict');
const { getConfig, usernameOf } = require('../memory/config');
const { connection } = require('../memory/db');
const log = require('../memory/log');
const { findSecret } = require('../memory/models/fields');
const { Contact, Opportunity, Event, FollowUp, InboxRun } = require('../memory/models');

// Built in pieces so that secret scanners don't mistake this made-up login for a real one.
const URI = ['mongodb+srv://job_memory_app', 's3cret@cluster0.example.mongodb.net/'].join(':');

// Runs fn and returns what it logged.
function captureLogs(level, fn) {
  const lines = [];
  const realLog = console.log;
  const before = process.env.MEMORY_LOG;
  process.env.MEMORY_LOG = level;
  console.log = (line) => lines.push(String(line));
  try { fn(); } finally {
    console.log = realLog;
    if (before === undefined) delete process.env.MEMORY_LOG; else process.env.MEMORY_LOG = before;
  }
  return lines;
}

async function problems(doc) {
  try { await doc.validate(); return []; } catch (err) { return Object.keys(err.errors || { error: err }); }
}

const event = (extra = {}) => ({
  source: 'gmail', sourceId: 'm1', at: new Date(), kind: 'message', summary: 'Asked for a call', loggedBy: 'job-inbox', ...extra
});

test('config: needs its own connection string and always uses job_memory', () => {
  assert.throws(() => getConfig({}), /JOB_MEMORY_URI is not set/);
  assert.throws(() => getConfig({ JOB_MEMORY_URI: 'http://x' }), /must start with/);
  assert.throws(() => getConfig({ JOB_MEMORY_URI: 'mongodb+srv://u:<password>@h/' }), /placeholder/);
  assert.equal(getConfig({ JOB_MEMORY_URI: `${URI}arwin` }).dbName, 'job_memory');
  assert.equal(usernameOf(URI), 'job_memory_app');
});

test("config: refuses Arwin's database login", () => {
  assert.throws(() => getConfig({ JOB_MEMORY_URI: URI, MONGODB_URI: URI }), /Arwin's database login/);
  assert.doesNotThrow(() => getConfig({ JOB_MEMORY_URI: URI, MONGODB_URI: 'mongodb+srv://frozzel:x@h/' }));
});

test('nothing connects just by loading the module', () => {
  assert.equal(connection.readyState, 0);
});

test('a query without a connection fails at once instead of hanging', async () => {
  const started = Date.now();
  await assert.rejects(Event.findOne({}).exec());
  assert.ok(Date.now() - started < 2000);
});

test('logs mask passwords, keys and email addresses', () => {
  const [line] = captureLogs('info', () => log.fail(`bad login for ${URI}`, { who: 'jane.doe@example.com', auth: 'Bearer abc123' }));
  assert.doesNotMatch(line, /s3cret|jane\.doe|abc123/);
  assert.match(line, /\*\*\*/);
});

test('names and summaries are logged only at debug level', () => {
  const write = () => { log.ok('event saved', { id: 'm1' }); log.detail('from', { name: 'Jane Doe' }); };
  assert.equal(captureLogs('off', write).length, 0);
  assert.equal(captureLogs('info', write).length, 1);
  assert.equal(captureLogs('debug', write).length, 2);
});

test('a good record of each kind passes', async () => {
  const good = [
    new Contact({ _id: 'jane-doe', name: 'Jane Doe', emails: ['Jane@Example.com'] }),
    new Opportunity({ _id: 'acme-se', company: 'Acme', status: 'applied' }),
    new Event(event({ contactId: 'jane-doe', opportunityId: 'acme-se', triage: 'act_on', draft: { where: 'gmail', status: 'saved' } })),
    new FollowUp({ opportunityId: 'acme-se', what: 'Check in', dueAt: new Date(), createdBy: 'job-search' }),
    new InboxRun({ startedAt: new Date(), sources: { gmail: { reached: true, read: 3 }, icloud: { reached: false, problem: 'Mac asleep' } } })
  ];
  for (const doc of good) assert.deepEqual(await problems(doc), [], doc.constructor.modelName);
  assert.equal(good[0].emails[0], 'jane@example.com');
});

test('bad data is refused', async () => {
  assert.deepEqual(await problems(new Opportunity({ _id: 'acme-se', company: 'Acme', status: 'maybe' })), ['status']);
  assert.deepEqual(await problems(new Opportunity({ _id: 'Acme SE', company: 'Acme', status: 'applied' })), ['_id']);
  assert.deepEqual(await problems(new Event(event({ sourceId: undefined }))), ['sourceId']);
  assert.deepEqual(await problems(new Event(event({ summary: 'x'.repeat(1001) }))), ['summary']);
  assert.ok((await problems(new FollowUp({ what: 'Nobody', dueAt: new Date(), createdBy: 'x' }))).includes('opportunityId'));
  assert.throws(() => new Event(event({ fullEmailBody: 'long text' })), /strict mode/i);
});

test('secrets are refused, and ordinary job details are not', async () => {
  assert.match(findSecret('SSN 123-45-6789'), /Social Security/);
  assert.match(findSecret('card 4111 1111 1111 1111'), /card number/);
  assert.match(findSecret(`use ${URI}`), /database password/);
  for (const fine of [
    'Call 404-555-0123 on 2026-12-23', 'LinkedIn job 4499572428', 'Req #6539726, $55-65/hr', 'reqId 5001234977406',
    'https://www.linkedin.com/feed/update/urn:li:activity:7541231631546601472/'
  ]) assert.equal(findSecret(fine), null, fine);
  const doc = new Event(event({ summary: 'His SSN is 123-45-6789' }));
  await assert.rejects(doc.validate(), (err) => /Social Security/.test(err.message) && !/6789/.test(err.message));
  const row = new Event(event({ trackerRow: { contactInfo: 'card 4111 1111 1111 1111' } }));
  await assert.rejects(row.validate(), (err) => /a card number/.test(err.message) && !/1111/.test(err.message));
});

test('follow-ups for the same opportunity and person share one subject', async () => {
  const make = (contactId) => new FollowUp({ opportunityId: 'acme-se', contactId, what: 'x', dueAt: new Date(), createdBy: 'x' });
  const [a, b, c] = [make('jane-doe'), make('jane-doe'), make(undefined)];
  await Promise.all([a.validate(), b.validate(), c.validate()]);
  assert.equal(a.subject, b.subject);
  assert.notEqual(a.subject, c.subject);
});
