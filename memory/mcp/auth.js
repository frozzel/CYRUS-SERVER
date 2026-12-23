// Only callers with JOB_MEMORY_KEY get in. Sent as "Authorization: Bearer <key>"
// or "x-api-key: <key>". Without a long enough key set, everyone is refused.
const crypto = require('crypto');
const log = require('../log');

const MIN_LENGTH = 32;
const hash = (text) => crypto.createHash('sha256').update(String(text)).digest();

function requireKey(req, res, next) {
  const expected = String(process.env.JOB_MEMORY_KEY || '').trim();
  const given = req.get('x-api-key') || (req.get('authorization') || '').replace(/^bearer\s+/i, '');
  // Comparing hashes takes the same time however close a guess is.
  if (expected.length >= MIN_LENGTH && given && crypto.timingSafeEqual(hash(given), hash(expected))) return next();
  log.warn('refused: missing or wrong key', { from: req.ip });
  return res.status(401).json({ error: 'Missing or wrong key.' });
}

module.exports = { requireKey, MIN_LENGTH };
