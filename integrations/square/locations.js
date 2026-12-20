// Square locations: a seller's stores. Orders and payments belong to one location.

function simplifyLocation(loc) {
  return {
    id: loc.id,
    name: loc.name,
    status: loc.status,
    currency: loc.currency,
    timezone: loc.timezone,
    capabilities: loc.capabilities || []
  };
}

async function listLocations(client) {
  const data = await client.get('/v2/locations');
  return (data.locations || []).map(simplifyLocation);
}

async function getLocation(client, locationId) {
  const data = await client.get(`/v2/locations/${encodeURIComponent(locationId)}`);
  return simplifyLocation(data.location);
}

// Quick "is everything wired up?" check: token works, environment and API
// version, and whether the default location in .env exists.
async function checkConnection(client) {
  const locations = await listLocations(client);
  const wanted = client.config.locationId;
  return {
    ok: true,
    environment: client.config.environment,
    apiVersion: client.config.version,
    locationCount: locations.length,
    defaultLocationId: wanted || null,
    defaultLocationFound: wanted ? locations.some(l => l.id === wanted) : null,
    locations: locations.map(l => ({ id: l.id, name: l.name, status: l.status }))
  };
}

// Rename a location and/or set its time zone (IANA name, e.g. America/New_York).
async function updateLocation(client, locationId, { name, timezone } = {}) {
  const location = {};
  if (name !== undefined) {
    const n = String(name).trim();
    if (!n || n.length > 255) throw new Error('name must be 1-255 characters.');
    location.name = n;
  }
  if (timezone !== undefined) {
    if (!Intl.supportedValuesOf('timeZone').includes(timezone)) {
      throw new Error(`"${timezone}" is not a valid time zone. Use one like America/New_York.`);
    }
    location.timezone = timezone;
  }
  if (!Object.keys(location).length) throw new Error('Send name and/or timezone.');
  const data = await client.put(`/v2/locations/${encodeURIComponent(locationId)}`, { location });
  return simplifyLocation(data.location);
}

module.exports = { listLocations, getLocation, updateLocation, checkConnection, simplifyLocation };
