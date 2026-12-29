// Finds new jobs at target companies and remembers every job that was looked at,
// so none is shown twice. Claude judges the fit; this only sorts out the obvious.
const { Company, Opportunity, Posting } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { readBoard, readText, findFeed } = require('./jobBoards');
const { saveOpportunity } = require('./opportunities');
const { easternDay } = require('./dates');
const { MemoryError, isDuplicate } = require('./errors');

const MAX_SHOWN = 5; // per run, so the list stays worth reading
const RUNS_A_WEEK = 5; // companies without a feed are spread over these, so each is looked at every week

// ---- Is it the same job? ----
const companyKey = (name) => slugify(String(name || '').replace(/\([^)]*\)/g, ' ').split(/\s[-–—|]\s/)[0]).replace(/(-(inc|llc|corp|corporation|company|co|ltd))+$/, '');
const roleKey = (role) => slugify(String(role || '').replace(/\bsr\b\.?/gi, 'senior').replace(/\bjr\b\.?/gi, 'junior'))
  .replace(/(^|-)(remote|hybrid|onsite|on-site|united-states|usa|us|atlanta|ga|georgia)(?=-|$)/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
// Tracking details are dropped, but a job id in the query is kept: some sites put every job on one page.
function urlKey(url) {
  const [address, query = ''] = String(url || '').trim().replace(/#.*$/, '').split('?');
  const jobId = new URLSearchParams(query);
  const kept = ['gh_jid', 'jobid', 'job_id', 'jid', 'jk', 'id'].map((name) => jobId.get(name)).find(Boolean);
  return `${address.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '')}${kept ? `?${kept}` : ''}`.toLowerCase();
}
const sameCompany = (a, b) => Boolean(a && b) && (a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`));

// Only an address with something like an id in it points to one job.
const sameUrl = (a, b) => Boolean(a && b) && urlKey(a) === urlKey(b) && /\/.*\d{3}|\/[\w-]*(?=[a-z\d]*\d)[a-z\d]{10}/.test(urlKey(a));

function buildIndex(postings, jobs) {
  const known = [
    ...postings.map((p) => ({ company: companyKey(p.company), role: roleKey(p.role), url: p.url, is: { how: p.result, on: p.createdAt, why: p.reason, opportunityId: p.opportunityId } })),
    ...jobs.map((o) => ({ company: companyKey(o.company), via: companyKey(o.via), role: roleKey(o.role), url: o.postingUrl, is: { how: o.status, on: o.appliedAt || o.createdAt, opportunityId: o._id } }))
  ];
  return {
    // A saved job says more than the note that it was shown once.
    seen: ({ company, role, url }) => known.filter((k) => sameUrl(k.url, url) || (k.role === roleKey(role) && (sameCompany(k.company, companyKey(company)) || sameCompany(k.via, companyKey(company))))).at(-1)?.is,
    there: ({ company }) => jobs.filter((o) => o.status !== 'found' && sameCompany(companyKey(o.company), companyKey(company))).map((o) => ({ role: o.role, status: o.status }))
  };
}
const loadIndex = async () => buildIndex(
  await Posting.find().select('company role url result reason opportunityId createdAt').lean(),
  await Opportunity.find().select('company via role postingUrl status appliedAt createdAt').lean());

// ---- The obvious misses ----
const WANTED = /solutions?\b|implementation|onboarding|deploy(ed|ment)|integrations?\b|(sales|support|partner|customer|customer success|field) engineer|pre-?sales|technical (account|consultant|support|project|program|success)|customer success|consultants?\b|installation|\bpython\b|\ba\.?i\.?\b|\bllm\b|machine learning|full[ -]?stack|\bmern\b|node(\.?js)?\b|react\b|restaurant (tech|system|operation)|\b(technology|systems|it) (manager|analyst|coordinator|operations)|\bpos\b|menu\b|train(er|ing)\b/i;
const UNWANTED = /account executive|sales (rep|manager|director|development|lead|associate)|business development|\b(sdr|bdr|intern|internship|co-?op)\b|\b(vp|vice president|director|head|chief|president)\b|\b(staff|principal|distinguished)\b|recruiter|talent|marketing|counsel|attorney|accountant|payroll|nurse|driver|warehouse/i;
const rightTitle = (role) => WANTED.test(role) && !UNWANTED.test(role);

const NEARBY = /atlanta|alpharetta|roswell|marietta|kennesaw|woodstock|sandy springs|dunwoody|duluth|norcross|johns creek|cumming|peachtree|\bGA\b|georgia,? (us|united)/i;
const US = /united states|\busa?\b|\bu\.s\.|north america|\bamericas\b|nationwide/i;
const ABROAD = /canada|ontario|toronto|vancouver|montreal|quebec|\bUK\b|united kingdom|england|london|ireland|dublin|belfast|scotland|europe|\bEMEA\b|\bEU\b|germany|berlin|france|paris|spain|madrid|barcelona|portugal|lisbon|netherlands|amsterdam|belgium|ghent|poland|romania|ukraine|serbia|sweden|denmark|italy|israel|india|bangalore|bengaluru|chennai|hyderabad|pune|mumbai|philippines|manila|singapore|japan|tokyo|korea|china|\bAPAC\b|australia|sydney|melbourne|new zealand|mexico|brazil|argentina|colombia|costa rica|\bLATAM\b|latin america|dubai|\bUAE\b|south africa/i;
function rightPlace({ location = '', remote, country }) {
  if (NEARBY.test(location)) return true;
  const fromAnywhere = Boolean(remote) || /remote|anywhere/i.test(location);
  if (US.test(location) || US.test(country || '')) return fromAnywhere || /^\s*(united states|usa?|nationwide)( of america)?\s*$/i.test(location);
  if (country || ABROAD.test(location)) return false;
  return fromAnywhere || !location;
}

// ---- Companies without a feed ----
// Whose careers page to look at in this run: the ones waiting longest, new ones first.
// It always comes from the list, staffing agencies included, so an added company joins by itself.
function pagesDue(companies, now = new Date()) {
  const byHand = companies.filter((c) => !c.board?.token && c.checkPages !== false);
  const today = easternDay(now);
  const size = Math.ceil(byHand.length / RUNS_A_WEEK);
  return {
    total: byHand.length,
    due: byHand.filter((c) => !c.pagesCheckedAt || easternDay(c.pagesCheckedAt) !== today)
      .sort((a, b) => (+a.pagesCheckedAt || 0) - (+b.pagesCheckedAt || 0) || String(a.tier || '9').localeCompare(String(b.tier || '9')) || a.name.localeCompare(b.name))
      .slice(0, size)
      .map((c) => ({ company: c.name, tier: c.tier, whereToLook: c.whereToLook, targetRoles: c.targetRoles, lastChecked: c.pagesCheckedAt ? easternDay(c.pagesCheckedAt) : 'never' }))
  };
}

async function markPagesChecked(names) {
  const companies = await Company.find().select('name').lean();
  const unknown = [];
  let checked = 0;
  for (const name of [...new Set(names)]) {
    const key = companyKey(name);
    const match = companies.find((c) => companyKey(c.name) === key) || (key && companies.filter((c) => sameCompany(companyKey(c.name), key)).length === 1 && companies.find((c) => sameCompany(companyKey(c.name), key)));
    if (!match) { unknown.push(name); continue; }
    await Company.updateOne({ _id: match._id }, { $set: { pagesCheckedAt: new Date() } });
    checked += 1;
  }
  log.ok('careers pages marked as checked', { companies: checked, unknown: unknown.length });
  return { companiesChecked: checked, ...(unknown.length && { notOnTheList: unknown }) };
}

// ---- What Claude calls ----
const boardsOf = () => Company.find({ 'board.token': { $exists: true } }).select('name tier board').sort({ name: 1 }).lean();

async function scanJobBoards({ http = fetch } = {}) {
  const [companies, index, all] = await Promise.all([boardsOf(), loadIndex(), Company.find().select('name tier board whereToLook targetRoles checkPages pagesCheckedAt').lean()]);
  if (!companies.length) throw new MemoryError('No company has a job feed yet. Run: npm run memory:boards');
  const results = await Promise.all(companies.map(async (company) => {
    try { return { company, ...await readBoard(company.board, http) }; } catch (err) { return { company, problem: err.message }; }
  }));
  const jobs = [];
  const left = { wrongTitle: 0, wrongPlace: 0, alreadySeen: 0 };
  const notReached = [];
  for (const { company, jobs: open, problem, cutOff } of results) {
    if (problem) { notReached.push({ company: company.name, problem }); log.warn('job feed not read', { company: company.name, reason: problem }); continue; }
    if (cutOff) notReached.push({ company: company.name, problem: `${cutOff} more openings than the feed returned` });
    log.detail('job feed read', { company: company.name, open: open.length });
    for (const { role, url, location, remote, country, posted, pay } of open) {
      const job = { company: company.name, tier: company.tier, role, url, location: location || (remote ? 'Remote' : undefined), remote, posted, pay };
      if (!rightTitle(role)) left.wrongTitle += 1;
      else if (!rightPlace({ location, remote, country })) left.wrongPlace += 1;
      else if (index.seen(job) || jobs.some((j) => j.url === url)) left.alreadySeen += 1;
      else jobs.push({ ...job, ...(index.there(job).length && { alreadyThere: index.there(job) }) });
    }
  }
  jobs.sort((a, b) => String(b.posted).localeCompare(String(a.posted)));
  const pages = pagesDue(all);
  log.ok('job feeds scanned', { pagesDue: pages.due.length, companies: companies.length - notReached.filter((n) => !/more openings/.test(n.problem)).length, notReached: notReached.length, new: jobs.length, ...left });
  return { companiesRead: results.filter((r) => !r.problem).map((r) => r.company.name), notReached, leftOut: left, jobs, checkByHand: pages.due, companiesWithoutFeed: pages.total };
}

// Only postings on a known feed can be read, so this can't be sent to other addresses.
async function readPosting({ url, http = fetch }) {
  for (const { name, board } of await boardsOf()) {
    if (!urlKey(url).includes(encodeURIComponent(board.token).toLowerCase()) && !urlKey(url).includes(companyKey(name).split('-')[0])) continue;
    let job;
    try { job = (await readBoard(board, http)).jobs.find((j) => j.url === url || sameUrl(j.url, url)); } catch (err) { throw new MemoryError(`${name}'s job feed could not be read (${err.message}). Open the link instead.`); }
    if (job) {
      const text = await readText(board, job, http);
      log.ok('posting read', { company: name, characters: text.length });
      return { open: true, company: name, role: job.role, url: job.url, location: job.location, remote: job.remote, posted: job.posted, pay: job.pay, text };
    }
  }
  log.skip('posting not on a known feed');
  return { open: false, nextStep: 'It is not on a target company\'s feed: it closed, or it is from another site. Open the link to be sure.' };
}

async function checkJobs({ jobs }) {
  if (!jobs?.length || jobs.length > 100) throw new MemoryError('Give 1 to 100 jobs.');
  const index = await loadIndex();
  const checked = jobs.map((job) => {
    const seen = index.seen(job);
    const there = index.there(job);
    return { ...job, isNew: !seen, ...(seen && { seen }), ...(there.length && { alreadyThere: there }) };
  });
  log.ok('jobs checked', { given: jobs.length, new: checked.filter((j) => j.isNew).length });
  return { jobs: checked };
}

// Adds a company to the list, or changes one. Its job feed is looked for by itself.
// careful (the dashboard): a new company can't change one that is there, a feed is only looked for by name
// when the company is new, and a feed that is given has to work.
async function saveCompany({ companyId, name, feed, careful, http = fetch, ...details }) {
  if (companyId) {
    name = (await Company.findById(companyId).select('name').lean())?.name;
    if (!name) throw new MemoryError(`No company "${companyId}".`);
  }
  const key = companyKey(name);
  if (!key) throw new MemoryError('Give the company name.');
  const same = (await Company.find().select('name board').lean()).filter((c) => sameCompany(companyKey(c.name), key));
  const adding = careful && !companyId;
  const existing = companyId ? same.find((c) => c._id === companyId) : same.find((c) => companyKey(c.name) === key) || (same.length === 1 && !adding ? same[0] : null);
  if (adding && existing) throw new MemoryError(`${existing.name} is already on the list.`);
  if (!existing && same.length && !adding) throw new MemoryError(`Which one: ${same.map((c) => c.name).join(', ')}? Give the full name.`);
  const set = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
  const match = feed === 'none' || (!feed && (existing?.board?.token || (careful && existing))) ? null : await findFeed(name, feed, http);
  if (careful && feed && feed !== 'none' && (!match || match.guessed)) throw new MemoryError('That job feed could not be read. Use a link to its page on Greenhouse, Lever, Ashby, Workable or SmartRecruiters, or leave it empty.');
  if (match) set.board = { type: match.type, token: match.token };
  const _id = existing?._id || key;
  if (!existing) await Company.create({ _id, name, ...set });
  else if (Object.keys(set).length || feed === 'none') await Company.updateOne({ _id }, { ...(Object.keys(set).length && { $set: set }), ...(feed === 'none' && { $unset: { board: 1 } }) }, { runValidators: true });
  const board = feed === 'none' ? null : set.board || existing?.board;
  log.ok(existing ? 'company updated' : 'company added', { id: _id, feed: board ? board.type : 'none' });
  return {
    saved: true, added: !existing, companyId: _id, company: existing?.name || name, scanned: Boolean(board?.token), feed: board?.token && `${board.type}:${board.token}`,
    ...(match && { openings: match.jobs.length, examples: match.jobs.slice(0, 5).map((j) => `${j.role} | ${j.location || 'no location'}`), ...(match.guessed && { guessed: true }) }),
    nextStep: !board?.token ? 'No job feed was found, so scan_job_boards can\'t read it. Its careers page is checked by hand once a week instead. If it has a feed, give the link.'
      : match?.guessed ? 'The feed was found by name. Make sure that the examples belong to this company; if not, save it again with feed "none".' : undefined
  };
}

async function remember({ company, role, url, result, reason, opportunityId }, loggedBy) {
  try { await Posting.create({ _id: `${companyKey(company)}|${roleKey(role)}`.slice(0, 200), company, role, url, result, reason, opportunityId, loggedBy }); } catch (err) { if (!isDuplicate(err)) throw err; }
}

// "shown" jobs become opportunities with the status "found". "passed" ones are only remembered.
async function saveFoundJobs({ jobs = [], companiesChecked = [], loggedBy }) {
  if (!jobs.length && !companiesChecked.length) throw new MemoryError('Give at least one job, or a company whose page was checked.');
  if (jobs.filter((j) => j.result === 'shown').length > MAX_SHOWN) throw new MemoryError(`Show at most ${MAX_SHOWN} jobs in a run. Pick the best ones.`);
  const index = await loadIndex();
  const saved = [];
  for (const { result, reason, url, company, role, ...details } of jobs) {
    const seen = index.seen({ company, role, url });
    if (seen) { saved.push({ company, role, saved: false, seen }); continue; }
    try {
      if (!companyKey(company) || !roleKey(role)) throw new MemoryError('A job needs a company and a role.');
      let opportunityId;
      if (result === 'shown') {
        if (!url || !details.jobDescription) throw new MemoryError('A job to show needs its link and job description.');
        ({ opportunityId } = await saveOpportunity({ ...details, company, role, postingUrl: url, statusNote: reason, status: 'found', loggedBy }));
      }
      await remember({ company, role, url, result, reason, opportunityId }, loggedBy);
      saved.push({ company, role, saved: true, result, opportunityId });
    } catch (err) {
      if (!(err instanceof MemoryError) && err.name !== 'ValidationError') throw err;
      saved.push({ company, role, saved: false, problem: err.message }); // the others still count
    }
  }
  log.ok('found jobs saved', { shown: saved.filter((s) => s.saved && s.result === 'shown').length, passed: saved.filter((s) => s.saved && s.result === 'passed').length, skipped: saved.filter((s) => !s.saved).length });
  return { jobs: saved, ...(companiesChecked.length && await markPagesChecked(companiesChecked)) };
}

module.exports = { scanJobBoards, readPosting, checkJobs, saveFoundJobs, saveCompany, buildIndex, pagesDue, rightTitle, rightPlace, companyKey, roleKey };
