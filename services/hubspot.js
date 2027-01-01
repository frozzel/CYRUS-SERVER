// HubSpot's REST API. Needs HUBSPOT_TOKEN: a service key with contacts read and
// write (npm run hubspot:check). HUBSPOT_OWNER_ID is optional.
const axios = require('axios');

const HUBSPOT_API = 'https://api.hubapi.com';
const VERSION = '2026-09'; // HubSpot drops the old v3 addresses in September 2027
const objects = (path) => `/crm/objects/${VERSION}/${path}`;
const NOTE_TO_CONTACT = 202;
const NOTE_LIMIT = 60000; // HubSpot's own limit is 65,536
const VALID_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const enabled = () => Boolean(process.env.HUBSPOT_TOKEN);
const owner = () => (process.env.HUBSPOT_OWNER_ID ? { hubspot_owner_id: process.env.HUBSPOT_OWNER_ID } : {});

async function call(method, path, data) {
  const response = await axios.request({
    method, url: HUBSPOT_API + path, data, timeout: 10000,
    headers: { Authorization: `Bearer ${process.env.HUBSPOT_TOKEN}`, 'Content-Type': 'application/json' }
  });
  return response.data;
}

const statusOf = (err) => err.response?.status;
// What went wrong, without the visitor's details that HubSpot repeats in its messages.
const reasonOf = (err) => [statusOf(err) || err.code || 'error', err.response?.data?.category].filter(Boolean).join(' ');
const isBadEmail = (err) => statusOf(err) === 400 && /INVALID_EMAIL/.test(JSON.stringify(err.response?.data || ''));

/* ---- Contacts ---- */
const FIELDS = ['email', 'phone', 'firstname', 'lastname', 'company', 'hs_lead_status', 'lifecyclestage'];

async function findByEmail(email) {
  try {
    return await call('get', `${objects(`contacts/${encodeURIComponent(email)}`)}?idProperty=email&properties=${FIELDS.join(',')}`);
  } catch (err) {
    if (statusOf(err) === 404) return null;
    throw err;
  }
}

function detailsOf({ name, firstname, lastname, email, phone, company }) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  const all = { email, phone, company, firstname: firstname || words[0], lastname: lastname || words.slice(1).join(' ') };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value));
}

// Creates the contact, or fills in the one that is already there. Anyone can type
// anyone's email into the chat, so a contact Arwin did not create only gets its
// empty fields filled. Returns { id, created }.
async function saveContact(contact, { id, created = false } = {}) {
  const details = detailsOf(contact);
  if (id) {
    if (!created) return { id, created };
    const update = (properties) => call('patch', objects(`contacts/${id}`), { properties });
    try {
      await update(details);
      return { id, created };
    } catch (err) {
      if (isBadEmail(err)) {
        const { email, ...rest } = details;
        if (Object.keys(rest).length) await update(rest);
        return { id, created };
      }
      // 404: deleted in HubSpot. 409: the corrected email belongs to another contact.
      if (![404, 409].includes(statusOf(err))) throw err;
    }
  }

  const fillIn = async (existing) => {
    const empty = Object.fromEntries(Object.entries(details).filter(([key]) => !existing.properties?.[key]));
    if (Object.keys(empty).length) await call('patch', objects(`contacts/${existing.id}`), { properties: empty });
    return { id: String(existing.id), created: false };
  };
  const existing = details.email && await findByEmail(details.email);
  if (existing) return fillIn(existing);

  const create = (properties) => call('post', objects('contacts'), { properties: { ...properties, lifecyclestage: 'lead', hs_lead_status: 'NEW', ...owner() } });
  try {
    return { id: String((await create(details)).id), created: true };
  } catch (err) {
    if (statusOf(err) === 409 && details.email) { // someone else created it a moment ago
      const other = await findByEmail(details.email);
      if (other) return fillIn(other);
    }
    // A mistyped email must not lose the lead. It is still in the note and the email to the team.
    if (isBadEmail(err) && (details.phone || details.firstname)) {
      const { email, ...rest } = details;
      return { id: String((await create(rest)).id), created: true };
    }
    throw err;
  }
}

/* ---- Notes ---- */
const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>').slice(0, NOTE_LIMIT);

// Writes the note, or replaces its text when noteId is given. Returns its id.
async function saveNote(contactId, text, noteId) {
  const properties = { hs_note_body: html(text) };
  if (noteId) {
    try {
      await call('patch', objects(`notes/${noteId}`), { properties });
      return noteId;
    } catch (err) {
      if (statusOf(err) !== 404) throw err; // deleted in HubSpot: write a new one
    }
  }
  const note = await call('post', objects('notes'), {
    properties: { ...properties, hs_timestamp: new Date().toISOString(), ...owner() },
    associations: [{ to: { id: contactId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: NOTE_TO_CONTACT }] }]
  });
  return String(note.id);
}

const listOwners = async () => (await call('get', `/crm/owners/${VERSION}`)).results || [];
const removeContact = (id) => call('delete', objects(`contacts/${id}`));

/* ---- Scheduling pages ---- */
const scheduler = (path) => `/scheduler/${VERSION}/meetings/meeting-links${path}`;
const ZONE = 'America/New_York';

const listMeetingPages = async () => (await call('get', scheduler(''))).results || [];

// Start times that are still open for a call of this many minutes, oldest first.
async function openTimes(slug, { minutes = 30, monthOffset = 0 } = {}) {
  const data = await call('get', scheduler(`/book/availability-page/${encodeURIComponent(slug)}?timezone=${encodeURIComponent(ZONE)}&monthOffset=${monthOffset}`));
  const byLength = data.linkAvailability?.linkAvailabilityByDuration || {};
  const open = byLength[String(minutes * 60000)];
  if (!open) return { times: [], lengths: Object.keys(byLength).map((ms) => ms / 60000) };
  return { times: open.availabilities.map((a) => new Date(a.startMillisUtc)).sort((a, b) => a - b), lengths: [minutes] };
}

// The free plan's booking form has no phone question, so the phone number goes on the contact instead.
const bookMeeting = ({ slug, start, minutes = 30, firstName, lastName, email }) => call('post', scheduler('/book'), {
  slug, firstName, lastName, email, startTime: start.getTime(), duration: minutes * 60000, timezone: ZONE, locale: 'en-us',
  formFields: [], legalConsentResponses: [], guestEmails: [], likelyAvailableUserIds: []
});

/* ---- Used by /api/hubspot and /mcp ---- */
async function searchContact(email) {
  const found = await findByEmail(email);
  return found ? { status: true, total: 1, results: [found] } : { status: false, message: 'No contact found with that email' };
}

async function createLead({ service_interest, budget, timeline, notes, ...contact }) {
  const { id, created } = await saveContact(contact);
  const text = [service_interest && `Interested in: ${service_interest}`, budget && `Budget: ${budget}`, timeline && `Timeline: ${timeline}`, notes].filter(Boolean).join('\n');
  if (text) await saveNote(id, text);
  return { id, created, message: `${created ? 'Lead created with status NEW' : 'Contact already existed, empty fields filled in'}${text ? ' and note added' : ''}` };
}

async function createTicket({ contactId, issue, priority }) {
  const wanted = String(priority || '').toUpperCase();
  return call('post', objects('tickets'), {
    properties: {
      subject: issue, hs_pipeline: '0', hs_pipeline_stage: '1', source_type: 'CHAT', ...owner(),
      hs_ticket_priority: VALID_PRIORITIES.includes(wanted) ? wanted : 'HIGH'
    },
    associations: [{ to: { id: contactId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 16 }] }]
  });
}

module.exports = { enabled, findByEmail, saveContact, saveNote, listOwners, removeContact, listMeetingPages, openTimes, bookMeeting, reasonOf, searchContact, createLead, createTicket, VALID_PRIORITIES };
