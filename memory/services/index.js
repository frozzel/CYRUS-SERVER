// The shared logic. MCP tools and the dashboard both call these.
const { findContact } = require('./contacts');
const { logEvent, saveMessageText } = require('./events');
const { getPerson } = require('./personFile');
const { searchPeople } = require('./peopleSearch');
const { missingDocuments } = require('./documents');
const { saveFollowUp } = require('./followUps');
const { startInboxRun, finishInboxRun } = require('./inboxRuns');
const { getUiWeek, saveUiFiling, saveUiPayment } = require('./uiWeek');
const { saveOpportunity } = require('./opportunities');
const { getOpportunity } = require('./jobFile');
const { listOpportunities } = require('./jobList');
const { listCompanies } = require('./companyList');
const { listResumes, saveResume } = require('./resumes');
const { listPosts, savePost } = require('./posts');
const { listActivity } = require('./activity');
const { getBriefing } = require('./briefing');
const { getProfile, updateProfile } = require('./profile');
const { scanJobBoards, readPosting, checkJobs, saveFoundJobs, saveCompany } = require('./scout');
const { saveContact, getNetwork } = require('./network');
const { saveProspect, getProspects } = require('./prospects');
const { mergeContacts } = require('./mergeContacts');
const { saveFile, getFile, readSentFile } = require('./files');
const { MemoryError } = require('./errors');

module.exports = { findContact, getPerson, searchPeople, logEvent, saveMessageText, saveFollowUp, startInboxRun, finishInboxRun, missingDocuments, getUiWeek, saveUiFiling, saveUiPayment, saveOpportunity, getOpportunity, listOpportunities, listCompanies, listResumes, saveResume, listPosts, savePost, listActivity, getBriefing, getProfile, updateProfile, scanJobBoards, readPosting, checkJobs, saveFoundJobs, saveCompany, saveContact, getNetwork, saveProspect, getProspects, mergeContacts, saveFile, getFile, readSentFile, MemoryError };
