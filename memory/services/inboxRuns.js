const { InboxRun } = require('../models');
const log = require('../log');
const { missingDocuments } = require('./documents');
const { dueFollowUps, retryCalendar } = require('./followUps');
const { MemoryError } = require('./errors');

const SOURCES = ['gmail', 'icloud', 'linkedin'];
const HOUR = 60 * 60 * 1000;
const FIRST_LOOKBACK = 24 * HOUR;
const MAX_LOOKBACK = 7 * 24 * HOUR;
const ABANDONED_AFTER = 1 * HOUR;

// Where to start reading a source: where it last left off, within a week.
function startFrom(handledThrough, now = new Date()) {
  if (!handledThrough) return new Date(now - FIRST_LOOKBACK);
  return new Date(Math.max(handledThrough.getTime(), now - MAX_LOOKBACK));
}

async function lastHandled(source) {
  const run = await InboxRun.findOne({ [`sources.${source}.handledThrough`]: { $exists: true } })
    .sort({ [`sources.${source}.handledThrough`]: -1 }).lean();
  if (run) return run.sources[source].handledThrough;
  // Never reached yet: go back to a day before the very first run, not just a day from now.
  const first = await InboxRun.findOne().sort({ startedAt: 1 }).select('startedAt').lean();
  return first ? new Date(first.startedAt - FIRST_LOOKBACK) : undefined;
}

async function startInboxRun() {
  const now = new Date();
  await InboxRun.updateMany({ status: 'running', startedAt: { $lt: new Date(now - ABANDONED_AFTER) } }, { status: 'failed', finishedAt: now });
  const running = await InboxRun.findOne({ status: 'running' }).lean();
  if (running) {
    log.warn('another inbox run is still going', { run: running._id });
    return { alreadyRunning: true, runId: String(running._id), startedAt: running.startedAt };
  }
  await retryCalendar();
  const since = {};
  for (const source of SOURCES) since[source] = startFrom(await lastHandled(source), now);
  const [run, followUpsDue] = [await InboxRun.create({ startedAt: now }), await dueFollowUps(now)];
  log.step('inbox run started', { run: run.id, followUpsDue: followUpsDue.length });
  for (const source of SOURCES) log.step(`read ${source}`, { since: since[source] });
  // Repeated in every report until the files are saved.
  return { alreadyRunning: false, runId: run.id, startedAt: now, since, followUpsDue, missingDocuments: await missingDocuments() };
}

// results: { gmail: { reached, read, saved, ignored, handledThrough?, problem? }, ... }
async function finishInboxRun({ runId, results }) {
  const run = /^[0-9a-f]{24}$/i.test(String(runId)) ? await InboxRun.findById(runId) : null;
  if (!run) throw new MemoryError('No inbox run with that id.');
  if (run.status !== 'running') throw new MemoryError('That inbox run is already finished.');
  const now = new Date();
  const sources = {};
  for (const [source, result] of Object.entries(results || {})) {
    if (!SOURCES.includes(source)) throw new MemoryError(`Unknown source "${source}".`);
    sources[source] = { ...result };
    delete sources[source].handledThrough;
    if (!result.reached) continue; // keeps its old stopping point, so the next run catches up
    // Never past the start of this run: later messages belong to the next one.
    const claimed = result.handledThrough ? new Date(result.handledThrough) : run.startedAt;
    if (Number.isNaN(claimed.getTime())) throw new MemoryError(`${source}: handledThrough is not a date.`);
    sources[source].handledThrough = new Date(Math.min(claimed.getTime(), run.startedAt.getTime()));
  }
  run.set({ sources, finishedAt: now, status: Object.values(sources).some((s) => s.reached) ? 'done' : 'failed' });
  await run.save();
  for (const source of SOURCES) {
    const s = sources[source];
    if (s?.reached) log.ok(`${source} done`, { read: s.read, saved: s.saved, ignored: s.ignored, through: s.handledThrough });
    else log.warn(`${source} skipped`, { reason: s?.problem || 'not reported' });
  }
  log.ok('inbox run finished', { run: run.id, status: run.status, seconds: Math.round((now - run.startedAt) / 1000) });
  return { runId: run.id, status: run.status, skipped: SOURCES.filter((s) => !sources[s]?.reached) };
}

module.exports = { startInboxRun, finishInboxRun, startFrom };
