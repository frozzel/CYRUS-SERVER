const express = require('express');
const router = express.Router();

const { talk, greet, menu, currentOrder, kitchenOrders } = require('../controllers/demo');
// Speech-to-text is stateless, so the demo shares the production handler as-is.
const { speechToText } = require('../controllers/avatar');

////////// restaurant ordering demo routes //////////

router.post('/talk', talk);                          // order with Arwin
router.post('/talk2', greet);                        // spoken greeting (demo chats only)
router.post('/speech-to-text', speechToText);        // mic input
router.get('/menu', menu);                           // menu for the order panel
router.get('/order/:conversationsId', currentOrder); // live ticket
router.get('/orders', kitchenOrders);                // kitchen view

module.exports = router;
