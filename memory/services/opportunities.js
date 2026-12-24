// Adds a job or updates one. Whatever is still missing comes back every time,
// so it is asked for on the day Dennis applies, not weeks later.
const { Opportunity, Contact } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { easternDay } = require('./dates');
const { ensureContact } = require('./contacts');
const { logEvent } = require('./events');
const { saveFollowUp, dropFollowUps } = require('./followUps');
const { missingFrom } = require('./documents');
const { MemoryError, isDuplicate } = require('./errors');

const PLAIN = ['company', 'via', 'role', 'reqId', 'status', 'statusNote', 'location', 'employerAddress', 'workMode', 'pay', 'postingUrl', 'foundVia', 'coverLetterUrl', 'jobDescription'];
const OVER = ['not_selected', 'declined'];
const NO_CONTACT = ['found', ...OVER, 'stalled', 'flagged']; // reaching these is not contacting the employer
const FOLLOW_UP_AFTER = 7; // working days

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactly = (text) => new RegExp(`^${escapeRegex(String(text).trim())}$`, 'i');

// A plain day means midday Eastern, or now if midday hasn't come yet.
function when(value) {
  if (!value) return new Date();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(Date.parse(`${value}T17:00:00Z`)) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new MemoryError('appliedAt is not a date. Use YYYY-MM-DD.');
  if (date > new Date()) {
    if (easternDay(date) === easternDay(new Date())) return new Date();
    throw new MemoryError('appliedAt is in the future.');
  }
  return date;
}

async function create(fields) {
  if (!fields.company || !fields.role) throw new MemoryError('A new job needs at least a company and a role.');
  const same = await Opportunity.findOne({ company: exactly(fields.company), role: exactly(fields.role) }).select('_id status').lean();
  if (same) throw new MemoryError(`This job is already saved as "${same._id}" (${same.status}). Give that opportunityId to update it.`);
  const base = slugify(`${fields.company} ${fields.role}`).slice(0, 90).replace(/-+$/, '') || 'job';
  for (const _id of [base, ...[2, 3, 4, 5].map((n) => `${base}-${n}`)]) {
    try { return await Opportunity.create({ _id, status: 'found', ...fields }); } catch (err) { if (!isDuplicate(err)) throw err; }
  }
  throw new MemoryError('Could not make a unique id for this job.');
}

async function saveOpportunity({ opportunityId, contactId, contact, resumeVersion, resumeUrl, appliedAt, countsAsContact, loggedBy, ...input }) {
  const fields = Object.fromEntries(PLAIN.filter((name) => input[name] !== undefined).map((name) => [name, input[name]]));
  if (appliedAt && !fields.status && !opportunityId) fields.status = 'applied';
  const appliedOn = appliedAt || fields.status === 'applied' ? when(appliedAt) : null; // checked before anything is saved
  if (contactId && !await Contact.exists({ _id: contactId })) throw new MemoryError(`No contact "${contactId}".`);

  let job;
  let before = null;
  if (opportunityId) {
    job = await Opportunity.findById(opportunityId);
    if (!job) throw new MemoryError(`No opportunity "${opportunityId}".`);
    before = job.status;
    job.set(fields);
  } else {
    job = await create(fields);
  }

  const newlyApplied = Boolean(appliedOn) && !job.appliedAt;
  if (newlyApplied) job.appliedAt = appliedOn;
  else if (appliedAt) job.appliedAt = appliedOn; // a correction
  // Skipping a job he only looked at must never count as a contact in the unemployment report.
  if (!job.firstContactAt && (job.appliedAt || !(before ? NO_CONTACT : ['found']).includes(job.status))) job.firstContactAt = job.appliedAt || new Date();
  if (resumeVersion) job.set('resume.version', resumeVersion);
  if (resumeUrl) job.set('resume.url', resumeUrl);
  if (countsAsContact !== undefined) job.set('ui.countsAsContact', countsAsContact);
  await job.validate(); // before adding a contact, so bad input leaves nothing behind
  const person = contactId || (contact && (await ensureContact(contact))._id);
  if (person && !job.contactIds.includes(person)) job.contactIds.push(person);
  await job.save();
  log.ok(before ? 'opportunity updated' : 'opportunity added', { id: job.id, status: job.status });
  log.detail('opportunity', { company: job.company, role: job.role });

  // The history and the calendar follow by themselves.
  const about = { opportunityId: job.id, contactId: job.contactIds[0] };
  let followUp;
  if (newlyApplied) {
    await logEvent({ ...about, source: 'manual', sourceId: `${job.id}-applied`, at: job.appliedAt, kind: 'application', channel: 'application', direction: 'out', summary: `Applied for ${job.role} at ${job.company}.`, loggedBy });
    // Applied online with no one to write to: a reminder would only nag.
    if (!OVER.includes(job.status) && job.contactIds.length) followUp = (await saveFollowUp({ ...about, what: 'No word on the application? Send a short check-in', inWorkingDays: FOLLOW_UP_AFTER, createdBy: loggedBy })).followUp;
  }
  if (before && before !== job.status && !(newlyApplied && job.status === 'applied')) {
    await logEvent({ ...about, source: 'manual', sourceId: `${job.id}-${job.status}-${easternDay(new Date())}`, at: new Date(), kind: 'decision', summary: `Status changed from ${before} to ${job.status}.`, loggedBy });
  }
  if (OVER.includes(job.status)) await dropFollowUps(job.id, `the job is ${job.status}`);

  const missing = missingFrom(job.toObject());
  if (missing.length) log.warn('still missing', { opportunity: job.id, missing: missing.join(', ') });
  return {
    saved: true, added: !before, opportunityId: job.id, status: job.status, followUpDue: followUp?.dueAt, missing,
    ...(missing.length && { nextStep: 'Get what is missing now: look up the address and posting, ask Dennis for the rest, then save again. Never guess.' })
  };
}

module.exports = { saveOpportunity };
