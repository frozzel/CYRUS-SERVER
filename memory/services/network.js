// People and the state of each connection: adding, correcting, and who to write to next.
const { Contact, Opportunity, Event, FollowUp, Company } = require('../models');
const { TRACKS } = require('../models/fields');
const log = require('../log');
const { easternDay } = require('./dates');
const { ensureContact } = require('./contacts');
const { sameEmployer } = require('./companies');
const { MemoryError, isDuplicate } = require('./errors');

const DAY = 24 * 60 * 60 * 1000;
const OPEN = ['found', 'resume_sent', 'applied', 'recruiter_screen', 'interview'];
const MAX_NOTES = 2000;
const CHANGES = { pending: 'Sent a LinkedIn connection request', connected: 'Connected on LinkedIn', none: 'LinkedIn connection request withdrawn or declined' };

// New notes go under the old ones, with the day. When it gets full, the oldest lines go.
function addNote(notes, note, day) {
  const lines = [...(notes || '').split('\n').filter(Boolean), `${day}: ${note.trim()}`];
  while (lines.length > 1 && lines.join('\n').length > MAX_NOTES) lines.shift();
  return lines.join('\n');
}

const trackOf = (c) => c?.track || 'job';

// Adds a person, or changes one. Only the fields that are given change.
async function saveContact({ contactId, name, email, note, message, connection, track, opportunityId, loggedBy, ...fields }) {
  if (opportunityId && track === 'client') throw new MemoryError('A client contact can\'t belong to a job.');
  if (opportunityId && !await Opportunity.exists({ _id: opportunityId })) throw new MemoryError(`No opportunity "${opportunityId}".`);
  const startedAt = new Date();
  let contact;
  if (contactId) {
    contact = await Contact.findById(contactId);
    if (!contact) throw new MemoryError(`No contact "${contactId}".`);
  } else {
    if (!name) throw new MemoryError('Give a contactId, or the name of a new person.');
    // A bad value must not leave a half-finished person behind.
    await new Contact({ _id: 'new', name, connection, track, ...fields, ...(email && { emails: [email] }) }).validate();
    contact = await ensureContact({ name, email, ...fields });
  }
  const added = contact.createdAt >= startedAt;
  // Finding clients must never quietly take over someone from the job search, or the other way round.
  if (!contactId && !added && track && track !== trackOf(contact)) throw new MemoryError(`${contact.name} (${contact.id}) is already saved as a ${trackOf(contact)} contact. Leave them there, or give the contactId to move them.`);
  if (track) contact.track = track;
  const before = contact.connection || 'none';

  for (const [field, value] of Object.entries({ ...fields, ...(contactId && name && { name }) })) if (value !== undefined) contact[field] = value;
  const address = email?.trim().toLowerCase();
  if (address && !contact.emails.includes(address)) contact.emails.push(address);
  // A suggested person has no history yet, so the drafted text is kept as a note.
  if (connection === 'suggested' && message) note = [note, `Draft: ${message.trim()}`].filter(Boolean).join(' ');
  if (note) contact.notes = addNote(contact.notes, note, easternDay(new Date()));
  const changed = connection && (connection !== before || (added && connection !== 'none'));
  if (connection) contact.connection = connection;
  if (changed && connection === 'pending') contact.requestedAt = new Date();
  if (changed && connection === 'connected') contact.connectedAt = new Date();
  await contact.save();
  if (opportunityId) await Opportunity.updateOne({ _id: opportunityId }, { $addToSet: { contactIds: contact.id } });

  // The connection becomes part of the person's history. A repeat on the same day changes nothing.
  if (changed && CHANGES[connection]) {
    const summary = `${CHANGES[connection]}${message ? `, with the note: ${message.trim()}` : ''}`.slice(0, 1000);
    try {
      await Event.create({ source: 'manual', sourceId: `${contact.id}-${connection}-${easternDay(new Date())}`, at: new Date(), kind: 'note', channel: 'linkedin', ...(connection === 'pending' && { direction: 'out' }), contactId: contact.id, opportunityId, summary, loggedBy });
    } catch (err) { if (!isDuplicate(err)) throw err; }
    await Contact.updateOne({ _id: contact.id }, { $max: { lastContactAt: new Date() } });
  }
  log.ok(added ? 'contact added' : 'contact updated', { id: contact.id, connection: contact.connection });
  return {
    saved: true, added, contactId: contact.id, name: contact.name, company: contact.company, title: contact.title, track: trackOf(contact), connection: contact.connection,
    ...(changed && connection === 'connected' && { nextStep: 'Draft a short thank-you for Dennis to send, while it is fresh.' })
  };
}

// Works on plain records, so it can be tested without a database.
// One track at a time, so the job search and client outreach never mix.
function buildNetwork({ contacts, events, followUps, jobs, companies, now, track = 'job' }) {
  const people = contacts.filter((c) => !c.flagged && trackOf(c) === track);
  const show = (c, extra) => ({ contactId: c._id, name: c.name, title: c.title, company: c.company, linkedinUrl: c.linkedinUrl, ...extra });
  const daysSince = (date) => (date ? Math.floor((now - date) / DAY) : undefined);
  const followUpFor = (id) => followUps.find((f) => f.contactId === id)?.dueAt;

  const writeTo = [];
  const waiting = [];
  const owed = [];
  for (const c of people) {
    const theirs = events.filter((e) => e.contactId === c._id).sort((a, b) => b.at - a.at);
    const talk = theirs.filter((e) => ['message', 'call'].includes(e.kind) && e.direction);
    const last = talk[0];
    if (last?.direction === 'in' && last.triage !== 'fyi') owed.push(show(c, { theyWroteOn: last.at, summary: last.summary }));
    else if (last?.direction === 'out') waiting.push(show(c, { wroteOn: last.at, days: daysSince(last.at), summary: last.summary, followUpDue: followUpFor(c._id) }));
    // Older notes come along: outreach from before the database is only in there.
    else if (c.connection === 'connected') writeTo.push(show(c, { connectedOn: c.connectedAt, lastNote: theirs[0]?.summary, notes: c.notes, followUpDue: followUpFor(c._id), jobsThere: jobs.filter((o) => sameEmployer(c.company)?.test(o.company)).map((o) => ({ opportunityId: o._id, role: o.role, status: o.status })) }));
  }
  const pending = people.filter((c) => c.connection === 'pending').map((c) => show(c, { requestedOn: c.requestedAt, days: daysSince(c.requestedAt) }));
  const suggested = people.filter((c) => c.connection === 'suggested').map((c) => show(c, { suggestedOn: c.createdAt, notes: c.notes }));
  const knows = (company) => people.some((c) => c.connection !== 'suggested' && sameEmployer(company)?.test(c.company || ''));
  const forJobs = track === 'job';
  return {
    track,
    owedAnAnswer: owed,
    suggestedNotDecided: suggested,
    connectedNotWrittenTo: writeTo,
    waitingForAnswer: waiting,
    pendingRequests: pending,
    jobsWithNoOneInside: jobs.filter((o) => forJobs && OPEN.includes(o.status) && sameEmployer(o.company) && !knows(o.company)).map((o) => ({ opportunityId: o._id, company: o.company, role: o.role, status: o.status })),
    targetsWithNoOne: companies.filter((c) => forJobs && sameEmployer(c.name) && !knows(c.name)).sort((a, b) => String(a.tier || '9').localeCompare(String(b.tier || '9'))).map((c) => ({ company: c.name, tier: c.tier })),
    totals: { people: people.length, connected: people.filter((c) => c.connection === 'connected').length, pending: pending.length, suggested: suggested.length }
  };
}

async function getNetwork({ track = 'job' } = {}) {
  if (!TRACKS.includes(track)) throw new MemoryError(`track must be one of: ${TRACKS.join(', ')}.`);
  const [contacts, events, followUps, jobs, companies] = await Promise.all([
    Contact.find().lean(),
    Event.find({ contactId: { $exists: true } }).select('at kind direction triage contactId summary').lean(),
    FollowUp.find({ status: 'open' }).select('contactId dueAt').lean(),
    Opportunity.find().select('company role status').lean(),
    Company.find().select('name tier').lean()
  ]);
  const network = buildNetwork({ contacts, events, followUps, jobs, companies, now: new Date(), track });
  log.ok('network ready', { track, ...network.totals, notWrittenTo: network.connectedNotWrittenTo.length, noOneInside: network.jobsWithNoOneInside.length });
  return network;
}

module.exports = { saveContact, getNetwork, buildNetwork, addNote };
