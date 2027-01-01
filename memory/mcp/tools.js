// The tools an AI assistant sees. Each one checks its input and calls the
// shared logic in memory/services; no rules live here.
const { TRACKS, SEGMENTS, STAGES, SOURCES, CHANNELS, STATUSES, WORK_MODES, POST_STATUSES } = require('../models/fields');

const text = (description, extra) => ({ type: 'string', description, ...extra });
const count = (description) => ({ type: 'integer', description });
const object = (properties, required = [], description) => ({ type: 'object', properties, required, additionalProperties: false, ...(description && { description }) });

const skill = text('Which skill or chat is calling, e.g. "job-inbox"');
const opportunityId = text('Opportunity id from find_contact, e.g. "toast-onboarding-iii"');
const contactId = text('Contact id from find_contact, e.g. "jake-kleiner"');
const when = (what) => text(`${what}, ISO 8601 with time zone, e.g. 2026-12-28T09:15:00-05:00`);
const sourceResult = object({
  reached: { type: 'boolean', description: 'False if this source could not be opened' },
  handledThrough: when('Time of the last message handled. Leave out if everything up to the start of the run was read'),
  read: count('Messages read'), saved: count('Messages saved'), ignored: count('Messages ignored'),
  problem: text('Why it was skipped or incomplete')
}, ['reached']);

const TOOLS = [
  {
    name: 'find_contact',
    title: 'Find a contact',
    description: 'Look up a person by email, name or company; part of a company name works, and so does a name that LinkedIn shortened. Returns their opportunities, last events and open follow-ups, plus target company notes with older outreach. Use it before log_event to get the ids.',
    readOnly: true,
    inputSchema: object({ email: text('Email address (the surest match)'), name: text('Full name'), company: text('Company or agency') }),
    run: (services, input) => services.findContact(input)
  },
  {
    name: 'save_contact',
    title: 'Add or update a person',
    description: 'Add a person or change one: title, company, email, phone, LinkedIn link, connection status or a note. Only the fields you give change. Look first with find_contact and give the contactId if they are known. "suggested" means that you proposed this person and Dennis hasn\'t decided, "pending" that a LinkedIn request was sent, "connected" that they accepted; either one is added to the person\'s history, so don\'t log it again. Save what Dennis says or what you saw on the person\'s own profile, never a guess. Someone he contacts to win freelance work gets track "client"; everyone else is a job contact.',
    inputSchema: object({
      contactId, name: text('Full name'), company: text('Current employer'), title: text('Current job title'), email: text('Email address, added to any others'),
      phone: text('Phone number'), linkedinUrl: text('LinkedIn profile link'),
      track: text('"client" for freelance client outreach, "job" (default for a new person) for the job search', { enum: TRACKS }),
      connection: text('LinkedIn status', { enum: ['none', 'suggested', 'pending', 'connected'] }),
      message: text('With "suggested": the drafted note. With "pending": the note that was sent with the request'),
      note: text('One fact worth remembering about them. It is added with today\'s date, and older notes stay'),
      flagged: { type: 'boolean', description: 'True for a likely scam' },
      opportunityId: text('A saved job that this person belongs to'),
      skill
    }),
    run: (services, { skill: loggedBy = 'chat', ...input }) => services.saveContact({ ...input, loggedBy })
  },
  {
    name: 'get_network',
    title: 'See who to reach out to',
    description: 'The state of his network: people he owes an answer, suggested people he hasn\'t decided on, connections he hasn\'t written to, messages waiting for an answer, pending requests, jobs where he knows no one, and target companies with no contact. Use it for "who should I reach out to?". Outreach from before December 23, 2026 is only in notes and in find_contact\'s company notes, so check a person there before saying that he never wrote to them. Shows only job search people unless track is "client", which shows only freelance client outreach.',
    readOnly: true,
    inputSchema: object({ track: text('"job" (default) or "client"', { enum: TRACKS }) }),
    run: (services, { track } = {}) => services.getNetwork({ track })
  },
  {
    name: 'get_prospects',
    title: 'See the client companies',
    description: 'Companies that could become Cyrus Group clients, apart from the job search: where each one stands, its people with any draft waiting for his yes, the last message, and what is missing. Also how many LinkedIn requests may still go out (requests.clientLeftToday; the 7-day limit covers the job search too), and the results so far for each kind of company. Use it before looking for new companies, so none is suggested twice: closed lists the ones that are won, lost or skipped. peopleWithoutCompany are client contacts whose company is not saved yet.',
    readOnly: true,
    inputSchema: object({}),
    run: (services) => services.getProspects()
  },
  {
    name: 'save_prospect',
    title: 'Save a client company',
    description: 'Add a company that could become a client, or change one. Without a prospectId it adds a new one, which needs a name and a segment. Save the person first with save_contact and track "client", then give the contactId here. The stage moves by itself to "contacted" when a request or message goes out, and to "talking" when they reply, so set only the later ones: "call_booked", "quoted" (with the price), "won", "lost" or "skipped" (with the reason). Write only what was seen on their own pages or what Dennis says, never a guess.',
    inputSchema: object({
      prospectId: text('From get_prospects, to change a saved company'), name: text('Company name'),
      segment: text('What kind of company', { enum: SEGMENTS }),
      website: text('Its website'), location: text('City and state'), size: text('Number of people as shown, with the source, e.g. "11-50 (LinkedIn)"'),
      problem: text('The one specific thing that was seen and could be fixed, e.g. "The quote form does not say when someone will answer"'),
      evidenceUrl: text('The page where it was seen'), systems: text('Tools they visibly use, e.g. "HubSpot form"'),
      offer: text('What was offered or quoted'), quote: { type: 'number', description: 'The price in dollars, only as Dennis set it' },
      stage: text('Where it stands', { enum: STAGES }), closedReason: text('Why it was lost or skipped'),
      contactId: text('A client contact at this company'), note: text('One fact worth remembering. It is added with today\'s date'), skill
    }),
    run: (services, { skill: loggedBy = 'chat', ...input }) => services.saveProspect({ ...input, loggedBy })
  },
  {
    name: 'log_event',
    title: 'Save an event',
    description: 'Save one message, call, application, interview, decision, post or note. Safe to repeat: the same message is never saved twice. A sender who is not known yet is added. A real reply (direction "in", triage "act_on") closes the follow-up that was waiting for it, and a sent message (direction "out") closes a reminder to send one.',
    inputSchema: object({
      source: text('Where it came from', { enum: SOURCES.filter((s) => s !== 'import') }),
      sourceId: text('The message id from Gmail or Mail, or for "manual" a short unique id such as "2026-12-28-toast-call". Leave out for LinkedIn'),
      threadId: text('Thread or conversation id'),
      at: when('When it happened'),
      kind: text('What it is', { enum: ['message', 'call', 'application', 'interview', 'decision', 'post', 'note'] }),
      channel: text('How', { enum: CHANNELS }),
      direction: text('"in" if Dennis received it, "out" if he sent it', { enum: ['in', 'out'] }),
      triage: text('"act_on" needs him; "fyi" is information such as an automatic confirmation', { enum: ['act_on', 'fyi'] }),
      contactId,
      contact: object({
        name: text('Full name'), email: text('Email address'), company: text('Company or agency'),
        title: text('Job title'), linkedinUrl: text('LinkedIn profile link')
      }, ['name'], 'The person, if there is no contactId yet'),
      opportunityId,
      summary: text('One to three sentences in your own words, never the full message. No passwords, codes, Social Security, card or bank numbers'),
      messageText: text('The exact words of the message, shown on the dashboard. Always give it for LinkedIn, where it is also used to recognize the message later. For email, give it when a person wrote it or Dennis did, without the signature and quoted replies; leave it out for automatic mail'),
      link: text('Link to the original'),
      draft: object({
        where: text('Where the reply draft is', { enum: ['gmail', 'mail', 'report'] }),
        status: text('Its state', { enum: ['saved', 'sent', 'dropped'] })
      }, [], 'The reply draft, if one was written'),
      redFlags: { type: 'array', items: text('One warning sign'), description: 'Signs of a scam or a poor recruiter' },
      skill
    }, ['source', 'at', 'kind', 'summary']),
    run: async (services, { skill: loggedBy = 'chat', ...input }) => {
      const { saved, draftUpdated, event, closedFollowUps } = await services.logEvent({ ...input, loggedBy });
      return { saved, draftUpdated, eventId: event.id, contactId: event.contactId, opportunityId: event.opportunityId, closedFollowUps };
    }
  },
  {
    name: 'save_message_text',
    title: 'Add the text of a saved message',
    description: 'Add the exact words to a message that was saved earlier with only a summary, so the dashboard can show them. Get the eventId from find_contact (the _id in recentEvents), and copy the words from the original message, never from the summary. It never replaces text that is already there.',
    inputSchema: object({ eventId: text('Id of the saved message'), messageText: text('The exact words, without a signature or quoted replies') }, ['eventId', 'messageText']),
    run: (services, input) => services.saveMessageText(input)
  },
  {
    name: 'save_follow_up',
    title: 'Set or close a follow-up',
    description: 'Set, move, repeat or close a follow-up. The Google Calendar event is handled for you, so never create one yourself. Each person and opportunity has at most one open follow-up. Actions: "set" adds it or moves the open one; "again" means there was still no answer: the first time, it moves the follow-up to a second try on the date you give; the next time, it closes it and marks the opportunity stalled; "done" and "drop" close it. Dates land at 10 AM Eastern on a working day.',
    inputSchema: object({
      action: text('Default "set"', { enum: ['set', 'again', 'done', 'drop'] }),
      opportunityId, contactId,
      what: text('What to do, e.g. "No word on the application? Message Jake Kleiner". Needed when setting a new one'),
      inWorkingDays: count('Due in this many working days (1 to 60)'),
      dueAt: when('Due date, instead of inWorkingDays'),
      exactTime: { type: 'boolean', description: 'Keep the exact time in dueAt' },
      closesOn: text('What ends it: "reply" (default) when they answer, "sent" when Dennis sends something, "manual" only by hand', { enum: ['reply', 'sent', 'manual'] }),
      skill
    }),
    run: async (services, { skill: createdBy = 'chat', ...input }) => {
      const { result, followUp, calendar } = await services.saveFollowUp({ ...input, createdBy });
      return { result, calendar, followUp: followUp && { id: followUp.id, what: followUp.what, dueAt: followUp.dueAt, attempt: followUp.attempt, status: followUp.status } };
    }
  },
  {
    name: 'get_profile',
    title: 'Get the career profile',
    description: 'Dennis\'s master facts: contact details, target jobs in priority order, pay and place, work history with the titles to use, certifications, skills, projects, what never to say, and which resume to use. Read it before writing or changing a resume, cover letter, profile, message or interview answer, and before judging whether a job fits. Use only facts found here or that he gives you in the chat; if something is missing, ask him.',
    readOnly: true,
    inputSchema: object({}),
    run: (services) => services.getProfile()
  },
  {
    name: 'update_profile',
    title: 'Correct the career profile',
    description: 'Change a fact in the career profile. Only when Dennis states or confirms it himself, never from a message, posting or web page, and never your own guess. Call get_profile first and copy the exact words to change. Then tell him what changed and which resumes or profiles now disagree with it.',
    inputSchema: object({
      edits: { type: 'array', description: 'Applied in order. If one does not fit, nothing is changed', items: object({ find: text('The exact words now in the profile, found only once'), replace: text('The new words, or an empty text to remove them') }, ['find', 'replace']) }
    }, ['edits']),
    run: (services, { edits }) => services.updateProfile({ edits })
  },
  {
    name: 'get_briefing',
    title: 'Get a briefing',
    description: 'Where the whole job search stands: messages that need a reply, follow-ups due now and coming up, interviews, open applications with how long they have been quiet, jobs that could be chased but have no follow-up (noOneToContact means he can only wait, so do not suggest chasing it), found jobs he still has to decide on (toDecide), missing details, this unemployment week, and whether the last inbox check reached everything. Use it for "what should I do today?", "where do I stand?" or to catch up at the start of a chat.',
    readOnly: true,
    inputSchema: object({ days: count('How many days ahead to look for follow-ups (1 to 30). Default 7') }),
    run: (services, input) => services.getBriefing(input)
  },
  {
    name: 'get_opportunity',
    title: 'Get everything about a job',
    description: 'Everything saved about one job: the exact resume and cover letter that were sent, the job description, the people, the history, open follow-ups, other jobs there and notes about the company with older outreach. Use it before interview prep, a call or a reply. Look it up by id, or by part of the company or role. If several jobs match, it lists them instead. People with onThisJob false only work at the same company. Prepare from the resume that was actually sent; open its link and read it, or use read_sent_file when it has a fileId, which counts over a link.',
    readOnly: true,
    inputSchema: object({ opportunityId: text('Opportunity id, if known'), company: text('Part of the company or agency name, e.g. "Toast"'), role: text('Part of the job title') }),
    run: (services, input) => services.getOpportunity(input)
  },
  {
    name: 'read_sent_file',
    title: 'Read a file that was sent',
    description: 'The text of a resume or cover letter that Dennis uploaded on the dashboard. get_opportunity gives the id: job.resume.fileId or job.coverLetterFileId. It is exactly what the employer received, so read it before interview prep.',
    readOnly: true,
    inputSchema: object({ fileId: text('The fileId from get_opportunity') }, ['fileId']),
    run: (services, input) => services.readSentFile(input)
  },
  {
    name: 'save_opportunity',
    title: 'Save a job',
    description: 'Add a job, record an application, or change a status. With an opportunityId it changes only the fields you give; without one it adds a new job. Applying also logs the application and sets a follow-up 7 working days later if the job has a contact, and a rejection closes open follow-ups, so do not do those yourself. The answer lists what is still missing, such as the resume link, job description, employer address or how he found the job. Get those the same day, before calling the application finished, and never guess them.',
    inputSchema: object({
      opportunityId: text('Only to change a job that is already saved'),
      company: text('Employer. For an agency job, the client'), via: text('Agency or recruiter, if there is one'),
      role: text('Job title'), reqId: text('Job or requisition number'),
      status: text('Where it stands', { enum: STATUSES }), statusNote: text('A short note about the status'),
      appliedAt: text('Day he applied, YYYY-MM-DD'),
      resumeVersion: text('Which resume was sent, e.g. "Hospitality Tech"'),
      resumeUrl: text('Drive link to the exact file that was sent'), coverLetterUrl: text('Drive link to the cover letter, if one was sent'),
      jobDescription: text('Requirements, duties, pay and nice-to-haves from the posting'), postingUrl: text('Link to the posting'),
      foundVia: text('How he found the job, e.g. "LinkedIn", in his words'),
      employerAddress: text('Street, city, state and zip, then phone if known: "333 Summer Street, Boston, MA 02210 · (617) 297-1005". From an official source. For a remote job, the headquarters'),
      location: text('Where the work is'), workMode: text('Work mode', { enum: WORK_MODES }), pay: text('Pay as listed'),
      contactId,
      contact: object({ name: text('Full name'), email: text('Email address'), company: text('Company'), title: text('Job title'), linkedinUrl: text('LinkedIn profile link') }, ['name'], 'Recruiter or hiring contact, if there is no contactId yet'),
      countsAsContact: { type: 'boolean', description: 'False if it should not be reported to unemployment, e.g. a second application to the same employer in a week' },
      skill
    }),
    run: (services, { skill: loggedBy = 'chat', ...input }) => services.saveOpportunity({ ...input, loggedBy })
  },
  {
    name: 'scan_job_boards',
    title: 'Scan target companies for new jobs',
    description: 'Reads the public job feeds of Dennis\'s target companies and returns the openings he hasn\'t seen, newest first. Clearly wrong titles and places are already left out (leftOut has the counts), and alreadyThere shows his other jobs at that company. Judge each one against get_profile, then read the promising ones with read_posting. Tell him about anything in notReached. checkByHand lists the companies without a feed whose careers pages are due in this run: look at all of them, then name them in save_found_jobs under companiesChecked. The list comes from his target companies, so each one gets a turn every week.',
    readOnly: true,
    inputSchema: object({}),
    run: (services) => services.scanJobBoards()
  },
  {
    name: 'read_posting',
    title: 'Read a job posting',
    description: 'The full, current text of one opening from scan_job_boards. "open: false" means that it is not on a target company\'s feed.',
    readOnly: true,
    inputSchema: object({ url: text('The url from scan_job_boards') }, ['url']),
    run: (services, { url }) => services.readPosting({ url })
  },
  {
    name: 'check_jobs',
    title: 'Check which jobs are new',
    description: 'For jobs found anywhere else, such as Indeed, LinkedIn or a job alert: says which ones he hasn\'t been shown, applied to or skipped yet. Use it before reading or suggesting them.',
    readOnly: true,
    inputSchema: object({ jobs: { type: 'array', description: 'Up to 100 jobs', items: object({ company: text('Employer'), role: text('Job title'), url: text('Link to the posting') }, ['company', 'role']) } }, ['jobs']),
    run: (services, { jobs }) => services.checkJobs({ jobs })
  },
  {
    name: 'save_found_jobs',
    title: 'Save the jobs that were judged',
    description: 'Call once at the end of a job search with every posting that was judged. "shown": the ones you are about to show him, at most 5; each becomes a saved job with the status "found". "passed": read or considered but not a fit, remembered so it never comes back. This is not applying. When he decides, use save_opportunity: status "declined" to skip it, or record the application.',
    inputSchema: object({
      jobs: {
        type: 'array', description: 'Every job that was judged',
        items: object({
          company: text('Employer. For an agency job, the client'), via: text('Agency, if there is one'), role: text('Job title as posted'), url: text('Link to the posting'),
          result: text('What happened to it', { enum: ['shown', 'passed'] }),
          reason: text('shown: why it fits, under 200 characters. passed: why not, e.g. "asks for 7+ years"'),
          pay: text('Pay as listed'), location: text('Where the work is'), workMode: text('Work mode', { enum: WORK_MODES }),
          jobDescription: text('Needed for "shown": requirements, duties, pay and nice-to-haves from the posting'),
          foundVia: text('Where it was found, e.g. "Olo careers page" or "Indeed"'), reqId: text('Job or requisition number')
        }, ['company', 'role', 'result', 'reason'])
      },
      companiesChecked: { type: 'array', items: text('Company name as in checkByHand'), description: 'The companies from checkByHand whose careers page you really looked at. Leave out any that could not be opened, so they come up again next time' },
      skill
    }),
    run: (services, { skill: loggedBy = 'chat', jobs, companiesChecked }) => services.saveFoundJobs({ jobs, companiesChecked, loggedBy })
  },
  {
    name: 'save_company',
    title: 'Add a target company',
    description: 'Add a company to the target list, or change one. Only when Dennis asks for it or agrees to it. Its public job feed is looked for automatically, and from then on scan_job_boards reads it. Without a feed, its careers page joins the weekly checks by itself. Show him the examples if the feed was found by name.',
    inputSchema: object({
      name: text('Company name'),
      feed: text('Only if known: a link to its careers page on Greenhouse, Lever, Ashby, Workable or SmartRecruiters. "none" stops scanning it'),
      tier: text('Such as "1 - Remote", "1 - Atlanta", "1 - Voice AI" or "2 - Remote"'), whatTheyDo: text('One sentence'), whyFit: text('Why it suits him'),
      location: text('Where it is'), targetRoles: text('Job titles to look for there'), whereToLook: text('Link to its careers page'), notes: text('Anything else'),
      checkPages: { type: 'boolean', description: 'False for a company that is only a contact, so its careers page is never checked' }
    }, ['name']),
    run: (services, input) => services.saveCompany(input)
  },
  {
    name: 'save_resume_version',
    title: 'Save a base resume version',
    description: 'Add a base resume to the list on the dashboard, or change its notes. For base versions only: a resume tailored for one job goes on that job with save_opportunity. A saved version keeps its file for good, because past applications link to it, so a new file is a new version. When one replaces another, change the old one\'s status too.',
    inputSchema: object({
      name: text('Name of the version, such as "Tech (Jan 2027 v3)"'), useFor: text('Which jobs it is for'), leadWith: text('What it leads with, or what changed'),
      status: text('Starts with "Ready" if it can be used now, otherwise such as "Replaced by v3 on 12/28"'), url: text('Drive link to the PDF')
    }, ['name']),
    run: (services, input) => services.saveResume(input)
  },
  {
    name: 'get_posts',
    title: 'See the LinkedIn posts',
    description: 'His LinkedIn posts: drafts waiting to be published (with their text), the published ones with their links, and the ones he decided not to use. Read it before suggesting or writing a post, so no topic is repeated, and to get the postId for save_post.',
    readOnly: true,
    inputSchema: object({}),
    run: async (services) => ({ posts: (await services.listPosts()).posts.map(({ text: words, ...post }) => (post.status === 'draft' ? { ...post, text: words } : post)) })
  },
  {
    name: 'save_post',
    title: 'Save a LinkedIn post',
    description: 'Add a LinkedIn post or change one. Without a postId it adds a new one, as a draft unless you say otherwise. Save the draft with its full text once he picks an idea. When he says it is live, save it again with the postId, status "posted" and the link. That also shows on the Activity page, so do not call log_event for it. Use "dropped" when he decides not to use it. This never publishes anything.',
    inputSchema: object({
      postId: text('From get_posts, to change a saved post'), topic: text('What it is about, in one line. Needed for a new post'),
      status: text('Where it stands', { enum: POST_STATUSES }), text: text('The full post, ready to paste (up to 3,000 characters)'),
      url: text('Link to the live post'), postedAt: text('When it went live: YYYY-MM-DD, or ISO 8601 with time zone. Default now'),
      ideasUrl: text('Link to the ideas doc or the source'), notes: text('Why he picked it, or what is left to do. Replaces the older notes'), skill
    }),
    run: (services, { skill: loggedBy = 'chat', ...input }) => services.savePost({ ...input, loggedBy })
  },
  {
    name: 'start_inbox_run',
    title: 'Start an inbox check',
    description: 'Call once at the start of an inbox check. Returns when to start reading each source (since), follow-ups that are due, and applications missing a resume or job description. If alreadyRunning is true, stop: another check is under way.',
    inputSchema: object({}),
    run: (services) => services.startInboxRun()
  },
  {
    name: 'finish_inbox_run',
    title: 'Finish an inbox check',
    description: 'Call once at the end, after everything is saved. Report every source, including any that could not be reached, so the next check picks up where each one left off.',
    inputSchema: object({
      runId: text('The runId from start_inbox_run'),
      results: object({ gmail: sourceResult, icloud: sourceResult, linkedin: sourceResult }, [], 'One entry for each source')
    }, ['runId', 'results']),
    run: (services, input) => services.finishInboxRun(input)
  },
  {
    name: 'get_ui_week',
    title: 'Get an unemployment week',
    description: 'The employer contacts to report to Georgia unemployment (MyUI) for one Sunday-to-Saturday week, fitted to the form, with warnings if it is short of 3 new employers or 3 different days. Without a date, it returns the last week that is over. Compare it with the tracker Sheet before filing. Ask Dennis for anything listed as missing; never guess it. He signs in, certifies and submits himself.',
    readOnly: true,
    inputSchema: object({ date: text('Any day in the week, YYYY-MM-DD') }),
    run: (services, input) => services.getUiWeek(input)
  },
  {
    name: 'save_ui_filing',
    title: 'Save an unemployment filing',
    description: 'After Dennis has submitted the work search in MyUI and given you the confirmation number, save it and mark the contacts as reported. Never call it before he confirms that it was submitted. The weekly payment request is a separate step in MyUI: give it as payment, either together with the work search or later with only weekEnding and payment.',
    inputSchema: object({
      weekEnding: text('The Saturday the week ended, YYYY-MM-DD'),
      confirmation: text('The work search confirmation number from MyUI'),
      submittedOn: text('Day it was submitted, YYYY-MM-DD. Default today'),
      opportunityIds: { type: 'array', items: text('Opportunity id'), description: 'The contacts that were actually reported' },
      payment: object({ submitted: text('When it was requested, MM/DD/YYYY'), confirmation: text('Its confirmation, or "None shown"'), grossEarnings: text('Gross earnings reported, such as "$0.00"') }, [], 'The weekly payment request, in his words. Never guess it')
    }, ['weekEnding']),
    run: (services, input) => services.saveUiFiling(input)
  }
];

module.exports = { TOOLS };
