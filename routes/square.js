const express = require('express');
const router = express.Router();
const requireAdminKey = require('../middleware/requireAdminKey');
const {
  health, locations, location, updateLocation,
  catalogPreview, catalogSync, catalogRead,
  orderPreview, orderCreate, orderRead,
  orderPay, paymentRead, orderPickupState, traceRead, traceClear
} = require('../controllers/square');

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

// Stage 3: orders
router.post('/orders/preview', orderPreview);         // Square prices the cart; nothing created
router.post('/orders', orderCreate);                  // create the order in Square
router.get('/orders/:orderId', orderRead);            // read an order back

// Stage 4: payments + pickup status
router.post('/orders/:orderId/pay', orderPay);        // pay with a sandbox test card token
router.get('/payments/:paymentId', paymentRead);      // read a payment back
router.post('/orders/:orderId/pickup', orderPickupState); // RESERVED -> PREPARED -> COMPLETED

// Square call log (feeds the demo's console panel later)
router.get('/trace', traceRead);
router.post('/trace/clear', traceClear);

module.exports = router;
