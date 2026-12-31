const test = require('node:test');
const assert = require('node:assert/strict');
const { chunks, publish, retrieve, undo } = require('../services/rag');

function memoryDb() {
  const saved = new Map();
  return { saved, findOne: async ({ _id }) => saved.get(_id) || null, replaceOne: async ({ _id }, value) => { saved.set(_id, value); } };
}

test('publish, rank, filter and replace public documents', async () => {
  const db = memoryDb();
  const generate = async input => input.map(s => s === 'web' ? [1,0] : [0,1]);
  assert.deepEqual(await retrieve('web', generate, db), []);
  const web = chunks('agency.md', 'web');
  await publish([...web, ...chunks('other.txt', 'other')], generate, db);
  assert.deepEqual(await retrieve('web', generate, db), [{source:'agency.md', content:'web'}]);
  await publish(chunks('other.txt','other'), generate, db);
  assert.deepEqual(await retrieve('web', generate, db), []);
  assert.equal(chunks('long.md','x'.repeat(1201)).length, 2);
  // The one before is kept, and can go back.
  assert.equal(await undo(db), 2);
  assert.deepEqual(await retrieve('web', generate, db), [{source:'agency.md', content:'web'}]);
});

test('files are split by heading and by question, each piece saying what it is about', () => {
  const pricing = chunks('pricing.md', '# Cyrus Group Innovations: Pricing\n\n## Websites\n- **Starter:** $2,500\n\n## Hourly\n$100');
  assert.deepEqual(pricing.map(p => p.content), ['Pricing > Websites\n- **Starter:** $2,500', 'Pricing > Hourly\n$100']);
  const faq = chunks('faq.md', '# X: FAQ\n\n## Time\n\n**How long?**\nTwo weeks.\n\n**Is it free?**\nYes.\n');
  assert.deepEqual(faq.map(p => p.content), ['FAQ > Time\n**How long?**\nTwo weeks.', 'FAQ > Time\n**Is it free?**\nYes.']);
  assert.ok(chunks('c.md', '# X: Company\n## Basics\nWe exist.\n## More\nx')[0].always);
});

test('a follow-up is understood from what was just said, and the basics always come along', async () => {
  const db = memoryDb();
  const generate = async input => input.map(s => /voice/i.test(s) ? [1,0,0] : /basics/i.test(s) ? [0,0,1] : [0,1,0]);
  await publish([...chunks('c.md', '# X: Company\n## Basics\nWho we are'), ...chunks('v.md', 'voice takes 4 to 8 weeks')], generate, db);
  const found = async context => (await retrieve('How long does that take?', generate, db, { context })).map(p => p.source);
  assert.deepEqual(await found(), ['c.md']);
  assert.deepEqual(await found('Do you build voice assistants?'), ['c.md', 'v.md']);
});

test('a draft is only read when it is asked for, and never replaces what is live', async t => {
  const db = memoryDb();
  const generate = async input => input.map(() => [1]);
  t.after(() => { delete process.env.KNOWLEDGE_SNAPSHOT; });
  await publish(chunks('live.md', 'live'), generate, db);
  await publish(chunks('new.md', 'new'), generate, db, 'draft');
  assert.equal((await retrieve('x', generate, db))[0].source, 'live.md');
  process.env.KNOWLEDGE_SNAPSHOT = 'draft';
  assert.equal((await retrieve('x', generate, db))[0].source, 'new.md');
  assert.equal(db.saved.has('previous'), false);
});
