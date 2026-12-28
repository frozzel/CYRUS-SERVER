// /api/phone. Off unless PHONE_ENABLED=true. Twilio's two routes need its signature;
// everything else needs the x-admin-key header.
const express = require('express');
const mongoose = require('mongoose');
const requireAdminKey = require('../middleware/requireAdminKey');
const { summarize } = require('../services/cart');
const { loadMenu } = require('../services/menu');
const { CHAT_MODEL } = require('../config/models');
const profile = require('./config');
const { mongoStore } = require('./store');
const { takeTurn, transcript } = require('./call');
const { settings, refusal, monthOf, digits } = require('./limits');
const { fromTwilio, publicHost } = require('./relay');
const twiml = require('./twiml');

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
    voice: call.voice,
    minutes: call.minutes,
    turns: call.turns.length,
    slowestTurnMs: Math.max(0, ...call.turns.map(t => t.ms)),
    modelCost: Number((((input - cached) * PRICE.input + cached * PRICE.cached + output * PRICE.output) / 1e6).toFixed(5))
  };
}

function createRouter({ store = mongoStore(), client, menu, now, token } = {}) {
  const router = express.Router();

  // ---- Twilio ----
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const twilioOnly = (req, res, next) => (fromTwilio(req, token, req.body || {}) ? next() : res.status(403).send('Forbidden'));

  // Someone called the number.
  router.post('/incoming', form, twilioOnly, async (req, res) => {
    res.type('text/xml');
    const { CallSid: callSid, From: callerId } = req.body;
    try {
      const limits = settings();
      const no = await refusal({ callerId, store, limits });
      if (no) {
        console.log(`Phone call not taken (${no})`);
        return res.send(twiml.say(twiml.MESSAGES[no]));
      }
      // Until a voice is picked, your own calls go through all of them in turn.
      const names = Object.keys(twiml.VOICES);
      const mine = limits.ownNumbers.includes(digits(callerId));
      const voice = twiml.VOICES[process.env.PHONE_VOICE] ? process.env.PHONE_VOICE : names[mine ? await store.callsEver(callerId) % names.length : 0];
      await store.noteCall(callSid, { callerId, voice });
      res.send(twiml.connect({ host: publicHost(req), voice }));
    } catch (err) {
      console.error('Phone incoming failed:', err.message);
      res.send(twiml.say(twiml.MESSAGES.trouble));
    }
  });

  // The conversation is over, on purpose or because the connection failed.
  router.post('/ended', form, twilioOnly, (req, res) => {
    const failed = req.body.SessionStatus === 'failed' || !!req.body.ErrorCode;
    if (failed) console.error('Phone session failed:', req.body.ErrorCode, req.body.ErrorMessage);
    res.type('text/xml').send(failed ? twiml.say(twiml.MESSAGES.trouble) : twiml.hangup());
  });

  // ---- Yours ----
  router.use(requireAdminKey);

  router.get('/health', async (req, res) => {
    let items = 0;
    try { items = (menu || await loadMenu(profile.restaurantId)).length; } catch { /* reported as 0 */ }
    const checks = {
      openaiKey: !!process.env.OPENAI_API_KEY,
      database: mongoose.connection.readyState === 1,
      menuItems: items,
      squareToken: !!process.env.SQUARE_ACCESS_TOKEN,
      twilioToken: !!(token || process.env.TWILIO_AUTH_TOKEN)
    };
    const limits = settings();
    const used = await store.monthMinutes(monthOf()).catch(() => null);
    res.json({
      ok: checks.openaiKey && checks.database && checks.twilioToken && items > 0, model: CHAT_MODEL, ...checks,
      sendsToSquare: process.env.POS_PROVIDER === 'square', voice: process.env.PHONE_VOICE || 'not picked yet',
      limits: { ...limits, ownNumbers: limits.ownNumbers.length }, minutesUsedThisMonth: used
    });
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

  router.get('/orders', async (req, res) => {
    try {
      const orders = await store.recentOrders();
      res.json(orders.map(o => ({ callSid: o.callSid, status: o.status, customer: o.customer, pickupTime: o.pickupTime, totals: o.totals, pos: o.pos, lines: summarize(o.cart, profile.taxRate).lines })));
    } catch (err) {
      res.status(500).json({ error: 'Orders lookup failed', details: err.message });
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

module.exports = { createRouter, view };
