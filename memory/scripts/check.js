// Live test for step 1b:  npm run memory:check
// Connects to job_memory, builds the indexes, proves the login can't read
// Arwin's data, then saves and removes a few clearly marked test records.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connection, connect, disconnect } = require('../db');
const { Event, FollowUp, Opportunity, ensureIndexes } = require('../models');

const TEST_ID = 'zz-memory-check';
let passed = 0;
let failed = 0;

async function check(name, run) {
  try {
    await run();
    passed += 1;
    log.ok(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    log.fail(`FAIL  ${name}`, { reason: err.message });
  }
}

async function mustRefuse(run, isExpected, whatWentWrong) {
  try {
    await run();
  } catch (err) {
    if (isExpected(err)) return;
    throw err;
  }
  throw new Error(whatWentWrong);
}

const testEvent = () => ({
  source: 'manual', sourceId: TEST_ID, at: new Date(), kind: 'note',
  summary: 'Test record from memory:check', loggedBy: TEST_ID
});

async function removeTestRecords() {
  await Event.deleteMany({ loggedBy: TEST_ID });
  await FollowUp.deleteMany({ createdBy: TEST_ID });
  await Opportunity.deleteMany({ _id: TEST_ID });
}

async function main() {
  await connect();
  await check('indexes are built', ensureIndexes);

  await check("login cannot read Arwin's database", () => mustRefuse(
    () => connection.getClient().db('arwin').collection('conversations').findOne({}, { projection: { _id: 1 } }),
    (err) => err.code === 13 || err.code === 8000 || /not authorized|not allowed/i.test(err.message),
    'The login CAN read the arwin database. In Atlas, limit it to readWrite on job_memory.'
  ));

  await removeTestRecords(); // in case an earlier check was interrupted
  try {
    await check('an opportunity can be saved and read back', async () => {
      await Opportunity.create({ _id: TEST_ID, company: 'Test Company', role: 'Test Role', status: 'found' });
      const found = await Opportunity.findById(TEST_ID).lean();
      if (found?.company !== 'Test Company') throw new Error('It did not come back as saved');
      log.detail('read back', { id: found._id, company: found.company, status: found.status });
    });
    await check('the same message is stored only once', async () => {
      await Event.create(testEvent());
      await mustRefuse(() => Event.create(testEvent()), (err) => err.code === 11000, 'A duplicate was saved');
    });
    await check('only one open follow-up per opportunity', async () => {
      const followUp = { opportunityId: TEST_ID, what: 'Test', dueAt: new Date(), createdBy: TEST_ID };
      await FollowUp.create(followUp);
      await mustRefuse(() => FollowUp.create(followUp), (err) => err.code === 11000, 'A second open follow-up was saved');
    });
    await check('bad data is refused', () => mustRefuse(
      () => Opportunity.create({ _id: `${TEST_ID}-bad`, company: 'Test', status: 'maybe' }),
      (err) => err.name === 'ValidationError', 'A made-up status was saved'
    ));
  } finally {
    await check('test records are removed', async () => {
      await removeTestRecords();
      if (await Event.countDocuments({ loggedBy: TEST_ID })) throw new Error('Some test records are left');
    });
  }
}

main()
  .catch((err) => { failed += 1; log.fail('check stopped', { reason: err.message }); })
  .finally(async () => {
    await disconnect().catch(() => {});
    (failed ? log.fail : log.ok)(`${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
