/////////////////////////// import modules ///////////////////////////
const express = require('express');
require('dotenv').config()// import dotenv
require('./config/connections')//   import database connection
const tracing = require('./services/tracing');
tracing.start(); // Langfuse, for the main-site chat. Off without its keys
process.once('SIGTERM', () => tracing.stop().finally(() => process.exit(0))); // a redeploy sends the last turns first
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const cron = require("node-cron");


/////////////////////////// use middleware ///////////////////////////
const app = express();
// app.use(express.static('public'));
app.use(express.json())// parse json request body
// app.use(cors())// enable cors
app.use(
  cors({
    origin: [
      process.env.CORS_ALLOWED_ORIGINS,  // your front‑end host
      "http://localhost:3000",   // any alternates
      process.env.CORS_ALLOWED_ORIGINS2,
      process.env.CORS_ALLOWED_ORIGINS3,
      process.env.CORS_ALLOWED_ORIGINS_VR || "https://sea-turtle-app-z2bd9.ondigitalocean.app" // Meta-Verse VR demo
    ],
    methods: ["GET", "POST", "OPTIONS"],
  })
);
fs.mkdirSync(path.join(__dirname, "public"), { recursive: true }); // not in git; create on fresh deploy
app.use(express.static(path.join(__dirname, "public"))); // <-- must exist

/////////////////////////// import routes ///////////////////////////
const avatarRouter = require('./routes/avatar.js');
const hubspotRouter = require('./routes/hubspot.js');
const mcpRouter = require('./routes/mcp.js');
const demoRouter = require('./routes/demo.js'); // restaurant ordering demo

/////////////////////////// use routes ///////////////////////////
app.use('/api/avatar', avatarRouter);
app.use('/api/hubspot', hubspotRouter);
app.use('/api/demo', demoRouter); // separate from /api/avatar (own collection, no leads)
const vrChatRouter = require('./routes/vrChat.js'); // Meta-Verse VR demo chat (moved from uni-server)
app.use('/api/chatgpt', vrChatRouter);
// Square POS integration test routes: only mounted when SQUARE_ROUTES_ENABLED=true
if (process.env.SQUARE_ROUTES_ENABLED === 'true') {
  app.use('/api/square', require('./routes/square.js'));
}
// Phone line for the restaurant demo (phone/): separate from /api/demo. Off unless PHONE_ENABLED=true
if (process.env.PHONE_ENABLED === 'true') {
  app.use('/api/phone', require('./phone/route.js').createRouter());
  // The calls page, at /phone. Same password as the job dashboard, separate sign-in
  if (process.env.JOB_DASHBOARD_PASSWORD) app.use('/phone', require('./phone/board.js').createRouter());
}
// The company's own phone line (companyPhone/). Off unless COMPANY_PHONE_ENABLED=true
if (process.env.COMPANY_PHONE_ENABLED === 'true') app.use('/api/company-phone', require('./companyPhone/route.js').createRouter());
// HubSpot MCP endpoint: off unless HUBSPOT_MCP_ENABLED=true, and it needs x-admin-key (routes/mcp.js)
app.use('/mcp', mcpRouter);
// Job search memory (memory/README.md): its own key and database. Off unless JOB_MEMORY_KEY is set
if (process.env.JOB_MEMORY_KEY) {
  app.use('/memory/mcp', require('./memory/mcp/route.js').createRouter());
  // The dashboard has its own password. Off unless JOB_DASHBOARD_PASSWORD is set
  if (process.env.JOB_DASHBOARD_PASSWORD) app.use('/memory/dashboard', require('./memory/api/route.js').createRouter());
}


/////////////////////////// start server ///////////////////////////
const server = require('http').Server(app); // import http
// Live phone calls: Twilio connects here over a WebSocket (phone/relay.js)
if (process.env.PHONE_ENABLED === 'true') require('./phone/relay.js').attach(server);
// Has to come after the restaurant line, and passes its calls on to it
if (process.env.COMPANY_PHONE_ENABLED === 'true') require('./companyPhone/relay.js').attach(server);
const PORT = process.env.PORT || 8080;

/////////////////////// test server running ///////////////////////
app.get('/', (req, res) => {
    const date = new Date();
    res.send(`<body style="background: #333; display: flex">
        <div style="width: 30%; height: auto"></div>
        <div style="display: flex-column; position: relative; top: 25%; width: 100%; height: 15%; box-shadow: 0 0 3px 2px #cec7c759; padding: 1em; border-radius: 8px;">
        <h1 style="text-align: center; color: white;">🚀  Server Running  🚀</h1> \n 
        <h3 style="text-align: center; color: white">${date.toString().slice(0, 24)}</h3>
        </div><div style="width: 30%; height: auto"></div>
        </body>`
     );
});

server.listen(PORT,  () => {// start express server on port 8080
    console.log(`................................................`)
    console.log(`🚀  Server running on http://localhost:${PORT}, 🚀`)
    console.log(`...............................................`)
    console.log(`...............Starting Database...............`)

    // Website leads: tries again what failed, and updates HubSpot when a chat is over
    cron.schedule('*/2 * * * *', () => require('./services/leads').sweep().catch((err) => console.error('Lead check failed:', err.message)));

    // Schedule nightly cleanup of generated speech audio files at 2am Eastern
    cron.schedule(
      '0 2 * * *',
      async () => {
        try {
          const publicDir = path.join(__dirname, 'public');
          const files = await fs.promises.readdir(publicDir);

          // Filter to speech-*.mp3 files
          const speechFiles = files.filter(f => /^speech-.*\.mp3$/i.test(f));
          if (speechFiles.length <= 1) return; // nothing to clean up

          // Sort by creation time (oldest first)
          const withStats = await Promise.all(
            speechFiles.map(async name => {
              const fullPath = path.join(publicDir, name);
              const stat = await fs.promises.stat(fullPath);
              return { name, fullPath, birthtimeMs: stat.birthtimeMs };
            })
          );

          withStats.sort((a, b) => a.birthtimeMs - b.birthtimeMs);

          // Keep the first (oldest) file, delete the rest
          const toDelete = withStats.slice(1);
          for (const f of toDelete) {
            try {
              await fs.promises.unlink(f.fullPath);
              console.log('Nightly cleanup: deleted', f.name);
            } catch (err) {
              console.error('Nightly cleanup: failed to delete', f.name, err.message);
            }
          }
        } catch (err) {
          console.error('Nightly cleanup job failed:', err.message);
        }
      },
      { timezone: 'America/New_York' }
    );
})
