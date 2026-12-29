// The resume versions, from the command line.
//   npm run memory:resumes              shows them
//   npm run memory:resumes -- --load    adds or updates the ones in memory/private/resumes.json
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { listResumes, saveResume } = require('../services');

const FILE = path.join(__dirname, '..', 'private', 'resumes.json');

(async () => {
  const load = process.argv.includes('--load');
  if (load && !fs.existsSync(FILE)) throw new Error('memory/private/resumes.json is missing');
  await connect();
  if (load) for (const resume of JSON.parse(fs.readFileSync(FILE, 'utf8'))) await saveResume(resume);
  const { resumes } = await listResumes();
  console.table(resumes.map((r) => ({ name: r.name, status: (r.status || '').slice(0, 50), file: r.url ? 'yes' : 'no', sentTo: r.sentTo.length })));
  log.ok(`PASS  ${resumes.length} resume versions${load ? ' after loading' : ''}`);
})()
  .catch((err) => { log.fail('FAIL  resumes', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
