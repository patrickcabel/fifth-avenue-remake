const assert = require('node:assert');
const { availability, slotTimes, withinServiceHours, dayFor } = require('../public-reservations.cjs');

const hours = Array.from({ length: 7 }, (_, day) => ({
  closed: false,
  open: day === 0 || day === 6 ? '12:00' : '11:00',
  close: '21:00',
}));
const rules = { hours, durationMinutes: 120 };

assert.equal(dayFor(rules, '2099-01-05').open, '11:00', 'Monday resolves to weekday hours');
assert.equal(dayFor(rules, '2099-01-10').open, '12:00', 'Saturday resolves to weekend hours');
assert.equal(dayFor(rules, 'not-a-date'), undefined, 'invalid dates are rejected');

const { localNow } = require('../reservation-validation.cjs');

const weekday = slotTimes(rules, '2099-01-05');
assert.equal(weekday[0], '11:00', 'weekday slots start at opening');
assert.equal(weekday[weekday.length - 1], '20:30', 'the last start is the final half-hour before closing');
assert.equal(weekday.length, 20, 'weekday slots run every 30 minutes from 11:00 to 20:30');

const weekend = slotTimes(rules, '2099-01-10');
assert.equal(weekend[0], '12:00', 'weekend slots start at noon');
assert.equal(weekend[weekend.length - 1], '20:30');
assert.equal(weekend.length, 18);

const nowStamp = Date.parse('2099-01-05T20:00:00Z');
const currentTime = localNow(nowStamp).slice(11);
const past = slotTimes(rules, '2099-01-05', nowStamp);
assert.ok(past[0] > currentTime, 'times that already passed in Calgary are removed');
assert.ok(!past.includes(currentTime), 'the current time is not offered');
assert.ok(past.length < 20, 'past times reduce the list');

const closedRules = { hours: hours.map((day, index) => (index === 1 ? { closed: true } : day)), durationMinutes: 120 };
assert.deepEqual(slotTimes(closedRules, '2099-01-05'), [], 'closed days have no slots');
const closed = availability({ reservationRules: { get: () => closedRules } }, '2099-01-05');
assert.equal(closed.closed, true);
assert.match(closed.message, /closed/i);

const store = {
  reservationRules: { get: () => rules },
  reservationCheck: ({ time }) => ({ allowed: time !== '18:00' }),
};
const openDay = availability(store, '2099-01-05');
assert.equal(openDay.closed, false);
assert.equal(openDay.slots.length, 20);
assert.equal(openDay.slots.find((slot) => slot.time === '18:00').available, false, 'capacity-blocked slots are flagged');
assert.equal(openDay.slots.find((slot) => slot.time === '19:00').available, true);
assert.equal(openDay.slots.find((slot) => slot.time === '20:30').available, true, 'the final slot before closing is offered');
assert.equal(openDay.message, '');

const fullDay = availability({ reservationRules: { get: () => rules }, reservationCheck: () => ({ allowed: false }) }, '2099-01-05');
assert.match(fullDay.message, /No times remain/i, 'a fully booked day explains the situation');

assert.equal(withinServiceHours(rules, '2099-01-05', '19:00'), true);
assert.equal(withinServiceHours(rules, '2099-01-05', '20:30'), true, 'an 8:30 pm start is the last before closing');
assert.equal(withinServiceHours(rules, '2099-01-05', '21:00'), false, 'a start at closing time is not offered');
assert.equal(withinServiceHours(rules, '2099-01-05', '10:30'), false);
assert.equal(withinServiceHours(rules, '2099-01-10', '11:30'), false, 'weekend times before noon are rejected');

const invalid = availability({ reservationRules: { get: () => rules } }, '2099-13-40');
assert.match(invalid.error, /valid date/i);

console.log('PASS: public reservation slots, hours, past filtering, capacity messages');
