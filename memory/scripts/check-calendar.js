// Live test for the calendar:  npm run memory:check:calendar
// Sets, moves and closes one test follow-up on the real calendar, then removes it.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Opportunity, FollowUp } = require('../models');
const { saveFollowUp } = require('../services');
const { getCalendar, getCalendarConfig, eventIdFor } = require('../services/calendar');

const ID = 'zz-calendar-check';
let passed = 0;
let failed = 0;

function expect(condition, message) { if (!condition) throw new Error(message); }
async function check(name, run) {
  console.log('');
  log.step(name);
  try { await run(); passed += 1; log.ok(`PASS  ${name}`); return true; }
  catch (err) { failed += 1; log.fail(`FAIL  ${name}`, { reason: err.message }); return false; }
}

async function cleanUp() {
  for (const followUp of await FollowUp.find({ createdBy: ID })) await getCalendar().remove(followUp);
  await FollowUp.deleteMany({ createdBy: ID });
  await Opportunity.deleteMany({ _id: ID });
}

(async () => {
  const config = getCalendarConfig();
  if (!config) throw new Error('JOB_CALENDAR_KEY and JOB_CALENDAR_ID are not set in .env (see memory/README.md)');
  // Not masked: this is the address the calendar has to be shared with.
  console.log(`Service account: ${config.email}`);
  const calendar = getCalendar();
  if (!await check('the service account can open the calendar', async () => {
    try { await calendar.canRead(); } catch (err) {
      if (err.status === 404) throw new Error('Not found. Share the calendar with the service account above, and check JOB_CALENDAR_ID.');
      throw err;
    }
  })) return;
  await connect();
  await cleanUp();
  try {
    await Opportunity.create({ _id: ID, company: 'Test, please ignore', status: 'applied' });
    const about = { opportunityId: ID, createdBy: ID };
    let followUp;
    await check('a follow-up appears on the calendar', async () => {
      const saved = await saveFollowUp({ ...about, what: 'Calendar test', inWorkingDays: 3 });
      expect(saved.calendar === 'ok', 'The calendar was not updated (see the warning above)');
      followUp = saved.followUp;
      const event = await calendar.get(followUp);
      expect(new Date(event.start.dateTime).getTime() === followUp.dueAt.getTime(), 'The time is wrong');
      log.detail('event', { title: event.summary, start: event.start.dateTime });
    });
    if (followUp) {
      await check('moving it moves the same event', async () => {
        const moved = await saveFollowUp({ ...about, inWorkingDays: 5 });
        expect(eventIdFor(moved.followUp) === eventIdFor(followUp), 'A second event was made');
        const event = await calendar.get(moved.followUp);
        expect(new Date(event.start.dateTime).getTime() === moved.followUp.dueAt.getTime(), 'The event did not move');
      });
      await check('closing it removes the event', async () => {
        const { followUp: closed } = await saveFollowUp({ ...about, action: 'done' });
        const event = await calendar.get(closed).catch((err) => { if ([404, 410].includes(err.status)) return null; throw err; });
        expect(!event || event.status === 'cancelled', 'The event is still there');
      });
    }
  } finally { await cleanUp(); }
})()
  .catch((err) => { failed += 1; log.fail('check stopped', { reason: err.message }); })
  .finally(async () => {
    console.log('');
    await disconnect().catch(() => {});
    (failed ? log.fail : log.ok)(`${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
