const {localNow}=require('./reservation-validation.cjs');

function toMinutes(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function toTime(minutes) {
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
}

function weekdayIndex(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + 'T12:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return parsed.getUTCDay();
}

function dayFor(rules, date) {
  const index = weekdayIndex(date);
  if (index === null || !rules || !Array.isArray(rules.hours)) return undefined;
  return rules.hours[index];
}

function slotTimes(rules, date, now = Date.now()) {
  const day = dayFor(rules, date);
  if (day === undefined || day === null || day.closed) return [];
  const open = toMinutes(day.open);
  const close = toMinutes(day.close);
  const duration = rules.durationMinutes || 120;
  if (open === null || close === null || close <= open) return [];
  const today = localNow(now).slice(0, 10);
  const currentTime = localNow(now).slice(11);
  const slots = [];
  for (let minute = open; minute + duration <= close; minute += 30) {
    const time = toTime(minute);
    if (date === today && time <= currentTime) continue;
    slots.push(time);
  }
  return slots;
}

function availability(store, date, now = Date.now()) {
  const rules = store.reservationRules.get();
  const day = dayFor(rules, date);
  if (day === undefined) return { error: 'Choose a valid date.' };
  if (day === null) {
    return {
      date,
      closed: true,
      slots: [],
      message: 'Online reservations are not open for this day. Please call (825) 205-9668.',
    };
  }
  if (day.closed) {
    return { date, closed: true, slots: [], message: 'We are closed on this date. Please choose another day.' };
  }
  const slots = slotTimes(rules, date, now).map((time) => {
    const check = store.reservationCheck({ date, time, guests: 2, tableCount: 1, durationMinutes: rules.durationMinutes });
    return { time, available: Boolean(check && check.allowed) };
  });
  const anyOpen = slots.some((slot) => slot.available);
  return {
    date,
    closed: false,
    slots,
    message: anyOpen
      ? ''
      : 'No times remain for this date. Please choose another day or call (825) 205-9668.',
  };
}

function withinServiceHours(rules, date, time, now = Date.now()) {
  return slotTimes(rules, date, now).includes(time);
}

module.exports = { availability, slotTimes, withinServiceHours, dayFor };
