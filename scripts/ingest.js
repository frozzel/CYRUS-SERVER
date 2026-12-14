require('dotenv').config();
const mongoose = require('mongoose');
const fs = require('node:fs');
const path = require('node:path');
const { chunks, publish } = require('../services/rag');

async function main() {
  const dir = path.join(__dirname, '../knowledge');
  const parts = fs.readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && /\.(md|txt)$/i.test(f.name))
    .flatMap(f => chunks(f.name, fs.readFileSync(path.join(dir, f.name), 'utf8')));
  if (process.argv.includes('--dry-run')) {
    console.log('Local chunks:', parts.length);
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI);
  await publish(parts);
  console.log('Published chunks:', parts.length);
}
main().catch(error => {
  console.error('Ingestion failed', error.name, error.code || error.status || '');
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
