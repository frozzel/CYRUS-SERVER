// The same tools for the Claude desktop app, which starts this file itself.
// Nothing listens on the network, so no key is needed. Set it up once with
//   npm run memory:connect
console.log = console.error; // stdout carries the protocol; logs must stay out of it
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const log = require('../log');
const { disconnect } = require('../db');
const { buildServer } = require('./server');

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await disconnect().catch(() => {});
  process.exit(0);
}
process.stdin.on('end', close); // the app was closed
process.on('SIGINT', close);
process.on('SIGTERM', close);

buildServer().connect(new StdioServerTransport())
  .then(() => log.ok('ready for the Claude desktop app'))
  .catch((err) => { log.fail('could not start', { reason: err.message }); process.exit(1); });
