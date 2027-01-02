const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const axios = require('axios');
const express = require('express');
const WebSocket = require('ws');
const Conversation = require('../models/conversations');
const leads = require('../services/leads');
const booking = require('../services/booking');
const { mask } = require('../services/tracing');
const demo = require('../phone/relay');
const { aloud, unfinished, heardEmail } = require('../companyPhone/speech');
const { officeOpen, callerNumber, settings, LINES, SYSTEM_PROMPT } = require('../companyPhone/config');
const { createBrain } = require('../companyPhone/brain');
const { createSession } = require('../companyPhone/session');
const { attach, newConversation, PATH } = require('../companyPhone/relay');
const { createRouter } = require('../companyPhone/route');
const { memoryStore } = require('../companyPhone/store');
const { pretendTimes } = require('../evals/arwin/bookings');
const { finishCall, worthSaving } = require('../companyPhone/finish');

const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const TOKEN = 'test-token';
const OPEN = new Date('2027-01-05T15:00:00Z'); // Tuesday 10 AM Eastern
const SID = 'CA0123';
const noSaving = (t) => t.mock.method(Conversation.prototype, 'save', async function save() { return this; });
const quiet = (t) => { for (const level of ['error', 'warn', 'info']) t.mock.method(console, level, () => {}); };

test('addresses, numbers and prices are written the way they are heard', () => {
  assert.equal(aloud('I have jamie.c2@gmail.com, right?'), 'I have J, A, M, I, E, dot, C, two, at gmail dot com, right?');
  assert.equal(aloud('It goes to jamie.c2@gmail.com.'), 'It goes to jamie dot c2 at gmail dot com.');
  assert.equal(aloud('Email admin@cyrusgroupinnovations.com.'), 'Email admin at cyrus group innovations dot com.');
  assert.equal(aloud('Is (470) 555-0142 best? Or 4045550123?'), 'Is four seven zero, five five five, zero one four two best? Or four zero four, five five five, zero one two three?');
  assert.equal(aloud('From $2,500, or $150 to $400 a month.'), 'From 2,500 dollars, or 150 dollars to 400 dollars a month.');
  assert.equal(aloud('Monday, January 4 at 10 AM Eastern'), 'Monday, January 4 at 10 AM Eastern');
});

test('she waits while someone is still spelling or reading out a number', () => {
  for (const text of ["it's j a m i e", 'J-A-M-I-E at', 'jamie dot']) assert.ok(unfinished(text), text);
  assert.ok(unfinished('404 555', 'What is the best number?'));
  for (const text of ['jamie@example.org', 'Yes, that works.', 'How much is a chatbot?', 'I need a website']) assert.ok(!unfinished(text), text);
  assert.ok(!unfinished('404-555-0123', 'What is the best number?'));
});

// The first one is how a real call was written down.
test('an email address is put together from how it was heard', () => {
  for (const text of ['F R O Z Z E L@me.com.', 'Yeah. f r o z z e l@me.com', 'f, r, o, z, z, e, l at m e dot com.', "It's F-R-O-Z-Z-E-L at me dot com", 'f r o double z e l at me dot com', 'F as in Frank, r o z z e l at me dot com', 'It is frozzle at me dot com, F R O Z Z E L']) assert.deepEqual(heardEmail(text), { email: 'frozzel@me.com', spelled: true }, text);
  assert.deepEqual(heardEmail('J A M I E dot C A R T E R two at example dot org'), { email: 'jamie.carter2@example.org', spelled: true });
  assert.deepEqual(heardEmail('jamie underscore carter at example dot co dot uk'), { email: 'jamie_carter@example.co.uk', spelled: false });
  for (const text of ['Yes, please.', 'Wednesday at 2', 'Meet me at the office', 'f r o z z']) assert.equal(heardEmail(text), null, text);
});

test('office hours and hidden numbers', () => {
  assert.ok(officeOpen(OPEN));
  assert.ok(!officeOpen(new Date('2027-01-05T23:00:00Z'))); // 6 PM
  assert.ok(!officeOpen(new Date('2027-01-05T13:59:00Z'))); // 8:59 AM
  assert.ok(!officeOpen(new Date('2027-01-09T15:00:00Z'))); // Saturday
  assert.equal(callerNumber('+14045550123'), '4045550123');
  for (const from of ['anonymous', '+7378742833', undefined, '']) assert.equal(callerNumber(from), null);
  assert.equal(settings({ COMPANY_PHONE_RING_TO: '(404) 555-0123' }).ringTo, '+14045550123');
  assert.equal(settings({}).ringTo, null);
  assert.equal(settings({ COMPANY_PHONE_CALL_MINUTES: 'x' }).callMinutes, 10);
});

test('spelled emails and spoken numbers stay out of Langfuse', () => {
  assert.equal(mask('It is j a m i e'), 'It is [spelled]');
  assert.equal(mask('four zero four five five five zero one two three'), '[phone]');
  assert.equal(mask('I need one or two new pages'), 'I need one or two new pages');
});

/* ---- Brain ---- */
test('details are checked before they are saved', async (t) => {
  noSaving(t);
  const conv = newConversation(SID, '+14045550123');
  const results = [];
  const brain = createBrain({ conv, callerId: '4045550123', canBook: false, ask: async ({ booking: helper, systemPrompt, question }) => {
    assert.equal(systemPrompt, SYSTEM_PROMPT);
    assert.match(helper.rules(), /calling from 4045550123\. They have not said yet/);
    assert.ok(!helper.tools.some((x) => x.function.name === 'book_call'));
    for (const args of [{ name: 'Jamie Carter', needs: 'a new website' }, { email: 'jamie at example' }, { email: 'Jamie@Example.org' }, { phone: '555-0142' }, { phone: '470 555 0142' }, { name: '12' }]) results.push(await helper.run('save_details', args));
    return { reply: `You said ${question}` };
  } });
  await brain.turn('Jamie Carter, there is a dot in my address, 470 555 0142');
  assert.deepEqual(conv.toObject().contact, { phone: '4705550142', name: 'Jamie Carter', projectGoals: 'a new website', email: 'jamie@example.org' });
  assert.deepEqual(results.map((r) => Boolean(r.problems)), [false, true, false, true, false, true]);
  assert.match(results[2].notes[0], /Read the email/);
});

test('the phone rules never send a caller to a box to type in', () => {
  const conv = newConversation(SID, '+14045550123');
  const rules = booking.forVisitor(conv, { byPhone: true, clock: () => OPEN }).rules();
  assert.doesNotMatch(rules, /typed|box/);
  assert.match(rules, /save_details/);
  assert.match(booking.forVisitor(conv, { clock: () => OPEN }).rules(), /typed in the box below the chat/);
  assert.match(SYSTEM_PROMPT, /AI assistant/);
});

test('on the phone she asks for a day, then offers up to three times on it', async (t) => {
  quiet(t);
  const conv = newConversation(SID, '+14045550123');
  conv.messages.push({ role: 'user', text: 'I would like to book a call' });
  const all = pretendTimes(OPEN).filter((x) => booking.eastern(x).date !== '2027-01-08' && !(booking.eastern(x).date === '2027-01-11' && booking.eastern(x).minute < 720));
  const make = (byPhone) => booking.forVisitor(conv, { byPhone, clock: () => OPEN, times: async () => all, db: { save: async () => {} } });
  const phone = make(true);
  const find = (args) => phone.run('find_times', args);
  const hours = (r) => r.times.map((x) => x.say.replace(/^.* at | Eastern$/g, ''));
  assert.match(phone.rules(), /first ask which day/);
  assert.doesNotMatch(make(false).rules(), /first ask which day/);
  for (const args of [{}, { part: 'morning' }, { time: '14:00' }, { date: '2027-01-07' }]) { // she may not pick the day herself
    const r = await find(args);
    assert.equal(r.answer, 'ask for a day');
    assert.deepEqual(r.times, []);
    assert.match(r.note, /which day/);
  }
  conv.messages.push({ role: 'user', text: 'Any day is fine' });
  assert.match((await find({})).times[0].say, /January 6/);
  conv.messages.pop();
  conv.messages.push({ role: 'ai', text: 'What day works best?' }, { role: 'user', text: 'Thursday' });
  assert.deepEqual(hours(await find({ date: '2027-01-07' })), ['10 AM', '12:30 PM', '3:30 PM']);
  assert.ok(hours(await find({ date: '2027-01-07', part: 'morning' })).every((x) => /AM/.test(x)));
  assert.equal((await find({ date: '2027-01-07', time: '14:00' })).answer, 'missing details'); // their own time, and it is open
  const none = await find({ date: '2027-01-11', part: 'morning' });
  assert.match(none.note, /nothing is open that morning/);
  assert.equal(none.times.length, 3);
  for (const date of ['2027-01-08', '2027-01-09']) { // a full day, and a Saturday
    const r = await find({ date });
    assert.deepEqual(r.times, []);
    assert.match(r.note, /Monday, January 11/);
  }
  assert.equal((await make(false).run('find_times', {})).times.length, 3); // the website still offers three days
});

// A visitor who picks a time, with a pretend calendar.
function bookingBrain(t, script) {
  noSaving(t); quiet(t);
  const start = new Date('2027-01-07T15:00:00Z'); // Thursday 10 AM
  const conv = newConversation(SID, '+14045550123');
  conv.set('contact.name', 'Jamie Carter'); conv.set('contact.email', 'jamie@example.org');
  const booked = [];
  const brain = createBrain({ conv, callerId: '4045550123', canBook: true, ask: async ({ booking: helper }) => script(helper, start.toISOString()), bookingOptions: {
    clock: () => OPEN, times: async () => [start], notify: async () => {}, book: async (c) => { booked.push(c); return { calendarEventId: 'x' }; },
    db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [] }
  } });
  return { brain, conv, booked };
}
const askThenBook = async (helper, id) => { await helper.run('save_details', { phone: '470 555 0142' }); const r = await helper.run('book_call', { id }); return { reply: r.answer === 'booked' ? 'You are booked.' : 'Thursday at 10 AM, jamie@example.org. Should I book it?' }; };

test('a call is booked only after a yes to something the caller heard', async (t) => {
  const { brain, booked } = bookingBrain(t, askThenBook);
  let out = await brain.turn('Thursday at 10 please, and use 470 555 0142');
  assert.ok(out.asked);
  brain.unheard(); // they kept talking, so it was never said
  out = await brain.turn('Yes');
  assert.equal(booked.length, 0);
  await brain.said(out.reply);
  await brain.cutOff('Thursday', true); // cut off after one word
  out = await brain.turn('Yes');
  assert.equal(booked.length, 0);
  await brain.said(out.reply);
  out = await brain.turn('Yes');
  assert.equal(booked.length, 1);
  assert.ok(out.mustSay);
});

// From the first real call, January 1: a cancelled call whose time was hidden by a job search event.
test('an earlier cancelled call never blocks a new one, and a refusal is not asked again', async (t) => {
  for (const free of [true, false]) {
    noSaving(t); quiet(t);
    const start = new Date('2027-01-07T15:00:00Z'), id = start.toISOString();
    const conv = newConversation(SID, '+14045550123');
    conv.set('contact.name', 'Jamie Carter'); conv.set('contact.email', 'jamie@example.org');
    const old = new Conversation({ conversationsId: 'old', booking: { status: 'booked', start: new Date('2027-01-06T18:30:00Z'), bookedAt: new Date('2027-01-04T18:00:00Z') } });
    const answers = [];
    const brain = createBrain({ conv, callerId: '4045550123', canBook: true, ask: async ({ booking: helper }) => { await helper.run('save_details', { phone: '470 555 0142' }); const r = await helper.run('book_call', { id }); answers.push(r.answer); return { reply: 'Should I book it?' }; }, bookingOptions: {
      clock: () => OPEN, times: async () => [start], free: async () => free, notify: async () => {}, book: async () => ({ calendarEventId: 'x' }),
      db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [old] }
    } });
    for (const line of ['The first one, and use 470 555 0142', 'Yes', 'Thank you']) { const out = await brain.turn(line); await brain.said(out.reply); }
    assert.deepEqual(answers, free ? ['ask for a yes', 'booked', 'already booked'] : ['ask for a yes', 'not booked', 'not booked']);
    assert.equal(old.booking.status, free ? 'cancelled' : 'booked');
  }
});

test('the last missing detail leads straight to the read-back, and the calendars are read once', async (t) => {
  noSaving(t); quiet(t);
  const start = new Date('2027-01-07T15:00:00Z'), id = start.toISOString();
  const conv = newConversation(SID, '+14045550123');
  let reads = 0;
  const results = [];
  const script = [[['find_times', {}], ['book_call', { id }]], [['save_details', { name: 'Jamie Carter', phone: '4045550123' }]], [['save_details', { use_caller_number: true }]], [['save_details', { email: 'jamie@example.org' }]]];
  const brain = createBrain({ conv, callerId: '4045550123', canBook: true, ask: async ({ booking: helper }) => { for (const [name, args] of script.shift()) results.push(await helper.run(name, args)); return { reply: 'ok' }; }, bookingOptions: {
    clock: () => OPEN, times: async () => { reads += 1; return [start]; }, db: { save: async () => {} }
  } });
  await brain.greet();
  for (const [line, next] of [['The first one', 'Your name?'], ['Jamie Carter', 'Should we use the number you are calling from?'], ['Yes, that is fine', 'Your email?']]) { const out = await brain.turn(line); assert.ok(!out.asked); await brain.said(next); }
  const out = await brain.turn('jamie@example.org');
  assert.ok(out.asked);
  assert.equal(results[1].answer, 'missing details');
  assert.match(results[1].missing.at(-1), /calling from or another one/);
  assert.match(results[2].problems[0], /Ask them first/); // she may not settle it by herself
  assert.deepEqual(results[3].saved, ['phone']);
  assert.equal(results[3].booking, undefined); // the email address is still missing
  assert.equal(results[4].booking.answer, 'ask for a yes');
  assert.equal(reads, 1);
});

test('she asks a hidden caller for a number once before hanging up, but not a sales recording', async (t) => {
  noSaving(t);
  const caller = (from, reason) => {
    const conv = newConversation(SID, from);
    return createBrain({ conv, callerId: callerNumber(from), canBook: false, ask: async ({ booking: helper }) => { await helper.run('end_call', { reason }); return { reply: 'ok' }; } });
  };
  const hidden = caller('anonymous', 'done');
  assert.equal((await hidden.turn('bye')).ending, null);
  assert.equal((await hidden.turn("No, I'd rather not")).ending, 'done');
  assert.equal((await caller('anonymous', 'spam').turn('Press one now')).ending, 'spam');
  assert.equal((await caller('+14045550123', 'done').turn('bye')).ending, 'done');
});

test('she never hangs up on someone who is still talking business', async (t) => {
  noSaving(t);
  const ends = async (...lines) => {
    const conv = newConversation(SID, '+14045550123');
    const brain = createBrain({ conv, callerId: '4045550123', canBook: false, ask: async ({ booking: helper }) => { await helper.run('end_call', { reason: 'done' }); return { reply: 'ok' }; } });
    let out;
    for (const line of lines) out = await brain.turn(line);
    return out.ending;
  };
  for (const lines of [['I would like to book a free consultation.'], ['Thanks, I want to book a call'], ['Hi', 'Yes, that time is good.']]) assert.equal(await ends(...lines), null, lines.at(-1));
  for (const lines of [['Sorry, wrong number'], ['Hi', "No, that's everything"], ['Hi', 'Thank you so much'], ['Hi', 'Okay, bye']]) assert.equal(await ends(...lines), 'done', lines.at(-1));
});

test('when the model says nothing it is asked once more, and then she asks the caller to repeat', async (t) => {
  noSaving(t); quiet(t);
  for (const second of ['Which day works best for you?', '']) {
    const replies = ['', second];
    const mock = t.mock.method(axios, 'post', async (url) => { if (!/chat\/completions/.test(url)) throw new Error('offline'); return { data: { choices: [{ message: { content: replies.shift() } }] } }; });
    const conv = newConversation(SID, '+14045550123');
    assert.equal((await createBrain({ conv, callerId: '4045550123', canBook: false }).turn('I want to book')).reply, second || LINES.again);
    assert.equal(replies.length, 0);
    mock.mock.restore();
  }
});

// From a practice call, January 2: "How about Saturday?" got Monday's times, without a word about Saturday.
test('a caller who asks for the weekend is told, not moved to another day', async (t) => {
  quiet(t);
  const find = async (text, args) => {
    const conv = newConversation(SID, '+14045550123');
    conv.messages.push({ role: 'ai', text: 'What day works best for you?' }, { role: 'user', text });
    return booking.forVisitor(conv, { byPhone: true, clock: () => OPEN, times: async () => pretendTimes(OPEN), db: { save: async () => {} } }).run('find_times', args);
  };
  for (const text of ['How about Saturday?', 'This weekend', 'Sunday at noon']) {
    const r = await find(text, { date: '2027-01-11' });
    assert.deepEqual(r.times, [], text);
    assert.match(r.note, /Monday to Friday only.*Monday, January 11/);
  }
  for (const text of ['Not Saturday, Monday', 'Right after the weekend', 'I am away Saturday, so any day after']) assert.equal((await find(text, { date: '2027-01-11' })).times.length, 3, text);
});

// From a practice call, January 2: "Thursday works" was saved as Keisha Morgan.
test('a name, email address or number that nobody said is never saved', async (t) => {
  noSaving(t);
  const save = async (said, args, asked) => {
    const conv = newConversation(SID, '+14045550123');
    if (asked) conv.messages.push({ role: 'ai', text: asked });
    await createBrain({ conv, callerId: '4045550123', canBook: false, ask: async ({ booking: helper }) => { await helper.run('save_details', args); return { reply: 'ok' }; } }).turn(said);
    return conv.toObject().contact;
  };
  for (const args of [{ name: 'Keisha Morgan' }, { email: 'keisha@example.org' }, { phone: '678 555 0188' }]) assert.deepEqual(await save('Thursday works.', args, 'Which day works best for you?'), { phone: '4045550123' });
  assert.equal((await save('Hi, this is Maria Lopez with Brightpath', { name: 'Maria Lopez' })).name, 'Maria Lopez');
  assert.equal((await save("It's J A M I E", { name: 'Jamie' })).name, 'Jamie');
  assert.equal((await save('Jon Smith', { name: 'John Smith' }, 'What is your name?')).name, 'John Smith');
  assert.equal((await save('Call me at six seven eight five five five zero one eight eight', { phone: '6785550188' })).phone, '6785550188');
});

test('open times that were looked up are always said', async (t) => {
  noSaving(t); quiet(t);
  const say = async (reply, args) => {
    const conv = newConversation(SID, '+14045550123');
    return (await createBrain({ conv, callerId: '4045550123', canBook: true, ask: async ({ booking: helper }) => { await helper.run('find_times', args); return { reply }; }, bookingOptions: { clock: () => OPEN, times: async () => pretendTimes(OPEN), db: { save: async () => {} } } }).turn('Thursday works')).reply;
  };
  assert.equal(await say('Which time works?', { date: '2027-01-07' }), 'On Thursday, January 7, I have 10 AM, 12:30 PM or 3:30 PM Eastern. Which one works, or would you like another time that day?');
  assert.match(await say('Sorry?', { date: '2027-01-07', time: '18:00' }), /^That time is not open\. On Thursday/);
  assert.equal(await say('I have 10 AM or 3:30 PM.', { date: '2027-01-07' }), 'I have 10 AM or 3:30 PM.');
  assert.equal(await say('Nothing that day. Would Monday work?', { date: '2027-01-09' }), 'Nothing that day. Would Monday work?');
});

test('a spelled email address is saved the first time, whatever the model makes of it', async (t) => {
  noSaving(t);
  for (const [said, given, saved] of [['F R O Z Z E L@me.com.', 'f r o z z e l@me.com', 'frozzel@me.com'], ['F R O Z Z E L@me.com.', 'L@me.com', 'frozzel@me.com'], ['frozzel at me dot com', 'frozzel@me', 'frozzel@me.com'], ['No, with one Z', 'frozel@me.com', 'frozel@me.com']]) {
    const conv = newConversation(SID, '+14045550123');
    conv.messages.push({ role: 'ai', text: 'What is your email address?' });
    await createBrain({ conv, callerId: '4045550123', canBook: false, ask: async ({ booking: helper }) => { await helper.run('save_details', { email: given }); return { reply: 'ok' }; } }).turn(said);
    assert.equal(conv.contact.email, saved);
  }
});

/* ---- Session ---- */
function call({ turn, ...options } = {}) {
  const sent = [], said = [], results = [], log = [];
  const brain = {
    conv: { contact: { phone: '4045550123' }, messages: [] },
    greet: async () => 'Hello.',
    turn: async (text) => { said.push(text); return { ending: null, mustSay: false, asked: false, ...(await turn(text)) }; },
    said: async (reply) => { log.push(reply); }, unheard: () => { log.push('unheard'); }, cutOff: async (...args) => { log.push(['cut', ...args]); }
  };
  const s = createSession({ send: (m) => sent.push(m), open: async () => brain, done: async (r) => { results.push(r); }, letterMs: 0, quietMs: 5000, fillerMs: 5000, spellingMs: 40, ...options });
  return { s, said, log, results, sent, words: () => sent.filter((m) => m.type === 'text').map((m) => m.token), ended: () => sent.some((m) => m.type === 'end'), start: () => s.message({ type: 'setup', callSid: SID }), say: (voicePrompt) => s.message({ type: 'prompt', voicePrompt, last: true }) };
}

test('a call greets, answers, and ends when she says goodbye', async () => {
  const c = call({ turn: (text) => ({ reply: `You said ${text}`, ending: text === 'bye' ? 'done' : null }) });
  await c.start();
  c.say('hello'); await pause(10);
  c.say('bye'); await pause(10);
  assert.deepEqual(c.words(), ['Hello.', 'You said hello', 'You said bye']);
  await pause(560);
  assert.ok(c.ended());
  await c.s.close(); await c.s.close();
  assert.equal(c.results.length, 1);
  assert.equal(c.results[0].minutes, 1);
});

test('talking again after the goodbye keeps the line open', async () => {
  const c = call({ turn: (text) => ({ reply: 'Ok', ending: text === 'bye' ? 'spam' : null }) });
  await c.start();
  c.say('bye'); await pause(10);
  c.say('wait, one more thing'); await pause(600);
  assert.ok(!c.ended());
  await c.s.close();
  assert.equal(c.results[0].spam, false);
});

test('an answer that is out of date is dropped, but a booking is always said', async () => {
  for (const mustSay of [false, true]) {
    const c = call({ turn: async (text) => { await pause(40); return { reply: `re: ${text}`, mustSay }; } });
    await c.start();
    c.say('first'); await pause(5);
    c.say('second'); await pause(120);
    assert.deepEqual(c.words().slice(1), mustSay ? ['re: first', 're: second'] : ['re: second']);
    assert.equal(c.log.includes('unheard'), !mustSay);
    await c.s.close();
  }
});

test('spelling with pauses becomes one turn', async () => {
  const c = call({ turn: () => ({ reply: 'Ok' }) });
  await c.start();
  c.say('it is j a m'); await pause(15);
  c.say('i e at'); await pause(15);
  c.say('example dot org'); await pause(20);
  assert.deepEqual(c.said, ['it is j a m i e at example dot org']);
  await c.s.close();
});

test('only what the caller heard is kept when they talk over her', async () => {
  const c = call({ turn: () => ({ reply: 'Thursday at 10 AM. Should I book that for you?', asked: true }) });
  await c.start();
  c.say('Thursday'); await pause(10);
  c.s.message({ type: 'interrupt', utteranceUntilInterrupt: 'Thursday at' }); await pause(5);
  assert.deepEqual(c.log.at(-1), ['cut', 'Thursday at', true]);
  await c.s.close();
});

// From a real call, January 1: she asked "Are you still there?" after the read-back, and the yes was thrown away.
test('answering "are you still there" does not undo the read-back', async () => {
  const c = call({ turn: () => ({ reply: 'Thursday at 10 AM. Should I book that for you?', asked: true }), quietMs: 40 });
  await c.start();
  c.say('Thursday'); await pause(60);
  assert.equal(c.words().at(-1), LINES.stillThere);
  await c.s.message({ type: 'interrupt', utteranceUntilInterrupt: 'Are you' });
  assert.ok(!c.log.some((x) => x[0] === 'cut'));
  await c.s.close();
  const d = call({ turn: () => ({ reply: 'Thursday at 10 AM. Should I book that for you?', asked: true }) });
  await d.start();
  d.say('Thursday'); await pause(10);
  await d.s.message({ type: 'interrupt', utteranceUntilInterrupt: 'something else entirely' });
  assert.ok(!d.log.some((x) => x[0] === 'cut'));
  await d.s.close();
});

test('two failures in a row end the call politely, and it is marked as failed', async (t) => {
  quiet(t);
  const c = call({ turn: async () => { throw new Error('down'); } });
  await c.start();
  c.say('hi'); await pause(10);
  c.say('hi?'); await pause(10);
  assert.equal(c.words()[1], LINES.trouble);
  assert.match(c.words()[2], /phone system is having trouble/);
  await c.s.close();
  assert.equal(c.results[0].failed, true);
});

test('silence: one question, then goodbye. And the time limit ends the call', async () => {
  const c = call({ turn: () => ({ reply: 'Ok' }), quietMs: 30 });
  await c.start(); await pause(120);
  assert.deepEqual(c.words().slice(1), [LINES.stillThere, LINES.bye]);
  await c.s.close();
  const d = call({ turn: () => ({ reply: 'Ok' }), callMinutes: 30 / 60000 });
  await d.start(); await pause(60);
  assert.match(d.words().at(-1), /all the time I have/);
  await d.s.close();
});

/* ---- Leads ---- */
test('which calls become a lead', () => {
  const conv = (lines, contact = { phone: '4045550123' }) => new Conversation({ conversationsId: 'x', contact, messages: [{ role: 'ai', text: 'Hi' }, ...lines.map((text) => ({ role: 'user', text }))] });
  assert.ok(!worthSaving(conv([]), {}));
  assert.ok(!worthSaving(conv(['Wrong number']), {}));
  assert.ok(worthSaving(conv(['Wrong number']), { failed: true }));
  assert.ok(worthSaving(conv(['a', 'b']), {}));
  assert.ok(worthSaving(conv(['a'], { phone: '4045550123', name: 'Jamie' }), {}));
  assert.ok(!worthSaving(conv(['a', 'b'], { name: 'Bot' }), { spam: true }));
});

test('a caller who rang before is added to the same HubSpot contact', async (t) => {
  quiet(t);
  const updates = [], sent = [];
  t.mock.method(Conversation, 'findOne', () => ({ sort: () => ({ select: async () => ({ hubspotLeadId: '77' }) }) }));
  t.mock.method(Conversation, 'updateOne', async (_, u) => { updates.push(u.$set); });
  t.mock.method(leads, 'send', async (id) => { sent.push(id); });
  const conv = newConversation(SID, '+14045550123');
  conv.set('contact.name', 'Jamie');
  const store = memoryStore();
  await store.start(SID, { month: '2027-01' });
  await finishCall({ callSid: SID, store, brain: { conv }, minutes: 3 });
  assert.equal(updates[0].hubspotLeadId, '77');
  assert.equal(updates[0]['lead.createdContact'], false);
  assert.deepEqual(sent, [`phone-${SID}`]);
  assert.equal(await store.monthMinutes('2027-01'), 3);
});

/* ---- Twilio ---- */
async function serve(t, { now = OPEN, store = memoryStore(), withDemo = false, brainOptions, finish = async () => {} } = {}) {
  const app = express();
  app.use('/api/company-phone', createRouter({ store, token: TOKEN, clock: () => now }));
  const server = http.createServer(app);
  if (withDemo) demo.attach(server, { store: { getCall: async () => null }, token: TOKEN, sendOrder: null });
  attach(server, { store, token: TOKEN, brainOptions, finish });
  await new Promise((r) => { server.listen(0, r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const host = `127.0.0.1:${server.address().port}`;
  const post = async (path, fields, signature) => {
    const url = `https://${host}/api/company-phone${path}`;
    const res = await fetch(url.replace('https', 'http'), { method: 'POST', body: new URLSearchParams(fields), headers: { 'x-twilio-signature': signature ?? demo.sign(TOKEN, url, fields) } });
    return { status: res.status, text: await res.text() };
  };
  const socket = (path, signed = true) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}${path}`, { headers: signed ? { 'x-twilio-signature': demo.sign(TOKEN, `wss://${host}${path}`) } : {} });
    ws.on('open', () => resolve(ws)); ws.on('error', reject);
  });
  return { post, socket, store, host };
}
const env = (t, values) => { const old = { ...process.env }; Object.assign(process.env, values); t.after(() => { for (const k of Object.keys(values)) if (k in old) process.env[k] = old[k]; else delete process.env[k]; }); };
const INCOMING = { CallSid: SID, From: '+14045550123' };

test('requests that Twilio did not sign are refused', async (t) => {
  const { post, socket } = await serve(t);
  for (const path of ['/incoming', '/screen?call=CA0123', '/after-ring', '/ended']) assert.equal((await post(path, INCOMING, 'wrong')).status, 403);
  await assert.rejects(socket(PATH, false), /403/);
});

test('without your number, Arwin answers', async (t) => {
  env(t, { COMPANY_PHONE_RING_TO: '', COMPANY_PHONE_PAUSED: '' });
  const { post, host } = await serve(t);
  const { text } = await post('/incoming', INCOMING);
  assert.ok(text.includes(`url="wss://${host}${PATH}"`));
  assert.ok(!text.includes('<Dial'));
});

test('your phone rings first in office hours, and only a 1 connects you', async (t) => {
  env(t, { COMPANY_PHONE_RING_TO: '4705550100', COMPANY_PHONE_PAUSED: '' });
  const { post } = await serve(t);
  const { text } = await post('/incoming', INCOMING);
  assert.match(text, /<Dial[^>]+answerOnBridge="true"/);
  assert.match(text, /\+14705550100<\/Number>/);
  const child = { CallSid: 'CAchild' };
  assert.match((await post(`/screen?call=${SID}`, child)).text, /Press 1 to take it[\s\S]*<Hangup\/>/);
  assert.match((await post(`/screen?call=${SID}`, { ...child, Digits: '2' })).text, /<Response><Hangup\/>/);
  assert.match((await post('/after-ring', { ...INCOMING, DialCallStatus: 'completed', DialBridged: 'true' })).text, /ConversationRelay/); // voicemail picked up
  assert.match((await post(`/screen?call=${SID}`, { ...child, Digits: '1' })).text, /<Response><\/Response>/);
  assert.match((await post('/after-ring', { ...INCOMING, DialCallStatus: 'completed' })).text, /<Response><Hangup\/>/);
});

test('after hours Arwin answers right away, and limits hold', async (t) => {
  quiet(t);
  env(t, { COMPANY_PHONE_RING_TO: '4705550100', COMPANY_PHONE_PAUSED: '', COMPANY_PHONE_CALLS_PER_DAY: '2', COMPANY_PHONE_OWN_NUMBERS: '4045550199' });
  const now = new Date('2027-01-06T01:00:00Z'), plain = memoryStore();
  const { post, store } = await serve(t, { now, store: { ...plain, start: (sid, fields) => plain.start(sid, { ...fields, createdAt: now }) } });
  const ring = async (n, From = '+14045550123') => (await post('/incoming', { CallSid: `CA${n}`, From })).text;
  assert.match(await ring(1), /ConversationRelay/);
  assert.match(await ring(2), /ConversationRelay/);
  assert.match(await ring(3), /take your call right now/);
  for (const n of [4, 5, 6]) assert.match(await ring(n, '+14045550199'), /ConversationRelay/); // yours
  await store.update('CA1', { minutes: 200 });
  assert.match(await ring(7, '+14045550199'), /take your call right now/);
  await store.update('CA1', { minutes: 1 });
  process.env.COMPANY_PHONE_PAUSED = 'true';
  assert.match(await ring(8, '+14045550199'), /take your call right now/);
});

test('a whole call over a real socket, beside the restaurant line', async (t) => {
  noSaving(t);
  const done = [];
  const { socket } = await serve(t, { withDemo: true, finish: async (r) => { done.push(r); }, brainOptions: { canBook: false, ask: async ({ question, booking: helper }) => {
    await helper.run('save_details', { name: 'Jamie Carter' });
    if (/bye/.test(question)) await helper.run('end_call', { reason: 'done' });
    return { reply: 'It starts at $2,500.' };
  } } });
  (await socket(demo.PATH)).close(); // the restaurant line still gets its calls
  await assert.rejects(socket('/somewhere/else'), /404/);
  const ws = await socket(PATH);
  const heard = [];
  ws.on('message', (d) => heard.push(JSON.parse(d)));
  const send = (m) => ws.send(JSON.stringify(m));
  send({ type: 'setup', callSid: SID, from: '+14045550123' }); await pause(40);
  send({ type: 'prompt', voicePrompt: 'This is Jamie Carter. How much is a chatbot?', last: true }); await pause(40);
  assert.equal(heard[0].token, aloud(LINES.greeting));
  assert.equal(heard[1].token, 'It starts at 2,500 dollars.');
  ws.close(); await pause(40);
  assert.equal(done.length, 1);
  const { conv } = done[0].brain;
  assert.equal(conv.channel, 'phone');
  assert.deepEqual(conv.messages.map((m) => m.role), ['ai', 'user', 'ai']);
  assert.equal(conv.contact.name, 'Jamie Carter');
});
