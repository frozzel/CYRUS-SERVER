// What a visitor tells Arwin about themselves: name, email, phone and project details.
// Simple contact & lead extractor: name, email, phone, projectGoals, budget, timeline
const extractContactFromText = (text) => {
  if (!text || typeof text !== 'string') return {};
  const out = {};
  // email (robust, supports normal and "name at domain dot com" patterns)
  let emailMatch = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);

  // handle common spoken formats like "name at domain dot com"
  if (!emailMatch) {
    const spokenEmail = text.match(/([A-Za-z0-9._%+-]+)(?:\s+at\s+|\s*@\s*)([A-Za-z0-9.-]+)(?:\s+dot\s+|\s*\.\s*)([A-Za-z]{2,})\b/i);
    // Avoid interpreting "visit us at example.org" as a visitor address.
    const prefix = spokenEmail && text.slice(0, spokenEmail.index).trim();
    if (spokenEmail && (!prefix || /\be-?mail\b/i.test(prefix) || /@|\sdot\s/i.test(spokenEmail[0]))) {
      const local = spokenEmail[1];
      const domain = `${spokenEmail[2]}.${spokenEmail[3]}`;
      emailMatch = [`${local}@${domain}`];
    }
  }

  if (!emailMatch) {
    // fallback: look for any token containing @
    const token = text.split(/\s|,|;|\(|\)/).find(t => t && t.includes('@'));
    if (token) {
      // strip trailing punctuation
      const cleaned = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      const m = cleaned.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
      if (m) emailMatch = m;
    }
  }

  if (emailMatch) {
    out.email = (Array.isArray(emailMatch) ? emailMatch[0] : emailMatch[0]).toLowerCase();
  }
  // phone (captures many common formats)
  // Ten digits or more: a shorter one can't be called back, and is often a price or an order number.
  const phone = (text.match(/(\+?\d{1,3}[\s-]?)?(?:\(?\d{3}\)?[\s.-]?)?\d{3}[\s.-]?\d{4}/g) || []).map((p) => p.replace(/[^0-9+]/g, '')).find((p) => p.replace('+', '').length >= 10);
  if (phone) out.phone = phone;
  // name heuristics: "my name is", "i'm", "i am", "this is"
  // The name itself must be capitalized, or "I'm looking for a website" becomes a visitor called "looking for".
  const nameMatch = text.match(/\b(?:[Mm]y name(?: is|['’]s)|[Ii]['’]m|[Ii] am|[Tt]his is)\s+(\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){0,3})/u);
  if (nameMatch) out.name = nameMatch[1].trim();


  // project goals: look for common phrases
  const goalsMatch = text.match(/(?:project goals|project is|we (?:want|need|'re looking to|are looking to)|looking to|we'd like to)\s+([^\.\n\,]{10,200})/i);
  if (goalsMatch) out.projectGoals = goalsMatch[1].trim();

  // budget: $ or something with 'budget'
  const budgetMatch = text.match(/\$\s?[0-9,.]+k?|budget(?: is|:)\s*\$?([0-9,.]+k?)/i);
  if (budgetMatch) out.budget = (budgetMatch[0] || budgetMatch[1]).trim();

  // timeline: within/in/by X days/weeks/months or 'by <month/year>'
  const timelineMatch = text.match(/(?:within|in|by)\s+(\d+\s+(?:days?|weeks?|months?|years?))/i) || text.match(/by\s+([A-Z][a-z]+\s+\d{4})/i);
  if (timelineMatch) out.timeline = timelineMatch[1] || timelineMatch[0];

  return out;
};

// Adds what this message says to conv.contact. Returns whether anything changed.
function learnContact(conv, text) {
  const found = extractContactFromText(text);
  const previous = conv.messages.at(-2);
  if (!found.name && previous?.role === 'ai' &&
      /\bname\b/i.test(previous.text) && !/\b(?:company|business|domain|brand|product|store|site|website)(?:['’]s)? name\b|\bname of\b/i.test(previous.text) &&
      /^[\p{L}’'-]+(?: +[\p{L}’'-]+){0,3}[.!]?$/u.test(text.trim()) &&
      !/^(yes|yeah|yep|no|nope|not|none|sure|okay|ok|thanks|thank|i|my|why|what|how|who|can|do|is|later|skip|never|hello|hi|hey|just|maybe)\b/i.test(text.trim())) {
    found.name = text.trim().replace(/[.!]$/, '');
  }
  // "Jamie Carter, jamie@example.org" as the answer to a question for the name
  if (!found.name && previous?.role === 'ai' && /\bname\b/i.test(previous.text) && (found.email || found.phone)) {
    const first = text.trim().match(/^(\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){1,2})\s*(?:[,;.\n]|\band\b|-\s)/u);
    if (first) found.name = first[1];
  }
  let changed = false;
  conv.contact = conv.contact || {};
  const known = conv.contact.name;
  if (found.name && !known) { conv.contact.name = found.name; changed = true; }
  // Only a first name so far, and Arwin asked for the rest.
  else if (found.name && !/\s/.test(known) && /\b(?:last|full) name\b|\bsurname\b/i.test(previous?.text || '') && found.name.toLowerCase() !== known.toLowerCase()) {
    conv.contact.name = /\s/.test(found.name) ? found.name : `${known} ${found.name}`;
    changed = true;
  }
  if (!found.email && !conv.contact.email) {
    // Recover previously missed explicit email statements from the visitor only.
    for (const message of [...conv.messages].reverse()) {
      if (message.role !== 'user' || !/\bmy email(?: address)? is\b/i.test(message.text)) continue;
      found.email = extractContactFromText(message.text.split(/\bmy email(?: address)? is\b/i).pop()).email;
      break;
    }
  }
  // The latest one counts, so a visitor can correct a typo. "Visit us at example dot com" is no correction.
  if (found.email && found.email !== conv.contact.email && (!conv.contact.email || text.includes('@'))) { conv.contact.email = found.email; changed = true; }
  if (found.phone && found.phone !== conv.contact.phone) { conv.contact.phone = found.phone; changed = true; }
  // additional lead fields stored under contact to match schema
  if (found.projectGoals && !conv.contact.projectGoals) { conv.contact.projectGoals = found.projectGoals; changed = true; }
  if (found.budget && !conv.contact.budget) { conv.contact.budget = found.budget; changed = true; }
  if (found.timeline && !conv.contact.timeLine) { conv.contact.timeLine = found.timeline; changed = true; }
  return changed;
}

module.exports = { extractContactFromText, learnContact };
