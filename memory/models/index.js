// Data shapes for the job_memory database. See the build map for how each
// tracker column gets here.
const { Schema } = require('mongoose');
const { connection } = require('../db');
const log = require('../log');
const { TRACKS, SEGMENTS, STAGES, STATUSES, SOURCES, CHANNELS, WORK_MODES, FEED_TYPES, POST_STATUSES, slugId, slugRef, safeText, schemaOptions } = require('./fields');

// A person.
const contactSchema = new Schema({
  _id: slugId,
  name: safeText(120, { required: true }),
  company: safeText(120),
  title: safeText(200),
  emails: [{ type: String, lowercase: true, trim: true, match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Not a valid email address'] }],
  phone: safeText(40),
  linkedinUrl: safeText(300),
  track: { type: String, enum: TRACKS, default: 'job' }, // people saved before this field have none: they are job contacts
  connection: { type: String, enum: ['none', 'suggested', 'pending', 'connected'], default: 'none' },
  requestedAt: Date, // when the connection request went out
  connectedAt: Date,
  flagged: { type: Boolean, default: false }, // likely scam
  lastContactAt: Date,
  notes: safeText(2000)
}, schemaOptions);
contactSchema.index({ emails: 1 });
contactSchema.index({ company: 1 });

// One job or recruiter conversation. Its history lives in events.
const opportunitySchema = new Schema({
  _id: slugId,
  company: safeText(150, { required: true }),
  via: safeText(150), // agency
  role: safeText(200),
  reqId: safeText(60),
  status: { type: String, enum: STATUSES, required: true },
  statusNote: safeText(200), // the tracker's original wording
  location: safeText(200),
  employerAddress: safeText(200), // street, city, state and zip, for unemployment reports
  workMode: { type: String, enum: WORK_MODES },
  pay: safeText(150),
  postingUrl: safeText(500),
  foundVia: safeText(60), // how Dennis found the job, e.g. LinkedIn
  contactIds: [slugRef],
  resume: { version: safeText(120), url: safeText(500), fileId: slugRef }, // a Drive link, or a file in "files"
  coverLetterUrl: safeText(500),
  coverLetterFileId: slugRef,
  jobDescription: safeText(20000),
  firstContactAt: Date,
  appliedAt: Date,
  ui: { // Georgia unemployment
    countsAsContact: { type: Boolean, default: true },
    loggedInMyUI: { type: Boolean, default: false }
  }
}, schemaOptions);
opportunitySchema.index({ status: 1, updatedAt: -1 });
opportunitySchema.index({ company: 1 });

// Something that happened: a message, call, application or decision.
const eventSchema = new Schema({
  source: { type: String, enum: SOURCES, required: true },
  sourceId: { type: String, required: true, maxlength: 300 },
  threadId: { type: String, maxlength: 300 },
  at: { type: Date, required: true },
  kind: { type: String, enum: ['message', 'call', 'application', 'interview', 'decision', 'post', 'note'], required: true },
  channel: { type: String, enum: CHANNELS },
  direction: { type: String, enum: ['in', 'out'] },
  triage: { type: String, enum: ['act_on', 'fyi'] },
  contactId: slugRef,
  opportunityId: slugRef,
  summary: safeText(1000, { required: true }), // never the full email
  messageText: safeText(8000), // the exact words, when they were given
  link: safeText(500),
  draft: {
    where: { type: String, enum: ['gmail', 'mail', 'report'] },
    status: { type: String, enum: ['saved', 'sent', 'dropped'] }
  },
  redFlags: [safeText(200)],
  trackerRow: { // imported events only: the Sheet's cells exactly as written (notes are in summary)
    type: new Schema(Object.fromEntries(['date', 'employer', 'addressPhone', 'newOrFollowUp', 'jobTitle', 'method',
      'contactPerson', 'contactInfo', 'status', 'resumeVersion', 'loggedInMyUI'].map((cell) => [cell, safeText(1000)])),
    { _id: false, strict: 'throw' })
  },
  loggedBy: { type: String, required: true, maxlength: 60 }
}, schemaOptions);
eventSchema.index({ source: 1, sourceId: 1 }, { unique: true }); // the same message is never saved twice
eventSchema.index({ opportunityId: 1, at: -1 });
eventSchema.index({ contactId: 1, at: -1 });
eventSchema.index({ at: -1 });

// Something to chase. The calendar shows it; this record is the truth.
const followUpSchema = new Schema({
  // Who and what it is about, e.g. "toast-onboarding-iii|jake-kleiner".
  subject: { type: String, required: true, maxlength: 210 },
  opportunityId: slugRef,
  contactId: slugRef,
  what: safeText(300, { required: true }),
  dueAt: { type: Date, required: true },
  attempt: { type: Number, min: 1, max: 2, default: 1 },
  closesOn: { type: String, enum: ['reply', 'sent', 'manual'], default: 'reply' }, // what ends it
  status: { type: String, enum: ['open', 'done', 'dropped'], default: 'open' },
  closedAt: Date,
  calendarEventId: { type: String, maxlength: 200 },
  calendarPending: { type: Boolean, default: false }, // the calendar still has to catch up
  createdBy: { type: String, required: true, maxlength: 60 }
}, schemaOptions);
// Only one open follow-up per person and opportunity.
followUpSchema.index({ subject: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });
followUpSchema.index({ status: 1, dueAt: 1 });
followUpSchema.pre('validate', function setSubject() {
  if (!this.opportunityId && !this.contactId) {
    this.invalidate('opportunityId', 'A follow-up needs an opportunity or a contact');
    return;
  }
  this.subject = `${this.opportunityId || ''}|${this.contactId || ''}`;
});

// One inbox check: what was reached, and where each source left off.
const sourceResult = new Schema({
  reached: { type: Boolean, required: true },
  handledThrough: Date, // the next run starts here
  read: { type: Number, min: 0, default: 0 },
  saved: { type: Number, min: 0, default: 0 },
  ignored: { type: Number, min: 0, default: 0 },
  problem: safeText(300)
}, { _id: false, strict: 'throw' });
const inboxRunSchema = new Schema({
  startedAt: { type: Date, required: true },
  finishedAt: Date,
  status: { type: String, enum: ['running', 'done', 'failed'], default: 'running' },
  sources: { gmail: sourceResult, icloud: sourceResult, linkedin: sourceResult }
}, schemaOptions);
inboxRunSchema.index({ startedAt: -1 });

// A week reported to Georgia unemployment. The id is the Saturday it ends on.
const day = { type: String, required: true, match: [/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'] };
const uiFilingSchema = new Schema({
  _id: day,
  submittedOn: day,
  confirmation: safeText(60, { required: true }),
  opportunityIds: [slugRef],
  payment: { submitted: safeText(120), confirmation: safeText(200), grossEarnings: safeText(40) }, // the weekly benefit request
  notes: safeText(2000)
}, schemaOptions);

// A company worth approaching. Its people are contacts; this keeps the reasons and the outreach notes.
const companySchema = new Schema({
  _id: slugId,
  name: safeText(150, { required: true }),
  tier: safeText(60),
  whatTheyDo: safeText(500),
  whyFit: safeText(1000),
  location: safeText(300),
  targetRoles: safeText(500),
  whereToLook: safeText(300),
  status: safeText(1000),
  outreach: safeText(4000),
  notes: safeText(4000),
  board: { // its public job feed, see services/jobBoards.js
    type: { type: String, enum: FEED_TYPES },
    token: { type: String, match: [/^\w[\w. -]{0,79}$/, 'Not a valid feed name'] }
  },
  checkPages: Boolean, // false: only a contact, so there is no careers page to look at
  pagesCheckedAt: Date // when its careers page was last looked at, if it has no feed
}, schemaOptions);
companySchema.index({ name: 1 });

// A company that could become a Cyrus Group client. Its people are contacts with the track "client".
const prospectSchema = new Schema({
  _id: slugId,
  name: safeText(150, { required: true }),
  segment: { type: String, enum: SEGMENTS, required: true },
  website: safeText(300),
  location: safeText(200),
  size: safeText(100), // as shown by the company or LinkedIn, e.g. "11-50 employees"
  problem: safeText(600), // the one thing that was seen and could be fixed
  evidenceUrl: safeText(500), // where it was seen
  systems: safeText(300), // tools they already use
  offer: safeText(300),
  quote: { type: Number, min: 0, max: 1000000 }, // dollars; the price agreed once it is won
  stage: { type: String, enum: STAGES, default: 'found' },
  stageHistory: [new Schema({ stage: { type: String, enum: STAGES, required: true }, at: { type: Date, required: true }, by: safeText(60) }, { _id: false })],
  closedReason: safeText(300),
  contactIds: [slugRef],
  notes: safeText(2000),
  loggedBy: { type: String, required: true, maxlength: 60 }
}, schemaOptions);
prospectSchema.index({ contactIds: 1 });

// Every job the scout has judged, so it is never shown twice. The ones worth showing are also opportunities.
const postingSchema = new Schema({
  _id: { type: String, required: true, maxlength: 200 }, // company|role
  company: safeText(150, { required: true }),
  role: safeText(200, { required: true }),
  url: safeText(500),
  result: { type: String, enum: ['shown', 'passed'], required: true },
  reason: safeText(300),
  opportunityId: slugRef,
  loggedBy: { type: String, required: true, maxlength: 60 }
}, schemaOptions);
postingSchema.index({ createdAt: -1 });

// A file he reuses: base resumes, and the career profile (with its older versions). What was sent for a job is on the opportunity.
const documentSchema = new Schema({
  _id: slugId,
  kind: { type: String, enum: ['resume', 'profile'], required: true },
  name: safeText(120, { required: true }),
  useFor: safeText(500),
  leadWith: safeText(500),
  status: safeText(200),
  url: safeText(500),
  text: safeText(40000),
  history: { type: [new Schema({ text: String, savedAt: Date }, { _id: false })], default: undefined }
}, schemaOptions);

// A LinkedIn post he drafted, published or decided not to use.
const postSchema = new Schema({
  _id: slugId,
  topic: safeText(200, { required: true }),
  status: { type: String, enum: POST_STATUSES, default: 'draft' },
  text: safeText(3000), // LinkedIn's own limit
  url: safeText(500), // the live post
  postedAt: Date,
  ideasUrl: safeText(500), // where the idea came from
  notes: safeText(1000),
  loggedBy: { type: String, required: true, maxlength: 60 }
}, schemaOptions);

// The exact PDF that was sent for a job. Never replaced: a new version is a new record.
const fileSchema = new Schema({
  _id: slugId,
  opportunityId: { ...slugRef, required: true },
  kind: { type: String, enum: ['resume', 'cover_letter'], required: true },
  name: safeText(150, { required: true }),
  bytes: { type: Number, required: true },
  pages: Number,
  text: safeText(60000), // so it can be read and searched
  data: { type: Buffer, required: true }
}, schemaOptions);
fileSchema.index({ opportunityId: 1 });

const models = {
  Contact: connection.model('Contact', contactSchema, 'contacts'),
  Opportunity: connection.model('Opportunity', opportunitySchema, 'opportunities'),
  Event: connection.model('Event', eventSchema, 'events'),
  FollowUp: connection.model('FollowUp', followUpSchema, 'follow_ups'),
  InboxRun: connection.model('InboxRun', inboxRunSchema, 'inbox_runs'),
  UiFiling: connection.model('UiFiling', uiFilingSchema, 'ui_filings'),
  Company: connection.model('Company', companySchema, 'companies'),
  Prospect: connection.model('Prospect', prospectSchema, 'prospects'),
  Posting: connection.model('Posting', postingSchema, 'postings'),
  Document: connection.model('Document', documentSchema, 'documents'),
  Post: connection.model('Post', postSchema, 'posts'),
  StoredFile: connection.model('StoredFile', fileSchema, 'files')
};

async function ensureIndexes() {
  for (const model of Object.values(models)) {
    await model.createIndexes();
    log.ok('collection ready', { name: model.collection.name, indexes: model.schema.indexes().length + 1 });
  }
}

module.exports = { ...models, ensureIndexes };
