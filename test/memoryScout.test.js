const test = require('node:test');
const assert = require('node:assert/strict');
const { FEEDS, readBoard, readText, toText } = require('../memory/services/jobBoards');
const { buildIndex, rightTitle, rightPlace, roleKey, companyKey, pagesDue } = require('../memory/services/scout');
const { FEED_TYPES } = require('../memory/models/fields');

const answering = (data, status = 200) => async (url) => { answering.last = url; return { ok: status === 200, status, json: async () => data }; };

test('scout: every feed is read into the same shape', async () => {
  assert.deepEqual(Object.keys(FEEDS), FEED_TYPES);
  const read = async (type, data) => (await readBoard({ type, token: 'acme' }, answering(data))).jobs[0];
  const g = await read('greenhouse', { jobs: [{ id: 7, title: 'Solutions Engineer', absolute_url: 'https://x/7', location: { name: 'Remote, US' }, updated_at: '2026-12-20T00:01:10-05:00' }] });
  assert.deepEqual([g.role, g.url, g.location, g.posted], ['Solutions Engineer', 'https://x/7', 'Remote, US', '2026-12-20']);
  const l = await read('lever', [{ id: 'a', text: 'Onboarding', hostedUrl: 'https://x/a', categories: { location: 'NYC' }, workplaceType: 'remote', country: 'US', createdAt: 1797437947973, salaryRange: { min: 90000, max: 120000, currency: 'USD', interval: 'per-year-salary' } }]);
  assert.deepEqual([l.remote, l.location, l.posted, l.pay], [true, 'NYC', '2026-12-16', 'USD 90,000–120,000 (per-year-salary)']);
  const a = await read('ashby', { jobs: [{ id: 'b', title: 'FDE', jobUrl: 'https://x/b', location: 'SF', secondaryLocations: [{ location: 'Atlanta' }], isRemote: false, publishedAt: '2026-12-01T00:00:00Z', compensation: { compensationTierSummary: '$100K' } }, { id: 'c', title: 'Hidden', jobUrl: 'https://x/c', isListed: false }] });
  assert.deepEqual([a.location, a.pay], ['SF, Atlanta', '$100K']);
  const w = await read('workable', { jobs: [{ shortcode: 'S', title: 'CSM', url: 'https://x/S', city: 'Atlanta', state: 'Georgia', country: 'United States', telecommuting: false, published_on: '2026-12-02' }] });
  assert.equal(w.location, 'Atlanta, Georgia, United States');
  const s = await readBoard({ type: 'smartrecruiters', token: 'acme' }, answering({ totalFound: 130, content: [{ id: '9', name: 'POS Analyst', location: { city: 'Atlanta', region: 'GA', country: 'us' }, releasedDate: '2026-12-03T00:00:00Z' }] }));
  assert.equal(s.cutOff, 129, 'openings the feed left out are reported');
  await assert.rejects(readBoard({ type: 'lever', token: 'x' }, answering({}, 404)), /answered 404/);
  await readBoard({ type: 'lever', token: '../evil?x' }, answering([])).then(() => assert.match(answering.last, /postings\/\.\.%2Fevil%3Fx\?mode/));
});

test('scout: a posting becomes readable text', async () => {
  assert.equal(toText('&lt;p&gt;You&amp;rsquo;ll run R&amp;amp;D&lt;/p&gt;&lt;ul&gt;&lt;li&gt;One&lt;/li&gt;&lt;/ul&gt;'), 'You’ll run R&D\n\n- One');
  assert.equal(toText('<script>bad()</script><b>Pay</b>: $99K'), 'Pay: $99K');
  assert.equal(toText('&#99999999;x'), '&#99999999;x');
  assert.equal(await readText({ type: 'greenhouse', token: 't' }, { ref: '7' }, answering({ content: '&lt;p&gt;Hi&lt;/p&gt;' })), 'Hi');
});

test('scout: only the obvious misses are left out', () => {
  for (const role of ['Solutions Engineer', 'Senior Implementation Specialist', 'Onboarding Consultant III', 'Forward Deployed Engineer', 'AI Engineer', 'Technical Account Manager', 'Restaurant Technology Manager', 'POS Systems Analyst', 'Full-Stack Developer', 'Pre-Sales Consultant', 'Menu Specialist', 'Consultant']) assert.ok(rightTitle(role), role);
  for (const role of ['Account Executive, AI', 'Director, Implementation', 'Staff Software Engineer, Integrations', 'Unit Manager', 'Implementation Intern', 'Growth Marketing Manager', 'VP, Solutions']) assert.ok(!rightTitle(role), role);
  for (const place of [{ location: 'Remote' }, { location: 'Atlanta, GA' }, { location: 'Remote, United States' }, { location: 'United States' }, { location: 'NYC or Remote' }, { location: 'New York', remote: true, country: 'US' }, {}, { location: 'Remote - US or Canada' }, { location: 'Boston, MA; Alpharetta, GA' }]) assert.ok(rightPlace(place), JSON.stringify(place));
  for (const place of [{ location: 'Boston, MA' }, { location: 'United Kingdom, Remote' }, { location: 'Remote (Canada)' }, { location: 'Royal Oak, MI, United States' }, { location: 'Chennai' }, { location: 'Berlin', remote: true, country: 'DE' }]) assert.ok(!rightPlace(place), JSON.stringify(place));
});

test('scout: the same job is recognized wherever it turns up', () => {
  assert.equal(roleKey('Sr. Solutions Engineer (Remote - US)'), roleKey('Senior Solutions Engineer'));
  assert.notEqual(roleKey('Onboarding Consultant II'), roleKey('Onboarding Consultant III'));
  assert.equal(companyKey('Toast, Inc.'), 'toast');
  const on = new Date('2026-12-21');
  const { seen, there } = buildIndex(
    [{ company: 'Olo', role: 'Implementation Manager', url: 'https://jobs.lever.co/olo/f4f5f8ef-60f3-4f08-8b55-a44523966754', result: 'passed', reason: 'UK', createdAt: on }],
    [{ _id: 'toast-x', company: 'Toast', role: 'Onboarding Consultant III', status: 'applied', appliedAt: on, postingUrl: 'https://careers.toasttab.com/jobs?gh_jid=111' }, { _id: 'v', company: 'Client not named', via: 'VBeyond', role: 'Python Developer', status: 'stalled' }]);
  assert.equal(seen({ company: 'Toast Inc', role: 'Onboarding Consultant III - Remote' }).how, 'applied');
  assert.equal(seen({ company: 'Olo', role: 'Other title', url: 'https://jobs.lever.co/olo/f4f5f8ef-60f3-4f08-8b55-a44523966754?utm=x' }).why, 'UK');
  assert.equal(seen({ company: 'VBeyond Corporation', role: 'Python Developer' }).how, 'stalled');
  assert.equal(seen({ company: 'Toast', role: 'Solutions Consultant', url: 'https://careers.toasttab.com/jobs?gh_jid=222' }), undefined, 'another job on the same page');
  assert.equal(seen({ company: 'Toastmasters', role: 'Onboarding Consultant III' }), undefined);
  assert.equal(seen({ company: 'X', role: 'Y', url: 'https://olo.com/careers' }), undefined);
  assert.equal(buildIndex([{ company: 'A', role: 'B', url: 'https://a.com/implementation', result: 'passed' }], []).seen({ company: 'C', role: 'D', url: 'https://a.com/implementation' }), undefined, 'a general page is not one job');
  assert.deepEqual(there({ company: 'Toast' }), [{ role: 'Onboarding Consultant III', status: 'applied' }]);
});

test('scout: a company\'s feed is found by link or by name', async () => {
  const { guesses, parseFeed, findFeed } = require('../memory/services/jobBoards');
  assert.deepEqual(guesses('PAR Technology (Brink POS, Punchh)'), ['partechnology', 'par-technology', 'par']);
  assert.ok(guesses('Slang.ai').includes('slangai') && guesses('Loman AI').includes('loman'));
  assert.deepEqual(parseFeed('https://jobs.lever.co/olo/f4f5'), { type: 'lever', token: 'olo' });
  assert.deepEqual(parseFeed('https://job-boards.greenhouse.io/soundhoundinc/jobs/80'), { type: 'greenhouse', token: 'soundhoundinc' });
  assert.deepEqual(parseFeed('jobs.ashbyhq.com/acme'), { type: 'ashby', token: 'acme' });
  assert.deepEqual(parseFeed('https://jobs.ashbyhq.com/PAR%20Technology/36a7'), { type: 'ashby', token: 'PAR Technology' });
  assert.deepEqual(parseFeed('ashby:PAR Technology'), { type: 'ashby', token: 'PAR Technology' });
  assert.deepEqual(parseFeed('workable:popmenu'), { type: 'workable', token: 'popmenu' });
  for (const other of ['https://example.com/lever', 'http://127.0.0.1/x', 'ftp:x', undefined]) assert.equal(parseFeed(other), null);
  const http = async (url) => ({ ok: url.includes('lever.co') && url.includes('/acme?'), status: 404, json: async () => [{ id: '1', text: 'Job', hostedUrl: 'https://x/1' }] });
  const found = await findFeed('Acme Inc', 'greenhouse:moved', http);
  assert.deepEqual([found.type, found.token, found.guessed], ['lever', 'acme', true]);
  assert.equal(await findFeed('Nobody', undefined, http), null);
});

test('scout: every company without a feed gets a turn each week, and a new one goes first', () => {
  const day = (d) => new Date(`2026-12-${d}T13:00:00Z`);
  const list = [...'abcdefg'].map((name) => ({ name, tier: '1 - Remote' }));
  list.push({ name: 'feed', board: { type: 'lever', token: 'x' } }, { name: 'agency', tier: '3 - Recruiters' }, { name: 'contact', checkPages: false });
  const run = (now) => { const { due } = pagesDue(list, now); for (const { company } of due) list.find((c) => c.name === company).pagesCheckedAt = now; return due.map((c) => c.company); };
  assert.equal(pagesDue(list, day('28')).total, 8, 'agencies count too, a company set to checkPages false does not');
  assert.deepEqual(['07', '08', '09', '10', '11'].flatMap((d) => run(day(d))).slice(0, 8).join(' '), 'a b c d e f g agency');
  list.push({ name: 'new', tier: '2 - Remote' });
  assert.equal(run(day('14'))[0], 'new');
  assert.ok(!run(day('14')).includes('new'), 'not twice on one day');
  const week = new Set(['21', '22', '23', '24', '25'].flatMap((d) => run(day(d))));
  assert.equal(week.size, 9);
});
