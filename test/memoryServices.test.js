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
  const { sameEmployer } = require('../memory/services/companies');
  await assert.rejects(getOpportunity({}), /Give an opportunityId/);
  await assert.rejects(getOpportunity({ company: '  ' }), /Give an opportunityId/);
  assert.match('Inspire Brands', sameEmployer("Inspire Brands (Arby's)"));
  assert.match('Toast, Inc.', sameEmployer('Toast'));
  assert.doesNotMatch('Toastmasters', sameEmployer('Toast'));
  assert.equal(sameEmployer('Client not named'), null);
});

test('a briefing sorts what is due, unanswered and quiet', () => {
  const { buildBriefing } = require('../memory/services/briefing');
  const now = new Date('2026-12-29T17:00:00Z');
  const at = (day, hour = 15) => new Date(`2026-12-${day}T${hour}:00:00Z`);
  const jobs = [
    { _id: 'a', company: 'A', role: 'R', status: 'applied', appliedAt: at(21), contactIds: ['ann'] },
    { _id: 'e', company: 'E', role: 'R', status: 'applied', appliedAt: at(29), contactIds: ['ceo'] }, // his request is still pending
    { _id: 'f', company: 'F', role: 'R', status: 'applied', appliedAt: at(29) }, // online, nobody known
    { _id: 'b', company: 'B', role: 'R', status: 'recruiter_screen', contactIds: ['bob'] },
    { _id: 'd', company: 'B', role: 'S', status: 'applied', appliedAt: at(22), contactIds: ['bob'] }, // Bob's follow-up covers it
    { _id: 'c', company: 'C', role: 'R', status: 'declined' }
  ];
  const contacts = [{ _id: 'ann', name: 'Ann', company: 'A' }, { _id: 'bob', name: 'Bob', company: 'B' }, { _id: 'scam', name: 'Sam', flagged: true }, { _id: 'ceo', name: 'Cy', connection: 'pending' }];
  const message = (contactId, opportunityId, direction, when) => ({ _id: `${contactId}${+when}`, kind: 'message', direction, triage: direction === 'in' ? 'act_on' : undefined, contactId, opportunityId, at: when, summary: 's' });
  const events = [
    message('ann', 'a', 'in', at(24)), message('ann', 'a', 'out', at(26)), // answered
    { _id: 'n', kind: 'note', opportunityId: 'a', at: at(29), summary: 'prep' }, // not news from the employer
    message('bob', 'b', 'in', at(27)), message('bob', 'b', 'in', at(28)), // one entry, the newest
    { ...message('bob', 'd', 'out', at(29)), kind: 'application' }, // applying is not a reply to Bob
    message('scam', undefined, 'in', at(28)), message('eve', 'c', 'in', at(28)) // a scam, and a job that is over
  ];
  const followUps = [
    { opportunityId: 'b', contactId: 'bob', what: 'late', dueAt: at(28) }, { contactId: 'dan', what: 'today', dueAt: at(29, 20) },
    { contactId: 'dan', what: 'soon', dueAt: at(31) }, { contactId: 'dan', what: 'later', dueAt: new Date('2027-02-01T15:00:00Z') }
  ];
  const b = buildBriefing({ jobs, contacts, events, followUps, now, days: 7 });
  assert.deepEqual(b.needsReply.map((r) => [r.person, +r.at]), [['Bob', +at(28)]]);
  assert.deepEqual(b.dueNow.map((f) => [f.what, Boolean(f.overdue)]), [['late', true], ['today', false]]);
  assert.deepEqual(b.comingUp.map((f) => f.what), ['soon']);
  assert.deepEqual(b.waiting.map((w) => [w.opportunityId, w.daysQuiet]), [['a', 3], ['b', 1], ['e', 0], ['f', 0], ['d', 0]]);
  assert.deepEqual(b.nobodyChasing, ['a']);
  assert.deepEqual(b.waiting.filter((w) => w.noOneToContact).map((w) => w.opportunityId), ['e', 'f']);
});

test('an export opens safely in a spreadsheet', () => {
  const { toCsv } = require('../memory/scripts/export');
  assert.equal(toCsv([{ a: 'x, "y"', b: '=1+1' }, { a: null, c: ['z'] }]), '\ufeffa,b,c\r\n"x, ""y""",\'=1+1,\r\n,,"[""z""]"\r\n');
});

test('a profile edit must match exactly once, or nothing changes', () => {
  const { applyEdits } = require('../memory/services/profile');
  const text = 'Lives in Marietta.\nPay: $99K. Again: $99K.';
  assert.equal(applyEdits(text, [{ find: 'Marietta', replace: 'Woodstock' }, { find: 'Lives in Woodstock', replace: 'Home: Woodstock $&' }]), 'Home: Woodstock $&.\nPay: $99K. Again: $99K.');
  assert.equal(applyEdits(text, [{ find: ' Again: $99K.', replace: '' }]), 'Lives in Marietta.\nPay: $99K.');
  assert.throws(() => applyEdits(text, [{ find: '$99K', replace: '$100K' }]), /Found 2 times/);
  assert.throws(() => applyEdits(text, [{ find: 'Atlanta', replace: 'x' }]), /Not found/);
  assert.throws(() => applyEdits(text, [{ find: '', replace: 'x' }]), /needs "find"/);
});

test('resume versions: the ready ones come first, with the jobs each file went to', () => {
  const { buildResumeList } = require('../memory/services/resumes');
  const file = 'https://drive.google.com/file/d/1v_KUBfsnekZ2Mkx61cOKRu_Z6rHfSahH';
  const list = buildResumeList({
    resumes: [{ _id: 'a', name: 'A old', status: 'Replaced by v2', url: `${file}/view` }, { _id: 'b', name: 'B', status: 'Ready: use this' }],
    jobs: [{ _id: 'toast', company: 'Toast', resume: { url: `${file}/edit?usp=sharing` } }, { _id: 'x', company: 'X', resume: { url: 'https://drive.google.com/file/d/1WTahuUdM9RRqgtiv5A9AQvLyBzMBEx70/view' } }]
  });
  assert.deepEqual(list.map((r) => [r.resumeId, r.ready, r.sentTo.map((o) => o.company)]), [['b', true, []], ['a', false, ['Toast']]]);
});

test('resume versions: a saved version never gets another file', async () => {
  const { Document } = require('../memory/models');
  const { saveResume } = require('../memory/services');
  const real = { findById: Document.findById, create: Document.create, updateOne: Document.updateOne };
  const writes = [];
  const saved = { _id: 'resume-tech', name: 'Tech', url: 'https://drive.google.com/file/d/1WTahuUdM9RRqgtiv5A9AQvLyBzMBEx70/view' };
  Object.assign(Document, { findById: (id) => ({ lean: async () => (id === 'resume-tech' ? saved : null) }), create: async (doc) => writes.push(doc), updateOne: async (where, set) => writes.push([where, set]) });
  try {
    await assert.rejects(saveResume({ name: 'Tech', url: 'https://drive.google.com/file/d/1I-tBG3xtYftgO7ph7NDDlAg-nmgrU3hs/view' }), /new version/);
    await assert.rejects(saveResume({ name: ' ' }), /Give the name/);
    await saveResume({ name: 'Tech', status: 'Replaced' });
    await saveResume({ name: 'Tech (v2)', status: 'Ready' });
  } finally { Object.assign(Document, real); }
  assert.deepEqual(writes, [[{ _id: 'resume-tech' }, { $set: { status: 'Replaced' } }], { _id: 'resume-tech-v2', kind: 'resume', name: 'Tech (v2)', status: 'Ready' }]);
});

test('activity: only known filters and sizes are accepted', async () => {
  const { listActivity } = require('../memory/services');
  await assert.rejects(listActivity({ show: 'constructor' }), /must be one of/);
  await assert.rejects(listActivity({ limit: 1000 }), /limit must be/);
  await assert.rejects(listActivity({ skip: NaN }), /skip/);
});

test('posts: a draft goes live once, and one that was logged before is not logged again', async () => {
  const { Post, Event } = require('../memory/models');
  const { savePost } = require('../memory/services');
  const saved = new Map();
  const events = [];
  let logged = false;
  const real = { save: Post.prototype.save, findById: Post.findById, exists: Post.exists, eventSave: Event.prototype.save, eventFindOne: Event.findOne, eventExists: Event.exists };
  Post.prototype.save = async function save() { await this.validate(); saved.set(this.id, this); };
  Object.assign(Post, { findById: async (id) => (saved.has(id) ? Post.hydrate(saved.get(id).toObject()) : null), exists: async ({ _id }) => saved.has(_id) });
  Event.prototype.save = async function save() { events.push(this); };
  Object.assign(Event, { findOne: async () => null, exists: async () => logged });
  try {
    const first = await savePost({ topic: 'Voice AI & mods', text: 'Hi' });
    assert.deepEqual([first.postId, first.status, events.length], ['voice-ai-mods', 'draft', 0]);
    await assert.rejects(savePost({ topic: 'Voice AI & mods' }), /already saved as "voice-ai-mods"/);
    await assert.rejects(savePost({ topic: '' }), /Give the topic/);
    await assert.rejects(savePost({ postId: 'gone', status: 'posted' }), /No post/);
    await assert.rejects(savePost({ postId: 'voice-ai-mods', url: 'javascript:1' }), /web link/);
    await assert.rejects(savePost({ postId: 'voice-ai-mods', postedAt: '2999-01-01' }), /future/);

    assert.deepEqual((await savePost({ postId: 'voice-ai-mods', status: 'posted' })).missing, ['link to the post']);
    const live = await savePost({ postId: 'voice-ai-mods', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7541231631546601472/' });
    assert.equal(live.missing, undefined);
    assert.ok(saved.get('voice-ai-mods').postedAt);
    assert.deepEqual(events.map((e) => [e.kind, e.sourceId]), [['post', 'post-voice-ai-mods']]);

    logged = true;
    await savePost({ topic: 'Older', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7543401498290884610/' });
    assert.equal(events.length, 1);
    await savePost({ postId: 'older', status: 'dropped' });
    assert.equal(saved.get('older').postedAt, undefined);
  } finally {
    Object.assign(Post, { findById: real.findById, exists: real.exists });
    Post.prototype.save = real.save;
    Event.prototype.save = real.eventSave;
    Object.assign(Event, { findOne: real.eventFindOne, exists: real.eventExists });
  }
});

test('the exact words of a message are kept, unless they hold a secret', async () => {
  const { textToKeep } = require('../memory/services/events');
  const { saveMessageText } = require('../memory/services');
  const { Event } = require('../memory/models');
  assert.equal(textToKeep('  Hi Dennis,\n\nThanks! '), 'Hi Dennis,\n\nThanks!');
  assert.equal(textToKeep('My password is hunter2'), undefined);
  assert.equal(textToKeep(undefined), undefined);
  assert.equal(textToKeep('x'.repeat(9000)).length, 8000);

  const eventId = 'a'.repeat(24);
  await assert.rejects(saveMessageText({ eventId: 'x', messageText: 'Hi' }), /eventId/);
  await assert.rejects(saveMessageText({ eventId, messageText: ' ' }), /exact text/);
  await assert.rejects(saveMessageText({ eventId, messageText: 'SSN 123-45-6789' }), /Social Security/);
  const real = Event.findById;
  const event = { id: eventId, kind: 'message', saves: 0, save: async () => { event.saves += 1; } };
  Event.findById = async () => event;
  try {
    assert.equal((await saveMessageText({ eventId, messageText: 'First' })).saved, true);
    assert.equal((await saveMessageText({ eventId, messageText: 'Second' })).saved, false);
  } finally { Event.findById = real; }
  assert.deepEqual([event.messageText, event.saves], ['First', 1]);
});

test('reading a message again fills in its words, and changes nothing else', async () => {
  const { Event } = require('../memory/models');
  const real = Event.findOne;
  const event = { id: 'e', source: 'gmail', summary: 'Old', save: async () => {} };
  Event.findOne = async () => event;
  try {
    const again = await logEvent({ source: 'gmail', sourceId: 'x', at: '2026-12-28T15:00:00Z', kind: 'message', summary: 'New', messageText: 'Exact words' });
    assert.equal(again.saved, false);
  } finally { Event.findOne = real; }
  assert.deepEqual([event.messageText, event.summary], ['Exact words', 'Old']);
});
