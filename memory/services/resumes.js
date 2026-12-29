// The base resumes he tailors from, old ones included, and where each was sent.
const { Document, Opportunity } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { MemoryError } = require('./errors');

// The part of a Drive link that belongs to one file, however the link is written.
const fileOf = (url) => /\/d\/([\w-]{20,})/.exec(url || '')?.[1] || url;
const isReady = (r) => /^ready/i.test(r.status || '');

// Works on plain records, so it can be tested without a database.
function buildResumeList({ resumes, jobs }) {
  return resumes.map(({ _id, name, useFor, leadWith, status, url }) => ({
    resumeId: _id, name, useFor, leadWith, status, url, ready: isReady({ status }),
    sentTo: url ? jobs.filter((o) => o.resume?.url && fileOf(o.resume.url) === fileOf(url)).map((o) => ({ opportunityId: o._id, company: o.company, role: o.role })) : []
  })).sort((a, b) => b.ready - a.ready || a.name.localeCompare(b.name));
}

async function listResumes() {
  const [resumes, jobs] = await Promise.all([Document.find({ kind: 'resume' }).lean(), Opportunity.find({ 'resume.url': { $exists: true } }).select('company role resume').lean()]);
  log.ok('resume list ready', { resumes: resumes.length });
  return { resumes: buildResumeList({ resumes, jobs }) };
}

// Adds a version, or changes its notes. Past applications link to the files, so a link never changes.
async function saveResume({ name, ...details }) {
  const _id = `resume-${slugify(name)}`;
  if (_id === 'resume-') throw new MemoryError('Give the name of the version, such as "Tech (Jan 2027 v3)".');
  const set = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
  if (set.url && !/^https?:\/\//i.test(set.url)) throw new MemoryError('url must be a web link.');
  const before = await Document.findById(_id).lean();
  if (before?.url && set.url && fileOf(before.url) !== fileOf(set.url)) throw new MemoryError(`"${before.name}" already has another file, and past applications may link to it. Save the new file as a new version.`);
  if (!before) await Document.create({ _id, kind: 'resume', name: name.trim(), ...set });
  else if (Object.keys(set).length) await Document.updateOne({ _id }, { $set: set }, { runValidators: true });
  log.ok(before ? 'resume version updated' : 'resume version added', { id: _id });
  return { saved: true, added: !before, resumeId: _id };
}

module.exports = { listResumes, saveResume, buildResumeList };
