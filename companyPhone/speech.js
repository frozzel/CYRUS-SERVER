// Writes numbers, prices and addresses the way they should be heard on the phone.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const SIGNS = { '.': 'dot', _: 'underscore', '-': 'dash', '+': 'plus', '%': 'percent' };
const OUR_SITE = /\b(?:www\.)?cyrusgroupinnovations\.com\b/gi;

const letters = (text) => [...text].map((c) => SIGNS[c] || ONES[c] || c.toUpperCase()).join(', ');
const dots = (domain) => domain.replace(/\./g, ' dot ');

function sayEmail(all, name, domain) {
  if (/^cyrusgroupinnovations\.com$/i.test(domain)) return `${name} at cyrus group innovations dot com`;
  return `${letters(name)}, at ${dots(domain)}`; // spelled, so a wrong letter is noticed
}

const aloud = (text) => String(text)
  .replace(/\b([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g, sayEmail)
  .replace(OUR_SITE, 'cyrus group innovations dot com')
  .replace(/(?<![\d$,.])(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/g, (_, ...g) => g.slice(0, 3).map((part) => [...part].map((d) => ONES[d]).join(' ')).join(', '))
  .replace(/\$(\d[\d,]*)(?:\.(\d{2}))?(?!\d)/g, (_, dollars, cents) => `${dollars.replace(/,$/, '')} ${dollars === '1' ? 'dollar' : 'dollars'}${Number(cents) ? ` and ${Number(cents)} cents` : ''}${dollars.endsWith(',') ? ',' : ''}`);

// Still in the middle of spelling something or reading out a number? Then she waits a little longer.
function unfinished(said, lastReply = '') {
  const text = String(said).trim();
  if (/(?:^|[\s,.-])[a-z0-9](?:[\s,.-]+[a-z0-9])+[.,]?$/i.test(text) && !/\d{10}$/.test(text.replace(/\D/g, ''))) return true; // "d e n n"
  if (/(?:@|\bat|\bdot|\bunderscore|\bdash)[.,]?$/i.test(text)) return true;
  const count = text.replace(/\D/g, '').length;
  return /\bnumber\b/i.test(lastReply) && count >= 3 && count < 10 && /\d[.,]?$/.test(text);
}

module.exports = { aloud, unfinished };
