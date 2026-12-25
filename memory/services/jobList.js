// Every saved job, newest change first, without the long texts. For a list on a screen.
const { Opportunity } = require('../models');
const log = require('../log');

async function listOpportunities() {
  const jobs = await Opportunity.find()
    .select('company via role status statusNote pay location workMode appliedAt firstContactAt postingUrl createdAt updatedAt').sort({ updatedAt: -1 }).lean();
  log.ok('job list ready', { jobs: jobs.length });
  return jobs.map(({ _id, ...job }) => ({ opportunityId: _id, ...job }));
}

module.exports = { listOpportunities };
