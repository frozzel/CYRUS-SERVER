// Can Arwin book calls through HubSpot with the service key?
//   npm run booking:check                                Reads the open times. Changes nothing.
//   npm run booking:check -- --book you+test@gmail.com   Books one real test call for that address.
// Delete the test call from the calendar afterward.
// --page <slug> picks a scheduling page when there are several.
require('dotenv').config({ quiet: true });
const hubspot = require('../services/hubspot');
const { breaks, clashes, MINUTES } = require('../services/booking');

const HOUR = 60 * 60 * 1000;
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const show = (date) => date.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const step = async (label, run) => {
  try {
    const result = await run();
    console.log(`✅ ${label}${result?.note ? `: ${result.note}` : ''}`);
    return result?.value;
  } catch (err) {
    console.log(`❌ ${label}`);
    const { status, data } = err.response || {};
    if (!status) throw err;
    const missing = [].concat(data?.errors?.flatMap((e) => e.context?.requiredGranularScopes || e.context?.requiredScopes || []) || []);
    throw new Error(`HubSpot answered ${status}: ${data?.message || 'no reason given'}${missing.length ? `\nPermissions it asks for: ${[...new Set(missing)].join(', ')}` : ''}`);
  }
};

async function main() {
  if (!hubspot.enabled()) throw new Error('HUBSPOT_TOKEN is missing in .env');
  const wanted = arg('page');
  const page = await step('Reads the scheduling pages', async () => {
    const pages = await hubspot.listMeetingPages();
    if (!pages.length) throw new Error('There is no scheduling page yet. Create one in HubSpot first');
    const found = wanted ? pages.find((p) => p.slug === wanted) : pages.length === 1 && pages[0];
    if (!found) throw new Error(`Pick one with --page: ${pages.map((p) => p.slug).join(', ')}`);
    return { value: found, note: `${found.name || 'unnamed'} (${found.slug})` };
  });

  const readTimes = async () => {
    const months = [await hubspot.openTimes(page.slug, { minutes: MINUTES }), await hubspot.openTimes(page.slug, { minutes: MINUTES, monthOffset: 1 })];
    const times = [...new Map(months.flatMap((m) => m.times).map((t) => [+t, t])).values()].sort((a, b) => a - b);
    if (!times.length) {
      const other = [...new Set(months.flatMap((m) => m.lengths))].filter((m) => m !== MINUTES);
      throw new Error(other.length ? `The page offers ${other.join(', ')} minutes, not ${MINUTES}` : 'The page has no open times. Check its hours and the connected calendar');
    }
    return times;
  };
  const times = await step('Reads the open times', async () => { const value = await readTimes(); return { value, note: `${value.length} in the next weeks. First: ${value.slice(0, 3).map(show).join(' | ')}` }; });

  const wrong = times.map((t) => [t, breaks(t)]).filter(([, why]) => why);
  if (wrong.length) console.log(`⚠️  ${wrong.length} open times break your rules, for example ${show(wrong[0][0])} (${wrong[0][1]}). Change the hours or notice on the scheduling page.`);
  else console.log('✅ All of them fit Monday to Friday, 10 to 4, with 24 hours of notice');

  const calendar = require('../memory/services/calendar').getCalendar();
  if (!calendar) console.log('⚠️  JOB_CALENDAR_KEY and JOB_CALENDAR_ID are not set here, so Arwin would not see job interviews');
  else {
    await step('Checks the Job Search calendar for interviews', async () => {
      const busy = await calendar.busy(new Date(+times[0] - HOUR), new Date(+times.at(-1) + HOUR));
      const hidden = times.filter((t) => clashes(t, busy)).length;
      return { note: busy.length ? `${busy.length} events that block time, so Arwin leaves out ${hidden} open times` : 'nothing that blocks time in these weeks' };
    });
  }

  const email = arg('book');
  if (!process.argv.includes('--book')) return console.log('\nReading works. Next: npm run booking:check -- --book you+test@gmail.com');
  if (!/^\S+@\S+\.\S+$/.test(email || '')) throw new Error('Add the email address for the test call after --book');

  const start = times.filter((t) => !breaks(t)).at(-1);
  if (!start) throw new Error('None of the open times fit your rules, so nothing was booked');
  const booked = await step(`Books a test call on ${show(start)}`, async () => ({ value: await hubspot.bookMeeting({ slug: page.slug, start, minutes: MINUTES, firstName: 'Arwin', lastName: 'Booking Test', email }) }));
  const live = !booked.isOffline && booked.calendarEventId;
  console.log(live ? '✅ It is on your calendar' : '❌ HubSpot took the booking but made no calendar event. The calendar is not connected to HubSpot');
  console.log(`${booked.contactId ? '✅ Tied to a contact' : '❌ Not tied to a contact'}`);
  await step('Saves the phone number on the contact', async () => { await hubspot.saveContact({ name: 'Arwin Booking Test', email, phone: '4705550142' }); });
  await step('That time is no longer offered', async () => {
    const left = await readTimes();
    if (left.some((t) => +t === +start)) throw new Error('HubSpot still offers the time that was just booked');
    const close = left.find((t) => Math.abs(t - start) < (MINUTES + 15) * 60000);
    return { note: close ? `but ${show(close)} is still open, so the 15-minute gap is not set on the page` : 'and the 15-minute gap is kept' };
  });
  console.log(`\n${live ? 'HubSpot can do the booking.' : 'Fix the calendar connection and try again.'} Check that ${email} got a confirmation, then delete the test call and the test contact.`);
}

if (require.main === module) main().catch((err) => { console.error(`\n${err.message}`); process.exitCode = 1; });
