const express = require('express');
const router = express.Router();
const requireAdminKey = require('../middleware/requireAdminKey');

// import controller
const {chatGpt, introTTS, speechToText, testEmail} = require('../controllers/avatar');

////////// routes    //////////

router.post('/talk', chatGpt)
router.post('/talk2', introTTS)
router.post('/speech-to-text', speechToText);
router.get('/test-email', requireAdminKey, testEmail); // sends a real email



module.exports = router;