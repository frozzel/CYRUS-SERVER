const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNetwork, addNote } = require('../memory/services/network');
const { saveContact } = require('../memory/services');
const { samePerson, linkedinName } = require('../memory/services/names');
const { isRepeat } = require('../memory/services/mergeContacts');

test('network: everyone lands in the right group', () => {
  const now = new Date('2026-12-28T17:00:00Z');
  const at = (day) => new Date(`2026-12-${day}T15:00:00Z`);
  const ids = (list) => list.map((p) => p.contactId);
  const contacts = [
    { _id: 'new', name: 'New', company: 'Olo', connection: 'connected' },
    { _id: 'wrote', name: 'Wrote', company: 'Toast', connection: 'connected' },
    { _id: 'answered', name: 'Answered', company: 'RDS', connection: 'connected' },
    { _id: 'asked', name: 'Asked', company: 'Popmenu', connection: 'pending', requestedAt: at(20) },
    { _id: 'old', name: 'Old', connection: 'pending' }, { _id: 'scam', name: 'Scam', connection: 'connected', flagged: true }, { _id: 'mail', name: 'Mail', company: 'X' }, { _id: 'idea', name: 'Idea', company: 'PAR', connection: 'suggested' }
  ];
  const message = (contactId, direction, day, extra) => ({ contactId, kind: 'message', direction, at: at(day), summary: 's', ...extra });
  const n = buildNetwork({
    contacts, now,
    events: [message('wrote', 'out', 21), { contactId: 'new', kind: 'note', at: at(22), summary: 'connected' }, message('answered', 'out', 20), message('answered', 'in', 23, { triage: 'act_on' }), message('mail', 'in', 23, { triage: 'fyi' })],
    followUps: [{ contactId: 'wrote', dueAt: at(29) }],
    jobs: [{ _id: 'olo-se', company: 'Olo', role: 'SE', status: 'found' }, { _id: 'par', company: 'PAR', role: 'TAM', status: 'applied' }, { _id: 'gone', company: 'Gone', role: 'X', status: 'declined' }, { _id: 'anon', company: 'Client not named', role: 'Y', status: 'inquiry' }],
    companies: [{ name: 'Vox AI', tier: '2 - Remote' }, { name: 'Loman AI', tier: '1 - Voice AI' }, { name: 'Toast', tier: '1 - Remote' }]
  });
  assert.deepEqual(ids(n.owedAnAnswer), ['answered']);
  assert.deepEqual(ids(n.suggestedNotDecided), ['idea']);
  assert.deepEqual(ids(n.connectedNotWrittenTo), ['new']);
  assert.equal(n.connectedNotWrittenTo[0].jobsThere[0].opportunityId, 'olo-se');
  assert.deepEqual(n.waitingForAnswer.map((p) => [p.contactId, p.days, +p.followUpDue]), [['wrote', 7, +at(29)]]);
  assert.deepEqual(n.pendingRequests.map((p) => [p.contactId, p.days]), [['asked', 8], ['old', undefined]]);
  assert.deepEqual(n.jobsWithNoOneInside.map((j) => j.opportunityId), ['par']);
  assert.deepEqual(n.targetsWithNoOne.map((c) => c.company), ['Loman AI', 'Vox AI']);
  assert.deepEqual(n.totals, { people: 7, connected: 3, pending: 2, suggested: 1 });
});

test('network: new notes keep the old ones until there is no room', async () => {
  assert.equal(addNote('2026-12-01: Old', ' New ', '2026-12-28'), '2026-12-01: Old\n2026-12-28: New');
  assert.equal(addNote(undefined, 'First', '2026-12-28'), '2026-12-28: First');
  const full = addNote(`a${'x'.repeat(1500)}\nb${'y'.repeat(450)}`, 'z'.repeat(300), '2026-12-28');
  assert.ok(full.length <= 2000 && full.startsWith('b') && full.endsWith('z'));
  await assert.rejects(saveContact({ company: 'X' }), /Give a contactId/);
});

test('network: a name that LinkedIn shortens is still the same person', () => {
  assert.ok(samePerson('Michael Z.', 'Michael Zone') && samePerson('michael zone', 'Michael Z') && samePerson('Kun Zhu, Ph.D.', 'Kun Zhu'));
  assert.ok(!samePerson('Michael Zone', 'Michael Zhang') && !samePerson('Michael Z.', 'Michael Stone') && !samePerson('Mary Z.', 'Michael Zone') && !samePerson('Michael', 'Michael Zone') && !samePerson('', ''));
  assert.equal(linkedinName('https://www.linkedin.com/in/Michael-Zone/?x=1'), 'michael-zone');
  const at = new Date('2026-12-24T22:54:00Z');
  const sent = { kind: 'message', direction: 'out', at, summary: 'a' };
  assert.ok(isRepeat(sent, { ...sent, summary: 'other words' }));
  assert.ok(!isRepeat(sent, { ...sent, direction: 'in' }) && !isRepeat(sent, { ...sent, at: new Date(+at + 3600e3), summary: 'b' }));
});

test('network: job contacts and client contacts never mix', async () => {
  const now = new Date('2026-12-30T17:00:00Z');
  const contacts = [
    { _id: 'before', name: 'Before', company: 'Olo', connection: 'suggested' }, // saved before tracks existed
    { _id: 'job', name: 'Job', company: 'PAR', connection: 'pending', track: 'job' },
    { _id: 'agency', name: 'Agency', company: 'Studio', connection: 'suggested', track: 'client' }
  ];
  const records = { contacts, now, events: [], followUps: [], jobs: [{ _id: 'home', company: 'Home Depot', status: 'applied' }], companies: [{ name: 'Vox AI' }] };
  const job = buildNetwork(records);
  assert.deepEqual([job.suggestedNotDecided.map((p) => p.contactId), job.pendingRequests.map((p) => p.contactId), job.totals.people], [['before'], ['job'], 2]);
  const client = buildNetwork({ ...records, track: 'client' });
  assert.deepEqual([client.suggestedNotDecided.map((p) => p.contactId), client.totals.people], [['agency'], 1]);
  assert.deepEqual([client.jobsWithNoOneInside, client.targetsWithNoOne], [[], []]);
  await assert.rejects(saveContact({ name: 'X', track: 'client', opportunityId: 'y' }), /belong to a job/);
});
