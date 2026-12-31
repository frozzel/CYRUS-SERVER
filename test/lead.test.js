const test = require('node:test');
const assert = require('node:assert/strict');
const Conversation = require('../models/conversations');

test('visitor details trigger mail and failed SMTP is retried on next turn', async t => {
  const conv = new Conversation({ conversationsId: 'demo', messages: [
    { role: 'ai', text: 'What is your full name?' }
  ] });
  conv.save = async () => conv;
  t.mock.method(Conversation, 'findOne', async () => conv);
  t.mock.method(require('../services/rag'), 'retrieve', async () => []);
  t.mock.method(require('axios'), 'post', async () => ({ data: { choices: [
    { message: { content: 'Contact agency@example.org or 555-555-0100' } }
  ] } }));
  const id = require.resolve('../Utils/tts');
  require.cache[id] = { loaded: true, exports: async () => ({}) };
  t.after(() => { delete require.cache[id]; });
  let attempts = 0;
  t.mock.method(require('nodemailer'), 'createTransport', () => ({
    async sendMail(mail) {
      if (++attempts === 1) throw Object.assign(new Error(), {code:'EAUTH'});
      assert.match(mail.text, /visitor@example.org/);
      return { response: '250 OK' };
    }
  }));
  const { chatGpt } = require('../controllers/avatar');
  const turn = text => chatGpt({ body: { text, conversationId: 'demo' } }, { json() {} });
  await turn('Jamie Smith');
  assert.equal(conv.contact.name, 'Jamie Smith');
  assert.equal(conv.contact.email, undefined);
  await turn('visit us at example.org');
  assert.equal(conv.contact.email, undefined);
  assert.equal(attempts, 0);
  await turn('my phone number is 555-555-0123 and my email address is Visitor at example.org');
  assert.equal(conv.contact.email, 'visitor@example.org');
  assert.equal(attempts, 1);
  assert.equal(conv.converted, false);
  assert.equal(conv.notificationAcceptedAt, undefined);
  conv.contact.email = undefined; // simulate the previously deployed parser
  await turn('Confirmed');
  assert.equal(conv.contact.email, 'visitor@example.org');
  assert.equal(conv.converted, true);
  assert.ok(conv.notificationAcceptedAt instanceof Date);
  await turn('Thanks');
  assert.equal(attempts, 2);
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
});
