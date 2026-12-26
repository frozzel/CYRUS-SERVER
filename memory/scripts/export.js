// Saves a full copy of the database on this computer. Changes nothing in it.
//   npm run memory:export                      into memory/private/exports (never committed)
//   npm run memory:export -- ~/Documents/jobs  into another folder
// Each copy gets its own folder: job-memory.json has everything, and there is one
// CSV per collection to open in Excel, Numbers or Google Sheets. Uploaded PDFs are in "files".
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { ensureIndexes, ...models } = require('../models');

const REPO = path.join(__dirname, '..', '..');
const PRIVATE = path.join(REPO, 'memory', 'private');
const inside = (folder, file) => !path.relative(folder, file).startsWith('..') && !path.isAbsolute(path.relative(folder, file));

function toCsv(records) {
  const columns = [...new Set(records.flatMap(Object.keys))];
  const cell = (value) => {
    if (value === undefined || value === null) return '';
    let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // a spreadsheet must not run it as a formula
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `\ufeff${[columns, ...records.map((r) => columns.map((c) => r[c]))].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

async function main() {
  const base = path.resolve(process.argv[2] || path.join(PRIVATE, 'exports'));
  if (inside(REPO, base) && !inside(PRIVATE, base)) throw new Error('Pick a folder outside the project, so personal data is never committed.');
  await connect();
  const copy = {};
  for (const model of Object.values(models)) copy[model.collection.name] = JSON.parse(JSON.stringify(await model.find().select(model === models.StoredFile ? '-data' : '').sort({ _id: 1 }).lean()));

  const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'America/New_York' }).replace(' ', '_').replace(/:/g, '');
  const folder = path.join(base, `job-memory-${stamp}`);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const write = (name, text) => fs.writeFileSync(path.join(folder, name), text, { mode: 0o600 });
  write('job-memory.json', JSON.stringify({ exportedAt: new Date(), collections: copy }, null, 2));
  for (const [name, records] of Object.entries(copy)) if (records.length) write(`${name}.csv`, toCsv(records));

  for (const { _id, bytes } of copy.files) {
    fs.mkdirSync(path.join(folder, 'files'), { recursive: true, mode: 0o700 });
    const { data } = await models.StoredFile.findById(_id).select('data');
    if (data.length !== bytes) throw new Error(`${_id} is not complete in the database.`);
    fs.writeFileSync(path.join(folder, 'files', `${_id}.pdf`), data, { mode: 0o600 });
  }

  // Read it back: a copy that can't be read is no copy.
  const saved = JSON.parse(fs.readFileSync(path.join(folder, 'job-memory.json'), 'utf8')).collections;
  for (const model of Object.values(models)) {
    const { name } = model.collection;
    const [file, database] = [saved[name].length, await model.countDocuments()];
    if (file !== database) throw new Error(`${name}: ${file} in the file, ${database} in the database. Run it again.`);
    log.ok(name, { saved: file });
  }
  log.ok('PASS  the copy matches the database');
  console.log(`\nSaved in ${folder}\nIt holds names, emails and notes in plain text, so keep it private.\n`);
}

if (require.main === module) {
  main()
    .catch((err) => { log.fail('export stopped', { reason: err.message }); process.exitCode = 1; })
    .finally(() => disconnect().catch(() => {}));
}

module.exports = { toCsv };
