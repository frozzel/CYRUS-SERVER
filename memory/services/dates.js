// Working-day dates in Eastern time. Reminders land at 10:00 AM ET.
const ZONE = 'America/New_York';
const DAY = 24 * 60 * 60 * 1000;

const parts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
});
const easternDay = (date) => parts.format(date); // "2026-12-23"
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday

// The nth weekday of a month; n = -1 means the last one.
function nth(year, month, wday, n) {
  const mm = String(month).padStart(2, '0');
  if (n > 0) {
    const first = `${year}-${mm}-01`;
    return addDays(first, ((wday - weekday(first) + 7) % 7) + (n - 1) * 7);
  }
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return addDays(last, -((weekday(last) - wday + 7) % 7));
}

// Days most US offices are closed.
function holidays(year) {
  const thanksgiving = nth(year, 11, 4, 4);
  return new Set([
    `${year}-01-01`, nth(year, 1, 1, 3), nth(year, 5, 1, -1), `${year}-06-19`, `${year}-07-04`,
    nth(year, 9, 1, 1), thanksgiving, addDays(thanksgiving, 1), `${year}-12-24`, `${year}-12-25`
  ]);
}

const isWorkingDay = (day) => ![0, 6].includes(weekday(day)) && !holidays(Number(day.slice(0, 4))).has(day);

function atTenEastern(day) {
  // 10 AM ET is 14:00 or 15:00 UTC, depending on daylight saving time.
  for (const hour of [14, 15]) {
    const date = new Date(`${day}T${hour}:00:00Z`);
    const local = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', hourCycle: 'h23' }).format(date);
    if (Number(local) === 10) return date;
  }
  throw new Error(`No 10 AM found for ${day}`);
}

// 10 AM ET on that day, or on the next working day.
function onWorkingDay(date) {
  let day = easternDay(date);
  while (!isWorkingDay(day)) day = addDays(day, 1);
  return atTenEastern(day);
}

function workingDaysFrom(date, count) {
  let day = easternDay(date);
  for (let left = count; left > 0;) {
    day = addDays(day, 1);
    if (isWorkingDay(day)) left -= 1;
  }
  return onWorkingDay(atTenEastern(day));
}

module.exports = { easternDay, addDays, weekday, isWorkingDay, onWorkingDay, workingDaysFrom };
