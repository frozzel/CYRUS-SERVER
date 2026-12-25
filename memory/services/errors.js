// A problem the caller can fix, with a message that is safe to show.
class MemoryError extends Error {}

const isDuplicate = (err) => err?.code === 11000;

// What a caller may read about an error. Anything unexpected is hidden, and only logged here.
function safeMessage(err) {
  const known = err instanceof MemoryError || err.name === 'ValidationError' || err.name === 'StrictModeError';
  return { known, message: known ? err.message : 'Something went wrong on the server, and it may not have been saved. The server log has the details.' };
}

module.exports = { MemoryError, isDuplicate, safeMessage };
