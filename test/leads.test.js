const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const Conversation = require('../models/conversations');
const hubspot = require('../services/hubspot');
const leads = require('../services/leads');

const problem = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });

// A small HubSpot: contacts by id, unique emails, notes.
function fakeHubspot(t, { contacts = {}, down } = {}) {
  const state = { contacts, notes: {}, calls: [], down, next: 100 };
  t.mock.method(axios, 'request', async ({ method, url, data }) => {
    const path = url.replace('https://api.hubapi.com', '');
    state.calls.push(`${method} ${path.split('?')[0]}`);
    assert.doesNotMatch(path, /\/v\d\//);
    if (state.down) throw problem(state.down);
    const [, , , , kind, key] = path.split('?')[0].split('/');
    const props = data?.properties;
    if (/bad-email/.test(props?.email)) throw problem(400, { message: 'INVALID_EMAIL' });
    const taken = props?.email && Object.values(state.contacts).find((c) => c.properties.email === props.email && c.id !== key);
    if (kind === 'contacts') {
      if (method === 'get') {
        const found = Object.values(state.contacts).find((c) => c.properties.email === decodeURIComponent(key));
        if (!found) throw problem(404);
        return { data: found };
      }
      if (taken) throw problem(409);
      if (method === 'post') { const id = String(state.next++); return { data: (state.contacts[id] = { id, properties: { ...props } }) }; }
      if (!state.contacts[key]) throw problem(404);
      Object.assign(state.contacts[key].properties, props);
      return { data: state.contacts[key] };
    }
    if (method === 'post') { const id = String(state.next++); state.notes[id] = { body: props.hs_note_body, contact: data.associations[0].to.id }; return { data: { id } }; }
    if (!state.notes[key]) throw problem(404);
    state.notes[key].body = props.hs_note_body;
    return { data: { id: key } };
  });
  return state;
}

// One conversation in "the database", with the claim and the updates.
function store(t, conv) {
  const apply = (update) => {
    for (const [k, v] of Object.entries(update.$set || {})) conv.set(k, v);
    for (const k of Object.keys(update.$unset || {})) conv.set(k, undefined);
  };
  t.mock.method(Conversation, 'findOneAndUpdate', async (_, update) => {
    if (conv.lead?.claimedUntil > new Date()) return null;
    apply(update);
    return Conversation.hydrate(conv.toObject());
  });
  t.mock.method(Conversation, 'updateOne', async (_, update) => apply(update));
  return conv;
}

function mail(t, { fail = 0 } = {}) {
  const sent = [];
  let tries = 0;
  t.mock.method(leads.transporter, 'sendMail', async (m) => {
    if (++tries <= fail) throw Object.assign(new Error('no'), { code: 'EAUTH' });
    sent.push(m);
    return { messageId: '1' };
  });
  return sent;
}

const setup = (t, contact, options = {}) => {
  process.env.HUBSPOT_TOKEN = 'test';
  delete process.env.HUBSPOT_OWNER_ID;
  t.after(() => { delete process.env.HUBSPOT_TOKEN; });
  t.mock.method(axios, 'post', async () => ({ data: { choices: [{ message: { content: 'Wants <b>a chatbot</b> & more.' } }] } }));
  for (const level of ['error', 'info']) t.mock.method(console, level, () => {});
  const conv = store(t, new Conversation({ conversationsId: 'c1', contact, messages: [{ role: 'user', text: 'Hi' }, { role: 'ai', text: 'Hello' }] }));
  return { conv, hs: fakeHubspot(t, options.hubspot), sent: mail(t, options.mail) };
};

test('a name with only an email is a lead: contact, note and email', async (t) => {
  const { conv, hs, sent } = setup(t, { name: 'Jamie Lee Smith', email: 'jamie@example.org' });
  await leads.afterTurn(conv);
  const [contact] = Object.values(hs.contacts);
  assert.deepEqual(contact.properties, { email: 'jamie@example.org', firstname: 'Jamie', lastname: 'Lee Smith', lifecyclestage: 'lead', hs_lead_status: 'NEW' });
  const [note] = Object.values(hs.notes);
  assert.equal(note.contact, contact.id);
  assert.match(note.body, /&lt;b&gt;a chatbot&lt;\/b&gt; &amp; more/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Phone: not given[\s\S]*HubSpot: saved as a new contact/);
  assert.equal(conv.converted, true);
  assert.equal(conv.hubspotLeadId, contact.id);
  assert.equal(conv.lead.claimedUntil, undefined);
  await leads.afterTurn(conv);
  assert.equal(sent.length, 1);
});

test('more details later update the same contact and note, without a second email', async (t) => {
  const { conv, hs, sent } = setup(t, { name: 'Jamie', email: 'jamie@example.org' });
  await leads.afterTurn(conv);
  conv.contact.phone = '4705550123';
  conv.contact.email = 'jamie@corrected.example';
  conv.messages.push({ role: 'user', text: '470-555-0123' });
  await leads.send('c1');
  assert.equal(Object.keys(hs.contacts).length, 1);
  assert.equal(Object.keys(hs.notes).length, 1);
  assert.equal(Object.values(hs.contacts)[0].properties.phone, '4705550123');
  assert.equal(Object.values(hs.contacts)[0].properties.email, 'jamie@corrected.example');
  assert.match(Object.values(hs.notes)[0].body, /4705550123/);
  assert.equal(sent.length, 1);
});

test('someone already in HubSpot keeps their details, and gets the note', async (t) => {
  const existing = { 7: { id: '7', properties: { email: 'client@example.org', firstname: 'Real', lifecyclestage: 'customer' } } };
  const { conv, hs, sent } = setup(t, { name: 'Fake Name', email: 'client@example.org', phone: '4705550123' }, { hubspot: { contacts: existing } });
  await leads.afterTurn(conv);
  assert.deepEqual(hs.contacts[7].properties, { email: 'client@example.org', firstname: 'Real', lifecyclestage: 'customer', phone: '4705550123', lastname: 'Name' });
  assert.match(sent[0].text, /already had/);
  conv.contact.phone = '4705559999';
  conv.messages.push({ role: 'user', text: 'new number' });
  await leads.send('c1');
  assert.equal(hs.contacts[7].properties.phone, '4705550123');
});

test('HubSpot down: the email still goes out, and the lead is saved later', async (t) => {
  const { conv, hs, sent } = setup(t, { name: 'Jamie', phone: '4705550123' }, { hubspot: { down: 503 } });
  await leads.afterTurn(conv);
  assert.match(sent[0].text, /could not be saved yet/);
  assert.equal(conv.lead.tries, 1);
  assert.ok(conv.lead.nextTry > new Date());
  hs.down = 0;
  await leads.send('c1');
  assert.equal(Object.keys(hs.contacts).length, 1);
  assert.equal(conv.lead.tries, 0);
  assert.equal(sent.length, 1);
});

test('email down: HubSpot is saved once, and the email goes out later', async (t) => {
  const { conv, hs, sent } = setup(t, { name: 'Jamie', email: 'jamie@example.org' }, { mail: { fail: 1 } });
  await leads.afterTurn(conv);
  assert.equal(conv.converted, false);
  await leads.send('c1');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /HubSpot: saved/);
  assert.equal(Object.keys(hs.contacts).length, 1);
  assert.equal(Object.keys(hs.notes).length, 1);
});

test('an email that HubSpot refuses does not lose the lead', async (t) => {
  const { conv, hs } = setup(t, { name: 'Jamie', email: 'jamie@bad-email' });
  await leads.afterTurn(conv);
  assert.equal(Object.values(hs.contacts)[0].properties.firstname, 'Jamie');
  assert.match(Object.values(hs.notes)[0].body, /jamie@bad-email/);
});

test('without a name it waits, and without a way to reach them it does nothing', async (t) => {
  const { conv, hs, sent } = setup(t, { email: 'jamie@example.org' });
  await leads.afterTurn(conv);
  assert.ok(conv.lead.readyAt);
  assert.equal(sent.length + hs.calls.length, 0);
  await leads.afterTurn(new Conversation({ conversationsId: 'c2', contact: { name: 'Jamie' } }));
  assert.equal(sent.length, 0);
});

test('a name said in any other way is still found, so the lead goes out at once', async (t) => {
  const { conv, hs, sent } = setup(t, { email: 'jamie@example.org', projectGoals: 'to call back' });
  t.mock.method(axios, 'post', async () => ({ data: { choices: [{ message: { content: JSON.stringify({ summary: 'A plumber.', name: 'Jamie Carter', needs: 'an after-hours assistant', budget: '$5,000', timeline: null }) } }] } }));
  await leads.afterTurn(conv);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Name: Jamie Carter[\s\S]*Needs: an after-hours assistant\nBudget: \$5,000\nTimeline: not given\n\nA plumber\./);
  assert.equal(Object.values(hs.contacts)[0].properties.lastname, 'Carter');
  assert.equal(conv.contact.budget, '$5,000');
});

test('a lead that another server is sending is left alone', async (t) => {
  const { conv, sent } = setup(t, { name: 'Jamie', email: 'jamie@example.org' });
  conv.set('lead.claimedUntil', new Date(Date.now() + 60000));
  await leads.afterTurn(conv);
  assert.equal(sent.length, 0);
});

test('the sweep waits for a quiet chat, but not after a failure', async (t) => {
  const { conv, sent } = setup(t, { email: 'jamie@example.org' });
  let query;
  t.mock.method(Conversation, 'find', (q) => { query = q; return { select: () => ({ limit: async () => [conv] }) }; });
  await leads.sweep();
  assert.equal(sent.length, 0);
  assert.deepEqual(query['lead.readyAt'], { $ne: null }); // older chats are never sent
  await leads.sweep(new Date(Date.now() + 11 * 60 * 1000));
  assert.equal(sent.length, 1);
});

test('without a HubSpot key only the email goes out', async (t) => {
  const { conv, hs, sent } = setup(t, { name: 'Jamie', email: 'jamie@example.org' });
  delete process.env.HUBSPOT_TOKEN;
  await leads.afterTurn(conv);
  assert.equal(hs.calls.length, 0);
  assert.match(sent[0].text, /HubSpot: not connected/);
});

test('failure messages in the log leave out what the visitor typed', () => {
  assert.equal(hubspot.reasonOf(problem(409, { category: 'CONFLICT', message: 'jamie@example.org exists' })), '409 CONFLICT');
});
