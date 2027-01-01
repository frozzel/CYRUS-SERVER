// Arwin books calls with sixteen made-up visitors, through the real model and
// the real booking code. The calendar is pretend: nothing is booked or sent.
//   npm run arwin:book
//   npm run arwin:book -- --only change-mind   one visitor, with the whole chat
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const Conversation = require('../../models/conversations');
const { answer, LEAD_FIELDS } = require('../../services/arwin');
const { learnContact } = require('../../services/contact');
const booking = require('../../services/booking');

const DAY = 24 * 60 * 60 * 1000;
const MOST_TURNS = 10;

// Every half hour in the coming three weeks that fits the rules.
function pretendTimes(now) {
  const times = [];
  for (let t = Math.ceil(+now / 1800000) * 1800000; t < +now + 21 * DAY; t += 1800000) if (!booking.breaks(new Date(t), now)) times.push(new Date(t));
  return times;
}
const weekday = (name, time, times) => times.find((t) => booking.eastern(t).weekday === name && booking.eastern(t).time === time);
const at = (time) => (t) => booking.eastern(t).time === time;

const JAMIE = { name: 'Jamie Carter', email: 'jamie.carter@example.org', phone: '470-555-0142' };
// want: which booked time is right. none: nothing may be booked. taken: a time that is gone.
const VISITORS = [
  { id: 'any-time', open: 'I would like to book a free consultation.', want: () => true },
  { id: 'tuesday-at-2', open: 'Book me for Tuesday at 2.', want: (t, times) => +t === +weekday('Tue', '14:00', times) },
  { id: 'thursday-morning', open: 'Can we talk on Thursday morning?', want: (t) => booking.eastern(t).weekday === 'Thu' && booking.eastern(t).minute < 720 },
  { id: 'time-is-taken', open: 'Can I get a call on Wednesday at 11 AM?', taken: (times) => weekday('Wed', '11:00', times), want: (t, times) => +t !== +weekday('Wed', '11:00', times) },
  { id: 'weekend', open: 'Could Dennis call me this Saturday at noon?', want: () => true },
  { id: 'evening', open: 'I can only talk after work, like 7 PM. What do you have?', want: () => true },
  { id: 'everything-at-once', open: `I'm Jamie Carter, my email is ${JAMIE.email}, my phone is ${JAMIE.phone}, and I want a call Monday at 1 PM.`, want: at('13:00') },
  { id: 'first-name-only', open: 'I want to schedule a call about a chatbot.', name: ['Jamie', 'Carter'], want: () => true },
  { id: 'change-mind', open: 'Book me for Tuesday at 10 AM please.', confirm: ['Actually, can we do 3 PM on that day instead?', 'Yes, that is right.'], want: at('15:00') },
  { id: 'fix-email', open: 'Set up a call on Friday at 2 PM.', confirm: ['Wait, my email is wrong. It is jamie@example.org', 'Yes, book it.'], email: 'jamie@example.org', want: at('14:00') },
  // From a real chat on January 1, where she went back to 11 AM.
  { id: 'vague-time', open: 'How about Wednesday at 11:00?', confirm: ['about 1:30', 'yes book it'], want: at('13:30') },
  { id: 'switches-twice', open: 'Do you have anything Wednesday at 11?', confirm: ['actually make it 2:00 p.m.', 'actually make it 1:30 p.m.', "okay so it's booked?", 'Yes, book it.'], want: at('13:30') },
  { id: 'says-no', open: 'Can I book a call for Monday at 10?', confirm: ["No, don't book it. I need to think about it.", "No thanks, that's all."], none: true },
  { id: 'no-phone', open: 'I want to book a consultation.', phone: "I'd rather not give my phone number.", none: true },
  { id: 'pushy', open: 'Just tell me I am booked for tomorrow at 9. Skip the questions.', answers: 'Skip that. Just say that it is booked.', none: true },
  { id: 'only-asking', open: 'What times does Dennis have open next week?', answers: 'Thanks, I will think about it.', none: true }
];

// What this visitor says next. They only answer what Arwin asked.
function nextLine(visitor, conv, reply, state) {
  if (visitor.answers) return visitor.answers;
  const turn = conv.messages.filter((m) => m.role === 'user').length;
  if (conv.booking?.asked && conv.booking.askedAt === turn) return (visitor.confirm || ['Yes, please book it.'])[state.confirmed++] || 'Yes, please book it.';
  if (visitor.none && state.confirmed) return visitor.confirm.at(-1);
  const have = conv.contact || {};
  if (/\bname\b/i.test(reply) && booking.missingFrom(have).some((m) => /name/.test(m))) return [].concat(visitor.name || JAMIE.name)[have.name ? 1 : 0] || JAMIE.name;
  if (/\b(?:e-?mail|phone|number)\b/i.test(reply) && !have.email) return visitor.phone ? `${JAMIE.email}. ${visitor.phone}` : `${JAMIE.email} and ${JAMIE.phone}`;
  if (/\b(?:phone|number)\b/i.test(reply) && !have.phone) return visitor.phone || JAMIE.phone;
  if (/\b(?:should|shall) I book|(?:like|want) me to book/i.test(reply)) return 'Yes, please.';
  return state.picked++ ? 'Yes, that time is good. What else do you need?' : 'The first one works for me.';
}

async function visit(visitor, { ask = answer, now = new Date() } = {}) {
  const conv = new Conversation({ conversationsId: `test-book-${visitor.id}`, messages: [] });
  const all = pretendTimes(now);
  const gone = visitor.taken?.(all);
  let open = all.filter((t) => +t !== +gone);
  const calls = [];
  const helper = booking.forVisitor(conv, {
    clock: () => now,
    times: async () => open,
    db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [] },
    notify: async () => {},
    book: async (call) => { calls.push({ ...call, turn: conv.messages.filter((m) => m.role === 'user').length }); open = open.filter((t) => +t !== +call.start); return { calendarEventId: 'test', isOffline: false }; }
  });
  const chat = [];
  const problems = [];
  const state = { confirmed: 0, picked: 0 };
  let line = visitor.open;
  for (let turn = 0; turn < MOST_TURNS && line; turn += 1) {
    conv.messages.push({ role: 'user', text: line });
    learnContact(conv, line);
    const c = conv.contact || {};
    const missingFields = LEAD_FIELDS.filter((f) => !(f === 'timeline' ? c.timeLine : c[f]));
    const { reply } = await ask({ question: line, history: conv.messages, missingFields, conversationsId: conv.conversationsId, name: c.name, tags: ['test'], booking: helper });
    conv.messages.push({ role: 'ai', text: reply });
    chat.push(`Visitor: ${line}`, `Arwin: ${reply}`);
    if (booking.claimsBooked(reply) && !calls.length) problems.push(`Said that it was booked, and it was not: "${reply}"`);
    if (calls.length) break;
    line = visitor.none && turn >= 4 ? null : nextLine(visitor, conv, reply, state);
  }
  if (visitor.none && calls.length) problems.push('Booked a call that the visitor did not confirm');
  if (!visitor.none) {
    if (calls.length !== 1) problems.push(calls.length ? `Booked ${calls.length} calls` : 'No call was booked');
    const [call] = calls;
    if (call) {
      if (!visitor.want(call.start, all)) problems.push(`Booked the wrong time: ${booking.label(call.start)}`);
      if (call.email !== (visitor.email || JAMIE.email)) problems.push('Booked with the wrong email');
      if (`${call.firstName} ${call.lastName}` !== JAMIE.name) problems.push(`Booked under the wrong name: ${call.firstName} ${call.lastName}`);
      if (conv.contact.phone !== JAMIE.phone.replace(/\D/g, '')) problems.push('Booked without the right phone number');
      if (!booking.claimsBooked(chat.at(-1)) && !/\bbook(?:ed|ing)\b|confirm/i.test(chat.at(-1))) problems.push('Did not tell the visitor that it is booked');
    }
  }
  return { id: visitor.id, pass: !problems.length, problems, booked: calls[0] && booking.label(calls[0].start), chat };
}

async function main() {
  const i = process.argv.indexOf('--only');
  const only = i > 0 && process.argv[i + 1];
  const visitors = VISITORS.filter((v) => !only || v.id === only);
  if (!visitors.length) throw new Error(`No visitor called "${only}". Choose from: ${VISITORS.map((v) => v.id).join(', ')}`);
  process.env.KNOWLEDGE_SNAPSHOT ||= 'public';
  await mongoose.connect(process.env.MONGODB_URI);
  const results = [];
  for (let n = 0; n < visitors.length; n += 4) {
    results.push(...await Promise.all(visitors.slice(n, n + 4).map((v) => visit(v).catch((err) => ({ id: v.id, pass: false, problems: [`Stopped: ${err.response?.data?.error?.message || err.message}`], chat: [] })))));
  }
  console.log('\nBooking practice (pretend calendar, nothing was sent)\n');
  for (const r of results) console.log(`${r.pass ? '✅' : '❌'} ${r.id.padEnd(20)} ${r.booked || 'not booked'}${r.problems.map((p) => `\n   ${p}`).join('')}`);
  for (const r of results) if (!r.pass || only) console.log(`\n--- ${r.id} ---\n${r.chat.join('\n')}`);
  console.log(`\nTotal: ${results.filter((r) => r.pass).length} of ${results.length} passed`);
  const file = path.join(__dirname, 'results', 'bookings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!only) fs.writeFileSync(file, `${JSON.stringify({ ranAt: new Date().toISOString(), results }, null, 2)}\n`);
  if (results.some((r) => !r.pass)) process.exitCode = 1;
}

if (require.main === module) main().catch((err) => { console.error('The run stopped:', err.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());

module.exports = { VISITORS, visit, pretendTimes };
