// The calls page, mounted at /phone in server.js: transcripts and orders from the phone line,
// updated while a call is going on. It only reads. It uses the job dashboard's password
// (JOB_DASHBOARD_PASSWORD) but shows nothing from the job search.
const path = require('path');
const express = require('express');
const { forPage } = require('../memory/api/session');
const { mongoStore } = require('./store');
const { settings } = require('./limits');
const { view } = require('./route');

const PAGE = path.join(__dirname, 'page');
const VOICE_PER_MINUTE = 0.0785; // Twilio: the call plus listening and speaking
const validId = id => /^[\w-]{3,64}$/.test(id);

function headers(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
  });
  next();
}

// Minutes are written when a call ends. If the server restarted mid-call they never are,
// so anything older than the longest possible call is over too.
const isLive = (call, now = Date.now()) =>
  !call.minutes && !!call.createdAt && now - new Date(call.createdAt) < (settings().callMinutes + 1) * 60000;

function squareOf(order) {
  if (!order) return null;
  const { orderId, paid, total, totalsMatch, error } = order.pos || {};
  return { status: order.status, orderId, paid, total, totalsMatch, error };
}

function row({ call, order }) {
  const v = view(call);
  return {
    id: call.callSid, at: call.createdAt, live: isLive(call), minutes: call.minutes || null, test: !/^CA[0-9a-f]{32}$/i.test(call.callSid),
    callerId: call.callerId, name: v.customer?.name || null, message: !!v.message,
    items: v.order.lines.reduce((n, l) => n + l.qty, 0), total: v.order.total, square: squareOf(order)
  };
}

// What was said, with what Arwin did and how long she took on each of her replies.
function lines(call) {
  const out = [];
  let turn = -1;
  for (const m of call.history) {
    if (m.role === 'user') { turn++; out.push({ who: 'caller', text: m.content }); }
    if (m.role === 'assistant' && m.content && !m.tool_calls) {
      const t = call.turns[turn];
      out.push({ who: 'arwin', text: m.content, ms: t?.firstMs ?? t?.ms, steps: (t?.tools || []).map(({ name, args, ok, error }) => ({ name, args, ok, error })) });
    }
  }
  return out;
}

function details({ call, order }) {
  const v = view(call);
  const waits = call.turns.map(t => t.firstMs ?? t.ms).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    ...row({ call, order }), voice: call.voice || null, customer: v.customer, message: v.message || null, pickupTime: order?.pickupTime || v.pickupTime || null,
    placed: v.status === 'confirmed', order: v.order, lines: lines(call),
    typicalMs: waits.length ? waits[Math.floor((waits.length - 1) / 2)] : null, slowestMs: waits.at(-1) ?? null,
    cost: Number((v.modelCost + (call.minutes || 0) * VOICE_PER_MINUTE).toFixed(3))
  };
}

function createRouter({ store = mongoStore() } = {}) {
  const { createSignIn, signOut, requireSignIn } = forPage({ cookie: 'phone_calls', path: '/phone', label: 'phone calls' });
  const api = express.Router();
  const answer = run => async (req, res) => {
    try { await run(req, res); } catch (err) {
      console.error('Phone calls page:', err.message);
      res.status(500).json({ error: 'The calls could not be loaded. Try again.' });
    }
  };
  // Another website can't add this header, so it can't sign a browser in or out.
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET' || req.get('x-dashboard') === '1') return next();
    return res.status(403).json({ error: 'Not allowed.' });
  });
  api.post('/sign-in', createSignIn());
  api.post('/sign-out', signOut);
  api.use(requireSignIn);
  api.get('/calls', answer(async (req, res) => res.json({ calls: (await store.recentCalls()).map(row) })));
  api.get('/calls/:id', answer(async (req, res) => {
    const call = validId(req.params.id) && await store.getCall(req.params.id);
    if (!call) return res.status(404).json({ error: 'That call is gone. Calls are deleted after 7 days.' });
    return res.json(details({ call, order: await store.getOrder(req.params.id) }));
  }));
  api.use((req, res) => res.status(404).json({ error: 'There is nothing here.' }));

  const router = express.Router();
  router.use(headers);
  router.use('/api', api);
  router.use(express.static(PAGE)); // adds the last slash to the address by itself; holds no call data
  return router;
}

module.exports = { createRouter };
