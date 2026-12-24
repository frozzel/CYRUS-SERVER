// Target companies: why they fit, who was contacted there and what was said.
const { Company } = require('../models');

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "Inspire Brands (Arby's)" also covers records saved under "Inspire Brands".
function sameEmployer(company) {
  const name = String(company || '').replace(/\(.*$/, '').trim();
  if (!name || /not named|not confirmed/i.test(company)) return null; // unknown clients have nothing in common
  return new RegExp(`^${escapeRegex(name)}([^a-z0-9]|$)`, 'i');
}

async function companiesNamed(names) {
  const patterns = [...new Set(names.filter(Boolean))].map(sameEmployer).filter(Boolean);
  if (!patterns.length) return [];
  return Company.find({ $or: patterns.map((name) => ({ name })) }).select('-createdAt -updatedAt').limit(5).lean();
}

module.exports = { sameEmployer, companiesNamed };
