// Everything that happened, newest first, with or without a job. For a list on a screen.
const { Event, Contact, Opportunity } = require('../models');
const log = require('../log');
const { MemoryError } = require('./errors');

const MOST = 100;
const KINDS = {
  applications: { kind: 'application' },
  messages: { kind: { $in: ['message', 'call', 'interview'] } },
  decisions: { kind: 'decision' },
  general: { opportunityId: null, contactId: null } // posts and planning that belong to no job or person
};
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function listActivity({ show, search, skip = 0, limit = 40 } = {}) {
  if (show && !Object.hasOwn(KINDS, show)) throw new MemoryError(`show must be one of: ${Object.keys(KINDS).join(', ')}.`);
  if (!Number.isInteger(skip) || skip < 0 || !Number.isInteger(limit) || limit < 1 || limit > MOST) throw new MemoryError(`limit must be 1 to ${MOST}, and skip 0 or more.`);
  const and = show ? [KINDS[show]] : [];
  const words = String(search || '').trim().slice(0, 100);
  if (words) {
    const like = new RegExp(escapeRegex(words), 'i');
    const [jobs, people] = await Promise.all([Opportunity.find({ $or: [{ company: like }, { via: like }, { role: like }] }).distinct('_id'), Contact.find({ $or: [{ name: like }, { company: like }] }).distinct('_id')]);
    and.push({ $or: [{ summary: like }, { opportunityId: { $in: jobs } }, { contactId: { $in: people } }] });
  }
  // One more than asked for, to know whether there are older ones.
  const found = await Event.find(and.length ? { $and: and } : {}).select('at kind channel direction summary link opportunityId contactId').sort({ at: -1, _id: -1 }).skip(skip).limit(limit + 1).lean();
  const events = found.slice(0, limit);
  const idsOf = (field) => [...new Set(events.map((e) => e[field]).filter(Boolean))];
  const [jobs, people] = await Promise.all([
    Opportunity.find({ _id: { $in: idsOf('opportunityId') } }).select('company role').lean(), Contact.find({ _id: { $in: idsOf('contactId') } }).select('name company').lean()
  ]);
  const byId = (list) => new Map(list.map((r) => [r._id, r]));
  const [jobOf, personOf] = [byId(jobs), byId(people)];
  log.ok('activity ready', { events: events.length });
  return {
    events: events.map(({ _id, opportunityId, contactId, ...event }) => {
      const [job, person] = [jobOf.get(opportunityId), personOf.get(contactId)];
      return { eventId: String(_id), ...event, ...(job && { opportunityId, role: job.role }), company: job?.company || person?.company, person: person?.name };
    }),
    more: found.length > limit
  };
}

module.exports = { listActivity };
