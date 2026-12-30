// Where everything stands: what is due, who needs an answer, what has gone
// quiet, what is missing and how the unemployment week looks. Changes nothing.
const { Opportunity, Contact, Event, FollowUp, InboxRun } = require('../models');
const log = require('../log');
const { easternDay, addDays } = require('./dates');
const { missingDocuments } = require('./documents');
const { getUiWeek } = require('./uiWeek');
const { MemoryError } = require('./errors');

const ACTIVE = ['resume_sent', 'applied', 'recruiter_screen', 'interview', 'offer'];
const OVER = ['not_selected', 'declined', 'flagged'];
const DAY = 24 * 60 * 60 * 1000;
const REPLY_WINDOW = 14 * DAY; // an older message is a follow-up, not a reply
const DECIDE_WINDOW = 14 * DAY; // an older find has probably closed

// Works on plain records, so it can be tested without a database.
function buildBriefing({ jobs, contacts, events, followUps, now, days }) {
  const today = easternDay(now);
  const until = addDays(today, days);
  const jobOf = new Map(jobs.map((o) => [o._id, o]));
  const contactOf = new Map(contacts.map((c) => [c._id, c]));
  const about = ({ opportunityId, contactId }) => {
    const job = jobOf.get(opportunityId);
    const person = contactOf.get(contactId);
    return { opportunityId, contactId, company: job?.company || person?.company, role: job?.role, person: person?.name, ...(person?.track === 'client' && { track: 'client' }) };
  };

  const open = [...followUps].sort((a, b) => a.dueAt - b.dueAt)
    .map((f) => ({ ...about(f), what: f.what, dueAt: f.dueAt, day: easternDay(f.dueAt), attempt: f.attempt }));
  const show = ({ day, ...followUp }) => ({ ...followUp, ...(day < today && { overdue: true }) });

  // A real message with nothing sent back since, unless the job is over or it looks like a scam.
  const sent = events.filter((e) => e.direction === 'out' && ['message', 'call'].includes(e.kind)); // applying is not an answer
  const unanswered = events.filter((e) => e.kind === 'message' && e.direction === 'in' && e.triage === 'act_on' && now - e.at <= REPLY_WINDOW
    && !OVER.includes(jobOf.get(e.opportunityId)?.status) && !contactOf.get(e.contactId)?.flagged
    && !sent.some((s) => s.at >= e.at && (e.contactId ? s.contactId === e.contactId : e.opportunityId && s.opportunityId === e.opportunityId)));
  const newestPerPerson = new Map();
  for (const e of [...unanswered].sort((a, b) => b.at - a.at)) {
    const key = e.contactId || e.opportunityId || String(e._id);
    if (!newestPerPerson.has(key)) newestPerPerson.set(key, { ...about(e), at: e.at, summary: e.summary, link: e.link, draftReady: e.draft?.status === 'saved' });
  }

  // A note of his own is not a sign of life, and one follow-up can cover two jobs with the same person.
  const heard = events.filter((e) => e.kind !== 'note' && e.at <= now);
  const chasing = (o) => open.find((f) => f.opportunityId === o._id) || open.find((f) => f.contactId && o.contactIds?.includes(f.contactId));
  // Someone he can write to: an email, a phone number, a LinkedIn connection, or a person who has written to him.
  const reachable = (id) => {
    const c = contactOf.get(id);
    return Boolean(c && !c.flagged && (c.emails?.length || c.phone || c.connection === 'connected' || events.some((e) => e.contactId === id && e.direction === 'in')));
  };
  const waiting = jobs.filter((o) => ACTIVE.includes(o.status)).map((o) => {
    const last = heard.filter((e) => e.opportunityId === o._id).reduce((max, e) => Math.max(max, +e.at), 0) || +(o.appliedAt || o.firstContactAt || now);
    return {
      opportunityId: o._id, company: o.company, via: o.via, role: o.role, status: o.status, appliedAt: o.appliedAt,
      daysQuiet: Math.floor((now - last) / DAY), followUpDue: chasing(o)?.dueAt,
      ...(!chasing(o) && !(o.contactIds || []).some(reachable) && { noOneToContact: true })
    };
  }).sort((a, b) => b.daysQuiet - a.daysQuiet);

  const byStatus = {};
  for (const o of jobs) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  return {
    today,
    needsReply: [...newestPerPerson.values()],
    dueNow: open.filter((f) => f.day <= today).map(show),
    comingUp: open.filter((f) => f.day > today && f.day <= until).map(show),
    interviews: events.filter((e) => e.kind === 'interview' && e.at >= now).sort((a, b) => a.at - b.at).map((e) => ({ ...about(e), at: e.at, summary: e.summary, link: e.link })),
    toDecide: jobs.filter((o) => o.status === 'found' && now - o.createdAt <= DECIDE_WINDOW).sort((a, b) => b.createdAt - a.createdAt)
      .map((o) => ({ opportunityId: o._id, company: o.company, role: o.role, pay: o.pay, location: o.location, postingUrl: o.postingUrl, why: o.statusNote, foundOn: easternDay(o.createdAt) })),
    waiting,
    nobodyChasing: waiting.filter((o) => !o.followUpDue && !o.noOneToContact).map((o) => o.opportunityId),
    jobsByStatus: byStatus
  };
}

const weekSummary = ({ weekStart, weekEnding, employers, days, requirementMet, contacts, alreadyFiled }) => ({
  weekStart, weekEnding, employers, days, requirementMet,
  missing: contacts.filter((c) => c.missing.length && !alreadyFiled).map((c) => ({ employer: c.employer, missing: c.missing })),
  filed: Boolean(alreadyFiled), confirmation: alreadyFiled?.confirmation
});

async function getBriefing({ days = 7 } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new MemoryError('days must be a whole number from 1 to 30.');
  const now = new Date();
  const [jobs, contacts, events, followUps, run, missing, thisWeek, lastWeek] = await Promise.all([
    Opportunity.find().select('company via role status appliedAt firstContactAt contactIds pay location postingUrl statusNote createdAt').lean(),
    Contact.find().select('name company flagged emails phone connection track').lean(),
    Event.find().select('at kind direction triage contactId opportunityId summary link draft').lean(),
    FollowUp.find({ status: 'open' }).lean(),
    InboxRun.findOne({ status: { $ne: 'running' } }).sort({ startedAt: -1 }).lean(),
    missingDocuments(),
    getUiWeek({ date: easternDay(now) }),
    getUiWeek()
  ]);
  const briefing = buildBriefing({ jobs, contacts, events, followUps, now, days });
  log.ok('briefing ready', { needsReply: briefing.needsReply.length, dueNow: briefing.dueNow.length, comingUp: briefing.comingUp.length, waiting: briefing.waiting.length, missing: missing.length });
  return {
    ...briefing,
    missingDetails: missing.map(({ opportunityId, company, role, missing: details }) => ({ opportunityId, company, role, missing: details })),
    unemployment: { thisWeek: weekSummary(thisWeek), lastFinishedWeek: weekSummary(lastWeek) },
    lastInboxCheck: run && {
      startedAt: run.startedAt, status: run.status,
      notReached: ['gmail', 'icloud', 'linkedin'].filter((source) => !run.sources?.[source]?.reached)
    }
  };
}

module.exports = { getBriefing, buildBriefing };
