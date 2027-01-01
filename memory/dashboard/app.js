// The dashboard page. It shows what the server sends and holds no rules of its
// own. Everything is added as text, never as HTML: much of it was written by
// other people.
import { readProfile, writeLine, replaceLine, addLine } from './profile-text.js';

const app = document.getElementById('app');
const sheet = document.getElementById('sheet');
const toast = document.getElementById('toast');
let data = null;
let jobsView = { group: 'open', search: '' };
let weekShown = null; // the Saturday on screen; empty means this week

const LABELS = {
  found: 'To decide', inquiry: 'Inquiry', resume_sent: 'Resume sent', applied: 'Applied', recruiter_screen: 'Recruiter screen', interview: 'Interview',
  offer: 'Offer', not_selected: 'Not selected', declined: 'Skipped', stalled: 'Gone quiet', flagged: 'Likely scam'
};
const GROUPS = {
  open: ['Open', ['inquiry', 'resume_sent', 'applied', 'recruiter_screen', 'interview', 'offer']],
  found: ['To decide', ['found']],
  over: ['Closed', ['not_selected', 'declined', 'stalled', 'flagged']],
  all: ['All', Object.keys(LABELS)]
};
const TONES = { found: 'accent', offer: 'fresh', interview: 'fresh', recruiter_screen: 'fresh', applied: 'waiting', resume_sent: 'waiting' };

/* ---- Small helpers ---- */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'value') node.value = value;
    else node.setAttribute(name === 'cls' ? 'class' : name, value === true ? '' : value);
  }
  node.append(...children.flat(3).filter((c) => c !== undefined && c !== null && c !== false && c !== '').map((c) => (c instanceof Node ? c : String(c))));
  return node;
}
const eastern = (options) => { const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options }); return (value) => (value ? f.format(new Date(value)) : ''); };
const shortDay = eastern({ weekday: 'short', month: 'short', day: 'numeric' });
const longDay = eastern({ weekday: 'long', month: 'long', day: 'numeric' });
const dayTime = eastern({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// A plain day (YYYY-MM-DD) has no time zone, so it is read at midday.
const plainDay = (day, format = shortDay) => format(`${day}T17:00:00Z`);
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const titleOf = (o) => `${o.track === 'client' ? 'Client outreach: ' : ''}${[o.role || o.person, o.company].filter(Boolean).join(', ') || 'General'}`;
const withPerson = (o) => o.role && o.person && h('p', { cls: 'soft small' }, o.person);
const needed = (missing) => missing.join(', ').replace('how he found', 'how you found');

// Only real web links become links.
function link(url, words) {
  return /^https?:\/\//i.test(url || '') ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, words) : null;
}

let toastTimer;
function say(message) {
  toast.textContent = message;
  if (sheet.open) sheet.append(toast); else document.body.append(toast); // stays above the open sheet
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.textContent = ''; }, 5000);
}

async function api(path, body) {
  const res = await fetch(`api${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1' }, body: JSON.stringify(body) } : {});
  const answer = await res.json().catch(() => ({ error: 'The server did not answer properly. Try again.' }));
  if (res.status === 401 && path !== '/sign-in') { if (sheet.open) sheet.close(); showSignIn(); }
  if (!res.ok) throw Object.assign(new Error(answer.error), { status: res.status });
  return answer;
}

// Runs a change once, says what happened, and brings everything up to date.
async function change(button, path, body, done, after) {
  button.disabled = true;
  try {
    await api(path, body);
    await load();
    if (after) await after();
    say(done);
  } catch (err) { say(err.message); } finally { button.disabled = false; }
}

// Sends one PDF as it is.
async function upload(jobId, kind, file) {
  const res = await fetch(`api/jobs/${encodeURIComponent(jobId)}/files?${new URLSearchParams({ kind, name: file.name })}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', 'X-Dashboard': '1' }, body: file });
  const answer = await res.json().catch(() => ({ error: 'The server did not answer properly. Try again.' }));
  if (res.status === 401) { if (sheet.open) sheet.close(); showSignIn(); }
  if (!res.ok) throw new Error(answer.error);
  return answer;
}
const fileLink = (id, words) => id && h('a', { href: `api/files/${encodeURIComponent(id)}`, target: '_blank', rel: 'noopener' }, words);
const both = (a, b) => (a && b ? [a, ' · ', b] : a || b);

async function copyText(value, done) {
  try { await navigator.clipboard.writeText(value); say(done); } catch { say('Copying is blocked here. Select the text instead.'); }
}

/* ---- Shared pieces ---- */
const jobLink = (o, words = titleOf(o)) => (o.opportunityId ? h('button', { cls: 'link', type: 'button', onclick: () => { location.hash = `job/${o.opportunityId}`; } }, words) : words);
const personLink = (p) => (p.contactId ? h('button', { cls: 'link', type: 'button', onclick: () => { location.hash = `person/${p.contactId}`; } }, p.name) : p.name);
const ticket = (tone, left, right, ...body) => h('article', { cls: `ticket ${tone}` }, h('div', { cls: 'top' }, h('span', {}, left), h('span', { cls: 'num' }, right)), h('div', { cls: 'body' }, body));
const block = (title, items, empty) => (items.length || empty) && h('section', {}, h('h2', {}, title), items.length ? items : h('p', { cls: 'empty' }, empty));
const rail = (items) => (items.length ? [h('div', { cls: 'rail' }, items)] : []);
const rows = (items) => (items.length ? [h('ul', { cls: 'rows' }, items)] : []);
const statusTag = (status) => h('span', { cls: `tag ${TONES[status] || 'plain'}` }, LABELS[status] || status);

function followUpActions(f, after) {
  const about = { opportunityId: f.opportunityId, contactId: f.contactId };
  const who = f.person || f.company || 'this';
  return h('div', { cls: 'actions' },
    h('button', { type: 'button', 'aria-label': `Done: ${f.what}`, onclick: (e) => change(e.currentTarget, '/follow-ups', { action: 'done', ...about }, `Follow-up with ${who} is done.`, after) }, 'Done'),
    h('button', { type: 'button', 'aria-label': `Move 3 working days: ${f.what}`, onclick: (e) => change(e.currentTarget, '/follow-ups', { action: 'set', ...about, inWorkingDays: 3 }, `Moved. The reminder for ${who} is 3 working days from now.`, after) }, 'In 3 working days'));
}

/* ---- Today ---- */
function headline(b) {
  const parts = [
    b.needsReply.length && `${count(b.needsReply.length, 'message')} to answer`,
    b.dueNow.length && `${count(b.dueNow.length, 'follow-up')} due`,
    b.toDecide.length && `${count(b.toDecide.length, 'job')} to decide on`
  ].filter(Boolean);
  if (!parts.length) return 'Nothing is waiting for you today.';
  const last = parts.pop();
  return `You have ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

async function today() {
  // The rest of the page works without these two.
  const [{ events: recent }, { posts: saved }] = await Promise.all([api('/activity?limit=5').catch(() => ({ events: [] })), api('/posts').catch(() => ({ posts: [] }))]);
  const drafts = saved.filter((p) => p.status === 'draft');
  const b = data.briefing;
  const week = b.unemployment.thisWeek;
  const lastWeek = b.unemployment.lastFinishedWeek;
  const check = b.lastInboxCheck;
  const soon = addDays(b.today, 7);
  const coming = b.comingUp.filter((f) => new Date(f.dueAt) < new Date(`${soon}T23:59:00Z`));
  return [
    h('div', { cls: 'lead' },
      h('p', { cls: 'soft' }, plainDay(b.today, longDay)),
      h('h1', {}, headline(b)),
      h('p', { cls: 'soft' },
        `This week for unemployment: ${count(week.employers, 'new employer')} on ${count(week.days, 'day')}${week.requirementMet ? ', enough to report.' : '. Georgia asks for 3 on 3 different days.'}`,
        !lastWeek.filed && ' Last week is not filed yet.'),
      check && h('p', { cls: 'soft small' }, `Messages last checked ${dayTime(check.startedAt)}.`, check.notReached.length ? ` Not reached: ${check.notReached.join(', ')}.` : '')),
    block('Answer these', rail(b.needsReply.map((m) => ticket('late', m.person || 'Someone new', shortDay(m.at),
      h('h3', {}, jobLink(m)), h('p', {}, m.summary), h('div', { cls: 'actions' }, link(m.link, 'Open the message'), m.draftReady && h('span', { cls: 'soft small' }, 'A draft reply is ready')))))),
    block('Follow up now', rail(b.dueNow.map((f) => ticket(f.overdue ? 'late' : 'waiting', f.overdue ? 'Overdue' : 'Due today', shortDay(f.dueAt),
      h('h3', {}, jobLink(f)), withPerson(f), h('p', {}, f.what), followUpActions(f))))),
    block('Interviews', rows(b.interviews.map((i) => h('li', {}, h('span', { cls: 'num' }, dayTime(i.at)), h('div', {}, jobLink(i), h('p', { cls: 'soft' }, i.summary)), link(i.link, 'Open'))))),
    block('Decide on these jobs', rail(b.toDecide.map((o) => ticket('accent', o.company, `found ${plainDay(o.foundOn)}`,
      h('h3', {}, jobLink(o, o.role)), h('p', { cls: 'soft small' }, [o.pay, o.location].filter(Boolean).join(' · ')), h('p', {}, o.why),
      h('div', { cls: 'actions' }, link(o.postingUrl, 'Read the posting'),
        h('button', { type: 'button', 'aria-label': `I applied: ${titleOf(o)}`, onclick: () => showForm(o, { status: 'applied', appliedAt: b.today }) }, 'I applied'),
        h('button', { type: 'button', 'aria-label': `Skip: ${titleOf(o)}`, onclick: (e) => change(e.currentTarget, `/jobs/${o.opportunityId}`, { status: 'declined' }, `Skipped ${titleOf(o)}.`) }, 'Skip')))))),
    block('LinkedIn posts to publish', rows(drafts.map((p) => h('li', {}, h('span', { cls: 'soft' }, 'Draft'), h('div', {}, p.topic), h('button', { type: 'button', 'aria-label': `See the post: ${p.topic}`, onclick: () => { location.hash = 'posts'; } }, 'See it'))))),
    block('Missing details', rows(b.missingDetails.map((o) => h('li', {}, h('span', { cls: 'soft' }, 'Still needed'), h('div', {}, jobLink(o), h('p', { cls: 'soft' }, needed(o.missing))), h('button', { type: 'button', onclick: () => showForm(o) }, 'Fill in'))))),
    block('Coming up in the next 7 days', rows(coming.map((f) => h('li', {}, h('span', { cls: 'num' }, shortDay(f.dueAt)), h('div', {}, jobLink(f), h('p', { cls: 'soft' }, f.what)))))
      , 'No reminders in the next 7 days.'),
    recent.length > 0 && block('Latest activity', [...rows(recent.map((e) => activityRow(e, true))), h('div', {}, h('button', { type: 'button', onclick: () => { location.hash = 'activity'; } }, 'See all activity'))])
  ];
}

/* ---- Activity ---- */
let activityView = { show: '', search: '' };
const ACTIVITY = { '': 'All', applications: 'Applications', messages: 'Messages and calls', decisions: 'Decisions', general: 'Posts and planning' };
const KIND_WORDS = { message: 'Message', call: 'Call', application: 'Application', interview: 'Interview', decision: 'Decision', post: 'Post', note: 'Note' };

// Imported lines start with "Activity log, LinkedIn (Company / Person): ", which the row already shows.
const activityRow = (e, short) => h('li', {}, h('span', { cls: 'num' }, dayTime(e.at)),
  h('div', {}, h('p', { cls: 'soft small' }, [KIND_WORDS[e.kind] || e.kind, e.kind === 'message' && e.direction && (e.direction === 'in' ? 'received' : 'sent')].filter(Boolean).join(' '), (e.company || e.person) && ' · ', jobLink(e, [e.person, e.company].filter(Boolean).join(', '))),
    h('p', { cls: short ? 'short' : 'pre' }, e.summary)), link(e.link, 'Open'));

async function activity() {
  const list = h('div', { cls: 'sections' });
  let shown = [];
  let asked = 0; // only the newest question may answer
  const load = async (older) => {
    const mine = ++asked;
    const answer = await api(`/activity?${new URLSearchParams({ show: activityView.show, search: activityView.search, skip: older ? shown.length : 0 })}`);
    if (mine !== asked) return;
    shown = older ? [...shown, ...answer.events] : answer.events;
    list.replaceChildren(...(shown.length ? rows(shown.map((e) => activityRow(e))) : [h('p', { cls: 'empty' }, activityView.search ? 'Nothing matches that search.' : 'Nothing here yet.')]),
      ...(answer.more ? [h('div', {}, h('button', { type: 'button', onclick: (e) => { e.currentTarget.disabled = true; again(true); } }, 'Show older'))] : []));
  };
  const again = (older) => load(older).catch((err) => say(err.message));
  await load();
  const filters = Object.entries(ACTIVITY).map(([show, label]) => h('button', {
    type: 'button', 'aria-pressed': String(activityView.show === show),
    onclick: (e) => { activityView.show = show; filters.forEach((f) => f.setAttribute('aria-pressed', String(f === e.currentTarget))); again(); }
  }, label));
  let typing;
  return [
    h('div', { cls: 'lead' }, h('h1', {}, 'Activity'), h('p', { cls: 'soft' }, 'Everything saved, newest first: applications, messages, decisions, posts and planning.')),
    h('div', { cls: 'filters' }, filters, h('input', { type: 'search', placeholder: 'Company, person or words', 'aria-label': 'Search activity', value: activityView.search, oninput: (e) => { activityView.search = e.target.value.trim(); clearTimeout(typing); typing = setTimeout(again, 300); } })),
    list
  ];
}

/* ---- LinkedIn posts ---- */
const POST_LABELS = { draft: 'Draft', posted: 'Posted', dropped: 'Not using' };
const POST_FORM = [['topic', 'What it is about', 'wide'], ['status', 'Status', 'status'], ['postedAt', 'Day it went live', 'date'], ['url', 'Link to the live post', 'url'], ['ideasUrl', 'Link to the idea or source', 'url'],
  ['text', 'The post, ready to paste', 'long', '3000'], ['notes', 'Notes', 'long', '1000']];

async function posts() {
  const { posts: all } = await api('/posts');
  const having = (status) => all.filter((p) => p.status === status);
  const [drafts, live, dropped] = ['draft', 'posted', 'dropped'].map(having);
  const edit = (p) => h('button', { type: 'button', 'aria-label': `Edit: ${p.topic}`, onclick: () => showPostForm(p) }, 'Edit');
  const move = (p, status, words, done) => h('button', { type: 'button', 'aria-label': `${words}: ${p.topic}`, onclick: (e) => change(e.currentTarget, `/posts/${encodeURIComponent(p.postId)}`, { status }, done) }, words);
  return [
    h('div', { cls: 'lead' }, h('h1', {}, 'LinkedIn posts'),
      h('p', { cls: 'soft' }, `${count(drafts.length, 'draft')} to publish and ${live.length} posted.`, live[0] && ` The last one went up ${shortDay(live[0].postedAt)}.`),
      h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: () => showPostForm() }, 'Add post'))),
    block('To publish', rail(drafts.map((p) => ticket('waiting', 'Draft', `saved ${shortDay(p.createdAt)}`,
      h('h3', {}, p.topic), p.notes && h('p', { cls: 'soft small pre' }, p.notes),
      p.text ? h('details', {}, h('summary', {}, 'Read the post'), h('p', { cls: 'pre' }, p.text)) : h('p', { cls: 'soft small' }, 'The text is not saved here yet. Add it with Edit.'),
      link(p.ideasUrl, 'Open the idea'),
      h('div', { cls: 'actions' }, p.text && h('button', { type: 'button', 'aria-label': `Copy the text: ${p.topic}`, onclick: () => copyText(p.text, 'Copied. Paste it into LinkedIn.') }, 'Copy text'),
        h('button', { type: 'button', 'aria-label': `I posted it: ${p.topic}`, onclick: () => showPostForm(p, { status: 'posted', postedAt: data.briefing.today }) }, 'I posted it'), edit(p), move(p, 'dropped', 'Not using', 'Moved to the ones you are not using.'))))), 'No drafts are waiting.'),
    block('Posted', rows(live.map((p) => h('li', {}, h('span', { cls: 'num' }, shortDay(p.postedAt)),
      h('div', {}, h('strong', {}, p.topic), p.notes && h('p', { cls: 'soft small pre' }, p.notes), !p.url && h('p', { cls: 'error small' }, 'The link to the post is missing.')),
      h('div', { cls: 'actions' }, link(p.url, 'See it on LinkedIn'), edit(p))))), 'Nothing posted yet.'),
    dropped.length > 0 && h('details', { cls: 'card' }, h('summary', {}, `Not using (${dropped.length})`), rows(dropped.map((p) => h('li', { cls: 'fact' }, h('div', {}, p.topic), move(p, 'draft', 'Back to drafts', 'Back in your drafts.')))))
  ];
}

function showPostForm(p, start = {}) {
  const before = { ...p, status: p?.status || 'draft', postedAt: p?.postedAt ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(p.postedAt)) : '' };
  const now = { ...before, ...start };
  const inputs = {};
  const problem = h('p', { cls: 'error', role: 'alert' });
  const fields = POST_FORM.map(([name, label, kind, maxlength]) => {
    inputs[name] = kind === 'status' ? h('select', { name }, Object.entries(POST_LABELS).map(([s, words]) => h('option', { value: s, selected: s === now.status }, words)))
      : kind === 'long' ? h('textarea', { name, value: now[name] || '', maxlength, rows: name === 'text' ? '10' : '3' })
        : h('input', { name, type: kind === 'wide' ? 'text' : kind, value: now[name] || '', required: name === 'topic', maxlength: kind === 'wide' && '200', max: kind === 'date' && data.briefing.today });
    return h('label', { cls: ['wide', 'long'].includes(kind) && 'wide' }, label, inputs[name]);
  });
  // A link or a day means that it is live.
  for (const name of ['url', 'postedAt']) inputs[name].addEventListener('input', () => { if (inputs[name].value) inputs.status.value = 'posted'; });
  const save = h('button', { cls: 'main' }, p ? 'Save' : 'Add post');
  openSheet(p ? 'Edit post' : 'Add a post',
    h('p', { cls: 'soft' }, 'This only keeps track of the post. You publish it on LinkedIn yourself.'),
    h('form', { cls: 'card', onsubmit: async (e) => {
      e.preventDefault();
      // Only what changed is sent. An emptied box is left as it was, so nothing is erased by accident.
      const body = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value.trim()]).filter(([name, value]) => value && (value !== (before[name] || '') || (!p && name === 'status'))));
      if (inputs.status.value !== 'posted') delete body.postedAt; else body.status = 'posted';
      if (!Object.keys(body).filter((name) => name !== 'status' || body.status !== before.status || !p).length) { problem.textContent = 'Nothing has changed.'; return; }
      save.disabled = true;
      let saved;
      try { saved = await api(p ? `/posts/${encodeURIComponent(p.postId)}` : '/posts', body); } catch (err) { problem.textContent = /already saved as/.test(err.message) ? 'A post with that topic is already on the list.' : err.message; save.disabled = false; return; }
      sheet.close();
      try { await show(); say(saved.missing ? 'Saved. Add the link to the post when you have it.' : 'Saved.'); } catch { say('Saved, but the page could not be refreshed. Reload it.'); }
    } }, h('div', { cls: 'form' }, fields), problem, h('div', { cls: 'actions' }, save)));
  if (start.status === 'posted') inputs.url.focus();
}

/* ---- Jobs ---- */
function jobs() {
  const quiet = new Map(data.briefing.waiting.map((w) => [w.opportunityId, w]));
  const list = h('div');
  const draw = () => {
    const words = jobsView.search.toLowerCase().split(/\s+/).filter(Boolean);
    const found = data.jobs.filter((o) => GROUPS[jobsView.group][1].includes(o.status) && words.every((w) => `${o.company} ${o.via || ''} ${o.role || ''}`.toLowerCase().includes(w)));
    list.replaceChildren(found.length
      ? h('div', { cls: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Job', 'Status', 'Applied', 'Last heard', 'Pay and place'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, found.map((o) => {
          const w = quiet.get(o.opportunityId);
          return h('tr', {},
            h('td', {}, h('strong', {}, jobLink(o, o.role || 'No specific role')), h('div', { cls: 'soft' }, o.company, o.via ? ` via ${o.via}` : '')),
            h('td', {}, statusTag(o.status)),
            h('td', { cls: 'num', 'data-label': 'Applied' }, o.appliedAt && shortDay(o.appliedAt)),
            h('td', { cls: 'num', 'data-label': 'Last heard' }, w && (w.daysQuiet ? `${count(w.daysQuiet, 'day')} ago` : 'Today')),
            h('td', { cls: 'soft small' }, [o.pay, o.location].filter(Boolean).join(' · ')));
        }))))
      : h('p', { cls: 'empty' }, words.length ? 'No job matches that search.' : 'No jobs here yet.'));
  };
  draw();
  const filters = Object.entries(GROUPS).map(([group, [label, statuses]]) => h('button', {
    type: 'button', 'aria-pressed': String(jobsView.group === group),
    onclick: () => { jobsView.group = group; filters.forEach((f, i) => f.setAttribute('aria-pressed', String(Object.keys(GROUPS)[i] === group))); draw(); }
  }, `${label} (${data.jobs.filter((o) => statuses.includes(o.status)).length})`));
  return [h('h1', {}, 'Jobs'), h('div', { cls: 'filters' }, filters,
    h('input', { type: 'search', placeholder: 'Company or job title', 'aria-label': 'Search jobs', value: jobsView.search, oninput: (e) => { jobsView.search = e.target.value; draw(); } })), list];
}

/* ---- People ---- */
let peopleSearch = '';
let peopleTrack = 'job';
const TRACK_NAMES = { job: 'Job search', client: 'Client outreach' };
function people() {
  const networkOf = { job: data.network, client: data.clients };
  let n = networkOf[peopleTrack];
  const person = (p, when, note) => h('li', { cls: 'opens' }, h('span', { cls: 'num' }, when), h('div', {}, h('strong', {}, personLink(p)), h('p', { cls: 'soft' }, [p.title, p.company].filter(Boolean).join(', ')), note && h('p', { cls: 'pre' }, note)), link(p.linkedinUrl, 'LinkedIn'));
  const ago = (days) => (days === undefined ? '' : days ? `${count(days, 'day')} ago` : 'Today');
  const groups = () => [
    block('You owe an answer', rows(n.owedAnAnswer.map((p) => person(p, shortDay(p.theyWroteOn), p.summary)))),
    block('Suggested, waiting for your yes', rows(n.suggestedNotDecided.map((p) => person(p, shortDay(p.suggestedOn), p.notes)))),
    block('Connected, no message saved yet', rows(n.connectedNotWrittenTo.map((p) => person(p, shortDay(p.connectedOn), p.lastNote || p.notes)))),
    block('Waiting for their answer', rows(n.waitingForAnswer.map((p) => person(p, ago(p.days), p.summary))), 'Nobody owes you an answer.'),
    block('Requests not accepted yet', rows(n.pendingRequests.map((p) => person(p, ago(p.days))))),
    block('Jobs where you know no one', rows(n.jobsWithNoOneInside.map((o) => h('li', {}, statusTag(o.status), h('div', {}, jobLink(o))))))
  ].filter(Boolean);
  const list = h('div', { cls: 'groups', 'aria-live': 'polite' });
  let asked = 0; // a slow answer must not replace a newer one
  let timer;
  const draw = async () => {
    const mine = ++asked;
    const search = peopleSearch.trim();
    if (search.replace(/\s/g, '').length < 2) { list.replaceChildren(...groups()); return; }
    try {
      const { people: found, more } = await api(`/people?${new URLSearchParams({ search })}`);
      if (mine !== asked) return;
      list.replaceChildren(block(`${more ? 'First ' : ''}${count(found.length, 'person', 'people')} found`, rows(found.map((p) => person(p, [p.flagged ? 'Likely scam' : CONNECTIONS[p.connection] || 'Not connected', p.track === 'client' && 'Client'].filter(Boolean).join(' · '), p.match))), 'No person or message matches that search.'));
    } catch (err) { if (mine === asked) list.replaceChildren(h('p', { cls: 'error' }, err.message)); }
  };
  draw();
  const totals = h('p', { cls: 'soft' });
  const describe = () => { totals.textContent = `${n.totals.connected} connected and ${n.totals.pending} requests waiting. Open a person to see your messages. To write to someone, ask Claude for a draft.`; };
  describe();
  const tracks = Object.entries(TRACK_NAMES).map(([track, label]) => h('button', {
    type: 'button', 'aria-pressed': String(peopleTrack === track),
    onclick: (e) => { peopleTrack = track; n = networkOf[track]; tracks.forEach((t) => t.setAttribute('aria-pressed', String(t === e.currentTarget))); describe(); draw(); }
  }, `${label} (${networkOf[track].totals.people})`));
  return [
    h('div', { cls: 'lead' }, h('h1', {}, 'People'), totals),
    h('div', { cls: 'filters' }, tracks, h('input', { type: 'search', placeholder: 'Name, company or words from a message', 'aria-label': 'Search people and messages', value: peopleSearch, oninput: (e) => { peopleSearch = e.target.value; clearTimeout(timer); timer = setTimeout(draw, 250); } })),
    list
  ];
}

const CHANNEL_NAMES = { email: 'Email', linkedin: 'LinkedIn', phone: 'Phone', in_person: 'In person' };

async function showPerson(id) {
  let file;
  try { file = await api(`/people/${encodeURIComponent(id)}`); } catch (err) { say(err.message); return; }
  const p = file.person;
  const again = () => showPerson(id);
  const isTalk = (e) => ['message', 'call'].includes(e.kind) && e.direction;
  // Read like a conversation: the oldest first. A message without its exact words shows the summary, and says so.
  const talk = file.history.toReversed().map((e) => {
    if (!isTalk(e)) return h('li', { cls: 'happened soft small' }, h('span', { cls: 'num' }, dayTime(e.at)), h('p', { cls: 'pre' }, e.summary), link(e.link, 'Open'));
    return h('li', { cls: `said ${e.direction}` },
      h('p', { cls: 'soft small' }, [e.direction === 'out' ? 'You' : p.name, e.kind === 'call' ? 'Call' : CHANNEL_NAMES[e.channel], dayTime(e.at)].filter(Boolean).join(' · ')),
      h('p', { cls: 'pre' }, e.messageText || e.summary),
      (e.link || (e.kind === 'message' && !e.messageText)) && h('p', { cls: 'soft small' }, both(e.kind === 'message' && !e.messageText && 'Summary, not the exact words', link(e.link, 'Open the original'))));
  });
  const fact = (label, value) => value && [h('dt', {}, label), h('dd', { cls: 'pre' }, value)];
  const summaries = file.history.some((e) => e.kind === 'message' && !e.messageText);
  openSheet(p.name,
    h('p', { cls: 'soft' }, [p.title, p.company].filter(Boolean).join(', ')),
    p.flagged && h('p', { cls: 'card warn' }, 'Marked as a likely scam.'),
    h('dl', { cls: 'card facts' }, p.track === 'client' && fact('List', TRACK_NAMES.client), fact('LinkedIn', both(CONNECTIONS[p.connection] || 'Not connected', link(p.linkedinUrl, 'Open profile'))), fact('Email', (p.emails || []).join(', ')), fact('Phone', p.phone)),
    file.openFollowUps.length > 0 && h('section', {}, h('h2', {}, 'Reminders'), file.openFollowUps.map((f) => h('div', { cls: 'card' }, h('p', { cls: 'num' }, shortDay(f.dueAt)), h('p', {}, f.what), followUpActions(f, again)))),
    h('section', {}, h('h2', {}, 'Messages'),
      file.olderHistoryLeftOut && h('p', { cls: 'soft small' }, 'Only the latest 200 are shown.'),
      talk.length ? h('ul', { cls: 'talk' }, talk) : h('p', { cls: 'empty' }, 'Nothing is saved with this person yet.'),
      summaries && h('p', { cls: 'soft small' }, 'Some messages were saved as a summary only. Ask Claude to fill in the exact words.')),
    file.companyOutreach.map((c) => h('details', { cls: 'card' }, h('summary', {}, `Older outreach notes for ${c.company}`), h('p', { cls: 'pre' }, c.outreach))),
    block('Jobs', rows(file.jobs.map((o) => h('li', {}, statusTag(o.status), h('div', {}, jobLink(o)))))),
    p.notes && h('section', {}, h('h2', {}, 'Notes'), h('p', { cls: 'card pre' }, p.notes)));
}

/* ---- Companies ---- */
let companiesView = { group: '', search: '' };
// A tier is saved as "1 - Remote": how important, then the group. The scout uses the number, so it stays in the data.
const groupOf = (c) => (c.tier || '').replace(/^\d+\s*[-–]\s*/, '') || 'No group';
const priorityOf = (c) => /^\d+/.exec(c?.tier || '')?.[0] || '';
const PRIORITIES = { 1: '1, first choice', 2: '2, second choice', 3: '3, backup' };
const CONNECTIONS = { connected: 'Connected', pending: 'Request sent', suggested: 'Suggested' };
const openingsOf = (c) => (c.feed ? 'Read on every search' : c.checkPages === false ? 'Not checked' : c.pagesCheckedAt ? `Checked ${shortDay(c.pagesCheckedAt)}` : 'Not checked yet');
// Some saved addresses have no https:// in front.
const site = (address) => link(/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(address || '') ? `https://${address}` : address, 'Open') || address;

async function companies() {
  const { companies: all } = await api('/companies');
  const groups = [...new Set(all.map(groupOf))];
  if (companiesView.group && !groups.includes(companiesView.group)) companiesView.group = '';
  const inGroup = (group) => all.filter((c) => !group || groupOf(c) === group);
  const list = h('div');
  const draw = () => {
    const words = companiesView.search.toLowerCase().split(/\s+/).filter(Boolean);
    const found = inGroup(companiesView.group).filter((c) => words.every((w) => [c.name, c.whatTheyDo, c.location, c.targetRoles].join(' ').toLowerCase().includes(w)));
    list.replaceChildren(found.length
      ? h('div', { cls: 'table' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Company', 'Group', 'People', 'Openings', 'Your jobs there'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, found.map((c) => {
          const connected = c.people.filter((p) => p.connection === 'connected').length;
          return h('tr', {},
            h('td', {}, h('strong', {}, h('button', { cls: 'link', type: 'button', onclick: () => { location.hash = `company/${c.companyId}`; } }, c.name)), h('div', { cls: 'soft small' }, c.whatTheyDo)),
            h('td', { cls: 'small' }, groupOf(c)),
            h('td', { cls: 'small', 'data-label': 'People' }, c.people.length ? `${c.people.length}${connected ? `, ${connected} connected` : ''}` : 'No one yet'),
            h('td', { cls: 'small', 'data-label': 'Openings' }, openingsOf(c)),
            h('td', {}, c.jobs.map((o) => h('div', {}, statusTag(o.status)))));
        }))))
      : h('p', { cls: 'empty' }, all.length ? 'No company matches that search.' : 'No companies here yet.'));
  };
  draw();
  const filters = ['', ...groups].map((group) => {
    const label = `${group || 'All'} (${inGroup(group).length})`;
    return h('button', {
      type: 'button', 'aria-pressed': String(companiesView.group === group), 'aria-label': label,
      onclick: (e) => { companiesView.group = group; filters.forEach((f) => f.setAttribute('aria-pressed', String(f === e.currentTarget))); draw(); }
    }, iconFor(group || 'All'), h('span', { cls: 'name' }, label));
  });
  return [
    h('div', { cls: 'lead' }, h('h1', {}, 'Companies'), h('p', { cls: 'soft' }, `${count(all.length, 'target company', 'target companies')}. The job scout checks their openings every week.`),
      h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: () => showCompanyForm() }, 'Add company'))),
    h('div', { cls: 'filters icons' }, filters, h('input', { type: 'search', placeholder: 'Name, place or job title', 'aria-label': 'Search companies', value: companiesView.search, oninput: (e) => { companiesView.search = e.target.value; draw(); } })),
    list
  ];
}

async function showCompany(id) {
  let c;
  try { c = (await api('/companies')).companies.find((one) => one.companyId === id); } catch (err) { say(err.message); return; }
  if (!c) { say('That company is not on the list.'); return; }
  const fact = (label, value) => value && [h('dt', {}, label), h('dd', { cls: 'pre' }, value)];
  openSheet(c.name,
    h('p', { cls: 'soft' }, c.whatTheyDo),
    h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: () => showCompanyForm(c) }, 'Edit details')),
    h('dl', { cls: 'card facts' }, fact('Group', c.tier && groupOf(c)), fact('Priority', PRIORITIES[priorityOf(c)] || priorityOf(c)), fact('Why it fits', c.whyFit), fact('Roles to look for', c.targetRoles), fact('Place', c.location),
      fact('Careers page', c.whereToLook && site(c.whereToLook)), fact('Openings', openingsOf(c))),
    block('Your jobs there', rows(c.jobs.map((o) => h('li', {}, statusTag(o.status), h('div', {}, jobLink(o, o.role || 'No specific role'), o.company !== c.name && h('p', { cls: 'soft small' }, o.company))))), 'No jobs saved there yet.'),
    block('People', rows(c.people.map((p) => h('li', {}, h('span', { cls: 'soft small' }, CONNECTIONS[p.connection] || 'Not connected'), h('div', {}, h('strong', {}, personLink(p)), h('p', { cls: 'soft' }, p.title)), link(p.linkedinUrl, 'LinkedIn')))), 'You know no one there yet. Ask Claude for someone to reach out to.'),
    (c.notes || c.outreach || c.status) && h('section', {}, h('h2', {}, 'Notes'), h('dl', { cls: 'card facts' }, fact('Notes', c.notes), fact('Outreach', c.outreach), fact('Tracker status', c.status)),
      (c.outreach || c.status) && h('p', { cls: 'soft small' }, 'Outreach and tracker status came from the spreadsheet in December 2026 and may be out of date. The jobs and people above are current.')));
}

const COMPANY_FORM = [
  ['name', 'Company'], ['group', 'Group', 'group'], ['priority', 'Priority', 'priority'], ['whatTheyDo', 'What they do', 'wide'], ['whyFit', 'Why it fits you', 'long'], ['targetRoles', 'Roles to look for', 'wide'],
  ['location', 'Place'], ['whereToLook', 'Careers page'], ['feed', 'Job feed link, if you know it'], ['checkPages', 'Check its careers page every week', 'yesno'], ['notes', 'Notes', 'long']
];

async function showCompanyForm(c) {
  let groups = [];
  try { groups = [...new Set((await api('/companies')).companies.filter((one) => one.tier).map(groupOf))]; } catch { /* the box still works without suggestions */ }
  const before = { ...c, group: c?.tier ? groupOf(c) : '', priority: priorityOf(c), checkPages: c?.checkPages === false ? 'no' : 'yes' };
  const inputs = {};
  const problem = h('p', { cls: 'error', role: 'alert' });
  const fields = COMPANY_FORM.filter(([name]) => !c || name !== 'name').map(([name, label, kind]) => {
    inputs[name] = kind === 'yesno' ? h('select', { name }, ['yes', 'no'].map((v) => h('option', { value: v, selected: v === before[name] }, v === 'yes' ? 'Yes' : 'No')))
      : kind === 'priority' ? h('select', { name }, ['', ...new Set([...Object.keys(PRIORITIES), before.priority].filter(Boolean))].map((v) => h('option', { value: v, selected: v === before.priority }, PRIORITIES[v] || v || 'Not set')))
      : kind === 'long' ? h('textarea', { name, value: before[name] || '', maxlength: '4000' })
        : h('input', { name, type: 'text', value: before[name] || '', required: name === 'name', list: kind === 'group' && 'groups' });
    return h('label', { cls: ['wide', 'long'].includes(kind) && 'wide' }, label, inputs[name]);
  });
  const save = h('button', { cls: 'main' }, c ? 'Save details' : 'Add company');
  const submit = async (e) => {
    e.preventDefault();
    // Only what changed is sent. An emptied box is left as it was, so nothing is erased by accident.
    const body = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value.trim()]).filter(([name, value]) => value && value !== (before[name] || '')));
    if (body.checkPages) body.checkPages = body.checkPages === 'yes';
    if (body.group || body.priority) {
      const [group, priority] = [body.group || before.group, body.priority || before.priority];
      if (!group) { problem.textContent = 'Give the group too, such as Remote.'; return; }
      body.tier = priority ? `${priority} - ${group}` : group;
      delete body.group;
      delete body.priority;
    }
    if (!Object.keys(body).length) { problem.textContent = 'Nothing has changed.'; return; }
    save.disabled = true;
    problem.textContent = '';
    if (!c || body.feed) save.textContent = 'Looking for its job feed…';
    try {
      const saved = await api(c ? `/companies/${encodeURIComponent(c.companyId)}` : '/companies', body);
      if (page === 'companies') await show();
      if (saved.guessed) { confirmFeed(saved); return; }
      if (location.hash === `#company/${saved.companyId}`) await showCompany(saved.companyId); else location.hash = `company/${saved.companyId}`;
      say(c ? 'Saved.' : saved.scanned ? `Added. ${count(saved.openings, 'opening')} found in its job feed.` : 'Added. It has no job feed we can read, so its careers page is checked every week.');
    } catch (err) { problem.textContent = err.message; save.disabled = false; save.textContent = c ? 'Save details' : 'Add company'; }
  };
  openSheet(c ? `Edit ${c.name}` : 'Add a company',
    h('form', { cls: 'card', onsubmit: submit }, h('div', { cls: 'form' }, fields), h('datalist', { id: 'groups' }, groups.map((t) => h('option', { value: t }))), problem, h('div', { cls: 'actions' }, save)));
}

// A feed that was found by name could belong to another company with that name.
function confirmFeed(saved) {
  const open = () => { location.hash = `company/${saved.companyId}`; };
  openSheet(`Is this ${saved.company}?`,
    h('p', {}, `${saved.company} is added. A job feed with that name has ${count(saved.openings, 'opening')}, such as:`),
    h('ul', { cls: 'rows' }, saved.examples.map((t) => h('li', { cls: 'fact' }, h('p', {}, t.replace(' | ', ', '))))),
    h('div', { cls: 'actions' }, h('button', { type: 'button', cls: 'main', onclick: open }, 'Yes, use it'),
      h('button', { type: 'button', onclick: (e) => change(e.currentTarget, `/companies/${encodeURIComponent(saved.companyId)}`, { feed: 'none' }, 'Feed removed. Its careers page is checked every week instead.', open) }, 'No, another company')));
}

/* ---- Clients ---- */
const STAGE_LABELS = { found: 'To contact', contacted: 'Contacted', talking: 'Talking', call_booked: 'Call booked', quoted: 'Quoted', won: 'Won', lost: 'Lost', skipped: 'Skipped' };
const STAGE_TONES = { found: 'accent', contacted: 'waiting', talking: 'fresh', call_booked: 'fresh', quoted: 'fresh', won: 'fresh' };
const SEGMENT_LABELS = { distributor: 'Distributor', manufacturer: 'Manufacturer', caterer: 'Caterer', venue: 'Event venue', agency: 'Agency', other: 'Other' };
const RESULT_STEPS = [['companies', 'Companies'], ['contacted', 'Contacted'], ['accepted', 'Accepted'], ['replied', 'Replied'], ['call', 'Calls'], ['quoted', 'Quoted'], ['won', 'Won']];
const dollars = (n) => `$${Number(n).toLocaleString('en-US')}`;
const clientLink = (c) => h('button', { cls: 'link', type: 'button', onclick: () => { location.hash = `client/${c.prospectId}`; } }, c.name);
const stageTag = (stage) => h('span', { cls: `tag ${STAGE_TONES[stage] || 'plain'}` }, STAGE_LABELS[stage]);
let clientsView = { segment: '', search: '' };

async function clients() {
  const { requests: r, results, companies: open, closed, peopleWithoutCompany } = await api('/clients');
  const list = h('div', { cls: 'sections' });
  const matches = (c) => (!clientsView.segment || c.segment === clientsView.segment)
    && clientsView.search.toLowerCase().split(/\s+/).filter(Boolean).every((w) => [c.name, c.location, c.problem, ...c.people.map((p) => p.name)].join(' ').toLowerCase().includes(w));
  const who = (c) => c.people.map((p) => h('div', {}, personLink(p), h('span', { cls: 'soft small' }, ` ${CONNECTIONS[p.connection] || 'Not connected'}`)));
  const table = (found) => h('div', { cls: 'table' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Company', 'Stage', 'People', 'Last message', 'Next'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, found.map((c) => h('tr', {},
      h('td', {}, h('strong', {}, clientLink(c)), h('div', { cls: 'soft small' }, [SEGMENT_LABELS[c.segment], c.location].filter(Boolean).join(' · ')), c.problem && h('p', { cls: 'small' }, c.problem)),
      h('td', {}, stageTag(c.stage), c.quote !== undefined && h('div', { cls: 'num small' }, dollars(c.quote)), c.missing && h('p', { cls: 'error small' }, `Missing: ${c.missing.join(', ')}`)),
      h('td', { cls: 'small', 'data-label': 'People' }, c.people.length ? who(c) : 'No one yet'),
      h('td', { cls: 'small', 'data-label': 'Last message' }, c.lastTalk ? `${c.lastTalk.direction === 'in' ? 'They wrote' : 'You wrote'} ${shortDay(c.lastTalk.at)}` : 'None'),
      h('td', { cls: 'small', 'data-label': 'Next' }, c.followUpDue ? `Follow up ${shortDay(c.followUpDue)}` : c.closedReason || ''))))));
  const draw = () => {
    const [now, over] = [open.filter(matches), closed.filter(matches)];
    list.replaceChildren(...[
      now.length ? table(now) : h('p', { cls: 'empty' }, open.length ? 'No open company matches.' : 'No companies yet. The daily client search adds them.'),
      over.length > 0 && h('details', { cls: 'card' }, h('summary', {}, `Won, lost and skipped (${over.length})`), table(over))
    ].filter(Boolean));
  };
  draw();
  const segments = ['', ...Object.keys(SEGMENT_LABELS).filter((s) => [...open, ...closed].some((c) => c.segment === s))];
  const filters = segments.map((segment) => h('button', {
    type: 'button', 'aria-pressed': String(clientsView.segment === segment),
    onclick: (e) => { clientsView.segment = segment; filters.forEach((f) => f.setAttribute('aria-pressed', String(f === e.currentTarget))); draw(); }
  }, `${SEGMENT_LABELS[segment] || 'All'} (${open.filter((c) => !segment || c.segment === segment).length})`));
  const share = (row, step) => (step !== 'companies' && step !== 'contacted' && row.contacted ? h('span', { cls: 'soft small' }, ` ${Math.round((100 * row[step]) / row.contacted)}%`) : '');
  return [
    h('div', { cls: 'lead' }, h('h1', {}, 'Clients'),
      h('p', { cls: 'soft' }, `${count(r.last7Days, 'LinkedIn request')} in the last 7 days, out of ${r.limit7Days}: ${r.client7Days} to clients and ${r.job7Days} for the job search. ${r.clientLeftToday ? `${r.clientLeftToday} more can go to clients today.` : 'No more to clients today.'}`),
      (results.all.quotedOpen > 0 || results.all.wonValue > 0) && h('p', {}, `${dollars(results.all.quotedOpen)} quoted and waiting, ${dollars(results.all.wonValue)} won.`),
      h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: () => showClientForm() }, 'Add company'))),
    results.all.companies > 0 && h('section', {}, h('h2', {}, 'Results so far'), h('div', { cls: 'table' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Kind'), RESULT_STEPS.map(([, label]) => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, Object.entries(results).map(([segment, row]) => h('tr', {}, h('td', {}, h('strong', {}, SEGMENT_LABELS[segment] || 'All')),
        RESULT_STEPS.map(([step, label]) => h('td', { cls: 'num', 'data-label': label }, row[step], share(row, step)))))))), h('p', { cls: 'soft small' }, 'Percentages are out of the companies you contacted.')),
    h('div', { cls: 'filters' }, filters, h('input', { type: 'search', placeholder: 'Company, person or place', 'aria-label': 'Search clients', value: clientsView.search, oninput: (e) => { clientsView.search = e.target.value; draw(); } })),
    list,
    block('Client contacts without a company here', rows(peopleWithoutCompany.map((p) => h('li', {}, h('span', { cls: 'soft small' }, CONNECTIONS[p.connection] || 'Not connected'), h('div', {}, h('strong', {}, personLink(p)), h('p', { cls: 'soft' }, p.company))))))
  ];
}

async function showClient(id) {
  let c;
  try { const all = await api('/clients'); c = [...all.companies, ...all.closed].find((one) => one.prospectId === id); } catch (err) { say(err.message); return; }
  if (!c) { say('That company is not on the client list.'); return; }
  const fact = (label, value) => value && [h('dt', {}, label), h('dd', { cls: 'pre' }, value)];
  openSheet(c.name,
    h('p', { cls: 'soft' }, [SEGMENT_LABELS[c.segment], c.location, c.size].filter(Boolean).join(' · ')),
    h('div', { cls: 'actions' }, stageTag(c.stage), c.stageSince && h('span', { cls: 'soft small' }, `since ${shortDay(c.stageSince)}`), h('button', { type: 'button', onclick: () => showClientForm(c) }, 'Edit or change stage')),
    c.missing && h('p', { cls: 'card warn' }, `Still missing: ${c.missing.join(', ')}.`),
    h('dl', { cls: 'card facts' }, fact('What could be fixed', c.problem), fact('Seen at', c.evidenceUrl && site(c.evidenceUrl)), fact('Website', c.website && site(c.website)), fact('Tools they use', c.systems),
      fact('Offer', c.offer), fact('Price', c.quote !== undefined && dollars(c.quote)), fact('Why it ended', c.closedReason), fact('Follow up', c.followUpDue && shortDay(c.followUpDue)), fact('Last message', c.lastTalk?.summary)),
    block('People', rows(c.people.map((p) => h('li', {}, h('span', { cls: 'soft small' }, CONNECTIONS[p.connection] || 'Not connected'), h('div', {}, h('strong', {}, personLink(p)), h('p', { cls: 'soft' }, p.title), p.draft && h('p', { cls: 'pre' }, p.draft)), link(p.linkedinUrl, 'LinkedIn')))), 'No one is saved there yet. Ask Claude to find the right person.'),
    c.notes && h('section', {}, h('h2', {}, 'Notes'), h('p', { cls: 'card pre' }, c.notes)));
}

const CLIENT_FORM = [['name', 'Company'], ['segment', 'Kind', 'choice', SEGMENT_LABELS], ['stage', 'Stage', 'choice', STAGE_LABELS], ['quote', 'Price in dollars', 'number'], ['closedReason', 'Why it ended, if it did', 'wide'], ['problem', 'What could be fixed', 'long', '600'], ['offer', 'What you offered', 'wide'],
  ['website', 'Website'], ['location', 'Place'], ['size', 'Number of people'], ['systems', 'Tools they use'], ['note', 'Add a note', 'long', '500']];

function showClientForm(c) {
  const before = { segment: 'distributor', stage: 'found', ...c };
  const inputs = {};
  const problem = h('p', { cls: 'error', role: 'alert' });
  const fields = CLIENT_FORM.filter(([name]) => !c || name !== 'name').map(([name, label, kind, extra]) => {
    const now = before[name] ?? '';
    inputs[name] = kind === 'choice' ? h('select', { name }, Object.entries(extra).map(([v, words]) => h('option', { value: v, selected: v === now }, words)))
      : kind === 'long' ? h('textarea', { name, value: now, maxlength: extra })
        : h('input', { name, type: kind === 'number' ? 'number' : 'text', min: kind === 'number' && '0', step: kind === 'number' && 'any', value: String(now), required: name === 'name' });
    return h('label', { cls: ['wide', 'long'].includes(kind) && 'wide' }, label, inputs[name]);
  });
  const save = h('button', { cls: 'main' }, c ? 'Save' : 'Add company');
  openSheet(c ? `Edit ${c.name}` : 'Add a client company', h('form', { cls: 'card', onsubmit: async (e) => {
    e.preventDefault();
    // Only what changed is sent. An emptied box is left as it was, so nothing is erased by accident.
    const body = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.value.trim()]).filter(([name, value]) => value && (value !== String(before[name] ?? '') || (!c && ['segment', 'stage'].includes(name)))));
    if (body.quote) body.quote = Number(body.quote);
    if (!Object.keys(body).length) { problem.textContent = 'Nothing has changed.'; return; }
    save.disabled = true;
    try {
      const saved = await api(c ? `/clients/${encodeURIComponent(c.prospectId)}` : '/clients', body);
      if (page === 'clients') await show();
      if (location.hash === `#client/${saved.prospectId}`) await showClient(saved.prospectId); else location.hash = `client/${saved.prospectId}`;
      say(saved.warning || (saved.missing ? `Saved. Still missing: ${saved.missing.join(', ')}.` : 'Saved.'));
    } catch (err) { problem.textContent = err.message; save.disabled = false; }
  } }, h('div', { cls: 'form' }, fields), problem, h('div', { cls: 'actions' }, save)));
}

/* ---- Profile ---- */
// Shows **bold** and links, added as text like everything else.
function rich(words) {
  const parts = [];
  let from = 0;
  for (const m of words.matchAll(/\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s)|]*[^\s)|.,;:]/g)) {
    parts.push(words.slice(from, m.index), m[1] ? h('strong', {}, m[1]) : link(m[3] || m[0], m[2] || m[0].replace(/^https?:\/\/(www\.)?/, '').replace(/^(drive\.google\.com)\/.+/, '$1')));
    from = m.index + m[0].length;
  }
  return [...parts, words.slice(from)];
}

// The base resumes: the ones to use first, then the older ones, which past applications link to.
function resumeSection(resumes) {
  const card = (r) => h('li', { cls: 'fact' }, h('div', {}, h('strong', {}, r.name), h('p', { cls: 'soft small' }, r.status), r.useFor && h('p', {}, `For: ${r.useFor}`), r.leadWith && h('p', {}, `Leads with: ${r.leadWith}`),
    r.sentTo.length > 0 && h('p', { cls: 'small' }, 'Sent to: ', r.sentTo.map((o, i) => [i > 0 && ', ', jobLink(o, o.company)]))), link(r.url, 'Open') || h('span', { cls: 'soft small' }, 'No file yet'));
  const older = resumes.filter((r) => !r.ready);
  return h('section', {}, h('h2', { tabindex: '-1' }, 'Resume versions'), rows(resumes.filter((r) => r.ready).map(card)),
    older.length > 0 && h('details', { cls: 'card' }, h('summary', {}, `Older and unfinished versions (${older.length})`), rows(older.map(card))),
    h('p', { cls: 'soft small' }, 'Resumes tailored for one job are on that job. To add a base version, tell Claude.'));
}

async function profile() {
  const [saved, { resumes }] = await Promise.all([api('/profile'), api('/resumes').catch(() => ({ resumes: [] }))]);
  const [start, ...sections] = readProfile(saved.profile);
  const edit = (item, labels, title) => h('button', { type: 'button', cls: 'link edit', 'aria-label': `Edit: ${(item.cells?.[1] || item.text).slice(0, 80)}`, onclick: () => showFact(saved.profile, item, labels, title) }, 'Edit');
  const draw = (b, title) => {
    if (b.kind === 'text') return h('div', { cls: 'card fact' }, h('p', {}, rich(b.text)), edit(b, ['Text'], title));
    if (b.kind === 'list') return h('ul', { cls: 'rows' }, b.items.map((i) => h('li', { cls: 'fact' }, h('p', {}, rich(i.text)), edit(i, ['Fact'], title))));
    return h('div', { cls: 'table grid' }, h('table', {},
      h('thead', {}, h('tr', {}, b.head.map((t) => h('th', { scope: 'col' }, t)), h('th', { scope: 'col' }, h('span', { cls: 'hidden' }, 'Edit')))),
      h('tbody', {}, b.rows.map((r) => h('tr', {}, r.cells.map((c, i) => h('td', { 'data-label': b.head[i] }, rich(c))), h('td', {}, edit(r, b.head, title)))))));
  };
  const drawn = sections.map((s) => {
    const last = s.blocks.findLast((b) => b.kind !== 'text');
    const blank = last && (last.kind === 'table' ? { cells: last.head.map(() => '') } : { mark: '- ', text: '' });
    return h('section', {}, h('h2', { tabindex: '-1' }, s.title), s.blocks.map((b) => draw(b, s.title)),
      last && h('div', {}, h('button', { type: 'button', 'aria-label': `Add to ${s.title}`, onclick: () => showFact(saved.profile, { ...blank, after: last.end }, last.head || ['Fact'], s.title) }, 'Add')));
  });
  if (resumes.length) { sections.push({ title: 'Resume versions' }); drawn.push(resumeSection(resumes)); }
  return [
    h('div', { cls: 'lead beside' }, h('h1', {}, 'Profile'),
      h('p', { cls: 'soft' }, 'The facts Claude uses for every resume, cover letter, message and interview answer. '),
      h('p', { cls: 'soft small' }, `Last changed ${dayTime(saved.updatedAt)}.`)),
    h('div', { cls: 'guide' }, sectionMenu(sections.map((s) => s.title), drawn), h('div', { cls: 'sections' }, start.blocks.map((b) => draw(b, 'Profile')), drawn))
  ];
}

// One icon for each page, section or group of companies, found by a word in its name. Without one, it gets its first letter.
const RING = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z';
const ICONS = [
  [/^profile$/i, 'M3 5h18v14H3ZM8.5 12.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM5.5 16c.4-1.5 1.5-2 3-2s2.6.5 3 2M14.5 10h4M14.5 14h4'],
  [/^today$/i, 'M4 6h16v14H4ZM4 10.5h16M8 3.5V7M16 3.5V7M9 15l2 2 4-3.5'],
  [/^jobs$/i, 'M4 8h16v11H4ZM9 8V5h6v3M4 13h16'],
  [/^people$/i, 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c0-3.5 2.5-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c2.3.7 3.5 2.5 3.5 5.2'],
  [/^companies$/i, 'M5 21V4h9v17M14 9h5v12M3 21h18M8 8h3M8 12h3M8 16h3'],
  [/^clients$/i, 'M12 3v18M16.500 7.500C16 5.800 14.300 5 12 5c-2.600 0-4.500 1.200-4.500 3.300 0 4.700 9.300 2.300 9.300 7.200 0 2.200-2 3.500-4.800 3.500-2.600 0-4.400-1-4.900-3'],
  [/^posts$/i, 'M4 10v4h3l8 4V6L7 10ZM7.5 14.5 9 20h2.500l-1.300-4.500M18.500 9a4 4 0 0 1 0 6'],
  [/^gdol$/i, 'M3 9.5 12 4l9 5.5ZM5.5 9.5V17M10 9.5V17M14 9.5V17M18.5 9.5V17M3.5 20.5h17'],
  [/^add job$/i, 'M12 4.5v15M4.5 12h15'],
  [/^sign out$/i, 'M10 4H5v16h5M10 12h10.5M16.5 8l4 4-4 4'],
  [/^all$/i, 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z'],
  [/voice/i, 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6'],
  [/watch/i, 'M2 12c3-5 6-7 10-7s7 2 10 7c-3 5-6 7-10 7s-7-2-10-7ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'],
  [/remote/i, 'M3 11l9-7 9 7M5.5 9.5V20h13V9.5M10 20v-6h4v6'],
  [/recruit|agenc|staffing/i, 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c0-3.5 2.5-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c2.3.7 3.5 2.5 3.5 5.2'],
  [/atlanta|georgia|local/i, 'M12 21c-4.500-5-7-8.300-7-11.500a7 7 0 0 1 14 0c0 3.200-2.500 6.500-7 11.500ZM12 7a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5Z'],
  [/contact/i, 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21c0-4 3.5-6 8-6s8 2 8 6'],
  [/goal/i, `${RING}M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z`],
  [/work/i, 'M4 8h16v11H4ZM9 8V5h6v3M4 13h16'],
  [/number/i, 'M9 4 7 20M17 4l-2 16M4 9h16M4 15h16'],
  [/education|certif/i, 'M2 9l10-5 10 5-10 5ZM6 11.5V17c3 2.5 9 2.5 12 0v-5.5M22 9v6'],
  [/skill/i, 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16'],
  [/project/i, 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8Z'],
  [/never/i, `${RING}M5.6 5.6l12.8 12.8`],
  [/resume versions/i, 'M8 3h7l4 4v11H8ZM15 3v4h4M5 7v14h11'],
  [/resume/i, 'M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h6'],
  [/online/i, `${RING}M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18`]
];
function iconFor(title) {
  const shape = ICONS.find(([word]) => word.test(title))?.[1];
  if (!shape) return h('span', { cls: 'letter', 'aria-hidden': 'true' }, title.slice(0, 1).toUpperCase());
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  svg.firstChild.setAttribute('d', shape);
  return svg;
}

// Stays on screen (beside the sections, or above them when it's narrow) and marks the one being read.
function sectionMenu(titles, drawn) {
  const buttons = titles.map((title, i) => h('button', { type: 'button', 'aria-label': title, onclick: () => { const heading = drawn[i].querySelector('h2'); heading.focus({ preventScroll: true }); heading.scrollIntoView(); } }, iconFor(title), h('span', { cls: 'name' }, title)));
  const menu = h('nav', { cls: 'jump', 'aria-label': 'Sections' }, buttons);
  let marked = -1;
  onScroll = () => {
    const line = parseFloat(getComputedStyle(drawn[0].querySelector('h2')).scrollMarginTop) + 8;
    const now = Math.max(0, drawn.findLastIndex((s) => s.getBoundingClientRect().top <= line));
    if (now === marked) return;
    marked = now;
    buttons.forEach((b, i) => { if (i === now) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    menu.scrollTo({ left: buttons[now].offsetLeft - (menu.clientWidth - buttons[now].offsetWidth) / 2 });
  };
  return menu;
}

// One fact: edits the line it came from, or adds a line after the last one.
function showFact(text, item, labels, title) {
  const adding = item.after !== undefined;
  const now = item.cells || [item.text];
  const inputs = labels.map((label, i) => h('textarea', { value: now[i] || '', maxlength: '5000', required: i === 0, rows: (now[i] || '').length > 200 ? '10' : '3', 'aria-label': label }));
  const problem = h('p', { cls: 'error', role: 'alert' });
  const save = h('button', { cls: 'main' }, adding ? 'Add' : 'Save');
  openSheet(`${adding ? 'Add to' : 'Edit'} ${title}`,
    h('p', { cls: 'soft' }, 'Claude reads this as fact. It does not change any resume or online profile by itself.'),
    h('form', { cls: 'card', onsubmit: async (e) => {
      e.preventDefault();
      const values = inputs.map((input) => input.value);
      if (!values[0].trim()) { problem.textContent = `${labels[0]} can't be empty.`; return; }
      if (values.every((v, i) => v.trim() === (now[i] || '').trim())) { problem.textContent = 'Nothing has changed.'; return; }
      const line = writeLine(item, values);
      save.disabled = true;
      try {
        await api('/profile', adding ? addLine(text, item.after, line) : replaceLine(text, item.at, line));
      } catch (err) {
        problem.textContent = /^Not found/.test(err.message) ? 'The profile changed since you opened this page. Copy your text, reload the page and try again.'
          : /^Found \d+ times/.test(err.message) ? 'That exact line is in the profile more than once, so it was not changed. Ask Claude to change it.' : err.message;
        save.disabled = false;
        return;
      }
      sheet.close();
      const place = window.scrollY;
      try { await show(); window.scrollTo(0, place); say('Saved. Ask Claude to check your resumes and online profiles against it.'); } catch { say('Saved, but the page could not be refreshed. Reload it.'); }
    } }, inputs.map((input, i) => h('label', {}, labels[i], input)), problem, h('div', { cls: 'actions' }, save)));
}

/* ---- Unemployment ---- */
const UI_FIELDS = [['date', 'Date of contact'], ['activity', 'Activity'], ['method', 'Method'], ['employer', 'Employer'], ['street', 'Street'], ['suite', 'Suite'], ['city', 'City'], ['state', 'State'], ['zip', 'Zip'], ['phone', 'Phone'], ['website', 'Website'],
  ['foundThrough', 'Found through'], ['foundDetails', 'Details'], ['contactType', 'Type of contact'], ['jobDetails', 'Job details'], ['jobOffered', 'Job offered']];

async function unemployment() {
  const w = await api(`/unemployment?date=${weekShown || data.briefing.today}`);
  const go = (n) => () => { weekShown = addDays(w.weekEnding, n); show(); };
  const copy = (value) => copyText(value, `Copied: ${value}`);
  return [
    h('div', { cls: 'lead' },
      h('h1', {}, `Week of ${plainDay(w.weekStart)} to ${plainDay(w.weekEnding)}`),
      h('p', { cls: 'soft' }, w.alreadyFiled ? `Filed ${plainDay(w.alreadyFiled.submittedOn)}. Confirmation ${w.alreadyFiled.confirmation}.` : `${count(w.employers, 'new employer')} on ${count(w.days, 'day')}. ${w.requirementMet ? 'That is enough to report.' : 'Georgia asks for 3 on 3 different days.'}`),
      h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: go(-7) }, 'Week before'), h('button', { type: 'button', disabled: !w.weekIsOver, onclick: go(7) }, 'Week after'))),
    w.alreadyFiled && block('Payment request', [h('dl', { cls: 'card facts' }, [['Requested', w.alreadyFiled.payment?.submitted || 'Not recorded'], ['Confirmation', w.alreadyFiled.payment?.confirmation], ['Earnings reported', w.alreadyFiled.payment?.grossEarnings], ['Notes', w.alreadyFiled.notes]]
      .filter(([, value]) => value).map(([label, value]) => [h('dt', {}, label), h('dd', { cls: 'pre' }, value)])),
      h('div', {}, h('button', { type: 'button', onclick: () => showPayment(w) }, w.alreadyFiled.payment ? 'Edit payment request' : 'Add payment request'))]),
    w.warnings.length > 0 && !w.alreadyFiled && h('ul', { cls: 'card warn' }, w.warnings.map((t) => h('li', {}, t))),
    block('Contacts to report', rail(w.contacts.map((c) => ticket(c.missing.length && !w.alreadyFiled ? 'waiting' : 'fresh', c.employer, c.date,
      h('h3', {}, jobLink(c, c.jobDetails)),
      h('dl', { cls: 'facts small' }, UI_FIELDS.filter(([field]) => c[field]).map(([field, label]) => [h('dt', {}, label), h('dd', {}, h('button', { cls: 'link', type: 'button', title: 'Copy', 'aria-label': `Copy ${label}: ${c[field]}`, onclick: () => copy(c[field]) }, c[field]))])),
      c.missing.length > 0 && !w.alreadyFiled && h('p', { cls: 'error small' }, `Missing: ${needed(c.missing)}`)))), 'No employer contacts this week yet.'),
    w.contacts.length > 0 && h('p', { cls: 'soft small' }, 'Tap a value to copy it into MyUI. After you submit, give Claude the confirmation number so the week is marked as filed.'),
    w.alsoPossible.length > 0 && block('Could also be reported', rows(w.alsoPossible.map((c) => h('li', {}, h('span', { cls: 'num' }, c.date), h('div', {}, jobLink(c, c.name)))))),
    w.leftOut.length > 0 && h('details', { cls: 'card' }, h('summary', {}, `Left out (${w.leftOut.length})`), h('ul', {}, w.leftOut.map((c) => h('li', { cls: 'soft' }, `${c.name}: ${c.why}`))))
  ];
}

function showPayment(w) {
  const now = w.alreadyFiled.payment || {};
  const fields = [['submitted', 'When you requested it', '120'], ['confirmation', 'Confirmation, or "None shown"', '200'], ['grossEarnings', 'Gross earnings you reported', '40']];
  const inputs = fields.map(([name, , maxlength]) => h('input', { name, type: 'text', value: now[name] || '', maxlength, required: name === 'submitted' }));
  const problem = h('p', { cls: 'error', role: 'alert' });
  const save = h('button', { cls: 'main' }, 'Save');
  openSheet(`Payment request, week ending ${plainDay(w.weekEnding)}`, h('form', { cls: 'card', onsubmit: async (e) => {
    e.preventDefault();
    // Only what changed is sent. An emptied box is left as it was.
    const body = Object.fromEntries(inputs.map((input) => [input.name, input.value.trim()]).filter(([name, value]) => value && value !== (now[name] || '')));
    if (!Object.keys(body).length) { problem.textContent = 'Nothing has changed.'; return; }
    save.disabled = true;
    try { await api('/unemployment/payment', { weekEnding: w.weekEnding, ...body }); } catch (err) { problem.textContent = err.message; save.disabled = false; return; }
    sheet.close();
    try { await show(); say('Payment request saved.'); } catch { say('Saved, but the page could not be refreshed. Reload it.'); }
  } }, inputs.map((input, i) => h('label', {}, fields[i][1], input)), problem, h('div', { cls: 'actions' }, save)));
}

/* ---- One job ---- */
function openSheet(title, ...content) {
  toast.textContent = '';
  document.body.append(toast);
  sheet.replaceChildren(h('div', { cls: 'sheet' }, h('header', {}, h('h1', { id: 'sheet-title', tabindex: '-1' }, title), h('button', { type: 'button', onclick: () => sheet.close() }, 'Close')), content));
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  sheet.querySelector('#sheet-title').focus();
}

// They are saved at the end of the job description, or as a note that starts with these words.
function talkingPoints({ job, history }) {
  const note = history.find((e) => e.aboutThisJob && /^Interview talking points:/i.test(e.summary));
  return (note ? note.summary.replace(/^[^:]+:\s*/, '') : (job.jobDescription || '').split(/^Talking points for an interview:\s*/im)[1] || '').trim();
}

async function showJob(id) {
  let file;
  try { file = await api(`/jobs/${encodeURIComponent(id)}`); } catch (err) { say(err.message); return; }
  const o = file.job;
  const again = () => showJob(id);
  const members = file.people.map((p) => p.contactId);
  const mine = [...data.briefing.dueNow, ...data.briefing.comingUp].filter((f) => f.opportunityId === id || (!f.opportunityId && members.includes(f.contactId)));

  const status = h('select', { id: 'status' }, data.statuses.map((s) => h('option', { value: s, selected: s === o.status }, LABELS[s] || s)));
  const hint = h('p', { cls: 'soft small' });
  const save = h('button', { type: 'button', cls: 'main', disabled: true, onclick: (e) => change(e.currentTarget, `/jobs/${id}`, { status: status.value }, `Status is now ${LABELS[status.value]}.`, again) }, 'Save status');
  status.addEventListener('change', () => {
    save.disabled = status.value === o.status;
    hint.textContent = status.value === 'applied' && !o.appliedAt ? 'This records today as the day you applied. For another day, use Edit details.'
      : ['not_selected', 'declined'].includes(status.value) ? 'This also closes its reminders.' : '';
  });

  const note = h('textarea', { id: 'note', maxlength: '1000' });
  let noteId = crypto.randomUUID();
  const fact = (label, value) => value && [h('dt', {}, label), h('dd', {}, value)];
  openSheet(o.role || 'No specific role',
    h('p', { cls: 'soft' }, o.company, o.via ? ` via ${o.via}` : '', o.statusNote ? `. ${o.statusNote}` : ''),
    h('div', { cls: 'card' }, h('label', { for: 'status' }, 'Status'), status, hint, h('div', { cls: 'actions' }, save, h('button', { type: 'button', onclick: () => showForm(o) }, 'Edit details'))),
    file.missing.length > 0 && h('p', { cls: 'card warn' }, `Still needed: ${needed(file.missing)}.`),
    h('dl', { cls: 'card facts' },
      fact('Applied', o.appliedAt && shortDay(o.appliedAt)), fact('Pay', o.pay), fact('Place', [o.location, o.workMode].filter(Boolean).join(', ')),
      fact('Resume sent', o.resume && (both(fileLink(o.resume.fileId, o.resume.version || 'Uploaded file'), link(o.resume.url, o.resume.fileId ? 'Drive link' : o.resume.version || 'Open')) || o.resume.version)),
      fact('Cover letter', both(fileLink(o.coverLetterFileId, 'Uploaded file'), link(o.coverLetterUrl, o.coverLetterFileId ? 'Drive link' : 'Open'))), fact('Posting', link(o.postingUrl, 'Open')),
      fact('Found on', o.foundVia), fact('Address', o.employerAddress), fact('Job number', o.reqId), fact('Reported in MyUI', o.reportedToUnemployment ? 'Yes' : o.appliedAt && 'No')),
    mine.length > 0 && h('section', {}, h('h2', {}, 'Reminders'), mine.map((f) => h('div', { cls: 'card' }, h('p', { cls: 'num' }, shortDay(f.dueAt)), h('p', {}, f.what), followUpActions(f, again)))),
    block('People', rows(file.people.map((p) => h('li', {}, h('span', { cls: 'soft small' }, p.onThisJob ? 'On this job' : 'Same company'), h('div', {}, h('strong', {}, personLink(p)), h('p', { cls: 'soft' }, [p.title, p.phone, ...(p.emails || [])].filter(Boolean).join(' · ')), p.notes && h('p', { cls: 'pre small' }, p.notes)), link(p.linkedinUrl, 'LinkedIn'))))),
    h('section', {}, h('h2', {}, 'History'),
      h('div', { cls: 'card' }, h('label', { for: 'note' }, 'Add a note'), note, h('div', { cls: 'actions' }, h('button', { type: 'button', onclick: (e) => {
        if (!note.value.trim()) { note.focus(); return; }
        change(e.currentTarget, `/jobs/${id}/notes`, { summary: note.value.trim(), noteId }, 'Note saved.', () => { noteId = crypto.randomUUID(); return again(); });
      } }, 'Save note'))),
      rows(file.history.map((e) => h('li', {}, h('span', { cls: 'num' }, shortDay(e.at)), h('p', {}, e.summary), link(e.link, 'Open'))))),
    talkingPoints(file) && h('details', { cls: 'card' }, h('summary', {}, 'Interview talking points'), h('p', { cls: 'pre' }, talkingPoints(file))),
    o.jobDescription && h('details', { cls: 'card' }, h('summary', {}, 'Job description'), h('p', { cls: 'pre' }, o.jobDescription)),
    file.otherJobsThere.length > 0 && block('Other jobs there', rows(file.otherJobsThere.map((j) => h('li', {}, statusTag(j.status), h('div', {}, jobLink(j, j.role)))))));
}

/* ---- Adding and editing ---- */
const FORM = [
  ['company', 'Company'], ['role', 'Job title'], ['status', 'Status', 'status'], ['appliedAt', 'Day you applied', 'date'],
  ['via', 'Agency, if there is one'], ['foundVia', 'Where you found it'], ['postingUrl', 'Link to the posting', 'url'], ['resumeVersion', 'Which resume you sent'],
  ['resumeFile', 'Resume you sent (PDF)', 'file'], ['coverLetterFile', 'Cover letter you sent (PDF)', 'file'],
  ['resumeUrl', 'Or a link to that resume', 'url'], ['coverLetterUrl', 'Or a link to the cover letter', 'url'], ['pay', 'Pay as listed'], ['location', 'Where the work is'],
  ['employerAddress', 'Employer street address, city, state, zip and phone', 'wide'], ['jobDescription', 'Job description, pasted in full', 'long']
];

async function showForm(job, start = {}) {
  let o = {};
  if (job?.opportunityId) {
    try { o = (await api(`/jobs/${encodeURIComponent(job.opportunityId)}`)).job; } catch (err) { say(err.message); return; }
  }
  const before = { ...o, resumeVersion: o.resume?.version, resumeUrl: o.resume?.url, appliedAt: o.appliedAt ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(o.appliedAt)) : '' };
  if (!o.opportunityId) before.status = 'applied';
  const now = { ...before, ...(!o.opportunityId && { appliedAt: data.briefing.today }), ...start };
  const inputs = {};
  const problem = h('p', { cls: 'error', role: 'alert' });
  const fields = FORM.map(([name, label, kind]) => {
    const required = name === 'company' || name === 'role';
    inputs[name] = kind === 'status' ? h('select', { name }, data.statuses.map((s) => h('option', { value: s, selected: s === now.status }, LABELS[s] || s)))
      : kind === 'file' ? h('input', { name, type: 'file', accept: 'application/pdf,.pdf' })
      : kind === 'long' ? h('textarea', { name, value: now[name] || '', maxlength: '20000' })
        : h('input', { name, type: ['date', 'url'].includes(kind) ? kind : 'text', value: now[name] || '', required, max: kind === 'date' && data.briefing.today });
    return h('label', { cls: ['wide', 'long'].includes(kind) && 'wide' }, label, inputs[name]);
  });
  const save = h('button', { cls: 'main' }, o.opportunityId ? 'Save details' : 'Add job');
  let saved = null; // if a file fails after the job was added, trying again must not add the job twice
  const submit = async (e) => {
    e.preventDefault();
    // Only what changed is sent. An emptied box is left as it was, so nothing is erased by accident.
    const files = [['resume', inputs.resumeFile.files[0]], ['cover_letter', inputs.coverLetterFile.files[0]]].filter(([, file]) => file);
    const tooBig = files.find(([, file]) => file.size > 5 * 1024 * 1024);
    if (tooBig) { problem.textContent = `${tooBig[1].name} is larger than 5 MB.`; return; }
    const body = Object.fromEntries(Object.entries(inputs).filter(([, input]) => input.type !== 'file').map(([name, input]) => [name, input.value.trim()])
      .filter(([name, value]) => value && (value !== (before[name] || '') || (!o.opportunityId && name === 'status'))));
    if (!o.opportunityId && body.status !== 'applied') delete body.appliedAt;
    if (!Object.keys(body).length && !files.length) { problem.textContent = 'Nothing has changed.'; return; }
    save.disabled = true;
    try {
      if (!saved || Object.keys(body).length) saved = await api(saved || o.opportunityId ? `/jobs/${saved?.opportunityId || o.opportunityId}` : '/jobs', body);
      const { opportunityId } = saved;
      const unreadable = [];
      for (const [kind, file] of files) if (!(await upload(opportunityId, kind, file)).readable) unreadable.push(file.name);
      await load();
      if (location.hash === `#job/${opportunityId}`) await showJob(opportunityId); else location.hash = `job/${opportunityId}`;
      const left = files.some(([kind]) => kind === 'resume') ? saved.missing.filter((m) => m !== 'resume') : saved.missing;
      say(unreadable.length ? `Saved, but ${unreadable.join(' and ')} is a picture, so Claude can't read it.` : left.length ? `Saved. Still needed: ${needed(left)}.` : 'Saved. Nothing is missing.');
    } catch (err) { problem.textContent = /already saved as/.test(err.message) ? 'This job is already saved. Find it under Jobs, open it and use Edit details.' : err.message; save.disabled = false; }
  };
  openSheet(o.opportunityId ? `Edit ${o.role || o.company}` : 'Add a job',
    h('p', { cls: 'soft' }, 'For interview prep, save the exact resume you sent and the full job description. A new upload never replaces an older one.'),
    h('form', { cls: 'card', onsubmit: submit }, h('div', { cls: 'form' }, fields), problem, h('div', { cls: 'actions' }, save)));
}

/* ---- Frame ---- */
const PAGES = {profile: ['Profile', profile], today: ['Today', today], jobs: ['Jobs', jobs], people: ['People', people], companies: ['Companies', companies], clients: ['Clients', clients], posts: ['Posts', posts], unemployment: ['GDOL', unemployment], activity: ['Activity', activity, 'today'] }; // the third one: opened from that page, not from the bar
let page = 'today';
let onScroll = null; // set by a page that follows the scrolling

async function show() {
  onScroll = null;
  const content = await PAGES[page][1]();
  document.title = `${PAGES[page][0]} · Job search`;
  app.replaceChildren(
    h('header', { cls: 'bar' },
      h('nav', { 'aria-label': 'Pages' }, Object.entries(PAGES).filter(([, [, , from]]) => !from).map(([id, [label]]) => h('a', { href: `#${id}`, 'aria-label': label, title: label, 'aria-current': id === (PAGES[page][2] || page) && 'page' }, iconFor(label), h('span', { cls: 'name' }, label)))),
      h('div', { cls: 'tools' }, [['Add job', () => showForm()], ['Sign out', signOut]].map(([label, onclick]) => h('button', { type: 'button', 'aria-label': label, title: label, onclick }, iconFor(label), h('span', { cls: 'name' }, label))))),
    h('main', {}, content.filter(Boolean)));
  measure();
}

// The top bar wraps on a phone, so what sticks below it needs its real height.
function measure() {
  document.documentElement.style.setProperty('--bar', `${app.querySelector('.bar')?.offsetHeight || 0}px`);
  onScroll?.();
}

async function load() {
  data = await api('/overview');
  await show();
}

async function route() {
  if (!data) return;
  const [name, id] = location.hash.slice(1).split('/');
  if (name === 'job' && id) { await showJob(decodeURIComponent(id)); return; }
  if (name === 'person' && id) { await showPerson(decodeURIComponent(id)); return; }
  if (name === 'company' && id) { await showCompany(decodeURIComponent(id)); return; }
  if (name === 'client' && id) { await showClient(decodeURIComponent(id)); return; }
  if (sheet.open) sheet.close();
  page = PAGES[name] ? name : 'today';
  try { await show(); window.scrollTo(0, 0); } catch (err) { say(err.message); }
}

async function signOut() {
  try { await api('/sign-out', {}); } catch { /* signed out here either way */ }
  data = null;
  showSignIn();
}

function showSignIn() {
  data = null;
  const password = h('input', { type: 'password', id: 'password', autocomplete: 'current-password', required: true });
  const problem = h('p', { cls: 'error', role: 'alert' });
  const button = h('button', { cls: 'main' }, 'Sign in');
  document.title = 'Job search';
  app.replaceChildren(h('main', { cls: 'signin' }, h('form', { onsubmit: async (e) => {
    e.preventDefault();
    button.disabled = true;
    try { await api('/sign-in', { password: password.value }); await start(); } catch (err) { problem.textContent = err.message; button.disabled = false; password.select(); }
  } }, h('h1', {}, 'Job search'), h('label', {}, 'Dashboard password', password), problem, button)));
  password.focus();
}

async function start() {
  try { await load(); await route(); } catch (err) {
    if (err.status !== 401) app.replaceChildren(h('main', {}, h('p', { cls: 'error' }, err.message), h('div', {}, h('button', { type: 'button', onclick: start }, 'Try again'))));
  }
}

// Closing a job, person or company goes back to the page it was opened from, without adding to the history.
sheet.addEventListener('close', () => {
  document.body.append(toast);
  if (/^#(job|person|company|client)\//.test(location.hash)) history.replaceState(null, '', `#${page}`);
});
window.addEventListener('hashchange', route);
window.addEventListener('scroll', () => onScroll?.(), { passive: true });
window.addEventListener('resize', measure);
// Coming back to the tab later: get the latest, unless something is being typed.
let seen = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { seen = Date.now(); return; }
  if (data && !sheet.open && Date.now() - seen > 5 * 60 * 1000) load().catch((err) => say(err.message));
});
start();
