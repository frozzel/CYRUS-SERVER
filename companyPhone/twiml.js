// What we tell Twilio to do with a call.
const { aloud } = require('./speech');
const { LINES } = require('./config');

const BASE = '/api/company-phone';
const VOICE = { ttsProvider: 'Google', voice: 'en-US-Chirp3-HD-Aoede' }; // the same voice as the restaurant demo
const HINTS = ['Arwin', 'Dennis', 'Cyrus Group Innovations', 'HubSpot', 'Salesforce', 'Shopify', 'WordPress', 'Stripe', 'Twilio', 'QuickBooks', 'CRM', 'AI', 'gmail', 'yahoo', 'outlook', 'icloud', 'dot com', 'underscore'].join(',');

const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const attrs = (o) => Object.entries(o).map(([k, v]) => ` ${k}="${xml(v)}"`).join('');
const respond = (inner = '') => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
const talk = (text) => `<Say voice="Polly.Joanna-Neural">${xml(aloud(text))}</Say>`;

const connect = (host) => respond(
  `<Connect${attrs({ action: `https://${host}${BASE}/ended` })}>` +
  `<ConversationRelay${attrs({ url: `wss://${host}${BASE}/relay`, ...VOICE, language: 'en-US', dtmfDetection: 'true', interruptible: 'any', hints: HINTS })}/></Connect>`);

// Rings your phone while the caller hears ringing. They are connected only after you press 1,
// so your voicemail can never take the call.
const ring = ({ host, to, seconds, callSid }) => respond(
  `<Dial${attrs({ timeout: seconds, answerOnBridge: 'true', action: `https://${host}${BASE}/after-ring` })}>` +
  `<Number${attrs({ url: `https://${host}${BASE}/screen?call=${callSid}` })}>${xml(to)}</Number></Dial>`);
const screen = ({ host, callSid }) => respond(
  `<Gather${attrs({ numDigits: 1, timeout: 6, action: `https://${host}${BASE}/screen?call=${callSid}` })}>${talk(LINES.screen)}</Gather><Hangup/>`);

const say = (text) => respond(`${talk(text)}<Hangup/>`);
const hangup = () => respond('<Hangup/>');
const nothing = () => respond();

module.exports = { BASE, connect, ring, screen, say, hangup, nothing };
