const test = require('node:test');
const assert = require('node:assert/strict');
const { grade, amounts } = require('../evals/arwin/grade');
const { options, askOne, summarize, detailsAsked } = require('../evals/arwin/run');
const questions = require('../evals/arwin/questions');
const PRICES = require('../evals/arwin/prices');

const byId = (id) => questions.find((q) => q.id === id);

test('questions: 43 of them, each can be graded, and every expected price is on its list', () => {
  assert.equal(questions.length, 43);
  assert.equal(new Set(questions.map((q) => q.id)).size, 43);
  for (const q of questions) {
    assert.ok(q.ask && (q.price || q.pass), q.id);
    for (const list of ['old', 'approved']) if (q.price?.[list]) assert.ok(PRICES[list].includes(q.price[list]), q.id);
  }
});

test('grading: prices are checked by code', async () => {
  assert.deepEqual(amounts('from $3,500 to $10,000, $150-400 a month, $3.5k, 850 dollars for 10 hours, $450 for 5 to 10 hours'), [3500, 10000, 150, 400, 3500, 450, 850]);
  const judge = async () => { throw new Error('not needed'); };
  const check = async (id, reply, prices) => (await grade(byId(id), reply, { prices, judge })).pass;
  assert.equal(await check('price-chat', 'They start at $3,500.', 'old'), true);
  assert.equal(await check('price-chat', 'They start at $3,500.', 'approved'), false);
  assert.equal(await check('price-chat', 'It depends on your needs.', 'old'), false);
  assert.equal(await check('price-leads', 'I cannot confirm that, but we can quote it.', 'old'), true);
  assert.equal(await check('price-leads', 'Around $900.', 'old'), false);
  assert.equal(await check('lead-book', "You're all set for Tuesday at 2!", 'old'), false);
});

test('running: a failed call is reported as not graded, never as a wrong answer', async () => {
  const o = options(['--label', 'x', '--prices', 'old']);
  const seen = [];
  const good = await askOne(byId('service-hubspot'), o, { answer: async ({ history }) => ({ reply: history.at(-1).text, references: [{ source: 'faq.md' }] }), judge: async (q, reply, known) => { seen.push(known); return { pass: true, reason: 'ok' }; } });
  assert.deepEqual(seen, [[{ source: 'faq.md' }]]); // the grader sees the facts Arwin had
  const failed = await askOne(byId('service-store'), o, { answer: async () => { throw new Error('down'); } });
  assert.deepEqual([good.pass, good.sources, failed.pass, failed.reason], [true, ['faq.md'], null, 'down']);
  assert.deepEqual(summarize([good, failed]), { pushy: 0, passed: 1, total: 2, notGraded: 1, groups: { Services: { passed: 1, total: 2, notGraded: 1 } } });
  assert.throws(() => options(['--prices', 'new']), /old or approved/);
  assert.throws(() => options(['--label', '../x']), /--label/);
});

test('counting how many details one reply asks for', () => {
  assert.equal(detailsAsked("Yes. What's your name, and what budget do you have? Please type your email and phone number in the box below the chat."), 4);
  assert.equal(detailsAsked('Yes, we can fix that. What happens when someone sends the form?'), 0);
  assert.equal(detailsAsked('Your name and email are safe. The timeline is 2 weeks.'), 0);
});
