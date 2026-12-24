// Everything about one job in a single read, for interview prep and replies:
// what was sent, the job description, the people, the history and what is due.
const { Opportunity, Contact, Event, FollowUp } = require('../models');
const log = require('../log');
const { missingFrom } = require('./documents');
const { MemoryError } = require('./errors');

const MAX_CHOICES = 10;
const MAX_PEOPLE = 15;
const MAX_EVENTS = 40;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const contains = (text) => new RegExp(escapeRegex(String(text).trim()), 'i');

// "Inspire Brands (Arby's)" also covers people saved under "Inspire Brands".
function sameEmployer(company) {
  const name = String(company || '').replace(/\(.*$/, '').trim();
  if (!name || /not named|not confirmed/i.test(company)) return null; // unknown clients have nothing in common
  return new RegExp(`^${escapeRegex(name)}([^a-z0-9]|$)`, 'i');
}

async function find({ opportunityId, company, role }) {
  if (opportunityId) {
    const job = await Opportunity.findById(opportunityId).lean();
    if (!job) throw new MemoryError(`No opportunity "${opportunityId}".`);
    return [job];
  }
  return Opportunity.find({
    ...(company && { $or: [{ company: contains(company) }, { via: contains(company) }] }),
    ...(role && { role: contains(role) })
  }).sort({ updatedAt: -1 }).limit(MAX_CHOICES).lean();
}

async function getOpportunity({ opportunityId, company, role } = {}) {
  if (![opportunityId, company, role].some((value) => value && String(value).trim())) throw new MemoryError('Give an opportunityId, a company or a role.');
  const found = await find({ opportunityId, company, role });
  if (found.length !== 1) {
    log.skip(found.length ? 'several jobs match' : 'no matching job', { count: found.length });
    return {
      found: false,
      choices: found.map((o) => ({ opportunityId: o._id, company: o.company, via: o.via, role: o.role, status: o.status, appliedAt: o.appliedAt })),
      nextStep: found.length ? 'Several jobs match. Pick one by opportunityId, or ask Dennis which he means.' : 'Nothing saved matches. Try a shorter company name, or check the tracker Sheet.'
    };
  }

  const [{ _id, contactIds = [], ui, createdAt, updatedAt, ...job }] = found;
  const employer = sameEmployer(job.company);
  const [linked, colleagues, otherJobs] = await Promise.all([
    Contact.find({ _id: { $in: contactIds } }).lean(),
    employer ? Contact.find({ _id: { $nin: contactIds }, company: employer }).sort({ lastContactAt: -1 }).limit(MAX_PEOPLE).lean() : [],
    employer ? Opportunity.find({ _id: { $ne: _id }, company: employer }).select('role status appliedAt').limit(MAX_CHOICES).lean() : []
  ]);
  const people = [...linked.map((c) => [c, true]), ...colleagues.map((c) => [c, false])];
  const ids = people.map(([c]) => c._id);

  // This job's history, plus talks with its people that belong to no other job.
  const about = { $or: [{ opportunityId: _id }, { contactId: { $in: ids }, opportunityId: null }] };
  const [events, followUps] = await Promise.all([
    Event.find(about).select('at kind channel direction contactId opportunityId summary link redFlags').sort({ at: -1 }).limit(MAX_EVENTS + 1).lean(),
    FollowUp.find({ ...about, status: 'open' }).select('what dueAt attempt contactId').sort({ dueAt: 1 }).lean()
  ]);

  log.ok('job file ready', { id: _id, people: people.length, events: Math.min(events.length, MAX_EVENTS), followUps: followUps.length });
  return {
    found: true,
    job: { opportunityId: _id, ...job, reportedToUnemployment: Boolean(ui?.loggedInMyUI) },
    missing: missingFrom({ ...job, ui }),
    people: people.map(([c, onThisJob]) => ({
      contactId: c._id, name: c.name, title: c.title, company: c.company, emails: c.emails, phone: c.phone, linkedinUrl: c.linkedinUrl,
      connection: c.connection, notes: c.notes, lastContactAt: c.lastContactAt, onThisJob, ...(c.flagged && { flagged: true })
    })),
    history: events.slice(0, MAX_EVENTS).map(({ _id: eventId, opportunityId: eventJob, ...event }) => ({ ...event, aboutThisJob: eventJob === _id })),
    ...(events.length > MAX_EVENTS && { olderHistoryLeftOut: true }),
    openFollowUps: followUps.map(({ _id: followUpId, ...followUp }) => followUp),
    otherJobsThere: otherJobs.map(({ _id: otherId, ...other }) => ({ opportunityId: otherId, ...other }))
  };
}

module.exports = { getOpportunity, sameEmployer };
