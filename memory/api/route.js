// The dashboard, mounted at /memory/dashboard in server.js: a page and the JSON
// it needs. Like the MCP tools, it only checks input and calls memory/services.
const path = require('path');
const express = require('express');
const db = require('../db');
const log = require('../log');
const realServices = require('../services');
const { safeMessage } = require('../services/errors');
const { MAX_BYTES } = require('../services/files');
const { validate } = require('../mcp/validate');
const { STATUSES, WORK_MODES, POST_STATUSES, SEGMENTS, STAGES } = require('../models/fields');
const { createSignIn, signOut, requireSignIn } = require('./session');

const PAGE = path.join(__dirname, '..', 'dashboard');
const BY = 'dashboard';

const text = { type: 'string' };
const object = (properties, required = []) => ({ type: 'object', properties, required });
const JOB = {
  status: { type: 'string', enum: STATUSES }, statusNote: text, appliedAt: text, company: text, via: text, role: text, reqId: text,
  resumeVersion: text, resumeUrl: text, coverLetterUrl: text, jobDescription: text, postingUrl: text, foundVia: text,
  employerAddress: text, location: text, workMode: { type: 'string', enum: WORK_MODES }, pay: text
};
const NEW_JOB = object(JOB, ['company', 'role']);
const JOB_CHANGE = object(JOB);
const NOTE = object({ summary: text, noteId: text }, ['summary', 'noteId']);
const COMPANY = { tier: text, whatTheyDo: text, whyFit: text, location: text, targetRoles: text, whereToLook: text, notes: text, feed: text, checkPages: { type: 'boolean' } };
const NEW_COMPANY = object({ name: text, ...COMPANY }, ['name']);
const COMPANY_CHANGE = object(COMPANY);
const PAYMENT = object({ weekEnding: text, submitted: text, confirmation: text, grossEarnings: text }, ['weekEnding']);
const POST = { topic: text, status: { type: 'string', enum: POST_STATUSES }, text, url: text, postedAt: text, ideasUrl: text, notes: text };
const NEW_POST = object(POST, ['topic']);
const POST_CHANGE = object(POST);
const PROSPECT = {
  segment: { type: 'string', enum: SEGMENTS }, stage: { type: 'string', enum: STAGES }, website: text, location: text, size: text, problem: text, evidenceUrl: text,
  systems: text, offer: text, quote: { type: 'number' }, closedReason: text, note: text
};
const NEW_PROSPECT = object({ name: text, ...PROSPECT }, ['name', 'segment']);
const PROSPECT_CHANGE = object(PROSPECT);
const FACT = object({ find: text, replace: text }, ['find', 'replace']);
const FOLLOW_UP = object({
  action: { type: 'string', enum: ['set', 'done'] }, opportunityId: text, contactId: text, what: text, inWorkingDays: { type: 'integer' }
}, ['action']);

function headers(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
  });
  next();
}

// Another website can't add this header, so it can't make a signed-in browser change anything.
function fromOurPage(req, res, next) {
  if (req.method === 'GET' || req.get('x-dashboard') === '1') return next();
  return res.status(403).json({ error: 'Not allowed.' });
}

// Tests pass their own connect and services.
function createRouter({ connect = db.connect, services = realServices } = {}) {
  const api = express.Router();
  const answer = (name, run) => async (req, res) => {
    const started = Date.now();
    try {
      log.step(`dashboard ${name}`);
      await connect();
      res.json(await run(req));
      log.ok(`dashboard ${name} finished`, { ms: Date.now() - started });
    } catch (err) {
      const { message, known } = safeMessage(err);
      log.fail(`dashboard ${name} failed`, { reason: err.message });
      res.status(known ? 400 : 500).json({ error: message });
    }
  };

  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, fromOurPage);
  api.post('/sign-in', createSignIn());
  api.post('/sign-out', signOut);
  api.use(requireSignIn);
  api.get('/overview', answer('overview', async () => {
    const [briefing, jobs, network, clients] = await Promise.all([services.getBriefing({ days: 30 }), services.listOpportunities(), services.getNetwork(), services.getNetwork({ track: 'client' })]);
    return { briefing, jobs, network, clients, statuses: STATUSES };
  }));
  api.get('/jobs/:id', answer('job', (req) => services.getOpportunity({ opportunityId: req.params.id })));
  api.post('/jobs', answer('add job', (req) => services.saveOpportunity({ ...validate(NEW_JOB, req.body || {}), loggedBy: BY })));
  api.post('/jobs/:id', answer('change job', (req) => services.saveOpportunity({ ...validate(JOB_CHANGE, req.body || {}), opportunityId: req.params.id, loggedBy: BY })));
  // The file itself is the body. Everything else about it is in the address.
  api.post('/jobs/:id/files', express.raw({ type: 'application/pdf', limit: MAX_BYTES }), answer('file', (req) => services.saveFile({
    opportunityId: req.params.id, kind: String(req.query.kind || ''), name: String(req.query.name || ''), data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  })));
  api.get('/files/:id', async (req, res) => {
    try {
      await connect();
      const file = await services.getFile({ fileId: req.params.id, withData: true });
      res.removeHeader('Content-Security-Policy'); // it stops the browser's own PDF viewer
      res.type('application/pdf').set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
      res.send(file.data);
      log.ok('dashboard file opened');
    } catch (err) {
      log.fail('dashboard file failed', { reason: err.message });
      const { message, known } = safeMessage(err);
      res.status(known ? 404 : 500).json({ error: message });
    }
  });
  // The page makes the noteId, so a double click saves one note.
  api.post('/jobs/:id/notes', answer('note', async (req) => {
    const { summary, noteId } = validate(NOTE, req.body || {});
    const { saved } = await services.logEvent({ source: 'manual', sourceId: `dashboard-${noteId}`.slice(0, 100), at: new Date().toISOString(), kind: 'note', opportunityId: req.params.id, summary, loggedBy: BY });
    return { saved };
  }));
  api.get('/people', answer('people search', ({ query }) => services.searchPeople({ search: typeof query.search === 'string' ? query.search : '' })));
  api.get('/people/:id', answer('person', (req) => services.getPerson({ contactId: req.params.id })));
  api.post('/follow-ups', answer('follow-up', async (req) => {
    const { result, followUp, calendar } = await services.saveFollowUp({ ...validate(FOLLOW_UP, req.body || {}), createdBy: BY });
    return { result, calendar, dueAt: followUp?.dueAt };
  }));
  api.get('/companies', answer('companies', () => services.listCompanies()));
  api.post('/companies', answer('add company', (req) => services.saveCompany({ ...validate(NEW_COMPANY, req.body || {}), careful: true })));
  api.post('/companies/:id', answer('change company', (req) => services.saveCompany({ ...validate(COMPANY_CHANGE, req.body || {}), companyId: req.params.id, careful: true })));
  api.get('/clients', answer('clients', () => services.getProspects()));
  api.post('/clients', answer('add client company', (req) => services.saveProspect({ ...validate(NEW_PROSPECT, req.body || {}), loggedBy: BY })));
  api.post('/clients/:id', answer('change client company', (req) => services.saveProspect({ ...validate(PROSPECT_CHANGE, req.body || {}), prospectId: req.params.id, loggedBy: BY })));
  api.get('/resumes', answer('resumes', () => services.listResumes()));
  api.get('/posts', answer('posts', () => services.listPosts()));
  api.post('/posts', answer('add post', (req) => services.savePost({ ...validate(NEW_POST, req.body || {}), loggedBy: BY })));
  api.post('/posts/:id', answer('change post', (req) => services.savePost({ ...validate(POST_CHANGE, req.body || {}), postId: req.params.id, loggedBy: BY })));
  api.get('/activity', answer('activity', ({ query }) => services.listActivity({
    ...(typeof query.show === 'string' && query.show && { show: query.show }), ...(typeof query.search === 'string' && { search: query.search }), ...(query.skip && { skip: Number(query.skip) }), ...(query.limit && { limit: Number(query.limit) })
  })));
  api.get('/profile', answer('profile', () => services.getProfile()));
  api.post('/profile', answer('change profile', (req) => services.updateProfile({ edits: [validate(FACT, req.body || {})] })));
  api.get('/unemployment', answer('unemployment week', (req) => services.getUiWeek(typeof req.query.date === 'string' ? { date: req.query.date } : {})));
  api.post('/unemployment/payment', answer('payment request', (req) => services.saveUiPayment(validate(PAYMENT, req.body || {}))));
  api.use((err, req, res, next) => { // a body that is too large or broken never reaches a route
    if (res.headersSent) return next(err);
    return res.status(err.status || 500).json({ error: err.type === 'entity.too.large' ? 'The file is larger than 5 MB.' : 'That could not be read. Try again.' });
  });
  api.use((req, res) => res.status(404).json({ error: 'There is nothing here.' }));

  const router = express.Router();
  router.use(headers);
  router.use('/api', api);
  router.use(express.static(PAGE)); // adds the last slash to the address by itself; holds no personal data
  return router;
}

module.exports = { createRouter };
