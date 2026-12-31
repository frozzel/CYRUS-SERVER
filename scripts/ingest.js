require('dotenv').config();
const mongoose = require('mongoose');
const fs = require('node:fs');
const path = require('node:path');
const { chunks, publish, undo } = require('../services/rag');

// npm run rag:ingest                 publishes knowledge/ to the live site
// npm run rag:ingest -- --draft      a draft that only test runs use
// npm run rag:ingest -- --undo       puts back what was live before
// npm run rag:ingest -- --dry-run    only counts, sends nothing

async function main() {
  if (process.argv.includes('--undo')) {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('Live again:', await undo(), 'chunks from before the last publish');
    return;
  }
  const dir = path.join(__dirname, '../knowledge');
  const parts = fs.readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && /\.(md|txt)$/i.test(f.name))
    .flatMap(f => chunks(f.name, fs.readFileSync(path.join(dir, f.name), 'utf8')));
  if (process.argv.includes('--dry-run')) {
    console.log('Local chunks:', parts.length);
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI);
  const draft = process.argv.includes('--draft');
  await publish(parts, undefined, undefined, draft ? 'draft' : 'public');
  console.log(draft ? 'Draft saved, visitors do not see it. Chunks:' : 'Live on the site. Chunks:', parts.length);
}
main().catch(error => {
  console.error('Ingestion failed', error.name, error.code || error.status || '');
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
