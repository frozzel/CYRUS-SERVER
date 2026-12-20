const express = require('express');
const router = express.Router();
const requireAdminKey = require('../middleware/requireAdminKey');
const { health, locations, location } = require('../controllers/square');

////////// Square integration test routes (Postman) //////////
// Every route needs the x-admin-key header.
router.use(requireAdminKey);

router.get('/health', health);                        // token, environment, API version, locations
router.get('/locations', locations);                  // all locations
router.get('/locations/:locationId', location);       // one location

module.exports = router;
