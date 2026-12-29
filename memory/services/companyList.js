// The target companies, each with the jobs and people saved there. For a list on a screen.
const { Company, Contact, Opportunity } = require('../models');
const log = require('../log');
const { sameEmployer } = require('./companies');

// Works on plain records, so it can be tested without a database.
function buildCompanyList({ companies, contacts, jobs }) {
  // "PAR Technology (Brink POS)" on the list is "PAR Technology" on a job, or the other way round.
  const same = (a, b) => Boolean(a && b) && Boolean(sameEmployer(a)?.test(b) || sameEmployer(b)?.test(a));
  return companies.map(({ _id, board, ...company }) => ({
    companyId: _id, ...company, ...(board?.token && { feed: `${board.type}:${board.token}` }),
    jobs: jobs.filter((o) => same(company.name, o.company) || same(company.name, o.via)).map((o) => ({ opportunityId: o._id, role: o.role, status: o.status, company: o.company })),
    people: contacts.filter((c) => !c.flagged && same(company.name, c.company)).map((c) => ({ contactId: c._id, name: c.name, title: c.title, linkedinUrl: c.linkedinUrl, connection: c.connection }))
  })).sort((a, b) => String(a.tier || '9').localeCompare(String(b.tier || '9')) || a.name.localeCompare(b.name));
}

async function listCompanies() {
  const [companies, contacts, jobs] = await Promise.all([
    Company.find().select('-createdAt -updatedAt').lean(),
    Contact.find().select('name title company linkedinUrl connection flagged').lean(),
    Opportunity.find().select('company via role status').sort({ updatedAt: -1 }).lean()
  ]);
  log.ok('company list ready', { companies: companies.length });
  return { companies: buildCompanyList({ companies, contacts, jobs }) };
}

module.exports = { listCompanies, buildCompanyList };
