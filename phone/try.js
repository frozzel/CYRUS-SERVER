// Type a phone call in the terminal: node phone/try.js   (add --no-caller-id for a blocked number)
// Uses your OPENAI_API_KEY. Saves nothing and sends nothing to Square or Twilio.
require('dotenv').config({ quiet: true });
const readline = require('node:readline');
const menu = require('../data/harbor-menu.json');
const { memoryStore } = require('./store');
const { takeTurn } = require('./call');

(async () => {
  const store = memoryStore();
  const call = { callSid: 'try', callerId: process.argv.includes('--no-caller-id') ? null : '+14045550123', store, menu };
  console.log('Type what the caller says. Type "bye" to hang up.\n');
  console.log(`Arwin: ${(await takeTurn(call)).reply}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'You:   ' });
  rl.prompt();
  for await (const line of rl) { // ends cleanly on Ctrl+C or Ctrl+D
    const text = line.trim();
    if (text.toLowerCase() === 'bye') break;
    if (text) {
      try {
        const out = await takeTurn({ ...call, text });
        const turn = out.call.turns.at(-1);
        for (const t of turn.tools) console.log(`       [${t.name} ${t.ok ? 'ok' : 'refused: ' + t.error}]`);
        console.log(`Arwin: ${out.reply}  (${turn.ms} ms)`);
      } catch (err) {
        console.error('Turn failed:', err.message);
      }
    }
    rl.prompt();
  }
  rl.close();
  console.log('\nCall ended.');
})();
