// The WebSocket Twilio ConversationRelay connects to: wss://<your server>/api/phone/relay
// Twilio does the listening and talking; only text goes back and forth.
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { createSession } = require('./session');

const PATH = '/api/phone/relay';
const PING_MS = 20000; // keeps quiet stretches of a call from being cut off by the host

const sign = (token, url) => crypto.createHmac('sha1', token).update(url).digest('base64');

// Twilio signs the address it was given. Only someone with the auth token can do that.
function fromTwilio(req, token = process.env.TWILIO_AUTH_TOKEN) {
  const given = Buffer.from(String(req.headers['x-twilio-signature'] || ''));
  if (!token || !given.length) return false;
  const host = process.env.PHONE_PUBLIC_HOST || req.headers.host;
  return ['wss', 'https', 'ws'].some(scheme => {
    const expected = Buffer.from(sign(token, `${scheme}://${host}${req.url}`));
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  });
}

function attach(server, { store, menu, client, now, token, onTurn, fillerMs } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const options = { store: store || require('./store').mongoStore(), menu, client, now };

  server.on('upgrade', (req, socket, head) => {
    const refuse = status => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.on('error', () => {});
    if (req.url.split('?')[0] !== PATH) return refuse('404 Not Found');
    if (!fromTwilio(req, token)) return refuse('403 Forbidden');
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    const session = createSession({ options, onTurn, fillerMs, send: m => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); } });
    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, PING_MS);
    ws.on('pong', () => { alive = true; });
    ws.on('message', data => {
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m && typeof m === 'object') session.message(m);
    });
    ws.on('error', err => console.error('Phone socket:', err.message));
    ws.on('close', () => { clearInterval(ping); session.close(); });
  });
  return wss;
}

module.exports = { attach, sign, PATH };
