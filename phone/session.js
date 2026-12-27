// One live call: takes what Twilio hears, one turn at a time, and sends back what to say.
const { takeTurn, cutShort } = require('./call');

const FILLER_MS = 2500;
const LINES = {
  filler: 'One second.',
  back: 'Sorry, I lost you for a second there. Go ahead.',
  trouble: "Sorry, I'm having a little trouble hearing you. Could you say that again?",
  giveUp: "I'm sorry, our phone system is having trouble. Please try us again in a few minutes."
};

// send(message): a message for Twilio. options: { store, menu, client, now } for takeTurn.
function createSession({ send, options, onTurn, fillerMs = FILLER_MS }) {
  let callSid = null, callerId = null, closed = false, failures = 0, keypad = '';
  let running = null; // the turn being worked on
  let chain = Promise.resolve(); // everything that touches the saved call waits its turn here

  // Each piece is complete by itself, so Twilio starts speaking it right away.
  const speak = text => { if (!closed) send({ type: 'text', token: text, last: true }); };
  const later = job => (chain = chain.then(job).catch(err => console.error('Phone session:', err.message)));

  async function runTurn(turn) {
    if (closed || turn.stop.signal.aborted) return;
    running = turn;
    const started = Date.now();
    const filler = setTimeout(() => { if (!turn.spoke && !turn.muted) speak(LINES.filler); }, fillerMs);
    try {
      const out = await takeTurn({
        ...options, callSid, callerId, text: turn.text, signal: turn.stop.signal,
        onCommit: () => { turn.committed = true; },
        onText: sentence => {
          if (turn.stop.signal.aborted || turn.muted) return;
          turn.firstMs ??= Date.now() - started;
          turn.spoke = true;
          speak(sentence);
        }
      });
      failures = 0;
      if (turn.heard !== undefined) await cutShort({ callSid, heard: turn.heard, store: options.store });
      onTurn?.({ text: turn.text, reply: out.reply, firstMs: turn.firstMs, call: out.call });
    } catch (err) {
      if (turn.stop.signal.aborted) return; // the caller kept talking; the next turn covers it
      console.error('Phone turn failed:', err.message);
      if (++failures < 2) speak(LINES.trouble);
      else {
        speak(LINES.giveUp);
        send({ type: 'end', handoffData: JSON.stringify({ reason: 'error' }) });
      }
      onTurn?.({ text: turn.text, error: err });
    } finally {
      clearTimeout(filler);
      running = null;
    }
  }

  let waiting = null; // a turn that hasn't started yet

  function heardCaller(text) {
    if (!text.trim() || !callSid) return;
    if (waiting) { waiting.text += ` ${text}`; return; }
    // Still thinking about the last thing they said? Start over with both parts together,
    // the way a person would, unless Arwin already answered or the order is going in.
    if (running && !running.spoke && !running.committed) {
      running.stop.abort();
      text = `${running.text} ${text}`;
    }
    const turn = waiting = { text, stop: new AbortController(), spoke: false, committed: false, muted: false };
    later(() => { waiting = null; return runTurn(turn); });
  }

  return {
    async message(m) {
      if (m.type === 'setup') {
        callSid = String(m.callSid || '').slice(0, 64);
        callerId = m.from || null;
        return later(async () => {
          if (await options.store.getCall(callSid)) return speak(LINES.back); // Twilio reconnected
          await takeTurn({ ...options, callSid, callerId, onText: speak });
        });
      }
      if (m.type === 'prompt' && m.last !== false) return heardCaller(String(m.voicePrompt || ''));
      if (m.type === 'interrupt') {
        const heard = String(m.utteranceUntilInterrupt || '');
        if (running?.spoke) { running.muted = true; running.heard = heard; return; }
        if (!running) return later(() => cutShort({ callSid, heard, store: options.store }));
        return;
      }
      if (m.type === 'dtmf' && /^\d$/.test(m.digit)) { // phone number typed on the keypad
        keypad += m.digit;
        if (keypad.length === 10) { heardCaller(`My number is ${keypad}`); keypad = ''; }
        return;
      }
      if (m.type === 'error') console.error('Twilio relay error:', m.description);
    },
    close() { closed = true; running?.stop.abort(); return chain; },
    idle: () => chain
  };
}

module.exports = { createSession, LINES };
