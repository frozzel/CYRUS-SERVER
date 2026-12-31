const express = require('express');
const axios = require('axios');
const { searchContact, createLead, createTicket } = require('../controllers/hubspot');
const requireAdminKey = require('../middleware/requireAdminKey');
const router = express.Router();

// These read and write real contacts, so they need the x-admin-key header.
router.use(requireAdminKey);

const HUBSPOT_API = "https://api.hubapi.com";
const TOKEN = process.env.HUBSPOT_TOKEN;

// Search Contact
router.post("/search-contact", searchContact);

// Create Lead
router.post("/create-lead", createLead);

// Create Service Ticket
router.post("/create-ticket", createTicket);

module.exports = router;