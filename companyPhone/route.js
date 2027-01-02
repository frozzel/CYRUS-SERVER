// /api/company-phone. Off unless COMPANY_PHONE_ENABLED=true. Twilio's routes need its signature;
// /health needs the x-admin-key header.
const express = require('express');
const mongoose = require('mongoose');
const requireAdminKey = require('../middleware/requireAdminKey');
const { fromTwilio, publicHost } = require('../phone/relay');
const booking = require('../services/booking');
const hubspot = require('../services/hubspot');
const { settings, officeOpen, callerNumber, monthOf, LINES } = require('./config');
const twiml = require('./twiml');

const validSid = (id) => typeof id === 'string' && /^CA[\w-]{1,62}$/.test(id);

// Why Arwin should not take this call, or null.
async function refusal({ callerId, store, limits, now }) {
  if (limits.paused) return 'paused';
  if (await store.monthMinutes(monthOf(now)) >= limits.monthMinutes) return 'month limit';
  if (callerId && !limits.ownNumbers.includes(callerId) && await store.callsToday(callerId, now) > limits.callsPerDay) return 'caller limit'; // this call is counted already
  return null;
}

function createRouter({ store = require('./store').mongoStore(), token, clock = () => new Date() } = {}) {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: '20kb' });
  const twilioOnly = (req, res, next) => (fromTwilio(req, token, req.body || {}) ? next() : res.status(403).send('Forbidden'));
  const reply = (run) => async (req, res) => {
    res.type('text/xml');
    try { res.send(await run(req)); } catch (err) {
      console.error('Company phone failed:', err.message);
      res.send(twiml.say(LINES.unavailable));
    }
  };

  async function toArwin(req) {
    const now = clock();
    const no = await refusal({ callerId: callerNumber(req.body.From), store, limits: settings(), now });
    if (!no) return twiml.connect(publicHost(req));
    console.warn(`Company call not taken by Arwin (${no})`);
    return twiml.say(LINES.unavailable);
  }

  // Someone called the number.
  router.post('/incoming', form, twilioOnly, reply(async (req) => {
    const { CallSid: callSid, From: from } = req.body;
    if (!validSid(callSid)) return twiml.hangup();
    const now = clock(), limits = settings();
    await store.start(callSid, { callerId: callerNumber(from) || undefined, month: monthOf(now) });
    if (limits.ringTo && officeOpen(now)) return twiml.ring({ host: publicHost(req), to: limits.ringTo, seconds: limits.ringSeconds, callSid });
    return toArwin(req);
  }));

  // Your phone was answered. Voicemail can't press 1.
  router.post('/screen', form, twilioOnly, reply(async (req) => {
    const callSid = req.query.call;
    if (!validSid(callSid)) return twiml.hangup();
    if (req.body.Digits === undefined) return twiml.screen({ host: publicHost(req), callSid });
    if (req.body.Digits !== '1') return twiml.hangup();
    await store.update(callSid, { takenByYou: true }).catch((err) => console.error('Company call not marked as taken:', err.message));
    return twiml.nothing(); // connects the two of you
  }));

  // Your phone stopped ringing, or the two of you hung up.
  router.post('/after-ring', form, twilioOnly, reply(async (req) => {
    const call = await store.get(req.body.CallSid).catch(() => null);
    return call?.takenByYou ? twiml.hangup() : toArwin(req);
  }));

  // The conversation with Arwin is over, on purpose or because the connection failed.
  router.post('/ended', form, twilioOnly, reply(async (req) => {
    const failed = req.body.SessionStatus === 'failed' || Boolean(req.body.ErrorCode);
    if (failed) console.error('Company phone session failed:', req.body.ErrorCode, req.body.ErrorMessage);
    return failed ? twiml.say(LINES.giveUp) : twiml.hangup();
  }));

  router.get('/health', requireAdminKey, async (req, res) => {
    const limits = settings();
    const checks = { openaiKey: Boolean(process.env.OPENAI_API_KEY), database: mongoose.connection.readyState === 1, twilioToken: Boolean(token || process.env.TWILIO_AUTH_TOKEN), hubspot: hubspot.enabled(), email: Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS) };
    res.json({
      ok: Object.values(checks).every(Boolean), ...checks, booksCalls: booking.enabled(), officeOpen: officeOpen(clock()),
      ringsYouFirst: Boolean(limits.ringTo), limits: { ...limits, ringTo: undefined, ownNumbers: limits.ownNumbers.length },
      minutesUsedThisMonth: await store.monthMinutes(monthOf(clock())).catch(() => null)
    });
  });
  return router;
}

module.exports = { createRouter, refusal };
