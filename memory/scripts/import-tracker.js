// Copies the tracker into job_memory from memory/private/tracker.json, which
// is personal and never committed.
//   npm run memory:import            shows what would happen, changes nothing
//   npm run memory:import -- --notes the same, with every note, contact and follow-up
//   npm run memory:import -- --save  saves it
// Safe to run again. Until the inbox check goes live the file wins; after that,
// existing records keep what they have, and only what is missing is added.
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Contact, Opportunity, Event, FollowUp, InboxRun, UiFiling, Company, Document, ensureIndexes } = require('../models');
const { saveFollowUp } = require('../services');

const FILE = path.join(__dirname, '..', 'private', 'tracker.json');
const BY = 'tracker-import';

// Everything is checked before anything is saved.
async function problemsIn(data) {
  const problems = [];
  const ids = { contactId: new Set(data.contacts.map((c) => c._id)), opportunityId: new Set(data.opportunities.map((o) => o._id)) };
  const refs = (record, label) => {
    for (const [field, known] of Object.entries(ids)) {
      if (record[field] && !known.has(record[field])) problems.push(`${label}: unknown ${field} ${record[field]}`);
    }
  };
  const valid = async (Model, record, label) => {
    try { await new Model(record).validate(); } catch (err) { problems.push(`${label}: ${err.message}`); }
  };
  for (const c of data.contacts) await valid(Contact, c, c._id);
  for (const o of data.opportunities) {
    await valid(Opportunity, o, o._id);
    for (const contactId of o.contactIds || []) refs({ contactId }, o._id);
  }
  for (const e of data.events) { await valid(Event, { ...e, source: 'import', loggedBy: BY }, e.sourceId); refs(e, e.sourceId); }
  for (const u of data.uiFilings) { await valid(UiFiling, u, `week ${u._id}`); for (const opportunityId of u.opportunityIds) refs({ opportunityId }, `week ${u._id}`); }
  for (const c of data.companies) await valid(Company, c, c._id);
  for (const d of data.documents) await valid(Document, d, d._id);
  for (const f of data.followUps) { await valid(FollowUp, { ...f, createdBy: BY }, f.what); refs(f, f.what); }
  return problems;
}

const isBlank = (value) => { const plain = JSON.stringify(value); return plain === undefined || plain === 'null' || plain === '{}'; };

async function put(Model, filter, record, fileWins) {
  const existing = await Model.findOne(filter);
  if (!existing) { await Model.create(record); return 'added'; }
  if (fileWins) existing.set(record);
  else for (const [field, value] of Object.entries(record)) if (isBlank(existing[field])) existing.set(field, value);
  if (!existing.isModified()) return fileWins ? 'same' : 'kept';
  await existing.save();
  return 'updated';
}

async function save(data) {
  await connect();
  await ensureIndexes();
  const fileWins = !await InboxRun.exists({});
  if (!fileWins) log.warn('the inbox check is live: existing records are kept, and only blanks are filled in');
  const importAll = async (name, Model, records, filterOf, wins = fileWins) => {
    const counts = { added: 0, updated: 0, same: 0, kept: 0 };
    for (const record of records) counts[await put(Model, filterOf(record), record, wins)] += 1;
    log.ok(name, counts);
  };
  const byId = ({ _id }) => ({ _id });
  await importAll('contacts', Contact, data.contacts, byId);
  await importAll('opportunities', Opportunity, data.opportunities, byId);
  await importAll('events', Event, data.events.map((e) => ({ ...e, source: 'import', loggedBy: BY })), ({ source, sourceId }) => ({ source, sourceId }));
  await importAll('unemployment weeks', UiFiling, data.uiFilings, byId);
  // Nothing else writes these two yet, so the tracker always wins.
  await importAll('target companies', Company, data.companies, byId, true);
  await importAll('resume versions', Document, data.documents, byId, true);

  for (const followUp of data.followUps) {
    // Once imported, a follow-up lives in the database: never bring back a closed one.
    const { opportunityId = null, contactId = null } = followUp;
    if (await FollowUp.exists({ opportunityId, contactId })) { log.skip('follow-up already there', { opportunity: opportunityId || contactId }); continue; }
    await saveFollowUp({ ...followUp, createdBy: BY });
  }

  const [contacts, opportunities, events, followUps, uiFilings, companies, documents] = await Promise.all([
    Contact.countDocuments({ _id: { $in: data.contacts.map((c) => c._id) } }),
    Opportunity.countDocuments({ _id: { $in: data.opportunities.map((o) => o._id) } }),
    Event.countDocuments({ source: 'import' }),
    FollowUp.countDocuments({ createdBy: BY }),
    UiFiling.countDocuments({ _id: { $in: data.uiFilings.map((u) => u._id) } }),
    Company.countDocuments({ _id: { $in: data.companies.map((c) => c._id) } }),
    Document.countDocuments({ _id: { $in: data.documents.map((d) => d._id) } })
  ]);
  const right = contacts === data.contacts.length && opportunities === data.opportunities.length && events === data.events.length && followUps === data.followUps.length && uiFilings === data.uiFilings.length
    && companies === data.companies.length && documents === data.documents.length;
  (right ? log.ok : log.fail)(right ? 'PASS  everything in the file is in the database' : 'FAIL  counts do not match the file', { contacts, opportunities, events, followUps, uiFilings, companies, documents });
  if (!right) process.exitCode = 1;
}

function show(data) {
  console.log(`\n${data.rows} tracker rows -> ${data.opportunities.length} opportunities, ${data.events.length} events, ${data.contacts.length} contacts, ${data.followUps.length} follow-ups, ${data.companies.length} target companies, ${data.documents.length} resume versions\n`);
  console.table(data.opportunities.map((o) => ({
    company: o.company.slice(0, 32), via: (o.via || '').slice(0, 22), role: (o.role || '').slice(0, 38), status: o.status,
    events: data.events.filter((e) => e.opportunityId === o._id).length, followUp: (data.followUps.find((f) => f.opportunityId === o._id)?.dueAt || '').slice(0, 10)
  })));
}

// The whole file in readable form. --notes toast shows only matching jobs.
function showNotes(data, search) {
  const person = (id) => {
    const c = data.contacts.find((x) => x._id === id);
    return [c.name, c.title, c.company, ...(c.emails || []), c.phone].filter(Boolean).join(', ');
  };
  const day = (date) => date.slice(0, 10);
  const line = (label, value) => { if (value) console.log(`  ${(label && `${label}:`).padEnd(11)}${value}`); };
  const wanted = (o) => !search || `${o.company} ${o.via || ''} ${o.role || ''}`.toLowerCase().includes(search);
  const jobs = data.opportunities.filter(wanted);
  for (const o of jobs) {
    console.log(`\n${'='.repeat(70)}\n${o.company}${o.via ? ` (via ${o.via})` : ''}: ${o.role}`);
    line('Status', `${o.status}  (tracker: ${o.statusNote})`);
    line('Location', [o.location, o.workMode].filter(Boolean).join(', '));
    line('Pay', o.pay);
    line('Resume', o.resume?.version || 'none sent');
    line('', o.resume?.url);
    line('Cover', o.coverLetterUrl);
    line('Posting', o.postingUrl);
    line('Job desc', o.jobDescription && `saved, ${o.jobDescription.length} characters`);
    for (const id of o.contactIds || []) line('Contact', person(id));
    for (const f of data.followUps.filter((x) => x.opportunityId === o._id)) line('Follow up', `${day(f.dueAt)}  ${f.what}`);
    for (const e of data.events.filter((x) => x.opportunityId === o._id)) {
      console.log(e.trackerRow || e.sourceId.startsWith('activity-') ? `\n  ${day(e.at)}  ${e.kind}, ${e.channel}` : '    (note continues)');
      for (const [cell, value] of Object.entries(e.trackerRow || {})) console.log(`    ${`${cell}:`.padEnd(15)}${value}`);
      console.log(`    ${'notes:'.padEnd(15)}${e.summary}`);
    }
  }
  if (!jobs.length) console.log(`\nNo job matches "${search}"`);
  if (search) return;
  const linked = new Set(data.opportunities.flatMap((o) => o.contactIds || []));
  console.log(`\n${'='.repeat(70)}\nOther contacts (networking)`);
  for (const c of data.contacts.filter((x) => !linked.has(x._id))) console.log(`  ${person(c._id)}  [${c.connection}]`);
  for (const f of data.followUps.filter((x) => !x.opportunityId)) line('Follow up', `${day(f.dueAt)}  ${person(f.contactId)}: ${f.what}`);
  console.log('');
}

(async () => {
  if (!fs.existsSync(FILE)) throw new Error('memory/private/tracker.json is missing');
  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const notes = process.argv.indexOf('--notes');
  if (notes > -1) showNotes(data, (process.argv[notes + 1] || '').replace(/^--.*/, '').toLowerCase());
  else show(data);
  const problems = await problemsIn(data);
  for (const problem of problems) log.fail(problem);
  if (problems.length) throw new Error(`${problems.length} problems in the file; nothing was saved`);
  log.ok('PASS  every record is valid');
  if (!process.argv.includes('--save')) { log.step('nothing saved. To save it: npm run memory:import -- --save'); return; }
  await save(data);
})()
  .catch((err) => { log.fail('import stopped', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
