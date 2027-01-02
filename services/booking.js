// Arwin books the free consultation: a 30-minute phone call, through the HubSpot
// scheduling page. Off unless BOOKING_ENABLED=true.
//
// The model only picks a time. Everything that must never go wrong is code here:
// the hours, the details used, a clear yes from the visitor, and one booking each.
const Conversation = require('../models/conversations');
const hubspot = require('./hubspot');

const ZONE = 'America/New_York';
const MINUTES = 30;
const JOB_GAP = 45; // minutes kept free around anything on the Job Search calendar
const RULES = { from: 10 * 60, to: 16 * 60, noticeHours: 24 }; // Monday to Friday, 10 to 4 Eastern
const MINUTE = 60 * 1000;
const FRESH = MINUTE; // how long a list of open times is reused
const STILL_GOOD = 10 * MINUTE; // and how long when a new one can't be read
const MOST_A_DAY = 8; // bookings taken in 24 hours, against abuse

const enabled = () => process.env.BOOKING_ENABLED === 'true' && hubspot.enabled();
const page = () => process.env.HUBSPOT_MEETING_SLUG || 'dennis-hickox';

/* ---- Times, always in Eastern ---- */
function eastern(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((x) => [x.type, x.value]));
  return { weekday: p.weekday, date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
const say = (date, options) => new Intl.DateTimeFormat('en-US', { timeZone: ZONE, ...options }).format(date);
const sayTime = (date) => say(date, { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(/\s/g, ' ');
const sayDay = (date) => say(date, { weekday: 'long', month: 'long', day: 'numeric' });
const label = (date) => `${sayDay(date)} at ${sayTime(date)} Eastern`;

// What is wrong with a time, or null. The HubSpot page has the same rules; this is the second check.
function breaks(time, now = new Date()) {
  const { weekday, minute } = eastern(time);
  if (['Sat', 'Sun'].includes(weekday)) return 'on a weekend';
  if (minute < RULES.from || minute + MINUTES > RULES.to) return 'outside 10 AM to 4 PM';
  if (time - now < RULES.noticeHours * 60 * MINUTE) return 'less than 24 hours away';
  return null;
}

// Job interviews are on another calendar, which HubSpot can't see.
const clashes = (time, busy) => busy.some(({ start, end }) => +time < +end + JOB_GAP * MINUTE && +time + MINUTES * MINUTE > +start - JOB_GAP * MINUTE);

// A calendar that hangs must not cost the booking: 4 seconds, then once more.
async function quickly(what, run, wait = 4000) {
  for (let attempt = 1; ; attempt += 1) {
    let timer;
    try {
      return await Promise.race([run(), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('too slow'), { code: 'SLOW' })), wait); })]);
    } catch (err) {
      console.error(`${what} could not be read (try ${attempt}):`, hubspot.reasonOf(err));
      if (attempt === 2) throw err;
    } finally { clearTimeout(timer); }
  }
}

const inHubspot = async () => (await Promise.all([0, 1].map((monthOffset) => quickly('HubSpot open times', () => hubspot.openTimes(page(), { minutes: MINUTES, monthOffset }))))).flatMap((m) => m.times);
// Free in HubSpot, whatever is on the Job Search calendar. Tells whether a booked call was cancelled.
const freeInHubspot = async (start) => (await inHubspot()).some((t) => +t === +start);

let cached = { at: 0, times: [] };
async function readTimes(now) {
  const all = [...new Map((await inHubspot()).map((t) => [+t, t])).values()].sort((a, b) => a - b).filter((t) => !breaks(t, now));
  let busy = [];
  if (all.length) {
    // If this calendar can't be read, nothing is offered: better than double-booking an interview.
    const calendar = require('../memory/services/calendar').getCalendar();
    if (calendar) busy = await quickly('The Job Search calendar', () => calendar.busy(new Date(+all[0] - 60 * MINUTE), new Date(+all.at(-1) + 90 * MINUTE)));
    else console.warn('Booking without the Job Search calendar: JOB_CALENDAR_KEY is not set');
  }
  return all.filter((t) => !clashes(t, busy));
}
async function openTimes({ now = new Date(), fresh = false } = {}) {
  const age = now - cached.at;
  if (!fresh && age >= 0 && age < FRESH) return cached.times;
  try {
    cached = { at: +now, times: await readTimes(now) };
  } catch (err) {
    // A list from a few minutes ago will do. HubSpot itself still refuses a time that is gone.
    if (!(age >= 0 && age < STILL_GOOD)) throw err;
  }
  return cached.times;
}
const forget = () => { cached = { at: 0, times: [] }; };

/* ---- What the visitor said ---- */
const YES = /\b(?:yes|yeah|yep|yup|sure|correct|that['’]?s right|right|ok|okay|perfect|great|confirm(?:ed)?|go ahead|book it|please do|sounds (?:good|great|right)|(?:that|it) works|works for me|absolutely|definitely|looks good|all good)\b/i;
const NO = /\b(?:no|nope|not|don['’]?t|wait|hold on|actually|change|different|another|instead|wrong|incorrect|cancel|maybe|later)\b/i;
const saidYes = (text) => { const t = String(text || '').replace(/\bno (?:problem|worries)\b/gi, ''); return YES.test(t) && !NO.test(t) && !t.includes('?'); };

// Clock times in a message, as minutes: "1:30", "2 p.m.", "at 3". Without AM or PM, 1 to 7 is the afternoon.
function timesSaid(text) {
  const found = [];
  for (const m of String(text || '').matchAll(/(?<![\d:.\-$])(?:(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s?m\b)?|(\d{1,2})\s*([ap])\.?\s?m\b|\b(?:at|make it|around|about)\s+(\d{1,2})(?![\d:.\-%$]|\s*(?:minutes?|hours?|people|days?|weeks?)))/gi)) {
    let hour = Number(m[1] || m[4] || m[6]);
    const half = (m[3] || m[5] || '').toLowerCase();
    if (hour > 23 || Number(m[2] || 0) > 59) continue;
    if (half === 'p' ? hour < 12 : !half && hour < 8) hour += 12;
    if (half === 'a' && hour === 12) hour = 0;
    found.push(hour * 60 + Number(m[2] || 0));
  }
  return found;
}
const clock24 = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

// A claim that a call is booked. "Once the call is booked" is not one.
const CLAIM = /(?<!\b(?:once|when|after|if|until|before)\b[^.?!]{0,40})\b(?:you(?:['’]re| are) (?:all )?(?:set|booked|confirmed|scheduled)|(?:I(?:['’]ve| have)|we(?:['’]ve| have)) (?:booked|scheduled|reserved)|(?:appointment|consultation|call|meeting) (?:is|has been|is now) (?:booked|scheduled|confirmed|set))\b/i;
const claimsBooked = (reply) => CLAIM.test(reply);

/* ---- The tools ---- */
const tools = [
  { type: 'function', function: {
    name: 'find_times',
    description: 'Looks up open times for the free 30-minute phone consultation. Call it before you mention any time. Without a date it returns a few good options.',
    parameters: { type: 'object', additionalProperties: false, properties: {
      date: { type: 'string', description: 'The day the visitor asked for, as YYYY-MM-DD in Eastern time' },
      time: { type: 'string', description: 'The start time they asked for, as HH:MM in 24-hour Eastern time' },
      part: { type: 'string', enum: ['morning', 'afternoon'] }
    } }
  } },
  { type: 'function', function: {
    name: 'book_call',
    description: 'Books the call for the visitor. Call it as soon as they have picked a time: it says what is missing, or what to read back to them. Call it again with the same id after they say yes. Only the answer "booked" means that it is booked.',
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', description: 'The id of the time, exactly as find_times gave it' } } }
  } }
];
// On the phone she asks for a day first, so a list of days is never read out.
const phoneTools = tools.map((tool) => (tool.function.name !== 'find_times' ? tool : { ...tool, function: { ...tool.function,
  description: 'Looks up open times on one day for the free 30-minute phone consultation. Use it only after the caller has named a day. Until then, just ask which day works best. Call it again when they name another day or time. Call it before you mention any time.' } }));

// Did the caller say anything about when? Then she may look up a day without asking first.
const DAY_SAID = /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|today|tonight|tomorrow|week(?:end|day)?s?|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}(?:st|nd|rd|th)|first|second|third|\w+(?:teenth|tieth)|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\b|\b\d{1,2}\/\d{1,2}\b/i;
const ANY_DAY = /\b(?:any ?(?:day|time)|soon(?:est)?|asap|as early as|earliest|next (?:available|open)|first (?:available|open)|when ?ever|what ?ever|you (?:pick|choose)|(?:doesn['’]?t|does not) matter|flexible)\b/i;

// They asked for the weekend and for no other day.
const WEEKEND = /\b(?:saturdays?|sundays?|(?<!after (?:the |this )?)weekends?)\b/i;
const WEEKDAY = /\b(?:mon|tues|wednes|thurs|fri)days?\b/i;
const onlyWeekend = (text) => WEEKEND.test(text) && !WEEKDAY.test(text) && !ANY_DAY.test(text);

// The site keeps one chat per visitor for months, so an old call must not block a new one.
const hasCall = (conv, now) => conv.booking?.status === 'booked' && conv.booking.start > now;

// byPhone: the caller has no box to type in (companyPhone/).
function rules(conv, now = new Date(), byPhone = false) {
  const days = [];
  for (let i = 1; i <= 21; i += 1) {
    const day = new Date(+now + i * 24 * 60 * MINUTE);
    const e = eastern(day);
    if (!['Sat', 'Sun'].includes(e.weekday)) days.push(`${e.weekday} ${e.date}`);
  }
  // The ids are not in the chat, so they are given again here.
  const id = (date) => `${label(date)} (id ${date.toISOString()})`;
  const offered = (conv.booking?.offered || []).filter((t) => t > now);
  const waiting = conv.booking?.asked && new Date(conv.booking.asked.split('|')[0]);
  const known = [
    offered.length && `Times you offered last: ${offered.map(id).join('; ')}.`,
    waiting > now && `You asked whether to book ${id(waiting)}. If they say yes, call book_call with that id now. If they name another day or time, call find_times with it instead.`
  ].filter(Boolean).join(' ');
  const booked = hasCall(conv, now) && `This visitor's call is booked for ${label(conv.booking.start)}. To change or cancel it, they use the links in the confirmation email. You cannot change it or book a second one. If they say that they cancelled it and want a new time, use find_times as usual: book_call checks whether the old call is gone.`;
  return [
    `You can book the free consultation yourself. It is a 30-minute phone call: Dennis calls the visitor. It is phone only, never video. Times are Monday to Friday, 10 AM to 4 PM Eastern, at least 24 hours ahead. It is now ${sayDay(now)}, ${eastern(now).date}, ${sayTime(now)} Eastern. The coming weekdays: ${days.join(', ')}.`,
    booked || `When a visitor wants a call, a consultation or a meeting, ${byPhone ? 'first ask which day works best for them, and name no days or times yet. Once they name a day, call find_times with that date and offer the open times it gives, up to three, then ask which one works or if they would like another time that day. If they already named a day, do not ask for it again. Say the day once and then only the times, such as "On Monday, January 4, I have 10 AM, 1 PM or 3:30 PM Eastern".' : 'use find_times and offer two or three times, or answer about the time they asked for. Say times as "Monday, January 4 at 10 AM Eastern".'} Never mention a time that find_times did not return, and never read out an id. Booking needs their first and last name, email address and phone number: ${byPhone ? 'save each with save_details. Ask for the name first, then ask whether the number they are calling from is the best one or they want to give another, then ask them to spell their email address. If they do not want to give an email address, the call cannot be booked, so take a message instead and say that Dennis will call them back.' : 'ask for the name first, then for the email and phone together, typed in the box below the chat. If they do not want to give a phone number, the call cannot be booked, so offer that the team follows up by email instead.'} When they name a day and a time, or switch to another time, call find_times with it in the same reply. When they pick a time you offered, call book_call with its id. Do what the answer says, and do not ask whether to book before that. Never say that a call is booked unless book_call answered "booked" or you were told here that it is.`,
    ...(known && !booked ? [known] : [])
  ].join('\n');
}

const NEEDED = { name: 'first and last name', email: 'email address', phone: 'phone number' };
function missingFrom(contact = {}) {
  const missing = [];
  if (String(contact.name || '').trim().split(/\s+/).filter(Boolean).length < 2) missing.push(contact.name ? 'last name' : NEEDED.name);
  if (!contact.email) missing.push(NEEDED.email);
  if (!contact.phone) missing.push(NEEDED.phone);
  return missing;
}

/* ---- The database ---- */
const database = {
  save: (conv, set) => Conversation.updateOne({ conversationsId: conv.conversationsId }, { $set: set }),
  // Only one request can be booking for this visitor.
  claim: async (conv) => Boolean(await Conversation.findOneAndUpdate(
    { conversationsId: conv.conversationsId, 'booking.status': { $nin: ['booking', 'booked', 'unsure'] } },
    { $set: { 'booking.status': 'booking' } }
  )),
  tooMany: async (now) => (await Conversation.countDocuments({ 'booking.bookedAt': { $gt: new Date(+now - 24 * 60 * MINUTE) } })) >= MOST_A_DAY,
  // Calls that this email address still has coming up, in any chat.
  upcoming: (email, now) => Conversation.find({ 'contact.email': email, 'booking.status': 'booked', 'booking.start': { $gt: now } }).select('conversationsId booking')
};

const FOLLOW_UP = 'Say that you could not book it from here, and that the team will reach out to set the time. Do not say that it is booked.';

// The booking helper for one visitor: { tools, rules, run, booked }.
function forVisitor(conv, { times = openTimes, free = times === openTimes ? freeInHubspot : async (start, now) => (await times({ now, fresh: true })).some((t) => +t === +start), book = hubspot.bookMeeting, db = database, notify, clock = () => new Date(), byPhone = false, alsoMissing = () => [] } = {}) {
  const option = (date) => ({ id: date.toISOString(), say: label(date) });
  const remember = async (fields) => {
    const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`booking.${k}`, v]));
    for (const [k, v] of Object.entries(set)) conv.set(k, v);
    await db.save(conv, set);
  };

  // One for each of the next open days, turning between morning and afternoon.
  const spread = (list) => {
    const picks = [];
    for (const day of [...new Set(list.map((t) => eastern(t).date))].slice(0, 3)) {
      const all = list.filter((t) => eastern(t).date === day);
      picks.push((picks.length % 2 ? all.find((t) => eastern(t).minute >= 13 * 60) : null) || all[0]);
    }
    return picks.map(option);
  };

  // Up to three, from early to late in the day.
  const acrossDay = (list) => (list.length <= 3 ? list : [list[0], list[Math.floor((list.length - 1) / 2)], list.at(-1)]).map(option);

  // It can't be booked now. Forget the read-back, so a "thank you" doesn't start it again.
  const giveUp = async () => { await remember({ asked: '' }); return { answer: 'not booked', note: FOLLOW_UP }; };

  // HubSpot doesn't tell us when someone cancels, but their time is open again.
  async function cancelled(other, now) {
    const { start, bookedAt } = other.booking;
    // A new booking can take a while to show, so an open time means nothing right away.
    if (!start || start <= now || now - bookedAt < 10 * MINUTE || !(await free(start, now))) return false;
    other.set('booking.status', 'cancelled');
    await db.save(other, { 'booking.status': 'cancelled' });
    console.info('Call was cancelled', { start: start.toISOString() });
    return true;
  }

  async function findTimes({ date, time, part }) {
    const open = await times({ now: clock() });
    if (!open.length) return { times: [], note: `There are no open times right now. ${FOLLOW_UP}` };
    const inPart = (t) => !part || (part === 'morning') === (eastern(t).minute < 12 * 60);
    const asked = /^\d{1,2}:\d{2}$/.test(time || '') ? Number(time.split(':')[0]) * 60 + Number(time.split(':')[1]) : null;
    if (byPhone) {
      const said = conv.messages.filter((m) => m.role === 'user').map((m) => m.text || '');
      const sheAsked = conv.messages.some((m) => m.role === 'ai' && /\bday\b/i.test(String(m.text).replace(/help you today/i, '')));
      const anyDay = said.some((text) => ANY_DAY.test(text));
      // The model may not pick a day for them.
      if (!date && anyDay) date = eastern(open[0]).date;
      else if (!date || !(sheAsked || anyDay || said.some((text) => DAY_SAID.test(text)))) return { answer: 'ask for a day', times: [], note: 'Call no more tools now. Ask in one short sentence which day works best for them, and name no days or times.' };
      // The model may not quietly move them to a weekday either.
      if (onlyWeekend(said.at(-1) || '')) {
        const next = open.find((t) => eastern(t).date >= date) || open.at(-1);
        return { requested: 'nothing open that day', times: [], note: `Call no more tools now. Say that calls are Monday to Friday only, and ask if ${sayDay(next)} works or if another weekday is better. Name no times yet.` };
      }
    }
    if (date) {
      const day = open.filter((t) => eastern(t).date === date);
      const exact = asked !== null && day.find((t) => eastern(t).minute === asked);
      // They named a day and a time, and it is open: straight on to the details and the yes.
      if (exact) return { requested: 'open', times: [option(exact)], ...(await bookCall({ id: exact.toISOString() }, { picked: true })) };
      const near = day.filter(inPart);
      if (near.length && asked !== null) return { requested: 'not open', times: near.sort((a, b) => Math.abs(eastern(a).minute - asked) - Math.abs(eastern(b).minute - asked)).slice(0, 3).sort((a, b) => a - b).map(option), note: 'Say that the time they asked for is not open, and offer these.' };
      if (byPhone && day.length) return { times: acrossDay(near.length ? near : day), note: `${near.length ? '' : `Say that nothing is open that ${part}. `}Offer these, and ask which one works or if they would like another time that day.` };
      if (near.length) return { times: near.slice(0, 12).map(option), note: 'Offer two or three of these, not all of them.' };
      const later = open.filter((t) => eastern(t).date > date && inPart(t));
      if (byPhone) { const next = later[0] || open.at(-1); return { requested: 'nothing open that day', times: [], note: `Say that nothing is open that day, and ask if ${sayDay(next)} works or if another day is better. If they say yes, call find_times with the date ${eastern(next).date}.` }; }
      return { requested: 'nothing open that day', times: spread(later.length ? later : open) };
    }
    const fits = open.filter((t) => inPart(t) && (asked === null || eastern(t).minute === asked));
    return fits.length ? { times: spread(fits) } : { requested: 'not open', times: spread(open) };
  }

  // picked: the code found this time from what they asked for, so it is not checked against their words again.
  async function bookCall({ id }, { picked = false } = {}) {
    const now = clock();
    if (['booked', 'unsure'].includes(conv.booking?.status) && conv.booking.start <= now) await remember({ status: 'past' });
    const { status, start: bookedFor } = conv.booking || {};
    if (status === 'booked' && !(await cancelled(conv, now))) return { answer: 'already booked', time: label(bookedFor), note: 'They can change or cancel it with the links in the confirmation email.' };
    if (status === 'unsure' || status === 'booking') return { answer: 'not booked', note: FOLLOW_UP };

    const start = new Date(id);
    const open = async (fresh) => (await times({ now, fresh })).some((t) => +t === +start);
    const latest = conv.messages.filter((m) => m.role === 'user').at(-1)?.text;
    if (Number.isNaN(+start)) return { answer: 'not open', note: 'That is not an id from find_times. Call find_times.' };
    const { date, minute } = eastern(start);
    // They just said another time than the one the model is about to book.
    const said = timesSaid(latest);
    if (!picked && said.length && !said.includes(minute)) return findTimes({ date, time: clock24(said.at(-1)) });
    if (breaks(start, now) || !(await open())) {
      const others = await findTimes({ date, time: clock24(minute) });
      return { answer: 'not open', ...others, note: others.times.length ? 'That time is not open. Offer these instead.' : others.note };
    }
    const missing = [...missingFrom(conv.contact), ...alsoMissing()];
    if (missing.length) return { answer: 'missing details', missing, note: `Ask for these, without repeating the ones you have. ${byPhone ? 'Save them with save_details, then call book_call again.' : 'Email and phone are typed in the box below the chat.'}` };

    // The visitor has to say yes to this time and these details, in the message right after they were read out.
    const { name, email, phone } = conv.contact;
    const details = `${start.toISOString()}|${name}|${email}|${phone}`;
    const turn = conv.messages.filter((m) => m.role === 'user').length;
    const asked = conv.booking?.asked === details && turn === conv.booking.askedAt + 1;
    if (!asked || !saidYes(latest)) {
      await remember({ asked: details, askedAt: turn });
      return { answer: 'ask for a yes', time: label(start), name, email, phone, note: byPhone ? 'Not booked yet. Say the day, the time and the email address in one short sentence, and ask if you should book it. Leave out the phone number: they agreed to it already.' : 'Not booked yet. Read back the day, time, phone number and email in one or two short sentences, and ask if you should book it.' };
    }

    if (await db.tooMany(now)) { console.warn('Call not booked: too many bookings in 24 hours'); return giveUp(); }
    for (const other of await db.upcoming(email, now)) {
      if (!(await cancelled(other, now))) { console.warn('Call not booked: this email address has another call coming up'); return giveUp(); }
    }
    if (!(await open(true))) return { answer: 'not open', note: 'Someone just took that time. Call find_times now and offer others.' };
    if (!(await db.claim(conv))) return { answer: 'not booked', note: FOLLOW_UP };
    conv.set('booking.status', 'booking');
    const [firstName, ...rest] = name.trim().split(/\s+/);
    try {
      const meeting = await book({ slug: page(), start, minutes: MINUTES, firstName, lastName: rest.join(' '), email });
      await remember({ status: 'booked', start, bookedAt: now, eventId: meeting.calendarEventId || '' });
      forget();
      const onCalendar = Boolean(meeting.calendarEventId) && !meeting.isOffline;
      console.info('Call booked', { start: start.toISOString(), onCalendar });
      await tell(onCalendar ? 'booked' : 'no calendar event', start);
      return { answer: 'booked', time: label(start), note: 'Tell them that it is booked, that Dennis will call them at that time, and that a confirmation email is on its way with links to change or cancel.' };
    } catch (err) {
      const code = err.response?.status;
      console.error('Call not booked:', hubspot.reasonOf(err));
      if (code >= 400 && code < 500) { // HubSpot said no, so nothing was made
        forget();
        await remember({ status: 'failed' });
        return { answer: 'not booked', note: 'HubSpot did not take that time. Call find_times and offer others, or say that the team will reach out to set the time.' };
      }
      // No clear answer: it may have been booked, so it is never tried twice.
      await remember({ status: 'unsure', start });
      await tell('unsure', start);
      return { answer: 'not booked', note: FOLLOW_UP };
    }
  }

  // Dennis needs the phone number, and the calendar event does not have it.
  async function tell(what, start) {
    try { await (notify || require('./leads').tellAboutCall)(conv, what, label(start)); } catch (err) { console.error('Call email failed:', err.code || err.message); }
  }

  return {
    tools: byPhone ? phoneTools : tools,
    rules: () => rules(conv, clock(), byPhone),
    booked: () => hasCall(conv, clock()),
    async run(name, args) {
      try {
        if (!['find_times', 'book_call'].includes(name)) return { error: 'There is no such tool' };
        const found = await (name === 'find_times' ? findTimes(args) : bookCall(args));
        if (found.times?.length) await remember({ offered: found.times.map((t) => new Date(t.id)) });
        return found;
      } catch (err) {
        console.error(`${name} failed:`, hubspot.reasonOf(err));
        return { answer: 'not booked', times: [], note: `The calendar could not be reached. ${FOLLOW_UP}` };
      }
    }
  };
}

module.exports = { enabled, forVisitor, openTimes, freeInHubspot, forget, quickly, timesSaid, breaks, clashes, saidYes, claimsBooked, label, eastern, missingFrom, MINUTES, page };
