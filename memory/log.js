// Console logs for the job memory module, so you can watch what it does.
//
//   MEMORY_LOG=off     nothing
//   MEMORY_LOG=info    what happened, with counts and ids only (default)
//   MEMORY_LOG=debug   also who and what: names, companies, summaries
//
// Use debug on your Mac. Leave info on the live server, so personal details
// stay out of DigitalOcean's logs. Secrets are masked at every level.
const LEVELS = { off: 0, info: 1, debug: 2 };
const ICONS = { ok: '✅', step: '▶️ ', skip: '⏭️ ', warn: '⚠️ ', fail: '❌', detail: '   ·' };

const currentLevel = () => LEVELS[String(process.env.MEMORY_LOG || 'info').toLowerCase()] ?? LEVELS.info;

function mask(value) {
  return String(value)
    .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]*@/gi, '$1***@')
    .replace(/\b(bearer)\s+[^\s"',]+/gi, '$1 ***')
    .replace(/([\w.+-])[\w.+-]*@([\w-]+\.[\w.-]+)/g, '$1***@$2');
}

function format(fields = {}) {
  return Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      const text = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${k}=${mask(text)}`;
    })
    .join('  ');
}

function write(level, icon, message, fields) {
  if (currentLevel() < LEVELS[level]) return;
  const time = new Date().toLocaleTimeString('en-US', { hour12: false, timeZone: 'America/New_York' });
  const extra = format(fields);
  console.log(`${time} [memory] ${ICONS[icon]} ${mask(message)}${extra ? `  ${extra}` : ''}`);
}

module.exports = {
  step: (message, fields) => write('info', 'step', message, fields),
  ok: (message, fields) => write('info', 'ok', message, fields),
  skip: (message, fields) => write('info', 'skip', message, fields),
  warn: (message, fields) => write('info', 'warn', message, fields),
  fail: (message, fields) => write('info', 'fail', message, fields),
  detail: (message, fields) => write('debug', 'detail', message, fields), // names and summaries go here
  mask
};
