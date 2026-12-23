const { Event, Contact, Opportunity } = require('../models');
const log = require('../log');
const { linkedinSourceId } = require('./ids');
const { ensureContact } = require('./contacts');
const { closeAnswered } = require('./followUps');
const { MemoryError, isDuplicate } = require('./errors');

// Saves one thing that happened. Saving the same message again changes nothing,
// except that a draft can go from saved to sent.
async function logEvent({ contact, messageText, ...input }) {
  const at = new Date(input.at);
  if (!input.at || Number.isNaN(at.getTime())) throw new MemoryError('Give the date and time it happened (at).');
  if (at > new Date(Date.now() + 5 * 60 * 1000) && input.kind !== 'interview') throw new MemoryError('That date is in the future.');

  let { sourceId } = input;
  if (!sourceId && input.source === 'linkedin') {
    if (!contact?.name || !messageText) throw new MemoryError('For LinkedIn, give contact.name and messageText so the message can be recognized later.');
    sourceId = linkedinSourceId({ sender: `${contact.name} ${input.direction || ''}`, at, text: messageText });
  }
  if (!sourceId) throw new MemoryError('Give the message id (sourceId).');

  const already = await Event.findOne({ source: input.source, sourceId });
  if (already) return repeat(already, input);

  if (input.opportunityId && !await Opportunity.exists({ _id: input.opportunityId })) {
    throw new MemoryError(`No opportunity "${input.opportunityId}".`);
  }
  if (input.contactId && !await Contact.exists({ _id: input.contactId })) throw new MemoryError(`No contact "${input.contactId}".`);

  const event = new Event({ ...input, sourceId, at });
  await event.validate(); // before adding a contact, so bad input leaves nothing behind
  if (!event.contactId && contact) event.contactId = (await ensureContact(contact))._id;
  try {
    await event.save();
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    return repeat(await Event.findOne({ source: input.source, sourceId }), input);
  }
  log.ok('event saved', { id: event.id, source: event.source, kind: event.kind, direction: event.direction, triage: event.triage });
  log.detail('event', { contact: event.contactId, opportunity: event.opportunityId, summary: event.summary });
  if (event.redFlags.length) log.warn('red flags', { id: event.id, count: event.redFlags.length });

  if (event.contactId) await Contact.updateOne({ _id: event.contactId }, { $max: { lastContactAt: at } });
  if (event.contactId && event.opportunityId) {
    await Opportunity.updateOne({ _id: event.opportunityId }, { $addToSet: { contactIds: event.contactId } });
  }
  // An automatic confirmation ("fyi") is not a reply, so it doesn't end a follow-up.
  const counts = event.direction === 'out' || (event.direction === 'in' && event.triage === 'act_on');
  const closedFollowUps = counts ? await closeAnswered({ ...event.toObject(), at }) : [];
  return { saved: true, event, closedFollowUps };
}

async function repeat(event, input) {
  if (input.draft?.status && input.draft.status !== event.draft?.status) {
    event.set('draft', { where: input.draft.where || event.draft?.where, status: input.draft.status });
    await event.save();
    log.ok('draft updated', { id: event.id, status: input.draft.status });
    return { saved: false, draftUpdated: true, event, closedFollowUps: [] };
  }
  log.skip('already saved', { id: event.id, source: event.source });
  return { saved: false, event, closedFollowUps: [] };
}

module.exports = { logEvent };
