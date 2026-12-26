// What every application needs. For interview prep: the exact resume that was sent
// and the job description (postings disappear once a job closes). For the weekly
// unemployment report: the employer's address and how Dennis found the job.
const { Opportunity } = require('../models');
const log = require('../log');
const { address } = require('./uiWeek');

const CLOSED = ['not_selected', 'declined', 'flagged'];

function missingFrom(opportunity) {
  const sent = opportunity.appliedAt || opportunity.resume?.version || ['resume_sent', 'applied'].includes(opportunity.status);
  if (!sent || CLOSED.includes(opportunity.status)) return [];
  const missing = [!(opportunity.resume?.url || opportunity.resume?.fileId) && 'resume', !opportunity.jobDescription && 'job description'];
  const toReport = opportunity.appliedAt && opportunity.ui?.countsAsContact !== false && !opportunity.ui?.loggedInMyUI;
  if (toReport) {
    const { street, zip } = address(opportunity);
    missing.push(!(street && zip) && 'employer address', !opportunity.foundVia && 'how he found the job', !opportunity.postingUrl && 'posting link');
  }
  return missing.filter(Boolean);
}

async function missingDocuments() {
  const open = await Opportunity.find({ status: { $nin: CLOSED } })
    .select('company role status appliedAt resume jobDescription postingUrl location employerAddress foundVia ui').sort({ appliedAt: -1 }).lean();
  const list = open.map((o) => ({ opportunityId: o._id, company: o.company, role: o.role, postingUrl: o.postingUrl, missing: missingFrom(o) }))
    .filter((o) => o.missing.length);
  for (const o of list) log.warn('application is missing documents', { opportunity: o.opportunityId, missing: o.missing.join(' and ') });
  return list;
}

module.exports = { missingDocuments, missingFrom };
