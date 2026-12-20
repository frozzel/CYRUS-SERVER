// Paying Square orders and moving the pickup through its stages.
// In sandbox, source_id is a test token such as "cnon:card-nonce-ok".

const { idempotencyKey } = require('./client');
const { getOrder } = require('./orders');

// Pay an order for exactly what Square says it costs (avoids amount mismatches).
async function payOrder(client, orderId, { sourceId = 'cnon:card-nonce-ok', referenceId, note } = {}) {
  const order = await getOrder(client, orderId);
  if (!order) throw new Error(`Order ${orderId} not found.`);
  const body = {
    source_id: sourceId,
    idempotency_key: idempotencyKey(),
    amount_money: { amount: Number(order.total_money.amount), currency: order.total_money.currency },
    order_id: order.id,
    location_id: order.location_id,
    autocomplete: true
  };
  if (referenceId) body.reference_id = String(referenceId).slice(0, 40);
  if (note) body.note = String(note).slice(0, 500);
  const res = await client.post('/v2/payments', body);
  return res.payment;
}

async function getPayment(client, paymentId) {
  const res = await client.get(`/v2/payments/${encodeURIComponent(paymentId)}`);
  return res.payment;
}

function simplifyPayment(p) {
  const card = p.card_details?.card;
  return {
    id: p.id,
    status: p.status,
    amount: Number(p.amount_money?.amount || 0),
    orderId: p.order_id,
    card: card ? `${card.card_brand} ****${card.last_4}` : null,
    receiptUrl: p.receipt_url || null
  };
}

// Pickup stages a kitchen moves an order through.
const FULFILLMENT_STATES = ['PROPOSED', 'RESERVED', 'PREPARED', 'COMPLETED', 'CANCELED'];

// state: RESERVED (accepted), PREPARED (ready for pickup), COMPLETED (picked up), CANCELED
async function updatePickupState(client, orderId, state) {
  const wanted = String(state || '').toUpperCase();
  if (!FULFILLMENT_STATES.includes(wanted) || wanted === 'PROPOSED') {
    throw new Error(`state must be one of RESERVED, PREPARED, COMPLETED, CANCELED (got "${state}").`);
  }
  const order = await getOrder(client, orderId);
  const f = order.fulfillments?.[0];
  if (!f) throw new Error('This order has no pickup fulfillment.');
  const res = await client.put(`/v2/orders/${encodeURIComponent(orderId)}`, {
    idempotency_key: idempotencyKey(),
    order: { location_id: order.location_id, version: order.version, fulfillments: [{ uid: f.uid, state: wanted }] }
  });
  return res.order;
}

module.exports = { payOrder, getPayment, simplifyPayment, updatePickupState, FULFILLMENT_STATES };
