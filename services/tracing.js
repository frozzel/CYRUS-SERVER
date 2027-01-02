// Records Arwin's chat turns in Langfuse. Off unless both keys are set, and a
// problem here never reaches the visitor: the chat carries on without it.
const crypto = require('crypto');

let api = null; // { tracing, provider } once started
let failures = 0; // times Langfuse refused or could not be reached

/* ---- Personal details stay on this server ---- */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SPOKEN_EMAIL = /[A-Za-z0-9._%+-]+\s+at\s+[A-Za-z0-9-]+(?:\s*(?:\.|\sdot\s)\s*[A-Za-z]{2,})+/gi;
const PHONE = /(?<![\d$,.])(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
// On the phone people spell their email and read out their number.
const SPELLED = /\b[A-Za-z0-9](?:[\s,.-]+[A-Za-z0-9]\b){3,}/g;
const DIGIT = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
const SPOKEN_PHONE = new RegExp(`\\b${DIGIT}(?:[\\s,.-]+${DIGIT}\\b){6,}`, 'gi');
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const title = (word) => word[0].toUpperCase() + word.slice(1).toLowerCase();

function maskText(text, name) {
  let out = String(text).replace(EMAIL, '[email]').replace(SPOKEN_EMAIL, '[email]').replace(PHONE, '[phone]').replace(SPOKEN_PHONE, '[phone]').replace(SPELLED, '[spelled]');
  const words = String(name || '').trim().split(/\s+/).filter((w) => w.length > 1);
  if (words.length) {
    out = out.replace(new RegExp(`(?<!\\p{L})${words.map(escape).join('\\s+')}(?!\\p{L})`, 'giu'), '[name]');
    for (const word of words) out = out.replace(new RegExp(`(?<!\\p{L})(?:${escape(title(word))}|${escape(word.toUpperCase())})(?!\\p{L})`, 'gu'), '[name]');
  }
  return out;
}

// Works on text, lists and objects.
function mask(value, name) {
  if (typeof value === 'string') return maskText(value, name);
  if (Array.isArray(value)) return value.map((v) => mask(v, name));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v, name)]));
  return value;
}

const sessionOf = (id) => (id ? crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 16) : undefined);

/* ---- Starting and stopping ---- */
// Failed uploads are silent by default, so an empty project would go unnoticed.
function reportFailures() {
  const { diag, DiagLogLevel } = require('@opentelemetry/api');
  const quiet = () => {};
  diag.setLogger({
    error: (...args) => { failures += 1; if (failures === 1 || failures % 100 === 0) console.error(`Langfuse did not accept the traces (${failures} so far). Check the three LANGFUSE_ settings.`, String(args[0]).slice(0, 300)); },
    warn: quiet, info: quiet, debug: quiet, verbose: quiet
  }, { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true });
}

function start({ env = process.env, processor, environment } = {}) {
  if (api) return true;
  if (!processor && !(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY)) return false;
  try {
    const tracing = require('@langfuse/tracing');
    const { NodeTracerProvider } = require('@opentelemetry/sdk-trace-node');
    const { LangfuseSpanProcessor } = require('@langfuse/otel');
    reportFailures();
    const provider = new NodeTracerProvider({ spanProcessors: [processor || new LangfuseSpanProcessor({
      publicKey: env.LANGFUSE_PUBLIC_KEY, secretKey: env.LANGFUSE_SECRET_KEY, baseUrl: env.LANGFUSE_BASE_URL,
      environment: environment || env.LANGFUSE_TRACING_ENVIRONMENT || (env.NODE_ENV === 'production' ? 'production' : 'local'),
      mask: ({ data }) => mask(data), // a second net: names are masked before this
      mediaUploadEnabled: false
    })] });
    provider.register();
    tracing.setLangfuseTracerProvider(provider);
    api = { tracing, provider };
    console.log('Langfuse tracing is on');
    return true;
  } catch (err) {
    console.error('Langfuse tracing could not start:', err.message);
    return false;
  }
}

// Sends what is still waiting. Used when the server stops and at the end of a test run.
async function stop() {
  if (!api) return;
  const { provider, tracing } = api;
  api = null;
  try { await provider.shutdown(); } catch (err) { failures += 1; console.error('Langfuse did not accept the traces:', err.message, '- check the three LANGFUSE_ settings.'); }
  tracing.setLangfuseTracerProvider(null);
}

/* ---- One chat turn ---- */
const quietly = (run) => { try { return run(); } catch (err) { console.error('Langfuse tracing problem:', err.message); return undefined; } };

// Returns { step, end }. A step returns its own end(). All of it does nothing when tracing is off.
function startTurn({ question, conversationsId, name, model, tags }) {
  const off = { step: () => () => {}, end: () => {} };
  if (!api) return off;
  const { tracing } = api;
  const trace = { sessionId: sessionOf(conversationsId), traceName: 'arwin-chat', tags: tags || ['main-site'] };
  const within = (run) => tracing.propagateAttributes(trace, run);
  const turn = quietly(() => within(() => tracing.startObservation('arwin-chat', { input: mask(question, name), metadata: { model } }, { asType: 'agent' })));
  if (!turn) return off;
  const finish = (observation, { output, error, ...rest } = {}) => quietly(() => {
    observation.update({ output: mask(output, name), ...rest, ...(error && { level: 'ERROR', statusMessage: mask(String(error), name) }) }).end();
  });
  return {
    step(label, asType, { input, ...rest } = {}) {
      const observation = quietly(() => within(() => turn.startObservation(label, { input: mask(input, name), ...rest }, { asType })));
      return (result) => { if (observation) finish(observation, result); };
    },
    end: (result) => finish(turn, result)
  };
}

module.exports = { failures: () => failures, start, stop, startTurn, mask, sessionOf };
