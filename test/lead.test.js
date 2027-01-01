const test = require('node:test');
const assert = require('node:assert/strict');
const Conversation = require('../models/conversations');

test('details typed in the chat reach the lead, with corrections', async t => {
  const conv = new Conversation({ conversationsId: 'demo', messages: [
    { role: 'ai', text: 'What is your full name?' }
  ] });
  conv.save = async () => conv;
  t.mock.method(Conversation, 'findOne', async () => conv);
  t.mock.method(require('../services/rag'), 'retrieve', async () => []);
  t.mock.method(require('axios'), 'post', async () => ({ data: { choices: [
    { message: { content: 'Contact agency@example.org or 555-555-0100' } }
  ] } }));
  const seen = [];
  t.mock.method(require('../services/leads'), 'afterTurn', async (c) => { seen.push({ ...c.toObject().contact }); });
  const id = require.resolve('../Utils/tts');
  require.cache[id] = { loaded: true, exports: async () => ({}) };
  t.after(() => { delete require.cache[id]; });
  const { chatGpt } = require('../controllers/avatar');
  let replies = 0;
  const turn = text => chatGpt({ body: { text, conversationId: 'demo' } }, { json(body) { if (body.reply) replies += 1; } });
  await turn('Jamie Smith');
  assert.equal(conv.contact.name, 'Jamie Smith');
  await turn('visit us at example.org');
  assert.equal(conv.contact.email, undefined); // nor the agency address in Arwin's own reply
  await turn('I ordered 1234567 of them for $1500000');
  assert.equal(conv.contact.phone, undefined);
  await turn('Order 1234567, my phone number is 555-555-0123 and my email address is Visitor at example.org');
  assert.equal(conv.contact.email, 'visitor@example.org');
  assert.equal(conv.contact.phone, '5555550123');
  conv.contact.email = undefined; // simulate the previously deployed parser
  await turn('Confirmed');
  assert.equal(conv.contact.email, 'visitor@example.org');
  await turn('our site is at shop dot com');
  assert.equal(conv.contact.email, 'visitor@example.org');
  await turn('sorry, it is visitor2@example.org');
  assert.equal(conv.contact.email, 'visitor2@example.org');
  assert.equal(seen.length, 7);
  assert.equal(replies, 7);
  assert.equal(seen.at(-1).email, 'visitor2@example.org');
});

test('a visitor who says what they want is not saved under that name', async t => {
  const conv = new Conversation({ conversationsId: 'names' });
  conv.save = async () => conv;
  t.mock.method(Conversation, 'findOne', async () => conv);
  t.mock.method(require('../services/rag'), 'retrieve', async () => []);
  t.mock.method(require('axios'), 'post', async () => ({ data: { choices: [{ message: { content: 'What is your name?' } }] } }));
  const { chatGpt } = require('../controllers/avatar');
  const turn = text => chatGpt({ body: { text, conversationId: 'names' } }, { json() {} });
  await turn("I'm looking for a website");
  await turn('I am interested in a chatbot, this is great');
  assert.equal(conv.contact.name, undefined);
  await turn('Hi, I\u2019m Sarah and I need help');
  assert.equal(conv.contact.name, 'Sarah');
  for (const [asked, said, expected] of [
    ['What name should we use for the consultation?', 'Jamie Carter', 'Jamie Carter'], // from a real chat
    ['What is the name of your company?', 'Acme Plumbing', undefined],
    ['What is your business name?', 'Acme Plumbing', undefined],
    ['May I have your name?', 'maybe later', undefined]
  ]) {
    conv.contact.name = undefined;
    conv.messages.push({ role: 'ai', text: asked });
    await turn(said);
    assert.equal(conv.contact.name, expected, asked);
  }
});
