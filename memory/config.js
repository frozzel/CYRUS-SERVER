// Settings for the job memory module (job_memory database).
// Separate from Arwin: its own connection string, login and database.
const DB_NAME = 'job_memory';

class MemoryConfigError extends Error {}

// The username inside a MongoDB connection string, or '' if there isn't one.
function usernameOf(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/([^:@/]+)(?::[^@/]*)?@/.exec(String(uri || ''));
  return match ? decodeURIComponent(match[1]) : '';
}

function getConfig(env = process.env) {
  const uri = String(env.JOB_MEMORY_URI || '').trim();
  if (!uri) {
    throw new MemoryConfigError('JOB_MEMORY_URI is not set. Add it to .env (see memory/README.md).');
  }
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new MemoryConfigError('JOB_MEMORY_URI must start with mongodb:// or mongodb+srv://');
  }
  if (/<[^>]*>/.test(uri)) {
    throw new MemoryConfigError('JOB_MEMORY_URI still has a <placeholder> in it. Put the real password there.');
  }
  // Arwin's login can open every database, so it must not be used here.
  const user = usernameOf(uri);
  if (user && user === usernameOf(env.MONGODB_URI)) {
    throw new MemoryConfigError(`JOB_MEMORY_URI uses Arwin's database login. Use the job_memory_app login instead.`);
  }
  return { uri, dbName: DB_NAME, user };
}

module.exports = { getConfig, usernameOf, MemoryConfigError, DB_NAME };
