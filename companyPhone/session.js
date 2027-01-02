// One live call: takes what Twilio hears, one turn at a time, and sends back what to say.
const { aloud, unfinished, talkTime } = require('./speech');
const { LINES } = require('./config');

const MS_PER_LETTER = 65; // about how long speech takes
const HEARD_ENOUGH = 0.8; // how much of a read-back must be heard before a yes counts

// send(message): a message for Twilio. open(setup): gives the brain for this caller.
// done({ brain, minutes, spam, failed }): the call is over.
function createSession({ send, open, done, callMinutes = 10, fillerMs = 2000, busyMs = 6500, quietMs = 12000, spellingMs = 2000, letterMs = MS_PER_LETTER }) {
  let brain = null, startedAt = null, closed = false, running = false, failures = 0, failed = false, spam = false;
  let waiting = []; // what was heard and not answered yet
  let spoken = null; // her last answer: { words, asked }
  let doneTalkingAt = 0, silences = 0, keypad = '', overtime = false, lastReply = '';
  let quiet, goodbye = null, limit, settle;

  const speak = (text) => {
    if (closed) return '';
    const words = aloud(text);
    send({ type: 'text', token: words, last: true });
    spoken = null; // an interruption is about this line now
    doneTalkingAt = Math.max(Date.now(), doneTalkingAt) + talkTime(words, letterMs);
    return words;
  };

  // Gives Twilio time to finish the last sentence, then hangs up. Talking again keeps the line open.
  function hangUp(reason) {
    clearTimeout(quiet);
    clearTimeout(goodbye);
    goodbye = setTimeout(() => { if (!closed) send({ type: 'end', handoffData: JSON.stringify({ reason }) }); }, Math.max(0, doneTalkingAt - Date.now()) + 500);
    goodbye.unref();
  }
  const finish = (line, reason) => { overtime = true; speak(line); hangUp(reason); };
  const outOfTime = () => finish(brain?.conv.contact?.phone || brain?.conv.contact?.email ? LINES.timeUp : LINES.timeUpNoNumber, 'time');

  // Nobody talking: ask once, then hang up.
  function listen() {
    clearTimeout(quiet);
    if (closed || overtime) return;
    quiet = setTimeout(() => {
      if (running || waiting.length) return listen();
      silences += 1;
      if (silences >= 2) return finish(LINES.bye, 'silence');
      speak(LINES.stillThere);
      listen();
    }, Math.max(0, doneTalkingAt - Date.now()) + quietMs);
    quiet.unref();
  }

  // Answers what is waiting, until nothing is. Whatever they add while she thinks goes in the next turn.
  async function work() {
    if (running || closed || !brain) return;
    running = true;
    try {
      while (waiting.length && !closed && !overtime) {
        const text = waiting.splice(0).join(' ');
        let silent = false;
        const say = (line) => () => { if (!silent && !waiting.length && !overtime) speak(line); };
        const filler = setTimeout(say(LINES.filler), fillerMs);
        const busy = setTimeout(say(LINES.stillBusy), busyMs);
        let out;
        try {
          out = await brain.turn(text);
        } catch (err) {
          console.error('Company call turn failed:', err.response?.status || err.message);
          failures += 1;
          if (failures >= 2) { failed = true; finish(LINES.giveUp, 'error'); return; }
          speak(LINES.trouble);
          continue;
        } finally { silent = true; clearTimeout(filler); clearTimeout(busy); }
        failures = 0;
        if (closed) { if (out.mustSay) await brain.said(out.reply); return; }
        // They kept talking, so this answer is out of date. What was booked must still be said.
        if (waiting.length && !out.mustSay) { brain.unheard(); continue; }
        lastReply = out.reply;
        // Time ran out while she was thinking: only a booking is still worth saying.
        if (overtime && !out.mustSay) return;
        const words = speak(out.reply);
        spoken = { words, asked: out.asked };
        await brain.said(out.reply);
        if (overtime) { hangUp('time'); return; }
        if (out.ending === 'spam') spam = true;
        if (out.ending && !waiting.length) { hangUp(out.ending); return; }
      }
    } finally {
      running = false;
      if (!closed && !overtime && !goodbye) listen();
    }
  }

  function heard(text) {
    if (!text.trim() || overtime || closed) return;
    silences = 0;
    clearTimeout(quiet);
    clearTimeout(settle);
    if (goodbye) { clearTimeout(goodbye); goodbye = null; spam = false; } // they were not finished after all
    doneTalkingAt = Date.now();
    waiting.push(text.trim());
    // Spelling an email address takes breaths. Wait for the rest before answering.
    if (!running && unfinished(waiting.join(' '), lastReply)) { settle = setTimeout(work, spellingMs); settle.unref(); return; }
    work();
  }

  // Twilio reports the words that were spoken, sometimes only of the sentence that was cut off.
  async function interrupted(utterance) {
    doneTalkingAt = Date.now();
    if (running || !spoken || !brain) return;
    const words = String(utterance || '').trim();
    const start = spoken.words.indexOf(words.slice(0, 20));
    if (start < 0) return; // not her last answer, so nothing of it was cut off
    const end = start + words.length;
    const { words: all, asked } = spoken;
    if (end >= all.length * 0.95) return;
    spoken = null;
    await brain.cutOff(all.slice(0, end), asked && end < all.length * HEARD_ENOUGH);
  }

  return {
    async message(m) {
      if (m.type === 'setup') {
        if (brain) return;
        startedAt = Date.now();
        limit = setTimeout(() => { if (!closed) outOfTime(); }, callMinutes * 60000);
        limit.unref();
        try {
          const opened = await open(m);
          const greeting = await opened.greet();
          brain = opened;
          speak(greeting);
          listen();
          await work(); // anything said during the setup
        } catch (err) {
          console.error('Company call could not start:', err.message);
          failed = true;
          finish(LINES.giveUp, 'error');
        }
        return;
      }
      if (m.type === 'prompt' && m.last !== false) return heard(String(m.voicePrompt || ''));
      if (m.type === 'interrupt') return interrupted(m.utteranceUntilInterrupt);
      if (m.type === 'dtmf' && /^\d$/.test(m.digit)) { // a phone number on the keypad
        keypad += m.digit;
        if (keypad.length === 10) { heard(`My number is ${keypad}`); keypad = ''; }
        return;
      }
      if (m.type === 'error') console.error('Twilio relay error:', m.description);
    },
    async close() {
      if (closed) return;
      closed = true;
      [quiet, goodbye, limit, settle].forEach(clearTimeout);
      while (running) await new Promise((r) => { setTimeout(r, 50); }); // a booking in progress finishes first
      const minutes = startedAt ? Math.max(1, Math.ceil((Date.now() - startedAt) / 60000)) : 0; // whole minutes, like the bill
      await done({ brain, minutes, spam, failed });
    }
  };
}

module.exports = { createSession };
