// Spending limits for the phone line. Change any of them with environment variables.
const num = (value, fallback) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);

function settings(env = process.env) {
  return {
    callMinutes: num(env.PHONE_CALL_MINUTES, 5),        // longest single call
    monthMinutes: num(env.PHONE_MONTH_MINUTES, 150),    // all calls in a month, about $12
    callsPerDay: num(env.PHONE_CALLS_PER_DAY, 3),       // per caller, except the numbers below
    ownNumbers: String(env.PHONE_OWN_NUMBERS || '').split(',').map(digits).filter(Boolean),
    paused: env.PHONE_PAUSED === 'true'
  };
}
const digits = n => String(n || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const monthOf = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);

// Why this call should not reach the AI, or null to take it.
async function refusal({ callerId, store, limits = settings(), now = new Date() }) {
  if (limits.paused) return 'paused';
  if (await store.monthMinutes(monthOf(now)) >= limits.monthMinutes) return 'month';
  if (!limits.ownNumbers.includes(digits(callerId)) && await store.callsToday(callerId, now) >= limits.callsPerDay) return 'caller';
  return null;
}

module.exports = { settings, refusal, monthOf, digits };
