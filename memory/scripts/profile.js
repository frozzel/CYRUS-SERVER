// The career profile, from the command line.
//   npm run memory:profile              shows it
//   npm run memory:profile -- --load    replaces it with memory/private/profile.md
//   npm run memory:profile -- --edit    writes it to that file, so you can change it and load it back
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { getProfile, updateProfile } = require('../services');

const FILE = path.join(__dirname, '..', 'private', 'profile.md');
const SECTIONS = ['## Goals', '## Work history', '## Never say', '## Which resume to use'];

(async () => {
  await connect();
  if (process.argv.includes('--load')) {
    const text = fs.readFileSync(FILE, 'utf8');
    const missing = SECTIONS.filter((name) => !text.includes(name));
    if (missing.length) throw new Error(`The file is missing: ${missing.join(', ')}. Nothing was saved.`);
    const { saved } = await updateProfile({ text });
    if ((await getProfile()).profile !== text.trim()) throw new Error('The database does not match the file');
    log.ok(`PASS  the profile is ${saved ? 'saved' : 'already up to date'}`, { characters: text.trim().length });
    return;
  }
  const { profile, updatedAt } = await getProfile();
  if (process.argv.includes('--edit')) {
    fs.writeFileSync(FILE, `${profile}\n`, { mode: 0o600 });
    log.ok('written to memory/private/profile.md. Change it, then run: npm run memory:profile -- --load');
    return;
  }
  console.log(`\n${profile}\n\n(last changed ${updatedAt.toLocaleString('en-US', { timeZone: 'America/New_York' })})\n`);
})()
  .catch((err) => { log.fail('FAIL  profile', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
