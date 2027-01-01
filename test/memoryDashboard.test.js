const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createRouter } = require('../memory/api/route');

const PASSWORD = 'a-long-test-password';

// Runs the dashboard with stand-in services: no database.
async function withDashboard(services, run) {
  const names = ['JOB_MEMORY_KEY', 'JOB_DASHBOARD_PASSWORD', 'MEMORY_LOG'];
  const before = names.map((name) => process.env[name]);
  Object.assign(process.env, { JOB_MEMORY_KEY: 'k'.repeat(64), JOB_DASHBOARD_PASSWORD: PASSWORD, MEMORY_LOG: 'off' });
  const app = express().use(express.json()).use('/memory/dashboard', createRouter({ connect: async () => {}, services }));
  const listener = await new Promise((resolve) => { const l = app.listen(0, '127.0.0.1', () => resolve(l)); });
  const call = (path, { body, raw, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.address().port}/memory/dashboard${path}`, raw ? { method: 'POST', headers: { 'X-Dashboard': '1', ...headers }, body: raw } : body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1', ...headers }, body: JSON.stringify(body) } : { headers });
  const signIn = async () => (await call('/api/sign-in', { body: { password: PASSWORD } })).headers.get('set-cookie');
  try { await run({ call, signIn }); } finally {
    listener.closeAllConnections();
    listener.close();
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}

test('dashboard: nothing is readable without signing in', () => withDashboard({ getUiWeek: async () => ({ ok: true }) }, async ({ call, signIn }) => {
  for (const path of ['/api/overview', '/api/jobs/x', '/api/people/x', '/api/profile', '/api/companies', '/api/clients', '/api/resumes', '/api/posts', '/api/activity', '/api/unemployment']) assert.equal((await call(path)).status, 401);
  assert.equal((await call('/api/jobs', { body: { company: 'A', role: 'B' } })).status, 401);
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);

  const set = await signIn();
  assert.match(set, /HttpOnly; SameSite=Strict/);
  const cookie = set.split(';')[0];
  assert.equal((await call('/api/unemployment', { headers: { cookie } })).status, 200);
  const [expires, signature] = cookie.split('=')[1].split('.');
  assert.equal((await call('/api/unemployment', { headers: { cookie: `job_dashboard=${Number(expires) + 1000}.${signature}` } })).status, 401);
  process.env.JOB_DASHBOARD_PASSWORD = 'another-long-password'; // a new password signs everyone out
  assert.equal((await call('/api/unemployment', { headers: { cookie } })).status, 401);
}));

test('dashboard: wrong, missing and too short passwords are refused, then paused', () => withDashboard({}, async ({ call }) => {
  process.env.JOB_DASHBOARD_PASSWORD = 'short';
  assert.equal((await call('/api/sign-in', { body: { password: 'short' } })).status, 401);
  process.env.JOB_DASHBOARD_PASSWORD = PASSWORD;
  assert.equal((await call('/api/sign-in', { body: { password: { $ne: null } } })).status, 401);
  for (let i = 0; i < 6; i++) assert.equal((await call('/api/sign-in', { body: { password: 'nope' } })).status, 401);
  assert.equal((await call('/api/sign-in', { body: { password: PASSWORD } })).status, 429);
}));

test('dashboard: changes go to the shared logic, checked and only from the page', async () => {
  const seen = [];
  await withDashboard({
    saveOpportunity: async (input) => { seen.push(input); return { saved: true }; },
    getUiWeek: async () => { throw new Error('secret-host failed'); }
  }, async ({ call, signIn }) => {
    const cookie = (await signIn()).split(';')[0];
    assert.equal((await call('/api/jobs/toast', { body: { status: 'interview' }, headers: { cookie } })).status, 200);
    assert.equal((await call('/api/jobs/toast', { body: { status: 'interview' }, headers: { cookie, 'X-Dashboard': '' } })).status, 403);
    assert.equal((await call('/api/jobs/toast', { body: { status: 'hired' }, headers: { cookie } })).status, 400);
    assert.equal((await call('/api/jobs/toast', { body: { opportunityId: 'other' }, headers: { cookie } })).status, 400);
    assert.match((await (await call('/api/jobs', { body: { company: 'Toast' }, headers: { cookie } })).json()).error, /needs "role"/);
    const hidden = await call('/api/unemployment', { headers: { cookie } });
    assert.equal(hidden.status, 500);
    assert.doesNotMatch(await hidden.text(), /secret-host/);
  });
  assert.deepEqual(seen, [{ status: 'interview', opportunityId: 'toast', loggedBy: 'dashboard' }]);
});

test('dashboard: a PDF goes in whole and comes back as a PDF, only when signed in', async () => {
  const pdf = Buffer.from('%PDF-1.4 test \u0000\u0001');
  const seen = [];
  await withDashboard({
    saveFile: async (input) => { seen.push(input); return { saved: true }; },
    getFile: async () => ({ name: 'My "resume".pdf', data: pdf })
  }, async ({ call, signIn }) => {
    assert.equal((await call('/api/files/x')).status, 401);
    const cookie = (await signIn()).split(';')[0];
    const send = (data, type = 'application/pdf') => call('/api/jobs/toast/files?kind=resume&name=My%20resume.pdf', { raw: data, headers: { cookie, 'Content-Type': type } });
    assert.equal((await send(pdf)).status, 200);
    assert.equal((await send(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    const back = await call('/api/files/x', { headers: { cookie } });
    assert.equal(back.headers.get('content-type'), 'application/pdf');
    assert.deepEqual(Buffer.from(await back.arrayBuffer()), pdf);
  });
  assert.deepEqual(seen, [{ opportunityId: 'toast', kind: 'resume', name: 'My resume.pdf', data: pdf }]);
});

test('dashboard: a profile edit changes one line and leaves the rest alone', async () => {
  const { applyEdits } = require('../memory/services/profile');
  const { readProfile, writeLine, replaceLine, addLine } = await import('../memory/dashboard/profile-text.js');
  let text = '# Facts\nIntro.\n\n## Contact\n- Phone: 1\n- Phone: 1 (home)\n\n## Work\n| Dates | Title |\n| --- | --- |\n| 2020 | A \\| B |\n| 2021 | C |\n\nA note.\n\n## Never say\n- Last line';
  await withDashboard({
    getProfile: async () => ({ profile: text }),
    updateProfile: async ({ edits }) => { text = applyEdits(text, edits); return { saved: true }; }
  }, async ({ call, signIn }) => {
    const cookie = (await signIn()).split(';')[0];
    const send = (body, headers) => call('/api/profile', { body, headers: { cookie, ...headers } });
    const [, contact, work, never] = readProfile(text);
    assert.deepEqual(work.blocks.map((b) => b.kind), ['table', 'text']);
    assert.deepEqual(work.blocks[0].rows[0].cells, ['2020', 'A | B']);

    const phone = contact.blocks[0].items[0];
    const stale = replaceLine(text, phone.at, writeLine(phone, ['Phone:\n2']));
    assert.equal((await send(stale, { 'X-Dashboard': '' })).status, 403);
    assert.equal((await send({ find: 'x' })).status, 400);
    assert.equal((await send(stale)).status, 200);
    assert.match((await (await send(stale)).json()).error, /^Not found/); // already changed
    const row = work.blocks[0].rows[0];
    assert.equal((await send(replaceLine(text, row.at, writeLine(row, ['2020', 'A | D'])))).status, 200);
    const last = never.blocks[0];
    assert.equal((await send(addLine(text, last.end, '- Added'))).status, 200);
  });
  assert.equal(text, '# Facts\nIntro.\n\n## Contact\n- Phone: 2\n- Phone: 1 (home)\n\n## Work\n| Dates | Title |\n| --- | --- |\n| 2020 | A \\| D |\n| 2021 | C |\n\nA note.\n\n## Never say\n- Last line\n- Added');
});

test('dashboard: companies come with their jobs and people, and changes are checked', async () => {
  const { buildCompanyList } = require('../memory/services/companyList');
  const [par, toast, apex] = buildCompanyList({
    companies: [{ _id: 'apex', name: 'Apex Systems', tier: '3 - Recruiters' }, { _id: 'toast', name: 'Toast', tier: '1 - Remote', board: { type: 'greenhouse', token: 'toast' } }, { _id: 'par', name: 'PAR Technology (Brink POS)', tier: '1 - Atlanta' }],
    contacts: [{ _id: 'a', name: 'A', company: 'PAR Technology' }, { _id: 'b', name: 'B', company: 'Toastmasters' }, { _id: 'c', name: 'C', company: 'Toast', flagged: true }, { _id: 'd', name: 'D' }],
    jobs: [{ _id: 'j1', company: 'Toast', status: 'applied' }, { _id: 'j2', company: 'Client not named', via: 'Apex Systems', status: 'inquiry' }]
  });
  assert.deepEqual([par.companyId, par.people.map((p) => p.contactId), par.jobs], ['par', ['a'], []]);
  assert.deepEqual([toast.feed, toast.people, toast.jobs.map((o) => o.opportunityId)], ['greenhouse:toast', [], ['j1']]);
  assert.deepEqual(apex.jobs.map((o) => o.opportunityId), ['j2']);

  const seen = [];
  await withDashboard({ saveCompany: async (input) => { seen.push(input); return { saved: true }; } }, async ({ call, signIn }) => {
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.equal((await call('/api/companies', { body: { name: 'New' }, headers })).status, 200);
    assert.equal((await call('/api/companies', { body: { tier: '1' }, headers })).status, 400);
    assert.equal((await call('/api/companies/toast', { body: { notes: 'x', checkPages: false }, headers })).status, 200);
    assert.equal((await call('/api/companies/toast', { body: { companyId: 'other' }, headers })).status, 400);
    assert.equal((await call('/api/companies/toast', { body: { careful: false }, headers })).status, 400);
  });
  assert.deepEqual(seen, [{ name: 'New', careful: true }, { notes: 'x', checkPages: false, companyId: 'toast', careful: true }]);
});

test('dashboard: saving a company never changes another one or guesses a feed for a known one', async () => {
  const { Company } = require('../memory/models');
  const { saveCompany } = require('../memory/services');
  const list = [{ _id: 'olo', name: 'Olo' }, { _id: 'toast', name: 'Toast', board: { type: 'greenhouse', token: 'toast' } }];
  const query = (value) => ({ select: () => ({ lean: async () => value }) });
  const real = { find: Company.find, findById: Company.findById, create: Company.create, updateOne: Company.updateOne };
  const writes = [];
  let calls = 0;
  const http = async () => { calls += 1; return { ok: false, status: 404 }; };
  Object.assign(Company, { find: () => query(list), findById: (id) => query(list.find((c) => c._id === id)), create: async (doc) => writes.push(doc), updateOne: async (where, set) => writes.push([where, set]) });
  try {
    await assert.rejects(saveCompany({ name: 'Toast Inc', careful: true, http }), /already on the list/);
    await saveCompany({ companyId: 'olo', notes: 'x', careful: true, http });
    assert.equal(calls, 0);
    await assert.rejects(saveCompany({ companyId: 'olo', feed: 'lever:nope', careful: true, http }), /could not be read/);
    await assert.rejects(saveCompany({ companyId: 'gone', notes: 'x', careful: true, http }), /No company/);
    await saveCompany({ name: 'Olo Foods', careful: true, http });
  } finally { Object.assign(Company, real); }
  assert.deepEqual(writes, [[{ _id: 'olo' }, { $set: { notes: 'x' } }], { _id: 'olo-foods', name: 'Olo Foods' }]);
});

test('dashboard: a payment request is checked before it is saved', async () => {
  const seen = [];
  await withDashboard({ saveUiPayment: async (input) => { seen.push(input); return { saved: true }; } }, async ({ call, signIn }) => {
    const body = { weekEnding: '2026-12-26', submitted: '12/26/2026' };
    assert.equal((await call('/api/unemployment/payment', { body })).status, 401);
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.equal((await call('/api/unemployment/payment', { body, headers })).status, 200);
    assert.equal((await call('/api/unemployment/payment', { body: { ...body, confirmation: { $ne: 1 } }, headers })).status, 400);
  });
  assert.deepEqual(seen, [{ weekEnding: '2026-12-26', submitted: '12/26/2026' }]);
});

test('dashboard: posts are checked, and only the page can change them', async () => {
  const seen = [];
  await withDashboard({ savePost: async (input) => { seen.push(input); return { saved: true }; } }, async ({ call, signIn }) => {
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.equal((await call('/api/posts', { body: { topic: 'A' }, headers })).status, 200);
    assert.equal((await call('/api/posts', { body: { text: 'No topic' }, headers })).status, 400);
    assert.equal((await call('/api/posts/a', { body: { status: 'posted' }, headers })).status, 200);
    assert.equal((await call('/api/posts/a', { body: { status: 'live' }, headers })).status, 400);
    assert.equal((await call('/api/posts/a', { body: { postId: 'b' }, headers })).status, 400);
    assert.equal((await call('/api/posts/a', { body: { status: 'posted' }, headers: { ...headers, 'X-Dashboard': '' } })).status, 403);
  });
  assert.deepEqual(seen, [{ topic: 'A', loggedBy: 'dashboard' }, { status: 'posted', postId: 'a', loggedBy: 'dashboard' }]);
});

test('dashboard: a person opens by id', async () => {
  const seen = [];
  await withDashboard({ getPerson: async (input) => { seen.push(input); return { person: { contactId: 'jane-doe' }, history: [] }; } }, async ({ call, signIn }) => {
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.equal((await (await call('/api/people/jane-doe', { headers })).json()).person.contactId, 'jane-doe');
  });
  assert.deepEqual(seen, [{ contactId: 'jane-doe' }]);
});

test('dashboard: people are found by who they are and by what was said', async () => {
  const { Contact, Event } = require('../memory/models');
  const { searchPeople } = require('../memory/services');
  const { excerpt } = require('../memory/services/peopleSearch');
  assert.equal(excerpt(`${'a '.repeat(100)}rollout${' b'.repeat(100)}`, [/rollout/i]).replace(/[ab ]/g, ''), '…rollout…');
  assert.equal(excerpt('Hi', [/x/]), undefined);
  await assert.rejects(searchPeople({ search: ' a ' }), /at least 2/);

  const real = [Contact.find, Event.find];
  const asked = [];
  const jane = { _id: 'jane', name: 'Jane', company: 'Toast' };
  const sam = { _id: 'sam', name: 'Sam', company: 'Olo', flagged: true };
  Contact.find = (query) => { asked.push(query); return { lean: async () => (query._id ? [sam].filter((c) => query._id.$in.includes(c._id)) : [jane]) }; };
  const chain = { select: () => chain, sort: () => chain, limit: () => chain, lean: async () => [{ contactId: 'sam', summary: 'Short', messageText: 'We use Toast (POS) here' }, { contactId: 'sam', summary: 'older toast' }, { contactId: 'jane', summary: 'Asked about Toast' }] };
  Event.find = () => chain;
  try {
    const { people, more } = await searchPeople({ search: 'toast (pos' });
    assert.deepEqual(people.map((p) => [p.contactId, p.match, p.flagged]), [['jane', 'Asked about Toast', undefined], ['sam', 'We use Toast (POS) here', true]]);
    assert.equal(more, false);
    assert.equal(asked[0].$and.length, 2);
    assert.match('Toast (POS)', asked[0].$and[1].$or[0].name);
  } finally { [Contact.find, Event.find] = real; }

  await withDashboard({ searchPeople: async (input) => input }, async ({ call, signIn }) => {
    assert.equal((await call('/api/people?search=x')).status, 401);
    const headers = { cookie: (await signIn()).split(';')[0] };
    assert.deepEqual(await (await call('/api/people?search=jane', { headers })).json(), { search: 'jane' });
    assert.deepEqual(await (await call('/api/people?search[$ne]=1', { headers })).json(), { search: '' });
  });
});
