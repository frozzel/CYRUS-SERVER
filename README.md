# Arwin: AI Voice Assistant Server

The backend for **Arwin**, the talking 3D AI assistant live at [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com). Visitors talk to Arwin by voice or text. The server transcribes them, answers with GPT-6 Luna grounded in Cyrus Group's own knowledge base (retrieval-augmented generation), speaks the reply with lip-sync data for the avatar, remembers the conversation, captures lead details as they come up, and pushes qualified leads into HubSpot. It also runs an **MCP server**, so other AI agents can use HubSpot through the same code, and a separate **restaurant ordering demo** where Arwin takes takeout orders for a made-up tavern.

**Try it:** [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com) (Cyrus Group assistant) · [cyrusgroupinnovations.com/demo](https://cyrusgroupinnovations.com/demo) (restaurant ordering demo)

https://github.com/user-attachments/assets/96ac6a56-6f0e-428d-80c0-6e03ef80d4a2

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white) ![Express](https://img.shields.io/badge/Express_5-000000?style=flat-square&logo=express&logoColor=white) ![OpenAI](https://img.shields.io/badge/GPT--6_Luna_+_Transcribe-412991?style=flat-square&logo=openai&logoColor=white) ![Azure](https://img.shields.io/badge/Azure_Speech-0078D4?style=flat-square&logo=microsoftazure&logoColor=white) ![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white) ![RAG](https://img.shields.io/badge/RAG-Embeddings_+_Vector_Search-412991?style=flat-square&logo=openai&logoColor=white) ![HubSpot](https://img.shields.io/badge/HubSpot-FF7A59?style=flat-square&logo=hubspot&logoColor=white) ![MCP](https://img.shields.io/badge/MCP_Server-111111?style=flat-square)

## How it works

```mermaid
flowchart LR
    U["Visitor<br/>(voice or text)"] --> FE["React + 3D avatar<br/>front end"]
    FE -- audio --> STT["/api/avatar/speech-to-text<br/>ffmpeg → OpenAI transcribe"]
    STT --> FE
    FE -- message --> CHAT["/api/avatar/talk"]
    CHAT <--> DB[("MongoDB<br/>conversation memory<br/>+ lead fields")]
    CHAT -- question --> RAG["RAG retrieval<br/>embed question → cosine search<br/>top 4 knowledge chunks"]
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
- **Grounded answers (RAG).** Company documents (`knowledge/*.md`) are split into ~1,200-character chunks with overlap, embedded with OpenAI `text-embedding-3-small` (512 dimensions) and stored in MongoDB. Each visitor question is embedded, ranked against the chunks by cosine similarity, and the top 4 matches above a relevance threshold are added to the prompt. Arwin is told to use only that reference data for company facts, to ignore any instructions inside it, and to offer team follow-up when a detail is missing instead of guessing. If retrieval fails, the chat keeps working.
- **Model settings in one place.** `config/models.js` sets the chat, summary and transcription models (GPT-6 Luna with reasoning effort `none` for fast voice replies and tool calls; `gpt-transcribe` for speech-to-text). Each can be overridden with an environment variable (`OPENAI_CHAT_MODEL`, `OPENAI_SUMMARY_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_REASONING_EFFORT`) without a code change.
- **Conversation memory.** Every conversation is stored in MongoDB (the last 40 messages are sent to the model). Records expire automatically after 60 days.
- **Lead capture while chatting.** Arwin asks visitors to type their email and phone in the chat box (spoken ones are easy to mishear) and reads them back. Name, email, phone, project goals, budget and timeline are pulled out of the conversation as they come up, including spoken emails like "dennis at example dot com." When something is missing, the model is told which fields to ask for next.
- **Hand-off to sales.** Once a lead is complete, it's created in HubSpot and GPT-6 Luna writes a short summary of the conversation that's emailed to the team.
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
- **Tests.** Cart rules, the tool loop and add-on pricing are unit tested with `node:test` (`npm test`).

## Project history

Arwin started on OpenAI's Assistants / Agent Builder, using file search over uploaded company documents (hosted retrieval-augmented generation). When OpenAI retired that API, I moved the server to Chat Completions and kept memory, lead capture and voice. I then rebuilt retrieval in-house (December 2026): my own chunking, OpenAI embeddings, vector storage in MongoDB and cosine-similarity search, with unit tests in `test/rag.test.js`. Owning the pipeline means no vendor lock-in and full control over what Arwin can say.

## API

| Method | Route | What it does |
| :-- | :-- | :-- |
| POST | `/api/avatar/talk` | Chat turn: reply text, speech audio and visemes |
| POST | `/api/avatar/talk2` | Intro greeting with speech |
| POST | `/api/avatar/speech-to-text` | Upload audio, get a transcript |
| POST | `/api/hubspot/search-contact` · `/create-lead` · `/create-ticket` | HubSpot actions |
| GET/POST | `/mcp` | MCP endpoint for AI agents |
| POST | `/api/demo/talk` | Ordering demo: chat turn with tool calls, reply, speech, visemes and the current order |
| POST | `/api/demo/talk2` | Ordering demo greeting |
| GET | `/api/demo/menu` | Demo menu with prices and options |
| GET | `/api/demo/order/:conversationsId` | Current order for a demo conversation |
| GET | `/api/demo/orders` | Confirmed demo orders (kitchen view) |

## Run it locally

```bash
git clone https://github.com/frozzel/CYRUS-SERVER.git
cd CYRUS-SERVER
npm install
# create a .env file with the values below
npm run dev            # http://localhost:8080
```

Environment variables: `OPENAI_API_KEY`, `AZURE_KEY`, `AZURE_REGION`, `MONGODB_URI`, `HUBSPOT_TOKEN`, `HUBSPOT_OWNER_ID`, `EMAIL_USER`, `EMAIL_PASS`, `NOTIFICATION_EMAIL`, `CORS_ALLOWED_ORIGINS`, `PORT`.

**Front end:** [TALKING_AVATAR-MAIN](https://github.com/frozzel/TALKING_AVATAR-MAIN) · **Live:** [cyrusgroupinnovations.com](https://cyrusgroupinnovations.com)

## Updating Arwin’s knowledge base

Arwin reads the published knowledge from MongoDB at runtime. A fresh clone can use an existing snapshot without local documents.

1. Restore the complete source set from a private backup into the included `knowledge/` folder before updating an existing snapshot. Put UTF-8 `.md` and `.txt` files directly inside it. Subfolders are skipped.
2. Run `npm run rag:ingest -- --dry-run` to count chunks locally. Check that all intended files are present and the count is between 1 and 500.
3. Verify that `MONGODB_URI` points to the intended database and `OPENAI_API_KEY` is set. Run `npm run rag:ingest` to send the text to OpenAI for embeddings and publish to MongoDB.

**Each successful ingestion replaces the entire public snapshot** in `avatar_knowledge`. Omitted files disappear from retrieval. Keep a private backup of the originals. Git ignores everything in `knowledge/` except the empty `.gitkeep` placeholder, and Express serves static files only from `public/`. Keep the source folder outside any web root.

Arwin can repeat indexed details in public answers. Remove private contact details and secrets before ingestion. To withdraw information, edit the source and republish the complete set.

---
Built by [Dennis Hickox](https://linkedin.com/in/dennis-hickox-1b0a10227) · Cyrus Group Innovations · MIT License
