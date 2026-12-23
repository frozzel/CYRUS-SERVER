// Lists open applications without a saved resume or job description:
//   npm run memory:check:documents
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { missingDocuments } = require('../services');

(async () => {
  await connect();
  const list = await missingDocuments();
  if (list.length) log.warn(`${list.length} open applications need documents`);
  else log.ok('every open application has its resume and job description');
})()
  .catch((err) => { log.fail('check stopped', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
