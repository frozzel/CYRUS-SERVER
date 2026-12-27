// Sends a phone order to Square and, in the sandbox only, pays it with the test card so it
// shows up for staff. The Square key comes from the call and the order, so trying the
// same order again can't duplicate it.
const crypto = require('crypto');
const square = require('../integrations/square');
const cartLib = require('../services/cart');
const profile = require('./config');

function createPhonePos({ env = process.env, makeClient = square.createClient, storeFor = square.mongoStore } = {}) {
  if ((env.POS_PROVIDER || '').toLowerCase() !== 'square') return null;
  return async function sendOrder({ callSid, cart, customer, pickupTime }) {
    const client = makeClient({ env });
    const { environment, locationId } = client.config;
    const idMap = await storeFor(profile.restaurantId, environment).load();
    const order = square.buildOrder(cart, {
      idMap, locationId, pickupAt: pickupTime, referenceId: callSid.slice(0, 40), note: 'Phone order taken by Arwin',
      customer: { name: customer.name, phone: `+1${customer.phone}` }
    });
    const key = `phone-${callSid}-${crypto.createHash('sha1').update(JSON.stringify(order)).digest('hex').slice(0, 10)}`;
    const created = square.simplifyOrder(await square.createOrder(client, order, key));
    const match = square.compareTotals(cartLib.totals(cart, profile.taxRate), created).match;
    if (!match) console.warn(`Phone order ${callSid}: Square total ${created.total} differs from the cart`);
    let paid = false;
    if (env.POS_AUTOPAY_SANDBOX === 'true' && environment === 'sandbox') {
      try {
        paid = square.simplifyPayment(await square.payOrder(client, created.id, { sourceId: 'cnon:card-nonce-ok', referenceId: callSid.slice(0, 40), note: 'Arwin phone demo (sandbox test card)' })).status === 'COMPLETED';
      } catch (err) { console.warn(`Phone order ${callSid} is in Square but the test payment failed:`, err.message); }
    }
    return { provider: 'square', environment, orderId: created.id, total: created.total, totalsMatch: match, paid };
  };
}

module.exports = { createPhonePos };
