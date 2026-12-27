// What we tell Twilio to do with a call.
const menu = require('../data/harbor-menu.json');

// Women's voices to choose from. Set PHONE_VOICE to one of these names.
const VOICES = {
  aoede: { ttsProvider: 'Google', voice: 'en-US-Chirp3-HD-Aoede' },
  rachel: { ttsProvider: 'ElevenLabs', voice: '21m00Tcm4TlvDq8ikWAM' },
  joanna: { ttsProvider: 'Amazon', voice: 'Joanna-Neural' }
};

const xml = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const attrs = o => Object.entries(o).map(([k, v]) => ` ${k}="${xml(v)}"`).join('');
const respond = inner => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

// Words Twilio should listen for.
const HINTS = ['Arwin', 'Harbor Street Tavern', ...new Set(menu.flatMap(m => [m.name.replace(/ \(.*/, ''), ...(m.modifierGroups || []).flatMap(g => g.options.map(o => o.name.replace(/^(Add|No) /, '')))]))].join(',');

const connect = ({ host, voice }) => respond(
  `<Connect${attrs({ action: `https://${host}/api/phone/ended` })}>` +
  `<ConversationRelay${attrs({ url: `wss://${host}/api/phone/relay`, ...VOICES[voice], language: 'en-US', dtmfDetection: 'true', interruptible: 'any', hints: HINTS })}/></Connect>`);

const say = text => respond(`<Say voice="Polly.Joanna-Neural">${xml(text)}</Say><Hangup/>`);
const hangup = () => respond('<Hangup/>');

const MESSAGES = {
  paused: 'Thanks for calling Harbor Street Tavern. Our phone line is resting right now, but you can order online at cyrus group innovations dot com, slash demo.',
  trouble: "Sorry, we're having trouble with our phone line. You can order online at cyrus group innovations dot com, slash demo."
};
MESSAGES.month = MESSAGES.caller = MESSAGES.paused;

module.exports = { VOICES, connect, say, hangup, MESSAGES };
