const router = require('express').Router();
const { generateResponse } = require('../controllers/vrChat');

// Meta-Verse VR demo (sea-turtle-app on DigitalOcean)
router.post('/generate-response', generateResponse);

module.exports = router;
