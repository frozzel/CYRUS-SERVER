const crypto = require('crypto');

// "Kun Zhu, Ph.D." -> "kun-zhu-ph-d"
function slugify(text) {
  return String(text || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80).replace(/-+$/, '');
}

// LinkedIn shows no message id, so build one from who, when (to the minute) and what.
function linkedinSourceId({ sender, at, text }) {
  const minute = new Date(at).toISOString().slice(0, 16);
  const words = String(text).replace(/\s+/g, ' ').trim().toLowerCase();
  return `li-${crypto.createHash('sha256').update(`${slugify(sender)}|${minute}|${words}`).digest('hex').slice(0, 24)}`;
}

module.exports = { slugify, linkedinSourceId };
