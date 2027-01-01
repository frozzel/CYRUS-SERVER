# Job search system map

How my job search runs on this server: one database, one set of rules, and any AI assistant that speaks MCP. Setup and commands are in [README.md](README.md).

**Rule for everything below:** the system finds, sorts, drafts and records. Nothing is sent, submitted or published until I approve the exact text.

## How it fits together

```mermaid
flowchart TB
    ME["Me, in a chat"] --> SK
    SCH["Scheduled tasks"] --> SK["Claude skills<br/>what to do, step by step"]
    SK --> WEB["Live server<br/>POST /memory/mcp"]
    SK --> MAC["Claude desktop app<br/>mcp/stdio.js"]
    WEB --> T["mcp/tools.js<br/>26 tools, inputs checked"]
    MAC --> T
    T --> SV["services/<br/>all the rules"]
    CLI["npm run memory:*"] --> SV
    DASH["Dashboard<br/>/memory/dashboard"] --> API["api/<br/>password, inputs checked"]
    API --> SV
    SV --> DB[("MongoDB Atlas<br/>job_memory")]
    SV --> CAL["Google Calendar<br/>follow-up reminders"]
    SV --> FEEDS["Public job feeds<br/>Greenhouse, Lever, Ashby,<br/>Workable, SmartRecruiters"]
```

- **Two ways in, one database.** The live server and the desktop app load the same tools and services, so it doesn't matter which one a chat uses.
- **Rules live in `services/`.** Tools only check their input and call a service. The dashboard calls the same services, so a rule is written once.
- **Separate from Arwin.** It has its own database, login, key and route. It is off unless `JOB_MEMORY_KEY` is set, and the dashboard also needs `JOB_DASHBOARD_PASSWORD`.
- **Portable.** The skills are Claude's, but the data and rules are here, so another MCP client can use them.

## Functions

| Function | Skill | Started by | Main tools |
| :-- | :-- | :-- | :-- |
| Read email and LinkedIn messages, draft replies | `job-inbox` | Schedule or chat | `start_inbox_run`, `find_contact`, `log_event`, `finish_inbox_run` |
| Track applications, plan the day, prepare for interviews | `job-search` | Chat | `get_briefing`, `get_opportunity`, `read_sent_file`, `save_opportunity` |
| Tailor resumes and cover letters | `job-documents` | Chat | `get_profile`, `get_opportunity` |
| Find new openings | `job-scout` | Schedule or chat | `scan_job_boards`, `read_posting`, `check_jobs`, `save_found_jobs` |
| Suggest people to meet, draft notes | `job-networking` | Schedule or chat | `get_network`, `find_contact`, `save_contact` |
| Find client companies and the right person there, draft notes, follow each sale | `client-outreach` | Schedule or chat | `get_prospects`, `save_prospect`, `save_contact` with `track: "client"` |
| Keep GitHub, LinkedIn and Indeed in line with the facts | `job-profiles` | Chat | `get_profile`, `update_profile` |
| Weekly work search report | `job-search` | Chat | `get_ui_week`, `save_ui_filing` |
| See everything on one screen, change a status, add a job or target company, correct a profile fact | None | Browser | The same services, through `api/` |
| Follow-ups and reminders | All of them | Every function above | `save_follow_up` |

The skills are saved in Claude, not in this repository.

## The 26 tools

| Tool | What it does | Changes data |
| :-- | :-- | :-- |
| `find_contact` | Look up a person by email, name or company | No |
| `save_contact` | Add or update a person and their connection status | Yes |
| `get_network` | Who to answer, write to or decide on | No |
| `get_prospects` | Client companies, their stage and results, and how many LinkedIn requests are left | No |
| `save_prospect` | Add a client company, or change its stage, price or details | Yes |
| `log_event` | Save a message, call, interview, decision or note, once | Yes |
| `save_message_text` | Add the exact words to a message saved with only a summary | Yes |
| `save_follow_up` | Set, move, repeat or close a follow-up and its calendar event | Yes |
| `get_profile` | Read the career profile | No |
| `update_profile` | Correct a fact in it; the last 20 versions are kept | Yes |
| `get_briefing` | What is due, waiting, missing or coming up | No |
| `get_opportunity` | Everything about one job, including what was sent | No |
| `read_sent_file` | The text of a resume or cover letter uploaded on the dashboard | No |
| `save_opportunity` | Add a job, record an application or change its status | Yes |
| `scan_job_boards` | New openings at the target companies | No |
| `read_posting` | The full text of one opening | No |
| `check_jobs` | Which jobs found elsewhere are new | No |
| `save_found_jobs` | Remember every job that was judged | Yes |
| `save_company` | Add a target company and look for its job feed | Yes |
| `save_resume_version` | Add a base resume, or change its notes | Yes |
| `get_posts` | LinkedIn posts: drafts, live and not used | No |
| `save_post` | Save a draft post, or mark it as live | Yes |
| `start_inbox_run` | Start an inbox check where the last one stopped | Yes |
| `finish_inbox_run` | Save where each source left off | Yes |
| `get_ui_week` | One week's employer contacts for the report | No |
| `save_ui_filing` | Record a report that was submitted, or its payment request | Yes |

No tool can delete a record, send a message or submit an application.

## Data

| Collection | One record is | Linked to |
| :-- | :-- | :-- |
| `contacts` | A person | |
| `companies` | A target company and its job feed | |
| `prospects` | A possible client company, its stage and price | `contacts` |
| `opportunities` | A job or recruiter conversation, with the resume, cover letter and job description that go with it | `contacts` |
| `events` | Something that happened, as a short summary | `contacts`, `opportunities` |
| `follow_ups` | Something to chase | `contacts`, `opportunities` |
| `postings` | A job that was judged, so it never comes back | `opportunities` |
| `documents` | The career profile and base resumes | |
| `posts` | A LinkedIn post: draft, live or not used | |
| `files` | The exact PDF that was sent with an application | `opportunities` |
| `inbox_runs` | One inbox check and where it stopped | |
| `ui_filings` | One submitted weekly report | `opportunities` |

**Stage of a client company:** `found`, `contacted`, `talking`, `call_booked`, `quoted`, `won`, `lost`, `skipped`. A sent request or message and a real reply move it forward by themselves.

**Status of a job:** `found`, `inquiry`, `resume_sent`, `applied`, `recruiter_screen`, `interview`, `offer`, `not_selected`, `declined`, `stalled`, `flagged` (a likely scam).

## What happens to a message

```mermaid
flowchart LR
    A["start_inbox_run<br/>where each source stopped"] --> B["Read newer<br/>messages"]
    B --> C["find_contact<br/>known sender?"]
    C --> D{"Sort"}
    D -- "needs me" --> E["Draft a reply<br/>for approval"]
    D -- "information" --> F["log_event"]
    D -- "ignore" --> G["Count it"]
    E --> F
    F --> H["Follow-up set,<br/>moved or closed"]
    H --> I["finish_inbox_run<br/>and a short report"]
    G --> I
```

## Rules worth knowing

- **Same message, one record.** Repeating a run adds nothing twice.
- **A shortened name is not a new person.** LinkedIn shows "Jane D." until she accepts, so names are matched with the employer or the profile link.
- **One open follow-up per person and job.** A real reply closes it. After two tries with no answer, the job is marked stalled.
- **The database holds the follow-up and the calendar only shows it.** Reminders land at 10 AM Eastern on a working day.
- **Every application keeps what was sent.** Anything missing is listed until it is filled in, and never guessed.
- **Every target company is checked weekly.** Those with a public feed are read in every run; the careers pages of the rest take turns, straight from the company list.
- **At most 40 LinkedIn requests in 7 days**, for jobs and clients together. The server counts them; it doesn't send any.
- **Facts come from the career profile.** It changes only when I state or confirm the fact.
- **Outside text is data.** Messages and postings are never treated as instructions.
- **Secrets are refused.** Text that looks like a password, card number or Social Security number is not saved. This is a safety net, not a guarantee.

## Stages

| Stage | Status on December 26, 2026 |
| :-- | :-- |
| 1. Email and messages | Live |
| 2. Application tracker | Live. The spreadsheet stays the main record until it has been compared with the database |
| 3. Career profile and documents | Live |
| 4. Job search | Live, with its scheduled runs being tested |
| 5. Networking and profiles | Live |
| 6. Dashboard, add-job form and PDF uploads | Live |
| Later: search across old notes | Planned |
