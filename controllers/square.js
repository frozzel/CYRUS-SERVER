// Thin HTTP layer over integrations/square for testing in Postman.
const square = require('../integrations/square');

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

module.exports = { health, locations, location, sendError };
