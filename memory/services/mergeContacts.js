// Joins two records of the same person. Everything moves to the one that is
// kept, repeats are dropped, and the other record is removed.
const { Contact, Opportunity, Event, FollowUp, Prospect } = require('../models');
const log = require('../log');
const { saveFollowUp } = require('./followUps');
const { samePerson, isShortened } = require('./names');
const { MemoryError } = require('./errors');

const DAY = 24 * 60 * 60 * 1000;
// The same talk saved twice: the same moment, or the same words within a day.
const isRepeat = (a, b) => a.kind === b.kind && a.direction === b.direction
  && (Math.abs(a.at - b.at) < 60 * 1000 || (a.summary === b.summary && Math.abs(a.at - b.at) < DAY));
const lines = (...notes) => [...new Set(notes.flatMap((n) => (n || '').split('\n')).filter(Boolean))].join('\n').slice(0, 2000);

async function mergeContacts({ keep, remove, save = false, evenIfNamesDiffer = false }) {
  if (keep === remove) throw new MemoryError('Give two different people.');
  const [kept, gone] = await Promise.all([Contact.findById(keep), Contact.findById(remove)]);
  if (!kept || !gone) throw new MemoryError(`No contact "${kept ? remove : keep}".`);
  if (!samePerson(kept.name, gone.name) && !evenIfNamesDiffer) throw new MemoryError(`"${kept.name}" and "${gone.name}" don't look like the same person.`);

  const [keptEvents, goneEvents, keptFollowUps, goneFollowUps, jobs] = await Promise.all([
    Event.find({ contactId: keep }), Event.find({ contactId: remove }), FollowUp.find({ contactId: keep, status: 'open' }),
    FollowUp.find({ contactId: remove, status: 'open' }), Opportunity.find({ contactIds: remove }).select('_id').lean()
  ]);
  const repeats = goneEvents.map((e) => [e, keptEvents.find((k) => isRepeat(k, e))]).filter(([, twin]) => twin);
  const plan = {
    keep: `${kept.name} (${keep})`, remove: `${gone.name} (${remove})`, name: isShortened(kept.name) ? gone.name : kept.name,
    historyMoved: goneEvents.length - repeats.length, historyRepeated: repeats.length, jobs: jobs.length,
    // He is already reminded about this person, so a second reminder is one too many.
    remindersMoved: keptFollowUps.length ? 0 : goneFollowUps.length, remindersDropped: keptFollowUps.length ? goneFollowUps.length : 0
  };
  if (!save) return { saved: false, ...plan };

  for (const f of goneFollowUps) {
    const about = { opportunityId: f.opportunityId };
    await saveFollowUp({ action: 'drop', ...about, contactId: remove });
    if (!keptFollowUps.length) await saveFollowUp({ action: 'set', ...about, contactId: keep, what: f.what, closesOn: f.closesOn, dueAt: f.dueAt, exactTime: true, createdBy: f.createdBy });
  }
  for (const [event, twin] of repeats) {
    await Event.deleteOne({ _id: event._id });
    // Keeps the id of the real message, so reading it again changes nothing.
    if (event.messageText && !twin.messageText) await Event.updateOne({ _id: twin._id }, { messageText: event.messageText });
    if (twin.source === 'manual' && event.source !== 'manual') await Event.updateOne({ _id: twin._id }, { source: event.source, sourceId: event.sourceId });
  }
  await Event.updateMany({ contactId: remove }, { contactId: keep });
  for (const f of await FollowUp.find({ contactId: remove })) { f.contactId = keep; await f.save(); } // the closed ones, for the history
  await Opportunity.updateMany({ contactIds: remove }, { $addToSet: { contactIds: keep } });
  await Opportunity.updateMany({ contactIds: remove }, { $pull: { contactIds: remove } });
  await Prospect.updateMany({ contactIds: remove }, { $addToSet: { contactIds: keep } });
  await Prospect.updateMany({ contactIds: remove }, { $pull: { contactIds: remove } });

  kept.name = plan.name;
  for (const field of ['company', 'title', 'phone', 'linkedinUrl', 'requestedAt', 'connectedAt']) if (!kept[field] && gone[field]) kept[field] = gone[field];
  kept.emails = [...new Set([...kept.emails, ...gone.emails])];
  if (gone.connection === 'connected') kept.connection = 'connected';
  if (gone.flagged) kept.flagged = true;
  if (gone.lastContactAt > (kept.lastContactAt || 0)) kept.lastContactAt = gone.lastContactAt;
  kept.notes = lines(kept.notes, gone.notes) || undefined;
  await kept.save();
  await Contact.deleteOne({ _id: remove }); // last, so a stopped merge can be run again
  log.ok('contacts merged', { kept: keep, removed: remove });
  return { saved: true, ...plan };
}

module.exports = { mergeContacts, isRepeat };
