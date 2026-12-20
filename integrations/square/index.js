// One entry point for everything Square. Stage 4 adds payments here.
const client = require('./client');
const locations = require('./locations');
const catalog = require('./catalog');
const catalogStore = require('./catalogStore');
const orders = require('./orders');

module.exports = { ...client, ...locations, ...catalog, ...catalogStore, ...orders };
