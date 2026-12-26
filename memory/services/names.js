// LinkedIn shows "Michael Z." until a request is accepted, then "Michael Zone".
const partsOf = (name) => String(name || '').split(',')[0].trim().toLowerCase().split(/\s+/).filter(Boolean);
const initial = (word) => /^\p{L}\.?$/u.test(word || '');

const isShortened = (name) => partsOf(name).length > 1 && initial(partsOf(name).at(-1));

function samePerson(a, b) {
  const [one, two] = [partsOf(a), partsOf(b)];
  if (!one.length || !two.length) return false;
  if (one.join(' ') === two.join(' ')) return true;
  return (isShortened(a) || isShortened(b)) && one.length > 1 && two.length > 1 && one[0] === two[0] && one.at(-1)[0] === two.at(-1)[0];
}

// The part of a LinkedIn link that belongs to one person: "michael-zone".
const linkedinName = (url) => decodeURIComponent(/linkedin\.com\/in\/([^/?#]+)/i.exec(url || '')?.[1] || '').toLowerCase();

module.exports = { samePerson, isShortened, linkedinName };
