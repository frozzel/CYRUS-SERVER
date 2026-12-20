// Square REST client. No Express, no Arwin, no Mongo: just HTTP calls to Square,
// so the demo, a future phone line or a script can all reuse it.
//
// Settings (in .env, never in git):
//   SQUARE_ACCESS_TOKEN  sandbox or production access token (required)
//   SQUARE_ENVIRONMENT   "sandbox" (default) or "production"
//   SQUARE_VERSION       Square API version to pin, e.g. 2026-11-18
//   SQUARE_LOCATION_ID   default location for orders (optional until stage 3)

const crypto = require('crypto');
const axios = require('axios');
const { summarizeCall } = require('./trace');

const DEFAULT_VERSION = '2026-11-18';
const BASE_URLS = {
  sandbox: 'https://connect.squareupsandbox.com',
  production: 'https://connect.squareup.com'
};

class SquareError extends Error {
  // status: HTTP status from Square (0 if Square couldn't be reached)
  // errors: Square's error list [{ category, code, detail, field }]
  constructor(message, { status = 0, errors = [] } = {}) {
    super(message);
    this.name = 'SquareError';
    this.status = status;
    this.errors = errors;
  }
}

function getConfig(env = process.env) {
  const environment = (env.SQUARE_ENVIRONMENT || 'sandbox').toLowerCase();
  if (!BASE_URLS[environment]) {
    throw new SquareError(`SQUARE_ENVIRONMENT must be "sandbox" or "production", not "${environment}".`);
  }
  return {
    environment,
    baseURL: BASE_URLS[environment],
    version: env.SQUARE_VERSION || DEFAULT_VERSION,
    accessToken: env.SQUARE_ACCESS_TOKEN || '',
    locationId: env.SQUARE_LOCATION_ID || ''
  };
}

// Every write to Square needs a unique idempotency key so a retry never
// creates a second order or charge.
function idempotencyKey() {
  return crypto.randomUUID();
}

// Turn axios/Square failures into one error shape the routes can report.
function toSquareError(err) {
  if (err instanceof SquareError) return err;
  const res = err.response;
  if (!res) return new SquareError(`Could not reach Square: ${err.message}`);
  const errors = (res.data && res.data.errors) || [];
  const first = errors[0];
  const detail = first ? `${first.code}: ${first.detail || first.category}` : `HTTP ${res.status}`;
  return new SquareError(`Square request failed (${detail})`, { status: res.status, errors });
}

function createClient(options = {}) {
  const cfg = { ...getConfig(options.env), ...options.config };
  const http = options.http || axios.create({
    baseURL: cfg.baseURL,
    timeout: 15000,
    headers: { 'Content-Type': 'application/json' }
  });

  // options.onCall({ method, path, status, ok, ms, summary }) runs after every call.
  const onCall = options.onCall || null;
  const report = (entry) => { if (onCall) { try { onCall(entry); } catch { /* never break a request over tracing */ } } };

  async function request(method, path, { data, params } = {}) {
    if (!cfg.accessToken) {
      throw new SquareError('SQUARE_ACCESS_TOKEN is not set. Add your sandbox access token to .env.');
    }
    const started = Date.now();
    try {
      const res = await http.request({
        method,
        url: path,
        data,
        params,
        headers: {
          Authorization: `Bearer ${cfg.accessToken}`,
          'Square-Version': cfg.version
        }
      });
      report({ method, path, status: res.status || 200, ok: true, ms: Date.now() - started, summary: summarizeCall(method, path, res.data) });
      return res.data;
    } catch (err) {
      const e = toSquareError(err);
      report({ method, path, status: e.status, ok: false, ms: Date.now() - started, summary: summarizeCall(method, path, { errors: e.errors.length ? e.errors : [{ code: e.message }] }) });
      throw e;
    }
  }

  return {
    config: { environment: cfg.environment, baseURL: cfg.baseURL, version: cfg.version, locationId: cfg.locationId },
    get: (path, params) => request('GET', path, { params }),
    post: (path, data) => request('POST', path, { data }),
    put: (path, data) => request('PUT', path, { data }),
    delete: (path) => request('DELETE', path)
  };
}

module.exports = { createClient, getConfig, idempotencyKey, toSquareError, SquareError, BASE_URLS, DEFAULT_VERSION };
