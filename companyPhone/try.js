// Type a call to the company line in the terminal: npm run line:try
// Add "-- --hidden" for a caller with a hidden number. It reads the real knowledge and open times,
// but saves nothing, sends nothing, and only pretends to book.
require('dotenv').config({ quiet: true });
const readline = require('node:readline');
const mongoose = require('mongoose');
const booking = require('../services/booking');
const { createBrain } = require('./brain');
const { newConversation } = require('./relay');
const { aloud } = require('./speech');

// What she looked up or saved, so you can see why she says something.
const show = (name, args, { answer, requested, times, problems, note, error, saved, booking: next }) => console.log(`   [${name} ${JSON.stringify(args)} -> ${[answer, requested, times && `${times.length} times: ${times.slice(0, 3).map((t) => t.say).join(' | ')}`, saved && `saved ${saved.join(', ')}`, problems?.join(' '), error, next && `then book_call: ${next.answer}`, note].filter(Boolean).join('; ')}]`);

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  if (!booking.enabled()) console.log('Booking is OFF here: .env needs BOOKING_ENABLED=true and HUBSPOT_TOKEN');
  else {
    try { const times = await booking.openTimes(); console.log(`Booking is on. Open times found: ${times.length}${times.length ? `, first ${booking.label(times[0])}` : ''}`); } catch (err) { console.log(`Booking is on, but the open times could not be read: ${err.response?.status || err.code || err.message}`); }
  }
  const conv = newConversation('try', process.argv.includes('--hidden') ? 'anonymous' : '+14045550123');
  conv.save = async () => conv;
  const brain = createBrain({ conv, callerId: conv.contact?.phone, canBook: booking.enabled(), tags: ['test', 'phone'], onTool: show, bookingOptions: {
    notify: async () => {}, book: async () => ({ calendarEventId: 'pretend' }),
    db: { save: async () => {}, claim: async () => true, tooMany: async () => false, upcoming: async () => [] }
  } });
  console.log('Type what the caller says. Type "hang up" to stop. Bookings here are only pretend: nothing goes on your calendar.\n');
  console.log(`Arwin: ${aloud(await brain.greet())}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'You:   ' });
  rl.prompt();
  for await (const line of rl) {
    const text = line.trim();
    if (text.toLowerCase() === 'hang up') break;
    if (text) {
      try {
        const started = Date.now();
        const out = await brain.turn(text);
        await brain.said(out.reply);
        console.log(`Arwin: ${aloud(out.reply)}  (${Date.now() - started} ms)`);
        if (out.ending) { console.log(`[she hangs up: ${out.ending}]`); break; }
      } catch (err) { console.error('Turn failed:', err.response?.data?.error?.message || err.message); }
    }
    rl.prompt();
  }
  rl.close();
  console.log(`\nSaved on a real call: ${JSON.stringify(conv.toObject().contact || {})}`);
  await mongoose.disconnect();
})().catch((err) => { console.error('Could not start:', err.message); process.exit(1); });
