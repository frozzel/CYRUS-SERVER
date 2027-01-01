// Compares every field of the import file with what is in the database, then
// checks links between records and the calendar. Changes nothing.
//   npm run memory:check:data
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Contact, Opportunity, Event, FollowUp, InboxRun, UiFiling, Company, Document, Prospect } = require('../models');
const { missingDocuments } = require('../services');
const { getCalendar } = require('../services/calendar');

const FILE = path.join(__dirname, '..', 'private', 'tracker.json');
const BY = 'tracker-import';
let passed = 0;
let failed = 0;
function result(name, problems, info) {
  for (const problem of problems) log.fail(problem);
  if (problems.length) { failed += 1; log.fail(`FAIL  ${name}`, { problems: problems.length }); }
  else { passed += 1; log.ok(`PASS  ${name}`, info); }
}

const plain = (value) => JSON.parse(JSON.stringify(value ?? null)); // dates become text on both sides

// Each field in the file against the same field in the database. Contents are not printed.
// Once the inbox check is live, a changed value is normal, so it is listed but only a lost one fails.
function compare(name, records, stored, idField, live) {
  const problems = [];
  let fields = 0;
  let changed = 0;
  const byId = new Map(stored.map((r) => [r[idField], r]));
  for (const record of records) {
    const found = byId.get(record[idField]);
    if (!found) { problems.push(`${name} ${record[idField]}: not in the database`); continue; }
    for (const [field, value] of Object.entries(record)) {
      fields += 1;
      if (isDeepStrictEqual(plain(value), plain(found[field]))) continue;
      if (live && found[field] !== undefined && found[field] !== null) { changed += 1; log.skip('changed since the import', { record: record[idField], field }); }
      else problems.push(`${name} ${record[idField]}: "${field}" is different`);
    }
  }
  result(live ? `${name}: nothing from the file is lost` : `${name}: every field matches the file`, problems, { records: records.length, fields, ...(live && { changed }) });
}

(async () => {
  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  await connect();
  const [contacts, opportunities, events, followUps, runs, uiFilings, companies, documents] = await Promise.all(
    [Contact, Opportunity, Event, FollowUp, InboxRun, UiFiling, Company, Document].map((Model) => Model.find().lean()));
  console.log('');
  log.step('in the database', { contacts: contacts.length, opportunities: opportunities.length, events: events.length, followUps: followUps.length, inboxRuns: runs.length, uiFilings: uiFilings.length, companies: companies.length, documents: documents.length });

  const live = runs.length > 0;
  compare('contacts', data.contacts, contacts, '_id', live);
  compare('opportunities', data.opportunities, opportunities, '_id', live);
  compare('events', data.events, events.filter((e) => e.source === 'import'), 'sourceId');

  compare('unemployment weeks', data.uiFilings, uiFilings, '_id', live);
  compare('target companies', data.companies, companies, '_id', live);
  compare('resume versions', data.documents, documents, '_id', live);

  const key = (f) => `${f.opportunityId || ''}|${f.contactId || ''}`;
  compare('follow-ups', data.followUps.map((f) => ({ ...f, subject: key(f), status: 'open' })), followUps.filter((f) => f.createdBy === BY), 'subject', live);

  // Nothing that shouldn't be there: leftover tests, or imported records no longer in the file.
  const known = (list, field) => new Set(list.map((r) => r[field]));
  const [cIds, oIds, eIds] = [known(data.contacts, '_id'), known(data.opportunities, '_id'), known(data.events, 'sourceId')];
  result('nothing extra or left over from tests', [
    ...(runs.length ? [] : [...contacts.filter((c) => !cIds.has(c._id)), ...opportunities.filter((o) => !oIds.has(o._id))].map((r) => `unexpected record ${r._id}`)),
    ...events.filter((e) => e.source === 'import' && !eIds.has(e.sourceId)).map((e) => `imported event not in the file: ${e.sourceId}`),
    ...[...contacts, ...opportunities].filter((r) => r._id.startsWith('zz-')).map((r) => `test record left behind: ${r._id}`)
  ]);

  const [haveContact, haveOpp] = [known(contacts, '_id'), known(opportunities, '_id')];
  const broken = [];
  for (const r of [...events, ...followUps]) {
    if (r.contactId && !haveContact.has(r.contactId)) broken.push(`${r._id}: contact ${r.contactId} doesn't exist`);
    if (r.opportunityId && !haveOpp.has(r.opportunityId)) broken.push(`${r._id}: opportunity ${r.opportunityId} doesn't exist`);
  }
  for (const o of opportunities) for (const id of o.contactIds || []) if (!haveContact.has(id)) broken.push(`${o._id}: contact ${id} doesn't exist`);
  for (const p of await Prospect.find().lean()) for (const id of p.contactIds || []) if (!haveContact.has(id)) broken.push(`client company ${p._id}: contact ${id} doesn't exist`);
  for (const o of opportunities) if (!events.some((e) => e.opportunityId === o._id)) broken.push(`${o._id}: has no history`);
  result('every link between records works', broken);

  const calendar = getCalendar();
  if (calendar) {
    const problems = [];
    const open = followUps.filter((f) => f.status === 'open');
    for (const f of open) {
      try {
        const event = await calendar.get(f);
        if (event.status === 'cancelled') problems.push(`follow-up ${f.subject}: its calendar event was deleted`);
        else if (new Date(event.start.dateTime).getTime() !== f.dueAt.getTime()) problems.push(`follow-up ${f.subject}: the calendar shows a different time`);
      } catch (err) { problems.push(`follow-up ${f.subject}: ${err.message}`); }
    }
    result('every open follow-up is on the calendar at the right time', problems, { followUps: open.length });
  }

  result('every open application has its resume and job description',
    (await missingDocuments()).map((o) => `${o.opportunityId}: missing ${o.missing.join(' and ')}`));
})()
  .catch((err) => { failed += 1; log.fail('check stopped', { reason: err.message }); })
  .finally(async () => {
    await disconnect().catch(() => {});
    console.log('');
    (failed ? log.fail : log.ok)(`${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
