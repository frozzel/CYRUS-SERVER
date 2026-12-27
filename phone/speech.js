// Lines the code says itself, so the order, total and pickup time are always exact.
const { totals } = require('../services/cart');
const profile = require('./config');

const COUNT = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
// How a host says each item: [one, more than one]
const NAMES = {
  'fish-tacos': ['the fish tacos', 'orders of the fish tacos'],
  'harbor-burger': ['the burger', 'burgers'],
  'chicken-sandwich': ['the chicken sandwich', 'chicken sandwiches'],
  'harbor-salad': ['the harbor salad', 'harbor salads'],
  wings: ['the wings', 'orders of wings'],
  'chips-queso': ['the chips and queso', 'orders of chips and queso'],
  'side-fries': ['an order of fries', 'orders of fries'],
  'key-lime-pie': ['a key lime pie', 'key lime pies'],
  soda: ['a soda', 'sodas']
};
const DRINKS = { cola: ['a cola', 'colas'], 'diet-cola': ['a diet cola', 'diet colas'], 'lemon-lime': ['a lemon-lime soda', 'lemon-lime sodas'], 'sweet-tea': ['a sweet tea', 'sweet teas'] };

const list = parts => parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;

function sayLine(line) {
  const drink = line.modifiers.map(m => DRINKS[m.optionId]).find(Boolean);
  const [one, many] = drink || NAMES[line.itemId] || [line.name, line.name];
  let text = line.qty === 1 ? one : `${COUNT[line.qty] || line.qty} ${many}`;
  const temp = line.modifiers.find(m => m.groupId === 'temp');
  if (temp) text += ` cooked ${temp.name.toLowerCase()}`;
  const extras = line.modifiers.filter(m => m !== temp && !DRINKS[m.optionId]).map(m => m.name.toLowerCase().replace(/^add /, ''));
  if (extras.length) text += ` with ${list(extras)}`;
  if (line.notes) text += `, with a note that says ${line.notes}`;
  return text;
}

// Asks for one required choice, with only the options that are really on the menu.
function askChoice(item, group) {
  const name = (NAMES[item.itemId] || [item.name])[0];
  if (group.groupId === 'temp') return `How would you like ${name} cooked?`;
  const options = group.options.map(o => o.name.toLowerCase().replace(/^side salad$/, 'a side salad') + (o.priceDelta > 0 ? ` for $${(o.priceDelta / 100).toFixed(2)} more` : ''));
  const choices = `${options.slice(0, -1).join(', ')}, or ${options.at(-1)}`;
  if (group.groupId === 'side') return `Which side would you like with ${name}: ${choices}?`;
  if (group.groupId === 'flavor') return `What kind of soda would you like: ${choices}?`;
  return `Which ${group.name.toLowerCase()} would you like for ${name}: ${choices}?`;
}

const readBack = state =>
  `I have ${list(state.cart.lines.map(sayLine))}. With tax that comes to $${(totals(state.cart, profile.taxRate).total / 100).toFixed(2)}. Is that right?`;

const placed = (name, ready) =>
  `You're all set, ${name}. It'll be ready ${ready.open ? 'in ' : ''}${ready.say}. Thanks for calling Harbor Street Tavern!`;

// Writes prices and phone numbers out the way a person says them, whichever voice reads them.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
  return String(n);
}
function sayMoney(dollars, cents) {
  const d = Number(dollars), c = Number(cents || 0);
  const parts = [];
  if (d) parts.push(`${words(d)} dollar${d === 1 ? '' : 's'}`);
  if (c) parts.push(`${words(c)} cent${c === 1 ? '' : 's'}`);
  return parts.join(' and ') || 'zero dollars';
}
const aloud = text => text
  .replace(/\$(\d+)(?:\.(\d{2}))?/g, (_, d, c) => sayMoney(d, c))
  .replace(/\b(\d{3})-(\d{3})-(\d{4})\b/g, (_, ...g) => g.slice(0, 3).map(p => [...p].map(x => ONES[x]).join(' ')).join(', '));

module.exports = { readBack, placed, sayLine, askChoice, aloud };
