// Joins two records of the same person: first the one to keep, then the one to remove.
//   npm run memory:merge -- michael-z michael-zone          shows what would happen, changes nothing
//   npm run memory:merge -- michael-z michael-zone --save   does it
// The ids are the ones find_contact shows. Add --names-differ if the names have nothing in common.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { mergeContacts } = require('../services');

(async () => {
  const [keep, remove] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!keep || !remove) throw new Error('Give two ids: npm run memory:merge -- keep-this-one remove-this-one');
  await connect();
  const { saved, ...plan } = await mergeContacts({ keep, remove, save: process.argv.includes('--save'), evenIfNamesDiffer: process.argv.includes('--names-differ') });
  console.table(plan);
  if (saved) log.ok('PASS  they are one person now');
  else log.skip('nothing changed. Add --save to do it');
})()
  .catch((err) => { log.fail('FAIL  merge', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
