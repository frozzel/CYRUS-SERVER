// Live check of the OpenAI models in config/models.js, using your .env key.
// Run on your machine: node scripts/check-models.js
// 1) plain chat (Arwin), 2) a real tool-calling order turn (tavern demo),
// 3) transcription of one of the speech-*.mp3 files in public/ (if any).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const OpenAI = require('openai');
const { CHAT_MODEL, SUMMARY_MODEL, TRANSCRIBE_MODEL, REASONING_EFFORT } = require('../config/models');
const { runOrderTurn } = require('../services/orderAgent');
const { newOrderState } = require('../services/orderTools');
const menu = require('../data/harbor-menu.json');

(async () => {
  const openai = new OpenAI();
  console.log('Models:', { CHAT_MODEL, SUMMARY_MODEL, TRANSCRIBE_MODEL, REASONING_EFFORT });

  let t = Date.now();
  const chat = await openai.chat.completions.create({
    model: CHAT_MODEL, reasoning_effort: REASONING_EFFORT,
    messages: [{ role: 'system', content: 'You are Arwin. Reply in one short sentence.' }, { role: 'user', content: 'What does Cyrus Group do?' }]
  });
  console.log(`1) Chat OK (${Date.now() - t} ms):`, chat.choices[0].message.content);

  t = Date.now();
  const out = await runOrderTurn({
    messages: [{ role: 'system', content: 'You are Arwin, takeout host for Harbor Street Tavern. Use the tools.' }, { role: 'user', content: 'A harbor salad with grilled salmon please.' }],
    state: newOrderState(), menu, taxRate: 0.07
  });
  const lines = out.state.cart.lines.map(l => `${l.qty} x ${l.name} [${l.modifiers.map(m => m.name).join(', ')}]`);
  console.log(`2) Tool calling OK (${Date.now() - t} ms): tools used: ${out.toolLog.map(x => x.name).join(', ') || 'none'}; cart: ${lines.join('; ') || 'empty'}`);
  console.log('   Reply:', out.reply);

  const pub = path.join(__dirname, '..', 'public');
  const mp3 = fs.existsSync(pub) && fs.readdirSync(pub).find(f => /^speech-.*\.mp3$/.test(f));
  if (mp3) {
    t = Date.now();
    const tr = await openai.audio.transcriptions.create({ file: fs.createReadStream(path.join(pub, mp3)), model: TRANSCRIBE_MODEL });
    console.log(`3) Transcription OK (${Date.now() - t} ms):`, tr.text);
  } else {
    console.log('3) Transcription skipped (no public/speech-*.mp3 to test with).');
  }
})().catch(e => { console.error('FAILED:', e.status || '', e.message); process.exit(1); });
