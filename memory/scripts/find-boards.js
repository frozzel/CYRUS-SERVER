// Finds the public job feed of each target company, and saves it on the company.
//   npm run memory:boards                          shows what it finds, changes nothing
//   npm run memory:boards -- --save                saves them
//   npm run memory:boards -- --save --skip "Presto, Vox AI"   leaves out wrong matches
// Known feeds can go in memory/private/boards.json: { "Olo": "lever:olo" }. "none" skips a company.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Company, ensureIndexes } = require('../models');
const { findFeed } = require('../services/jobBoards');
const { rightTitle, rightPlace } = require('../services/scout');

const HINTS = path.join(__dirname, '..', 'private', 'boards.json');
const SAVE = process.argv.includes('--save');
const skipAt = process.argv.indexOf('--skip');
const SKIP = skipAt > -1 ? (process.argv[skipAt + 1] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : [];

async function main() {
  await connect();
  if (SAVE) await ensureIndexes();
  const hints = fs.existsSync(HINTS) ? JSON.parse(fs.readFileSync(HINTS, 'utf8')) : {};
  const hintFor = (name) => Object.entries(hints).find(([key]) => name.toLowerCase().startsWith(key.toLowerCase()))?.[1];
  let feeds = 0;
  const without = [];
  for (const company of await Company.find().sort({ name: 1 }).lean()) {
    const hint = hintFor(company.name);
    const match = hint === 'none' ? null : await findFeed(company.name, hint);
    if (!match) { without.push(company.name); continue; }
    const fits = match.jobs.filter((j) => rightTitle(j.role) && rightPlace(j));
    console.log(`\n${company.name}  ->  ${match.type}:${match.token}  (${match.jobs.length} open, ${fits.length} to look at)`);
    for (const job of (fits.length ? fits : match.jobs).slice(0, 3)) console.log(`     ${fits.length ? '' : '(not for him) '}${job.role} | ${job.location || 'no location'}`);
    if (SKIP.some((s) => company.name.toLowerCase().startsWith(s))) { console.log('     left out'); continue; }
    feeds += 1;
    if (SAVE) await Company.updateOne({ _id: company._id }, { $set: { board: { type: match.type, token: match.token } } }, { runValidators: true });
  }
  console.log(`\nNo feed found: ${without.join(', ') || 'none'}\n`);
  log.ok(`${feeds} job feeds ${SAVE ? 'saved' : 'found. Nothing was saved. To save them: npm run memory:boards -- --save'}`);
}

main()
  .catch((err) => { log.fail('stopped', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
