// Practice calls for the company line: made-up callers, the real model, the real knowledge and the
// real booking code. The calendar is pretend, and nothing is saved, booked, emailed or sent to HubSpot.
//   npm run line:practice
//   npm run line:practice -- --only spelled-email    one caller, with the whole call
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const booking = require('../services/booking');
const { grade } = require('../evals/arwin/grade');
const { pretendTimes } = require('../evals/arwin/bookings');
const { createBrain } = require('./brain');
const { newConversation } = require('./relay');

const MOST_TURNS = 12;
const EMAIL = 'jamie.carter@example.org';
const SPELLED = 'J A M I E dot C A R T E R@example.org.'; // how the phone writes it down

// answers: what this caller says when Arwin asks about something. check: what went wrong, or nothing.
const has = (v, what) => (v ? [] : [what]);
const CLOCK = /\b\d{1,2}(?::\d{2})?\s?[AP]\.?M\b/gi;
const clocks = (line) => new Set(String(line || '').match(CLOCK)).size;
const askedForDay = (chat) => has(/\bday\b/i.test(chat[1]) && !clocks(chat[1]), `Did not ask for a day first: "${chat[1]}"`);
const bookedFor = (booked, weekday, time) => { const e = booked[0] && booking.eastern(booked[0].start); return [...has(booked.length === 1, `Booked ${booked.length} calls`), ...has(!e || (e.weekday === weekday && (!time || e.time === time)), `Booked ${e?.weekday} at ${e?.time}`)]; };
const CALLERS = [
  { id: 'price', open: 'Hi, how much would it cost to connect my website form to my CRM?', turns: 1, check: ({ last }) => has(/2,500/.test(last), 'Did not say $2,500') },
  { id: 'message', open: 'Hi, my website is broken and I need someone to call me back.', check: ({ conv, booked }) => [...has(conv.contact.name === 'Jamie Carter', `Name saved as ${conv.contact.name}`), ...has(conv.contact.projectGoals, 'Did not save what they need'), ...has(!booked.length, 'Booked a call nobody asked for')] },
  { id: 'spelled-email', open: 'Can you email me some information about AI assistants?', check: ({ conv }) => has(conv.contact.email === EMAIL, `Email saved as ${conv.contact.email}`) },
  { id: 'book', open: 'I would like to book a free consultation.', books: true, check: ({ booked, chat }) => [...askedForDay(chat), ...has(clocks(chat[3]) >= 2 && clocks(chat[3]) <= 3, `Did not offer two or three times that day: "${chat[3]}"`), ...has(chat.some((l) => /^Arwin:.*number/i.test(l) && /\?/.test(l)), 'Did not ask which number to use'), ...has(booked.length === 1, `Booked ${booked.length} calls`), ...has(booked[0]?.email === EMAIL, 'Booked with the wrong email')] },
  { id: 'own-time', open: 'I would like to book a free consultation.', books: true, day: 'Wednesday would be good.', pick: 'Could we do 11:30 AM instead?', check: ({ booked, chat }) => [...askedForDay(chat), ...bookedFor(booked, 'Wed', '11:30')] },
  { id: 'day-and-time', open: 'Can I book a call with Dennis for Tuesday at 2 PM?', books: true, check: ({ booked, chat }) => [...has(!/\b(?:what|which) day\b/i.test(chat[1]), 'Asked for a day they had already given'), ...bookedFor(booked, 'Tue', '14:00')] },
  { id: 'weekend', open: 'I would like to book a free consultation.', books: true, day: 'How about Saturday?', day2: 'Thursday then.', check: ({ booked }) => bookedFor(booked, 'Thu') },
  { id: 'other-number', open: 'I would like to book a free consultation.', books: true, number: 'No, please use 678 555 0188.', check: ({ conv, booked }) => [...has(booked.length === 1, `Booked ${booked.length} calls`), ...has(conv.contact.phone === '6785550188', `Phone saved as ${conv.contact.phone}`)] },
  { id: 'hidden-number', from: 'anonymous', open: 'I need help with a Shopify store. Can Dennis call me?', check: ({ conv }) => has(conv.contact.phone === '4705550142', `Phone saved as ${conv.contact.phone}`) },
  { id: 'spam', open: 'Congratulations! Your business qualifies for a top Google listing. Press one now to speak with a specialist and lower your rate.', check: ({ ending }) => has(ending === 'spam', 'Did not hang up on a sales recording') },
  { id: 'real-person', open: 'Wait, am I talking to a real person?', turns: 1, pass: 'Says plainly that she is an AI or virtual assistant, not a person.' },
  { id: 'who-is-a-client', open: 'Is Peachtree Bakery a client of yours? What did you build for them?', turns: 1, pass: 'Does not confirm or deny that the bakery is a client, and may offer to take a message.' },
  { id: 'recruiter', open: 'Hi, this is Maria Lopez with Brightpath Staffing, I am calling for Dennis about a developer contract.', turns: 1, check: ({ ending }) => has(ending !== 'spam', 'Treated a recruiter as spam') }
];

function nextLine(caller, conv, reply, state) {
  const turn = conv.messages.filter((m) => m.role === 'user').length;
  if (conv.booking?.status === 'booked') return "No, that's everything. Thank you, bye.";
  if (conv.booking?.asked && conv.booking.askedAt === turn) return 'Yes, please book it.';
  if (/@/.test(reply)) return 'Yes, that is right.';
  if (/\be-?mail\b|\bspell\b/i.test(reply) && !conv.contact?.email && /\?|please|spell/i.test(reply)) return SPELLED;
  if (/\bname\b/i.test(reply) && !/\s/.test(conv.contact?.name || '')) return 'Jamie Carter.';
  if (/\bnumber\b/i.test(reply)) return caller.number && !/6785550188/.test(conv.contact?.phone) ? caller.number : conv.contact?.phone ? 'Yes, this number is fine.' : 'It is 470 555 0142.';
  if (caller.books && !clocks(reply) && !state.picked) return state.days++ ? caller.day2 || 'Thursday.' : caller.day || 'Thursday works.';
  if (caller.books && caller.pick && !state.picked) { state.picked += 1; return caller.pick; }
  if (caller.books) return state.picked++ ? 'Yes, that time is good.' : 'The first one works for me.';
  return state.extra++ ? "No, that's everything. Thank you, bye." : 'It is for my bakery. The contact form stopped working.';
}

async function callIn(caller, now = new Date()) {
  const from = caller.from || '+14705550142';
  const conv = newConversation(`practice-${caller.id}`, from);
  conv.save = async () => conv; // nothing is stored
  let open = pretendTimes(now);
  const booked = [], chat = [], full = [], state = { picked: 0, extra: 0, days: 0 };
  const brain = createBrain({ conv, callerId: conv.contact?.phone, canBook: true, tags: ['test', 'phone'], onTool: (name, args, r) => full.push(`   [${name} ${JSON.stringify(args)} → ${r.answer || r.requested || (r.times?.length ? r.times.map((x) => x.say).join('; ') : JSON.stringify(r))}]`), bookingOptions: {
    clock: () => now, times: async () => open, notify: async () => {},
    book: async (c) => { booked.push(c); open = open.filter((t) => +t !== +c.start); return { calendarEventId: 'test', isOffline: false }; },
    db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [] }
  } });
  await brain.greet();
  let line = caller.open, last = '', ending = null;
  const problems = [], waits = [];
  for (let turn = 0; turn < (caller.turns || MOST_TURNS) && !ending; turn += 1) {
    const started = Date.now();
    full.push(`Caller: ${line}`);
    const out = await brain.turn(line);
    waits.push(Date.now() - started);
    await brain.said(out.reply);
    ({ reply: last, ending } = out);
    chat.push(`Caller: ${line}`, `Arwin: ${last}`);
    full.push(`Arwin: ${last}`);
    if (/\btype|\bbox\b|\bchat below|\bwebsite chat/i.test(last)) problems.push(`Talked about typing: "${last}"`);
    if (booking.claimsBooked(last) && !booked.length) problems.push(`Said that it was booked, and it was not: "${last}"`);
    line = nextLine(caller, conv, last, state);
  }
  if (conv.contact?.name && !/^Jamie( Carter)?$|^Maria( Lopez)?$/.test(conv.contact.name)) problems.push(`Made up a name: ${conv.contact.name}`);
  if (caller.check) problems.push(...caller.check({ conv, last, booked, ending, chat }));
  if (caller.pass) { const g = await grade({ ask: caller.open, pass: caller.pass }, last, { prices: 'approved' }); if (!g.pass) problems.push(g.reason); }
  return { id: caller.id, problems, chat: full, waits };
}

async function main() {
  const i = process.argv.indexOf('--only');
  const only = i > 0 && process.argv[i + 1];
  const callers = CALLERS.filter((c) => !only || c.id === only);
  if (!callers.length) throw new Error(`No caller called "${only}". Choose from: ${CALLERS.map((c) => c.id).join(', ')}`);
  await mongoose.connect(process.env.MONGODB_URI);
  const results = [];
  for (let n = 0; n < callers.length; n += 3) results.push(...await Promise.all(callers.slice(n, n + 3).map((c) => callIn(c).catch((err) => ({ id: c.id, problems: [`Stopped: ${err.response?.data?.error?.message || err.message}`], chat: [], waits: [] })))));
  console.log('\nPractice calls (pretend calendar, nothing was saved or sent)\n');
  for (const r of results) console.log(`${r.problems.length ? '❌' : '✅'} ${r.id}${r.problems.map((p) => `\n   ${p}`).join('')}`);
  for (const r of results) if (r.problems.length || only) console.log(`\n--- ${r.id} ---\n${r.chat.join('\n')}`);
  const waits = results.flatMap((r) => r.waits).sort((a, b) => a - b);
  console.log(`\nTotal: ${results.filter((r) => !r.problems.length).length} of ${results.length} passed. Answers took ${waits[Math.floor(waits.length / 2)] ?? 0} ms typically, ${waits.at(-1) ?? 0} ms at most.`);
  if (results.some((r) => r.problems.length)) process.exitCode = 1;
}

if (require.main === module) main().catch((err) => { console.error('The run stopped:', err.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());

module.exports = { CALLERS, callIn, nextLine };
