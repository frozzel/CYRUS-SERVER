// Adds job memory to the Claude desktop app on this Mac:  npm run memory:connect
// Quit the app first. Keeps a backup and leaves every other setting alone.
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = process.env.CLAUDE_CONFIG || path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
const NAME = 'job-memory';
const entry = { command: process.execPath, args: [path.join(__dirname, '..', 'mcp', 'stdio.js')] };

try {
  const exists = fs.existsSync(FILE);
  if (!exists && !fs.existsSync(path.dirname(FILE))) throw new Error(`The Claude desktop app's settings folder isn't here: ${path.dirname(FILE)}`);
  let config = {};
  if (exists) {
    const before = fs.readFileSync(FILE, 'utf8');
    try { config = before.trim() ? JSON.parse(before) : {}; } catch { throw new Error('The settings file is not valid JSON, so it was left alone.'); }
    fs.writeFileSync(`${FILE}.before-job-memory`, before, { mode: 0o600 });
  }
  const others = Object.keys(config.mcpServers || {}).filter((name) => name !== NAME);
  config.mcpServers = { ...config.mcpServers, [NAME]: entry };
  fs.writeFileSync(`${FILE}.new`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${FILE}.new`, FILE);
  console.log(`✅ ${NAME} added. Kept as they were: ${others.join(', ') || 'no other servers'}`);
  console.log('Now open the Claude desktop app.');
} catch (err) {
  console.log(`❌ ${err.message}`);
  process.exitCode = 1;
}
