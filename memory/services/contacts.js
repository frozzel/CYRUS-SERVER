const { Contact, Opportunity, Event, FollowUp } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { companiesNamed } = require('./companies');
const { MemoryError, isDuplicate } = require('./errors');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactly = (text) => new RegExp(`^${escapeRegex(String(text).trim())}$`, 'i');

async function withHistory(contact) {
  const [opportunities, events, followUps] = await Promise.all([
    Opportunity.find({ contactIds: contact._id }).select('company role status').sort({ updatedAt: -1 }).limit(5).lean(),
    Event.find({ contactId: contact._id }).select('at kind direction summary opportunityId').sort({ at: -1 }).limit(5).lean(),
    FollowUp.find({ contactId: contact._id, status: 'open' }).select('what dueAt attempt').lean()
  ]);
  return { ...contact, opportunities, recentEvents: events, openFollowUps: followUps };
}

// Who is this? Email is the surest match, then the full name, then the company.
async function findContact({ email, name, company } = {}) {
  if (!email && !name && !company) throw new MemoryError('Give an email, a name or a company to look up.');
  const tries = [
    ['email', email && { emails: String(email).trim().toLowerCase() }],
    ['name', name && { name: exactly(name) }],
    ['company', company && { company: exactly(company) }]
  ];
  for (const [matchedBy, query] of tries) {
    if (!query) continue;
    const found = await Contact.find(query).limit(5).lean();
    if (found.length) {
      log.ok('contact found', { matchedBy, count: found.length });
      log.detail('contact', { names: found.map((c) => c.name).join(', ') });
      const [contacts, companies] = await Promise.all([Promise.all(found.map(withHistory)), companiesNamed([company, ...found.map((c) => c.company)])]);
      return { matchedBy, contacts, companies };
    }
  }
  log.skip('no matching contact');
  log.detail('looked for', { name, company, email });
  return { matchedBy: null, contacts: [], companies: await companiesNamed([company]) };
}

// Finds the person, or adds them. Fills in blanks, never replaces what's there.
async function ensureContact({ name, email, company, title, linkedinUrl }) {
  if (!name) throw new MemoryError('A contact needs a name.');
  const address = email ? String(email).trim().toLowerCase() : null;
  let contact = address && await Contact.findOne({ emails: address });
  if (!contact) {
    // Same name and no conflicting company or email: the same person.
    const sameName = await Contact.find({ name: exactly(name) });
    contact = sameName.find((c) =>
      (!company || !c.company || exactly(company).test(c.company)) &&
      (!address || !c.emails.length || (company && c.company)));
  }
  if (contact) {
    if (address && !contact.emails.includes(address)) contact.emails.push(address);
    for (const [field, value] of Object.entries({ company, title, linkedinUrl })) {
      if (value && !contact[field]) contact[field] = value;
    }
    if (contact.isModified()) await contact.save();
    return contact;
  }
  const base = slugify(name) || 'contact';
  const ids = [base, company && `${base}-${slugify(company)}`, ...[2, 3, 4, 5].map((n) => `${base}-${n}`)].filter(Boolean);
  for (const _id of ids) {
    try {
      contact = await Contact.create({ _id: _id.slice(0, 100).replace(/-+$/, ''), name, company, title, linkedinUrl, emails: address ? [address] : [] });
      log.ok('contact added');
      log.detail('contact', { id: contact._id, name, company });
      return contact;
    } catch (err) {
      if (!isDuplicate(err)) throw err; // that id belongs to someone else: try the next one
    }
  }
  throw new MemoryError('Could not make a unique id for this contact.');
}

module.exports = { findContact, ensureContact };
