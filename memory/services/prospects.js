// Companies that could become Cyrus Group clients: where each one stands, and how the outreach is going.
// Kept apart from the target companies of the job search.
const { Prospect, Contact, Event, FollowUp } = require('../models');
const { SEGMENTS, STAGES, CLOSED_STAGES, REQUEST_LIMITS } = require('../models/fields');
const log = require('../log');
const { slugify } = require('./ids');
const { easternDay } = require('./dates');
const { sameEmployer, companiesNamed } = require('./companies');
const { addNote } = require('./notes');
const { MemoryError, isDuplicate } = require('./errors');

const DAY = 24 * 60 * 60 * 1000;
const PATH = STAGES.filter((s) => !CLOSED_STAGES.includes(s) || s === 'won'); // the way a sale goes
const same = (a, b) => Boolean(a && b) && Boolean(sameEmployer(a)?.test(b) || sameEmployer(b)?.test(a));

// "https://www.acme.com/about" and "acme.com" are the same website.
function siteOf(address) {
  try { return new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

function moveTo(prospect, stage, loggedBy) {
  prospect.stage = stage;
  prospect.stageHistory.push({ stage, at: new Date(), by: loggedBy });
}

// What he should still fill in.
function missingFrom(p) {
  return [
    ['quoted', 'won'].includes(p.stage) && p.quote === undefined && 'the price in dollars (quote)',
    ['lost', 'skipped'].includes(p.stage) && !p.closedReason && 'why it ended (closedReason)'
  ].filter(Boolean);
}

// How far it got with one person, from what is saved about them.
async function stageFor(contactId) {
  const [contact, events] = await Promise.all([Contact.findById(contactId).select('connection').lean(), Event.find({ contactId, direction: { $exists: true } }).select('kind direction triage').lean()]);
  if (events.some((e) => e.direction === 'in' && e.triage !== 'fyi')) return 'talking';
  return ['pending', 'connected'].includes(contact.connection) || events.length ? 'contacted' : 'found';
}
const laterOf = (now, next) => (CLOSED_STAGES.includes(now) || PATH.indexOf(now) >= PATH.indexOf(next) ? now : next);

// Adds a company, or changes the fields that are given.
async function saveProspect({ prospectId, contactId, note, stage, loggedBy = 'chat', ...input }) {
  const fields = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
  for (const name of ['website', 'evidenceUrl']) if (fields[name] && !siteOf(fields[name]).includes('.')) throw new MemoryError(`${name} must be a web address.`);
  let prospect = prospectId ? await Prospect.findById(prospectId) : null;
  if (prospectId && !prospect) throw new MemoryError(`No company "${prospectId}" in the client list.`);
  const added = !prospect;
  if (added) {
    const _id = slugify(fields.name);
    if (!_id || !fields.segment) throw new MemoryError('A new company needs a name and a segment.');
    const site = siteOf(fields.website);
    const known = (await Prospect.find().select('name website stage').lean()).find((p) => p._id === _id || same(p.name, fields.name) || (site && siteOf(p.website) === site));
    if (known) throw new MemoryError(`${known.name} is already in the client list as "${known._id}" (${known.stage}). To change it, give that prospectId.`);
    prospect = new Prospect({ _id, loggedBy, stageHistory: [] });
  }
  if (contactId) {
    const contact = await Contact.findById(contactId).select('name track').lean();
    if (!contact) throw new MemoryError(`No contact "${contactId}".`);
    if (contact.track !== 'client') throw new MemoryError(`${contact.name} is a job search contact, so they can't be added to a client company.`);
    prospect.contactIds.addToSet(contactId);
  }
  prospect.set(fields);
  // Someone he has already written to brings their history along.
  const target = stage || (contactId && laterOf(prospect.stage, await stageFor(contactId))) || (added ? 'found' : undefined);
  if (target && (added || target !== prospect.stage)) moveTo(prospect, target, loggedBy);
  if (note) prospect.notes = addNote(prospect.notes, note, easternDay(new Date()));
  try { await prospect.save(); } catch (err) {
    if (isDuplicate(err)) throw new MemoryError('That company was just saved. Look it up with get_prospects.');
    throw err;
  }
  log.ok(added ? 'client company added' : 'client company updated', { id: prospect.id, stage: prospect.stage });
  const missing = missingFrom(prospect);
  const jobTarget = added && (await companiesNamed([prospect.name])).length > 0;
  return {
    saved: true, added, prospectId: prospect.id, name: prospect.name, stage: prospect.stage,
    ...(missing.length && { missing }),
    ...(jobTarget && { warning: 'This company is also on his job search list. Ask Dennis before anyone there is contacted as a client.' })
  };
}

// A request, message or reply moves the company forward. It never moves one back, or reopens a closed one.
async function advance(contactId, stage, loggedBy) {
  try {
    for (const prospect of await Prospect.find({ contactIds: contactId })) {
      if (laterOf(prospect.stage, stage) === prospect.stage) continue;
      moveTo(prospect, stage, loggedBy);
      await prospect.save();
      log.ok('client company moved', { id: prospect.id, stage });
    }
  } catch (err) { log.warn('client company not moved', { contact: contactId, reason: err.message }); } // the message itself is already saved
}

// Connection requests in the last 7 days. LinkedIn counts both lists together.
function countRequests(contacts, now) {
  const sent = contacts.filter((c) => c.requestedAt && c.requestedAt <= now);
  const week = sent.filter((c) => now - c.requestedAt < 7 * DAY);
  const today = sent.filter((c) => easternDay(c.requestedAt) === easternDay(now));
  const client = (list) => list.filter((c) => c.track === 'client').length;
  return {
    last7Days: week.length, limit7Days: REQUEST_LIMITS.week, left7Days: Math.max(0, REQUEST_LIMITS.week - week.length),
    client7Days: client(week), job7Days: week.length - client(week),
    today: today.length, clientToday: client(today), clientPerDay: REQUEST_LIMITS.clientPerDay,
    // What may still go out today to possible clients.
    clientLeftToday: Math.max(0, Math.min(REQUEST_LIMITS.clientPerDay - client(today), REQUEST_LIMITS.week - week.length))
  };
}

// Works on plain records, so it can be tested without a database.
function buildPipeline({ prospects, contacts, events, followUps, now }) {
  const people = new Map(contacts.filter((c) => c.track === 'client').map((c) => [c._id, c]));
  const lastTalk = (ids) => events.filter((e) => ids.includes(e.contactId) && ['message', 'call'].includes(e.kind) && e.direction).sort((a, b) => b.at - a.at)[0];
  const list = prospects.map(({ _id, contactIds = [], stageHistory = [], ...p }) => {
    const mine = contactIds.map((id) => people.get(id)).filter(Boolean);
    const last = lastTalk(contactIds);
    const due = followUps.filter((f) => contactIds.includes(f.contactId)).sort((a, b) => a.dueAt - b.dueAt)[0];
    const reached = Math.max(...[p.stage, ...stageHistory.map((s) => s.stage)].map((s) => PATH.indexOf(s)));
    const theyWrote = events.some((e) => contactIds.includes(e.contactId) && e.direction === 'in' && e.triage !== 'fyi');
    return {
      prospectId: _id, ...p, stageSince: stageHistory.at(-1)?.at,
      people: mine.map((c) => ({ contactId: c._id, name: c.name, title: c.title, linkedinUrl: c.linkedinUrl, connection: c.connection, ...(c.connection === 'suggested' && { draft: c.notes }) })),
      ...(last && { lastTalk: { at: last.at, direction: last.direction, summary: last.summary } }),
      ...(due && { followUpDue: due.dueAt }),
      ...(missingFrom(p).length && { missing: missingFrom(p) }),
      got: { contacted: reached >= 1, accepted: mine.some((c) => c.connection === 'connected'), replied: theyWrote || reached >= 2, call: reached >= 3, quoted: reached >= 4, won: p.stage === 'won' }
    };
  });
  const results = (rows) => ({
    companies: rows.length, ...Object.fromEntries(['contacted', 'accepted', 'replied', 'call', 'quoted', 'won'].map((step) => [step, rows.filter((r) => r.got[step]).length])),
    quotedOpen: rows.filter((r) => r.stage === 'quoted').reduce((sum, r) => sum + (r.quote || 0), 0),
    wonValue: rows.filter((r) => r.stage === 'won').reduce((sum, r) => sum + (r.quote || 0), 0)
  });
  const counted = list.filter((p) => p.stage !== 'skipped' || p.got.contacted); // never written to, so it says nothing about the outreach
  const order = (p) => -PATH.indexOf(p.stage);
  const placed = new Set(prospects.flatMap((p) => p.contactIds || []));
  return {
    requests: countRequests(contacts, now),
    results: { all: results(counted), ...Object.fromEntries(SEGMENTS.filter((s) => counted.some((p) => p.segment === s)).map((s) => [s, results(counted.filter((p) => p.segment === s))])) },
    companies: list.filter((p) => !CLOSED_STAGES.includes(p.stage)).sort((a, b) => order(a) - order(b) || b.updatedAt - a.updatedAt).map(({ got, ...p }) => p),
    closed: list.filter((p) => CLOSED_STAGES.includes(p.stage)).sort((a, b) => b.updatedAt - a.updatedAt).map(({ got, ...p }) => p),
    peopleWithoutCompany: [...people.values()].filter((c) => !c.flagged && !placed.has(c._id)).map((c) => ({ contactId: c._id, name: c.name, company: c.company, connection: c.connection }))
  };
}

async function getProspects() {
  const [prospects, contacts, followUps] = await Promise.all([
    Prospect.find().select('-loggedBy').lean(),
    Contact.find().select('name title company linkedinUrl connection track requestedAt notes flagged').lean(),
    FollowUp.find({ status: 'open' }).select('contactId dueAt').lean()
  ]);
  const ids = contacts.filter((c) => c.track === 'client').map((c) => c._id);
  const events = await Event.find({ contactId: { $in: ids } }).select('at kind direction triage contactId summary').lean();
  const pipeline = buildPipeline({ prospects, contacts, events, followUps, now: new Date() });
  log.ok('client list ready', { companies: prospects.length, requests7Days: pipeline.requests.last7Days });
  return pipeline;
}

module.exports = { saveProspect, getProspects, buildPipeline, countRequests, advance, siteOf, laterOf };
