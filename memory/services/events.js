const { Event, Contact, Opportunity } = require('../models');
const log = require('../log');
const { linkedinSourceId } = require('./ids');
const { ensureContact } = require('./contacts');
const { closeAnswered } = require('./followUps');
const { advance } = require('./prospects');
const { findSecret } = require('../models/fields');
const { MemoryError, isDuplicate } = require('./errors');

const MOST_TEXT = 8000;
// The exact words are kept, but never a secret: then only the summary is saved.
function textToKeep(text) {
  const words = String(text || '').trim();
  return words && !findSecret(words) ? words.slice(0, MOST_TEXT).trim() : undefined;
}

// Saves one thing that happened. Saving the same message again changes nothing,
// except that a draft can go from saved to sent, and missing words are filled in.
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
  if (already) return repeat(already, input, messageText);

  if (input.opportunityId && !await Opportunity.exists({ _id: input.opportunityId })) {
    throw new MemoryError(`No opportunity "${input.opportunityId}".`);
  }
  if (input.contactId && !await Contact.exists({ _id: input.contactId })) throw new MemoryError(`No contact "${input.contactId}".`);

  const event = new Event({ ...input, sourceId, at, messageText: textToKeep(messageText) });
  await event.validate(); // before adding a contact, so bad input leaves nothing behind
  if (!event.contactId && contact) event.contactId = (await ensureContact(contact))._id;
  try {
    await event.save();
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    return repeat(await Event.findOne({ source: input.source, sourceId }), input, messageText);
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
  if (counts && event.contactId && ['message', 'call'].includes(event.kind)) await advance(event.contactId, event.direction === 'in' ? 'talking' : 'contacted', event.loggedBy);
  const closedFollowUps = counts ? await closeAnswered({ ...event.toObject(), at }) : [];
  return { saved: true, event, closedFollowUps };
}

async function repeat(event, input, messageText) {
  const words = !event.messageText && textToKeep(messageText);
  if (words) {
    event.messageText = words;
    await event.save();
    log.ok('message text added', { id: event.id });
  }
  if (input.draft?.status && input.draft.status !== event.draft?.status) {
    event.set('draft', { where: input.draft.where || event.draft?.where, status: input.draft.status });
    await event.save();
    log.ok('draft updated', { id: event.id, status: input.draft.status });
    return { saved: false, draftUpdated: true, event, closedFollowUps: [] };
  }
  log.skip('already saved', { id: event.id, source: event.source });
  return { saved: false, event, closedFollowUps: [] };
}

// Adds the exact words to a message that was saved with only a summary. Never replaces them.
async function saveMessageText({ eventId, messageText }) {
  if (!/^[0-9a-f]{24}$/.test(eventId || '')) throw new MemoryError('Give the eventId of a saved message.');
  if (!String(messageText || '').trim()) throw new MemoryError('Give the exact text of the message.');
  const secret = findSecret(messageText);
  if (secret) throw new MemoryError(`Not saved: the text looks like it contains ${secret}`);
  const event = await Event.findById(eventId);
  if (!event) throw new MemoryError(`No event "${eventId}".`);
  if (event.kind !== 'message') throw new MemoryError('That event is not a message.');
  if (event.messageText) { log.skip('message text already there', { id: event.id }); return { saved: false, eventId, reason: 'The text is already saved.' }; }
  event.messageText = textToKeep(messageText);
  await event.save();
  log.ok('message text added', { id: event.id });
  return { saved: true, eventId };
}

module.exports = { logEvent, saveMessageText, textToKeep };
