const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const { runOrderTurn } = require('../services/orderAgent');
const { newOrderState } = require('../services/orderTools');

// Fake OpenAI client: replays scripted responses and records what it was sent.
function fakeClient(script) {
  const seen = [];
  return {
    seen,
    chat: { completions: { create: async req => { seen.push(req); return { choices: [{ message: script.shift() }] }; } } }
  };
}

const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('runs tool calls, feeds results back, and returns the reply and new cart', async () => {
  const client = fakeClient([
    { role: 'assistant', content: null, tool_calls: [
      call('a', 'add_item', { itemId: 'fish-tacos', qty: 2, modifiers: [{ groupId: 'side', optionIds: ['fries'] }, { groupId: 'changes', optionIds: ['no-crema'] }] }),
      call('b', 'add_item', { itemId: 'lobster' })
    ]},
    { role: 'assistant', content: "Got two fish tacos with fries, no crema. We don't have lobster. Anything else?" }
  ]);
  const out = await runOrderTurn({ messages: [{ role: 'system', content: 'test' }], state: newOrderState(), menu, client, taxRate: 0.07 });
  assert.match(out.reply, /two fish tacos/);
  assert.equal(out.state.cart.lines.length, 1);
  assert.equal(out.toolLog[1].result.ok, false);
  // Second request includes both tool results.
  const toolMsgs = client.seen[1].messages.filter(m => m.role === 'tool');
  assert.equal(toolMsgs.length, 2);
  assert.ok(client.seen[0].tools.some(t => t.function.name === 'confirm_order'));
  // gpt-6-luna only allows tools on Chat Completions with reasoning_effort "none".
  assert.equal(client.seen[0].model, 'gpt-6-luna');
  assert.equal(client.seen[0].reasoning_effort, 'none');
});

test('stops after too many tool rounds', async () => {
  const loop = Array.from({ length: 10 }, (_, i) => ({ role: 'assistant', content: null, tool_calls: [call('x' + i, 'get_order', {})] }));
  const out = await runOrderTurn({ messages: [], state: newOrderState(), menu, client: fakeClient(loop) });
  assert.match(out.reply, /one more time/);
});
