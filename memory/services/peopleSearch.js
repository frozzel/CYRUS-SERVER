// Finds people by who they are or by what was said, for the search box on the People page.
const { Contact, Event } = require('../models');
const log = require('../log');
const { MemoryError } = require('./errors');

const MOST = 50;
const AROUND = 80; // letters shown on each side of the match
const WHO = ['name', 'company', 'title', 'emails', 'notes'];
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The part of a long text around the first word that was found.
function excerpt(text, patterns) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const at = patterns.map((p) => flat.search(p)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) return undefined;
  const [from, to] = [Math.max(0, at - AROUND), Math.min(flat.length, at + AROUND)];
  return `${from ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

async function searchPeople({ search } = {}) {
  const words = String(search || '').trim().slice(0, 100).split(/\s+/).filter(Boolean);
  if (words.join('').length < 2) throw new MemoryError('Type at least 2 letters.');
  const patterns = words.map((w) => new RegExp(escapeRegex(w), 'i'));
  // Every word has to be there, in any order.
  const every = (fields) => ({ $and: patterns.map((p) => ({ $or: fields.map((field) => ({ [field]: p })) })) });
  const [byWho, events] = await Promise.all([
    Contact.find(every(WHO)).lean(),
    Event.find({ contactId: { $exists: true }, ...every(['summary', 'messageText']) }).select('at contactId summary messageText').sort({ at: -1 }).limit(500).lean()
  ]);
  const said = new Map();
  for (const e of events) if (e.contactId && !said.has(e.contactId)) said.set(e.contactId, e); // the latest one
  const known = new Set(byWho.map((c) => c._id));
  const others = await Contact.find({ _id: { $in: [...said.keys()].filter((id) => !known.has(id)) } }).lean();
  const latest = (a, b) => (b.lastContactAt || 0) - (a.lastContactAt || 0);
  const found = [...byWho.sort(latest), ...others.sort(latest)];
  log.ok('people searched', { found: found.length });
  return {
    people: found.slice(0, MOST).map((c) => {
      const e = said.get(c._id);
      const match = e ? excerpt(e.messageText, patterns) || excerpt(e.summary, patterns) : excerpt(c.notes, patterns);
      return { contactId: c._id, name: c.name, title: c.title, company: c.company, linkedinUrl: c.linkedinUrl, connection: c.connection, lastContactAt: c.lastContactAt, ...(match && { match }), ...(c.track === 'client' && { track: 'client' }), ...(c.flagged && { flagged: true }) };
    }),
    more: found.length > MOST
  };
}

module.exports = { searchPeople, excerpt };
