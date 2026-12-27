// Checks a tool call against what was really said in the conversation, so the model can't
// add an item, pick an option or save contact details the guest never gave.
// heard: { guest: everything the guest said, latest: their last message, offered: Arwin's last two replies }

function heardFrom(messages) {
  const text = role => messages.filter(m => m.role === role && typeof m.content === 'string').map(m => m.content);
  const guest = text('user');
  if (!guest.length) return undefined;
  return { guest: guest.join('\n'), latest: guest.at(-1), offered: text('assistant').slice(-2).join('\n') };
}

// Other words guests use for things on the menu.
const ALSO_CALLED = {
  soda: ['coke', 'pepsi', 'cola', 'sprite', '7up', '7-up', 'seven up', 'tea', 'drink', 'pop'],
  'side-fries': ['fry'], 'key-lime-pie': ['dessert'], 'chips-queso': ['nacho'],
  fries: ['fry'], cola: ['coke', 'pepsi'], 'lemon-lime': ['sprite', '7up', '7-up', 'seven up'],
  'no-pico': ['onion'], 'add-guac': ['guac'], 'no-crema': ['cream']
};
const PLAIN = new Set(['the', 'and', 'add', 'side', 'harbor', 'blackened', 'crispy', 'fountain', 'grilled', 'dry']);
const DONE = /^(no|nope|nah)\b[\s,.!]*(thanks|thank you|nothing|that['’]?s (it|all|everything|good)|i['’]?m (good|fine|ok|okay|all set)|$)|^(that['’]?s|that is|that['’]?ll be) (it|all|everything)\b/i;

// The guest said it, or Arwin just offered it and they didn't turn it down.
function cameUp(name, id, { guest, latest, offered }) {
  const words = [...name.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !PLAIN.has(w)).map(w => w.replace(/s$/, '')), ...(ALSO_CALLED[id] || [])];
  const pattern = new RegExp(`\\b(${words.join('|')})`, 'i');
  if (pattern.test(latest)) return true;
  return !DONE.test(latest.trim()) && (pattern.test(guest) || pattern.test(offered));
}

// Returns what is wrong with a new or changed order line, or null. before: the line as it was, if any.
function lineProblem(line, before, menu, heard) {
  if (!heard) return null;
  if ((!before || DONE.test(heard.latest.trim())) && !cameUp(line.name, line.itemId, heard)) {
    return `Not ${before ? 'changed' : 'added'}: the guest did not ask for the ${line.name}. Leave the order as it is.`;
  }
  const had = new Set((before?.modifiers || []).map(m => m.optionId));
  const guess = line.modifiers.find(m => !had.has(m.optionId) && !cameUp(m.name, m.optionId, heard));
  if (!guess) return null;
  const group = menu.find(m => m.itemId === line.itemId).modifierGroups.find(g => g.groupId === guess.groupId);
  return group.required
    ? `Not saved: the guest has not chosen a ${group.name.toLowerCase()} for the ${line.name}. Ask which they want: ${group.options.map(o => o.name).join(', ')}.`
    : `Not saved: the guest did not ask for "${guess.name}". Leave it off.`;
}

const letters = t => String(t).toLowerCase().normalize('NFD').replace(/[^a-z]/g, ''); // also matches "C-H-R-I-S"
const DIGIT = { zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

// Which of these contact details did the guest never give?
function madeUpContact({ name, phone, email }, heard) {
  if (!heard) return [];
  const wrong = [];
  const first = letters(String(name || '').trim().split(/\s+/)[0]);
  if (first && !letters(heard.guest).includes(first)) wrong.push('name');
  const digits = heard.guest.toLowerCase().split(/[^a-z0-9]+/).map(w => (w in DIGIT ? DIGIT[w] : w.replace(/\D/g, ''))).join('');
  if (phone && !digits.includes(phone)) wrong.push('phone number');
  if (email && !heard.guest.toLowerCase().includes(email)) wrong.push('email');
  return wrong;
}

// A phone number and email the guest just wrote, so they never have to be asked for twice.
function contactIn(text) {
  const found = {};
  const phone = text.match(/(?:^|[^\d])(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/);
  if (phone) found.phone = phone.slice(1).join('');
  const email = text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i);
  if (email) found.email = email[0].toLowerCase();
  return found;
}

module.exports = { heardFrom, lineProblem, madeUpContact, contactIn };
