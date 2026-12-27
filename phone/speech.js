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

const readBack = state =>
  `I have ${list(state.cart.lines.map(sayLine))}. With tax that comes to $${(totals(state.cart, profile.taxRate).total / 100).toFixed(2)}. Is that right?`;

const placed = (name, ready) =>
  `You're all set, ${name}. It'll be ready ${ready.open ? 'in ' : ''}${ready.say}. Thanks for calling Harbor Street Tavern!`;

module.exports = { readBack, placed, sayLine };
