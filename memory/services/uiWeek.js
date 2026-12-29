// Georgia unemployment: which employer contacts to report for a week, fitted to
// the MyUI work search form. Anything unknown is listed as missing, never guessed.
const { Opportunity, Event, UiFiling } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { easternDay, addDays, weekday } = require('./dates');
const { MemoryError, isDuplicate } = require('./errors');

const NEEDED = 3; // new employers, on this many different days
// MyUI rejects the whole form when an entry is longer than its field.
const LIMITS = { employer: 28, website: 34, foundDetails: 24, jobDetails: 49 };
const PROGRESS = ['recruiter_screen', 'interview', 'offer'];

const usDate = (day) => `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)}`;

// The Saturday that ends the week a day falls in.
const saturdayOf = (day) => addDays(day, 6 - weekday(day));
// By default, the last week that is over: the one to file.
const lastFinishedWeek = (now = new Date()) => {
  const today = easternDay(now);
  return addDays(today, -(weekday(today) + 1));
};

// Shortens at a word, and drops what a cut leaves dangling.
function fit(text, limit) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit + 1);
  const at = cut.lastIndexOf(' ');
  return cut.slice(0, at > limit / 2 ? at : limit).replace(/[\s,\-–(/&]+$/, '');
}

const withoutParentheses = (text) => String(text || '').replace(/\s*\([^)]*\)/g, '').trim();

// Through an agency, the agency is who was contacted, so that is what gets reported.
const reportedAs = (o) => withoutParentheses(o.via || o.company);
const employerKey = (o) => slugify(reportedAs(o));

function website(o) {
  if (!o.postingUrl) return undefined;
  const bare = o.postingUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  if (!/[?#]/.test(bare) && bare.length <= LIMITS.website) return bare;
  const site = bare.split(/[/?#]/)[0];
  return site.length <= LIMITS.website ? site : undefined; // half an address is worse than none
}

// "9020 Hwy 92 Ste 100, Woodstock, GA 30189 · (770) 517-0030"
function address(o) {
  const text = o.employerAddress || o.location || '';
  const phone = text.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}/)?.[0].replace(/\D/g, '');
  const full = text.match(/^(\d[^·]*?),\s*([A-Za-z .'-]+),\s*([A-Z]{2})\s+(\d{5})/);
  if (full) {
    const suite = full[1].match(/^(.*?),?\s+((?:Ste|Suite|Unit|#)\.?\s*\S+)$/i);
    return { street: suite ? suite[1] : full[1], suite: suite?.[2], city: full[2], state: full[3], zip: full[4], phone };
  }
  const place = text.match(/([A-Z][A-Za-z .'-]+),\s*([A-Z]{2})(?:\s+(\d{5}))?\b/);
  return { city: place?.[1].trim(), state: place?.[2], zip: place?.[3], phone };
}

// Only when a job board was actually recorded. Otherwise Dennis is asked.
function foundThrough(o, events) {
  const text = [o.postingUrl, ...events.flatMap((e) => [e.trackerRow?.contactPerson, e.trackerRow?.contactInfo, e.summary])].join(' ');
  const linkedin = text.match(/LinkedIn job (\d{6,})/i);
  if (linkedin) return { how: 'JobBoards', details: `LinkedIn job ${linkedin[1]}`.slice(0, LIMITS.foundDetails) };
  if (/indeed\.com|\bvia Indeed\b/i.test(text)) return { how: 'JobBoards', details: 'Indeed' };
  if (o.foundVia) return { how: /linkedin|indeed|glassdoor|ziprecruiter/i.test(o.foundVia) ? 'JobBoards' : 'Other', details: fit(o.foundVia, LIMITS.foundDetails) };
  return undefined;
}

function toEntry(o, day, events) {
  const applied = Boolean(o.appliedAt);
  const role = withoutParentheses(o.role) || 'No specific role';
  const client = o.via && !/not named/i.test(o.company) ? ` for ${withoutParentheses(o.company)}` : '';
  const details = `${fit(role, LIMITS.jobDetails - client.length)}${client}`;
  const id = o.reqId ? `, job ${o.reqId}` : '';
  const where = address(o);
  const found = foundThrough(o, events);
  const entry = {
    opportunityId: o._id,
    date: usDate(day),
    activity: applied ? 'Applied for a job' : undefined,
    method: applied ? 'Completed application online' : undefined,
    employer: fit(reportedAs(o), LIMITS.employer),
    ...where,
    website: website(o),
    foundThrough: found?.how,
    foundDetails: found?.details,
    contactType: 'New',
    jobDetails: `${details}${id}`.length <= LIMITS.jobDetails ? `${details}${id}` : details,
    jobOffered: o.status === 'offer' ? 'Yes' : 'No',
    result: o.status
  };
  entry.missing = [
    !applied && 'activity and method (choose what matches on the form)',
    !where.street && 'street address', !where.zip && 'zip code',
    !where.phone && !entry.website && 'phone or website',
    !found && 'how Dennis found the job'
  ].filter(Boolean);
  return entry;
}

const isEnough = (list) => new Set(list.map((c) => c.key)).size >= NEEDED && new Set(list.map((c) => c.day)).size >= NEEDED;

// Works on plain records, so it can be tested without a database.
function buildWeek(opportunities, events, weekEnding) {
  const weekStart = addDays(weekEnding, -6);
  const contactDay = (o) => (o.appliedAt || o.firstContactAt) && easternDay(o.firstContactAt || o.appliedAt);
  const firstDay = new Map(); // the first contact ever with each employer
  for (const o of opportunities) {
    const day = contactDay(o);
    if (day && (!firstDay.has(employerKey(o)) || day < firstDay.get(employerKey(o)))) firstDay.set(employerKey(o), day);
  }

  const leftOut = [];
  const candidates = [];
  for (const o of opportunities) {
    const day = contactDay(o);
    if (!day || day < weekStart || day > weekEnding) continue;
    const name = `${o.company}${o.via ? ` (via ${o.via})` : ''}, ${o.role || 'no role'}`;
    if (o.status === 'flagged') { leftOut.push({ name, why: 'likely scam' }); continue; }
    if (/not named/i.test(o.company) && !o.appliedAt) { leftOut.push({ name, why: 'the employer was never named' }); continue; }
    if (o.ui?.countsAsContact === false) { leftOut.push({ name, why: 'marked as not a new employer contact' }); continue; }
    if (firstDay.get(employerKey(o)) < weekStart) { leftOut.push({ name, why: 'employer already contacted in an earlier week' }); continue; }
    // Applications are the easiest to prove, then talks that went somewhere, then a sent resume.
    const strength = o.appliedAt ? 3 : PROGRESS.includes(o.status) ? 2 : o.resume?.version ? 1 : 0;
    candidates.push({ o, day, key: employerKey(o), name, strength });
  }
  candidates.sort((a, b) => b.strength - a.strength || a.day.localeCompare(b.day) || a.o._id.localeCompare(b.o._id));

  // Every application, once per employer, then whatever is needed to reach 3 employers on 3 days.
  const chosen = [];
  const spare = [];
  for (const c of candidates) {
    if (chosen.some((x) => x.key === c.key)) { leftOut.push({ name: c.name, why: 'same employer, already counted this week' }); continue; }
    const helps = !isEnough(chosen) && (new Set(chosen.map((x) => x.key)).size < NEEDED || !chosen.some((x) => x.day === c.day));
    if (c.strength === 3 || helps) chosen.push(c); else spare.push(c);
  }
  chosen.sort((a, b) => a.day.localeCompare(b.day) || a.o._id.localeCompare(b.o._id));

  const days = new Set(chosen.map((c) => c.day)).size;
  const inWeek = (e) => { const day = easternDay(e.at); return day >= weekStart && day <= weekEnding; };
  const warnings = [];
  if (chosen.length < NEEDED) warnings.push(`Only ${chosen.length} new employers; Georgia asks for ${NEEDED}.`);
  if (days < NEEDED) warnings.push(`Contacts are on ${days} different days; Georgia asks for ${NEEDED}.`);
  const loose = events.filter((e) => e.kind === 'application' && !e.opportunityId && inWeek(e));
  if (loose.length) warnings.push(`${loose.length} applications this week are not linked to a job, so they are not listed: ${loose.map((e) => e.summary).join(' | ')}`.slice(0, 600));
  return {
    weekStart, weekEnding, employers: chosen.length, days, requirementMet: chosen.length >= NEEDED && days >= NEEDED,
    warnings,
    contacts: chosen.map((c) => toEntry(c.o, c.day, events.filter((e) => e.opportunityId === c.o._id))),
    alsoPossible: spare.map((c) => ({ opportunityId: c.o._id, name: c.name, date: usDate(c.day) })),
    leftOut
  };
}

function weekFrom(date) {
  if (!date) return lastFinishedWeek();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new MemoryError('Give the date as YYYY-MM-DD, any day in the week.');
  return saturdayOf(date);
}

async function getUiWeek({ date } = {}) {
  const weekEnding = weekFrom(date);
  const [opportunities, events, filing] = await Promise.all([
    Opportunity.find().select('-jobDescription').lean(), Event.find().lean(), UiFiling.findById(weekEnding).lean()
  ]);
  const week = buildWeek(opportunities, events, weekEnding);
  log.ok('unemployment week', { ending: weekEnding, employers: week.employers, days: week.days, filed: Boolean(filing) });
  for (const warning of week.warnings) log.warn('unemployment week', { problem: warning.slice(0, 80) });
  return {
    ...week, weekIsOver: weekEnding < easternDay(new Date()),
    alreadyFiled: filing ? { confirmation: filing.confirmation, submittedOn: filing.submittedOn, opportunityIds: filing.opportunityIds, payment: filing.payment, notes: filing.notes } : null
  };
}

function mustBeSaturday(weekEnding) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekEnding || '') || Number.isNaN(Date.parse(weekEnding)) || weekday(weekEnding) !== 6) throw new MemoryError('weekEnding must be a Saturday, as YYYY-MM-DD.');
}

// The weekly benefit request, a separate step in MyUI. Only the parts that are given change.
async function saveUiPayment({ weekEnding, submitted, confirmation, grossEarnings }) {
  mustBeSaturday(weekEnding);
  const given = Object.entries({ submitted, confirmation, grossEarnings }).filter(([, value]) => value?.trim());
  if (!given.length) throw new MemoryError('Say when the payment was requested, its confirmation or the earnings reported.');
  const filing = await UiFiling.findById(weekEnding);
  if (!filing) throw new MemoryError(`The work search for the week ending ${weekEnding} is not saved yet. Save that first.`);
  for (const [field, value] of given) filing.set(`payment.${field}`, value.trim());
  await filing.save();
  log.ok('unemployment payment request saved', { ending: weekEnding });
  return { saved: true, weekEnding };
}

// After Dennis submits: keeps the confirmation number and marks the contacts as reported.
async function saveUiFiling({ weekEnding, confirmation, submittedOn, opportunityIds, payment }) {
  mustBeSaturday(weekEnding);
  if (payment && !confirmation && !opportunityIds) return saveUiPayment({ weekEnding, ...payment }); // the work search is saved already
  if (!confirmation) throw new MemoryError('Give the work search confirmation number.');
  if (!opportunityIds?.length) throw new MemoryError('Say which contacts were reported (opportunityIds from get_ui_week).');
  const ids = [...new Set(opportunityIds)];
  const known = await Opportunity.find({ _id: { $in: ids } }).distinct('_id');
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length) throw new MemoryError(`No opportunity "${unknown.join('", "')}".`);
  try {
    await UiFiling.create({ _id: weekEnding, confirmation, submittedOn: submittedOn || easternDay(new Date()), opportunityIds: ids, ...(payment && { payment }) });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    const before = await UiFiling.findById(weekEnding).lean();
    throw new MemoryError(`The week ending ${weekEnding} is already saved with confirmation ${before.confirmation}.`);
  }
  await Opportunity.updateMany({ _id: { $in: ids } }, { 'ui.loggedInMyUI': true });
  log.ok('unemployment filing saved', { ending: weekEnding, contacts: ids.length });
  return { saved: true, weekEnding, confirmation, contacts: ids.length };
}

module.exports = { getUiWeek, saveUiFiling, saveUiPayment, buildWeek, address, lastFinishedWeek, saturdayOf, fit, LIMITS };
