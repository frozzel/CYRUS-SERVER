// Live test for step 1c:  npm run memory:check:services
// Plays out a made-up recruiter conversation in job_memory, then removes it.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
delete process.env.JOB_CALENDAR_KEY; // the calendar has its own check
delete process.env.JOB_CALENDAR_ID;
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Contact, Opportunity, Event, FollowUp, InboxRun } = require('../models');
const { findContact, logEvent, saveFollowUp, startInboxRun, finishInboxRun } = require('../services');

const TAG = 'zz-services-check';
const OPP = `${TAG}-acme`;
const NAME = 'Zz Test Recruiter';
const EMAIL = 'zz.recruiter@zz-test-company.example';
const runIds = [];
let passed = 0;
let failed = 0;

function expect(condition, message) { if (!condition) throw new Error(message); }
async function refuses(run, pattern) {
  try { await run(); } catch (err) { expect(pattern.test(err.message), `Wrong reason: ${err.message}`); return; }
  throw new Error('It was allowed');
}
async function check(name, run) {
  console.log('');
  log.step(name);
  try { await run(); passed += 1; log.ok(`PASS  ${name}`); }
  catch (err) { failed += 1; log.fail(`FAIL  ${name}`, { reason: err.message }); }
}

async function cleanUp() {
  await Event.deleteMany({ loggedBy: TAG });
  await FollowUp.deleteMany({ createdBy: TAG });
  await Opportunity.deleteMany({ _id: OPP });
  await Contact.deleteMany({ company: 'Zz Test Company' });
  await InboxRun.deleteMany({ _id: { $in: runIds } });
}

const minutesAgo = (n) => new Date(Date.now() - n * 60 * 1000);
const message = (extra) => ({
  source: 'gmail', kind: 'message', channel: 'email', opportunityId: OPP, loggedBy: TAG,
  contact: { name: NAME, email: EMAIL, company: 'Zz Test Company' }, ...extra
});

async function story() {
  await Opportunity.create({ _id: OPP, company: 'Zz Test Company', role: 'Test Engineer', status: 'applied' });
  const first = message({ sourceId: `${TAG}-1`, at: minutesAgo(30), direction: 'in', triage: 'act_on',
    summary: 'Asked for a call this week', draft: { where: 'gmail', status: 'saved' } });
  let contactId;

  await check('a new message is saved and its sender is added', async () => {
    const { saved, event } = await logEvent(first);
    contactId = event.contactId;
    expect(saved && contactId, 'Not saved, or no contact');
  });
  await check('the same message again adds nothing', async () => {
    const { saved } = await logEvent(first);
    expect(!saved, 'It was saved twice');
    expect(await Event.countDocuments({ loggedBy: TAG }) === 1, 'There is more than one copy');
  });
  await check('the sender is recognized by email, with the opportunity', async () => {
    const { matchedBy, contacts } = await findContact({ email: EMAIL.toUpperCase() });
    expect(matchedBy === 'email' && contacts[0]._id === contactId, 'Not recognized');
    expect(contacts[0].opportunities[0]?._id === OPP, 'The opportunity is not linked');
  });
  await check('the same person on LinkedIn is not added twice', async () => {
    const linkedin = message({ source: 'linkedin', channel: 'linkedin', at: minutesAgo(20), direction: 'in', triage: 'fyi',
      summary: 'Connected on LinkedIn', messageText: 'Hi, thanks for connecting!',
      contact: { name: NAME.toUpperCase(), company: 'Zz Test Company' } });
    const { event } = await logEvent(linkedin);
    expect(event.contactId === contactId, 'A second contact was added');
    expect(!(await logEvent(linkedin)).saved, 'The LinkedIn message was saved twice');
  });
  await check('a follow-up is set for a working day, and setting it again only moves it', async () => {
    const set = await saveFollowUp({ opportunityId: OPP, contactId, what: 'Check for a reply', inWorkingDays: 3, createdBy: TAG });
    const moved = await saveFollowUp({ opportunityId: OPP, contactId, inWorkingDays: 5, createdBy: TAG });
    expect(set.result === 'set' && moved.result === 'moved', `Got ${set.result}, ${moved.result}`);
    expect(await FollowUp.countDocuments({ createdBy: TAG, status: 'open' }) === 1, 'More than one is open');
  });
  await check("an automatic confirmation doesn't end the follow-up", async () => {
    const { closedFollowUps } = await logEvent(message({ sourceId: `${TAG}-2`, at: new Date(), direction: 'in', triage: 'fyi', summary: 'Automatic confirmation' }));
    expect(closedFollowUps.length === 0, 'It was closed');
  });
  await check('a real reply ends the follow-up', async () => {
    const { closedFollowUps } = await logEvent(message({ sourceId: `${TAG}-3`, at: new Date(), direction: 'in', triage: 'act_on', summary: 'Offered two times' }));
    expect(closedFollowUps.length === 1, 'It is still open');
  });
  await check('two tries with no answer marks the opportunity stalled', async () => {
    const about = { opportunityId: OPP, contactId, inWorkingDays: 3, createdBy: TAG };
    await saveFollowUp({ ...about, what: 'Check again' });
    await saveFollowUp({ ...about, action: 'again' });
    const last = await saveFollowUp({ ...about, action: 'again' });
    expect(last.result === 'stalled', `Got ${last.result}`);
    expect((await Opportunity.findById(OPP).lean()).status === 'stalled', 'The status did not change');
  });
  await check('bad input is refused and leaves nothing behind', async () => {
    const contacts = await Contact.countDocuments();
    await refuses(() => logEvent(message({ sourceId: `${TAG}-4`, at: new Date(), summary: 'x', opportunityId: 'not-real' })), /No opportunity/);
    await refuses(() => logEvent(message({ sourceId: `${TAG}-5`, at: new Date(), summary: 'SSN 123-45-6789', contact: { name: 'Zz Nobody' } })), /Social Security/);
    expect(await Contact.countDocuments() === contacts, 'A contact was left behind');
  });
  await check('the next inbox run starts where each source left off', async () => {
    const one = await startInboxRun();
    if (one.alreadyRunning) throw new Error('A real inbox run is going. Try again when it finishes.');
    runIds.push(one.runId);
    expect((await startInboxRun()).alreadyRunning, 'Two runs could start at once');
    const done = await finishInboxRun({ runId: one.runId, results: {
      gmail: { reached: true, read: 5, saved: 1, ignored: 4 },
      icloud: { reached: false, problem: 'Mac asleep' },
      linkedin: { reached: true, read: 2, saved: 0, ignored: 2 }
    } });
    expect(done.skipped.join() === 'icloud', 'The skipped source was not reported');
    const two = await startInboxRun();
    runIds.push(two.runId);
    expect(two.since.gmail.getTime() === new Date(one.startedAt).getTime(), 'Gmail did not pick up where it left off');
    expect(two.since.icloud.getTime() <= one.since.icloud.getTime(), 'iCloud did not go back for what it missed');
    await finishInboxRun({ runId: two.runId, results: {} });
  });
}

(async () => {
  await connect();
  await cleanUp();
  try { await story(); } finally {
    await check('test records are removed', async () => {
      await cleanUp();
      expect(await Event.countDocuments({ loggedBy: TAG }) === 0, 'Some are left');
    });
  }
})()
  .catch((err) => { failed += 1; log.fail('check stopped', { reason: err.message }); })
  .finally(async () => {
    console.log('');
    await disconnect().catch(() => {});
    (failed ? log.fail : log.ok)(`${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
