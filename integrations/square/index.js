// One entry point for everything Square. Later stages add orders and payments here.
const client = require('./client');
const locations = require('./locations');
const catalog = require('./catalog');
const catalogStore = require('./catalogStore');

module.exports = { ...client, ...locations, ...catalog, ...catalogStore };
