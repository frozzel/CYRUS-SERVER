// Dennis's career profile: the facts every resume, letter and answer must agree with.
// The database holds the master copy. Older versions are kept, so a wrong edit can be undone.
const { Document } = require('../models');
const log = require('../log');
const { MemoryError } = require('./errors');

const ID = 'career-profile';
const KEEP = 20; // older versions

async function getProfile() {
  const saved = await Document.findById(ID).select('text updatedAt').lean();
  if (!saved?.text) throw new MemoryError('No profile is saved yet. Load it with: npm run memory:profile -- --load');
  log.ok('profile ready', { characters: saved.text.length });
  return { updatedAt: saved.updatedAt, profile: saved.text };
}

// Each edit names the exact words to change, and they must be there once: no guessing.
function applyEdits(text, edits) {
  let result = text;
  for (const { find, replace } of edits) {
    if (!find || typeof replace !== 'string') throw new MemoryError('Each edit needs "find" (the exact words now) and "replace" (the new words, or "" to remove them).');
    const times = result.split(find).length - 1;
    if (times !== 1) throw new MemoryError(`${times ? `Found ${times} times` : 'Not found'}: "${find.slice(0, 80)}". Nothing was changed. Call get_profile and copy the exact words${times ? ', with enough around them to be unique' : ''}.`);
    result = result.split(find).join(replace);
  }
  return result.trim();
}

// edits: small corrections. text: the whole profile, used by the load script.
async function updateProfile({ edits, text }) {
  const before = await Document.findById(ID).lean();
  if (!text && !edits?.length) throw new MemoryError('Say what to change (edits).');
  if (!text && !before?.text) throw new MemoryError('No profile is saved yet.');
  const next = text ? text.trim() : applyEdits(before.text, edits);
  if (!next) throw new MemoryError('That would leave the profile empty.');
  if (next === before?.text) { log.skip('profile already says that'); return { saved: false, updatedAt: before.updatedAt }; }

  const fields = { kind: 'profile', name: 'Career profile', text: next };
  await new Document({ _id: ID, ...fields }).validate();
  if (!before) await Document.create({ _id: ID, ...fields });
  else {
    const history = [...(before.history || []), { text: before.text, savedAt: before.updatedAt }].slice(-KEEP);
    // Only if nobody else changed it in the meantime.
    const { matchedCount } = await Document.updateOne({ _id: ID, text: before.text }, { $set: { ...fields, history } }, { runValidators: true });
    if (!matchedCount) throw new MemoryError('The profile was changed at the same moment. Read it again, then retry.');
  }
  log.ok('profile updated', { characters: next.length, edits: edits?.length });
  return { saved: true, updatedAt: (await Document.findById(ID).select('updatedAt').lean()).updatedAt, characters: next.length };
}

module.exports = { getProfile, updateProfile, applyEdits };
