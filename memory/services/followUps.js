const { FollowUp, Opportunity, Contact } = require('../models');
const log = require('../log');
const { onWorkingDay, workingDaysFrom } = require('./dates');
const { MemoryError, isDuplicate } = require('./errors');

const MAX_ATTEMPTS = 2;

function dueDate({ dueAt, inWorkingDays, exactTime }) {
  if (inWorkingDays !== undefined) {
    if (!Number.isInteger(inWorkingDays) || inWorkingDays < 1 || inWorkingDays > 60) {
      throw new MemoryError('inWorkingDays must be a whole number from 1 to 60.');
    }
    return workingDaysFrom(new Date(), inWorkingDays);
  }
  const date = new Date(dueAt);
  if (!dueAt || Number.isNaN(date.getTime())) throw new MemoryError('Give dueAt (a date) or inWorkingDays.');
  return exactTime ? date : onWorkingDay(date);
}

const subjectOf = ({ opportunityId, contactId }) => `${opportunityId || ''}|${contactId || ''}`;

async function close(followUp, status, reason) {
  followUp.status = status;
  followUp.closedAt = new Date();
  await followUp.save();
  log.ok('follow-up closed', { id: followUp.id, as: status, because: reason });
  return followUp;
}

// action: set (new, or moves the open one) | again (chased once, no answer) | done | drop
async function saveFollowUp({ action = 'set', opportunityId, contactId, what, closesOn, createdBy, ...when }) {
  if (!opportunityId && !contactId) throw new MemoryError('Say which opportunity or contact this is about.');
  if (opportunityId && !await Opportunity.exists({ _id: opportunityId })) throw new MemoryError(`No opportunity "${opportunityId}".`);
  if (contactId && !await Contact.exists({ _id: contactId })) throw new MemoryError(`No contact "${contactId}".`);
  const subject = subjectOf({ opportunityId, contactId });
  const open = await FollowUp.findOne({ subject, status: 'open' });

  if (action === 'done' || action === 'drop') {
    if (!open) { log.skip('no open follow-up to close'); return { result: 'nothing_open' }; }
    return { result: action, followUp: await close(open, action === 'done' ? 'done' : 'dropped', 'asked to') };
  }

  if (action === 'again') {
    if (!open) throw new MemoryError('There is no open follow-up to repeat. Use action "set".');
    if (open.attempt >= MAX_ATTEMPTS) {
      await close(open, 'dropped', `no answer after ${MAX_ATTEMPTS} tries`);
      if (opportunityId) {
        // Only a waiting opportunity goes stale; a rejection or offer stays as it is.
        await Opportunity.updateOne(
          { _id: opportunityId, status: { $in: ['inquiry', 'resume_sent', 'applied', 'recruiter_screen', 'interview'] } },
          { status: 'stalled' }, { runValidators: true });
        log.warn('opportunity marked stalled', { opportunity: opportunityId });
      }
      return { result: 'stalled', followUp: open };
    }
    open.attempt += 1;
  }

  if (!['set', 'again'].includes(action)) throw new MemoryError(`Unknown action "${action}".`);
  const dueAt = dueDate(when);
  if (open) {
    open.dueAt = dueAt;
    if (what) open.what = what;
    if (closesOn) open.closesOn = closesOn;
    await open.save();
    log.ok('follow-up moved', { id: open.id, due: dueAt, attempt: open.attempt });
    return { result: 'moved', followUp: open };
  }
  try {
    const followUp = await FollowUp.create({ opportunityId, contactId, what, closesOn, createdBy, dueAt });
    log.ok('follow-up set', { id: followUp.id, due: dueAt });
    log.detail('follow-up', { opportunity: opportunityId, contact: contactId, what });
    return { result: 'set', followUp };
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    throw new MemoryError('Another follow-up for this was saved at the same moment. Try again.');
  }
}

// A real reply ends what was waiting for one; a sent message ends "you still need to send this".
async function closeAnswered({ direction, opportunityId, contactId, at }) {
  const about = [opportunityId && { opportunityId }, contactId && { contactId }].filter(Boolean);
  if (!about.length) return [];
  const waiting = await FollowUp.find({
    $or: about, status: 'open', closesOn: direction === 'in' ? 'reply' : 'sent', createdAt: { $lte: at }
  });
  for (const followUp of waiting) await close(followUp, 'done', direction === 'in' ? 'they replied' : 'the message was sent');
  return waiting.map((f) => f.id);
}

const dueFollowUps = (before = new Date()) =>
  FollowUp.find({ status: 'open', dueAt: { $lte: before } }).sort({ dueAt: 1 }).limit(50).lean();

module.exports = { saveFollowUp, closeAnswered, dueFollowUps };
