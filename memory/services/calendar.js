// Shows follow-ups on the Job Search Google Calendar, using a service account
// that can only see calendars shared with it.
// Off unless JOB_CALENDAR_KEY and JOB_CALENDAR_ID are set: follow-ups still save.
const crypto = require('crypto');
const axios = require('axios');
const log = require('../log');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3/calendars';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'; // events only, not settings or sharing
const LENGTH = 15 * 60 * 1000;

class CalendarError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// JOB_CALENDAR_KEY is the service account's JSON key file, base64-encoded onto one line.
function getCalendarConfig(env = process.env) {
  const key = String(env.JOB_CALENDAR_KEY || '').trim();
  const calendarId = String(env.JOB_CALENDAR_ID || '').trim();
  if (!key && !calendarId) return null;
  if (!key || !calendarId) throw new CalendarError('Set both JOB_CALENDAR_KEY and JOB_CALENDAR_ID, or neither.');
  let account;
  try { account = JSON.parse(Buffer.from(key, 'base64').toString('utf8')); } catch { account = null; }
  if (!account?.client_email || !account?.private_key) {
    throw new CalendarError('JOB_CALENDAR_KEY is not a base64-encoded service account key file.');
  }
  return { calendarId, email: account.client_email, privateKey: account.private_key };
}

function signedRequest({ email, privateKey }, now = Date.now()) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const issued = Math.floor(now / 1000);
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat: issued, exp: issued + 3600 })}`;
  return `${body}.${crypto.createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`;
}

// Google allows 0-9 and a-v in event ids, so a follow-up always maps to the same event: no duplicates.
const eventIdFor = (followUp) => `jm${followUp._id}`;

function eventBody(followUp, { opportunity, contact } = {}) {
  const about = opportunity ? [opportunity.company, opportunity.role].filter(Boolean).join(', ') : contact?.name;
  return {
    summary: `Follow up: ${followUp.what}${about ? ` (${about})` : ''}`,
    description: [
      contact && `Contact: ${[contact.name, contact.title, contact.company].filter(Boolean).join(', ')}`,
      `Try ${followUp.attempt} of 2.`,
      'Added by job memory. It moves or removes this event by itself.'
    ].filter(Boolean).join('\n'),
    start: { dateTime: followUp.dueAt.toISOString(), timeZone: 'America/New_York' },
    end: { dateTime: new Date(followUp.dueAt.getTime() + LENGTH).toISOString(), timeZone: 'America/New_York' },
    status: 'confirmed',
    transparency: 'transparent'
  };
}

function createCalendar(config, http = axios) {
  let token = null;

  async function call(method, url, options = {}) {
    try {
      return (await http.request({ method, url, timeout: 10000, ...options })).data;
    } catch (err) {
      const status = err.response?.status;
      const data = err.response?.data;
      const reason = data?.error?.message || data?.error_description || err.code || 'no response';
      throw new CalendarError(`Google Calendar: ${reason}`, status);
    }
  }

  async function api(method, path, data) {
    if (!token || token.expires < Date.now() + 60 * 1000) {
      const grant = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedRequest(config) });
      const answer = await call('POST', TOKEN_URL, { data: grant.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      token = { value: answer.access_token, expires: Date.now() + answer.expires_in * 1000 };
    }
    return call(method, `${API}/${encodeURIComponent(config.calendarId)}/events${path}`, { data, headers: { Authorization: `Bearer ${token.value}` } });
  }

  return {
    // Adds the event, or updates it if it is already there.
    async show(followUp, about) {
      const id = eventIdFor(followUp);
      const body = eventBody(followUp, about);
      if (!followUp.calendarEventId) {
        try { await api('POST', '', { id, ...body }); return id; } catch (err) { if (err.status !== 409) throw err; }
      }
      await api('PATCH', `/${id}`, body);
      return id;
    },
    async remove(followUp) {
      try { await api('DELETE', `/${eventIdFor(followUp)}`); } catch (err) { if (![404, 410].includes(err.status)) throw err; }
    },
    // Everything with a time on it, as { start, end }. Follow-ups count too, although they
    // are marked as free. Only all-day events that are marked as free don't.
    async busy(from, to) {
      const query = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', maxResults: '250' });
      const { items = [] } = await api('GET', `?${query}`);
      const at = (when) => new Date(when.dateTime || `${when.date}T00:00:00-05:00`);
      return items.filter((e) => e.status !== 'cancelled' && e.start && e.end && (e.start.dateTime || e.transparency !== 'transparent')).map((e) => ({ start: at(e.start), end: at(e.end) }));
    },
    get: (followUp) => api('GET', `/${eventIdFor(followUp)}`),
    canRead: () => api('GET', '?maxResults=1')
  };
}

let calendar; // undefined until first used; null means switched off
function getCalendar() {
  if (calendar === undefined) {
    const config = getCalendarConfig();
    calendar = config ? createCalendar(config) : null;
    if (!calendar) log.skip('calendar is off (no JOB_CALENDAR_KEY)');
  }
  return calendar;
}
const setCalendar = (value) => { calendar = value; }; // for tests

module.exports = { getCalendar, setCalendar, createCalendar, getCalendarConfig, signedRequest, eventBody, eventIdFor, CalendarError };
