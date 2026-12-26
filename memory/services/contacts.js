const { Contact, Opportunity, Event, FollowUp } = require('../models');
const log = require('../log');
const { slugify } = require('./ids');
const { sameEmployer, companiesNamed } = require('./companies');
const { samePerson, isShortened, linkedinName } = require('./names');
const { MemoryError, isDuplicate } = require('./errors');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactly = (text) => new RegExp(`^${escapeRegex(String(text).trim())}$`, 'i');

// People whose name could be a shortened form of this one, or the other way round.
async function similarNames(name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  if (!first) return [];
  return (await Contact.find({ name: new RegExp(`^${escapeRegex(first)}\\s`, 'i') })).filter((c) => samePerson(c.name, name));
}

async function withHistory(contact) {
  const [opportunities, events, followUps] = await Promise.all([
    Opportunity.find({ contactIds: contact._id }).select('company role status').sort({ updatedAt: -1 }).limit(5).lean(),
    Event.find({ contactId: contact._id }).select('at kind direction summary opportunityId').sort({ at: -1 }).limit(5).lean(),
    FollowUp.find({ contactId: contact._id, status: 'open' }).select('what dueAt attempt').lean()
  ]);
  return { ...contact, opportunities, recentEvents: events, openFollowUps: followUps };
}

// Who is this? Email is the surest match, then the name (also shortened, like "Jane D."), then the company or the start of its name.
async function findContact({ email, name, company } = {}) {
  if (!email && !name && !company) throw new MemoryError('Give an email, a name or a company to look up.');
  const tries = [
    ['email', email && { emails: String(email).trim().toLowerCase() }],
    ['name', name && { name: exactly(name) }],
    ['shortened name', name && (async () => ({ _id: { $in: (await similarNames(name)).map((c) => c._id) } }))],
    ['company', company && { company: exactly(company) }],
    ['start of the company name', company && sameEmployer(company) && { company: sameEmployer(company) }]
  ];
  for (const [matchedBy, query] of tries) {
    if (!query) continue;
    const found = await Contact.find(typeof query === 'function' ? await query() : query).limit(10).lean();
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
  const profile = linkedinName(linkedinUrl);
  if (!contact && profile) contact = (await Contact.find({ linkedinUrl: /linkedin\.com\/in\//i })).find((c) => linkedinName(c.linkedinUrl) === profile);
  if (!contact) {
    // Same name and no conflicting company or email: the same person.
    const sameName = await Contact.find({ name: exactly(name) });
    contact = sameName.find((c) =>
      (!company || !c.company || exactly(company).test(c.company)) &&
      (!address || !c.emails.length || (company && c.company)));
  }
  if (!contact && company) {
    // "Jane D." and "Jane Doe" at the same employer, when only one person fits.
    const alike = (await similarNames(name)).filter((c) => c.company && (sameEmployer(company)?.test(c.company) || sameEmployer(c.company)?.test(company)) && (!address || !c.emails.length));
    if (alike.length === 1) [contact] = alike;
  }
  if (contact) {
    if (isShortened(contact.name) && !isShortened(name) && samePerson(contact.name, name)) contact.name = name;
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
