// A problem the caller can fix, with a message that is safe to show.
class MemoryError extends Error {}

const isDuplicate = (err) => err?.code === 11000;

module.exports = { MemoryError, isDuplicate };
