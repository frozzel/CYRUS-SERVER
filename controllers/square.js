// Thin HTTP layer over integrations/square for testing in Postman.
const square = require('../integrations/square');
const { loadMenu } = require('../services/menu');
const { TAX_RATE } = require('../services/cart');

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

function client() {
  return square.createClient();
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

module.exports = { health, locations, location, updateLocation, catalogPreview, catalogSync, catalogRead, sendError };
