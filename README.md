# Arwin: AI Voice Assistant Server

The backend for **Arwin**, the talking 3D AI assistant live at [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com). Visitors talk to Arwin by voice or text. The server transcribes them, answers with GPT-6 Luna grounded in Cyrus Group's own knowledge base (retrieval-augmented generation), speaks the reply with lip-sync data for the avatar, remembers the conversation, captures lead details as they come up, and pushes qualified leads into HubSpot. It also runs an **MCP server**, so other AI agents can use HubSpot through the same code, and a separate **restaurant ordering demo** where Arwin takes takeout orders for a made-up tavern, on the web and over a **real phone line (Twilio)**, and sends confirmed orders into a **Square POS sandbox**.

**Try it:** [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com) (Cyrus Group assistant) · [cyrusgroupinnovations.com/demo](https://cyrusgroupinnovations.com/demo) (restaurant ordering demo)

https://github.com/user-attachments/assets/96ac6a56-6f0e-428d-80c0-6e03ef80d4a2

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white) ![Express](https://img.shields.io/badge/Express_5-000000?style=flat-square&logo=express&logoColor=white) ![OpenAI](https://img.shields.io/badge/GPT--6_Luna_+_Transcribe-412991?style=flat-square&logo=openai&logoColor=white) ![Azure](https://img.shields.io/badge/Azure_Speech-0078D4?style=flat-square&logo=microsoftazure&logoColor=white) ![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white) ![RAG](https://img.shields.io/badge/RAG-Embeddings_+_Vector_Search-412991?style=flat-square&logo=openai&logoColor=white) ![HubSpot](https://img.shields.io/badge/HubSpot-FF7A59?style=flat-square&logo=hubspot&logoColor=white) ![MCP](https://img.shields.io/badge/MCP_Server-111111?style=flat-square) ![Square](https://img.shields.io/badge/Square_POS_(sandbox)-3E4348?style=flat-square&logo=square&logoColor=white) ![Twilio](https://img.shields.io/badge/Twilio_ConversationRelay-F22F46?style=flat-square&logo=twilio&logoColor=white)

## How it works

```mermaid
flowchart LR
    U["Visitor<br/>(voice or text)"] --> FE["React + 3D avatar<br/>front end"]
    FE -- audio --> STT["/api/avatar/speech-to-text<br/>ffmpeg → OpenAI transcribe"]
    STT --> FE
    FE -- message --> CHAT["/api/avatar/talk"]
    CHAT <--> DB[("MongoDB<br/>conversation memory<br/>+ lead fields")]
    CHAT -- question --> RAG["RAG retrieval<br/>embed question → cosine search<br/>top 6 knowledge chunks"]
    KB[("MongoDB<br/>knowledge vectors")] --> RAG
    RAG --> LLM
    DOCS["knowledge/*.md<br/>company · services · pricing"] -- "npm run rag:ingest" --> KB
    CHAT --> LLM["GPT-6 Luna<br/>system prompt + retrieved facts<br/>+ history + missing lead fields"]
    LLM --> TTS["Azure Speech<br/>audio + visemes"]
    TTS --> FE
    CHAT -- "lead complete" --> HS["HubSpot<br/>contact + lead"]
    CHAT -- "lead complete" --> EM["GPT-6 Luna summary<br/>emailed to the team"]
    AG["Any AI agent"] -- MCP --> MCPS["/mcp<br/>search_contact · create_lead · create_ticket"]
    MCPS --> HS
```

## Features

- **Voice in, voice out.** Browser audio is converted with ffmpeg and transcribed with `gpt-transcribe`. Replies are spoken with Azure Neural TTS, which also returns viseme data so the avatar's mouth and face move in sync.
- **Grounded answers (RAG).** Company documents (`knowledge/*.md`) are split by heading, and FAQs by question, so a price stays with its service, embedded with OpenAI `text-embedding-3-small` (512 dimensions) and stored in MongoDB. Each visitor question is embedded twice, alone and with the last two messages so follow-ups are understood, ranked against the chunks by cosine similarity, and the top 6 matches above a relevance threshold are added to the prompt along with the company basics. Arwin is told to use only that reference data for company facts, to ignore any instructions inside it, and to offer team follow-up when a detail is missing instead of guessing. If retrieval fails, the chat keeps working.
- **Model settings in one place.** `config/models.js` sets the chat, summary and transcription models (GPT-6 Luna with reasoning effort `none` for fast voice replies and tool calls; `gpt-transcribe` for speech-to-text). Each can be overridden with an environment variable (`OPENAI_CHAT_MODEL`, `OPENAI_SUMMARY_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_REASONING_EFFORT`) without a code change.
- **Conversation memory.** Every conversation is stored in MongoDB (the last 40 messages are sent to the model). Records expire automatically after 60 days.
- **Lead capture while chatting.** Arwin asks visitors to type their email and phone in the chat box (spoken ones are easy to mishear) and reads them back. Name, email, phone, project goals, budget and timeline are pulled out of the conversation as they come up, including spoken emails like "dennis at example dot com." When something is missing, the model is told which fields to ask for next.
- **Hand-off to sales.** A name with an email or phone number is enough: the lead goes into HubSpot with a summary of the chat written by GPT-6 Luna, and the team gets an email. If HubSpot or the email fails, it tries again, and the note is updated when the chat goes on.
- **Books the consultation.** Arwin offers open times from the HubSpot scheduling page, checks a second Google Calendar for clashes, and books the phone call once the visitor says yes to the time and details. Hours, notice, details and the yes are checked by code, not by the model (`services/booking.js`). Off unless `BOOKING_ENABLED=true`. `npm run booking:check` tests the connection, and `npm run arwin:book` has 16 made-up visitors try to book.
- **MCP server.** `/mcp` exposes HubSpot as Model Context Protocol tools (`search_contact`, `create_lead`, `create_ticket`), so any MCP-capable agent can look up contacts, create leads and open tickets.
- **Housekeeping.** A nightly cron job clears out old generated audio files.

## Restaurant ordering demo (`/api/demo`)

A second agent, kept fully separate from the production assistant (its own route, MongoDB collections and prompt; no HubSpot leads or emails), that turns Arwin into a takeout host for **Harbor Street Tavern**, a made-up restaurant.

- **Tool calling, not free text.** GPT-6 Luna edits the order only through functions (`add_item`, `update_item`, `remove_item`, `get_order`, `set_customer`, `confirm_order`). Every call is checked against the menu in plain JavaScript (`services/cart.js`), so the model can't invent items, skip required choices (a burger temperature, a side) or set prices.
- **Money in integer cents.** Base prices, paid add-ons (for example +$7.00 salmon on a salad), quantity and 7% tax are computed by the cart, never by the model. Paid add-ons can't be slipped in as free kitchen notes; the server refuses and tells the model which option to use.
- **Upsell and read-back.** Arwin offers one fitting upsell with its price, reads the full order and total back, collects a typed name, phone and email, and only sends the order to the kitchen after a clear yes.
- **Allergy guardrails.** Allergy answers come only from the menu's allergen data; anything not listed gets "can't guarantee, please call."
- **Live ticket and kitchen view.** The front end shows an itemized order ticket that updates each turn; `GET /api/demo/orders` lists confirmed orders.
- **Menu.** Loaded from MongoDB (`npm run menu:seed`), falling back to `data/harbor-menu.json`. Demo conversations expire after 7 days.
- **Sent to a real POS.** Confirmed orders go to a Square sandbox (see below), and the ticket shows "Sent to Square POS" once Square accepts them.
- **Tests.** Cart rules, the tool loop, add-on pricing and every Square module are unit tested with `node:test` (`npm test`).

## Square POS integration (sandbox)

Confirmed demo orders don't stop at a ticket on screen: they land in a **Square POS sandbox** as real Square orders, priced by Square and paid with a Square test card. It's built in small, separately testable layers so the same code also serves the [phone line](#phone-line-apiphone).

```mermaid
flowchart LR
    A["Arwin confirms order<br/>(guest said yes)"] --> M[("MongoDB<br/>demo order")]
    A --> P["services/pos<br/>channel-neutral POS adapter"]
    P --> O["Square Orders API<br/>create order + PICKUP fulfillment"]
    P --> C{"Totals match?<br/>our cart vs Square"}
    O --> PAY["Square Payments API<br/>sandbox test card"]
    Q["Each order change"] --> CALC["Square Orders calculate<br/>live price check (no order created)"]
    CALC --> T["Ticket: ✓ Square agrees · $x"]
    S["npm / admin route"] --> CAT["Square Catalog API<br/>menu sync: items, variations,<br/>modifier lists, categories, tax"]
```

- **Menu sync.** `integrations/square/catalog.js` turns the Harbor Street menu into Square catalog objects (categories, items, variations, modifier lists with min/max rules, and the 7% sales tax) and pushes them with one batch upsert. Square's real IDs and versions are saved in MongoDB (`SquareCatalogMap`), so re-syncing updates the same objects instead of duplicating them.
- **Orders.** `integrations/square/orders.js` maps the cart to a Square order (line items, modifiers, kitchen notes, order-level tax) with a **PICKUP** fulfillment: ASAP (ready in 20 minutes) or a scheduled time, plus the guest's name, phone and email.
- **Square checks our math.** After every change to the order, the server asks Square's `orders/calculate` endpoint to price the cart without creating anything, and the ticket shows **"✓ Square agrees"** when Square's total matches the cart's own integer-cent math. The check runs off the reply path (`POST /api/demo/price`), so it never slows Arwin's voice reply. When the order is confirmed, the created order's total is compared again and stored with it.
- **Payment and pickup status.** In the sandbox, the order is paid with Square's test card token and pickup status can move through RESERVED → PREPARED → COMPLETED.
- **Never breaks the conversation.** If Square is down or rejects a call, the order is still saved and confirmed to the guest, and the error is recorded on the order.
- **Live API console.** The demo page shows a see-through console under the ticket listing each Square call (method, path, status, timing, short summary). It never includes the access token or the guest's phone or email.
- **Safety.** Sandbox only: the pay route accepts only Square's sandbox test tokens (`cnon:`). Every write uses an idempotency key, the API version is pinned (`SQUARE_VERSION`), and the admin/test routes (`/api/square/*`) are mounted only when `SQUARE_ROUTES_ENABLED=true` and require an `x-admin-key` header. A Postman collection (`postman/Square-Sandbox.postman_collection.json`) walks through every stage.

## Phone line (`/api/phone`)

Arwin also answers a real phone number as the host at Harbor Street Tavern. She takes the takeout order out loud, reads it back with the total, and sends it to the same Square sandbox as the web demo. It has been tested with real calls. It's still a demo: the restaurant is made up and nothing is cooked or charged.

The code is in [`phone/`](phone) and has its own prompt, tools and MongoDB collections. It reuses the web demo's menu, cart rules and Square code, so both sell the same items at the same prices.

```mermaid
flowchart LR
    C["Caller"] <--> TW["Twilio ConversationRelay<br/>speech to text, text to speech"]
    TW -- "signed webhook" --> IN["/api/phone/incoming<br/>call limits"]
    TW <-- "signed WebSocket<br/>text only" --> S["Call session<br/>interruptions, silence, time limit"]
    S <--> AG["GPT-6 Luna<br/>streamed, tool calls"]
    AG <--> CART["Shared menu + cart rules<br/>integer cents"]
    AG -- "caller said yes" --> DB[("MongoDB<br/>phone order")]
    DB --> SQ["Square sandbox<br/>pickup order + test payment"]
```

- **Built for listening.** Replies are streamed and spoken sentence by sentence. If a caller talks over Arwin, she stops, and only the words they heard stay in the conversation. If they pause and then keep going, both parts are treated as one request.
- **Code says the important lines.** Questions about a missing side or temperature, the read-back, the total and the pickup time are written by code, not the model.
- **Only what the caller asked for.** Items, options, names and phone numbers are saved only if they came up on the call. Exact duplicates are refused.
- **No order without a yes.** The exact order has to be read back first. It's saved before it goes to Square, and trying again can't create a second one. If Square refuses it, the caller is told it didn't go through.
- **Knows when to get a person.** For catering, reservations, complaints or a caller who asks for someone, Arwin takes a message for a manager. Allergy answers come only from the menu, and she says she's an AI if asked.
- **Spending limits.** Each call, each caller and each month has a limit, and one setting pauses the line. Defaults: 5 minutes a call, 3 calls a day per caller, 150 minutes a month.
- **Private by default.** Twilio's requests must carry a valid signature. Calls and orders are deleted after 7 days, and transcripts are shown only on a password-protected page (`/phone`).

**Try it without a phone** (needs only `OPENAI_API_KEY`; nothing goes to Twilio or Square):

```bash
node phone/try.js        # type a call in the terminal
node phone/scripts.js    # 21 scripted calls against the real model
node phone/fakeCall.js   # calls over a real WebSocket, with a pretend Twilio
```

**Settings.** The line is off unless `PHONE_ENABLED=true`, and it needs `TWILIO_AUTH_TOKEN`. In Twilio, point the number's incoming-call webhook (POST) at `https://<your server>/api/phone/incoming`. Optional: `PHONE_VOICE` (`aoede`, `rachel` or `joanna`), `PHONE_PUBLIC_HOST`, `PHONE_CALL_MINUTES`, `PHONE_CALLS_PER_DAY`, `PHONE_MONTH_MINUTES`, `PHONE_OWN_NUMBERS` (no daily limit) and `PHONE_PAUSED`.

## Company phone line (`/api/company-phone`)

The same Arwin as the website, answering the company's own number. It is separate from the restaurant demo: its code is in [`companyPhone/`](companyPhone), and it uses the website's knowledge, prices, booking and lead hand-off.

- **Your phone can ring first.** With `COMPANY_PHONE_RING_TO` set, calls Monday to Friday, 9 AM to 6 PM Eastern, ring that phone for about 20 seconds. You press 1 to take the call, so voicemail can never answer it. Otherwise, and after hours, Arwin answers.
- **Made for listening.** Email addresses are spelled back letter by letter, and she waits while someone is still spelling. If a caller talks over her, only what they heard is kept.
- **Asks which number to use.** A call can't be booked until the caller has agreed to the number they're calling from or given another.
- **Books calls with the same rules as the website.** A yes counts only if the caller heard the time and details.
- **Calls become leads** with a HubSpot note and an email ("New phone lead") when the call ends. Sales recordings, wrong numbers and hang-ups don't.
- **Limits.** 10 minutes a call, 5 calls a day per caller and 200 minutes a month with Arwin. Twilio's requests must carry a valid signature.

```bash
npm run line:try         # type a call in the terminal; nothing is saved or sent
npm run line:practice    # 13 made-up callers against the real model
```

**Settings.** Off unless `COMPANY_PHONE_ENABLED=true`. It needs `TWILIO_AUTH_TOKEN` from the account that owns the number. In Twilio, point the number's incoming-call webhook (POST) at `https://<your server>/api/company-phone/incoming`. Optional: `COMPANY_PHONE_RING_TO`, `COMPANY_PHONE_RING_SECONDS`, `COMPANY_PHONE_CALL_MINUTES`, `COMPANY_PHONE_CALLS_PER_DAY`, `COMPANY_PHONE_MONTH_MINUTES`, `COMPANY_PHONE_OWN_NUMBERS` (no daily limit; uses `PHONE_OWN_NUMBERS` if empty) and `COMPANY_PHONE_PAUSED`. `GET /api/company-phone/health` with `x-admin-key` shows what is ready.

## Job search memory (`/memory/mcp`)

A private assistant for my own job search, kept fully separate from Arwin (its own route, key, login and MongoDB database). It gives any MCP-capable AI tool one shared record of the search, so a new chat already knows what happened.

- **Tracks** jobs, people, messages and follow-ups, with the exact resume and job description behind each application.
- **Finds** new openings by reading target companies' public job feeds, and never shows the same one twice.
- **Reminds** by putting follow-ups on Google Calendar and closing them when a reply arrives.
- **Checks facts** against one career profile, so resumes and messages don't invent anything.
- **Shows** it all on a private, password-protected dashboard.
- **Asks first.** Its 24 tools can't send a message, submit an application or delete a record.

[System map](memory/SYSTEM_MAP.md) · [Setup and commands](memory/README.md)

## Project history

Arwin started on OpenAI's Assistants / Agent Builder, using file search over uploaded company documents (hosted retrieval-augmented generation). When OpenAI retired that API, I moved the server to Chat Completions and kept memory, lead capture and voice. I then rebuilt retrieval in-house (December 2026): my own chunking, OpenAI embeddings, vector storage in MongoDB and cosine-similarity search, with unit tests in `test/rag.test.js`. Owning the pipeline means no vendor lock-in and full control over what Arwin can say.

## API

| Method | Route | What it does |
| :-- | :-- | :-- |
| POST | `/api/avatar/talk` | Chat turn: reply text, speech audio and visemes |
| POST | `/api/avatar/talk2` | Intro greeting with speech |
| POST | `/api/avatar/speech-to-text` | Upload audio, get a transcript |
| POST | `/api/hubspot/search-contact` · `/create-lead` · `/create-ticket` | HubSpot actions; needs `x-admin-key` |
| GET/POST | `/mcp` | MCP endpoint for AI agents. Off unless `HUBSPOT_MCP_ENABLED=true`; needs `x-admin-key` |
| POST | `/api/chatgpt/generate-response` | Meta-Verse VR demo chat: `{ userMessage }` in, `{ reply }` out (stateless) |
| POST | `/api/demo/talk` | Ordering demo: chat turn with tool calls, reply, speech, visemes and the current order |
| POST | `/api/demo/talk2` | Ordering demo greeting |
| GET | `/api/demo/menu` | Demo menu with prices and options |
| GET | `/api/demo/order/:conversationsId` | Current order for a demo conversation |
| GET | `/api/demo/orders` | Confirmed demo orders (kitchen view), with the Square order ID |
| POST | `/api/demo/price` | Live Square price check for the current cart: `{ posQuote, cartTotal }` |
| POST | `/api/phone/incoming` · `/api/phone/ended` | Twilio's call webhooks (signature required) |
| WebSocket | `/api/phone/relay` | Live call text to and from Twilio ConversationRelay (signature required) |
| GET/POST | `/api/phone/health` · `/simulate` · `/orders` · `/calls/:callSid` | Phone line checks and test calls; needs `x-admin-key` |
| POST · WebSocket | `/api/company-phone/*` | Company phone line: Twilio's webhooks and live calls (signature required). `GET /health` needs `x-admin-key` |
| GET/POST/PUT | `/api/square/*` | Local admin/test routes for the Square sandbox (health, locations, catalog sync, orders, pay, pickup status, call trace). Off unless `SQUARE_ROUTES_ENABLED=true`; needs `x-admin-key` |

## Run it locally

```bash
git clone https://github.com/frozzel/CYRUS-SERVER.git
cd CYRUS-SERVER
npm install
# create a .env file with the values below
npm run dev            # http://localhost:8080
```

Environment variables: `OPENAI_API_KEY`, `AZURE_KEY`, `AZURE_REGION`, `MONGODB_URI`, `HUBSPOT_TOKEN` (a service key; check it with `npm run hubspot:check`), `HUBSPOT_OWNER_ID` (optional), `BOOKING_ENABLED`, `HUBSPOT_MEETING_SLUG` (optional), `EMAIL_USER`, `EMAIL_PASS`, `NOTIFICATION_EMAIL`, `CORS_ALLOWED_ORIGINS`, `PORT`. For the HubSpot routes and the test email: `ADMIN_API_KEY` (16 characters or more; without it they stay locked).

Square (optional): `POS_PROVIDER=square`, `SQUARE_ACCESS_TOKEN`, `SQUARE_ENVIRONMENT=sandbox`, `SQUARE_LOCATION_ID`, `POS_AUTOPAY_SANDBOX`, `DEMO_SHOW_POS_CALLS`, `DEMO_SQUARE_LIVE_PRICING`. Local testing only: `SQUARE_ROUTES_ENABLED`, `ADMIN_API_KEY`.

Phone line (optional): see [Phone line](#phone-line-apiphone).

**Front end:** [Demo_VR_Site](https://github.com/frozzel/Demo_VR_Site) · **Live:** [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com) · [restaurant demo](https://cyrusgroupinnovations.com/demo)

## Changing AI models

Every OpenAI model the server uses is set in one file, [`config/models.js`](config/models.js), and each one can be overridden with an environment variable. Swapping models (for example, when OpenAI retires one) is a settings change, not a code change.

| Variable | Default | What it controls |
| :-- | :-- | :-- |
| `OPENAI_CHAT_MODEL` | `gpt-6-luna` | Arwin's replies, the restaurant ordering agent, the phone line and the VR demo chat |
| `OPENAI_SUMMARY_MODEL` | `gpt-6-luna` | The conversation summary emailed to the team with each lead |
| `OPENAI_TRANSCRIBE_MODEL` | `gpt-transcribe` | Speech-to-text for the microphone button |
| `OPENAI_REASONING_EFFORT` | `none` | Reasoning effort sent with chat requests |
| `CORS_ALLOWED_ORIGINS_VR` | the Meta-Verse VR site's URL | Extra allowed origin for the VR demo |

**To change a model:**

1. Check OpenAI's [deprecations page](https://developers.openai.com/api/docs/deprecations) for the recommended replacement, and confirm the new model supports Chat Completions (and the transcriptions endpoint, for `OPENAI_TRANSCRIBE_MODEL`).
2. Try it locally first. Add the variable to your `.env` (for example `OPENAI_CHAT_MODEL=new-model-id`), then run:
   ```bash
   node scripts/check-models.js
   ```
   It prints the models in use and makes three live calls: a plain chat reply, a real tool-calling order turn (it should add a Harbor Salad with grilled salmon), and a transcription of a saved `public/speech-*.mp3` file if one exists. All three should say OK.
3. In production, add the same variable under your host's environment settings (DigitalOcean: *App → Settings → Environment Variables*) and redeploy. Remove the variable to go back to the default.

**Keep `OPENAI_REASONING_EFFORT` at `none`** unless you also move the ordering agent to the Responses API. GPT-6 Luna allows function calling through Chat Completions only with reasoning effort `none`, and the restaurant demo and phone line depend on function calling. `none` is also the fastest setting for live voice. If you change it, don't add `temperature` or `top_p` to requests; OpenAI rejects those when reasoning is on.

**Migration history:** GPT-4o, GPT-4o mini, GPT-4.1 and GPT-4.1 mini leave OpenAI's API on January 14, 2027, and `whisper-1` / `gpt-4o-mini-transcribe` on February 26, 2027. This server moved to `gpt-6-luna` and `gpt-transcribe` in December 2026.

## Testing Arwin's answers

`npm run arwin:test` asks the main-site assistant 46 questions (`evals/arwin/questions.js`) and scores the answers. Prices and forbidden claims are checked by code, the rest by a model. It is text only: no voice, no emails and no saved conversations.

- `-- --label baseline` names the run. Results are saved in `evals/arwin/results/`.
- `-- --prices old` checks against the earlier price list (`evals/arwin/prices.js`).
- `-- --only Prices` asks one group or one question; `-- --times 3` repeats the set.
- `-- --knowledge draft` uses the draft knowledge, so new content can be tested before visitors see it.
- `-- --regrade baseline` grades saved answers again after a question changes.

**Langfuse (optional).** With `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL` set, each chat turn is recorded: the question, the knowledge found, the reply, the time and the tokens. Emails, phone numbers and the visitor's name are masked first (`services/tracing.js`), and the chat works the same if Langfuse is down. Test runs appear there as experiments. Needs Node 22 or later.

## Updating Arwin’s knowledge base

Arwin reads the published knowledge from MongoDB at runtime. A fresh clone can use an existing snapshot without local documents.

1. Restore the complete source set from a private backup into the included `knowledge/` folder before updating an existing snapshot. Put UTF-8 `.md` and `.txt` files directly inside it. Subfolders are skipped.
2. Run `npm run rag:ingest -- --dry-run` to count chunks locally. Check that all intended files are present and the count is between 1 and 500.
3. Verify that `MONGODB_URI` points to the intended database and `OPENAI_API_KEY` is set. Run `npm run rag:ingest -- --draft` and test it with `npm run arwin:test -- --knowledge draft`.
4. Run `npm run rag:ingest` to publish it to the live site. `npm run rag:ingest -- --undo` puts back what was live before.

**Each successful ingestion replaces the entire public snapshot** in `avatar_knowledge`. Omitted files disappear from retrieval. Keep a private backup of the originals. Git ignores everything in `knowledge/` except the empty `.gitkeep` placeholder, and Express serves static files only from `public/`. Keep the source folder outside any web root.

Arwin can repeat indexed details in public answers. Remove private contact details and secrets before ingestion. To withdraw information, edit the source and republish the complete set.

---
Built by [Dennis Hickox](https://linkedin.com/in/dennis-hickox-1b0a10227) · Cyrus Group Innovations · MIT License
