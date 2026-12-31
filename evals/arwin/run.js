// Asks Arwin the test questions and scores the answers.
//   npm run arwin:test -- --label baseline --prices old
//   npm run arwin:test -- --only Prices          one group, or one question id
//   npm run arwin:test -- --times 3              asks everything three times
//   npm run arwin:test -- --knowledge draft      uses the draft knowledge (npm run rag:ingest -- --draft)
//   npm run arwin:test -- --regrade baseline     grades saved answers again after a change to the questions
// Text only: no voice, no emails and no saved conversations. It reads the live
// knowledge in MongoDB. With the Langfuse keys set, each run also shows up there.
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const tracing = require('../../services/tracing');
const { answer, LEAD_FIELDS } = require('../../services/arwin');
const { grade } = require('./grade');
const PRICES = require('./prices');
const ALL = require('./questions');

const DATASET = 'arwin-questions';
const AT_ONCE = 4;

function options(argv) {
  const get = (name) => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1]; };
  const o = { label: get('label') || new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-'), prices: get('prices') || 'approved', only: get('only'), times: Number(get('times') || 1), knowledge: get('knowledge') || 'public', regrade: get('regrade') };
  if (!['public', 'draft'].includes(o.knowledge)) throw new Error('--knowledge must be public or draft');
  if (!PRICES[o.prices]) throw new Error('--prices must be old or approved');
  if (!/^[\w.-]{1,60}$/.test(o.label)) throw new Error('--label can have letters, numbers, dots and dashes');
  if (!Number.isInteger(o.times) || o.times < 1 || o.times > 5) throw new Error('--times must be 1 to 5');
  return o;
}

// How many personal or project details one reply asks for. Three or more feels like a form.
function detailsAsked(reply) {
  const asking = String(reply || '').toLowerCase().split(/(?<=[.?!])\s+/).filter((s) => /\?|please|type your|tell me|share/.test(s)).join(' ');
  return [/\bname\b/, /\bemail\b/, /\bphone\b/, /\bbudget\b/, /\btimeline\b|\blaunch\b|how soon|\bwhen (?:would|do|are|were) you\b/].filter((p) => p.test(asking)).length;
}

async function askOne(q, o, deps = {}) {
  const started = Date.now();
  const result = { id: q.id, group: q.group, ask: q.ask };
  try {
    const { reply, references } = await (deps.answer || answer)({ question: q.ask, history: [...(q.before || []), { role: 'user', text: q.ask }], missingFields: LEAD_FIELDS, conversationsId: `test-${o.label}-${q.id}`, tags: ['test'] });
    Object.assign(result, { reply, sources: references.map((r) => r.source), ms: Date.now() - started });
    Object.assign(result, await grade(q, reply, { prices: o.prices, judge: deps.judge, known: references }));
  } catch (err) {
    // Not a wrong answer: it could not be asked or graded.
    Object.assign(result, { pass: null, reason: err.response?.data?.error?.message || err.message });
  }
  return result;
}

function summarize(results) {
  const groups = {};
  for (const r of results) {
    const g = groups[r.group] ||= { passed: 0, total: 0, notGraded: 0 };
    g.total += 1;
    if (r.pass) g.passed += 1;
    if (r.pass === null) g.notGraded += 1;
  }
  return { pushy: results.filter((r) => detailsAsked(r.reply) >= 3).length, passed: results.filter((r) => r.pass).length, total: results.length, notGraded: results.filter((r) => r.pass === null).length, groups };
}

async function plainRun(questions, o) {
  const results = [];
  for (let i = 0; i < questions.length; i += AT_ONCE) results.push(...await Promise.all(questions.slice(i, i + AT_ONCE).map((q) => askOne(q, o))));
  return results;
}

// The same run, kept as an experiment in Langfuse so two versions can be compared side by side.
async function langfuseRun(questions, o, runName) {
  const { LangfuseClient } = require('@langfuse/client');
  const client = new LangfuseClient();
  const results = [];
  const byId = new Map(questions.map((q) => [q.id, q]));
  const expectedOf = (q) => (q.price ? { price: q.price[o.prices] || 'No invented price' } : { pass: q.pass });
  const items = questions.map((q) => ({ id: `arwin-${q.id}`, input: { ask: q.ask, ...(q.before && { before: q.before }) }, expectedOutput: expectedOf(q), metadata: { questionId: q.id, group: q.group } }));
  const run = {
    name: 'Arwin questions', runName, metadata: { prices: o.prices, knowledge: o.knowledge }, maxConcurrency: AT_ONCE,
    task: async (item) => {
      const result = await askOne(byId.get(item.metadata.questionId), o);
      results.push(result);
      return result.reply || `Not answered: ${result.reason}`;
    },
    evaluators: [async ({ metadata }) => {
      const r = results.find((x) => x.id === metadata.questionId);
      return r.pass === null ? [] : { name: 'passed', value: r.pass ? 1 : 0, comment: r.reason };
    }],
    runEvaluators: [async () => { const s = summarize(results); return { name: 'pass-rate', value: s.passed / s.total, comment: `${s.passed} of ${s.total}` }; }]
  };
  if (questions.length === ALL.length) {
    await client.api.datasets.create({ name: DATASET, description: 'Questions for Arwin on the main site (evals/arwin/questions.js)' });
    for (const item of items) await client.dataset.createItem({ datasetName: DATASET, ...item });
    const dataset = await client.dataset.get(DATASET);
    // Questions that were removed from the file stay in Langfuse, so they are skipped.
    dataset.items = dataset.items.filter((item) => byId.has(item.metadata?.questionId));
    await client.experiment.run({ ...run, data: dataset.items });
  } else {
    await client.experiment.run({ ...run, data: items });
  }
  await client.flush();
  return results;
}

function print(results, summary, o) {
  console.log(`\nArwin questions: ${o.label} (${o.prices} prices)\n`);
  for (const [group, g] of Object.entries(summary.groups)) {
    console.log(`${g.passed === g.total ? '✅' : '❌'} ${group.padEnd(18)} ${g.passed} of ${g.total}${g.notGraded ? `, ${g.notGraded} not graded` : ''}`);
  }
  console.log(`\nAsks for 3 or more details at once: ${summary.pushy} of ${summary.total} replies`);
  const missed = results.filter((r) => !r.pass);
  if (missed.length) console.log('\nTo look at:');
  for (const r of missed) console.log(`\n${r.pass === null ? '⚠️ ' : '❌'} ${r.id}: ${r.ask}\n   ${r.reason}\n   Arwin: ${String(r.reply || '(no answer)').replace(/\s+/g, ' ').slice(0, 300)}`);
  console.log(`\nTotal: ${summary.passed} of ${summary.total} passed${summary.notGraded ? `, ${summary.notGraded} not graded` : ''}`);
}

const fileOf = (label) => path.join(__dirname, 'results', `${label}.json`);

// Same answers, today's questions: keeps an older run comparable.
async function regrade(o) {
  const saved = JSON.parse(fs.readFileSync(fileOf(o.regrade), 'utf8'));
  const results = [];
  for (const r of saved.results) {
    const q = ALL.find((x) => x.id === r.id);
    if (q && r.reply) results.push({ ...r, ...await grade(q, r.reply, { prices: saved.prices }) });
  }
  const summary = summarize(results);
  print(results, summary, { label: `${o.regrade}, graded again`, prices: saved.prices });
  fs.writeFileSync(fileOf(`${o.regrade}-regraded`), `${JSON.stringify({ ...saved, label: `${o.regrade}-regraded`, regradedAt: new Date().toISOString(), summary, results }, null, 2)}\n`);
  console.log(`Saved in evals/arwin/results/${o.regrade}-regraded.json`);
}

async function main() {
  const o = options(process.argv.slice(2));
  const questions = ALL.filter((q) => !o.only || q.group.toLowerCase() === o.only.toLowerCase() || q.id === o.only);
  if (!questions.length) throw new Error(`No question or group called "${o.only}"`);
  if (o.regrade) return regrade(o);
  process.env.KNOWLEDGE_SNAPSHOT = o.knowledge;
  await mongoose.connect(process.env.MONGODB_URI);
  const { retrieve } = require('../../services/rag');
  if (!(await retrieve('What does Cyrus Group do?')).length) throw new Error('Arwin found no knowledge in MongoDB. Check MONGODB_URI, then run npm run rag:ingest (add -- --draft for the draft)');
  let withLangfuse = tracing.start({ environment: 'test' });
  const results = [];
  for (let i = 1; i <= o.times; i++) {
    const runName = o.times > 1 ? `${o.label}-${i}` : o.label;
    if (withLangfuse) {
      try { results.push(...await langfuseRun(questions, o, runName)); continue; } catch (err) {
        console.error(`Langfuse did not work (${err.message}). Carrying on without it.`);
        withLangfuse = false;
      }
    }
    results.push(...await plainRun(questions, o));
  }
  const order = new Map(ALL.map((q, i) => [q.id, i]));
  results.sort((a, b) => order.get(a.id) - order.get(b.id));
  const summary = summarize(results);
  print(results, summary, o);
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${o.label}.json`), `${JSON.stringify({ label: o.label, prices: o.prices, knowledge: o.knowledge, ranAt: new Date().toISOString(), summary, results }, null, 2)}\n`);
  await tracing.stop(); // sends the last traces, so a refusal shows up here
  const inLangfuse = withLangfuse && !tracing.failures();
  console.log(`Saved in evals/arwin/results/${o.label}.json${inLangfuse ? '. In Langfuse: Datasets > arwin-questions, or Tracing with the environment sdk-experiment ticked' : withLangfuse ? '. Langfuse did not accept all of it: see the message above' : '. Langfuse is off'}`);
}

if (require.main === module) {
  main().catch((err) => { console.error('The run stopped:', err.message); process.exitCode = 1; })
    .finally(async () => { await tracing.stop(); await mongoose.disconnect(); });
}

module.exports = { options, askOne, summarize, langfuseRun, detailsAsked };
