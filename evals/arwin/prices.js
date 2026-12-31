// The price lists that answers are checked against. Update "approved" when a price changes.
const unchanged = [7500, 150, 400, 2500, 300, 750, 4500, 8000, 10000, 3500, 15000, 100, 1000, 1500, 5000, 3000];
module.exports = {
  // On the site until Stage 2 (knowledge/pricing.md, December 2026)
  old: unchanged,
  // Approved December 31, 2026, live from Stage 2
  approved: [...unchanged, 500, 450, 850, 1600]
};
