import { HKO_LUNAR_DATES } from './home-lunar-dates.js';
import { CHRISTMAS_IN_JULY, CINEMA_SPOTLIGHTS, SEASONAL_SHELVES } from './home-shelf-definitions.js';
import { CHRISTMAS, eventInSeason } from './home-update.js';

const DAY = 86_400_000;
const iso = (time) => new Date(time).toISOString().slice(0, 10);
const at = (day) => Date.parse(day + 'T00:00:00Z');
const shift = (day, days) => iso(at(day) + days * DAY);
const displayDate = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function weekdayOnOrAfter(day, weekday) {
  return shift(day, (weekday - new Date(at(day)).getUTCDay() + 7) % 7);
}

// Meeus/Jones/Butcher Gregorian computus.
function easterSunday(year) {
  const golden = year % 19;
  const century = Math.floor(year / 100);
  const remainder = year % 100;
  const leapCenturies = Math.floor(century / 4);
  const solar = Math.floor((century + 8) / 25);
  const lunar = Math.floor((century - solar + 1) / 3);
  const epact = (19 * golden + century - leapCenturies - lunar + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(remainder / 4) - epact - remainder % 4) % 7;
  const correction = Math.floor((golden + 11 * epact + 22 * weekday) / 451);
  const date = epact + weekday - 7 * correction + 114;
  return iso(Date.UTC(year, Math.floor(date / 31) - 1, date % 31 + 1));
}

const hebrewDate = new Intl.DateTimeFormat('en-u-ca-hebrew', {
  month: 'long', day: 'numeric', timeZone: 'UTC', numberingSystem: 'latn',
});

function hebrewHoliday(year, first, last, month, date) {
  if (hebrewDate.resolvedOptions().calendar !== 'hebrew') return null;
  for (let time = at(year + first); time <= at(year + last); time += DAY) {
    const parts = hebrewDate.formatToParts(time);
    if (parts.find((part) => part.type === 'month')?.value === month
      && Number(parts.find((part) => part.type === 'day')?.value) === date) return iso(time);
  }
  return null;
}

// The lunar dates come from HKO's official table. Hebrew dates use the
// civil daytime date, with offsets checked against Hebcal's Diaspora calendar.
const lunarAnchor = (year, index) => HKO_LUNAR_DATES[year] ? year + '-' + HKO_LUNAR_DATES[year][index] : null;
const anchors = {
  lunar: (year) => lunarAnchor(year, 0),
  midAutumn: (year) => lunarAnchor(year, 1),
  rosh: (year) => hebrewHoliday(year, '-09-01', '-10-06', 'Tishri', 1),
  hanukkah: (year) => hebrewHoliday(year, '-11-25', '-12-31', 'Kislev', 25),
  easter: easterSunday,
  mothers: (year) => weekdayOnOrAfter(year + '-05-08', 0),
  fathers: (year) => weekdayOnOrAfter(year + '-09-01', 0),
  thanksgiving: (year) => weekdayOnOrAfter(year + '-11-22', 4),
  // Munich publishes the opening rule as the first Saturday after 15 September.
  oktoberfest: (year) => weekdayOnOrAfter(year + '-09-16', 6),
};
const offsets = { easter: [-7, 6], hanukkah: [-1, 7] };
const windowCache = new Map();

export function seasonalWindow(schedule, year) {
  const key = year + ':' + schedule;
  if (windowCache.has(key)) return windowCache.get(key);
  let window = null;
  if (schedule.includes('/')) {
    const [start, end] = schedule.split('/');
    window = [year + '-' + start, (start > end ? year + 1 : year) + '-' + end];
  } else {
    const anchor = anchors[schedule](year);
    if (anchor) window = (offsets[schedule] || [-3, 3]).map((offset) => shift(anchor, offset));
  }
  windowCache.set(key, window);
  return window;
}

function activeWindow(schedule, day) {
  const year = Number(day.slice(0, 4));
  return [year - 1, year].map((candidate) => seasonalWindow(schedule, candidate))
    .find((dates) => dates && dates[0] <= day && day <= dates[1]);
}

const newYear = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-new-year');
const valentine = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-valentines');
const easter = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-easter');
const aprilFools = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-april-fools');
const halloween = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-halloween');

export function newYearThemeForDay(day) {
  return !eventInSeason(CHRISTMAS, day) && Boolean(activeWindow(newYear.schedule, day));
}

export function valentineThemeForDay(day) {
  return Boolean(activeWindow(valentine.schedule, day));
}

export function easterThemeForDay(day) {
  return Boolean(activeWindow(easter.schedule, day));
}

export function aprilFoolsThemeForDay(day) {
  return Boolean(activeWindow(aprilFools.schedule, day));
}

export function christmasInJulyThemeForDay(day) {
  return Boolean(activeWindow(CHRISTMAS_IN_JULY.schedule, day));
}

export function halloweenThemeForDay(day) {
  return Boolean(activeWindow(halloween.schedule, day));
}

// Same Monday epoch as the existing member rotation.
export function spotlightForDay(day) {
  const week = Math.floor((at(day) - Date.UTC(2026, 11, 14)) / (7 * DAY));
  const count = CINEMA_SPOTLIGHTS.length;
  return CINEMA_SPOTLIGHTS[((week % count) + count) % count];
}

export function scheduledHomeShelves(day, { includeChristmasInJuly = false } = {}) {
  const active = SEASONAL_SHELVES.flatMap((event) => {
    const window = event === CHRISTMAS_IN_JULY
      ? includeChristmasInJuly && seasonalWindow(event.schedule, Number(day.slice(0, 4)))
      : activeWindow(event.schedule, day);
    if (!window) return [];
    return [{ ...event, subtitle: event.occasion + ' · ' + window.map((date) => displayDate.format(at(date))).join(' – ') }];
  });
  return [...active.filter((event) => event.tier === 'major'),
    ...active.filter((event) => event.tier === 'incidental'), spotlightForDay(day)];
}
