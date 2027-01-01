// Notes on a person or a company: new ones go under the old ones, with the day.
const MAX_NOTES = 2000;

// When it gets full, the oldest lines go.
function addNote(notes, note, day) {
  const lines = [...(notes || '').split('\n').filter(Boolean), `${day}: ${note.trim()}`];
  while (lines.length > 1 && lines.join('\n').length > MAX_NOTES) lines.shift();
  return lines.join('\n');
}

module.exports = { addNote };
