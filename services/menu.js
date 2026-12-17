// Loads a restaurant's menu: from MongoDB if it has been seeded (npm run menu:seed),
// otherwise from the JSON file in data/, so the demo works before seeding.
const path = require('path');
const MenuItem = require('../models/menuItem');

const FILES = { 'harbor-street-tavern': path.join(__dirname, '..', 'data', 'harbor-menu.json') };
const cache = new Map();

async function loadMenu(restaurantId, { db = MenuItem, ttlMs = 60000 } = {}) {
  const hit = cache.get(restaurantId);
  if (hit && Date.now() - hit.at < ttlMs) return hit.menu;

  let menu = [];
  try {
    menu = await db.find({ restaurantId }).lean();
  } catch (err) {
    console.warn('Demo menu: database read failed, using file menu.', err.message);
  }
  if (!menu.length && FILES[restaurantId]) menu = require(FILES[restaurantId]);
  if (!menu.length) throw new Error(`No menu found for ${restaurantId}`);

  cache.set(restaurantId, { menu, at: Date.now() });
  return menu;
}

module.exports = { loadMenu };
