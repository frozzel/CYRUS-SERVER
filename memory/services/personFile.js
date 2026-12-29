// Everything about one person in a single read: what was said, their jobs and what is due. For a screen.
const { Contact, Opportunity, Event, FollowUp } = require('../models');
const log = require('../log');
const { companiesNamed } = require('./companies');
const { MemoryError } = require('./errors');

const MAX_EVENTS = 200;

async function getPerson({ contactId } = {}) {
  const contact = contactId && await Contact.findById(String(contactId)).lean();
  if (!contact) throw new MemoryError('That person is not saved.');
  const [events, followUps, companies] = await Promise.all([
    Event.find({ contactId: contact._id }).select('at kind channel direction summary messageText link opportunityId').sort({ at: -1, _id: -1 }).limit(MAX_EVENTS + 1).lean(),
    FollowUp.find({ contactId: contact._id, status: 'open' }).select('what dueAt opportunityId contactId').sort({ dueAt: 1 }).lean(),
    companiesNamed([contact.company])
  ]);
  const jobs = await Opportunity.find({ $or: [{ contactIds: contact._id }, { _id: { $in: events.map((e) => e.opportunityId).filter(Boolean) } }] }).select('company role status').sort({ updatedAt: -1 }).lean();
  log.ok('person ready', { id: contact._id, events: Math.min(events.length, MAX_EVENTS) });
  const { _id, createdAt, updatedAt, ...person } = contact;
  return {
    person: { contactId: _id, ...person },
    history: events.slice(0, MAX_EVENTS).map(({ _id: eventId, ...event }) => ({ eventId: String(eventId), ...event })), // newest first
    ...(events.length > MAX_EVENTS && { olderHistoryLeftOut: true }),
    openFollowUps: followUps.map(({ _id: followUpId, ...f }) => ({ ...f, person: person.name })),
    jobs: jobs.map(({ _id: opportunityId, ...job }) => ({ opportunityId, ...job })),
    companyOutreach: companies.filter((c) => c.outreach).map((c) => ({ company: c.name, outreach: c.outreach })) // from before the database
  };
}

module.exports = { getPerson };
