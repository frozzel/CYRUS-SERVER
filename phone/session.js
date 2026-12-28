// One live call: takes what Twilio hears, one turn at a time, and sends back what to say.
const { takeTurn, cutShort } = require('./call');
const { aloud } = require('./speech');
const { monthOf } = require('./limits');

const FILLER_MS = 2500;
const QUIET_MS = 10000; // silence after she finishes talking
const MS_PER_LETTER = 65; // about how long speech takes
const LINES = {
  filler: 'One second.',
  back: 'Sorry, I lost you for a second there. Go ahead.',
  trouble: "Sorry, I'm having a little trouble hearing you. Could you say that again?",
  stillThere: 'Are you still there?',
  bye: "I'll let you go for now. Thanks for calling Harbor Street Tavern!",
  almostUp: 'Just so you know, we only have a little time left on this call.',
  timeUp: "I'm so sorry, but that's all the time I have on this call. Feel free to call back any time. Thanks for calling Harbor Street Tavern!",
  timeUpUnplaced: "I'm so sorry, but we're out of time on this call, and your order hasn't gone in yet. Please call right back and we'll get it started again. Thanks for calling Harbor Street Tavern!",
  timeUpPlaced: "That's all the time I have on this call, but your order is in. Thanks for calling Harbor Street Tavern, and we'll see you soon!",
  giveUp: "I'm sorry, our phone system is having trouble. Please try us again in a few minutes."
};

// send(message): a message for Twilio. options: { store, menu, client, now } for takeTurn.
function createSession({ send, options, onTurn, fillerMs = FILLER_MS, quietMs = QUIET_MS, letterMs = MS_PER_LETTER, callMinutes = 5, graceMs = 30000, pauseMs = 6000 }) {
  let callSid = null, callerId = null, closed = false, failures = 0, keypad = '';
  let startedAt = null, doneTalkingAt = 0, silences = 0, orderPlaced = false, ending = false;
  let quiet, goodbye, almostUp, timeUp, lastCall;
  let warn = false, overtime = false, itemsWaiting = false;
  let running = null; // the turn being worked on
  let waiting = null; // a turn that hasn't started yet
  let chain = Promise.resolve(); // everything that touches the saved call waits its turn here

  // Each piece is complete by itself, so Twilio starts speaking it right away.
  const speak = text => {
    if (closed || ending) return;
    const words = aloud(text);
    send({ type: 'text', token: words, last: true });
    doneTalkingAt = Math.max(Date.now(), doneTalkingAt) + words.length * letterMs;
    listen();
  };

  // Say a last line, give Twilio time to finish speaking it, then hang up.
  function finish(line, reason) {
    if (closed || ending) return;
    if (line) speak(line);
    ending = true;
    clearTimeout(quiet);
    const wait = Math.max(0, doneTalkingAt - Date.now());
    goodbye = setTimeout(() => { if (!closed) send({ type: 'end', handoffData: JSON.stringify({ reason }) }); }, wait);
    goodbye.unref();
  }

  const outOfTime = () => finish(orderPlaced ? LINES.timeUpPlaced : itemsWaiting ? LINES.timeUpUnplaced : LINES.timeUp, 'time');

  // The heads-up comes just before her next answer. At the limit she finishes the exchange she
  // is in, and gets up to graceMs more if she just asked something, like "Is that right?".
  function startClock() {
    if (timeUp) return;
    const total = callMinutes * 60000;
    almostUp = setTimeout(() => { warn = true; }, total - Math.min(45000, total / 3));
    timeUp = setTimeout(() => {
      overtime = true;
      // Queued behind any turn in progress, so an order going in is never talked over.
      lastCall = setTimeout(() => later(outOfTime), graceMs);
      lastCall.unref();
      if (!running && !waiting) listen();
    }, total);
    almostUp.unref();
    timeUp.unref();
  }

  // Nobody talking: check once, then hang up. After an order is placed, just hang up.
  function listen() {
    clearTimeout(quiet);
    if (closed || ending) return;
    quiet = setTimeout(() => {
      if (running || waiting) return listen();
      if (overtime) return outOfTime();
      if (orderPlaced) return finish(null, 'done');
      if (++silences >= 2) return finish(LINES.bye, 'silence');
      speak(LINES.stillThere);
    }, Math.max(0, doneTalkingAt - Date.now()) + (overtime ? Math.min(pauseMs, quietMs) : quietMs));
    quiet.unref(); // these timers never keep the server running by themselves
  }
  // The heads-up isn't part of the saved conversation, so leave it out of what the caller heard.
  const withoutWarning = heard => {
    const line = aloud(LINES.almostUp);
    return heard.startsWith(line) ? heard.slice(line.length).trim() : line.startsWith(heard) ? '' : heard;
  };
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
          if (warn) { warn = false; speak(LINES.almostUp); }
          speak(sentence);
        }
      });
      failures = 0;
      orderPlaced = out.call.state.status === 'confirmed';
      itemsWaiting = !orderPlaced && !!out.call.state.cart?.lines?.length;
      if (turn.heard !== undefined) await cutShort({ callSid, heard: withoutWarning(turn.heard), store: options.store });
      if (overtime && !waiting && !/\?\s*$/.test(out.reply)) outOfTime();
      onTurn?.({ text: turn.text, reply: out.reply, firstMs: turn.firstMs, call: out.call });
    } catch (err) {
      if (turn.stop.signal.aborted) return; // the caller kept talking; the next turn covers it
      console.error('Phone turn failed:', err.message);
      if (++failures < 2) speak(LINES.trouble);
      else finish(LINES.giveUp, 'error');
      onTurn?.({ text: turn.text, error: err });
    } finally {
      clearTimeout(filler);
      running = null;
    }
  }

  function heardCaller(text) {
    if (!text.trim() || !callSid || ending) return;
    silences = 0;
    doneTalkingAt = Date.now();
    clearTimeout(quiet);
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
        startedAt ??= Date.now();
        startClock();
        return later(async () => {
          if (await options.store.getCall(callSid)) return speak(LINES.back); // Twilio reconnected
          await takeTurn({ ...options, callSid, callerId, onText: speak });
        });
      }
      if (m.type === 'prompt' && m.last !== false) return heardCaller(String(m.voicePrompt || ''));
      if (m.type === 'interrupt') {
        const heard = String(m.utteranceUntilInterrupt || '');
        doneTalkingAt = Date.now();
        listen();
        if (running?.spoke) { running.muted = true; running.heard = heard; return; }
        if (!running) return later(() => cutShort({ callSid, heard: withoutWarning(heard), store: options.store }));
        return;
      }
      if (m.type === 'dtmf' && /^\d$/.test(m.digit)) { // phone number typed on the keypad
        keypad += m.digit;
        if (keypad.length === 10) { heardCaller(`My number is ${keypad}`); keypad = ''; }
        return;
      }
      if (m.type === 'error') console.error('Twilio relay error:', m.description);
    },
    close() {
      if (closed) return chain;
      closed = true;
      [quiet, goodbye, almostUp, timeUp, lastCall].forEach(clearTimeout);
      if (running && !running.committed) running.stop.abort();
      // Twilio bills whole minutes, so count them the same way.
      const minutes = startedAt && Math.max(1, Math.ceil((Date.now() - startedAt) / 60000));
      return minutes ? later(() => options.store.addMinutes(callSid, minutes, monthOf())) : chain;
    },
    idle: () => chain
  };
}

module.exports = { createSession, LINES };
