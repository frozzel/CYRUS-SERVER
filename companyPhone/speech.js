// Writes numbers, prices and addresses the way they should be heard on the phone.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const SIGNS = { '.': 'dot', _: 'underscore', '-': 'dash', '+': 'plus', '%': 'percent' };
const OUR_SITE = /\b(?:www\.)?cyrusgroupinnovations\.com\b/gi;

const letters = (text) => [...text].map((c) => SIGNS[c] || ONES[c] || c.toUpperCase()).join(', ');
const dots = (domain) => domain.replace(/\./g, ' dot ');

function sayEmail(name, domain, spell) {
  if (/^cyrusgroupinnovations\.com$/i.test(domain)) return `${name} at cyrus group innovations dot com`;
  // Spelled only when she asks if it is right, so a wrong letter is noticed.
  return spell ? `${letters(name)}, at ${dots(domain)}` : `${[...name].map((c) => (SIGNS[c] ? ` ${SIGNS[c]} ` : c)).join('')} at ${dots(domain)}`;
}

const aloud = (text) => String(text)
  .replace(/\b([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g, (_, name, domain) => sayEmail(name, domain, text.includes('?')))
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

// How long it takes to say. Spelled letters are short to write and slow to say.
const talkTime = (words, letterMs) => words.length * letterMs + (words.match(/, /g) || []).length * letterMs * 5;

/* ---- An email address as it was heard ---- */
const WORDS = { at: '@', dot: '.', period: '.', point: '.', underscore: '_', dash: '-', hyphen: '-', plus: '+' };
const isSign = (t) => /^[._+-]$/.test(t);
const isOne = (t) => /^[a-z0-9]$/.test(t || '');

// "f r o z z e l@me.com", "J-A-M-I-E at example dot org", "jamie at example dot org, J A M I E".
// Returns { email, spelled }, or null. spelled: letter by letter, so better than anyone's guess.
function heardEmail(text) {
  const tokens = ` ${String(text).toLowerCase()} `
    .replace(/\b(?:at sign|at symbol)\b/g, 'at')
    .replace(/\b([a-z0-9]),? as in \w+/g, '$1')
    .replace(/\bdouble[\s-]+([a-z0-9])\b/g, '$1 $1')
    .replace(/\b(?:[a-z0-9]-){2,}[a-z0-9]\b/g, (run) => run.split('-').join(' '))
    .replace(/[.,;:!?]+(?=\s)/g, ' ').replace(/,/g, ' ').replace(/@/g, ' @ ')
    .trim().split(/\s+/).map((t) => WORDS[t] || t);
  tokens.forEach((t, i) => { const digit = ONES.indexOf(t); if (digit >= 0 && (isOne(tokens[i - 1]) || isOne(tokens[i + 1]))) tokens[i] = String(digit); });
  for (let at = tokens.lastIndexOf('@'); at > 0; at = tokens.lastIndexOf('@', at - 1)) {
    let domain = '', next = at + 1;
    for (; next < tokens.length; next += 1) {
      const t = tokens[next];
      if (t === '.' || !domain || domain.endsWith('.') || (isOne(t) && isOne(tokens[next - 1]))) domain += t; else break;
    }
    const name = [];
    for (let i = at - 1; i >= 0 && tokens[i] !== '@'; i -= 1) {
      const t = tokens[i];
      if (!name.length || isSign(t) || isSign(name[0]) || (isOne(t) && isOne(name[0]))) name.unshift(t); else break;
    }
    // Said first and spelled after it
    const after = [];
    for (const t of tokens.slice(next)) { if (isOne(t) || (after.length && isSign(t))) after.push(t); else if (after.length) break; }
    const again = after.length >= 3 && Math.abs(after.length - name.join('').length) <= 3;
    const email = `${(again ? after : name).join('')}@${domain}`;
    if (/^[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(email)) return { email, spelled: again || name.filter(isOne).length >= 3 };
  }
  return null;
}

module.exports = { aloud, unfinished, talkTime, heardEmail };
