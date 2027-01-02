// The WebSocket Twilio ConversationRelay connects to: wss://<your server>/api/company-phone/relay
// Twilio does the listening and talking; only text goes back and forth.
const { WebSocketServer } = require('ws');
const { fromTwilio } = require('../phone/relay');
const Conversation = require('../models/conversations');
const { createSession } = require('./session');
const { createBrain } = require('./brain');
const { finishCall } = require('./finish');
const { settings, callerNumber } = require('./config');
const { BASE } = require('./twiml');

const PATH = `${BASE}/relay`;
const PING_MS = 20000; // keeps quiet stretches of a call from being cut off by the host

function newConversation(callSid, from) {
  const phone = callerNumber(from);
  return new Conversation({ conversationsId: `phone-${callSid}`, channel: 'phone', messages: [], ...(phone && { contact: { phone } }) });
}

// The restaurant line refuses every address but its own, so this one has to look first and
// pass on what isn't for it. Attach it after the restaurant line.
function attach(server, { store = require('./store').mongoStore(), token, brainOptions, finish = finishCall, sessionOptions } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const others = server.listeners('upgrade');
  server.removeAllListeners('upgrade');
  server.on('upgrade', (req, socket, head) => {
    if (req.url.split('?')[0] === PATH) {
      socket.on('error', () => {});
      if (!fromTwilio(req, token)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
    }
    if (others.length) return others.forEach((listener) => listener.call(server, req, socket, head));
    return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });

  wss.on('connection', (ws) => {
    let callSid = null;
    const session = createSession({
      callMinutes: settings().callMinutes, ...sessionOptions,
      send: (m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); },
      open: async (setup) => {
        callSid = String(setup.callSid || '').slice(0, 64);
        return createBrain({ conv: newConversation(callSid, setup.from), callerId: callerNumber(setup.from), ...brainOptions });
      },
      done: (result) => finish({ callSid, store, ...result })
    });
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      return ws.ping();
    }, PING_MS);
    ws.on('pong', () => { alive = true; });
    ws.on('message', (data) => {
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m && typeof m === 'object') session.message(m).catch?.((err) => console.error('Company call:', err.message));
    });
    ws.on('error', (err) => console.error('Company phone socket:', err.message));
    ws.on('close', () => { clearInterval(ping); session.close().catch((err) => console.error('Company call could not be finished:', err.message)); });
  });
  return wss;
}

module.exports = { attach, newConversation, PATH };
