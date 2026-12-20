// Our cart -> Square order. Uses the catalog IDs saved by the stage 2 sync, so
// Square prices the order from its own catalog. We then compare Square's totals
// with our cart's totals to prove they agree.
//
// Cart shape: services/cart.js ({ lines: [{ itemId, qty, modifiers: [{ groupId, optionId }], notes }] }).
// Nothing here knows about Arwin, Express or the web demo, so a phone channel can reuse it.

const { idempotencyKey } = require('./client');
const { KEYS } = require('./catalog');

class OrderMappingError extends Error {}

function need(idMap, key, what) {
  const id = idMap[key];
  if (!id) throw new OrderMappingError(`No Square ID for ${what}. Run the catalog sync first (POST /api/square/catalog/sync).`);
  return id;
}

// customer: { name, phone, email }   pickupAt: ISO time or null (ASAP)
function buildOrder(cart, { idMap, locationId, customer = {}, pickupAt = null, prepMinutes = 20, referenceId, note } = {}) {
  if (!locationId) throw new OrderMappingError('No Square location. Set SQUARE_LOCATION_ID in .env.');
  if (!cart || !cart.lines || !cart.lines.length) throw new OrderMappingError('The cart is empty.');

  const taxId = need(idMap, KEYS.tax(), 'the sales tax');
  const lineItems = cart.lines.map(line => {
    const item = {
      uid: `line-${line.lineId}`,
      quantity: String(line.qty),
      catalog_object_id: need(idMap, KEYS.variation(line.itemId), `item "${line.itemId}"`),
      modifiers: (line.modifiers || []).map(m => ({
        catalog_object_id: need(idMap, KEYS.modifier(line.itemId, m.groupId, m.optionId), `option "${m.optionId}" on "${line.itemId}"`)
      }))
    };
    if (line.notes) item.note = String(line.notes).slice(0, 500);
    return item;
  });

  const recipient = {};
  if (customer.name) recipient.display_name = String(customer.name).slice(0, 255);
  if (customer.phone) recipient.phone_number = String(customer.phone);
  if (customer.email) recipient.email_address = String(customer.email);

  const pickup = { recipient };
  if (pickupAt) {
    const t = new Date(pickupAt);
    if (Number.isNaN(t.getTime())) throw new OrderMappingError(`pickupAt "${pickupAt}" is not a valid date/time.`);
    pickup.schedule_type = 'SCHEDULED';
    pickup.pickup_at = t.toISOString();
  } else {
    pickup.schedule_type = 'ASAP';
    pickup.prep_time_duration = `PT${Math.max(1, Math.round(prepMinutes))}M`;
  }
  if (note) pickup.note = String(note).slice(0, 500);

  const order = {
    location_id: locationId,
    source: { name: 'Arwin AI host' },
    line_items: lineItems,
    taxes: [{ uid: 'sales-tax', catalog_object_id: taxId, scope: 'ORDER' }],
    fulfillments: [{ uid: 'pickup', type: 'PICKUP', state: 'PROPOSED', pickup_details: pickup }]
  };
  if (referenceId) order.reference_id = String(referenceId).slice(0, 40);
  return order;
}

// Preview Square's pricing without creating anything.
async function calculateOrder(client, order) {
  const res = await client.post('/v2/orders/calculate', { order });
  return res.order;
}

async function createOrder(client, order, key = idempotencyKey()) {
  const res = await client.post('/v2/orders', { order, idempotency_key: key });
  return res.order;
}

async function getOrder(client, orderId) {
  const res = await client.get(`/v2/orders/${encodeURIComponent(orderId)}`);
  return res.order;
}

const cents = (m) => (m && typeof m.amount === 'number' ? m.amount : Number(m?.amount || 0));

// Square order -> readable summary (amounts in cents, like our cart).
function simplifyOrder(o) {
  const pickup = o.fulfillments?.[0]?.pickup_details || {};
  return {
    id: o.id || null,
    state: o.state || null,
    locationId: o.location_id,
    referenceId: o.reference_id,
    lines: (o.line_items || []).map(li => ({
      name: li.name,
      variation: li.variation_name,
      qty: Number(li.quantity),
      basePrice: cents(li.base_price_money),
      modifiers: (li.modifiers || []).map(m => ({ name: m.name, price: cents(m.total_price_money ?? m.base_price_money) })),
      note: li.note,
      total: cents(li.total_money)
    })),
    subtotal: cents(o.total_money) - cents(o.total_tax_money) + cents(o.total_discount_money),
    tax: cents(o.total_tax_money),
    total: cents(o.total_money),
    fulfillment: {
      state: o.fulfillments?.[0]?.state,
      scheduleType: pickup.schedule_type,
      pickupAt: pickup.pickup_at,
      recipient: pickup.recipient?.display_name
    }
  };
}

// Do our cart totals and Square's totals agree?
function compareTotals(ours, square) {
  const diff = {
    subtotal: square.subtotal - ours.subtotal,
    tax: square.tax - ours.tax,
    total: square.total - ours.total
  };
  return { match: diff.subtotal === 0 && diff.tax === 0 && diff.total === 0, ours, square: { subtotal: square.subtotal, tax: square.tax, total: square.total }, diff };
}

module.exports = { buildOrder, calculateOrder, createOrder, getOrder, simplifyOrder, compareTotals, OrderMappingError };
