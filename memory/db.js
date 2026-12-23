// Its own connection, separate from Arwin's (config/connections.js).
// Nothing connects until connect() is called, so requiring this file is safe.
const mongoose = require('mongoose');
const { getConfig } = require('./config');
const log = require('./log');

const connection = mongoose.createConnection();
// Without a listener, a dropped connection could stop the whole server, Arwin included.
connection.on('error', (err) => log.fail('database connection problem', { reason: err.message }));

let opening = null;

async function connect(env = process.env) {
  if (connection.readyState === 1) return connection;
  if (!opening) {
    const { uri, dbName, user } = getConfig(env);
    const started = Date.now();
    log.step('connecting', { db: dbName, login: user });
    opening = connection
      .openUri(uri, { dbName, serverSelectionTimeoutMS: 8000, appName: 'job-memory' })
      .then(() => {
        log.ok('connected', { db: dbName, ms: Date.now() - started });
        return connection;
      })
      .catch((err) => {
        opening = null; // allow a retry
        log.fail('connection failed', { reason: err.message });
        throw err;
      });
  }
  return opening;
}

async function disconnect() {
  opening = null;
  if (connection.readyState !== 0) {
    await connection.close();
    log.step('disconnected');
  }
}

module.exports = { connection, connect, disconnect };
