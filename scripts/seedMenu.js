// Usage: node scripts/seedMenu.js [restaurantId] [path/to/menu.json]
// Replaces that restaurant's menu in MongoDB with the JSON file.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const MenuItem = require('../models/menuItem');

async function main() {
  const restaurantId = process.argv[2] || 'harbor-street-tavern';
  const file = process.argv[3] || path.join(__dirname, '..', 'data', 'harbor-menu.json');
  const items = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ids = new Set();
  for (const item of items) {
    if (!item.itemId || !Number.isInteger(item.price)) throw new Error(`Bad item: ${JSON.stringify(item).slice(0, 80)}`);
    if (ids.has(item.itemId)) throw new Error(`Duplicate itemId ${item.itemId}`);
    ids.add(item.itemId);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  await MenuItem.deleteMany({ restaurantId });
  await MenuItem.insertMany(items.map(i => ({ ...i, restaurantId })));
  console.log(`Seeded ${items.length} items for ${restaurantId}`);
  await mongoose.disconnect();
}

main().catch(err => { console.error(err.message); process.exit(1); });
