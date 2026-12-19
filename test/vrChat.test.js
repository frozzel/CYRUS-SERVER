const test = require('node:test');
const assert = require('node:assert/strict');
const { generateResponse } = require('../controllers/vrChat');

function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test('VR chat rejects empty and oversized messages without calling OpenAI', async () => {
  let res = fakeRes();
  await generateResponse({ body: {} }, res);
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await generateResponse({ body: { userMessage: 'x'.repeat(1001) } }, res);
  assert.equal(res.statusCode, 400);
});
