const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { breaks } = require('../services/booking');
const hubspot = require('../services/hubspot');

test('open times are held against the booking rules, in Eastern time', () => {
  const now = new Date('2027-01-01T17:00:00Z'); // Friday noon
  const at = (iso) => breaks(new Date(iso), now);
  assert.equal(at('2027-01-04T15:00:00Z'), null); // Monday 10:00
  assert.equal(at('2027-01-04T20:30:00Z'), null); // ends at 4:00
  assert.match(at('2027-01-04T20:45:00Z'), /outside/);
  assert.match(at('2027-01-04T14:30:00Z'), /outside/);
  assert.match(at('2027-01-02T15:00:00Z'), /weekend/);
  assert.match(breaks(new Date('2027-01-04T15:00:00Z'), new Date('2027-01-04T14:00:00Z')), /24 hours/);
  assert.equal(at('2027-07-06T14:00:00Z'), null); // 10:00 in summer
});

test('scheduling pages: open times by length, and the booking that is sent', async (t) => {
  const calls = [];
  t.mock.method(axios, 'request', async (request) => {
    calls.push(request);
    return { data: { linkAvailability: { linkAvailabilityByDuration: { 1800000: { availabilities: [{ startMillisUtc: 2000 }, { startMillisUtc: 1000 }] } } } } };
  });
  assert.deepEqual((await hubspot.openTimes('dennis/consult')).times.map(Number), [1000, 2000]);
  assert.match(calls[0].url, /availability-page\/dennis%2Fconsult\?timezone=America%2FNew_York&monthOffset=0$/);
  assert.deepEqual(await hubspot.openTimes('x', { minutes: 45 }), { times: [], lengths: [30] });
  await hubspot.bookMeeting({ slug: 's', start: new Date(5000), firstName: 'A', lastName: 'B', email: 'a@example.org' });
  assert.equal(calls.at(-1).data.startTime, 5000);
  assert.equal(calls.at(-1).data.duration, 1800000);
});
