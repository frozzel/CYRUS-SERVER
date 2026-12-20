// Thin HTTP layer over integrations/square for testing in Postman.
const square = require('../integrations/square');
const { loadMenu } = require('../services/menu');
const cart = require('../services/cart');
const { TAX_RATE } = cart;

const DEFAULT_RESTAURANT = 'harbor-street-tavern';

function sendError(res, err) {
  if (err instanceof square.SquareError) {
    // Pass Square's own status through for 4xx; anything else is a 502 from our side.
    const status = err.status >= 400 && err.status < 500 ? err.status : 502;
    return res.status(status).json({ error: err.message, squareErrors: err.errors });
  }
  console.error('Square route error:', err);
  return res.status(500).json({ error: 'Unexpected server error.' });
}

// Every Square call made through these routes is recorded in the trace buffer.
function client() {
  return square.createClient({ onCall: square.traceBuffer.push });
}

// GET /api/square/health
async function health(req, res) {
  try {
    res.json(await square.checkConnection(client()));
  } catch (err) {
    sendError(res, err);
  }
}

// GET /api/square/locations
async function locations(req, res) {
  try {
    res.json({ locations: await square.listLocations(client()) });
  } catch (err) {
    sendError(res, err);
  }
}

// GET /api/square/locations/:locationId
async function location(req, res) {
  try {
    res.json({ location: await square.getLocation(client(), req.params.locationId) });
  } catch (err) {
    sendError(res, err);
  }
}

// PUT /api/square/locations/:locationId   body: { "name": "...", "timezone": "America/New_York" }
async function updateLocation(req, res) {
  try {
    const { name, timezone } = req.body || {};
    res.json({ location: await square.updateLocation(client(), req.params.locationId, { name, timezone }) });
  } catch (err) {
    if (!(err instanceof square.SquareError)) return res.status(400).json({ error: err.message });
    sendError(res, err);
  }
}

////////// Stage 2: catalog //////////

function restaurantOf(req) {
  return String(req.query.restaurantId || DEFAULT_RESTAURANT);
}

function storeFor(c, restaurantId) {
  return square.mongoStore(restaurantId, c.config.environment);
}

// GET /api/square/catalog/preview   What a sync would send. Sends nothing to Square.
async function catalogPreview(req, res) {
  try {
    const restaurantId = restaurantOf(req);
    const c = client();
    const [menu, idMap] = await Promise.all([loadMenu(restaurantId), storeFor(c, restaurantId).load()]);
    const objects = square.buildCatalogObjects(menu, { taxRate: TAX_RATE, idMap });
    const total = square.countObjects(objects);
    res.json({
      restaurantId,
      menuItems: menu.length,
      objectCount: total,
      alreadyInSquare: Object.keys(idMap).length,
      willCreate: Math.max(total - Object.keys(idMap).length, 0),
      objects
    });
  } catch (err) {
    sendError(res, err);
  }
}

// POST /api/square/catalog/sync   Push the menu into Square (creates or updates).
async function catalogSync(req, res) {
  try {
    const restaurantId = restaurantOf(req);
    const c = client();
    const menu = await loadMenu(restaurantId);
    const result = await square.syncMenu(c, menu, storeFor(c, restaurantId), { taxRate: TAX_RATE });
    res.json({ restaurantId, ...result });
  } catch (err) {
    sendError(res, err);
  }
}

// GET /api/square/catalog   What Square has now, plus a check against our menu.
async function catalogRead(req, res) {
  try {
    const restaurantId = restaurantOf(req);
    const c = client();
    const [menu, idMap, catalog] = await Promise.all([
      loadMenu(restaurantId), storeFor(c, restaurantId).load(), square.listCatalog(c)
    ]);
    const problems = square.verifyCatalog(menu, catalog, idMap);
    res.json({ restaurantId, matchesMenu: problems.length === 0, problems, ...catalog });
  } catch (err) {
    sendError(res, err);
  }
}

////////// Stage 3: orders //////////

// Build a cart with our own rules (same checks Arwin's tools go through).
// items: [{ itemId, qty, modifiers: [{ groupId, optionIds: [] }], notes }]
function cartFromItems(menu, items) {
  if (!Array.isArray(items) || !items.length) throw new cart.CartError('Send items: [{ itemId, qty, modifiers, notes }].');
  let c = cart.emptyCart();
  for (const it of items) c = cart.addItem(c, menu, it).cart;
  return c;
}

async function prepareOrder(req) {
  const restaurantId = restaurantOf(req);
  const c = client();
  const { items, customer, pickupAt, referenceId, note } = req.body || {};
  const [menu, idMap] = await Promise.all([loadMenu(restaurantId), storeFor(c, restaurantId).load()]);
  const ourCart = cartFromItems(menu, items);
  const order = square.buildOrder(ourCart, {
    idMap, locationId: c.config.locationId, customer, pickupAt, referenceId, note
  });
  return { c, ourCart, order };
}

function orderError(res, err) {
  if (err instanceof cart.CartError || err instanceof square.OrderMappingError) {
    return res.status(400).json({ error: err.message });
  }
  return sendError(res, err);
}

// POST /api/square/orders/preview   Square prices the order; nothing is created.
async function orderPreview(req, res) {
  try {
    const { c, ourCart, order } = await prepareOrder(req);
    const priced = square.simplifyOrder(await square.calculateOrder(c, order));
    res.json({ created: false, totals: square.compareTotals(cart.totals(ourCart), priced), order: priced });
  } catch (err) {
    orderError(res, err);
  }
}

// POST /api/square/orders   Create the order in Square (OPEN until paid in stage 4).
async function orderCreate(req, res) {
  try {
    const { c, ourCart, order } = await prepareOrder(req);
    const created = square.simplifyOrder(await square.createOrder(c, order));
    res.status(201).json({ created: true, totals: square.compareTotals(cart.totals(ourCart), created), order: created });
  } catch (err) {
    orderError(res, err);
  }
}

// GET /api/square/orders/:orderId
async function orderRead(req, res) {
  try {
    res.json({ order: square.simplifyOrder(await square.getOrder(client(), req.params.orderId)) });
  } catch (err) {
    sendError(res, err);
  }
}

////////// Stage 4: payments, pickup status, trace //////////

const SANDBOX_TOKENS = /^cnon:[a-z0-9-]+$/;

// POST /api/square/orders/:orderId/pay   body (optional): { "sourceId": "cnon:card-nonce-declined" }
async function orderPay(req, res) {
  try {
    const c = client();
    const sourceId = (req.body && req.body.sourceId) || 'cnon:card-nonce-ok';
    if (c.config.environment === 'sandbox' && !SANDBOX_TOKENS.test(sourceId)) {
      return res.status(400).json({ error: 'In sandbox, sourceId must be a test token like cnon:card-nonce-ok.' });
    }
    if (c.config.environment !== 'sandbox') {
      return res.status(403).json({ error: 'Paying from this test route is only allowed in sandbox.' });
    }
    const payment = await square.payOrder(c, req.params.orderId, { sourceId, note: 'Arwin demo (sandbox)' });
    res.status(201).json({ payment: square.simplifyPayment(payment) });
  } catch (err) {
    if (!(err instanceof square.SquareError)) return res.status(400).json({ error: err.message });
    sendError(res, err);
  }
}

// GET /api/square/payments/:paymentId
async function paymentRead(req, res) {
  try {
    res.json({ payment: square.simplifyPayment(await square.getPayment(client(), req.params.paymentId)) });
  } catch (err) {
    sendError(res, err);
  }
}

// POST /api/square/orders/:orderId/pickup   body: { "state": "RESERVED" | "PREPARED" | "COMPLETED" | "CANCELED" }
async function orderPickupState(req, res) {
  try {
    const order = await square.updatePickupState(client(), req.params.orderId, req.body && req.body.state);
    res.json({ order: square.simplifyOrder(order) });
  } catch (err) {
    if (!(err instanceof square.SquareError)) return res.status(400).json({ error: err.message });
    sendError(res, err);
  }
}

// GET /api/square/trace?since=<seq>   Recent Square calls (no secrets, no guest contact info).
function traceRead(req, res) {
  res.json({ calls: square.traceBuffer.list(Number(req.query.since) || 0) });
}

// POST /api/square/trace/clear
function traceClear(req, res) {
  square.traceBuffer.clear();
  res.json({ cleared: true });
}

module.exports = {
  health, locations, location, updateLocation,
  catalogPreview, catalogSync, catalogRead,
  orderPreview, orderCreate, orderRead, cartFromItems,
  orderPay, paymentRead, orderPickupState, traceRead, traceClear, sendError
};
