const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const { runTool, newOrderState } = require('../services/orderTools');

const tacos = (extra = {}) => ({ itemId: 'fish-tacos', qty: 2, modifiers: [{ groupId: 'side', optionIds: ['fries'] }, { groupId: 'changes', optionIds: ['no-crema'] }], ...extra });
function play(...steps) {
  let state = newOrderState(), result;
  for (const [name, args] of steps) ({ state, result } = runTool(name, args, state, menu, { taxRate: 0.07 }));
  return { state, result };
}

test('the same item cannot be rung in twice', () => {
  const { state, result } = play(['add_item', tacos()], ['add_item', tacos()]);
  assert.equal(result.ok, false);
  assert.match(result.error, /already on the order as line 1, quantity 2/);
  assert.equal(state.cart.lines.length, 1);
  assert.equal(runTool('get_order', {}, state, menu, { taxRate: 0.07 }).result.order.total, 3199);
});

test('more of an item, different choices and different notes are still allowed', () => {
  assert.equal(play(['add_item', tacos()], ['update_item', { lineId: 1, qty: 4 }]).state.cart.lines[0].qty, 4);
  const beans = tacos({ modifiers: [{ groupId: 'side', optionIds: ['black-beans'] }] });
  assert.equal(play(['add_item', tacos()], ['add_item', beans]).state.cart.lines.length, 2);
  assert.equal(play(['add_item', tacos()], ['add_item', tacos({ notes: 'extra lime' })]).state.cart.lines.length, 2);
});

test('changing a line into a copy of another is refused', () => {
  const beans = tacos({ modifiers: [{ groupId: 'side', optionIds: ['black-beans'] }] });
  const { state, result } = play(['add_item', tacos()], ['add_item', beans], ['update_item', { lineId: 2, modifiers: tacos().modifiers }]);
  assert.match(result.error, /line 1 is already exactly that/);
  assert.equal(state.cart.lines[1].modifiers[0].optionId, 'black-beans');
});

const hear = (latest, guest = '', offered = '') => ({ guest: `${guest}\n${latest}`, latest, offered });
const run = (name, args, heard, state = newOrderState()) => runTool(name, args, state, menu, { taxRate: 0.07, heard });

test('items and options the guest never asked for are refused', () => {
  const cola = { itemId: 'soda', modifiers: [{ groupId: 'flavor', optionIds: ['cola'] }] };
  assert.match(run('add_item', cola, hear('Okay, a key lime pie then', 'Do you have lobster rolls?', 'We do have blackened fish tacos.')).result.error, /did not ask for the Fountain Soda/);
  assert.equal(run('add_item', cola, hear("No thanks, that's everything", 'Tacos', 'Want a cola with that?')).result.ok, false);
  assert.equal(run('add_item', cola, hear('Sure, a coke', 'Tacos', 'Want a drink?')).result.ok, true);
  assert.equal(run('add_item', cola, hear('Yes', 'Tacos', 'Want a cola with that?')).result.ok, true);
  const sandwich = { itemId: 'chicken-sandwich', modifiers: [{ groupId: 'side', optionIds: ['fries'] }] };
  assert.match(run('add_item', sandwich, hear('A chicken sandwich')).result.error, /has not chosen a side/);
  assert.equal(run('add_item', sandwich, hear('Fries', 'A chicken sandwich')).result.ok, true);
});

test('made-up contact details are refused', () => {
  const maya = { name: 'Maya', phone: '4155550148', email: 'maya@example.com' };
  const out = run('set_customer', maya, hear("No thanks, that's everything", 'Two fish tacos'));
  assert.match(out.result.error, /has not given that name or phone number or email/);
  assert.deepEqual(out.state.customer, {});
  const chris = { name: 'Chris', phone: '404-555-0123', email: 'Chris@Example.com' };
  assert.deepEqual(run('set_customer', chris, hear('Chris, (404) 555-0123, chris@example.com')).state.customer, { name: 'Chris', phone: '4045550123', email: 'chris@example.com' });
});

test('a typed phone number and email are saved even if the model does nothing', async () => {
  const { runOrderTurn } = require('../services/orderAgent');
  const client = { chat: { completions: { create: async () => ({ choices: [{ message: { content: 'Thanks!' } }] }) } } };
  const say = async (content, state = newOrderState()) => (await runOrderTurn({ messages: [{ role: 'system', content: 'x' }, { role: 'user', content }], state, menu, client, taxRate: 0.07 })).state.customer;
  assert.deepEqual(await say('Chris, 404-555-0123, chris@example.com'), { phone: '4045550123', email: 'chris@example.com' });
  assert.deepEqual(await say('+1 (404) 555-0123'), { phone: '4045550123' });
  assert.deepEqual(await say('Two fish tacos with fries'), {});
  assert.deepEqual(await say('404-555-9999', { ...newOrderState(), status: 'confirmed', customer: { phone: '4045550123' } }), { phone: '4045550123' });
});

test('every scripted-style order can still be rung in from normal wording', () => {
  const ok = (itemId, picks, said) => {
    const groups = menu.find(m => m.itemId === itemId).modifierGroups || [];
    const modifiers = groups.map(g => ({ groupId: g.groupId, optionIds: g.options.map(o => o.optionId).filter(o => picks.includes(o)) })).filter(m => m.optionIds.length);
    assert.equal(run('add_item', { itemId, modifiers }, hear(said)).result.ok, true, said);
  };
  ok('harbor-burger', ['medium', 'onion-rings', 'add-bacon'], 'A burger medium with bacon and onion rings');
  ok('soda', ['lemon-lime'], 'Can I get a Sprite');
  ok('wings', ['honey-hot', 'blue-cheese'], 'Wings, honey hot, with blue cheese');
  ok('fish-tacos', ['black-beans', 'add-guac'], 'The tacos with beans and guac');
  ok('harbor-salad', ['grilled-salmon'], 'A salad with salmon');
  ok('chicken-sandwich', ['side-salad', 'no-pickles'], 'Chicken sandwich with a side salad, no pickles');
  ok('side-fries', [], 'An order of fries');
});
