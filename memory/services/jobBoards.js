// Reads the public job feeds of target companies. Nothing here signs in or applies.
// Each company record can name its feed, e.g. { type: 'lever', token: 'olo' }.
const { MemoryError } = require('./errors');

const TIMEOUT = 20000;
const MAX_TEXT = 15000;

const id = encodeURIComponent;
const iso = (value) => { const date = new Date(value); return value && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : undefined; };
const join = (...parts) => parts.filter(Boolean).join(', ');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', middot: '·' };
const decode = (text) => text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (all, code) => {
  if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? all;
  const number = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : all;
});
// Greenhouse sends its HTML escaped, so entities are decoded before and after the tags go.
function toText(html) {
  let text = String(html || '');
  if (!/<[a-z]/i.test(text)) text = decode(text);
  text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<li[^>]*>/gi, '\n- ').replace(/<(br|\/p|\/div|\/h\d|\/ul|\/ol)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '');
  return decode(text).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
}

// list: where all the openings are. jobs: the feed in one common shape.
// one: where a single posting's text is, when the list leaves it out.
const FEEDS = {
  greenhouse: {
    list: (t) => `https://boards-api.greenhouse.io/v1/boards/${id(t)}/jobs`,
    jobs: (d) => d.jobs.map((j) => ({ ref: String(j.id), role: j.title, url: j.absolute_url, location: j.location?.name, posted: iso(j.first_published || j.updated_at) })),
    one: (t, ref) => `https://boards-api.greenhouse.io/v1/boards/${id(t)}/jobs/${id(ref)}`,
    text: (d) => d.content
  },
  lever: {
    list: (t) => `https://api.lever.co/v0/postings/${id(t)}?mode=json`,
    jobs: (d) => d.map((j) => ({
      ref: j.id, role: j.text, url: j.hostedUrl, location: join(...(j.categories?.allLocations || [j.categories?.location])), remote: j.workplaceType === 'remote', country: j.country, posted: iso(j.createdAt),
      pay: j.salaryRange?.min ? `${j.salaryRange.currency || '$'} ${j.salaryRange.min.toLocaleString('en-US')}–${(j.salaryRange.max || j.salaryRange.min).toLocaleString('en-US')} (${j.salaryRange.interval || 'per year'})` : undefined,
      html: [j.description, ...(j.lists || []).map((l) => `<p>${l.text}</p><ul>${l.content}</ul>`), j.additional].join('\n')
    }))
  },
  ashby: {
    list: (t) => `https://api.ashbyhq.com/posting-api/job-board/${id(t)}?includeCompensation=true`,
    jobs: (d) => d.jobs.filter((j) => j.isListed !== false).map((j) => ({
      ref: j.id, role: j.title, url: j.jobUrl, location: join(j.location, ...(j.secondaryLocations || []).map((l) => l.location)), remote: Boolean(j.isRemote), country: j.address?.postalAddress?.addressCountry, posted: iso(j.publishedAt),
      pay: j.compensation?.compensationTierSummary || undefined, html: j.descriptionHtml || j.descriptionPlain
    }))
  },
  workable: {
    list: (t) => `https://apply.workable.com/api/v1/widget/accounts/${id(t)}?details=true`,
    jobs: (d) => d.jobs.map((j) => ({ ref: j.shortcode, role: j.title, url: j.url, location: join(j.city, j.state, j.country), remote: Boolean(j.telecommuting), country: j.country, posted: iso(j.published_on || j.created_at), html: j.description }))
  },
  smartrecruiters: {
    list: (t) => `https://api.smartrecruiters.com/v1/companies/${id(t)}/postings?limit=100`,
    jobs: (d, t) => d.content.map((j) => ({ ref: j.id, role: j.name, url: `https://jobs.smartrecruiters.com/${id(t)}/${id(j.id)}`, location: join(j.location?.city, j.location?.region, j.location?.country), remote: Boolean(j.location?.remote), country: j.location?.country, posted: iso(j.releasedDate) })),
    total: (d) => d.totalFound,
    one: (t, ref) => `https://api.smartrecruiters.com/v1/companies/${id(t)}/postings/${id(ref)}`,
    text: (d) => Object.values(d.jobAd?.sections || {}).map((s) => `<p>${s.title || ''}</p>${s.text || ''}`).join('\n')
  }
};

async function get(url, http) {
  const answer = await http(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!answer.ok) throw new Error(`the feed answered ${answer.status}`);
  return answer.json();
}

async function readBoard({ type, token }, http = fetch) {
  const feed = FEEDS[type];
  if (!feed) throw new Error(`unknown feed "${type}"`);
  const data = await get(feed.list(token), http);
  const jobs = feed.jobs(data, token).filter((j) => j.role && j.url);
  const total = feed.total?.(data);
  return { jobs, ...(total > jobs.length && { cutOff: total - jobs.length }) };
}

async function readText({ type, token }, job, http = fetch) {
  const feed = FEEDS[type];
  const text = toText(feed.one ? feed.text(await get(feed.one(token, job.ref), http)) : job.html);
  if (!text) throw new MemoryError('The posting has no text. Open its link instead.');
  return text;
}

// "PAR Technology (Brink POS)" -> partechnology, par-technology, par
function guesses(name) {
  const words = name.replace(/\([^)]*\)/g, ' ').split(/\s[-–]\s/)[0].toLowerCase().replace(/['’.]/g, '').match(/[a-z0-9]+/g) || [];
  const short = words.filter((w) => !['ai', 'inc', 'technology', 'technologies', 'com'].includes(w));
  const dotted = name.toLowerCase().match(/^([a-z0-9]+)\.(ai|com|io)\b/); // slang.ai
  return [...new Set([words.join(''), words.join('-'), ...(short.length ? [short.join(''), short.join('-')] : []), ...(dotted ? [`${dotted[1]}${dotted[2]}`, `${dotted[1]}-${dotted[2]}`, dotted[1]] : [])])].filter(Boolean);
}

// "lever:olo", or a link to a careers page on one of these systems.
function parseFeed(text) {
  const value = String(text || '').trim();
  const direct = value.match(/^(\w+):(\w[\w. -]*)$/);
  if (direct && FEEDS[direct[1]]) return { type: direct[1], token: direct[2] };
  const link = value.match(/^(?:https?:\/\/)?[\w.-]*\b(greenhouse|lever|ashbyhq|workable|smartrecruiters)\.(?:io|co|com)\/(?:embed\/job_board\?for=)?((?:[\w.-]|%20)+)/i);
  return link ? { type: link[1].toLowerCase().replace('ashbyhq', 'ashby'), token: link[2].replace(/%20/g, ' ') } : null; // some names have spaces
}

// Looks for a company's feed: the known one first, then likely names on every system.
async function findFeed(name, known, http = fetch) {
  const read = async (feed) => { try { const { jobs } = await readBoard(feed, http); return jobs.length ? { ...feed, jobs } : null; } catch { return null; } };
  const feed = parseFeed(known);
  const exact = feed && await read(feed);
  if (exact) return exact;
  const found = await Promise.all(Object.keys(FEEDS).flatMap((type) => guesses(name).map((token) => read({ type, token }))));
  const best = found.filter(Boolean).sort((a, b) => b.jobs.length - a.jobs.length)[0];
  return best ? { ...best, guessed: true } : null;
}

module.exports = { FEEDS, readBoard, readText, toText, guesses, parseFeed, findFeed };
