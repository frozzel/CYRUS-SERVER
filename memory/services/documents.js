// What interview prep needs from every application: the exact resume that was
// sent, and the job description (postings disappear once a job closes).
const { Opportunity } = require('../models');
const log = require('../log');

const CLOSED = ['not_selected', 'declined', 'flagged'];

function missingFrom(opportunity) {
  const sent = opportunity.appliedAt || opportunity.resume?.version || ['resume_sent', 'applied'].includes(opportunity.status);
  if (!sent || CLOSED.includes(opportunity.status)) return [];
  return [!opportunity.resume?.url && 'resume', !opportunity.jobDescription && 'job description'].filter(Boolean);
}

async function missingDocuments() {
  const open = await Opportunity.find({ status: { $nin: CLOSED } })
    .select('company role status appliedAt resume jobDescription postingUrl').sort({ appliedAt: -1 }).lean();
  const list = open.map((o) => ({ opportunityId: o._id, company: o.company, role: o.role, postingUrl: o.postingUrl, missing: missingFrom(o) }))
    .filter((o) => o.missing.length);
  for (const o of list) log.warn('application is missing documents', { opportunity: o.opportunityId, missing: o.missing.join(' and ') });
  return list;
}

module.exports = { missingDocuments, missingFrom };
