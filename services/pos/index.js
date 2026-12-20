// Channel-neutral POS entry point. The web demo (and later a phone line) call
// getPos().sendOrder(...) and never talk to a POS vendor directly.
//
// .env:
//   POS_PROVIDER=square          turn the integration on (unset = off, orders stay in Mongo only)
//   POS_AUTOPAY_SANDBOX=true     pay sandbox orders with Square's test card so they show in the dashboard
const { createSquarePos } = require('./square');

const PROVIDERS = { square: createSquarePos };

function getPos(env = process.env) {
  const name = (env.POS_PROVIDER || '').toLowerCase();
  if (!name) return null;
  const make = PROVIDERS[name];
  if (!make) {
    console.warn(`POS_PROVIDER "${name}" is not supported; orders will not be sent to a POS.`);
    return null;
  }
  return make({ env });
}

module.exports = { getPos };
