// Signing in to the dashboard with JOB_DASHBOARD_PASSWORD. The browser gets a
// signed cookie that page code can't read. Nothing is stored on the server, and
// changing the password (or JOB_MEMORY_KEY) signs every device out.
// The phone calls page (phone/board.js) uses the same password with its own cookie,
// so signing in to one never opens the other.
const crypto = require('crypto');
const log = require('../log');

const MIN_PASSWORD = 14;
const LASTS = 30 * 24 * 60 * 60 * 1000;
const MAX_WRONG = 8; // in one window, counted for everyone together: there is only one user
const WINDOW = 15 * 60 * 1000;

const password = () => String(process.env.JOB_DASHBOARD_PASSWORD || '').trim();
const signingKey = () => String(process.env.JOB_MEMORY_KEY || '').trim();
const isReady = () => password().length >= MIN_PASSWORD && signingKey().length >= 32;

const hash = (text) => crypto.createHash('sha256').update(String(text)).digest();
const same = (a, b) => crypto.timingSafeEqual(hash(a), hash(b)); // takes the same time however close a guess is

// label keeps one page's cookie from working on another. path is where the browser sends it.
function forPage({ cookie: COOKIE, path, label }) {
  const sign = (expires) => crypto.createHmac('sha256', `${signingKey()}|${password()}`).update(`${label}|${expires}`).digest('base64url');

  function cookieOf(req) {
    const pair = (req.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    return pair ? pair.slice(COOKIE.length + 1) : '';
  }

  function isSignedIn(req) {
    if (!isReady()) return false;
    const [expires, signature] = cookieOf(req).split('.');
    return Boolean(signature) && Number(expires) > Date.now() && same(signature, sign(expires));
  }

  function setCookie(req, res, value, maxAge) {
    const https = req.secure || /^https/.test(req.get('x-forwarded-proto') || '');
    res.set('Set-Cookie', `${COOKIE}=${value}; Path=${path}; Max-Age=${Math.floor(maxAge / 1000)}; HttpOnly; SameSite=Strict${https ? '; Secure' : ''}`);
  }

  // One counter per router, so tests don't lock each other out.
  function createSignIn() {
    let wrong = [];
    return (req, res) => {
      const now = Date.now();
      wrong = wrong.filter((at) => now - at < WINDOW);
      if (wrong.length >= MAX_WRONG) {
        log.warn(`${label} sign-in paused: too many wrong passwords`);
        return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
      }
      const given = req.body?.password;
      if (!isReady() || typeof given !== 'string' || !same(given.trim(), password())) {
        wrong.push(now);
        log.warn(`${label} sign-in refused`, { wrong: wrong.length });
        return res.status(401).json({ error: 'That password is not right.' });
      }
      wrong = [];
      const expires = now + LASTS;
      setCookie(req, res, `${expires}.${sign(expires)}`, LASTS);
      log.ok(`${label} sign-in`);
      return res.json({ signedIn: true });
    };
  }

  function signOut(req, res) {
    setCookie(req, res, '', 0);
    res.json({ signedIn: false });
  }

  function requireSignIn(req, res, next) {
    if (isSignedIn(req)) return next();
    return res.status(401).json({ error: 'Sign in first.' });
  }

  return { createSignIn, signOut, requireSignIn };
}

module.exports = { ...forPage({ cookie: 'job_dashboard', path: '/memory/dashboard', label: 'dashboard' }), forPage, isReady, MIN_PASSWORD };
