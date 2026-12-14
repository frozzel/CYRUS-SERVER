const test = require('node:test');
const assert = require('node:assert/strict');
const { chunks, publish, retrieve } = require('../services/rag');

test('publish, rank, filter and replace public documents', async () => {
  let snapshot;
  const db = {
    findOne: async () => snapshot,
    replaceOne: async (_, value) => { snapshot = value; }
  };
  const generate = async input => input.map(s => s === 'web' ? [1,0] : [0,1]);
  assert.deepEqual(await retrieve('web', generate, db), []);
  const web = chunks('agency.md', 'web');
  await publish([...web, ...chunks('other.txt', 'other')], generate, db);
  assert.deepEqual(await retrieve('web', generate, db), [{source:'agency.md', content:'web'}]);
  await publish(chunks('other.txt','other'), generate, db);
  assert.deepEqual(await retrieve('web', generate, db), []);
  assert.equal(chunks('long.md','x'.repeat(1201)).length, 2);
});
