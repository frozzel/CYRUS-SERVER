// /api/phone. Off unless PHONE_ENABLED=true. These Stage 1 routes are for testing by
// text and all need the x-admin-key header.
const express = require('express');
const mongoose = require('mongoose');
const requireAdminKey = require('../middleware/requireAdminKey');
const { summarize } = require('../services/cart');
const { loadMenu } = require('../services/menu');
const { CHAT_MODEL } = require('../config/models');
const profile = require('./config');
const { mongoStore } = require('./store');
const { takeTurn, transcript } = require('./call');

const PRICE = { input: 0.10, cached: 0.01, output: 0.50 }; // gpt-6-luna, dollars per million tokens
const validId = id => typeof id === 'string' && /^[\w-]{3,64}$/.test(id);

function view(call) {
  const sum = k => call.turns.reduce((n, t) => n + (t.usage?.[k] || 0), 0);
  const input = sum('input'), cached = sum('cached'), output = sum('output');
  return {
    callSid: call.callSid,
    status: call.state.status,
    customer: call.state.customer,
    message: call.state.message,
    pickupTime: call.state.pickupTime,
    order: summarize(call.state.cart, profile.taxRate),
    turns: call.turns.length,
    slowestTurnMs: Math.max(0, ...call.turns.map(t => t.ms)),
    modelCost: Number((((input - cached) * PRICE.input + cached * PRICE.cached + output * PRICE.output) / 1e6).toFixed(5))
  };
}

function createRouter({ store = mongoStore(), client, menu, now } = {}) {
  const router = express.Router();
  router.use(requireAdminKey);

  router.get('/health', async (req, res) => {
    let items = 0;
    try { items = (menu || await loadMenu(profile.restaurantId)).length; } catch { /* reported as 0 */ }
    const checks = {
      openaiKey: !!process.env.OPENAI_API_KEY,
      database: mongoose.connection.readyState === 1,
      menuItems: items,
      squareToken: !!process.env.SQUARE_ACCESS_TOKEN,
      twilioToken: !!process.env.TWILIO_AUTH_TOKEN // not needed until Stage 2
    };
    res.json({ ok: checks.openaiKey && checks.database && items > 0, model: CHAT_MODEL, ...checks });
  });

  // { callSid, text, callerId? }  Leave text out to start the call and hear the greeting.
  router.post('/simulate', async (req, res) => {
    const { callSid, text, callerId } = req.body || {};
    if (!validId(callSid)) return res.status(400).json({ error: 'callSid is required: 3 to 64 letters, numbers, - or _' });
    try {
      const out = await takeTurn({ callSid, callerId, text, store, client, menu, now });
      const last = text ? out.call.turns.at(-1) : null;
      res.json({ reply: out.reply, ms: last?.ms, tools: last?.tools, ...view(out.call) });
    } catch (err) {
      console.error('Phone simulate failed:', err);
      res.status(500).json({ error: 'Phone turn failed', details: err.message });
    }
  });

  router.get('/calls/:callSid', async (req, res) => {
    if (!validId(req.params.callSid)) return res.status(400).json({ error: 'Bad callSid' });
    try {
      const call = await store.getCall(req.params.callSid);
      if (!call) return res.status(404).json({ error: 'No such call. Calls are deleted after 7 days.' });
      res.json({ ...view(call), transcript: transcript(call), turnLog: call.turns });
    } catch (err) {
      res.status(500).json({ error: 'Call lookup failed', details: err.message });
    }
  });

  return router;
}

module.exports = { createRouter };
