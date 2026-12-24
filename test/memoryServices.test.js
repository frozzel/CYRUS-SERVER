const test = require('node:test');
const assert = require('node:assert/strict');
const { slugify, linkedinSourceId } = require('../memory/services/ids');
const { easternDay, isWorkingDay, onWorkingDay, workingDaysFrom } = require('../memory/services/dates');
const { startFrom } = require('../memory/services/inboxRuns');
const { logEvent, findContact } = require('../memory/services');

test('names become readable ids', () => {
  assert.equal(slugify('Kun Zhu, Ph.D.'), 'kun-zhu-ph-d');
  assert.equal(slugify("Jim 'N Nick’s"), 'jim-n-nicks');
  assert.equal(slugify('Luis Nuñez'), 'luis-nunez');
  assert.equal(slugify('  ***  '), '');
});

test('a LinkedIn message gets the same id every time it is read', () => {
  const m = { sender: 'Jane Doe', at: '2026-12-22T14:12:05Z', text: 'Hi  there' };
  assert.equal(linkedinSourceId(m), linkedinSourceId({ ...m, sender: 'JANE DOE', at: '2026-12-22T14:12:59Z', text: ' hi there ' }));
  assert.notEqual(linkedinSourceId(m), linkedinSourceId({ ...m, text: 'Something else' }));
  assert.notEqual(linkedinSourceId(m), linkedinSourceId({ ...m, at: '2026-12-22T14:13:05Z' }));
});

test('working days skip weekends and holidays', () => {
  assert.equal(isWorkingDay('2026-12-23'), true);
  for (const day of ['2026-12-24', '2026-12-25', '2026-12-26', '2027-01-01', '2027-01-18', '2026-11-26', '2026-11-27', '2026-09-07', '2027-05-31']) {
    assert.equal(isWorkingDay(day), false, day);
  }
});

test('follow-ups land at 10 AM Eastern, in winter and summer', () => {
  // Wed Dec 23 + 3 working days skips Dec 24-27: Mon 28, Tue 29, Wed 30.
  assert.equal(workingDaysFrom(new Date('2026-12-23T19:00:00Z'), 3).toISOString(), '2026-12-30T15:00:00.000Z');
  assert.equal(workingDaysFrom(new Date('2026-07-06T19:00:00Z'), 1).toISOString(), '2026-07-07T14:00:00.000Z');
  assert.equal(onWorkingDay(new Date('2027-01-01T15:00:00Z')).toISOString(), '2027-01-04T15:00:00.000Z');
  assert.equal(easternDay(new Date('2026-12-24T03:00:00Z')), '2026-12-23'); // 10 PM ET is still the 23rd
});

test('an inbox source resumes where it left off, within a week', () => {
  const now = new Date('2026-12-23T18:00:00Z');
  const hours = (n) => new Date(now - n * 3600 * 1000);
  assert.deepEqual(startFrom(undefined, now), hours(24));
  assert.deepEqual(startFrom(hours(50), now), hours(50));
  assert.deepEqual(startFrom(hours(24 * 30), now), hours(24 * 7));
});

test('input problems are caught before the database is used', async () => {
  await assert.rejects(findContact({}), /Give an email, a name or a company/);
  await assert.rejects(logEvent({ source: 'gmail', sourceId: 'x' }), /date and time/);
  await assert.rejects(logEvent({ source: 'gmail', sourceId: 'x', kind: 'message', at: '2099-01-01' }), /in the future/);
  await assert.rejects(logEvent({ source: 'linkedin', at: new Date() }), /contact\.name and messageText/);
});

test('an open application without its resume or job description is flagged', () => {
  const { missingFrom } = require('../memory/services/documents');
  const url = 'https://drive.google.com/file/d/x/view';
  assert.deepEqual(missingFrom({ status: 'applied' }), ['resume', 'job description']);
  assert.deepEqual(missingFrom({ status: 'interview', appliedAt: new Date(), resume: { version: 'Tech' }, jobDescription: 'x', ui: { loggedInMyUI: true } }), ['resume']);
  assert.deepEqual(missingFrom({ status: 'applied', resume: { version: 'Tech', url }, jobDescription: 'x' }), []);
  assert.deepEqual(missingFrom({ status: 'inquiry' }), [], 'nothing was sent');
  assert.deepEqual(missingFrom({ status: 'not_selected', appliedAt: new Date() }), [], 'closed');
});

test('what the unemployment report needs is flagged too, until the week is reported', () => {
  const { missingFrom } = require('../memory/services/documents');
  const ready = { status: 'applied', appliedAt: new Date(), resume: { version: 'Tech', url: 'https://x' }, jobDescription: 'x' };
  assert.deepEqual(missingFrom({ ...ready, location: 'Remote' }), ['employer address', 'how he found the job', 'posting link']);
  assert.deepEqual(missingFrom({ ...ready, employerAddress: '333 Summer Street, Boston, MA 02210', foundVia: 'LinkedIn', postingUrl: 'https://x' }), []);
  assert.deepEqual(missingFrom({ ...ready, ui: { loggedInMyUI: true } }), []);
  assert.deepEqual(missingFrom({ ...ready, ui: { countsAsContact: false } }), []);
});

test('a job file needs something to look up, and covers people at the same employer only', async () => {
  const { getOpportunity } = require('../memory/services');
  const { sameEmployer } = require('../memory/services/jobFile');
  await assert.rejects(getOpportunity({}), /Give an opportunityId/);
  await assert.rejects(getOpportunity({ company: '  ' }), /Give an opportunityId/);
  assert.match('Inspire Brands', sameEmployer("Inspire Brands (Arby's)"));
  assert.match('Toast, Inc.', sameEmployer('Toast'));
  assert.doesNotMatch('Toastmasters', sameEmployer('Toast'));
  assert.equal(sameEmployer('Client not named'), null);
});
