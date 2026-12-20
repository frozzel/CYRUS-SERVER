const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, getConfig, SquareError, idempotencyKey } = require('../integrations/square/client');
const { checkConnection, listLocations } = require('../integrations/square/locations');
const requireAdminKey = require('../middleware/requireAdminKey');

// Fake axios instance: records requests and returns canned responses.
function fakeHttp(handler) {
  const calls = [];
  return {
    calls,
    request: async (req) => {
      calls.push(req);
      return handler(req);
    }
  };
}

const env = { SQUARE_ACCESS_TOKEN: 'test-token', SQUARE_LOCATION_ID: 'L1' };

test('config defaults to sandbox and the pinned API version', () => {
  const cfg = getConfig({});
  assert.equal(cfg.environment, 'sandbox');
  assert.equal(cfg.baseURL, 'https://connect.squareupsandbox.com');
  assert.match(cfg.version, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(getConfig({ SQUARE_ENVIRONMENT: 'production' }).baseURL, 'https://connect.squareup.com');
  assert.throws(() => getConfig({ SQUARE_ENVIRONMENT: 'prod' }), SquareError);
});

test('requests send the bearer token and Square-Version header', async () => {
  const http = fakeHttp(() => ({ data: { locations: [] } }));
  const client = createClient({ env, http });
  await client.get('/v2/locations');
  const req = http.calls[0];
  assert.equal(req.method, 'GET');
  assert.equal(req.url, '/v2/locations');
  assert.equal(req.headers.Authorization, 'Bearer test-token');
  assert.equal(req.headers['Square-Version'], client.config.version);
});

test('a missing token fails before any request is made', async () => {
  const http = fakeHttp(() => ({ data: {} }));
  const client = createClient({ env: {}, http });
  await assert.rejects(client.get('/v2/locations'), /SQUARE_ACCESS_TOKEN is not set/);
  assert.equal(http.calls.length, 0);
});

test('Square errors keep the status and Square error list', async () => {
  const http = fakeHttp(() => {
    const err = new Error('Request failed');
    err.response = { status: 401, data: { errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED', detail: 'Bad token' }] } };
    throw err;
  });
  const client = createClient({ env, http });
  await assert.rejects(client.get('/v2/locations'), (err) => {
    assert.ok(err instanceof SquareError);
    assert.equal(err.status, 401);
    assert.equal(err.errors[0].code, 'UNAUTHORIZED');
    assert.match(err.message, /UNAUTHORIZED: Bad token/);
    return true;
  });
});

test('network failures become a SquareError with status 0', async () => {
  const http = fakeHttp(() => { throw new Error('ECONNRESET'); });
  await assert.rejects(createClient({ env, http }).get('/v2/locations'), (err) => err instanceof SquareError && err.status === 0);
});

test('checkConnection reports locations and whether the default location exists', async () => {
  const http = fakeHttp(() => ({ data: { locations: [
    { id: 'L1', name: 'Harbor Street Tavern', status: 'ACTIVE', currency: 'USD' },
    { id: 'L2', name: 'Second', status: 'INACTIVE', currency: 'USD' }
  ] } }));
  const client = createClient({ env, http });
  const result = await checkConnection(client);
  assert.equal(result.ok, true);
  assert.equal(result.environment, 'sandbox');
  assert.equal(result.locationCount, 2);
  assert.equal(result.defaultLocationFound, true);
  const list = await listLocations(client);
  assert.deepEqual(Object.keys(list[0]).sort(), ['capabilities', 'currency', 'id', 'name', 'status', 'timezone']);
});

test('idempotency keys are unique', () => {
  assert.notEqual(idempotencyKey(), idempotencyKey());
});

test('admin key middleware blocks missing, short and wrong keys', () => {
  const run = (key, headerVal) => {
    process.env.ADMIN_API_KEY = key;
    let status = 200; let nexted = false;
    const req = { get: () => headerVal };
    const res = { status: (c) => { status = c; return res; }, json: () => res };
    requireAdminKey(req, res, () => { nexted = true; });
    return nexted ? 'next' : status;
  };
  assert.equal(run('', ''), 401);
  assert.equal(run('short', 'short'), 401);
  assert.equal(run('a-long-enough-admin-key', 'wrong-key-of-same-len'), 401);
  assert.equal(run('a-long-enough-admin-key', 'a-long-enough-admin-key'), 'next');
  delete process.env.ADMIN_API_KEY;
});
