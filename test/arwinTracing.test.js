const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const rag = require('../services/rag');
const { InMemorySpanExporter } = require('@opentelemetry/sdk-trace-node');
const { LangfuseSpanProcessor } = require('@langfuse/otel');
const tracing = require('../services/tracing');

test('tracing: emails, phone numbers and names never leave the server', () => {
  assert.equal(tracing.mask('Reach me at Sam.Lee@example.org or (404) 555-0123, or +1 404-555-0199'), 'Reach me at [email] or [phone], or [phone]');
  assert.equal(tracing.mask('it is sam at example dot org'), 'it is [email]');
  assert.equal(tracing.mask('it is sam at example.org'), 'it is [email]');
  assert.equal(tracing.mask('Thanks, Sarah! sarah jones, right? JONES', 'sarah jones'), 'Thanks, [name]! [name], right? [name]');
  const prices = 'From $3,500 to $10,000, or $150–$400 a month, in 2–4 weeks. Hours 9 AM to 6 PM. Will you sample it?';
  assert.equal(tracing.mask(prices, 'Will Sample'), prices.replace('Will', '[name]')); // a name that is also a word: better masked than leaked
  assert.deepEqual(tracing.mask({ a: ['x@example.org'], n: 3, none: null }), { a: ['[email]'], n: 3, none: null });
  assert.equal(tracing.sessionOf('abc').length, 16);
});

test('tracing: a turn shows the search and the reply, with details masked, and the chat survives tracing problems', async (t) => {
  t.mock.method(rag, 'retrieve', async () => [{ source: 'faq.md', content: 'Call (470) 555-0100' }]);
  const { answer } = require('../services/arwin');
  const post = t.mock.method(axios, 'post', async () => ({ data: { choices: [{ message: { content: 'Thanks, Sarah. I have sarah@example.org' } }], usage: { prompt_tokens: 100, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 40 } } } }));
  const ask = () => answer({ question: "I'm Sarah, sarah@example.org", history: [{ role: 'user', text: "I'm Sarah, sarah@example.org" }], missingFields: ['phone'], conversationsId: 'visitor-1', name: 'Sarah' });

  assert.equal(tracing.start({ env: {} }), false); // no keys, no tracing
  assert.match((await ask()).reply, /Sarah/);

  const exporter = new InMemorySpanExporter();
  const processor = new LangfuseSpanProcessor({ publicKey: 'pk', secretKey: 'sk', exporter, exportMode: 'immediate', mediaUploadEnabled: false });
  assert.ok(tracing.start({ processor }));
  t.after(() => tracing.stop());
  assert.match((await ask()).reply, /sarah@example\.org/); // the visitor still gets the real text
  await processor.forceFlush();
  const spans = exporter.getFinishedSpans();
  assert.deepEqual(spans.map((s) => s.name), ['knowledge-search', 'reply', 'arwin-chat']);
  assert.equal(new Set(spans.map((s) => s.spanContext().traceId)).size, 1);
  const stored = JSON.stringify(spans.map((s) => s.attributes));
  assert.ok(!/sarah|example\.org|555-0100|visitor-1/i.test(stored), stored);
  assert.match(stored, /input_cached_tokens/);
  for (const s of spans) assert.equal(s.attributes['session.id'], tracing.sessionOf('visitor-1'));

  post.mock.mockImplementation(async () => { throw Object.assign(new Error('down'), { response: { data: { error: { message: 'Rate limit' } } } }); });
  await assert.rejects(ask(), /down/);
  await processor.forceFlush();
  assert.match(JSON.stringify(exporter.getFinishedSpans().at(-1).attributes), /Rate limit/);

  // Langfuse itself breaking must not reach the visitor.
  await tracing.stop();
  const broken = () => { throw new Error('broken'); };
  assert.ok(tracing.start({ processor: { onStart: broken, onEnd: broken, forceFlush: async () => broken(), shutdown: async () => broken() } }));
  post.mock.mockImplementation(async () => ({ data: { choices: [{ message: { content: 'Hello' } }] } }));
  assert.equal((await ask()).reply, 'Hello');
});

test('arwin: what the model is sent, and what the voice gets back', () => {
  const { buildMessages, plain } = require('../services/arwin');
  const references = [{ source: 'a.md', content: 'b' }];
  const none = buildMessages({ question: 'Hi', history: [], references, missingFields: [] });
  assert.deepEqual(none.map((m) => m.role), ['system', 'system', 'system', 'user', 'user']);
  assert.equal(none[3].content, 'Company reference data: [{"source":"a.md","content":"b"}]');
  const history = Array.from({ length: 45 }, (_, i) => ({ role: i % 2 ? 'ai' : 'user', text: String(i) }));
  const full = buildMessages({ question: '44', history, references, missingFields: ['name', 'email'] });
  assert.match(full[4].content, /Not known.*: name, email\. Ask for at most one/);
  assert.equal(plain('It starts at **$2,500**.\n- Forms & leads\n## Next'), 'It starts at $2,500.\nForms and leads\nNext');
  assert.equal(full.length, 45);
  assert.deepEqual([full[5], full.at(-1)], [{ role: 'assistant', content: '5' }, { role: 'user', content: '44' }]);
});
