// Is the kitchen open, and when would an order placed now be ready?
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function local(date, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(x => [x.type, x.value]));
  return { day: DAYS.indexOf(p.weekday), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const clock = (date, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);

// Returns { open, now, pickupTime, say }.
function pickup(store, prepMinutes, now = new Date()) {
  const { day, minutes } = local(now, store.timeZone);
  const [open, last] = store.hours[day];
  const label = `${DAYS[day]} ${clock(now, store.timeZone)}`;
  if (minutes >= open && minutes <= last) {
    return { open: true, now: label, pickupTime: new Date(now.getTime() + prepMinutes * 60000), say: `about ${prepMinutes} minutes` };
  }
  const later = minutes > last ? 1 : 0;
  const target = store.hours[(day + later) % 7][0] + prepMinutes;
  let pickupTime = new Date(now.getTime() + (later * 1440 + target - minutes) * 60000);
  pickupTime.setSeconds(0, 0);
  // Clocks changing overnight would shift this by an hour, so correct against local time.
  pickupTime = new Date(pickupTime.getTime() + (target - local(pickupTime, store.timeZone).minutes) * 60000);
  return { open: false, now: label, pickupTime, say: `${later ? 'tomorrow' : 'today'} at ${clock(pickupTime, store.timeZone)}, right after we open` };
}

module.exports = { pickup };
