const express = require('express');
const router = express.Router();
const requireAdminKey = require('../middleware/requireAdminKey');
const { health, locations, location, updateLocation, catalogPreview, catalogSync, catalogRead } = require('../controllers/square');

////////// Square integration test routes (Postman) //////////
// Every route needs the x-admin-key header.
router.use(requireAdminKey);

router.get('/health', health);                        // token, environment, API version, locations
router.get('/locations', locations);                  // all locations
router.get('/locations/:locationId', location);       // one location
router.put('/locations/:locationId', updateLocation); // rename / set time zone

// Stage 2: catalog
router.get('/catalog/preview', catalogPreview);       // what a sync would send (no Square call)
router.post('/catalog/sync', catalogSync);            // push the menu into Square
router.get('/catalog', catalogRead);                  // read back + compare with the menu

module.exports = router;
