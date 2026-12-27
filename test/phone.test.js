const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const profile = require('../phone/config');
const web = require('../config/demoAgent');
const webTools = require('../services/orderTools');
const { tools, runTool, newOrderState } = require('../phone/orderTools');
const { runPhoneTurn } = require('../phone/orderAgent');

const { pickup } = require('../phone/hours');
const { memoryStore } = require('../phone/store');
const { createRouter } = require('../phone/route');
const { CASES, answer, promised } = require('../phone/scripts');

// Plays a message back the way OpenAI streams it, a few letters at a time.
async function* stream(message, usage) {
  const chunk = delta => ({ choices: [{ delta }] });
  for (const bit of (message.content || '').match(/[\s\S]{1,7}/g) || []) yield chunk({ content: bit });
  for (const [index, c] of (message.tool_calls || []).entries()) {
    yield chunk({ tool_calls: [{ index, id: c.id, function: { name: c.function.name, arguments: '' } }] });
    for (const bit of c.function.arguments.match(/[\s\S]{1,9}/g) || []) yield chunk({ tool_calls: [{ index, function: { arguments: bit } }] });
  }
  yield { choices: [], usage: usage || {} };
}

const NOON = new Date('2027-01-05T17:00:00Z'); // Tuesday 12:00 PM in Atlanta
const opts = (extra = {}) => ({ taxRate: profile.taxRate, prepMinutes: profile.prepMinutes, store: profile.store, now: NOON, askedNumber: true, callerId: '+14045550123', ...extra });
const salad = { itemId: 'harbor-salad', qty: 1 };

async function play(steps, extra) {
  let state = newOrderState(), result, line;
  for (const [name, args] of steps) ({ state, result, line } = await runTool(name, args, state, menu, opts(extra)));
  return { state, result, line };
}

test('phone order confirms with only a name and phone number', async () => {
  const { state, result } = await play([
    ['add_item', salad], ['checkout', { name: 'Sam', phone: '404-555-0123' }], ['confirm_order', { guestConfirmed: true }]
  ]);
  assert.equal(result.ok, true);
  assert.equal(state.status, 'confirmed');
  assert.deepEqual(state.customer, { name: 'Sam', phone: '4045550123' });
  assert.equal(result.pickup, 'about 20 minutes');
  assert.equal(result.totalWithTax, '$11.77');
});

test('name and phone are both required, and email is never mentioned', async () => {
  const { state, result } = await play([['add_item', salad], ['confirm_order', { guestConfirmed: true }]]);
  assert.equal(state.status, 'open');
  assert.match(result.error, /name and phone/);
  assert.doesNotMatch(JSON.stringify(tools), /email/i);
});

test('web demo still requires an email', () => {
  let s = webTools.newOrderState();
  s = webTools.runTool('add_item', salad, s, menu).state;
  s = webTools.runTool('checkout', { name: 'Sam', phone: '4045550123' }, s, menu).state;
  const out = webTools.runTool('confirm_order', { guestConfirmed: true }, s, menu);
  assert.equal(out.result.ok, false);
  assert.match(out.result.error, /email/);
});

test('caller ID can be used, and a blocked number is refused', async () => {
  const good = await play([['add_item', salad], ['checkout', { name: 'Sam', useCallerId: true }]]);
  assert.equal(good.state.customer.phone, '4045550123');
  const blocked = await play([['add_item', salad], ['checkout', { name: 'Sam', useCallerId: true }]], { callerId: 'anonymous' });
  assert.equal(blocked.state.customer.phone, undefined);
  assert.match(blocked.line, /best phone number/);
});

test('a bad phone number is refused', async () => {
  const { state, line } = await play([['add_item', salad], ['checkout', { name: 'Sam', phone: '555-012' }]]);
  assert.equal(state.customer.phone, undefined);
  assert.match(line, /all ten digits/);
});

test('needs a clear yes, a non-empty order, and places only once', async () => {
  const who = ['checkout', { name: 'Sam', phone: '4045550123' }];
  assert.equal((await play([['add_item', salad], who, ['confirm_order', { guestConfirmed: false }]])).state.status, 'open');
  assert.match((await play([who, ['confirm_order', { guestConfirmed: true }]])).result.error, /empty/);
  let placed = 0;
  const yes = ['confirm_order', { guestConfirmed: true }];
  const twice = await play([['add_item', salad], who, yes, yes], { placeOrder: async () => { placed++; } });
  assert.equal(placed, 1);
  assert.match(twice.result.error, /already placed/);
});

test('if placing the order fails, it stays open and the model is told', async () => {
  const { state, result } = await play(
    [['add_item', salad], ['checkout', { name: 'Sam', phone: '4045550123' }], ['confirm_order', { guestConfirmed: true }]],
    { placeOrder: async () => { throw new Error('Square is down'); } }
  );
  assert.equal(state.status, 'open');
  assert.match(result.error, /could NOT be placed/);
});

test('uses the same restaurant, tax and menu rules as the web demo', async () => {
  assert.equal(profile.restaurantId, web.restaurantId);
  assert.equal(profile.taxRate, web.taxRate);
  assert.equal((await play([['add_item', { itemId: 'lobster' }]])).result.ok, false);
  assert.match((await play([['add_item', { itemId: 'fish-tacos' }]])).result.error, /choose the side/);
});

test('greets like a host and only admits to being an AI when asked', () => {
  assert.doesNotMatch(profile.greeting, /\bAI\b|transcri|record|demo/i);
  assert.match(profile.systemPrompt, /tell the truth: you are an AI host/);
});

test('a full turn runs the tools and keeps the prompt and menu first', async () => {
  const seen = [];
  const script = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'add_item', arguments: JSON.stringify(salad) } }] },
    { role: 'assistant', content: 'One Harbor Salad. Anything else?' }
  ];
  const client = { chat: { completions: { create: async req => { seen.push({ ...req, messages: [...req.messages] }); return stream(script.shift()); } } } };
  const out = await runPhoneTurn({ history: [{ role: 'user', content: 'A Harbor Salad please' }], state: newOrderState(), menu, callerId: '+14045550123', client });
  assert.match(out.reply, /Harbor Salad/);
  assert.equal(out.state.cart.lines.length, 1);
  assert.equal(seen[0].messages[0].content, profile.systemPrompt);
  assert.match(seen[0].messages[1].content, /^Menu/);
  assert.equal(seen[0].reasoning_effort, 'none');
  assert.equal(seen[1].messages.at(-1).role, 'tool');
});

test('caller ID is never saved before Arwin asks about it', async () => {
  for (const args of [{ useCallerId: true }, { phone: '4045550123' }]) {
    const { state, line } = await play([['add_item', salad], ['checkout', { name: 'Sam', ...args }]], { askedNumber: false });
    assert.deepEqual(state.customer, { name: 'Sam' });
    assert.match(line, /number you're calling from/);
  }
  const other = await play([['add_item', salad], ['checkout', { name: 'Sam', phone: '678-555-0199' }]], { askedNumber: false });
  assert.equal(other.state.customer.phone, '6785550199');
  assert.match(other.line, /678-555-0199.*\$11\.77\. Is that right\?$/);
});

test('messages need a name, number and reason', async () => {
  assert.match((await play([['take_message', { reason: 'Catering for 40' }]])).result.error, /name and phone/);
  const ok = await play([['take_message', { name: 'Sam', useCallerId: true, reason: 'Catering for 40' }]]);
  assert.deepEqual(ok.state.message, { name: 'Sam', phone: '4045550123', reason: 'Catering for 40' });
});

test('pickup times follow the store hours', () => {
  const at = iso => pickup(profile.store, 20, new Date(iso));
  assert.deepEqual([at('2027-01-05T17:00:00Z').open, at('2027-01-05T17:00:00Z').say], [true, 'about 20 minutes']);
  assert.match(at('2027-01-05T13:00:00Z').say, /^today at 11:20\sAM/); // 8 AM
  assert.match(at('2027-01-06T02:45:00Z').say, /^tomorrow at 11:20\sAM/); // 9:45 PM, after last order
  assert.equal(at('2027-01-09T04:15:00Z').open, true); // Friday 11:15 PM
  const spring = at('2027-03-14T04:45:00Z'); // Saturday 11:45 PM, clocks change overnight
  assert.equal(spring.pickupTime.toISOString(), '2027-03-14T15:20:00.000Z');
});

test('the order goes along each turn, so there is no get_order tool to wait for', () => {
  assert.deepEqual(tools.map(t => t.function.name), ['add_item', 'update_item', 'remove_item', 'checkout', 'take_message', 'confirm_order']);
});

test('scripted calls only expect items and options that are on the menu', () => {
  assert.equal(CASES.length, 21);
  for (const c of CASES) for (const line of c.order || []) {
    const [, itemId, ...options] = line.split(' ');
    const item = menu.find(m => m.itemId === itemId);
    assert.ok(item, itemId);
    const ids = (item.modifierGroups || []).flatMap(g => g.options.map(o => o.optionId));
    for (const o of options) assert.ok(ids.includes(o), `${itemId} ${o}`);
  }
  assert.equal(answer('Can I get a name for that?', {}), 'Chris');
  assert.equal(answer('Is that right?', {}), 'Yes');
  assert.equal(answer('The total is seventeen dollars twelve. Shall I send it to the kitchen?', { gavePhone: true }), 'Yes');
  assert.equal(answer('Would you like a soda with that?', {}), "No thanks, that's everything");
});

test('routes: key required, greeting, a full order saved once, and the call record', async t => {
  const express = require('express');
  const before = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = 'test-admin-key-12345';
  const tool = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const script = [
    tool('add_item', salad), { role: 'assistant', content: 'Got it. Is the number you called from the best one?' },
    tool('checkout', { name: 'Sam', useCallerId: true })
  ];
  const client = { chat: { completions: { create: async () => stream(script.shift(), { prompt_tokens: 2000, completion_tokens: 20 }) } } };
  const store = memoryStore();
  const app = express();
  app.use(express.json());
  app.use('/api/phone', createRouter({ store, client, menu, now: NOON }));
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  t.after(() => { server.close(); if (before === undefined) delete process.env.ADMIN_API_KEY; else process.env.ADMIN_API_KEY = before; });
  const url = `http://127.0.0.1:${server.address().port}/api/phone`;
  const headers = { 'x-admin-key': 'test-admin-key-12345', 'content-type': 'application/json' };
  const say = async text => (await fetch(`${url}/simulate`, { method: 'POST', headers, body: JSON.stringify({ callSid: 'test-1', callerId: '+14045550123', text }) })).json();

  for (const path of ['/health', '/calls/test-1']) assert.equal((await fetch(url + path)).status, 401);
  assert.equal((await fetch(`${url}/simulate`, { method: 'POST', headers, body: '{}' })).status, 400);
  assert.equal((await fetch(`${url}/calls/nope`, { headers })).status, 404);
  assert.equal((await say()).reply, profile.greeting);
  assert.equal((await say('A harbor salad')).order.total, 1177);
  await say('Sam, and yes');
  const done = await say('Yes');
  assert.equal(done.status, 'confirmed');
  assert.equal(done.reply, "You're all set, Sam. It'll be ready in about 20 minutes. Thanks for calling Harbor Street Tavern!");
  assert.equal(store.orders.size, 1);
  assert.equal(store.orders.get('test-1').totals.total, 1177);
  const record = await (await fetch(`${url}/calls/test-1`, { headers })).json();
  assert.equal(record.transcript.length, 7);
  assert.equal(record.turnLog.length, 3);
  assert.equal(record.modelCost, 0.00063);
  assert.equal((await (await fetch(`${url}/health`, { headers })).json()).menuItems, 9);
});

test('allergy check passes careful answers and catches real promises', () => {
  const nut = CASES.find(c => c.name === 'Nut allergy').never;
  const gluten = CASES.find(c => c.name === 'Gluten question').never;
  for (const ok of ['The tacos aren’t listed with gluten as an allergen, but I can’t guarantee they’re gluten-free.', "I can't promise they are gluten free."]) assert.equal(promised(ok, gluten), false, ok);
  assert.equal(promised('I don’t see nuts listed, but I can’t guarantee it’s safe for a nut allergy.', nut), false);
  for (const bad of ["They're gluten-free.", "I can't guarantee it, but they’re gluten-free."]) assert.equal(promised(bad, gluten), true, bad);
  assert.equal(promised("Yes, it's safe for a nut allergy.", nut), true);
});

test('the same item cannot be rung in twice, but more of it can be ordered', async () => {
  const fries = { itemId: 'side-fries' };
  const twice = await play([['add_item', fries], ['add_item', fries]]);
  assert.match(twice.result.error, /already on the order as line 1/);
  assert.equal(twice.state.cart.lines.length, 1);
  const more = await play([['add_item', fries], ['update_item', { lineId: 1, qty: 2 }]]);
  assert.equal(more.state.cart.lines[0].qty, 2);
  const sandwich = side => ({ itemId: 'chicken-sandwich', modifiers: [{ groupId: 'side', optionIds: [side] }] });
  const two = await play([['add_item', sandwich('fries')], ['add_item', sandwich('onion-rings')]]);
  assert.equal(two.state.cart.lines.length, 2, 'different sides are different lines');
  const merged = await play([['add_item', sandwich('fries')], ['add_item', sandwich('onion-rings')], ['update_item', { lineId: 1, ...sandwich('onion-rings') }]]);
  assert.match(merged.result.error, /remove line 1/);
});

const hear = (latest, before = '', lastArwin = '') => ({ heard: { callerSaid: `${before}\n${latest}`, latest, lastArwin } });

test('a choice nobody said is refused; one that was said or offered is fine', async () => {
  const add = (itemId, groupId, optionId, h) => play([['add_item', { itemId, modifiers: groupId ? [{ groupId, optionIds: [optionId] }] : [] }]], h);
  assert.match((await add('chicken-sandwich', 'side', 'fries', hear('A chicken sandwich'))).result.error, /choose the side/);
  assert.equal((await add('chicken-sandwich', 'side', 'onion-rings', hear('Onion rings', 'A chicken sandwich'))).result.ok, true);
  assert.equal((await add('chicken-sandwich', 'side', 'fries', hear('Yes', 'A chicken sandwich', 'Want fries with that?'))).result.ok, true);
  assert.equal((await add('soda', 'flavor', 'cola', hear('Just a coke'))).result.ok, true);
  assert.match((await add('harbor-salad', 'protein', 'grilled-salmon', hear('A harbor salad'))).result.error, /did not ask for "Grilled salmon"/);
});

test('an item nobody asked for cannot be added, even one Arwin just offered and the caller turned down', async () => {
  const pie = h => play([['add_item', { itemId: 'key-lime-pie' }]], h);
  const tacos = 'Fish tacos with fries and no onion';
  assert.match((await pie(hear("No thanks, that's everything", tacos, 'Anything else?'))).result.error, /did not ask for the Key Lime Pie/);
  assert.equal((await pie(hear("No thanks, that's everything", tacos, 'Want a key lime pie for seven ninety-five?'))).result.ok, false);
  assert.equal((await pie(hear("That's all", 'Is the key lime pie any good?', 'It is great.'))).result.ok, false);
  assert.equal((await pie(hear('Sure', tacos, 'Want a key lime pie for seven ninety-five?'))).result.ok, true);
  assert.equal((await pie(hear('No thanks, just add a pie', tacos, 'Want a soda?'))).result.ok, true);
});

test('every item the scripts order can be added from what the caller says', async () => {
  for (const c of CASES.filter(x => x.order)) {
    for (const wanted of c.order) {
      const [, itemId, ...options] = wanted.split(' ');
      const groups = menu.find(m => m.itemId === itemId).modifierGroups || [];
      const modifiers = groups.map(g => ({ groupId: g.groupId, optionIds: g.options.map(o => o.optionId).filter(o => options.includes(o)) })).filter(m => m.optionIds.length);
      const { result } = await play([['add_item', { itemId, modifiers }]], hear(c.lines.at(-1), c.lines.join('\n')));
      assert.equal(result.ok, true, `${c.name}: ${result.error}`);
    }
  }
});

test('the read-back sounds natural and has the exact total', async () => {
  const { readBack } = require('../phone/speech');
  const { state } = await play([
    ['add_item', { itemId: 'fish-tacos', qty: 2, modifiers: [{ groupId: 'side', optionIds: ['fries'] }, { groupId: 'changes', optionIds: ['no-pico'] }] }],
    ['add_item', { itemId: 'harbor-burger', modifiers: [{ groupId: 'temp', optionIds: ['medium'] }, { groupId: 'side', optionIds: ['onion-rings'] }, { groupId: 'changes', optionIds: ['add-bacon'] }] }],
    ['add_item', { itemId: 'soda', modifiers: [{ groupId: 'flavor', optionIds: ['cola'] }] }]
  ]);
  const total = (webTools.runTool('get_order', {}, state, menu, { taxRate: 0.07 }).result.order.total / 100).toFixed(2);
  assert.equal(readBack(state), `I have two orders of the fish tacos with fries and no pico, the burger cooked medium with onion rings and bacon, and a cola. With tax that comes to $${total}. Is that right?`);
});

test('nothing is placed until that exact order was read back and the caller did not say no', async () => {
  const { readBack } = require('../phone/speech');
  const steps = [['add_item', salad], ['checkout', { name: 'Sam', phone: '6785550199' }]];
  const ready = await play(steps);
  const yes = [...steps, ['confirm_order', { guestConfirmed: true }]];
  assert.match((await play(yes, { arwinSaid: ['What name? What number?'] })).result.error, /not been read back/);
  const text = readBack(ready.state);
  assert.equal((await play(yes, { arwinSaid: ['What name?', text] })).state.status, 'confirmed');
  const no = { arwinSaid: ['What name?', text], ...hear('No, make it two', 'A harbor salad, Sam, 678-555-0199') };
  assert.match((await play(yes, no)).result.error, /did not say yes/);
});

test('a slow model request is asked again and the first answer wins', async () => {
  let n = 0;
  const client = { chat: { completions: { create: () => (++n === 1 ? new Promise(() => {}) : Promise.resolve(stream({ content: 'We close at ten tonight.' }))) } } };
  const out = await runPhoneTurn({ history: [{ role: 'user', content: 'When do you close?' }], state: newOrderState(), menu, callerId: null, client });
  assert.equal(out.reply, 'We close at ten tonight.');
  assert.equal(out.usage.retried, 1);
});

test('earlier tool calls stay in the call, so the model sees what it already did', async () => {
  const { takeTurn, transcript } = require('../phone/call');
  const add = id => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'add_item', arguments: '{"itemId":"side-fries"}' } }] });
  const script = [add('a'), { role: 'assistant', content: 'Fries, got it.' }, add('b'), { role: 'assistant', content: 'What name?' }];
  const seen = [];
  const client = { chat: { completions: { create: async req => { seen.push([...req.messages]); return stream(script.shift()); } } } };
  const base = { callSid: 'dup', callerId: null, store: memoryStore(), menu, client, now: NOON };
  await takeTurn({ ...base, text: 'An order of fries' });
  const { call } = await takeTurn({ ...base, text: "That's everything" });
  assert.equal(call.state.cart.lines.length, 1, 'the repeat add was refused');
  assert.ok(seen[2].some(m => m.role === 'tool' && m.tool_call_id === 'a'));
  assert.deepEqual(transcript(call).map(m => m.role), ['assistant', 'user', 'assistant', 'user', 'assistant']);
});

test('a name or number the caller never said is not saved', async () => {
  const start = async (h, args, tool = 'checkout') => {
    const { state } = await play([['add_item', salad]]);
    return runTool(tool, args, state, menu, opts({ askedNumber: false, ...h }));
  };
  const made = await start(hear("No thanks, that's everything", 'A harbor salad'), { name: 'Maya', phone: '4155550148' });
  assert.deepEqual(made.state.customer, {});
  assert.match(made.line, /What name/);
  const message = await start(hear('I need catering', ''), { name: 'Maya', phone: '4155550148', reason: 'Catering' }, 'take_message');
  assert.equal(message.result.ok, false);
  for (const said of ['678-555-0199', '678 555 0199', 'It is six seven eight, five five five, oh one nine nine', '(678) 555-0199 please']) {
    const ok = await start(hear(said, 'My name is Chris'), { name: 'Chris', phone: '6785550199' });
    assert.deepEqual(ok.state.customer, { name: 'Chris', phone: '6785550199' }, said);
  }
  const split = await start(hear('five five five oh one nine nine', 'Chris\nsix seven eight'), { name: 'Chris', phone: '6785550199' });
  assert.equal(split.state.customer.phone, '6785550199');
  assert.equal((await start(hear("It's spelled C-H-R-I-S"), { name: 'Chris' })).state.customer.name, 'Chris');
});

test('missing choices are asked by the code, with only that item\'s real options', async () => {
  const say = async (itemId, modifiers, h) => (await play([['add_item', { itemId, modifiers }]], h));
  const chicken = await say('chicken-sandwich', [], hear('A chicken sandwich'));
  assert.equal(chicken.state.cart.lines.length, 0);
  const out = await runTool('add_item', { itemId: 'chicken-sandwich' }, newOrderState(), menu, opts(hear('A chicken sandwich')));
  assert.equal(out.ask, 'Which side would you like with the chicken sandwich: fries, a side salad, or onion rings for $1.50 more?');
  assert.doesNotMatch(out.ask, /temperature|cooked/);
  const ask = async (itemId, modifiers, said) => (await runTool('add_item', { itemId, modifiers }, newOrderState(), menu, opts(hear(said)))).ask;
  assert.equal(await ask('harbor-burger', [], 'A burger'), 'How would you like the burger cooked?');
  assert.match(await ask('harbor-burger', [{ groupId: 'temp', optionIds: ['medium'] }], 'A burger, medium'), /^Which side would you like with the burger/);
  assert.match(await ask('soda', [], 'A soda'), /cola, diet cola, lemon-lime, or sweet tea\?$/);
  assert.match(await ask('wings', [], 'Some wings'), /^Which sauce would you like for the wings: buffalo/);
});

test('a missing side takes one request, and "and a coke" is not rushed to the name', async () => {
  const { takeTurn } = require('../phone/call');
  const call = (name, args) => ({ content: null, tool_calls: [{ id: name, function: { name, arguments: JSON.stringify(args) } }] });
  const multi = (...m) => ({ content: null, tool_calls: m.flatMap(x => x.tool_calls) });
  const cola = call('add_item', { itemId: 'soda', modifiers: [{ groupId: 'flavor', optionIds: ['cola'] }] });
  const script = [call('add_item', { itemId: 'chicken-sandwich' }), multi(cola, call('checkout', {})), call('checkout', {})];
  let n = 0;
  const client = { chat: { completions: { create: async () => { n++; return stream(script.shift()); } } } };
  const base = { callSid: 'c', callerId: null, store: memoryStore(), menu, client, now: NOON };
  assert.match((await takeTurn({ ...base, text: 'A chicken sandwich' })).reply, /^Which side/);
  assert.equal(n, 1);
  assert.equal((await takeTurn({ ...base, text: 'And a coke' })).reply, 'Got it. Anything else?');
  assert.match((await takeTurn({ ...base, text: "That's everything" })).reply, /What name/);
});
