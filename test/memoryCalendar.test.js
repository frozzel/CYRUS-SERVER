const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createCalendar, getCalendarConfig, signedRequest, eventBody, eventIdFor } = require('../memory/services/calendar');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' }
});
const config = { calendarId: 'cal@group.calendar.google.com', email: 'bot@project.iam.gserviceaccount.com', privateKey };
const followUp = (extra = {}) => ({ _id: '6b2c1ab0d5e842a15e99e50f', what: 'Check in', attempt: 1, dueAt: new Date('2026-12-30T15:00:00Z'), ...extra });

// Stands in for Google. fail: { POST: 409 } makes that kind of call fail.
function fakeGoogle(fail = {}) {
  const calls = [];
  return {
    calls,
    request: async (req) => {
      calls.push(req);
      if (req.url.includes('oauth2')) return { data: { access_token: 'tok', expires_in: 3600 } };
      if (fail[req.method]) throw Object.assign(new Error('x'), { response: { status: fail[req.method], data: { error: { message: 'Nope' } } } });
      return { data: {} };
    }
  };
}
const eventCalls = (google) => google.calls.filter((c) => !c.url.includes('oauth2')).map((c) => c.method);

test('calendar settings: off when unset, clear errors when wrong', () => {
  assert.equal(getCalendarConfig({}), null);
  assert.throws(() => getCalendarConfig({ JOB_CALENDAR_ID: 'x' }), /both/);
  assert.throws(() => getCalendarConfig({ JOB_CALENDAR_ID: 'x', JOB_CALENDAR_KEY: '{"client_email":' }), /not a base64/);
  const key = Buffer.from(JSON.stringify({ client_email: 'a@b', private_key: 'k' })).toString('base64');
  assert.deepEqual(getCalendarConfig({ JOB_CALENDAR_ID: 'x', JOB_CALENDAR_KEY: key }), { calendarId: 'x', email: 'a@b', privateKey: 'k' });
});

test('the login request is signed and asks only for calendar events', () => {
  const [head, body, signature] = signedRequest(config).split('.');
  assert.ok(crypto.createVerify('RSA-SHA256').update(`${head}.${body}`).verify(publicKey, signature, 'base64url'));
  assert.equal(JSON.parse(Buffer.from(body, 'base64url')).scope, 'https://www.googleapis.com/auth/calendar.events');
});

test('a follow-up maps to one valid Google event id', () => {
  assert.match(eventIdFor(followUp()), /^[0-9a-v]{5,}$/);
  const body = eventBody(followUp(), { opportunity: { company: 'Acme', role: 'SE' }, contact: { name: 'Jane Doe' } });
  assert.equal(body.summary, 'Follow up: Check in (Acme, SE)');
  assert.equal(body.end.dateTime, '2026-12-30T15:15:00.000Z');
});

test('new events are added, known ones updated, and one login is reused', async () => {
  const google = fakeGoogle();
  const calendar = createCalendar(config, google);
  const id = await calendar.show(followUp());
  await calendar.show(followUp({ calendarEventId: id }));
  assert.deepEqual(eventCalls(google), ['POST', 'PATCH']);
  assert.equal(google.calls.filter((c) => c.url.includes('oauth2')).length, 1);
});

test('an event that already exists is updated, not duplicated', async () => {
  const google = fakeGoogle({ POST: 409 });
  await createCalendar(config, google).show(followUp());
  assert.deepEqual(eventCalls(google), ['POST', 'PATCH']);
});

test('removing an event that is already gone is fine; other errors are reported', async () => {
  await createCalendar(config, fakeGoogle({ DELETE: 410 })).remove(followUp());
  await assert.rejects(createCalendar(config, fakeGoogle({ DELETE: 403 })).remove(followUp()), (err) => err.status === 403 && /Nope/.test(err.message));
});
