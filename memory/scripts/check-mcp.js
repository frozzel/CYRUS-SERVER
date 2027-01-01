// Live test for step 1e:  npm run memory:check:mcp
// Uses the inbox tools the way Claude does, against the real database, with
// made-up records that are removed afterwards. Starts the endpoint by itself,
// so Arwin's server doesn't have to be running. To test the live site instead:
//   npm run memory:check:mcp -- --url https://<your-site>/memory/mcp
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const urlAt = process.argv.indexOf('--url');
const REMOTE = urlAt > -1 ? process.argv[urlAt + 1] : null;
if (!REMOTE) { delete process.env.JOB_CALENDAR_KEY; delete process.env.JOB_CALENDAR_ID; } // the calendar has its own check
const express = require('express');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const log = require('../log');
const { connect, disconnect } = require('../db');
const { Contact, Opportunity, Event, FollowUp, InboxRun, UiFiling, Posting, Company, Post, Prospect, StoredFile } = require('../models');
const { saveFile, mergeContacts } = require('../services');
const { createRouter } = require('../mcp/route');
const { MIN_LENGTH } = require('../mcp/auth');
const { TOOLS } = require('../mcp/tools');

const TAG = 'zz-mcp-check';
const COMPANY = 'Zz Mcp Test Company';
const KEY = String(process.env.JOB_MEMORY_KEY || '').trim();
let passed = 0;
let failed = 0;
let runId;
const TEST_WEEK = '2000-01-01'; // a Saturday no real filing can have

// The smallest PDF with a line of text in it.
function testPdf(words) {
  const stream = `BT /F1 12 Tf 72 720 Td (${words}) Tj ET`;
  const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let pdf = '%PDF-1.4\n';
  const at = parts.map((part, i) => { const start = pdf.length; pdf += `${i + 1} 0 obj${part}endobj\n`; return start; });
  const table = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

function expect(condition, message) { if (!condition) throw new Error(message); }
async function check(name, run) {
  console.log('');
  log.step(name);
  try { await run(); passed += 1; log.ok(`PASS  ${name}`); }
  catch (err) { failed += 1; log.fail(`FAIL  ${name}`, { reason: err.message }); }
}

async function cleanUp() {
  await Event.deleteMany({ loggedBy: TAG });
  await FollowUp.deleteMany({ createdBy: TAG });
  await StoredFile.deleteMany({ opportunityId: { $in: await Opportunity.find({ company: COMPANY }).distinct('_id') } });
  await Opportunity.deleteMany({ company: COMPANY });
  await Contact.deleteMany({ company: COMPANY });
  await UiFiling.deleteOne({ _id: TEST_WEEK });
  await Posting.deleteMany({ loggedBy: TAG });
  await Company.deleteMany({ name: COMPANY });
  await Prospect.deleteMany({ name: COMPANY });
  await Post.deleteMany({ loggedBy: TAG });
  if (runId) await InboxRun.deleteOne({ _id: runId });
}

(async () => {
  if (KEY.length < MIN_LENGTH) throw new Error(`JOB_MEMORY_KEY is missing from .env, or shorter than ${MIN_LENGTH} characters (see memory/README.md)`);
  await connect();
  let listener;
  let url = REMOTE;
  if (!url) {
    const app = express().use(express.json()).use('/memory/mcp', createRouter());
    listener = await new Promise((resolve) => { const l = app.listen(0, '127.0.0.1', () => resolve(l)); });
    url = `http://127.0.0.1:${listener.address().port}/memory/mcp`;
  }
  log.step('testing', { url });

  const client = new Client({ name: TAG, version: '1.0.0' });
  const call = async (name, args = {}) => {
    const answer = await client.callTool({ name, arguments: args });
    if (answer.isError) throw new Error(answer.content[0].text);
    return JSON.parse(answer.content[0].text);
  };
  const post = (headers) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  });
  const about = { opportunityId: TAG, contact: { name: 'Zz Mcp Tester', email: 'zz.mcp@zz-test.example', company: COMPANY }, skill: TAG };

  try {
    await cleanUp();
    await Opportunity.create({ _id: TAG, company: COMPANY, role: 'Test role', status: 'applied' });
    await check('a call without the key is refused', async () => expect((await post({})).status === 401, 'It was let in'));
    await check('a call with the wrong key is refused', async () => expect((await post({ Authorization: `Bearer ${'x'.repeat(64)}` })).status === 401, 'It was let in'));
    await check('with the key, Claude sees the tools', async () => {
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${KEY}` } } }));
      const { tools } = await client.listTools();
      expect(tools.length === TOOLS.length, `It sees ${tools.length} of ${TOOLS.length}`);
      log.ok('tools', { names: tools.map((t) => t.name).join(', ') });
    });
    await check('log_event saves a message once', async () => {
      const message = { ...about, source: 'gmail', sourceId: `${TAG}-1`, at: new Date(Date.now() - 60000).toISOString(), kind: 'message', channel: 'email', direction: 'in', triage: 'fyi', summary: 'Automatic confirmation' };
      expect((await call('log_event', message)).saved, 'Not saved');
      expect(!(await call('log_event', message)).saved, 'Saved twice');
    });
    let contactId;
    await check('find_contact returns the person with their history', async () => {
      const { contacts } = await call('find_contact', { email: 'zz.mcp@zz-test.example' });
      expect(contacts.length === 1 && contacts[0].recentEvents.length === 1 && contacts[0].opportunities[0]._id === TAG, 'The history is missing');
      contactId = contacts[0]._id;
    });
    await check('save_follow_up sets a follow-up and closes it', async () => {
      const args = { opportunityId: TAG, contactId, skill: TAG };
      expect((await call('save_follow_up', { ...args, what: 'MCP test, please ignore', inWorkingDays: 3 })).result === 'set', 'Not set');
      expect((await call('save_follow_up', { ...args, action: 'done' })).followUp.status === 'done', 'Not closed');
    });
    let appliedJob;
    await check('save_opportunity records an application and says what is missing', async () => {
      const job = { company: COMPANY, role: 'Applied role', status: 'applied', contactId, skill: TAG };
      const first = await call('save_opportunity', job);
      expect(first.added && first.followUpDue, 'No job or no follow-up');
      expect(['resume', 'job description', 'employer address', 'how he found the job', 'posting link'].every((m) => first.missing.includes(m)), `It only noticed: ${first.missing.join(', ')}`);
      const again = await call('save_opportunity', job).then(() => 'it was allowed', (err) => err.message);
      expect(/already saved/.test(again), `Added twice: ${again}`);
      const { opportunityId } = first;
      appliedJob = opportunityId;
      const full = await call('save_opportunity', { opportunityId, resumeVersion: 'Test', resumeUrl: 'https://example.com/r', jobDescription: 'x', postingUrl: 'https://example.com/j', foundVia: 'LinkedIn', employerAddress: '1 Main St, Atlanta, GA 30303', skill: TAG });
      expect(!full.added && full.missing.length === 0, `Still missing: ${full.missing.join(', ')}`);
      await call('save_opportunity', { opportunityId, status: 'not_selected', skill: TAG });
      expect(await FollowUp.countDocuments({ opportunityId, status: 'open' }) === 0, 'The follow-up is still open after a rejection');
      expect(await Event.countDocuments({ opportunityId }) === 2, 'The history should show the application and the decision');
    });
    await check('save_contact keeps a connection\'s whole story, and get_network says who to write to', async () => {
      const person = { name: 'Zz Mcp Connection', company: COMPANY, skill: TAG };
      const first = await call('save_contact', { ...person, title: 'Manager', connection: 'suggested', message: 'A draft' });
      const id = first.contactId;
      expect(first.added && (await call('get_network')).suggestedNotDecided.some((p) => p.contactId === id && /A draft/.test(p.notes)), 'Not among the suggested people');
      expect((await call('save_contact', { contactId: id, connection: 'pending', message: 'Hello there', skill: TAG })).connection === 'pending', 'Not pending');
      expect((await call('get_network')).pendingRequests.some((p) => p.contactId === id && p.days === 0), 'Not among the pending requests');
      expect(!(await call('save_contact', { contactId: id, connection: 'connected', title: 'Director', note: 'Met at a show', skill: TAG })).added, 'Added twice');
      expect((await call('get_network')).connectedNotWrittenTo.some((p) => p.contactId === id), 'He is not told to write to them');
      const [found] = (await call('find_contact', { name: person.name })).contacts;
      expect(found.title === 'Director' && /Met at a show/.test(found.notes) && found.recentEvents.length === 2, 'The history is missing');
      await call('log_event', { source: 'manual', sourceId: `${TAG}-5`, at: new Date().toISOString(), kind: 'message', channel: 'linkedin', direction: 'out', contactId: id, summary: 'Said thanks', skill: TAG });
      const after = await call('get_network');
      expect(after.waitingForAnswer.some((p) => p.contactId === id) && !after.connectedNotWrittenTo.some((p) => p.contactId === id), 'It did not notice the message');
    });
    await check('client outreach stays out of the job search', async () => {
      const person = { name: 'Zz Mcp Client', company: COMPANY, skill: TAG };
      const { contactId: id, track } = await call('save_contact', { ...person, track: 'client', connection: 'suggested', message: 'A draft' });
      expect(track === 'client', 'Not saved as a client contact');
      expect((await call('get_network', { track: 'client' })).suggestedNotDecided.some((p) => p.contactId === id), 'Not in the client list');
      expect(!(await call('get_network')).suggestedNotDecided.some((p) => p.contactId === id), 'It leaked into the job search');
    });
    await check('get_opportunity brings back everything about a job', async () => {
      const file = await call('get_opportunity', { opportunityId: appliedJob });
      expect(file.found && file.job.resume.url === 'https://example.com/r' && file.job.jobDescription === 'x', 'The resume or job description is missing');
      expect(file.history.some((e) => e.kind === 'application') && file.people.some((p) => p.contactId === contactId), 'The history or the people are missing');
      const several = await call('get_opportunity', { company: 'zz mcp test' });
      expect(!several.found && several.choices.length === 2, 'It should ask which of the two test jobs is meant');
      expect((await call('get_opportunity', { company: 'zz mcp test', role: 'applied' })).job?.opportunityId === appliedJob, 'It did not find the job by company and role');
    });
    await check('an uploaded resume counts as the resume, and Claude can read it', async () => {
      await Opportunity.updateOne({ _id: appliedJob }, { $unset: { 'resume.url': 1 }, status: 'applied' });
      const { fileId } = await saveFile({ opportunityId: appliedJob, kind: 'resume', name: 'Zz test.pdf', data: testPdf('Zz test resume') });
      expect((await saveFile({ opportunityId: appliedJob, kind: 'resume', name: 'Zz test.pdf', data: testPdf('Zz test resume') })).fileId === fileId, 'The same file was saved twice');
      const file = await call('get_opportunity', { opportunityId: appliedJob });
      expect(file.job.resume.fileId === fileId && !file.missing.includes('resume'), 'The job does not know about it');
      expect(/Zz test resume/.test((await call('read_sent_file', { fileId })).text), 'The text is missing');
      const refused = await saveFile({ opportunityId: appliedJob, kind: 'resume', name: 'x', data: Buffer.from('PK word file') }).then(() => 'it was allowed', (err) => err.message);
      expect(/Only PDF/.test(refused), refused);
      await Opportunity.updateOne({ _id: appliedJob }, { status: 'not_selected' });
    });
    await check('a shortened LinkedIn name does not become a second person, and two records can be merged', async () => {
      const at = new Date(Date.now() - 90000).toISOString();
      const say = (name, sourceId, extra) => call('log_event', { source: 'manual', sourceId: `${TAG}-${sourceId}`, at, kind: 'message', channel: 'linkedin', direction: 'out', contact: { name, company: COMPANY }, summary: sourceId, skill: TAG, ...extra });
      const short = await say('Zztest Q.', 'n1');
      expect((await say('Zztest Quill', 'n2', { at: new Date(Date.now() - 30000).toISOString() })).contactId === short.contactId, 'It became a second person');
      expect((await call('find_contact', { name: 'Zztest Q.' })).contacts[0].name === 'Zztest Quill', 'The full name was not kept');
      expect((await call('find_contact', { company: 'Zz Mcp' })).contacts.length > 1, 'Part of the company name finds nobody');
      await Contact.create({ _id: `${TAG}-twin`, name: 'Zztest Quill', company: COMPANY, phone: '404' });
      await call('log_event', { source: 'linkedin', sourceId: `${TAG}-n3`, at, kind: 'message', channel: 'linkedin', direction: 'out', contactId: `${TAG}-twin`, summary: 'n1 in other words', skill: TAG });
      for (const contactId of [short.contactId, `${TAG}-twin`]) await call('save_follow_up', { contactId, what: 'MCP test, please ignore', inWorkingDays: 3, skill: TAG });
      const pair = { keep: short.contactId, remove: `${TAG}-twin` };
      expect(!(await mergeContacts(pair)).saved && await Contact.exists({ _id: pair.remove }), 'Looking changed something');
      const done = await mergeContacts({ ...pair, save: true });
      expect(done.historyRepeated === 1 && done.remindersDropped === 1, `Wrong plan: ${JSON.stringify(done)}`);
      const kept = await Contact.findById(pair.keep).lean();
      expect(!await Contact.exists({ _id: pair.remove }) && kept.phone === '404', 'The records were not joined');
      expect(await Event.countDocuments({ contactId: pair.keep }) === 2 && await FollowUp.countDocuments({ contactId: pair.keep, status: 'open' }) === 1, 'The history or the reminder is wrong');
      await call('save_follow_up', { contactId: pair.keep, action: 'drop', skill: TAG });
    });
    await check('get_profile brings back the career profile', async () => {
      const { profile } = await call('get_profile');
      expect(profile.includes('Work history') && profile.includes('Never say'), 'Sections are missing');
      // The real profile is never changed here: an edit that doesn't fit has to be refused.
      const refused = await call('update_profile', { edits: [{ find: 'zz words that are not there', replace: 'x' }] }).then(() => 'it was allowed', (err) => err.message);
      expect(/Not found/.test(refused) && (await call('get_profile')).profile === profile, `Wrong answer: ${refused}`);
    });
    await check('get_briefing shows where everything stands', async () => {
      const args = { opportunityId: TAG, contactId, skill: TAG };
      await call('log_event', { ...about, source: 'gmail', sourceId: `${TAG}-3`, at: new Date(Date.now() - 30000).toISOString(), kind: 'message', channel: 'email', direction: 'in', triage: 'act_on', summary: 'Asks for a call' });
      await call('save_follow_up', { ...args, what: 'MCP test, please ignore', inWorkingDays: 1 });
      const seen = (list) => list.some((item) => item.opportunityId === TAG);
      const first = await call('get_briefing', { days: 30 });
      expect(seen(first.needsReply) && seen(first.comingUp) && seen(first.waiting), 'The test message, follow-up or job is missing');
      expect(first.unemployment.thisWeek.weekEnding && Array.isArray(first.missingDetails), 'The unemployment week or missing details are not there');
      await call('log_event', { ...about, source: 'gmail', sourceId: `${TAG}-4`, at: new Date().toISOString(), kind: 'message', channel: 'email', direction: 'out', summary: 'Answered' });
      expect(!seen((await call('get_briefing')).needsReply), 'It still asks for a reply after one was sent');
      await call('save_follow_up', { ...args, action: 'done' });
    });
    await check('a found job is shown once, and skipping it is not an employer contact', async () => {
      const url = 'https://jobs.example.com/zz/123456';
      const [good, bad] = [{ company: COMPANY, role: 'Found role', url }, { company: COMPANY, role: 'Wrong role' }];
      const isNew = async () => (await call('check_jobs', { jobs: [good, bad, { company: 'Zz Elsewhere', role: 'Renamed', url: `${url}?utm_source=x` }] })).jobs.map((j) => j.isNew);
      expect((await isNew()).every(Boolean), 'They should be new');
      const save = () => call('save_found_jobs', { skill: TAG, jobs: [{ ...good, result: 'shown', reason: 'Fits', jobDescription: 'x', foundVia: 'Test' }, { ...bad, result: 'passed', reason: 'Too senior' }] });
      const { jobs } = await save();
      expect(jobs.every((j) => j.saved) && jobs[0].opportunityId, `Not saved: ${JSON.stringify(jobs)}`);
      expect(!(await isNew()).some(Boolean), 'They came back as new');
      expect((await save()).jobs.every((j) => !j.saved), 'Saved twice');
      const { opportunityId } = jobs[0];
      expect((await call('get_briefing')).toDecide.some((j) => j.opportunityId === opportunityId), 'The briefing does not ask him to decide');
      await call('save_opportunity', { opportunityId, status: 'declined', skill: TAG });
      expect(!(await Opportunity.findById(opportunityId).lean()).firstContactAt, 'Skipping it counted as contacting the employer');
      expect(!(await call('get_briefing')).toDecide.some((j) => j.opportunityId === opportunityId), 'It is still waiting for a decision');
    });
    await check('save_company adds a company once', async () => {
      const first = await call('save_company', { name: COMPANY, tier: '0 - Test' });
      expect(first.added && !first.scanned, `Wrong answer: ${JSON.stringify(first)}`);
      expect(!(await call('save_company', { name: `${COMPANY}, Inc.`, notes: 'again' })).added, 'Added twice');
      const due = async () => (await call('scan_job_boards')).checkByHand.some((c) => c.company === COMPANY);
      expect(await due(), 'A new company without a feed should be next in line');
      const { companiesChecked, notOnTheList } = await call('save_found_jobs', { companiesChecked: [COMPANY, 'Zz Nobody'], skill: TAG });
      expect(companiesChecked === 1 && notOnTheList.length === 1 && !await due(), 'It is still due after it was checked');
      expect((await Company.find({ name: COMPANY }).lean())[0]?.notes === 'again', 'The change was not saved');
    });
    await check('save_prospect follows a client company from found to won', async () => {
      const person = { name: 'Zz Client Person', company: COMPANY, track: 'client', skill: TAG };
      const { contactId } = await call('save_contact', { ...person, connection: 'suggested', message: 'Hello' });
      const { prospectId, stage } = await call('save_prospect', { name: COMPANY, segment: 'venue', website: 'zz-mcp-check.test', problem: 'Test', contactId, skill: TAG });
      expect(stage === 'found', `It starts as ${stage}`);
      const again = await call('save_prospect', { name: `${COMPANY}, Inc.`, segment: 'venue', skill: TAG }).then(() => 'it was allowed', (err) => err.message);
      expect(/already in the client list/.test(again), `Saved twice: ${again}`);
      const now = async () => { const all = await call('get_prospects'); return { ...[...all.companies, ...all.closed].find((c) => c.prospectId === prospectId), requests: all.requests }; };
      const before = (await now()).requests.last7Days;
      await call('save_contact', { contactId, connection: 'pending', message: 'Hello', skill: TAG });
      const sent = await now();
      expect(sent.stage === 'contacted' && sent.requests.last7Days === before + 1, `After a request it is ${sent.stage}, with ${sent.requests.last7Days - before} more counted`);
      await call('log_event', { source: 'manual', sourceId: `${TAG}-client`, at: new Date().toISOString(), kind: 'message', channel: 'linkedin', direction: 'in', triage: 'act_on', contactId, summary: 'Test reply', skill: TAG });
      expect((await now()).stage === 'talking', 'A reply should move it to talking');
      expect((await call('save_prospect', { prospectId, stage: 'quoted', skill: TAG })).missing?.length === 1, 'A quote without a price should be listed as missing');
      await call('save_prospect', { prospectId, stage: 'won', quote: 2500, skill: TAG });
      expect((await now()).quote === 2500 && (await now()).stage === 'won', 'The price or the stage was not saved');
    });
    await check('save_post keeps a draft, then marks it live once', async () => {
      const { postId } = await call('save_post', { topic: `${TAG} post`, text: 'Hello', skill: TAG });
      const draft = (await call('get_posts')).posts.find((p) => p.postId === postId);
      expect(draft?.status === 'draft' && draft.text === 'Hello', 'The draft was not saved');
      const live = { postId, url: 'https://www.linkedin.com/feed/update/zz', skill: TAG };
      await call('save_post', live);
      await call('save_post', live);
      expect((await call('get_posts')).posts.find((p) => p.postId === postId)?.postedAt, 'It is not marked as live');
      expect(await Event.countDocuments({ sourceId: `post-${postId}` }) === 1, 'It should show once in the activity');
    });
    await check('scan_job_boards reads the target companies', async () => {
      const scan = await call('scan_job_boards').catch((err) => { if (/no company has a job feed/i.test(err.message)) return null; throw err; });
      if (!scan) { log.skip('no job feeds saved yet: npm run memory:boards'); return; }
      log.ok('job feeds', { read: scan.companiesRead.join(', '), notReached: scan.notReached.map((n) => `${n.company} (${n.problem})`).join(', ') || 'none', newJobs: scan.jobs.length });
      expect(scan.companiesRead.length, 'None could be read');
      if (scan.jobs.length) {
        const posting = await call('read_posting', { url: scan.jobs[0].url });
        expect(posting.open && posting.text.length > 100, 'The posting text is missing');
      }
      expect(!(await call('read_posting', { url: 'http://127.0.0.1/toast' })).open, 'It opened an address that is not on a feed');
    });
    await check('start_inbox_run and finish_inbox_run work together', async () => {
      const run = await call('start_inbox_run');
      expect(!run.alreadyRunning, 'Another inbox check is running; try again in a few minutes');
      runId = run.runId;
      expect(run.since.gmail && run.since.icloud && run.since.linkedin, 'Start times are missing');
      const done = await call('finish_inbox_run', { runId, results: { gmail: { reached: true, read: 1, saved: 1 }, icloud: { reached: false, problem: 'test' } } });
      expect(done.status === 'done' && done.skipped.includes('icloud'), 'The run was not finished properly');
    });
    await check('the unemployment tools list a week and save a filing once', async () => {
      const week = await call('get_ui_week', { date: '2026-12-15' });
      expect(week.weekStart === '2026-12-13' && week.weekEnding === '2026-12-19' && Array.isArray(week.contacts), 'Wrong week');
      const filing = { weekEnding: TEST_WEEK, confirmation: 'test', opportunityIds: [TAG] };
      expect((await call('save_ui_filing', filing)).saved, 'Not saved');
      const again = await call('save_ui_filing', filing).then(() => 'it was allowed', (err) => err.message);
      expect(/already saved/.test(again), `Saved twice: ${again}`);
    });
    await check('bad input is refused with a clear reason', async () => {
      const refused = async (name, args, pattern) => {
        const reason = await call(name, args).then(() => 'it was allowed', (err) => err.message);
        expect(pattern.test(reason), `Wrong answer: ${reason}`);
      };
      await refused('find_contact', { email: { $ne: null } }, /must be text/);
      await refused('log_event', { ...about, source: 'manual', sourceId: `${TAG}-2`, at: new Date().toISOString(), kind: 'note', summary: 'His SSN is 123-45-6789' }, /Social Security/);
    });
  } finally {
    await check('test records are removed', cleanUp);
    await client.close().catch(() => {});
    listener?.closeAllConnections();
    listener?.close();
  }
})()
  .catch((err) => { failed += 1; log.fail('check stopped', { reason: err.message }); })
  .finally(async () => {
    console.log('');
    await disconnect().catch(() => {});
    (failed ? log.fail : log.ok)(`${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  });
