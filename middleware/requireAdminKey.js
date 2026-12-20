// Protects developer/test routes. Send the key in an "x-admin-key" header.
// If ADMIN_API_KEY isn't set, the routes stay locked.
const crypto = require('crypto');

function requireAdminKey(req, res, next) {
  const expected = process.env.ADMIN_API_KEY || '';
  const given = String(req.get('x-admin-key') || '');
  const ok = expected.length >= 16 &&
    given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) return res.status(401).json({ error: 'Missing or wrong x-admin-key header.' });
  next();
}

module.exports = requireAdminKey;
