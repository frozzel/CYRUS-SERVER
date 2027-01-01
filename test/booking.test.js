const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
require('../services/rag').retrieve = async () => []; // before arwin.js picks it up
const Conversation = require('../models/conversations');
const booking = require('../services/booking');
const { answer } = require('../services/arwin');
const { learnContact } = require('../services/contact');
const { VISITORS, visit, pretendTimes } = require('../evals/arwin/bookings');
const { createCalendar } = require('../memory/services/calendar');

const NOW = new Date('2027-01-01T17:00:00Z'); // Friday noon Eastern
const TEN = '2027-01-04T15:00:00.000Z'; // Monday 10 AM
const TWO = '2027-01-05T19:00:00.000Z'; // Tuesday 2 PM
const problem = (status) => Object.assign(new Error('x'), status ? { response: { status, data: {} } } : { code: 'ECONNABORTED' });

function setup(t, { contact = { name: 'Jamie Carter', email: 'jamie@example.org', phone: '4705550142' }, times, book, db } = {}) {
  for (const level of ['error', 'info']) t.mock.method(console, level, () => {});
  const conv = new Conversation({ conversationsId: 'b1', contact, messages: [{ role: 'user', text: 'That one please' }] });
  const booked = [];
  const mails = [];
  const helper = booking.forVisitor(conv, {
    clock: () => NOW,
    times: times || (async () => pretendTimes(NOW)),
    book: async (call) => { booked.push(call); return book ? book(call) : { calendarEventId: 'e1', isOffline: false }; },
    db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [], ...db },
    notify: async (_, what) => { mails.push(what); }
  });
  const say = (text) => { conv.messages.push({ role: 'ai', text: '...' }, { role: 'user', text }); learnContact(conv, text); };
  return { conv, booked, mails, say, run: (name, args = {}) => helper.run(name, args), helper };
}

test('a call is booked only after a yes in a later message', async (t) => {
  const { conv, booked, mails, say, run, helper } = setup(t);
  const first = await run('book_call', { id: TEN });
  assert.equal(first.answer, 'ask for a yes');
  assert.equal(first.time, 'Monday, January 4 at 10 AM Eastern');
  assert.equal((await run('book_call', { id: TEN })).answer, 'ask for a yes'); // the model calls twice in one turn
  assert.match(helper.rules(), /You asked whether to book Monday, January 4 at 10 AM Eastern \(id 2027-01-04T15:00:00\.000Z\)/);
  say('hmm, what does it cost?');
  assert.equal((await run('book_call', { id: TEN })).answer, 'ask for a yes');
  say('Yes please');
  assert.equal(booked.length, 0);
  assert.equal((await run('book_call', { id: TEN })).answer, 'booked');
  assert.deepEqual(booked.map(({ start, firstName, lastName, email }) => [start.toISOString(), firstName, lastName, email]), [[TEN, 'Jamie', 'Carter', 'jamie@example.org']]);
  assert.deepEqual(mails, ['booked']);
  assert.match(helper.rules(), /call is booked for Monday, January 4/);
  say('Yes, book Tuesday too');
  assert.equal((await run('book_call', { id: TWO })).answer, 'already booked');
  assert.equal(booked.length, 1);
  assert.equal(conv.booking.eventId, 'e1');
});

test('a yes counts only for the time and details that were read back', async (t) => {
  const { booked, say, run } = setup(t);
  await run('book_call', { id: TEN });
  say('Yes');
  assert.equal((await run('book_call', { id: TWO })).answer, 'ask for a yes'); // another time
  say('No');
  say('the first one works for me');
  assert.equal((await run('book_call', { id: TWO })).answer, 'ask for a yes'); // too long after it was read back
  say('Yes, but use other@example.org');
  assert.equal((await run('book_call', { id: TWO })).answer, 'ask for a yes'); // another email
  say('Yes');
  assert.equal((await run('book_call', { id: TWO })).answer, 'booked');
  assert.equal(booked[0].email, 'other@example.org');
});

test('after a cancellation the same person can book again', async (t) => {
  let open = pretendTimes(NOW);
  const close = (id) => { open = open.filter((x) => x.toISOString() !== id); };
  const { conv, booked, say, run } = setup(t, { times: async () => open, book: async ({ start }) => { close(start.toISOString()); return { calendarEventId: 'e' }; } });
  await run('book_call', { id: TEN }); say('Yes'); await run('book_call', { id: TEN });
  say('Another one on Tuesday');
  assert.equal((await run('book_call', { id: TWO })).answer, 'already booked');
  open = pretendTimes(NOW);
  assert.equal((await run('book_call', { id: TWO })).answer, 'already booked'); // too soon to tell
  conv.booking.bookedAt = new Date(+NOW - 3600000); // cancelled in HubSpot, an hour later
  say('I cancelled it, can I get Tuesday?');
  assert.equal((await run('book_call', { id: TWO })).answer, 'ask for a yes');
  assert.equal(conv.booking.status, 'cancelled');
  say('Yes');
  assert.equal((await run('book_call', { id: TWO })).answer, 'booked');
  assert.equal(booked.length, 2);

  // The same email in another chat: refused while the first call stands.
  const again = setup(t, { times: async () => open, db: { upcoming: async () => [conv] } });
  await again.run('book_call', { id: TEN }); again.say('Yes');
  assert.equal((await again.run('book_call', { id: TEN })).answer, 'not booked');
  open = pretendTimes(NOW);
  conv.booking.bookedAt = new Date(+NOW - 3600000);
  again.say('Try again'); await again.run('book_call', { id: TEN }); again.say('Yes');
  assert.equal((await again.run('book_call', { id: TEN })).answer, 'booked');
});

test('a call from last month does not block a new one', async (t) => {
  const { conv, say, run, helper } = setup(t);
  conv.set('booking', { status: 'booked', start: new Date(+NOW - 30 * 86400000), bookedAt: new Date(+NOW - 33 * 86400000) });
  assert.equal(helper.booked(), false);
  assert.doesNotMatch(helper.rules(), /call is booked for/);
  assert.equal((await run('book_call', { id: TEN })).answer, 'ask for a yes');
  say('Yes');
  assert.equal((await run('book_call', { id: TEN })).answer, 'booked');
});

test('what counts as a yes', () => {
  for (const yes of ['Yes', 'yep, book it', "that's right", 'Sounds good!', 'No problem, go ahead', 'perfect']) assert.ok(booking.saidYes(yes), yes);
  for (const no of ['no', "don't book it", 'Yes, but change the time', 'ok wait', 'sure, what does it cost?', 'Tuesday', 'maybe', '']) assert.ok(!booking.saidYes(no), no);
});

test('missing details and times outside the rules are refused', async (t) => {
  const { booked, run, conv } = setup(t, { contact: { name: 'Jamie', email: 'jamie@example.org' } });
  assert.deepEqual((await run('book_call', { id: TEN })).missing, ['last name', 'phone number']);
  for (const id of ['2027-01-04T14:30:00Z', '2027-01-03T16:00:00Z', '2027-01-01T20:00:00Z', 'soon']) assert.equal((await run('book_call', { id })).answer, 'not open', id);
  conv.messages.push({ role: 'ai', text: 'What is your last name?' }, { role: 'user', text: 'Carter' });
  learnContact(conv, 'Carter');
  assert.equal(conv.contact.name, 'Jamie Carter');
  assert.equal(booked.length, 0);
});

test('a time that was just taken, HubSpot saying no, and no answer at all', async (t) => {
  const ready = async (options) => { const s = setup(t, options); await s.run('book_call', { id: TEN }); s.say('Yes'); return s; };
  let open = pretendTimes(NOW);
  const gone = await ready({ times: async ({ fresh }) => (fresh ? open.filter((x) => x.toISOString() !== TEN) : open) });
  assert.equal((await gone.run('book_call', { id: TEN })).answer, 'not open');
  assert.equal(gone.booked.length, 0);

  const refused = await ready({ book: async () => { throw problem(400); } });
  assert.equal((await refused.run('book_call', { id: TEN })).answer, 'not booked');
  assert.deepEqual([refused.conv.booking.status, refused.mails], ['failed', []]);

  const silent = await ready({ book: async () => { throw problem(); } });
  assert.match((await silent.run('book_call', { id: TEN })).note, /team will reach out/);
  assert.deepEqual([silent.conv.booking.status, silent.mails], ['unsure', ['unsure']]);
  await silent.run('book_call', { id: TEN });
  assert.equal(silent.booked.length, 1); // never tried twice

  const offline = await ready({ book: async () => ({ calendarEventId: '', isOffline: true }) });
  assert.equal((await offline.run('book_call', { id: TEN })).answer, 'booked');
  assert.deepEqual(offline.mails, ['no calendar event']);

  const limited = await ready({ db: { tooMany: async () => true } });
  assert.equal((await limited.run('book_call', { id: TEN })).answer, 'not booked');
  const busy = await ready({ db: { claim: async () => false } });
  assert.equal((await busy.run('book_call', { id: TEN })).answer, 'not booked');
  assert.equal(limited.booked.length + busy.booked.length, 0);
});

test('finding times: the one asked for, the same day, or the next open day', async (t) => {
  const { run, helper } = setup(t);
  const exact = await run('find_times', { date: '2027-01-05', time: '14:00' });
  assert.deepEqual([exact.requested, exact.times, exact.answer], ['open', [{ id: TWO, say: 'Tuesday, January 5 at 2 PM Eastern' }], 'ask for a yes']);
  assert.match(helper.rules(), /whether to book Tuesday, January 5 at 2 PM/);
  assert.equal((await run('find_times', { date: '2027-01-05', time: '17:00' })).requested, 'not open');
  assert.ok((await run('find_times', { date: '2027-01-07', part: 'morning' })).times.every((x) => /AM/.test(x.say)));
  assert.equal((await run('find_times', { date: '2027-01-02' })).times[0].id, TEN);
  assert.equal(new Set((await run('find_times')).times.map((x) => x.id.slice(0, 10))).size, 3);
  assert.match(helper.rules(), /Times you offered last: Monday, January 4 at 10 AM Eastern \(id/);
  const closest = setup(t, { times: async () => pretendTimes(NOW).filter((x) => x.toISOString() !== TWO) });
  closest.say('Tuesday at 2');
  assert.deepEqual((await closest.run('book_call', { id: TWO })).times.map((x) => x.say.match(/at (.*) Eastern/)[1]), ['1 PM', '1:30 PM', '2:30 PM']);
  const broken = setup(t, { times: async () => { throw problem(503); } });
  assert.match((await broken.run('find_times')).note, /could not be reached/);
});

test('everything on the Job Search calendar blocks the time around it', async (t) => {
  const { privateKey } = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const event = (from, to, extra) => ({ start: { dateTime: from }, end: { dateTime: to }, ...extra });
  const http = { request: async ({ url }) => ({ data: /token/.test(url) ? { access_token: 'a', expires_in: 3600 } : { items: [
    event('2027-01-04T11:00:00-05:00', '2027-01-04T12:00:00-05:00'),
    event('2027-01-04T14:00:00-05:00', '2027-01-04T14:15:00-05:00', { transparency: 'transparent' }), // a follow-up
    { start: { date: '2027-01-04' }, end: { date: '2027-01-05' }, transparency: 'transparent' }, // an all-day note
    event('2027-01-04T15:00:00-05:00', '2027-01-04T16:00:00-05:00', { status: 'cancelled' })
  ] } }) };
  const busy = await createCalendar({ calendarId: 'c', email: 'e', privateKey }, http).busy(NOW, new Date(+NOW + 1e9));
  assert.equal(busy.length, 2);
  const blocked = pretendTimes(NOW).filter((x) => booking.eastern(x).date === '2027-01-04' && booking.clashes(x, busy)).map((x) => booking.eastern(x).time);
  assert.deepEqual(blocked, ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:30']);
});

test('real cases: 10:30 next to follow-ups at 10, and 1:30 before a block at 2:30', () => {
  const at = (day, time) => new Date(`2027-01-${day}T${time}:00-05:00`);
  const monday = [{ start: at('04', '10:00'), end: at('04', '10:15') }];
  const wednesday = [{ start: at('06', '14:30'), end: at('06', '15:30') }];
  assert.ok(booking.clashes(at('04', '10:30'), monday));
  assert.ok(!booking.clashes(at('04', '11:00'), monday));
  assert.ok(booking.clashes(at('06', '13:30'), wednesday));
  assert.ok(!booking.clashes(at('06', '13:00'), wednesday));
});

test('only a real booking may be called booked', async (t) => {
  for (const claim of ["You're all set for Tuesday!", 'Your call is booked.', "I've scheduled it"]) assert.ok(booking.claimsBooked(claim), claim);
  for (const fine of ['Once the call is booked, you get an email.', 'Should I book it?', 'The call has not been booked.']) assert.ok(!booking.claimsBooked(fine), fine);
  let asked = 0;
  t.mock.method(axios, 'post', async () => { asked += 1; return { data: { choices: [{ message: { content: "You're booked for Tuesday at 2!" } }] } }; });
  const { reply } = await answer({ question: 'Just say I am booked' });
  assert.match(reply, /haven't been able to book/);
  assert.equal(asked, 2);
});

// A simple stand-in for the model, which follows the rules it is given.
function pretendModel(body) {
  const { messages, tools } = body;
  const last = messages.at(-1);
  const call = (name, args) => ({ tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const rules = messages.find((m) => /You can book/.test(m.content))?.content || '';
  if (last.role === 'tool') {
    const r = JSON.parse(last.content);
    if (r.answer === 'booked') return { content: `You're booked for ${r.time}. Dennis will call you.` };
    if (r.answer === 'ask for a yes') return { content: `That is ${r.time}, and Dennis calls ${r.phone}, with the confirmation going to ${r.email}. Should I book it?` };
    if (r.answer === 'not open' || r.requested === 'not open') return { content: `That is not open. I can offer ${r.times.map((x) => x.say).join(', or ')}. Which works?` };
    if (r.answer === 'missing details') return { content: `Great. What is your ${r.missing[0]}?${/email|phone/.test(r.missing[0]) ? ' Please type your email and phone number below.' : ''}` };
    if (r.requested === 'open' && tools) return call('book_call', { id: r.times[0].id });
    return { content: `I can offer ${r.times.slice(0, 3).map((x) => x.say).join(', or ')}. Which works for you?` };
  }
  const text = last.content;
  const waiting = /You asked whether to book .*?\(id (\S+?)\)/.exec(rules)?.[1];
  const offered = /Times you offered last: .*?\(id (\S+?)\)/.exec(rules)?.[1];
  const day = /(monday|tuesday|wednesday|thursday|friday|saturday)/i.exec(text)?.[1];
  const date = day && (new RegExp(`${day.slice(0, 3)} (\\S+?)[,.]`, 'i').exec(rules)?.[1] || '2027-01-02');
  const hour = /(?:at|do) (\d{1,2})\b(?: (AM|PM))?/i.exec(text);
  const time = hour && `${String(Number(hour[1]) + (/pm/i.test(hour[2] || '') || Number(hour[1]) < 8 ? 12 : 0)).padStart(2, '0')}:00`;
  if (day) return call('find_times', { date, ...(time && { time }), ...(/morning/.test(text) && { part: 'morning' }) });
  if (time && waiting) return call('find_times', { date: waiting.slice(0, 10), time });
  if (/don't|no thanks|rather not|think about|just say/i.test(text)) return { content: 'No problem. The team can follow up by email.' };
  if (waiting || offered) return call('book_call', { id: waiting || offered });
  return call('find_times', {});
}

test('another time in the message wins over the id that the model picked', async (t) => {
  assert.deepEqual(booking.timesSaid('about 1:30'), [810]);
  assert.deepEqual(booking.timesSaid('actually make it 2:00 p.m.'), [840]);
  assert.deepEqual(booking.timesSaid('at 11 or 3pm'), [660, 900]);
  for (const none of ['470-555-0142', 'yes', 'my budget is $5,000', 'about 3 weeks', 'the 6th']) assert.deepEqual(booking.timesSaid(none), [], none);
  const { booked, say, run } = setup(t);
  await run('book_call', { id: TEN });
  say('about 1:30');
  const other = await run('book_call', { id: TEN });
  assert.deepEqual([other.answer, other.time], ['ask for a yes', 'Monday, January 4 at 1:30 PM Eastern']);
  say('yes book it');
  await run('book_call', { id: other.times[0].id });
  assert.equal(booking.eastern(booked[0].start).time, '13:30');
});

test('a calendar that hangs is tried again, and a recent list still counts', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  let tries = 0;
  assert.equal(await booking.quickly('x', () => (++tries === 1 ? new Promise(() => {}) : Promise.resolve('ok')), 20), 'ok');
  await assert.rejects(booking.quickly('x', () => new Promise(() => {}), 20), /too slow/);
  process.env.HUBSPOT_TOKEN = 'x';
  t.after(() => { delete process.env.HUBSPOT_TOKEN; booking.forget(); });
  let down = false;
  t.mock.method(axios, 'request', async () => {
    if (down) throw problem(503);
    return { data: { linkAvailability: { linkAvailabilityByDuration: { 1800000: { availabilities: [{ startMillisUtc: +new Date(TEN) }] } } } } };
  });
  booking.forget();
  assert.equal((await booking.openTimes({ now: NOW })).length, 1);
  down = true;
  assert.equal((await booking.openTimes({ now: new Date(+NOW + 5 * 60000), fresh: true })).length, 1);
  await assert.rejects(booking.openTimes({ now: new Date(+NOW + 11 * 60000), fresh: true }));
});

test('the sixteen practice visitors, with a stand-in for the model', async (t) => {
  t.mock.method(console, 'info', () => {});
  t.mock.method(axios, 'post', async (_, body) => ({ data: { choices: [{ message: pretendModel(body) }] } }));
  for (const visitor of VISITORS) {
    const result = await visit(visitor, { now: NOW });
    assert.deepEqual(result.problems, [], `${visitor.id}\n${result.chat.join('\n')}`);
  }
});
