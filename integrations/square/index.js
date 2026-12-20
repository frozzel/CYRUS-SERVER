// One entry point for everything Square. Later stages add catalog, orders and payments here.
const client = require('./client');
const locations = require('./locations');

module.exports = { ...client, ...locations };
