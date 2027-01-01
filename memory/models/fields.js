// Lists and checks shared by the job memory models.
const STATUSES = ['found', 'inquiry', 'resume_sent', 'applied', 'recruiter_screen', 'interview',
  'offer', 'not_selected', 'declined', 'stalled', 'flagged'];
const SOURCES = ['gmail', 'icloud', 'linkedin', 'manual', 'import'];
const CHANNELS = ['email', 'linkedin', 'phone', 'application', 'in_person', 'other'];
const WORK_MODES = ['remote', 'hybrid', 'onsite'];
const FEED_TYPES = ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters']; // see services/jobBoards.js
const POST_STATUSES = ['draft', 'posted', 'dropped']; // LinkedIn posts

// Readable ids such as "toast-onboarding-iii".
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slugId = { type: String, required: true, match: [SLUG, '"{VALUE}" is not a valid id (use lowercase-words-with-dashes)'], maxlength: 100 };
const slugRef = { type: String, match: [SLUG, '"{VALUE}" is not a valid id'], maxlength: 100 };

function passesLuhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

// What kind of secret a text contains, or null. A safety net, not a guarantee.
function findSecret(text) {
  const value = String(text || '');
  if (/(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/.test(value)) return 'a Social Security number';
  if (/mongodb(\+srv)?:\/\/[^\s:@/]+:[^\s@/]+@/i.test(value)) return 'a database password';
  if (/\b(password|passcode)\s*(is|:|=)\s*\S+/i.test(value)) return 'a password';
  // Card numbers start with 3-6; longer digit runs (LinkedIn ids) and links are ignored.
  const cards = value.replace(/https?:\/\/\S+/g, ' ').match(/(?<![\d-])[3-6]\d{3}(?:[ -]?\d){9,12}(?![\d-])/g) || [];
  // 13-digit cards all start with 4; other 13-digit numbers are usually job or requisition ids.
  const isCard = (digits) => (digits.length > 13 || digits[0] === '4') && passesLuhn(digits);
  if (cards.some((c) => isCard(c.replace(/\D/g, '')))) return 'a card number';
  return null;
}

// Free text that refuses secrets. The message never repeats the text itself.
const safeText = (maxlength, extra = {}) => ({
  type: String,
  trim: true,
  maxlength: [maxlength, `Text is longer than ${maxlength} characters`],
  validate: (value) => {
    const secret = findSecret(value);
    if (secret) throw new Error(`Not saved: the text looks like it contains ${secret}`);
    return true;
  },
  ...extra
});

// strict "throw": an unknown field is an error, not silently dropped.
// bufferCommands off: a query without a connection fails at once instead of hanging.
// autoIndex/autoCreate off: ensureIndexes() builds indexes when asked.
const schemaOptions = {
  strict: 'throw', timestamps: true, versionKey: false,
  bufferCommands: false, autoIndex: false, autoCreate: false
};

// Why he knows someone: the job search, or finding clients for Cyrus Group. Nobody is in both.
const TRACKS = ['job', 'client'];

// Possible clients: what kind of company, and how far the sale is.
const SEGMENTS = ['distributor', 'manufacturer', 'caterer', 'venue', 'agency', 'other'];
const STAGES = ['found', 'contacted', 'talking', 'call_booked', 'quoted', 'won', 'lost', 'skipped'];
const CLOSED_STAGES = ['won', 'lost', 'skipped'];
// LinkedIn connection requests, for the job search and clients together (his choice, January 1, 2027).
const REQUEST_LIMITS = { week: 40, clientPerDay: 4 };

module.exports = { TRACKS, SEGMENTS, STAGES, CLOSED_STAGES, REQUEST_LIMITS, STATUSES, SOURCES, CHANNELS, WORK_MODES, FEED_TYPES, POST_STATUSES, SLUG, slugId, slugRef, safeText, findSecret, schemaOptions };
