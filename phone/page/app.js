// The calls page. It shows what the server sends and adds everything as text, never as HTML:
// callers can say anything.
const app = document.getElementById('app');
const read = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* fine without it */ } };

let calls = null, call = null, problem = '', timer = null, asked = 0;
let chosen = decodeURIComponent(location.hash.slice(1)) || null; // null follows the newest call
let showNumbers = false; // never remembered, so a shared screen always starts private
let showSteps = read('phone-steps', '0') === '1';

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name === 'cls' ? 'class' : name, value === true ? '' : value);
  }
  node.append(...children.flat(3).filter(c => c !== undefined && c !== null && c !== false && c !== '').map(c => (c instanceof Node ? c : String(c))));
  return node;
}

/* ---- Words and numbers ---- */
const eastern = options => { const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...options }); return v => (v ? f.format(new Date(v)) : ''); };
const dayTime = eastern({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const shortTime = eastern({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const pickup = eastern({ weekday: 'short', hour: 'numeric', minute: '2-digit' });
const money = cents => `$${((cents || 0) / 100).toFixed(2)}`;
const seconds = ms => (ms === null || ms === undefined ? '' : `${(ms / 1000).toFixed(1)} s`);
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
// Seven or more digits in a row, however they're split up, is a phone number.
const hide = text => (showNumbers ? String(text) : String(text).replace(/\+?\(?\d(?:[\s().,-]*\d){6,}/g, '(number hidden)'));
function phone(value) {
  const d = String(value || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (d.length !== 10) return value ? hide(value) : '';
  return showNumbers ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : `Ends in ${d.slice(-2)}`;
}
const caller = value => (!phone(value) ? 'Unknown caller' : showNumbers ? phone(value) : `Caller …${String(value).slice(-2)}`);

// How the call turned out: [words, colour]
function outcome(c) {
  const s = c.square;
  if (s?.status === 'sent_to_pos') return ['In Square', 'good'];
  if (s?.status === 'placed') return ['Order placed', 'good'];
  if (s?.status === 'sending') return ['Sending to Square', 'wait'];
  if (s?.status === 'failed') return ['Not in Square', 'bad'];
  if (c.message) return ['Left a message', 'good'];
  if (c.items) return [c.live ? 'Ordering' : 'Never placed', 'wait'];
  return [c.live ? '' : 'No order', ''];
}

/* ---- Talking to the server ---- */
async function api(path, body) {
  const res = await fetch(`api${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1' }, body: JSON.stringify(body) } : {});
  const answer = await res.json().catch(() => ({ error: 'The server did not answer properly.' }));
  if (!res.ok) throw Object.assign(new Error(answer.error), { status: res.status });
  return answer;
}

// Every 2 seconds during a call, every 5 otherwise, and not at all while the tab is hidden.
async function refresh() {
  clearTimeout(timer);
  const mine = ++asked;
  try {
    const list = (await api('/calls')).calls;
    const id = chosen || list[0]?.id;
    const next = id ? await api(`/calls/${encodeURIComponent(id)}`).catch(err => { if (err.status === 404) return null; throw err; }) : null;
    if (mine !== asked) return; // a newer request is on its way
    const changed = problem || JSON.stringify([list, next]) !== JSON.stringify([calls, call]);
    calls = list; call = next; problem = '';
    if (changed) draw();
  } catch (err) {
    if (mine !== asked) return;
    if (err.status === 401) return signIn();
    problem = 'Can’t reach the server. Trying again.';
    if (calls) draw(); else { calls = []; draw(); }
  }
  if (!document.hidden) timer = setTimeout(refresh, calls?.some(c => c.live) ? 2000 : 5000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && calls) refresh(); });
window.addEventListener('hashchange', () => { chosen = decodeURIComponent(location.hash.slice(1)) || null; if (calls) refresh(); });

/* ---- The page ---- */
function signIn(message = '') {
  clearTimeout(timer);
  calls = call = null;
  const error = h('p', { cls: 'bad', role: 'alert' }, message);
  const field = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const button = h('button', { cls: 'main', type: 'submit' }, 'Sign in');
  app.replaceChildren(h('div', { cls: 'signin' }, h('form', {
    onsubmit: async e => {
      e.preventDefault();
      button.disabled = true;
      try { await api('/sign-in', { password: field.value }); await refresh(); } catch (err) { error.textContent = err.message; button.disabled = false; field.select(); }
    }
  }, logo(), h('h2', {}, 'Phone calls'), h('label', {}, 'Password', field), error, button)));
  field.focus();
}

const logo = () => h('img', { cls: 'logo', src: 'logo.png', alt: 'Harbor Street Tavern', width: 480, height: 99 });

function bar() {
  const toggle = (words, on, run) => h('button', { type: 'button', 'aria-pressed': String(on), 'data-key': words, onclick: run }, words);
  return h('header', { cls: 'bar' },
    h('h1', {}, logo(), h('span', {}, 'Phone calls')),
    problem && h('span', { cls: 'bad small', role: 'status' }, problem),
    h('div', { cls: 'tools' },
      toggle('Show what Arwin did', showSteps, () => { showSteps = !showSteps; keep('phone-steps', showSteps ? '1' : '0'); draw(); }),
      toggle('Show phone numbers', showNumbers, () => { showNumbers = !showNumbers; draw(); }),
      h('button', { type: 'button', 'data-key': 'out', onclick: async () => { try { await api('/sign-out', {}); } finally { signIn(); } } }, 'Sign out')));
}

function callList() {
  if (!calls.length) return h('p', { cls: 'empty' }, 'No calls in the last 7 days.');
  return h('nav', { cls: 'calls', 'aria-label': 'Calls' }, calls.map((c, i) => {
    const [words, tone] = outcome(c);
    return h('button', {
      type: 'button', 'data-key': c.id, 'aria-current': c.id === call?.id && 'true',
      // Picking the newest call keeps following whatever is newest.
      onclick: () => { chosen = i ? c.id : null; history.replaceState(null, '', i ? `#${encodeURIComponent(c.id)}` : location.pathname); refresh(); }
    },
    h('strong', {}, c.name || (c.test ? 'Test call' : caller(c.callerId))),
    c.live ? h('span', { cls: 'live small' }, 'On now') : h('span', { cls: 'num small' }, c.items ? money(c.total) : ''),
    h('span', { cls: 'soft small' }, shortTime(c.at)), h('span', { cls: `small ${tone}` }, words));
  }));
}

function step({ name, args, ok, error }) {
  const said = Object.entries(args || {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
  return h('span', { cls: ok ? '' : 'bad' }, `${ok ? '✓' : '✕'} ${name}(${hide(said)})`, !ok && error && `: ${hide(error)}`);
}

const talk = () => h('ol', { cls: 'talk', 'aria-label': 'Transcript' }, call.lines.map(l => h('li', { cls: l.who },
  h('span', { cls: 'soft small' }, l.who === 'arwin' ? 'Arwin' : 'Caller', showSteps && l.ms !== undefined && l.ms !== null && `, ${seconds(l.ms)}`),
  h('p', { cls: 'said' }, hide(l.text)),
  showSteps && l.steps?.length > 0 && h('div', { cls: 'steps' }, l.steps.map(step)))));

const facts = pairs => pairs.some(([, v]) => v) && h('dl', { cls: 'facts' }, pairs.filter(([, v]) => v).map(([k, v, tone]) => [h('dt', {}, k), h('dd', { cls: tone }, v)]));

function ticket() {
  const { order, square: s, customer = {}, message } = call;
  const [words, tone] = outcome(call);
  const totalsAgree = s?.totalsMatch === undefined || s?.totalsMatch === null ? null : s.totalsMatch;
  return h('aside', { cls: `ticket ${tone}`, 'aria-label': 'Order' },
    h('p', { cls: 'top' }, words || 'Listening'),
    h('div', { cls: 'body' },
      order.lines.length ? h('ul', { cls: 'items' }, order.lines.map(l => h('li', {},
        h('span', { cls: 'num' }, l.qty), h('strong', {}, l.name), h('span', { cls: 'num' }, money(l.lineTotal)),
        (l.modifiers.length > 0 || l.notes) && h('span', { cls: 'mods soft small' }, [...l.modifiers, l.notes].filter(Boolean).join(', '))))) : h('p', { cls: 'soft' }, 'Nothing rung in.'),
      order.lines.length > 0 && h('dl', { cls: 'sums num' }, h('dt', {}, 'Subtotal'), h('dd', {}, money(order.subtotal)), h('dt', {}, 'Tax'), h('dd', {}, money(order.tax)), h('dt', { cls: 'total' }, 'Total'), h('dd', { cls: 'total' }, money(order.total))),
      message && facts([['Message', hide(message.reason)]]),
      facts([['Name', customer?.name], ['Phone', phone(customer?.phone)], ['Pickup', (s || call.placed) && pickup(call.pickupTime)]]),
      s && facts([
        ['Square order', s.orderId && `…${s.orderId.slice(-8)}`], ['Paid', s.orderId && (s.paid ? 'Test card' : 'No')],
        ['Square total', totalsAgree !== null && `${money(s.total)}, ${totalsAgree ? 'matches' : 'does not match'}`, totalsAgree === false ? 'bad' : ''],
        ['Problem', s.error && hide(s.error), 'bad']
      ])));
}

function screen() {
  if (!call) return h('main', {}, h('p', { cls: 'soft' }, chosen ? 'That call is gone. Calls are deleted after 7 days.' : 'The next call will show up here as it happens.'));
  const about = [dayTime(call.at), call.minutes && count(call.minutes, 'minute'), call.typicalMs !== null && `replies in ${seconds(call.typicalMs)}, slowest ${seconds(call.slowestMs)}`, call.minutes && `cost $${call.cost.toFixed(2)}`];
  return h('main', {},
    h('div', { cls: 'head' },
      h('h2', {}, call.name || (call.test ? 'Test call' : caller(call.callerId))),
      h('p', { cls: 'soft num' }, call.live && [h('span', { cls: 'live' }, 'On now'), ' '], about.filter(Boolean).join(' · '))),
    h('div', { cls: 'call' }, talk(), ticket()));
}

function draw() {
  const key = document.activeElement?.dataset?.key;
  const list = document.querySelector('.calls')?.scrollTop || 0;
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 80;
  app.replaceChildren(bar(), h('div', { cls: 'board' }, callList(), screen()));
  document.querySelector('.calls')?.scrollTo(0, list);
  if (key) [...document.querySelectorAll('[data-key]')].find(n => n.dataset.key === key)?.focus({ preventScroll: true });
  if (call?.live && atEnd) scrollTo(0, document.documentElement.scrollHeight); // keep up with the conversation
}

refresh();
