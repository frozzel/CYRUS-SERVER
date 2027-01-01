# Job memory

A private record of my job search (contacts, opportunities, messages, follow-ups) that AI tools and a future dashboard can share. It is separate from Arwin: its own database (`job_memory`), login and connection.

How the parts fit together: [SYSTEM_MAP.md](SYSTEM_MAP.md).

## Set up

1. In Atlas, create a database user `job_memory_app` with `readWrite` on `job_memory` only.
2. Add these lines to `.env` (never commit it):

   ```
   JOB_MEMORY_URI=<the connection string Atlas gives you for job_memory_app>
   MEMORY_LOG=debug
   ```

   If the password has symbols in it, URL-encode them.

3. Run `npm run memory:check` (connection and data checks), then `npm run memory:check:services` (a made-up conversation, start to finish). Both remove their test records.

## MCP endpoint

`POST /memory/mcp` in `server.js`, for Claude and other assistants. It is off unless `JOB_MEMORY_KEY` is set, and refuses every call without that key (`Authorization: Bearer <key>` or `x-api-key`). Make a key of at least 32 characters with `openssl rand -hex 32`.

Tools: `find_contact`, `save_contact`, `get_network`, `log_event`, `save_follow_up`, `get_profile`, `update_profile`, `get_briefing`, `get_opportunity`, `read_sent_file`, `save_opportunity`, `scan_job_boards`, `read_posting`, `check_jobs`, `save_found_jobs`, `save_company`, `save_resume_version`, `get_posts`, `save_post`, `start_inbox_run`, `finish_inbox_run`, `get_ui_week`, `save_ui_filing`. Test all of them with `npm run memory:check:mcp`, or the live site with `npm run memory:check:mcp -- --url https://<site>/memory/mcp`.

## Dashboard

`/memory/dashboard` on this server: what to do today, every job with its history, people with the messages exchanged (searchable by name or by words), the target companies, possible clients with each sale's stage and results, the career profile and base resumes, LinkedIn posts, all activity, and the unemployment week. It can change a status, add or edit a job, save a note, correct or add a profile fact, add or edit a target company, save an unemployment payment request, save a LinkedIn post or its status, and close or move a reminder. Those changes go through the same services as the tools, so a Claude chat sees them at once.

- Set `JOB_DASHBOARD_PASSWORD` (at least 14 characters). Without it, the page doesn't exist. `JOB_MEMORY_KEY` has to be set too.
- On this computer: `npm run dev`, then open `http://localhost:8080/memory/dashboard`. It shows the real database, so changes are real.
- Signing in lasts 30 days on that device. Changing the password signs every device out. After 8 wrong passwords, sign-in pauses for 15 minutes.
- The resume and cover letter that were sent can be uploaded as PDFs, up to 5 MB each. They are kept in the database, a new one never replaces an older one, and `read_sent_file` gives an assistant the text. A Google Drive link works too.

LinkedIn posts are only recorded here, never published. `npm run memory:posts` lists them; with `-- --load` it adds the ones in `memory/private/posts.json`.

## Claude desktop app

The same tools work through the Claude desktop app on this Mac, with nothing online: quit the app, run `npm run memory:connect`, and open it again. The app starts `memory/mcp/stdio.js` by itself.

## Calendar

Follow-ups appear on a Google Calendar through a service account. Without these two settings, follow-ups still save and the calendar is skipped.

- `JOB_CALENDAR_KEY` is the service account's JSON key file, base64-encoded onto one line
- `JOB_CALENDAR_ID` is the calendar's id, found in its settings under *Integrate calendar*

Share the calendar with the service account's email address (*Make changes to events*). Alerts come from **your** default notification for that calendar, because Google keeps reminders separate for each person.

Test it with `npm run memory:check:calendar`.

## Career profile

The facts every resume, letter and answer must agree with. The database holds the master copy. `get_profile` reads it, and `update_profile` corrects a fact. The last 20 versions are kept.

- `npm run memory:resumes` shows the base resumes; with `-- --load` it saves the ones in `memory/private/resumes.json`
- `npm run memory:profile` shows it
- `npm run memory:profile -- --edit` writes it to `memory/private/profile.md`, to change by hand
- `npm run memory:profile -- --load` saves that file back

## Finding jobs

`scan_job_boards` reads the public job feeds of target companies (Greenhouse, Lever, Ashby, Workable and SmartRecruiters) and returns openings that haven't been seen. `check_jobs` does the same check for jobs found elsewhere. `save_found_jobs` remembers every job that was judged, so none comes back. `save_company` adds a company and looks for its feed. The title and place rules are in `services/scout.js`.

`npm run memory:boards` looks for each company's feed, and `-- --save` saves them. Companies that hire through another system, such as Workday, have no feed here. `scan_job_boards` lists a fifth of them under `checkByHand` each time, the ones waiting longest first, so five runs a week cover every careers page. The list is read from the database, so an added company joins by itself. Staffing agencies count too; `checkPages: false` on a company leaves it out. `save_found_jobs` marks them as checked. Known feeds can go in `memory/private/boards.json`.

## Documents

Every application needs the exact resume that was sent and the job description (for interview prep), plus the employer address, posting link and how the job was found (for the weekly unemployment report). `save_opportunity` says what is missing when an application is saved, and each inbox run repeats it until it is complete. Check any time with `npm run memory:check:documents`.

## Unemployment weeks

`npm run memory:ui-week` lists the contacts to report to Georgia for the last finished week, fitted to the MyUI form. Add a day for another week: `npm run memory:ui-week -- 2026-12-23`. The rules are in `services/uiWeek.js`. Whatever isn't known is listed as missing, never guessed.

## Importing the tracker

`npm run memory:import` shows what would be imported and changes nothing. Add `-- --notes` to read every note, `-- --notes toast` for one company, or `-- --save` to save it. `npm run memory:check:data` compares every field in the database with the file. The data is in `memory/private/tracker.json`, which git ignores. Running it again adds nothing twice, and once the inbox check is live it leaves existing records alone.

## The same person twice

`npm run memory:merge -- keep-this-id remove-this-id` shows what joining two contacts would do. Add `--save` to do it: history, jobs and reminders move to the one that is kept, repeats are dropped, and the other is removed.

## Your own copy

`npm run memory:export` saves everything in the database into a new folder in `memory/private/exports`: one JSON file with all of it, a CSV per collection for a spreadsheet, and the uploaded PDFs. For another place: `npm run memory:export -- ~/Documents/jobs`. The files are plain text, so keep them private.

## Logs

| `MEMORY_LOG` | Shows | Use it |
| --- | --- | --- |
| `debug` | Everything, including names and summaries | On your own computer |
| `info` (default) | What happened, with counts and ids | On the live server |
| `off` | Nothing | |

Passwords, keys and email addresses are masked at every level.

## Layout

- `config.js` settings, and a check that Arwin's login isn't used here
- `db.js` the connection
- `log.js` console logs
- `models/` data shapes and checks
- `services/` the shared logic: contacts, network, companies, jobs, job feeds, events, follow-ups, briefing, inbox runs, unemployment weeks
- `scripts/` live tests
- `mcp/` the tools Claude uses
- `api/` the dashboard's sign-in and routes; `dashboard/` its page, with no build step
