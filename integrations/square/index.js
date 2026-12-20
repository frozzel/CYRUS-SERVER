// One entry point for everything Square.
const client = require('./client');
const locations = require('./locations');
const catalog = require('./catalog');
const catalogStore = require('./catalogStore');
const orders = require('./orders');
const payments = require('./payments');
const trace = require('./trace');

module.exports = { ...client, ...locations, ...catalog, ...catalogStore, ...orders, ...payments, ...trace };
