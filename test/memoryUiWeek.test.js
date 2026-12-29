const test = require('node:test');
const assert = require('node:assert/strict');
const { buildWeek, lastFinishedWeek, saturdayOf, fit, LIMITS } = require('../memory/services/uiWeek');

const at = (day) => new Date(`2026-12-${String(day).padStart(2, '0')}T17:00:00Z`);
const job = (_id, day, extra = {}) => ({ _id, company: _id, role: 'Engineer', status: 'applied', firstContactAt: at(day), appliedAt: at(day), ui: { countsAsContact: true }, ...extra });
const talk = (_id, day, extra = {}) => job(_id, day, { status: 'inquiry', appliedAt: undefined, ...extra });
const week = (opportunities, events = []) => buildWeek(opportunities, events, '2026-12-19');
const ids = (result) => result.contacts.map((c) => c.opportunityId);

test('ui week: the week to file is the last one that is over, in Eastern time', () => {
  assert.equal(lastFinishedWeek(new Date('2026-12-27T14:00:00Z')), '2026-12-26'); // Sunday morning
  assert.equal(lastFinishedWeek(new Date('2026-12-27T04:00:00Z')), '2026-12-19'); // still Saturday night
  assert.equal(lastFinishedWeek(new Date('2026-12-23T14:00:00Z')), '2026-12-19');
  assert.equal(saturdayOf('2026-12-19'), '2026-12-19');
  assert.equal(saturdayOf('2026-12-20'), '2026-12-26');
});

test('ui week: applications come first, and others fill in only when needed', () => {
  const enough = week([job('a', 14), job('b', 15), job('c', 16), talk('d', 17)]);
  assert.deepEqual(ids(enough), ['a', 'b', 'c']);
  assert.equal(enough.requirementMet, true);
  assert.equal(enough.alsoPossible[0].opportunityId, 'd');
  // Two applications on two days: a talk that went somewhere beats a plain inquiry.
  assert.deepEqual(ids(week([job('a', 15), job('b', 16), talk('c', 14), talk('d', 14, { status: 'recruiter_screen' })])), ['d', 'a', 'b']);
});

test('ui week: scams, unnamed, repeated and earlier employers are left out', () => {
  const result = week([
    job('a', 14), job('a-second', 15, { company: 'a (another team)' }), job('scam', 15, { status: 'flagged' }),
    talk('unnamed', 15, { company: 'Client not named', via: 'Some Agency' }), job('old', 16),
    job('old-before', 8, { company: 'old' }), job('no', 16, { ui: { countsAsContact: false } }), job('other-week', 21)
  ]);
  assert.deepEqual(ids(result), ['a']);
  assert.equal(result.leftOut.length, 5);
  assert.equal(result.requirementMet, false);
  assert.equal(result.warnings.length, 2);
});

test('ui week: entries fit the form, and unknown details are listed, not guessed', () => {
  const [full, bare] = week([
    job('full', 14, { company: 'Corner Grille - Canton (Big Hospitality Group)', role: 'Senior Solutions Engineer, Enterprise Restaurants and Hotels', reqId: 'R123',
      location: '100 Main St Ste 200, Woodstock, GA 30189 · (770) 555-0100', postingUrl: 'https://a-very-long-company-name.wd5.myworkdayjobs.com/x' }),
    talk('via', 15, { company: 'Big Store', via: 'Agency Inc', role: 'Software Engineer – Python Engineer (Senior, MarTech)', location: 'Remote' })
  ], [{ opportunityId: 'full', at: at(14), kind: 'application', summary: 'Found as LinkedIn job 4499572428' }]).contacts;
  assert.deepEqual([full.street, full.suite, full.city, full.state, full.zip, full.phone], ['100 Main St', 'Ste 200', 'Woodstock', 'GA', '30189', '7705550100']);
  assert.equal(full.employer, 'Corner Grille - Canton');
  assert.equal(full.website, undefined, 'too long for the form, so left out instead of cut');
  assert.equal(full.foundDetails, 'LinkedIn job 4499572428');
  assert.deepEqual(full.missing, []);
  assert.equal(bare.employer, 'Agency Inc');
  assert.match(bare.jobDetails, /for Big Store$/);
  assert.ok(bare.missing.includes('street address') && bare.missing.includes('how Dennis found the job'));
  for (const entry of [full, bare]) for (const [field, limit] of Object.entries(LIMITS)) assert.ok((entry[field] || '').length <= limit, field);
});

test('ui week: how the job was found comes from what Dennis said', () => {
  const [a, b] = week([job('a', 14, { foundVia: 'LinkedIn' }), job('b', 15, { foundVia: 'A friend' })]).contacts;
  assert.deepEqual([a.foundThrough, a.foundDetails], ['JobBoards', 'LinkedIn']);
  assert.deepEqual([b.foundThrough, b.foundDetails], ['Other', 'A friend']);
  assert.ok(!a.missing.includes('how Dennis found the job'));
});

test('ui week: an application that is not linked to a job is pointed out', () => {
  const result = week([job('a', 14)], [{ at: at(15), kind: 'application', summary: 'Applied to Acme' }]);
  assert.match(result.warnings.join(' '), /not linked to a job.*Acme/);
  assert.equal(fit('Restaurant Manager, Woodstock location', 20), 'Restaurant Manager');
});

test('ui week: a payment request is added to a filed week, and changes only what is given', async () => {
  const { UiFiling } = require('../memory/models');
  const { saveUiFiling, saveUiPayment } = require('../memory/services');
  const real = UiFiling.findById;
  const filing = new UiFiling({ _id: '2026-12-26', submittedOn: '2026-12-27', confirmation: '1', payment: { confirmation: 'None shown' } });
  let saves = 0;
  filing.save = async () => { await filing.validate(); saves += 1; };
  UiFiling.findById = async (id) => (id === '2026-12-26' ? filing : null);
  try {
    await saveUiPayment({ weekEnding: '2026-12-26', submitted: ' 12/26/2026 ' });
    await saveUiFiling({ weekEnding: '2026-12-26', payment: { grossEarnings: '$0.00' } });
    assert.deepEqual(filing.toObject().payment, { confirmation: 'None shown', submitted: '12/26/2026', grossEarnings: '$0.00' });
    assert.equal(filing.confirmation, '1');
    assert.equal(saves, 2);
    await assert.rejects(saveUiPayment({ weekEnding: '2026-12-19', submitted: 'x' }), /not saved yet/);
    await assert.rejects(saveUiPayment({ weekEnding: '2026-12-25', submitted: 'x' }), /Saturday/);
    await assert.rejects(saveUiPayment({ weekEnding: '2026-12-26', submitted: ' ' }), /Say when/);
    await assert.rejects(saveUiFiling({ weekEnding: '2026-12-26', opportunityIds: ['a'] }), /confirmation number/);
  } finally { UiFiling.findById = real; }
});
