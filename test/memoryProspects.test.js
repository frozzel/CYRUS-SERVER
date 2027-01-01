const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPipeline, countRequests, siteOf, laterOf } = require('../memory/services/prospects');
const { saveProspect } = require('../memory/services');
const { Prospect } = require('../memory/models');
const { TOOLS } = require('../memory/mcp/tools');
const { validate } = require('../memory/mcp/validate');

const now = new Date('2027-01-08T17:00:00Z');
const ago = (days, hours = 0) => new Date(now - days * 864e5 - hours * 36e5);

test('clients: requests from both lists share the 40 in 7 days', () => {
  const sent = (n, at, track) => Array.from({ length: n }, () => ({ requestedAt: at, track }));
  const some = countRequests([...sent(20, ago(3), 'job'), ...sent(1, ago(0, 1), 'client'), ...sent(9, ago(8), 'client'), { track: 'client' }], now);
  assert.deepEqual([some.last7Days, some.client7Days, some.job7Days, some.left7Days, some.clientToday, some.clientLeftToday], [21, 1, 20, 19, 1, 3]);
  assert.equal(countRequests(sent(38, ago(2), 'job'), now).clientLeftToday, 2); // the week runs out before the day does
  assert.equal(countRequests(sent(45, ago(2), undefined), now).clientLeftToday, 0);
});

test('clients: stages, results and people come together', () => {
  const history = (...stages) => stages.map((stage, i) => ({ stage, at: ago(9 - i) }));
  const p = buildPipeline({
    now, followUps: [{ contactId: 'ann', dueAt: ago(-3) }],
    contacts: [{ _id: 'ann', name: 'Ann', track: 'client', connection: 'connected' }, { _id: 'bob', name: 'Bob', track: 'client', connection: 'suggested', notes: 'Draft: Hi Bob' },
      { _id: 'lou', name: 'Lou', track: 'client', connection: 'pending', company: 'Studio' }, { _id: 'job', name: 'Job', connection: 'connected' }],
    events: [{ contactId: 'ann', kind: 'message', direction: 'out', at: ago(4), summary: 'Hi' }, { contactId: 'ann', kind: 'message', direction: 'in', triage: 'act_on', at: ago(2), summary: 'Yes' }],
    prospects: [
      { _id: 'foods', name: 'Foods', segment: 'distributor', stage: 'quoted', quote: 2500, contactIds: ['ann'], stageHistory: history('found', 'contacted', 'talking', 'quoted'), updatedAt: ago(1) },
      { _id: 'hall', name: 'Hall', segment: 'venue', stage: 'found', contactIds: ['bob'], stageHistory: history('found'), updatedAt: ago(1) },
      { _id: 'party', name: 'Party', segment: 'caterer', stage: 'lost', contactIds: [], stageHistory: history('found', 'contacted', 'lost'), updatedAt: ago(1) },
      { _id: 'nope', name: 'Nope', segment: 'venue', stage: 'skipped', closedReason: 'Too big', contactIds: [], stageHistory: history('found', 'skipped'), updatedAt: ago(2) }
    ]
  });
  assert.deepEqual(p.companies.map((c) => c.prospectId), ['foods', 'hall']); // the furthest first
  assert.deepEqual(p.closed.map((c) => c.prospectId), ['party', 'nope']);
  assert.deepEqual(p.results.all, { companies: 3, contacted: 2, accepted: 1, replied: 1, call: 1, quoted: 1, won: 0, quotedOpen: 2500, wonValue: 0 });
  assert.equal(p.results.venue.companies, 1); // skipped before anyone wrote
  assert.equal(p.companies[0].lastTalk.direction, 'in');
  assert.equal(p.companies[1].people[0].draft, 'Draft: Hi Bob');
  assert.match(p.closed[0].missing[0], /why it ended/);
  assert.deepEqual(p.peopleWithoutCompany.map((c) => c.contactId), ['lou']);
});

test('clients: a sale only moves forward by itself', () => {
  assert.equal(laterOf('found', 'contacted'), 'contacted');
  assert.equal(laterOf('quoted', 'talking'), 'quoted');
  for (const over of ['won', 'lost', 'skipped']) assert.equal(laterOf(over, 'talking'), over);
  assert.equal(laterOf(undefined, 'contacted'), 'contacted');
});

test('clients: bad input is refused before anything is saved', async () => {
  const schema = TOOLS.find((t) => t.name === 'save_prospect').inputSchema;
  assert.throws(() => validate(schema, { quote: '2500' }), /quote must be/);
  assert.throws(() => validate(schema, { segment: 'bank' }), /segment must be one of/);
  await assert.rejects(saveProspect({ name: 'X' }), /a name and a segment/);
  await assert.rejects(saveProspect({ name: 'X', segment: 'venue', website: 'not a site' }), /web address/);
  assert.equal(siteOf('https://www.Acme.com/about'), 'acme.com');
  await assert.rejects(new Prospect({ _id: 'x', name: 'X', segment: 'venue', loggedBy: 't', quote: -1 }).validate(), /quote/);
});
