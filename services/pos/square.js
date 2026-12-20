// Square POS adapter: takes a confirmed order from any channel (web demo, phone)
// and creates it in Square, optionally paying it with the sandbox test card.
const square = require('../../integrations/square');
const cartLib = require('../cart');

function toE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return undefined; // leave it off rather than send something Square rejects
}

function createSquarePos({ env = process.env, makeClient = square.createClient, storeFor = square.mongoStore } = {}) {
  const autopay = env.POS_AUTOPAY_SANDBOX === 'true';

  return {
    name: 'square',

    // order: { restaurantId, cart, customer: {name, phone, email}, pickupTime, referenceId, taxRate }
    // Returns { provider, posOrderId, totalsMatch, total, paid, paymentId, calls }
    async sendOrder(order) {
      const calls = [];
      const client = makeClient({
        env,
        onCall: (entry) => { calls.push({ ...entry, at: new Date().toISOString() }); square.traceBuffer.push(entry); }
      });
      const idMap = await storeFor(order.restaurantId, client.config.environment).load();
      const sqOrder = square.buildOrder(order.cart, {
        idMap,
        locationId: client.config.locationId,
        customer: { name: order.customer?.name, phone: toE164(order.customer?.phone), email: order.customer?.email },
        pickupAt: order.pickupTime || null,
        referenceId: order.referenceId,
        note: 'Ordered with Arwin AI host'
      });
      const created = square.simplifyOrder(await square.createOrder(client, sqOrder));
      const totals = square.compareTotals(cartLib.totals(order.cart, order.taxRate), created);

      const result = {
        provider: 'square',
        environment: client.config.environment,
        posOrderId: created.id,
        total: created.total,
        totalsMatch: totals.match,
        paid: false,
        paymentId: null,
        calls
      };
      if (!totals.match) console.warn('Square totals differ from cart:', JSON.stringify(totals));

      if (autopay && client.config.environment === 'sandbox') {
        const payment = square.simplifyPayment(await square.payOrder(client, created.id, {
          sourceId: 'cnon:card-nonce-ok',
          referenceId: order.referenceId,
          note: 'Arwin demo (sandbox test card)'
        }));
        result.paid = payment.status === 'COMPLETED';
        result.paymentId = payment.id;
      }
      return result;
    }
  };
}

module.exports = { createSquarePos, toE164 };
