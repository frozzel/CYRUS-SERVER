// The price lists that answers are checked against. Update "approved" when a price changes.
module.exports = {
  // On the site until Stage 2 (knowledge/pricing.md, December 2026)
  old: [7500, 150, 400, 2500, 300, 750, 4500, 8000, 10000, 3500, 15000, 100, 1000, 1500, 5000, 3000],
  // Approved December 31, 2026; integration and lead response raised to 2500 on January 1, 2027
  approved: [100, 150, 300, 400, 450, 500, 750, 850, 1500, 1600, 2500, 3000, 3500, 4500, 7500, 8000, 10000, 15000]
};
