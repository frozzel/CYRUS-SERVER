// The job memory MCP endpoint, mounted at /memory/mcp in server.js.
// Separate from Arwin's /mcp route: its own key, its own database login.
const express = require('express');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const log = require('../log');
const { requireKey } = require('./auth');
const { buildServer } = require('./server');

function createRouter(options) {
  const router = express.Router();
  router.use(requireKey);
  router.post('/', async (req, res) => {
    // A fresh server for each request: nothing is shared between callers.
    const server = buildServer(options);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      log.fail('request failed', { reason: err.message });
      if (!res.headersSent) res.status(500).json({ error: 'Something went wrong.' });
    }
  });
  router.all('/', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST.' }));
  return router;
}

module.exports = { createRouter };
